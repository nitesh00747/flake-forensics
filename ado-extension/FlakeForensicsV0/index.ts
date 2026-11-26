import * as tl from 'azure-pipelines-task-lib/task';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Azure DevOps task wrapper. It resolves inputs, then runs the bundled
 * flake-forensics CLI (copied into ./cli by build.sh) and publishes the report.
 */
async function run(): Promise<void> {
  try {
    const patterns = tl.getDelimitedInput('testResults', '\n', true);
    const root = tl.getVariable('System.DefaultWorkingDirectory') || process.cwd();
    const files = tl.findMatch(root, patterns);
    if (files.length === 0) {
      tl.setResult(tl.TaskResult.SucceededWithIssues, `No test result files matched: ${patterns.join(', ')}`);
      return;
    }

    const history = tl.getInput('historyFile') || '';
    const repo = tl.getInput('repoRoot') || tl.getVariable('Build.SourcesDirectory') || root;
    const failOn = tl.getInput('failOn') || 'none';
    const aiFix = tl.getBoolInput('aiFix');
    const outDir = join(tl.getVariable('Agent.TempDirectory') || root, 'flake-forensics');
    const commit = tl.getVariable('Build.SourceVersion') || '';
    const cli = join(__dirname, 'cli', 'dist', 'cli.js');
    if (!existsSync(cli)) throw new Error(`Bundled CLI not found at ${cli}. Run build.sh before packaging.`);

    const common = [...files, '--repo', repo, '--out', outDir, '--commit', commit];
    if (history) common.push('--history', history);

    const args = aiFix
      ? [
          cli, 'fix', ...common, '--ai',
          '--max', tl.getInput('maxFixes') || '3',
          '--model', tl.getInput('model') || 'claude-sonnet-5-5',
          ...(tl.getInput('verifyCommand') ? ['--verify', tl.getInput('verifyCommand')!, '--verify-runs', tl.getInput('verifyRuns') || '10'] : []),
          ...(tl.getBoolInput('openPr') ? ['--open-pr', 'ado'] : []),
        ]
      : [cli, 'analyze', ...common, '--fail-on', failOn];

    // All files from this build share Build.SourceVersion; the history file supplies earlier builds
    const res = spawnSync(process.execPath, args, { stdio: 'inherit', env: process.env });

    const md = join(outDir, 'flake-report.md');
    if (existsSync(md)) tl.uploadSummary(md);
    const html = join(outDir, 'flake-report.html');
    if (existsSync(html)) tl.uploadArtifact('flake-forensics', outDir, 'flake-forensics');

    if (res.status === 0) tl.setResult(tl.TaskResult.Succeeded, 'Flake Forensics finished');
    else if (res.status === 1) tl.setResult(tl.TaskResult.Failed, `Flaky tests at or above "${failOn}" severity were found`);
    else tl.setResult(tl.TaskResult.Failed, `Flake Forensics exited with code ${res.status}`);
  } catch (err) {
    tl.setResult(tl.TaskResult.Failed, err instanceof Error ? err.message : String(err));
  }
}

run();
