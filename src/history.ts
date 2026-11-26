import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { TestRun } from './types.js';
import { redactSecrets } from './redact.js';

/**
 * Run history as JSON Lines, one TestRun per line.
 * In CI, persist this file between builds (Azure Pipelines Cache@2, actions/cache)
 * so each build adds its results and the analysis sees the whole history.
 */
export function loadHistory(path: string): TestRun[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as TestRun);
}

export function saveHistory(path: string, runs: TestRun[], keep = 100): void {
  mkdirSync(dirname(path), { recursive: true });
  const slim = runs.slice(-keep).map((run) => ({
    ...run,
    results: run.results.map((r) => ({
      ...r,
      errorMessage: redactSecrets(r.errorMessage),
      stdout: redactSecrets(r.stdout?.slice(0, 4000)),
      stackTrace: redactSecrets(r.stackTrace?.slice(0, 2000)),
    })),
  }));
  writeFileSync(path, slim.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/** Add new runs, skipping any run already recorded (same runId + commit). */
export function mergeRuns(history: TestRun[], incoming: TestRun[]): TestRun[] {
  const key = (r: TestRun) => `${r.commit}::${r.runId}::${r.startTime ?? ''}`;
  const seen = new Set(history.map(key));
  return [...history, ...incoming.filter((r) => !seen.has(key(r)))];
}
