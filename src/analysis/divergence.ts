import type { Divergence, TestResult } from '../types.js';
import { mean, normaliseLine } from './stats.js';

/**
 * Compare passing runs against failing runs of the same test and report
 * exactly where they differ: log lines, duration, agent, preceding test, error text.
 */
export function computeDivergence(results: TestResult[]): Divergence {
  const passes = results.filter((r) => r.outcome === 'passed');
  const fails = results.filter((r) => r.outcome === 'failed');

  // --- Log diff: lines present in most failing runs and in no passing run
  // Drop a leading log timestamp like "[2026-11-12T02:00:21Z]" or "12:00:21.123" so lines read cleanly
  const linesOf = (r: TestResult) =>
    (r.stdout ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^\[?\d{4}-\d{2}-\d{2}[T ][\d:.]+Z?\]?\s*|^\[?\d{1,2}:\d{2}:\d{2}(\.\d+)?\]?\s*/, ''))
      .filter(Boolean);

  const passLines = new Set<string>();
  passes.forEach((r) => linesOf(r).forEach((l) => passLines.add(normaliseLine(l))));

  const failCounts = new Map<string, number>();
  fails.forEach((r) => {
    const seen = new Set(linesOf(r).map(normaliseLine));
    seen.forEach((l) => failCounts.set(l, (failCounts.get(l) ?? 0) + 1));
  });

  const threshold = Math.max(1, Math.ceil(fails.length * 0.5));
  const failOnlyNormalised = new Set(
    [...failCounts.entries()].filter(([l, c]) => c >= threshold && !passLines.has(l)).map(([l]) => l),
  );

  // Keep original wording and order, taken from the first failing run that shows them
  const failOnlyLogLines: string[] = [];
  for (const r of fails) {
    for (const line of linesOf(r)) {
      const n = normaliseLine(line);
      if (failOnlyNormalised.has(n) && !failOnlyLogLines.some((x) => normaliseLine(x) === n)) {
        failOnlyLogLines.push(line);
      }
    }
  }

  // --- Agent and predecessor breakdowns
  const tally = (key: (r: TestResult) => string | undefined) => {
    const m = new Map<string, { fails: number; total: number }>();
    results.forEach((r) => {
      const k = key(r);
      if (!k) return;
      const e = m.get(k) ?? { fails: 0, total: 0 };
      e.total++;
      if (r.outcome === 'failed') e.fails++;
      m.set(k, e);
    });
    return [...m.entries()].sort((a, b) => b[1].fails - a[1].fails || b[1].total - a[1].total);
  };

  const agentStats = tally((r) => r.agent).map(([agent, v]) => ({ agent, ...v }));
  const predecessorStats = tally((r) => r.previousTestId).map(([testId, v]) => ({ testId, ...v }));

  // --- Error clusters
  const clusters = new Map<string, number>();
  fails.forEach((r) => {
    const first = (r.errorMessage ?? '(no message)').split(/\r?\n/)[0].slice(0, 200);
    const key = normaliseLine(first);
    clusters.set(key, (clusters.get(key) ?? 0) + 1);
  });
  const errorClusters = [...clusters.entries()]
    .map(([message, count]) => ({ message, count }))
    .sort((a, b) => b.count - a.count);

  return {
    failOnlyLogLines: failOnlyLogLines.slice(0, 10),
    firstDivergence: failOnlyLogLines[0],
    avgPassDurationMs: Math.round(mean(passes.map((r) => r.durationMs))),
    avgFailDurationMs: Math.round(mean(fails.map((r) => r.durationMs))),
    agentStats,
    predecessorStats,
    errorClusters,
  };
}
