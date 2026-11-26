#!/usr/bin/env node
import { Command, Option } from 'commander';
import { resolve } from 'node:path';
import { runAnalysis, writeReports } from './pipeline.js';
import { printSummary } from './report/console.js';
import { generateAiFix, DEFAULT_MODEL } from './fix/ai-fixer.js';
import { applyPatch, patchToDiff, revertPatch, verify } from './fix/apply.js';
import { openPullRequest, type PrProvider } from './integrations/pull-request.js';
import type { FlakyTest } from './types.js';
import { fetchAdoRuns } from './integrations/azure-devops.js';
import { guardWorkingTree } from './fix/guard-diff.js';
import { detectFrameworks, gatherFacts, UnsafeValueError } from './frameworks/index.js';
import { existsSync } from 'node:fs';
import { loadHistory, mergeRuns, saveHistory } from './history.js';
import { CONFIG_FILE, DEFAULT_HISTORY, loadConfig } from './config.js';

/** With no result paths, fall back to the history file from config (e.g. after fetch-ado). */
function historyFor(paths: string[], opts: { history?: string }): string | undefined {
  if (opts.history) return opts.history;
  if (paths.length) return undefined;
  return loadConfig().history || DEFAULT_HISTORY;
}

const program = new Command();
program
  .name('flake-forensics')
  .description('Find flaky tests, prove why they are flaky, and propose validated fixes.')
  .version('0.3.0');

const sharedOptions = (cmd: Command) =>
  cmd
    .argument('[paths...]', 'TRX / JUnit XML files or folders containing them')
    .option('-c, --commit <sha>', 'commit for result files that do not say which commit they came from')
    .option('--history <file>', 'JSONL history file: new results are added and the whole history is analysed')
    .option('--keep <n>', 'number of runs to keep in history', (v) => parseInt(v, 10), 100)
    .option('--min-runs <n>', 'minimum runs of a test before judging it', (v) => parseInt(v, 10), 3)
    .option('-r, --repo <dir>', 'repository root, used to find test source and suggest concrete fixes')
    .option('-o, --out <dir>', 'folder for HTML / Markdown / JSON reports', 'flake-forensics-report');

sharedOptions(program.command('analyze'))
  .alias('analyse')
  .description('Detect flaky tests and explain the likely root cause of each')
  .addOption(new Option('--fail-on <severity>', 'exit with code 1 if a flaky test at this severity or above is found').choices(['high', 'medium', 'low', 'none']).default('none'))
  .option('--json', 'print the JSON report to stdout instead of the summary')
  .action((paths: string[], opts) => {
    const { report } = runAnalysis({ paths, commit: opts.commit, history: historyFor(paths, opts), keep: opts.keep, minRuns: opts.minRuns, repo: opts.repo });
    const files = writeReports(report, resolve(opts.out));
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printSummary(report);
      console.log(`Report: ${files.html}`);
    }
    const order = ['high', 'medium', 'low'];
    if (opts.failOn !== 'none') {
      const limit = order.indexOf(opts.failOn);
      if (report.flaky.some((f) => order.indexOf(f.severity) <= limit)) process.exitCode = 1;
    }
  });

sharedOptions(program.command('fix'))
  .description('Generate fixes for flaky tests (rule-based, or AI with --ai), optionally verify them and open a draft PR')
  .option('-t, --test <text>', 'only fix tests whose id contains this text')
  .option('--max <n>', 'maximum number of tests to fix', (v) => parseInt(v, 10), 3)
  .option('--ai', 'generate a code patch with Claude (needs ANTHROPIC_API_KEY)')
  .option('--model <model>', 'Claude model', DEFAULT_MODEL)
  .option('--apply', 'keep the patch in the working tree')
  .option('--verify <command>', 'command that runs one test, or "auto" for the detected framework\'s command; placeholders {test} {name} {title} {file} {class}')
  .option('--verify-runs <n>', 'times the fixed test must pass in a row', (v) => parseInt(v, 10), 10)
  .addOption(new Option('--open-pr <provider>', 'open a draft pull request with the verified fix').choices(['ado', 'github']))
  .action(async (paths: string[], opts) => {
    if (!opts.repo) throw new Error('fix needs --repo <dir> so it can find and change the test source');
    const repo = resolve(opts.repo);
    if (!existsSync(repo)) throw new Error(`Repository folder not found: ${repo}`);
    const { report } = runAnalysis({ paths, commit: opts.commit, history: historyFor(paths, opts), keep: opts.keep, minRuns: opts.minRuns, repo });
    opts.verify ??= loadConfig().verify;

    const targets: FlakyTest[] = report.flaky
      .filter((f) => !opts.test || f.testId.toLowerCase().includes(String(opts.test).toLowerCase()))
      .slice(0, opts.max);
    if (targets.length === 0) console.log('No flaky tests matched.');

    for (const f of targets) {
      const s = f.suggestion!;
      console.log(`\n=== ${f.name} — ${s.summary}`);
      s.steps.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));

      if (!opts.ai) continue;
      if (f.rootCause === 'environment' || f.rootCause === 'possible-app-bug') {
        console.log('  Skipping code patch: the cause is outside the test code.');
        continue;
      }
      if (!s.source) {
        console.log('  Could not find the test source in the repo, so no patch was generated.');
        continue;
      }

      console.log(`  Asking ${opts.model} for a patch...`);
      const ai = await generateAiFix(f, s.source, repo, { model: opts.model });
      if (ai.noFixReason) {
        console.log(`  No code change recommended: ${ai.noFixReason}`);
        continue;
      }
      if (!ai.patch) {
        s.rejectedReasons = ai.rejectedReasons;
        console.log(`  Patch rejected by guardrails: ${ai.rejectedReasons?.join('; ')}`);
        continue;
      }
      s.patch = ai.patch;
      console.log(`\n${patchToDiff(ai.patch)}\n\n  ${ai.patch.explanation}`);

      if (!opts.apply && !opts.verify && !opts.openPr) continue;
      const { original } = applyPatch(repo, ai.patch);
      let keep = Boolean(opts.apply || opts.openPr);

      const verifyCmd = opts.verify === 'auto' ? s.runCommand : opts.verify;
      if (opts.verify === 'auto' && !verifyCmd) console.log('  --verify auto: no run command known for this framework; skipping verification.');
      if (verifyCmd) {
        console.log(`  Verifying: ${opts.verifyRuns} runs...`);
        try {
          s.verification = verify(verifyCmd, opts.verifyRuns, { test: f.testId, name: f.name, file: s.source?.file, className: f.className }, repo, (i, ok) =>
            process.stdout.write(ok ? '.' : 'x'),
          );
        } catch (e) {
          if (!(e instanceof UnsafeValueError)) throw e;
          console.log(`  Not verifying: ${e.message}`);
          s.verification = { runs: 0, passes: 0, passed: false, command: verifyCmd };
        }
        console.log(`\n  ${s.verification.passed ? 'Verified' : 'Failed verification'}: ${s.verification.passes}/${s.verification.runs}`);
        if (!s.verification.passed) keep = false;
      }

      if (keep && opts.openPr) {
        if (verifyCmd && !s.verification?.passed) {
          console.log('  Not opening a PR: the fix did not pass verification.');
        } else {
          const pr = await openPullRequest(opts.openPr as PrProvider, repo, f, ai.patch);
          console.log(`  Draft PR: ${pr.url}`);
          continue; // patch now lives on the PR branch
        }
      }
      if (!keep) revertPatch(repo, ai.patch, original);
    }

    const files = writeReports(report, resolve(opts.out));
    console.log(`\nReport: ${files.html}`);
  });

program
  .command('fetch-ado')
  .description('Pull test results of recent builds from Azure DevOps into the history file (no pipeline change needed)')
  .option('--org <org>', 'organization name or URL (https://dev.azure.com/org, or an Azure DevOps Server collection URL)')
  .option('--project <project>', 'project name')
  .option('--pipeline <idOrName>', 'pipeline (build definition) id or name')
  .option('--builds <n>', 'number of recent completed builds to read', (v) => parseInt(v, 10))
  .option('--branch <branch>', 'only builds from this branch')
  .option('--history <file>', `history file (default from ${CONFIG_FILE} or ${DEFAULT_HISTORY})`)
  .option('--analyze', 'analyse the history right after fetching')
  .option('-r, --repo <dir>', 'repository root for source lookups when analysing', '.')
  .option('-o, --out <dir>', 'report folder when analysing', 'flake-forensics-report')
  .action(async (opts) => {
    const cfg = loadConfig();
    const ado = { ...cfg.ado, ...Object.fromEntries(Object.entries({ org: opts.org, project: opts.project, pipeline: opts.pipeline, branch: opts.branch, builds: opts.builds }).filter(([, v]) => v !== undefined)) };
    if (!ado.org || !ado.project || !ado.pipeline) {
      throw new Error(`Need --org, --project and --pipeline (or an "ado" section in ${CONFIG_FILE}).`);
    }
    const historyPath = opts.history || cfg.history || DEFAULT_HISTORY;
    const runs = await fetchAdoRuns({
      org: ado.org,
      project: ado.project,
      pipeline: String(ado.pipeline),
      builds: ado.builds,
      branch: ado.branch,
      onProgress: (m) => console.error(m),
    });
    const merged = mergeRuns(loadHistory(historyPath), runs);
    saveHistory(historyPath, merged);
    console.error(`History now has ${merged.length} test runs: ${historyPath}`);

    if (opts.analyze) {
      const { report } = runAnalysis({ paths: [], history: historyPath, repo: opts.repo });
      const files = writeReports(report, resolve(opts.out));
      printSummary(report);
      console.log(`Report: ${files.html}`);
    }
  });

program
  .command('detect')
  .description('Show which test frameworks the repo uses and how a single test would be run')
  .option('-r, --repo <dir>', 'repository root', '.')
  .option('--json', 'print JSON')
  .action((opts) => {
    const facts = gatherFacts(resolve(opts.repo));
    const detected = detectFrameworks(facts);
    const rows = detected.map((d) => ({ id: d.profile.id, name: d.profile.name, bddRunner: !!d.profile.bddRunner, score: d.score, runOneTest: d.profile.runOneTest?.(facts) }));
    if (opts.json) {
      console.log(JSON.stringify({ frameworks: rows }, null, 2));
      return;
    }
    if (rows.length === 0) {
      console.log('No test framework recognised. Advice will be generic. Run this from the folder with package.json / .csproj / pom.xml / requirements.txt.');
      return;
    }
    for (const r of rows) console.log(`${r.name}${r.bddRunner ? ' (BDD runner)' : ''}${r.runOneTest ? `\n  run one test: ${r.runOneTest}` : ''}`);
  });

program
  .command('guard')
  .description('Check uncommitted changes against the fix guardrails (no sleeps, bigger timeouts, retries, skips, swallowed errors or removed assertions)')
  .argument('[files...]', 'limit the check to these files')
  .option('--base <ref>', 'compare against this git ref', 'HEAD')
  .option('-r, --repo <dir>', 'repository root', '.')
  .action((files: string[], opts) => {
    const findings = guardWorkingTree(resolve(opts.repo), opts.base, files);
    if (findings.length === 0) {
      console.log('Guardrails passed: no lazy-fix patterns in the changes.');
      return;
    }
    for (const f of findings) {
      console.log(`${f.file}`);
      f.reasons.forEach((r) => console.log(`  - ${r}`));
    }
    process.exitCode = 1;
  });

program.parseAsync().catch((err) => {
  console.error(`error: ${err instanceof Error ? err.message : err}`);
  process.exit(2);
});
