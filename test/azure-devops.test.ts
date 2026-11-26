import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAdoRuns, mapAdoOutcome, orgUrl } from '../src/integrations/azure-devops.js';
import { analyse } from '../src/analysis/detector.js';

test('org URL normalisation', () => {
  assert.equal(orgUrl('contoso'), 'https://dev.azure.com/contoso');
  assert.equal(orgUrl('https://dev.azure.com/contoso/'), 'https://dev.azure.com/contoso');
  assert.equal(orgUrl('https://tfs.corp.local/tfs/DefaultCollection'), 'https://tfs.corp.local/tfs/DefaultCollection');
});

test('outcome mapping', () => {
  assert.equal(mapAdoOutcome('Passed'), 'passed');
  assert.equal(mapAdoOutcome('Failed'), 'failed');
  assert.equal(mapAdoOutcome('Timeout'), 'failed');
  assert.equal(mapAdoOutcome('NotExecuted'), 'skipped');
});

test('fetches builds, runs and results, and they feed the analysis', async () => {
  const calls: string[] = [];
  // 6 builds on one commit; LoginTest fails in builds 2 and 5
  const builds = [6, 5, 4, 3, 2, 1].map((n) => ({ id: 100 + n, buildNumber: `20261120.${n}`, sourceVersion: 'abc123', sourceBranch: 'refs/heads/main' }));
  const fakeFetch = (async (url: string, init: any) => {
    calls.push(url);
    assert.match(init.headers.Authorization, /^Basic /);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.includes('/build/definitions?name=Nightly%20UI')) return json({ value: [{ id: 42, name: 'Nightly UI' }] });
    if (url.includes('/build/builds?definitions=42')) {
      assert.match(url, /branchName=refs%2Fheads%2Fmain/);
      return json({ value: builds });
    }
    const m = /buildUri=vstfs%3A%2F%2F%2FBuild%2FBuild%2F(\d+)/.exec(url);
    if (m) return json({ value: [{ id: Number(m[1]) * 10, name: 'UI tests' }] });
    const r = /Runs\/(\d+)\/results/.exec(url);
    if (r) {
      const build = Number(r[1]) / 10 - 100;
      const fail = build === 2 || build === 5;
      return json({
        value: [
          {
            automatedTestName: 'Contoso.Tests.LoginTests.Login_Works',
            outcome: fail ? 'Failed' : 'Passed',
            durationInMs: fail ? 30500 : 4000,
            errorMessage: fail ? 'OpenQA.Selenium.WebDriverTimeoutException : Timed out after 30 seconds' : '',
            computerName: 'agent-1',
            startedDate: `2026-11-2${build}T01:00:00Z`,
          },
          { automatedTestName: 'Contoso.Tests.CartTests.Add_Works', outcome: 'Passed', durationInMs: 900, computerName: 'agent-1', startedDate: `2026-11-2${build}T01:01:00Z` },
        ],
      });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  const runs = await fetchAdoRuns({
    org: 'contoso',
    project: 'Shop',
    pipeline: 'Nightly UI',
    branch: 'main',
    builds: 6,
    fetchFn: fakeFetch,
    authHeader: 'Basic xyz',
  });

  assert.equal(runs.length, 6);
  assert.equal(runs[0].runId, '20261120.1/1010'); // oldest first
  assert.ok(calls[0].startsWith('https://dev.azure.com/contoso/Shop/_apis/build/definitions'));
  const login = runs.flatMap((r) => r.results).filter((r) => r.name === 'Login_Works');
  assert.equal(login.filter((r) => r.outcome === 'failed').length, 2);
  assert.equal(login[0].className, 'Contoso.Tests.LoginTests');

  const report = analyse(runs);
  assert.equal(report.flaky.length, 1);
  assert.equal(report.flaky[0].rootCause, 'timing');
  assert.equal(report.flaky[0].sameCommitEvidence, true);
});

test('rejected credentials give a clear message', async () => {
  const fakeFetch = (async () => new Response('', { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(
    fetchAdoRuns({ org: 'x', project: 'y', pipeline: '1', fetchFn: fakeFetch, authHeader: 'Basic z' }),
    /rejected the credentials/,
  );
});
