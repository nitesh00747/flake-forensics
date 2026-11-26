import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import type { TestResult, TestRun } from '../types.js';
import { parseTrx } from './trx.js';
import { redactResult } from '../redact.js';
import { parseJUnit } from './junit.js';
import { looksLikeCucumber, parseCucumber } from './cucumber.js';
import { looksLikeCucumberMessages, parseCucumberMessages } from './cucumber-messages.js';

export interface LoadOptions {
  /** Commit to use when a result file carries no commit information */
  defaultCommit?: string;
}

/** Optional sidecar file next to a result file: results.trx -> results.trx.meta.json */
export interface RunMeta {
  commit?: string;
  runId?: string;
  agent?: string;
}

const SUPPORTED = new Set(['.trx', '.xml', '.json', '.ndjson', '.jsonl']);
/** JSON files in a results folder that are never test reports */
const NOT_RESULTS = /(\.meta\.json|^package(-lock)?\.json|^tsconfig.*\.json|^\.?flake-forensics\.json)$/i;

export class UnrecognisedFormatError extends Error {}

/** Expand files and folders into a sorted list of result files. */
export function findResultFiles(inputs: string[]): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const entry of readdirSync(p)) {
        if (entry === 'node_modules' || entry.startsWith('.')) continue;
        walk(join(p, entry));
      }
    } else if (SUPPORTED.has(extname(p).toLowerCase()) && !NOT_RESULTS.test(basename(p))) {
      out.push(resolve(p));
    }
  };
  for (const input of inputs) {
    if (!existsSync(input)) throw new Error(`Path not found: ${input}`);
    walk(input);
  }
  return [...new Set(out)].sort();
}

function readMeta(file: string): RunMeta {
  const metaPath = `${file}.meta.json`;
  if (!existsSync(metaPath)) return {};
  try {
    return JSON.parse(readFileSync(metaPath, 'utf8')) as RunMeta;
  } catch {
    return {};
  }
}

function envCommit(): string | undefined {
  return process.env.BUILD_SOURCEVERSION || process.env.GITHUB_SHA || process.env.CI_COMMIT_SHA || undefined;
}

export function loadRun(file: string, opts: LoadOptions = {}): TestRun {
  const xml = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const meta = readMeta(file);
  const commit = meta.commit || opts.defaultCommit || envCommit() || 'unknown';
  const runId = meta.runId || basename(file);

  let results: Omit<TestResult, 'runId' | 'commit'>[];
  let startTime: string | undefined;
  if (xml.includes('<TestRun') && xml.includes('UnitTestResult')) {
    ({ results, startTime } = parseTrx(xml));
  } else if (xml.includes('<testsuite') || xml.includes('<testcase')) {
    ({ results, startTime } = parseJUnit(xml));
  } else if (looksLikeCucumber(xml)) {
    ({ results, startTime } = parseCucumber(xml));
  } else if (looksLikeCucumberMessages(xml)) {
    ({ results, startTime } = parseCucumberMessages(xml));
  } else {
    throw new UnrecognisedFormatError(`Unrecognised result format: ${file} (expected TRX, JUnit XML, Cucumber JSON or Cucumber Messages)`);
  }

  const full: TestResult[] = results.map((r) => redactResult({
    ...r,
    agent: r.agent || meta.agent,
    runId,
    commit,
  }) as TestResult);
  const parallel = assignOrder(full);
  return { runId, commit, source: file, startTime, results: full, ...(parallel ? { parallel } : {}) };
}

/**
 * Load every result file under the inputs. Files found by walking a folder that are not test
 * reports (other XML/JSON) are skipped; a file named explicitly must be a report.
 */
export function loadRuns(inputs: string[], opts: LoadOptions = {}): TestRun[] {
  const explicit = new Set(inputs.filter((i) => existsSync(i) && statSync(i).isFile()).map((i) => resolve(i)));
  const runs: TestRun[] = [];
  for (const f of findResultFiles(inputs)) {
    try {
      runs.push(loadRun(f, opts));
    } catch (e) {
      if (e instanceof UnrecognisedFormatError && !explicit.has(f)) continue;
      throw e;
    }
  }
  return runs;
}

/**
 * Work out execution order per agent so we can spot order dependencies.
 * Uses startTime when present, otherwise document order.
 *
 * "The test before it" only means something when one machine runs one test at a time.
 * When results on one agent overlap in time (parallel workers: Playwright, pytest-xdist,
 * NUnit Parallelizable...), the predecessor is unknown, so it is left empty for that agent.
 * Returns true when parallel execution was detected.
 */
export function assignOrder(results: TestResult[]): boolean {
  const byAgent = new Map<string, TestResult[]>();
  results.forEach((r) => {
    const key = r.agent || 'default';
    if (!byAgent.has(key)) byAgent.set(key, []);
    byAgent.get(key)!.push(r);
  });
  let parallelSeen = false;
  for (const list of byAgent.values()) {
    const indexed = list.map((r, i) => ({ r, i }));
    indexed.sort((a, b) => {
      if (a.r.startTime && b.r.startTime && a.r.startTime !== b.r.startTime) {
        return a.r.startTime < b.r.startTime ? -1 : 1;
      }
      return a.i - b.i;
    });
    const parallel = runsInParallel(indexed.map((x) => x.r));
    parallelSeen ||= parallel;
    indexed.forEach(({ r }, pos) => {
      r.order = pos;
      r.previousTestId = !parallel && pos > 0 ? indexed[pos - 1].r.testId : undefined;
    });
  }
  return parallelSeen;
}

/** True when tests on one agent overlap in time (more than 10% of them start before the previous one ended). */
function runsInParallel(sorted: TestResult[]): boolean {
  const timed = sorted.filter((r) => r.startTime && !Number.isNaN(Date.parse(r.startTime)));
  if (timed.length < 3) return false;
  let overlaps = 0;
  let prevEnd = -Infinity;
  for (const r of timed) {
    const start = Date.parse(r.startTime!);
    if (start + 50 < prevEnd) overlaps++; // 50 ms of clock slack
    prevEnd = Math.max(prevEnd, start + (r.durationMs || 0));
  }
  return overlaps / timed.length > 0.1;
}

export { parseTrx, parseJUnit, parseCucumber, looksLikeCucumber, parseCucumberMessages, looksLikeCucumberMessages };
