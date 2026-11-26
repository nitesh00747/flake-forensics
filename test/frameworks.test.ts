import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { detectFrameworks, fillTemplate, gatherFacts, leafTitle, profileFor } from '../src/frameworks/index.js';
import { classify } from '../src/analysis/classifier.js';
import { computeDivergence } from '../src/analysis/divergence.js';
import { checkPatch, findAntiPatterns } from '../src/fix/guardrails.js';
import { locateStepDefinition, locateTest } from '../src/fix/source-locator.js';
import { loadRuns, parseCucumber } from '../src/parsers/index.js';
import { runAnalysis } from '../src/pipeline.js';
import type { TestResult } from '../src/types.js';

const ROOT = join(import.meta.dirname, '..');

function repoWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'ff-fw-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}
const pkg = (deps: Record<string, string>, scripts: Record<string, string> = {}) => JSON.stringify({ devDependencies: deps, scripts });
const top = (dir: string) => detectFrameworks(dir).filter((d) => !d.profile.bddRunner)[0]?.profile;

test('detects JS frameworks from package.json and config files', () => {
  assert.equal(top(repoWith({ 'package.json': pkg({ '@playwright/test': '1.48.0' }) }))?.id, 'playwright-js');
  assert.equal(top(repoWith({ 'package.json': pkg({ cypress: '13.15.0' }) }))?.id, 'cypress');
  assert.equal(top(repoWith({ 'package.json': pkg({ '@wdio/cli': '9.0.0' }), 'wdio.conf.ts': '' }))?.id, 'webdriverio');
  assert.equal(top(repoWith({ 'package.json': pkg({ testcafe: '3.6.2' }) }))?.id, 'testcafe');
  assert.equal(top(repoWith({ 'cypress.config.ts': 'export default {}' }))?.id, 'cypress');
});

test('detects .NET, Java and Python frameworks', () => {
  assert.equal(top(repoWith({ 'Tests/Ui.Tests.csproj': '<PackageReference Include="Selenium.WebDriver" />' }))?.id, 'selenium-csharp');
  assert.equal(top(repoWith({ 'Tests/Ui.Tests.csproj': '<PackageReference Include="Microsoft.Playwright.NUnit" />' }))?.id, 'playwright-dotnet');
  assert.equal(top(repoWith({ 'pom.xml': '<artifactId>selenium-java</artifactId>' }))?.id, 'selenium-java');
  assert.equal(top(repoWith({ 'requirements.txt': 'pytest==8.3.3\nselenium==4.25.0' }))?.id, 'selenium-python');
  assert.equal(top(repoWith({ 'requirements.txt': 'pytest-playwright==0.5.2' }))?.id, 'playwright-python');
  assert.equal(top(repoWith({ 'README.md': 'nothing here' })), undefined);
});

test('run-one-test commands per framework', () => {
  const cmd = (files: Record<string, string>, v: Parameters<typeof fillTemplate>[1]) => {
    const facts = gatherFacts(repoWith(files));
    const p = detectFrameworks(facts)[0].profile;
    return fillTemplate(p.runOneTest!(facts)!, v, 'posix');
  };
  assert.equal(cmd({ 'package.json': pkg({ '@playwright/test': '1' }) }, { test: 'x', name: 'Checkout › applies coupon (1.5)' }), 'npx playwright test -g "applies coupon \\(1\\.5\\)"');
  assert.equal(cmd({ 'package.json': pkg({ cypress: '13' }) }, { test: 'x', name: 'y', file: 'cypress/e2e/cart.cy.ts' }), 'npx cypress run --spec "cypress/e2e/cart.cy.ts"');
  assert.equal(cmd({ 'pom.xml': '<artifactId>selenium-java</artifactId>' }, { test: 'com.acme.LoginTest.validLogin', name: 'validLogin()', className: 'com.acme.LoginTest' }), 'mvn -q test -Dtest="LoginTest#validLogin"');
  assert.equal(cmd({ 'build.gradle': "testImplementation 'org.seleniumhq.selenium:selenium-java'" }, { test: 'com.acme.LoginTest.validLogin', name: 'validLogin' }), './gradlew test --tests "com.acme.LoginTest.validLogin"');
  assert.equal(cmd({ 'requirements.txt': 'selenium' }, { test: 'tests.test_login.test_valid', name: 'test_valid[chrome]', file: 'tests/test_login.py' }), 'pytest "tests/test_login.py" -k "test_valid"');
  assert.equal(cmd({ 'package.json': pkg({ '@cucumber/cucumber': '10' }, { 'test:ui': 'cucumber-js -p ui' }) }, { test: 'F > S', name: 'Apply a coupon (10%)' }), 'npm run test:ui -- --name "Apply a coupon \\(10%\\)"');
});

test('test names from CI reports cannot inject shell code', () => {
  const evil = { test: 'Ns.Login`touch /tmp/pwned`', name: 'Login $(touch /tmp/pwned) "x" \\' };
  // posix: every special character is escaped inside the quotes
  assert.equal(fillTemplate('dotnet test --filter "FullyQualifiedName={test}"', evil, 'posix'), 'dotnet test --filter "FullyQualifiedName=Ns.Login\\`touch /tmp/pwned\\`"');
  assert.equal(fillTemplate('run "{name}"', evil, 'posix'), 'run "Login \\$(touch /tmp/pwned) \\"x\\" \\\\"');
  // a placeholder the user left unquoted gets quoted
  assert.equal(fillTemplate('run {title}', { test: 't', name: 'a; rm -rf ~' }, 'posix'), 'run "a; rm -rf ~"');
  // cmd.exe: % and " can't be escaped; regex values swap them for ".", others are refused
  assert.equal(fillTemplate('cucumber-js --name "{titleRe}"', { test: 't', name: 'Pay 100% "now"' }, 'cmd'), 'cucumber-js --name "Pay 100. .now."');
  assert.throws(() => fillTemplate('run "{test}"', { test: 'a%PATH%', name: 'n' }, 'cmd'), /cmd\.exe/);
  assert.equal(fillTemplate('run "{test}"', { test: 'a & b | c', name: 'n' }, 'cmd'), 'run "a & b | c"');
});

test('escaped commands really run the literal test name (posix)', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-inj-'));
  const marker = join(dir, 'pwned');
  const name = `x\`touch ${marker}\` $(touch ${marker}) "q" \\ end`;
  const cmd = fillTemplate('printf %s "{test}"', { test: name, name: 'n' }, 'posix');
  const out = execFileSync('sh', ['-c', cmd]).toString();
  assert.equal(out, name);
  assert.equal(existsSync(marker), false);
});

test('leaf titles drop describe blocks and parameters', () => {
  assert.equal(leafTitle('Checkout › Coupons › applies coupon'), 'applies coupon');
  assert.equal(leafTitle('test_login[chrome-1]'), 'test_login');
  assert.equal(leafTitle('Checkout > Place an order'), 'Place an order');
  assert.equal(leafTitle('Login_Works("a",1)'), 'Login_Works');
  assert.equal(leafTitle('validLogin()'), 'validLogin');
  assert.equal(leafTitle('Rate by state (line 10)'), 'Rate by state');
  assert.equal(leafTitle('Apply a coupon (10%)'), 'Apply a coupon (10%)');
});

test('profileFor picks the framework matching the file language', () => {
  const dir = repoWith({ 'package.json': pkg({ cypress: '13', '@cucumber/cucumber': '10' }), 'api/Api.Tests.csproj': '<PackageReference Include="Selenium.WebDriver" />' });
  const detected = detectFrameworks(dir);
  assert.equal(profileFor('cypress/e2e/a.cy.ts', detected).id, 'cypress');
  assert.equal(profileFor('Tests/LoginTests.cs', detected).id, 'selenium-csharp');
  assert.equal(profileFor('features/a.feature', detected).id, 'cypress'); // BDD runner is never the UI profile
});

/** 3 failures with this message + 3 passes, classified */
function causeOf(message: string): string {
  const mk = (i: number, failed: boolean): TestResult => ({
    testId: 'T', name: 'T', outcome: failed ? 'failed' : 'passed', durationMs: 1000, runId: `r${i}`, commit: 'c', errorMessage: failed ? message : undefined,
  });
  const results = [0, 1, 2, 3, 4, 5].map((i) => mk(i, i % 2 === 0));
  return classify(results, computeDivergence(results)).rootCause;
}

test('classifies error text from every supported framework', () => {
  const cases: [string, string][] = [
    ['AssertionError: Timed out retrying after 4000ms: Expected to find element: `[data-cy=order-total]`, but never found it.', 'timing'],
    ['CypressError: Timed out retrying after 4050ms: `cy.click()` failed because this element is being covered by another element: <div class="spinner">', 'timing'],
    ['The following error originated from your application code, not from Cypress. > Cannot read properties of undefined', 'possible-app-bug'],
    ['element ("#submit") still not clickable after 5000ms', 'timing'],
    ['stale element reference: stale element not found in the current frame', 'timing'],
    ['The specified selector does not match any element in the DOM tree.', 'selector'],
    ["Error: strict mode violation: getByRole('button', { name: 'Apply' }) resolved to 2 elements", 'selector'],
    ['TimeoutError: locator.click: Timeout 30000ms exceeded.', 'timing'],
    ['org.openqa.selenium.TimeoutException: Expected condition failed: waiting for visibility of element located by By.id: order-total', 'timing'],
    ['selenium.common.exceptions.NoSuchElementException: Message: no such element: Unable to locate element: {"method":"css selector"}', 'selector'],
    ['sqlalchemy.exc.IntegrityError: (psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint', 'test-data'],
    ['java.net.ConnectException: Connection refused (Connection refused)', 'environment'],
    ['selenium.common.exceptions.SessionNotCreatedException: Message: session not created: This version of ChromeDriver only supports Chrome version 129', 'environment'],
  ];
  for (const [msg, expected] of cases) assert.equal(causeOf(msg), expected, msg);
});

test('guardrails catch lazy fixes in every language', () => {
  const lazy: [string, string][] = [
    ["cy.get('[data-cy=go]').click();", "cy.wait(5000);\ncy.get('[data-cy=go]').click();"],
    ['await $("#go").click();', 'await browser.pause(3000);\nawait $("#go").click();'],
    ["await t.click('#go');", "await t.wait(2000);\nawait t.click('#go');"],
    ['driver.findElement(By.id("go")).click();', 'Thread.sleep(2000);\ndriver.findElement(By.id("go")).click();'],
    ['def test_go(page):\n    page.click("#go")', 'def test_go(page):\n    time.sleep(2)\n    page.click("#go")'],
    ['def test_go(page):\n    assert x', '@pytest.mark.flaky(reruns=3)\ndef test_go(page):\n    assert x'],
    ['@Test\npublic void go() { assertEquals(1, x); }', '@Test(retryAnalyzer = Retry.class)\npublic void go() { assertEquals(1, x); }'],
    ["test('go', async () => { expect(x).toBe(1); });", "test.fixme('go', async () => { expect(x).toBe(1); });"],
    ['@Test\nvoid go() { assertEquals(1, x); }', '@Ignore\n@Test\nvoid go() { assertEquals(1, x); }'],
    ['    do_thing()', '    try:\n        do_thing()\n    except Exception:\n        pass'],
    ['wait = WebDriverWait(driver, 10)', 'wait = WebDriverWait(driver, 30)'],
    ['new WebDriverWait(driver, Duration.ofSeconds(10));', 'new WebDriverWait(driver, Duration.ofSeconds(30));'],
    ["cy.get('[data-cy=order-total]', { timeout: 4000 })", "cy.get('[data-cy=order-total]', { timeout: 20000 })"],
    ['assertThat(total).isEqualTo(10);', '// assertion removed'],
  ];
  for (const [before, after] of lazy) assert.ok(checkPatch(before, after).length > 0, `not caught: ${after}`);

  const good: [string, string][] = [
    ["cy.get('[data-cy=go]').click();", "cy.intercept('POST', '/api/order').as('order');\ncy.get('[data-cy=go]').click();\ncy.wait('@order');"],
    ["await t.click(Selector('button').nth(2));", "await t.click(Selector('button').withText('Apply'));"],
    ['time.sleep(2)\npage.click("#go")', 'expect(page.locator(".spinner")).to_be_hidden()\npage.click("#go")'],
  ];
  for (const [before, after] of good) assert.deepEqual(checkPatch(before, after), [], after);
});

test('anti-pattern scan understands JS, Java and Python', () => {
  const snippet = [
    '  10  cy.wait(3000);',
    "  11  cy.get('.btn').eq(2).click({ force: true });",
    '  12  Thread.sleep(500);',
    '  13  time.sleep(1)',
    "  14  cy.wait('@order');",
  ].join('\n');
  const lines = findAntiPatterns(snippet).map((a) => a.line);
  assert.deepEqual(lines, [10, 11, 12, 13]);
});

test('locator finds Python, Playwright and Cucumber tests and step definitions', () => {
  const dir = repoWith({
    'tests/test_login.py': 'import pytest\n\ndef test_valid_login(page):\n    page.goto("/")\n',
    'tests/checkout.spec.ts': "import { test } from '@playwright/test';\ntest.describe('Checkout', () => {\n  test('applies coupon', async ({ page }) => {\n    await page.goto('/');\n  });\n});\n",
    'features/checkout.feature': 'Feature: Checkout\n  Scenario: Place an order\n    When I submit\n',
    'features/steps/checkout.steps.js': "const { When } = require('@cucumber/cucumber');\n\nWhen('I submit', async function () {\n  await this.t.click('#go');\n});\n",
    'src/test/java/com/acme/CheckoutSteps.java': 'public class CheckoutSteps {\n  @When("I submit")\n  public void submitQuote() {\n    click();\n  }\n}\n',
  });
  assert.equal(locateTest(dir, 'tests.test_login.test_valid_login', 'test_valid_login[chromium]')?.line, 3);
  assert.equal(locateTest(dir, 'x', 'Checkout › applies coupon', 'tests/checkout.spec.ts')?.file.replaceAll('\\', '/'), 'tests/checkout.spec.ts');
  assert.equal(locateTest(dir, 'Checkout > Place an order', 'Place an order')?.line, 2);
  assert.equal(locateStepDefinition(dir, 'features/steps/checkout.steps.js:3')?.line, 3);
  assert.equal(locateStepDefinition(dir, '/home/ci/agent/_work/1/s/features/steps/checkout.steps.js:3')?.line, 3);
  assert.equal(locateStepDefinition(dir, 'com.acme.CheckoutSteps.submitQuote()')?.file.replaceAll('\\', '/'), 'src/test/java/com/acme/CheckoutSteps.java');
});

test('Cucumber JSON: backgrounds, outlines, hooks and failing step', () => {
  const json = JSON.stringify([
    {
      name: 'Checkout',
      uri: 'features/checkout.feature',
      elements: [
        { type: 'background', name: '', steps: [{ keyword: 'Given ', name: 'I am logged in', result: { status: 'passed', duration: 1e9 } }] },
        {
          type: 'scenario', name: 'Rate by state', line: 10,
          steps: [
            { keyword: 'Before', hidden: true, result: { status: 'passed', duration: 1e8 } },
            { keyword: 'When ', name: 'I ship to "FL"', match: { location: 'com.acme.CheckoutSteps.shipTo(String)' }, result: { status: 'failed', duration: 2e9, error_message: 'org.openqa.selenium.TimeoutException: waited 10s' } },
            { keyword: 'Then ', name: 'I see FL', result: { status: 'skipped' } },
          ],
        },
        { type: 'background', name: '', steps: [{ keyword: 'Given ', name: 'I am logged in', result: { status: 'passed', duration: 1e9 } }] },
        { type: 'scenario', name: 'Rate by state', line: 11, steps: [{ keyword: 'When ', name: 'I ship to "GA"', result: { status: 'passed', duration: 1e9 } }] },
        { type: 'scenario', name: 'Pending one', line: 20, steps: [{ keyword: 'When ', name: 'todo', result: { status: 'undefined' } }] },
      ],
    },
  ]);
  const { results } = parseCucumber(json);
  assert.equal(results.length, 3);
  assert.equal(results[0].testId, 'Checkout > Rate by state (line 10)');
  assert.equal(results[0].outcome, 'failed');
  assert.equal(results[0].durationMs, 3100);
  assert.deepEqual(results[0].failedStep, { text: 'When I ship to "FL"', location: 'com.acme.CheckoutSteps.shipTo(String)' });
  assert.match(results[0].stdout!, /^Given I am logged in \[passed\]\nWhen I ship to "FL" \[failed\]\nThen I see FL \[skipped\]$/);
  assert.equal(results[1].outcome, 'passed');
  assert.equal(results[2].outcome, 'skipped');
});

test('result folders: non-report JSON is skipped, a named non-report file is an error', () => {
  const dir = repoWith({
    'results/run1.cucumber.json': JSON.stringify([{ name: 'F', elements: [{ type: 'scenario', name: 'S', steps: [{ keyword: 'When ', name: 'x', result: { status: 'passed' } }] }] }]),
    'results/run1.cucumber.json.meta.json': '{"commit":"abc"}',
    'results/package.json': '{}',
    'results/settings.json': '{"theme":"dark"}',
    'results/notes.xml': '<notes/>',
  });
  const runs = loadRuns([join(dir, 'results')]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].commit, 'abc');
  assert.throws(() => loadRuns([join(dir, 'results/settings.json')]), /Unrecognised result format/);
});

test('TestCafe + Cucumber demo: causes, failing step, framework and run command', () => {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/make-demo-cucumber.ts'], { cwd: ROOT });
  const { report } = runAnalysis({ paths: [join(ROOT, 'demo/cucumber/results')], repo: join(ROOT, 'demo/cucumber/sample-repo') });
  const byName = (n: string) => report.flaky.find((f) => f.name === n)!;
  assert.equal(byName('Place an order').rootCause, 'timing');
  assert.equal(byName('Apply a coupon').rootCause, 'selector');
  assert.equal(byName('Register a new customer').rootCause, 'test-data');
  assert.equal(byName('Subscription renewal price is calculated').rootCause, 'possible-app-bug');
  assert.deepEqual(report.broken.map((b) => b.name), ['Cancel an order']);
  assert.equal(report.stableCount, 2); // both Scenario Outline rows

  const order = byName('Place an order');
  assert.equal(order.failedStep?.text, 'And I submit the order');
  assert.equal(order.suggestion?.framework, 'TestCafe');
  assert.equal(order.suggestion?.source?.file.replaceAll('\\', '/'), 'features/step_definitions/checkout.steps.js');
  assert.equal(order.suggestion?.runCommand, 'npm run test:ui -- --name "Place an order"');
  assert.ok(order.suggestion?.steps.some((s) => s.includes('t.wait(3000)')));
  assert.ok(byName('Apply a coupon').suggestion?.steps.some((s) => s.includes('.nth(2)')));
  assert.deepEqual(report.frameworks, ['TestCafe', 'Cucumber (JS)']);
});

test('C# demo now reports its framework and run command', () => {
  const { report } = runAnalysis({ paths: [join(ROOT, 'demo/results')], repo: join(ROOT, 'demo/sample-repo') });
  const login = report.flaky.find((f) => f.name === 'Login_WithValidUser_ShowsDashboard')!;
  assert.deepEqual(report.frameworks, ['Selenium (C#)']);
  assert.equal(login.suggestion?.runCommand, 'dotnet test --no-build --filter "FullyQualifiedName=Contoso.Shop.Tests.LoginTests.Login_WithValidUser_ShowsDashboard"');
});
