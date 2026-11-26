import type { Divergence, Evidence, RootCause, TestResult } from '../types.js';
import { ROOT_CAUSE_LABELS } from '../types.js';
import { ALL_ERROR_PATTERNS, ALL_WAIT_TIMEOUTS } from '../frameworks/index.js';

/** Strongest signatures first, so a weaker one that only repeats the same failures is not listed twice. */
const PATTERNS = [...ALL_ERROR_PATTERNS].sort((a, b) => b.weight - a.weight);


export interface Classification {
  rootCause: RootCause;
  confidence: number;
  evidence: Evidence[];
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function classify(results: TestResult[], div: Divergence): Classification {
  const fails = results.filter((r) => r.outcome === 'failed');
  const passes = results.filter((r) => r.outcome === 'passed');
  const evidence: Evidence[] = [];

  // 1. Error text signatures
  const textOf = (r: TestResult) => `${r.errorMessage ?? ''}\n${r.stackTrace ?? ''}`;
  const timedOut = (r: TestResult) => ALL_WAIT_TIMEOUTS.some((re) => re.test(textOf(r)));
  const seen = new Map<string, Set<TestResult>[]>();
  for (const p of PATTERNS) {
    // A "not found" wrapped inside a wait timeout means the wait gave up: that is timing, not a bad selector
    const hits = fails.filter((r) => p.re.test(textOf(r)) && !(p.cause === 'selector' && timedOut(r)));
    if (hits.length === 0) continue;
    const prior = seen.get(p.cause) ?? [];
    if (prior.some((set) => hits.every((h) => set.has(h)))) continue; // same failures already explained for this cause
    prior.push(new Set(hits));
    seen.set(p.cause, prior);
    const share = hits.length / fails.length;
    const sample = (hits[0].errorMessage ?? '').split(/\r?\n/)[0].slice(0, 140);
    evidence.push({
      cause: p.cause,
      weight: p.weight * (0.4 + 0.6 * share),
      detail: `${hits.length} of ${fails.length} failures suggest ${p.why}: "${sample}"`,
    });
  }

  // 2. Order dependency: failures cluster right after one specific test
  for (const pred of div.predecessorStats) {
    if (pred.fails < 2 || fails.length === 0) continue;
    const failShare = pred.fails / fails.length;
    const passesAfter = pred.total - pred.fails;
    const passShare = passes.length ? passesAfter / passes.length : 0;
    if (failShare >= 0.7 && passShare <= 0.2) {
      evidence.push({
        cause: 'order-dependency',
        weight: 0.95,
        detail: `Failed ${pred.fails} of ${pred.total} times when it ran right after ${shortName(pred.testId)}, and passed ${passes.length - passesAfter} of ${passes.length} times after any other test. That test probably leaves state behind.`,
      });
      break;
    }
  }

  // 3. Environment: failures concentrated on one agent
  if (div.agentStats.length >= 2 && fails.length >= 2) {
    const [top, ...rest] = div.agentStats;
    const restTotal = rest.reduce((s, a) => s + a.total, 0);
    const restFails = rest.reduce((s, a) => s + a.fails, 0);
    const topRate = top.fails / top.total;
    const restRate = restTotal ? restFails / restTotal : 0;
    // A bad machine fails nearly every time; a lower rate usually means another factor lines up with the agent by chance
    if (top.fails / fails.length >= 0.8 && topRate >= 0.8 && restRate <= 0.15) {
      evidence.push({
        cause: 'environment',
        weight: 0.9,
        detail: `${top.fails} of ${fails.length} failures happened on agent "${top.agent}" (fails ${pct(topRate)} of the time there vs ${pct(restRate)} on other agents).`,
      });
    }
  }

  // 4. Duration: failures run much longer than passes, which points at waits
  if (div.avgPassDurationMs > 0 && div.avgFailDurationMs >= Math.max(3000, div.avgPassDurationMs * 2)) {
    evidence.push({
      cause: 'timing',
      weight: 0.35,
      detail: `Failing runs took ${(div.avgFailDurationMs / 1000).toFixed(1)}s on average vs ${(div.avgPassDurationMs / 1000).toFixed(1)}s for passing runs, so the test was waiting for something that sometimes did not arrive.`,
    });
  }

  // Score: independent pieces of evidence for one cause combine like probabilities (never above 1)
  const scores = new Map<RootCause, number>();
  evidence.forEach((e) => scores.set(e.cause, 1 - (1 - (scores.get(e.cause) ?? 0)) * (1 - Math.min(e.weight, 0.99))));
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) {
    return {
      rootCause: 'unknown',
      confidence: 0,
      evidence: [{ cause: 'unknown', weight: 0, detail: 'No recognisable signature in the error text, agents or ordering. Capture logs or traces for failing runs to narrow it down.' }],
    };
  }
  const [top, second] = ranked;
  const confidence = Math.min(0.97, top[1] / (top[1] + (second?.[1] ?? 0) + 0.1));
  evidence.sort((a, b) => b.weight - a.weight);
  return { rootCause: top[0], confidence: Number(confidence.toFixed(2)), evidence };
}

export function shortName(testId: string): string {
  const parts = testId.split('.');
  return parts.slice(-2).join('.');
}

export function describeCause(c: RootCause): string {
  return ROOT_CAUSE_LABELS[c];
}
