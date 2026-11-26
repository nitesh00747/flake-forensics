import { spawnSync } from 'node:child_process';
import type { Outcome, TestResult, TestRun } from '../types.js';
import { assignOrder } from '../parsers/index.js';
import { redactResult } from '../redact.js';

/**
 * Pull test results for recent builds straight from Azure DevOps (cloud or Server),
 * so nothing has to change in the pipeline and no extension has to be installed.
 *
 * Auth, in order: AZURE_DEVOPS_PAT (Basic) -> AZURE_DEVOPS_TOKEN (Bearer) -> `az` CLI login.
 */

export interface AdoOptions {
  /** "https://dev.azure.com/myorg", "myorg", or an Azure DevOps Server collection URL */
  org: string;
  project: string;
  /** Pipeline (build definition) id or exact name */
  pipeline: string;
  /** Number of most recent completed builds to read (default 30) */
  builds?: number;
  /** Only builds of this branch, e.g. "main" or "refs/heads/main" */
  branch?: string;
  /** Inject for tests */
  fetchFn?: typeof fetch;
  /** Inject for tests */
  authHeader?: string;
  onProgress?: (msg: string) => void;
}

const API = 'api-version=7.1';
const ADO_RESOURCE = '499b84ac-1321-427f-aa17-267ca6975798'; // Azure DevOps app id for az login tokens

export function orgUrl(org: string): string {
  const o = org.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(o) ? o : `https://dev.azure.com/${o}`;
}

export function resolveAuthHeader(): string {
  if (process.env.AZURE_DEVOPS_PAT) {
    return `Basic ${Buffer.from(`:${process.env.AZURE_DEVOPS_PAT}`).toString('base64')}`;
  }
  if (process.env.AZURE_DEVOPS_TOKEN) return `Bearer ${process.env.AZURE_DEVOPS_TOKEN}`;
  const az = spawnSync('az', ['account', 'get-access-token', '--resource', ADO_RESOURCE, '--query', 'accessToken', '-o', 'tsv'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (az.status === 0 && az.stdout.trim()) return `Bearer ${az.stdout.trim()}`;
  throw new Error(
    'No Azure DevOps credentials. Set AZURE_DEVOPS_PAT (a personal access token with "Test Management: Read" and "Build: Read"), ' +
      'or AZURE_DEVOPS_TOKEN, or sign in with `az login`.',
  );
}

export function mapAdoOutcome(o?: string): Outcome {
  switch ((o ?? '').toLowerCase()) {
    case 'passed':
      return 'passed';
    case 'failed':
    case 'aborted':
    case 'timeout':
    case 'error':
      return 'failed';
    default:
      return 'skipped'; // NotExecuted, Inconclusive, Blocked, NotApplicable, Warning...
  }
}

interface AdoBuild {
  id: number;
  buildNumber: string;
  sourceVersion: string;
  sourceBranch: string;
  startTime?: string;
}
interface AdoTestRun {
  id: number;
  name: string;
  startedDate?: string;
}
interface AdoTestResult {
  automatedTestName?: string;
  automatedTestStorage?: string;
  testCaseTitle?: string;
  outcome?: string;
  durationInMs?: number;
  errorMessage?: string;
  stackTrace?: string;
  computerName?: string;
  startedDate?: string;
}

export async function fetchAdoRuns(opts: AdoOptions): Promise<TestRun[]> {
  const base = `${orgUrl(opts.org)}/${encodeURIComponent(opts.project)}/_apis`;
  const doFetch = opts.fetchFn ?? fetch;
  const auth = opts.authHeader ?? resolveAuthHeader();
  const log = opts.onProgress ?? (() => {});

  const get = async <T>(url: string): Promise<T> => {
    const res = await doFetch(url, { headers: { Authorization: auth, Accept: 'application/json' } });
    if (res.status === 203 || res.status === 401) throw new Error('Azure DevOps rejected the credentials (check the PAT and its scopes).');
    if (!res.ok) throw new Error(`Azure DevOps request failed: ${res.status} ${url}\n${(await res.text()).slice(0, 300)}`);
    return (await res.json()) as T;
  };

  // 1. Pipeline id
  let definitionId = opts.pipeline;
  if (!/^\d+$/.test(definitionId)) {
    const defs = await get<{ value: { id: number; name: string }[] }>(`${base}/build/definitions?name=${encodeURIComponent(opts.pipeline)}&${API}`);
    if (!defs.value.length) throw new Error(`Pipeline "${opts.pipeline}" not found in project ${opts.project}.`);
    definitionId = String(defs.value[0].id);
  }

  // 2. Recent completed builds
  const top = opts.builds ?? 30;
  const branch = opts.branch ? `&branchName=${encodeURIComponent(opts.branch.startsWith('refs/') ? opts.branch : `refs/heads/${opts.branch}`)}` : '';
  const builds = await get<{ value: AdoBuild[] }>(
    `${base}/build/builds?definitions=${definitionId}&statusFilter=completed&queryOrder=finishTimeDescending&$top=${top}${branch}&${API}`,
  );
  log(`Found ${builds.value.length} completed builds`);

  // 3. Test runs and results per build (one TestRun per ADO test run, so reruns in a build count as separate runs on the same commit)
  const out: TestRun[] = [];
  for (const b of [...builds.value].reverse()) {
    const runs = await get<{ value: AdoTestRun[] }>(
      `${base}/test/runs?buildUri=${encodeURIComponent(`vstfs:///Build/Build/${b.id}`)}&includeRunDetails=true&${API}`,
    );
    for (const run of runs.value) {
      const results: AdoTestResult[] = [];
      for (let skip = 0; ; skip += 1000) {
        const page = await get<{ value: AdoTestResult[] }>(`${base}/test/Runs/${run.id}/results?$top=1000&$skip=${skip}&${API}`);
        results.push(...page.value);
        if (page.value.length < 1000) break;
      }
      const runId = `${b.buildNumber}/${run.id}`;
      const mapped: TestResult[] = results.map((r) => {
        const fqn = r.automatedTestName || r.testCaseTitle || 'unknown';
        const parts = fqn.split('.');
        return {
          testId: fqn,
          name: parts.pop() ?? fqn,
          className: parts.join('.') || undefined,
          outcome: mapAdoOutcome(r.outcome),
          durationMs: Math.round(r.durationInMs ?? 0),
          errorMessage: r.errorMessage || undefined,
          stackTrace: r.stackTrace || undefined,
          agent: r.computerName || undefined,
          startTime: r.startedDate,
          runId,
          commit: b.sourceVersion,
        };
      });
      mapped.forEach(redactResult);
      const parallel = assignOrder(mapped);
      out.push({ runId, commit: b.sourceVersion, source: `ado:build ${b.buildNumber} run ${run.id}`, startTime: run.startedDate ?? b.startTime, results: mapped, ...(parallel ? { parallel } : {}) });
      log(`  build ${b.buildNumber}: run "${run.name}" ${mapped.length} results`);
    }
  }
  return out;
}
