import type { AnalysisReport, BrokenTest, FlakyTest, TestResult, TestRun } from '../types.js';
import { classify } from './classifier.js';
import { computeDivergence } from './divergence.js';
import { jaccard, wilson } from './stats.js';

export interface DetectOptions {
  /** Minimum runs of a test before we judge it (default 3) */
  minRuns?: number;
  /** Jaccard similarity of failing runs to call two tests "co-failing" (default 0.6) */
  coFailThreshold?: number;
}

function sortRuns(runs: TestRun[]): TestRun[] {
  return [...runs].sort((a, b) => {
    if (a.startTime && b.startTime && a.startTime !== b.startTime) return a.startTime < b.startTime ? -1 : 1;
    return a.runId.localeCompare(b.runId);
  });
}

/** Number of pass<->fail flips in chronological order. A real regression flips once; a flaky test flips many times. */
function transitions(results: TestResult[]): number {
  let flips = 0;
  for (let i = 1; i < results.length; i++) if (results[i].outcome !== results[i - 1].outcome) flips++;
  return flips;
}

function mostCommonFailedStep(results: TestResult[]): TestResult['failedStep'] {
  const counts = new Map<string, { step: NonNullable<TestResult['failedStep']>; n: number }>();
  for (const r of results) {
    if (r.outcome !== 'failed' || !r.failedStep) continue;
    const e = counts.get(r.failedStep.text) ?? { step: r.failedStep, n: 0 };
    e.n++;
    counts.set(r.failedStep.text, e);
  }
  return [...counts.values()].sort((a, b) => b.n - a.n)[0]?.step;
}

export function analyse(runs: TestRun[], opts: DetectOptions = {}): AnalysisReport {
  const minRuns = opts.minRuns ?? 3;
  const coFailThreshold = opts.coFailThreshold ?? 0.6;
  const warnings: string[] = [];
  const ordered = sortRuns(runs);

  const byTest = new Map<string, TestResult[]>();
  for (const run of ordered) {
    for (const r of run.results) {
      if (r.outcome === 'skipped') continue;
      if (!byTest.has(r.testId)) byTest.set(r.testId, []);
      byTest.get(r.testId)!.push(r);
    }
  }

  const commits = [...new Set(ordered.map((r) => r.commit))];
  const unknownCommits = ordered.filter((r) => !r.commit || r.commit === 'unknown').length;
  if (unknownCommits > 0) {
    warnings.push(
      `${unknownCommits === ordered.length ? 'No run has' : `${unknownCommits} of ${ordered.length} runs have no`} commit information, so those runs only count as flaky when a test flips between pass and fail 3+ times (or passes on a retry in the same run). Add a <file>.meta.json with {"commit": "..."} or pass --commit to get same-commit evidence.`,
    );
  }
  const parallelRuns = ordered.filter((r) => r.parallel).length;
  if (parallelRuns > 0) {
    warnings.push(`${parallelRuns} run(s) executed tests in parallel on one machine, so "the test before it" is unknown there and the test-order signal is turned off for those runs.`);
  }
  if (ordered.length === 0) {
    warnings.push('No test results found. Point it at a folder of TRX / JUnit XML / Cucumber JSON / Cucumber Messages files, or use fetch-ado.');
  } else if (ordered.length < 5) {
    warnings.push(
      `Only ${ordered.length} run(s) analysed. A flaky test only shows up when the same test both passes and fails, so it needs repeated runs: 10+ is good. Keep collecting (the history file grows with every analyze or fetch-ado) or pull more builds with fetch-ado --builds 30.`,
    );
  }

  const flaky: FlakyTest[] = [];
  const broken: BrokenTest[] = [];
  let stableCount = 0;

  for (const [testId, results] of byTest) {
    const passes = results.filter((r) => r.outcome === 'passed').length;
    const failures = results.length - passes;

    if (failures === 0) {
      stableCount++;
      continue;
    }
    if (passes === 0) {
      if (results.length >= 2) {
        broken.push({ testId, name: results[0].name, runs: results.length, lastError: results.at(-1)?.errorMessage?.split('\n')[0] });
      }
      continue;
    }
    if (results.length < minRuns) continue;

    // Same code, different outcome = flaky by definition. "Same code" is a known commit, or one run
    // (a retry inside a run). Runs without a commit are NOT assumed to share code: a fixed regression
    // would otherwise look flaky.
    const sameCode = new Map<string, Set<string>>();
    results.forEach((r) => {
      const keys = [`run:${r.runId}`];
      if (r.commit && r.commit !== 'unknown') keys.push(`commit:${r.commit}`);
      for (const k of keys) {
        if (!sameCode.has(k)) sameCode.set(k, new Set());
        sameCode.get(k)!.add(r.outcome);
      }
    });
    const sameCommitEvidence = [...sameCode.values()].some((s) => s.has('passed') && s.has('failed'));

    // Without same-commit evidence, require it to flip back and forth (not a single regression + fix)
    if (!sameCommitEvidence && transitions(results) < 3) continue;

    const { low, high } = wilson(failures, results.length);
    const failureRate = failures / results.length;
    const severity: FlakyTest['severity'] =
      low >= 0.15 || failures >= 5 ? 'high' : failureRate >= 0.1 || failures >= 2 ? 'medium' : 'low';

    const divergence = computeDivergence(results);
    const { rootCause, confidence, evidence } = classify(results, divergence);

    flaky.push({
      testId,
      name: results[0].name,
      runs: results.length,
      passes,
      failures,
      failureRate: Number(failureRate.toFixed(3)),
      wilsonLow: Number(low.toFixed(3)),
      wilsonHigh: Number(high.toFixed(3)),
      sameCommitEvidence,
      severity,
      rootCause,
      confidence,
      evidence,
      divergence,
      coFailsWith: [],
      timeline: results.map((r) => (r.outcome === 'passed' ? 'P' : 'F')),
      failedStep: mostCommonFailedStep(results),
      bdd: results.some((r) => r.bdd) || undefined,
      className: results[0].className,
    });
  }

  // Co-failure clusters: flaky tests that fail in the same runs likely share a cause
  const failedRuns = new Map<string, Set<string>>();
  flaky.forEach((f) =>
    failedRuns.set(f.testId, new Set(byTest.get(f.testId)!.filter((r) => r.outcome === 'failed').map((r) => r.runId))),
  );
  for (const a of flaky) {
    for (const b of flaky) {
      if (a === b || a.failures < 2 || b.failures < 2) continue;
      if (jaccard(failedRuns.get(a.testId)!, failedRuns.get(b.testId)!) >= coFailThreshold) a.coFailsWith.push(b.testId);
    }
  }

  const sevRank = { high: 0, medium: 1, low: 2 };
  flaky.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || b.failureRate - a.failureRate);

  return {
    generatedAt: new Date().toISOString(),
    totalRuns: ordered.length,
    totalTests: byTest.size,
    commits,
    flaky,
    broken,
    stableCount,
    warnings,
  };
}
