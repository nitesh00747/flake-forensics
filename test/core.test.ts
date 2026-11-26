import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { wilson } from '../src/analysis/stats.js';
import { parseTrx, parseTrxDuration } from '../src/parsers/trx.js';
import { parseJUnit } from '../src/parsers/junit.js';
import { checkPatch, findAntiPatterns } from '../src/fix/guardrails.js';
import { scenarioToMethod } from '../src/fix/source-locator.js';
import { runAnalysis } from '../src/pipeline.js';
import { generateAiFix } from '../src/fix/ai-fixer.js';
import { applyPatch, verify } from '../src/fix/apply.js';
import { analyse } from '../src/analysis/detector.js';
import { redactSecrets } from '../src/redact.js';
import { gitConfigEnv } from '../src/integrations/pull-request.js';
import { assignOrder } from '../src/parsers/index.js';
import type { TestResult, TestRun } from '../src/types.js';

const ROOT = join(import.meta.dirname, '..');
const DEMO = join(ROOT, 'demo', 'results');
const REPO = join(ROOT, 'demo', 'sample-repo');

// Make sure demo data exists
execFileSync(process.execPath, ['--import', 'tsx', 'scripts/make-demo.ts'], { cwd: ROOT });

test('wilson interval is wide for small samples and narrow for large', () => {
  const small = wilson(1, 3);
  const large = wilson(100, 300);
  assert.ok(small.high - small.low > 0.5);
  assert.ok(large.high - large.low < 0.12);
  assert.deepEqual(wilson(0, 0), { low: 0, high: 0 });
});

test('TRX duration parsing', () => {
  assert.equal(parseTrxDuration('00:00:01.2340000'), 1234);
  assert.equal(parseTrxDuration('00:01:00'), 60000);
  assert.equal(parseTrxDuration(undefined), 0);
});

test('parses TRX with class names, errors and stdout', () => {
  const xml = readFileSync(join(DEMO, 'nightly-02.trx'), 'utf8');
  const { results } = parseTrx(xml);
  const login = results.find((r) => r.name === 'Login_WithValidUser_ShowsDashboard')!;
  assert.equal(login.testId, 'Contoso.Shop.Tests.LoginTests.Login_WithValidUser_ShowsDashboard');
  assert.equal(login.outcome, 'failed');
  assert.match(login.errorMessage!, /WebDriverTimeoutException/);
  assert.match(login.stdout!, /spinner/);
  assert.equal(login.agent, 'build-agent-02');
});

test('parses JUnit XML (Playwright style)', () => {
  const xml = `<?xml version="1.0"?>
<testsuites><testsuite name="checkout.spec.ts" hostname="worker-1" timestamp="2026-11-01T00:00:00Z">
  <testcase classname="checkout.spec.ts" name="applies coupon" time="2.5">
    <failure message="Error: strict mode violation: getByRole('button') resolved to 2 elements">stack here</failure>
  </testcase>
  <testcase classname="checkout.spec.ts" name="adds item" time="1.1"/>
  <testcase classname="checkout.spec.ts" name="skipped one" time="0"><skipped/></testcase>
</testsuite></testsuites>`;
  const { results } = parseJUnit(xml);
  assert.equal(results.length, 3);
  assert.equal(results[0].outcome, 'failed');
  assert.match(results[0].errorMessage!, /strict mode violation/);
  assert.equal(results[1].outcome, 'passed');
  assert.equal(results[2].outcome, 'skipped');
  assert.equal(results[0].durationMs, 2500);
});

test('demo: finds every planted flaky test with the right root cause', () => {
  const { report } = runAnalysis({ paths: [DEMO], repo: REPO });
  const cause = (name: string) => report.flaky.find((f) => f.name === name)?.rootCause;
  assert.equal(cause('Login_WithValidUser_ShowsDashboard'), 'timing');
  assert.equal(cause('Dashboard_ShowsRecentOrders'), 'timing');
  assert.equal(cause('ApplyCoupon_DiscountShown'), 'selector');
  assert.equal(cause('CreateAccount_NewCustomer'), 'test-data');
  assert.equal(cause('UpdateAddress_Persists'), 'order-dependency');
  assert.equal(cause('ExportPdf_Downloads'), 'environment');
  assert.equal(cause('Renewal_PriceCalculated'), 'possible-app-bug');
  assert.equal(report.flaky.length, 7);
  assert.deepEqual(report.broken.map((b) => b.name), ['Refund_FullAmount']);
  assert.equal(report.stableCount, 13);
});

test('demo: co-failing tests are linked and divergence is found', () => {
  const { report } = runAnalysis({ paths: [DEMO], repo: REPO });
  const login = report.flaky.find((f) => f.name === 'Login_WithValidUser_ShowsDashboard')!;
  assert.ok(login.coFailsWith.some((t) => t.endsWith('Dashboard_ShowsRecentOrders')));
  assert.equal(login.divergence.firstDivergence, 'Loading spinner still visible after 30s');
  assert.ok(login.divergence.avgFailDurationMs > login.divergence.avgPassDurationMs * 5);
  assert.equal(login.suggestion?.source?.file.replaceAll('\\', '/'), 'Tests/LoginTests.cs');
  assert.ok(login.suggestion?.steps.some((s) => s.includes('Thread.Sleep') || s.includes('Fixed sleep')));
});

test('a single regression followed by a fix is not called flaky', () => {
  const { report } = runAnalysis({ paths: [DEMO] });
  // Refund fails everywhere: broken, never flaky
  assert.ok(!report.flaky.some((f) => f.name === 'Refund_FullAmount'));
});

const mkRun = (i: number, outcome: 'passed' | 'failed', commit = 'unknown'): TestRun => ({
  runId: `r${i}`,
  commit,
  source: 'x',
  startTime: `2026-11-${String(10 + i).padStart(2, '0')}T00:00:00Z`,
  results: [{ testId: 'T.A', name: 'A', outcome, durationMs: 1000, runId: `r${i}`, commit, errorMessage: outcome === 'failed' ? 'boom' : undefined }],
});

test('without commit info, a regression that was fixed is not flaky; repeated flips are', () => {
  const regression = ['passed', 'passed', 'failed', 'failed', 'passed', 'passed'] as const;
  const r1 = analyse(regression.map((o, i) => mkRun(i, o)));
  assert.equal(r1.flaky.length, 0);
  assert.ok(r1.warnings.some((w) => /commit information/.test(w)));
  const flips = ['passed', 'failed', 'passed', 'failed', 'passed', 'passed'] as const;
  assert.equal(analyse(flips.map((o, i) => mkRun(i, o))).flaky.length, 1);
  // with a known commit, one pass + one fail on it is enough
  assert.equal(analyse(regression.map((o, i) => mkRun(i, o, 'abc123'))).flaky.length, 1);
});

test('a retry that passes inside one run is flaky even without commit info', () => {
  const run = mkRun(1, 'failed');
  run.results.push({ ...run.results[0], outcome: 'passed', errorMessage: undefined });
  const report = analyse([run, mkRun(2, 'passed'), mkRun(3, 'passed')]);
  assert.equal(report.flaky.length, 1);
  assert.equal(report.flaky[0].sameCommitEvidence, true);
});

test('parallel tests on one agent get no predecessor', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, s)).toISOString();
  const r = (id: string, s: number): TestResult => ({ testId: id, name: id, outcome: 'passed', durationMs: 10_000, runId: 'r', commit: 'c', agent: 'a1', startTime: at(s) });
  const serial = [r('A', 0), r('B', 11), r('C', 22)];
  assert.equal(assignOrder(serial), false);
  assert.equal(serial[2].previousTestId, 'B');
  const parallel = [r('A', 0), r('B', 1), r('C', 2), r('D', 12)];
  assert.equal(assignOrder(parallel), true);
  assert.ok(parallel.every((x) => x.previousTestId === undefined));
});

test('guardrails reject lazy fixes', () => {
  const orig = 'driver.FindElement(By.Id("x")).Click();\nAssert.That(a, Is.True);';
  assert.ok(checkPatch(orig, 'Thread.Sleep(5000);\n' + orig).some((r) => /sleep/i.test(r)));
  assert.ok(checkPatch('var w = new WebDriverWait(d, TimeSpan.FromSeconds(10));', 'var w = new WebDriverWait(d, TimeSpan.FromSeconds(60));').some((r) => /timeout/i.test(r)));
  assert.ok(checkPatch('[Test]\npublic void A(){ Assert.That(x, Is.True); }', '[Test, Retry(3)]\npublic void A(){ Assert.That(x, Is.True); }').some((r) => /retr/i.test(r)));
  assert.ok(checkPatch('Assert.That(a, Is.EqualTo(1));', '// removed').some((r) => /assert/i.test(r)));
  assert.ok(checkPatch('[Test]', '[Test, Ignore("flaky")]').some((r) => /skip|ignore/i.test(r)));
  assert.ok(checkPatch('DoThing();', 'try { DoThing(); } catch { }').some((r) => /catch/i.test(r)));
  // A good fix passes
  const good = 'var wait = new WebDriverWait(driver, TimeSpan.FromSeconds(10));\nwait.Until(ExpectedConditions.ElementToBeClickable(By.Id("x"))).Click();\nAssert.That(a, Is.True);';
  assert.deepEqual(checkPatch(orig, good), []);
});

test('anti-pattern scan ignores FindElement inside a wait', () => {
  const snippet = '  10  Thread.Sleep(3000);\n  11  var e = wait.Until(d => d.FindElement(By.Id("a")));\n  12  driver.FindElement(By.Id("b")).Click();';
  const found = findAntiPatterns(snippet);
  assert.deepEqual(found.map((f) => f.line), [10, 12]);
});

test('Reqnroll scenario names map to generated method names', () => {
  assert.equal(scenarioToMethod(' Register a new customer'), 'RegisterANewCustomer');
});

test('AI fixer: accepts a good patch, retries after a lazy one', async () => {
  const work = mkdtempSync(join(tmpdir(), 'ff-'));
  cpSync(REPO, work, { recursive: true });
  const { report } = runAnalysis({ paths: [DEMO], repo: work });
  const login = report.flaky.find((f) => f.name === 'Login_WithValidUser_ShowsDashboard')!;

  const responses = [
    // 1st answer: lazy, raises timeout -> must be rejected
    { file: 'Tests/LoginTests.cs', search: 'TimeSpan.FromSeconds(30)', replace: 'TimeSpan.FromSeconds(90)', explanation: 'more time' },
    // 2nd answer: real fix
    {
      file: 'Tests/LoginTests.cs',
      search: '            Thread.Sleep(3000); // give the dashboard time to load\n',
      replace: '            new WebDriverWait(Driver, TimeSpan.FromSeconds(10)).Until(d => d.FindElements(By.CssSelector(".spinner")).Count == 0);\n',
      explanation: 'Wait for the spinner to disappear instead of sleeping.',
    },
  ];
  let calls = 0;
  const fakeClient = {
    messages: {
      create: async () => ({ content: [{ type: 'text', text: JSON.stringify(responses[calls++]) }] }),
    },
  } as any;

  const result = await generateAiFix(login, login.suggestion!.source!, work, { client: fakeClient });
  assert.equal(calls, 2);
  assert.ok(result.patch);
  assert.match(result.patch!.replace, /spinner/);

  applyPatch(work, result.patch!);
  const after = readFileSync(join(work, 'Tests/LoginTests.cs'), 'utf8');
  assert.ok(!after.includes('Thread.Sleep'));
});

test('verify runs the command repeatedly and stops at the first failure', () => {
  const ok = verify('node -e "process.exit(0)"', 5, { test: 'a', name: 'a' }, ROOT);
  assert.equal(ok.passed, true);
  assert.equal(ok.passes, 5);
  const bad = verify('node -e "process.exit(1)"', 5, { test: 'a', name: 'a' }, ROOT);
  assert.equal(bad.passed, false);
  assert.equal(bad.runs, 1);
});

test('guard flags lazy changes in a git diff', async () => {
  const { guardDiff } = await import('../src/fix/guard-diff.js');
  const diff = [
    'diff --git a/Tests/LoginTests.cs b/Tests/LoginTests.cs',
    '--- a/Tests/LoginTests.cs',
    '+++ b/Tests/LoginTests.cs',
    '@@ -20 +20,2 @@',
    '-            var wait = new WebDriverWait(Driver, TimeSpan.FromSeconds(30));',
    '+            Thread.Sleep(2000);',
    '+            var wait = new WebDriverWait(Driver, TimeSpan.FromSeconds(60));',
    'diff --git a/README.md b/README.md',
    '--- a/README.md',
    '+++ b/README.md',
    '@@ -1 +1 @@',
    '-old',
    '+Thread.Sleep(1) in docs is fine',
  ].join('\n');
  const findings = guardDiff(diff);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, 'Tests/LoginTests.cs');
  assert.ok(findings[0].reasons.some((r) => /sleep/i.test(r)));
  assert.ok(findings[0].reasons.some((r) => /timeout/i.test(r)));
});

test('guard also checks new, untracked files', async () => {
  const { guardWorkingTree } = await import('../src/fix/guard-diff.js');
  const dir = mkdtempSync(join(tmpdir(), 'ff-guard-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  writeFileSync(join(dir, 'helper.ts'), 'export async function settle() {\n  await page.waitForTimeout(3000);\n}\n');
  const findings = guardWorkingTree(dir);
  assert.equal(findings[0]?.file, 'helper.ts');
  assert.ok(findings[0].reasons.some((r) => /sleep|wait/i.test(r)));
});

test('secrets in test logs are redacted when results are loaded', () => {
  const out = redactSecrets('POST https://bob:hunter22@api.test/x Authorization: Bearer abcdefghijklmnop12 password=Sup3rSecret! token ghp_abcdefghijklmnopqrstuvwxyz0123 ok')!;
  for (const leaked of ['hunter22', 'abcdefghijklmnop12', 'Sup3rSecret', 'ghp_abcdefghijklmnopqrstuvwxyz0123']) assert.ok(!out.includes(leaked), out);
  assert.ok(out.includes('POST https://') && out.endsWith(' ok'));
  // ordinary failures are untouched
  const err = "Unable to locate element: {\"method\":\"css selector\",\"selector\":\"#login\"}";
  assert.equal(redactSecrets(err), err);
});

test('the Azure DevOps push token goes through env, not the command line', () => {
  const env = gitConfigEnv({ 'http.extraheader': 'AUTHORIZATION: bearer T0K' }, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c' });
  assert.equal(env.GIT_CONFIG_COUNT, '2');
  assert.equal(env.GIT_CONFIG_KEY_1, 'http.extraheader');
  assert.equal(env.GIT_CONFIG_VALUE_1, 'AUTHORIZATION: bearer T0K');
  assert.equal(env.GIT_CONFIG_KEY_0, 'a.b');
});
