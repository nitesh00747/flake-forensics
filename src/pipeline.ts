import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadRuns } from './parsers/index.js';
import { analyse } from './analysis/detector.js';
import { loadHistory, mergeRuns, saveHistory } from './history.js';
import { locateStepDefinition, locateTest } from './fix/source-locator.js';
import { findStepDefinitions, locateStepByText } from './fix/step-lookup.js';
import { ruleBasedSuggestion, suggestionContext } from './fix/suggestions.js';
import { describeDetected, gatherFacts } from './frameworks/index.js';
import { toHtml } from './report/html.js';
import { toMarkdown } from './report/markdown.js';
import type { AnalysisReport, TestRun } from './types.js';

export interface AnalyseInput {
  paths: string[];
  commit?: string;
  history?: string;
  keep?: number;
  minRuns?: number;
  repo?: string;
}

/** Load results (plus history), detect and classify flaky tests, attach rule-based suggestions. */
export function runAnalysis(input: AnalyseInput): { report: AnalysisReport; runs: TestRun[] } {
  let runs = input.paths.length ? loadRuns(input.paths, { defaultCommit: input.commit }) : [];
  if (input.history) {
    runs = mergeRuns(loadHistory(input.history), runs);
    saveHistory(input.history, runs, input.keep);
  }
  if (runs.length === 0) throw new Error('No test results found. Pass TRX, JUnit XML or Cucumber JSON files or folders, or a --history file.');
  const report = analyse(runs, { minRuns: input.minRuns });
  if (input.repo) {
    const repo = resolve(input.repo);
    const ctx = suggestionContext(gatherFacts(repo));
    report.frameworks = describeDetected(ctx.detected);
    if (ctx.detected.length === 0) {
      report.warnings.push('No test framework recognised in the repo, so fix advice is generic. Point --repo at the folder that holds package.json / .csproj / pom.xml / requirements.txt.');
    }
    let stepDefs: ReturnType<typeof findStepDefinitions> | undefined; // scanned once, only if needed
    for (const f of report.flaky) {
      // For BDD scenarios the fix usually lives in the failing step's definition, not the .feature file.
      // Use the reported location; otherwise match the step text against the repo's step definitions.
      let stepSrc = f.failedStep?.location ? locateStepDefinition(repo, f.failedStep.location) : undefined;
      if (!stepSrc && f.failedStep) {
        stepDefs ??= findStepDefinitions(repo);
        stepSrc = locateStepByText(repo, f.failedStep.text, stepDefs);
        if (stepSrc) f.failedStep = { ...f.failedStep, location: `${stepSrc.file.replace(/\\/g, '/')}:${stepSrc.line}` };
      }
      const src = stepSrc ?? locateTest(repo, f.testId, f.name, f.className);
      f.suggestion = ruleBasedSuggestion(f, src, ctx);
    }
  } else {
    for (const f of report.flaky) f.suggestion = ruleBasedSuggestion(f);
  }
  return { report, runs };
}

export function writeReports(report: AnalysisReport, outDir: string): { html: string; md: string; json: string } {
  mkdirSync(outDir, { recursive: true });
  const html = join(outDir, 'flake-report.html');
  const md = join(outDir, 'flake-report.md');
  const json = join(outDir, 'flake-report.json');
  writeFileSync(html, toHtml(report));
  writeFileSync(md, toMarkdown(report));
  writeFileSync(json, JSON.stringify(report, null, 2));
  return { html, md, json };
}
