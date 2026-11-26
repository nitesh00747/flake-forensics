import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseBddTrace } from '../src/parsers/bdd-trace.js';
import { parseTrx } from '../src/parsers/trx.js';
import { looksLikeCucumberMessages, parseCucumberMessages } from '../src/parsers/cucumber-messages.js';
import { expressionToRegex, findStepDefinitions, locateStepByText } from '../src/fix/step-lookup.js';
import { loadRuns } from '../src/parsers/index.js';
import { runAnalysis } from '../src/pipeline.js';

function repoWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'ff-bdd-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/* ------------------------------------------------ Reqnroll / SpecFlow trace */

const TRACE_FAIL = `Given I am logged in as a customer
-> done: LoginSteps.GivenIAmLoggedInAsAnAgent() (1.2s)
When I enter shipping zip "33101"
-> done: CheckoutSteps.WhenIEnterShippingZip("33101") (0.8s)
And I submit the order
Pricing spinner still visible
-> error: Timed out after 10 seconds (10.1s)
Then I see the order total
-> skipped because of previous errors`;

const TRACE_PASS = `Given I am logged in as a customer
-> done: LoginSteps.GivenIAmLoggedInAsAnAgent() (1.1s)
When I enter shipping zip "33101"
-> done: CheckoutSteps.WhenIEnterShippingZip("33101") (0.7s)
And I submit the order
-> done: CheckoutSteps.WhenISubmitTheOrder() (2.0s)
Then I see the order total
-> done: CheckoutSteps.ThenISeeTheOrderTotal() (0.1s)`;

test('Reqnroll / SpecFlow step trace: steps, statuses, failing step', () => {
  const t = parseBddTrace(TRACE_FAIL)!;
  assert.deepEqual(t.steps.map((s) => s.status), ['done', 'done', 'error', 'skipped']);
  assert.equal(t.steps[0].binding, 'LoginSteps.GivenIAmLoggedInAsAnAgent()');
  assert.deepEqual(t.failedStep, { text: 'And I submit the order' });
  assert.equal(parseBddTrace('just some console output'), undefined);
  assert.equal(parseBddTrace('Given x\n-> No matching step definition found for the step.')?.steps[0].status, 'undefined');
});

function reqnrollTrx(run: number, fail: boolean): string {
  const id = (n: number) => `00000000-0000-0000-0000-${String(run * 10 + n).padStart(12, '0')}`;
  return `<?xml version="1.0" encoding="utf-8"?>
<TestRun id="${id(0)}" xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Times start="2026-11-${10 + run}T01:00:00Z" />
  <Results>
    <UnitTestResult testId="${id(1)}" testName="PlaceAnOrder" computerName="agent-1" duration="00:00:04" outcome="${fail ? 'Failed' : 'Passed'}">
      <Output><StdOut>${esc(fail ? TRACE_FAIL : TRACE_PASS)}</StdOut>${fail ? '<ErrorInfo><Message>OpenQA.Selenium.WebDriverTimeoutException : Timed out after 10 seconds</Message></ErrorInfo>' : ''}</Output>
    </UnitTestResult>
    <UnitTestResult testId="${id(2)}" testName="ShippingRegion(&quot;33101&quot;,&quot;FL&quot;,null)" computerName="agent-1" duration="00:00:01" outcome="Passed"><Output /></UnitTestResult>
  </Results>
  <TestDefinitions>
    <UnitTest name="PlaceAnOrder" id="${id(1)}"><TestMethod className="Contoso.Specs.Features.CheckoutFeature" name="PlaceAnOrder" /></UnitTest>
    <UnitTest name="ShippingRegion" id="${id(2)}"><TestMethod className="Contoso.Specs.Features.CheckoutFeature" name="ShippingRegion" /></UnitTest>
  </TestDefinitions>
</TestRun>`;
}

test('TRX from Reqnroll: failing step recovered, data-driven names kept whole', () => {
  const { results } = parseTrx(reqnrollTrx(1, true));
  assert.equal(results[0].bdd, true);
  assert.deepEqual(results[0].failedStep, { text: 'And I submit the order' });
  assert.equal(results[1].name, 'ShippingRegion("33101","FL",null)');
});

/* ------------------------------------------------------ step lookup by text */

const CS_STEPS = `using Reqnroll;
namespace Contoso.Specs.Steps;

[Binding]
public class CheckoutSteps
{
    [When(@"^I enter shipping zip ""(.*)""$")]
    public void WhenIEnterShippingZip(string zip) { _order.Start(zip); }

    [When("I submit the order")]
    public void WhenISubmitTheOrder()
    {
        _driver.FindElement(By.Id("submit")).Click();
        Thread.Sleep(3000);
        _driver.FindElement(By.Id("view-total")).Click();
    }

    [Then(@"I see the order total")]
    public void ThenISeeTheOrderTotal() { Assert.That(_order.Total, Is.GreaterThan(0)); }

    [Given("I have {int} item(s) in the cart")]
    public void GivenItems(int n) { }
}
`;

test('finds step definitions by step text in C#, Java, JS/TS and Python', () => {
  const dir = repoWith({
    'Specs/Steps/CheckoutSteps.cs': CS_STEPS,
    'src/test/java/com/acme/CartSteps.java': 'public class CartSteps {\n  @When("^I apply coupon \\"([^\\"]*)\\"$")\n  public void applyCoupon(String code) {}\n}\n',
    'features/steps/orders.steps.ts': "import { When } from '@cucumber/cucumber';\nWhen('I renew subscription {string}', async function (p: string) {});\nWhen(/^I cancel order \"(.*)\"$/, async function (p) {});\nWhen('I click/press the save button', async function () {});\n",
    'features/steps/customers.py': 'from pytest_bdd import when, parsers\n\n@when(parsers.parse("I add {count:d} customers"))\ndef add_customers(count):\n    pass\n',
  });
  const defs = findStepDefinitions(dir);
  const at = (text: string) => {
    const l = locateStepByText(dir, text, defs);
    return l ? `${l.file.replace(/\\/g, '/')}:${l.line}` : undefined;
  };
  assert.equal(at('When I enter shipping zip "33101"'), 'Specs/Steps/CheckoutSteps.cs:7');
  assert.equal(at('And I submit the order'), 'Specs/Steps/CheckoutSteps.cs:10');
  assert.equal(at('Then I see the order total'), 'Specs/Steps/CheckoutSteps.cs:18');
  assert.equal(at('Given I have 1 item in the cart'), 'Specs/Steps/CheckoutSteps.cs:21');
  assert.equal(at('Given I have 3 items in the cart'), 'Specs/Steps/CheckoutSteps.cs:21');
  assert.equal(at('When I apply coupon "SAVE10"'), 'src/test/java/com/acme/CartSteps.java:2');
  assert.equal(at("When I renew subscription 'S-1'"), 'features/steps/orders.steps.ts:2');
  assert.equal(at('When I cancel order "O-1"'), 'features/steps/orders.steps.ts:3');
  assert.equal(at('When I press the save button'), 'features/steps/orders.steps.ts:4');
  assert.equal(at('When I add 2 customers'), 'features/steps/customers.py:3');
  assert.equal(at('When something nobody defined'), undefined);
});

test('Cucumber expressions convert to anchored regexes', () => {
  assert.ok(expressionToRegex('I have {int} cucumber(s)').test('I have 1 cucumber'));
  assert.ok(expressionToRegex('I have {int} cucumber(s)').test('I have 12 cucumbers'));
  assert.ok(!expressionToRegex('I have {int} cucumber(s)').test('I have many cucumbers'));
  assert.ok(expressionToRegex('the price is {float}').test('the price is 9.99'));
  assert.ok(expressionToRegex('I log in as {word}').test('I log in as admin'));
  assert.ok(!expressionToRegex('I submit').test('I submit the order'));
});

test('Reqnroll TRX end to end: flaky scenario points at the C# step definition', () => {
  const dir = repoWith({
    'Specs/Contoso.Specs.csproj': '<PackageReference Include="Reqnroll.NUnit" /><PackageReference Include="Selenium.WebDriver" />',
    'Specs/Steps/CheckoutSteps.cs': CS_STEPS,
    'Specs/Features/Checkout.feature': 'Feature: Checkout\n  Scenario: Place an order\n    When I submit the order\n',
  });
  for (let r = 1; r <= 6; r++) {
    writeFileSync(join(dir, `run${r}.trx`), reqnrollTrx(r, r === 2 || r === 5));
    writeFileSync(join(dir, `run${r}.trx.meta.json`), JSON.stringify({ commit: 'abc' }));
  }
  const { report } = runAnalysis({ paths: [dir], repo: dir });
  const f = report.flaky[0];
  assert.equal(f.name, 'PlaceAnOrder');
  assert.equal(f.rootCause, 'timing');
  assert.equal(f.failedStep?.location, 'Specs/Steps/CheckoutSteps.cs:10');
  assert.equal(f.suggestion?.source?.file.replace(/\\/g, '/'), 'Specs/Steps/CheckoutSteps.cs');
  assert.equal(f.suggestion?.framework, 'Selenium (C#)');
  assert.ok(f.suggestion?.steps.some((s) => s.includes('Thread.Sleep(3000)')));
  assert.equal(f.divergence.firstDivergence, 'Pricing spinner still visible');
  assert.deepEqual(report.frameworks, ['Selenium (C#)', 'Reqnroll / SpecFlow (.NET)']);
});

/* --------------------------------------------------------- Cucumber Messages */

function messages(): string {
  const env: object[] = [];
  const ts = (s: number) => ({ seconds: 1764000000 + s, nanos: 0 });
  const dur = (ms: number) => ({ seconds: Math.floor(ms / 1000), nanos: (ms % 1000) * 1e6 });
  env.push({ meta: { protocolVersion: '27.0.0', implementation: { name: 'Reqnroll', version: '3.0.0' } } });
  env.push({
    gherkinDocument: {
      uri: 'Features/Checkout.feature',
      feature: {
        name: 'Checkout',
        children: [
          { background: { id: 'bg', location: { line: 3 }, steps: [{ id: 's-bg', keyword: 'Given ', text: 'I am logged in as a customer' }] } },
          { scenario: { id: 'sc1', location: { line: 6 }, name: 'Place an order', steps: [{ id: 's1', keyword: 'When ', text: 'I submit the order' }, { id: 's2', keyword: 'Then ', text: 'I see the order total' }] } },
          {
            scenario: {
              id: 'sc2', location: { line: 10 }, name: 'Shipping region',
              steps: [{ id: 's3', keyword: 'Then ', text: 'the region is "<state>"' }],
              examples: [{ tableBody: [{ id: 'row1', location: { line: 15 } }, { id: 'row2', location: { line: 16 } }] }],
            },
          },
        ],
      },
    },
  });
  env.push({ pickle: { id: 'p1', uri: 'Features/Checkout.feature', name: 'Place an order', astNodeIds: ['sc1'], steps: [{ id: 'ps-bg1', text: 'I am logged in as a customer', astNodeIds: ['s-bg'] }, { id: 'ps1', text: 'I submit the order', astNodeIds: ['s1'] }, { id: 'ps2', text: 'I see the order total', astNodeIds: ['s2'] }] } });
  env.push({ pickle: { id: 'p2', uri: 'Features/Checkout.feature', name: 'Shipping region', astNodeIds: ['sc2', 'row1'], steps: [{ id: 'ps3', text: 'the region is "FL"', astNodeIds: ['s3', 'row1'] }] } });
  env.push({ pickle: { id: 'p3', uri: 'Features/Checkout.feature', name: 'Shipping region', astNodeIds: ['sc2', 'row2'], steps: [{ id: 'ps4', text: 'the region is "GA"', astNodeIds: ['s3', 'row2'] }] } });
  env.push({ stepDefinition: { id: 'sd-login', pattern: { source: 'I am logged in as a customer' }, sourceReference: { uri: 'Steps/LoginSteps.cs', location: { line: 12 } } } });
  env.push({ stepDefinition: { id: 'sd-submit', pattern: { source: 'I submit the order' }, sourceReference: { uri: 'Steps/CheckoutSteps.cs', location: { line: 10 } } } });
  env.push({ stepDefinition: { id: 'sd-total', pattern: { source: 'I see the order total' }, sourceReference: { javaMethod: { className: 'CheckoutSteps', methodName: 'thenTotal' } } } });
  env.push({ stepDefinition: { id: 'sd-state', pattern: { source: 'the state is {string}' }, sourceReference: { uri: 'Steps/CheckoutSteps.cs', location: { line: 30 } } } });
  env.push({ testRunStarted: { timestamp: ts(0) } });
  env.push({ testCase: { id: 'tc1', pickleId: 'p1', testSteps: [{ id: 'hook1', hookId: 'h1' }, { id: 't-bg', pickleStepId: 'ps-bg1', stepDefinitionIds: ['sd-login'] }, { id: 't1', pickleStepId: 'ps1', stepDefinitionIds: ['sd-submit'] }, { id: 't2', pickleStepId: 'ps2', stepDefinitionIds: ['sd-total'] }] } });
  env.push({ testCase: { id: 'tc2', pickleId: 'p2', testSteps: [{ id: 't3', pickleStepId: 'ps3', stepDefinitionIds: ['sd-state'] }] } });
  env.push({ testCase: { id: 'tc3', pickleId: 'p3', testSteps: [{ id: 't4', pickleStepId: 'ps4', stepDefinitionIds: ['sd-state'] }] } });
  // Attempt 1 fails, is retried, attempt 2 passes: same run, same commit, different outcome
  const run = (startId: string, attempt: number, fail: boolean, t0: number) => {
    env.push({ testCaseStarted: { id: startId, testCaseId: 'tc1', attempt, timestamp: ts(t0) } });
    env.push({ testStepFinished: { testCaseStartedId: startId, testStepId: 'hook1', testStepResult: { status: 'PASSED', duration: dur(50) } } });
    env.push({ testStepFinished: { testCaseStartedId: startId, testStepId: 't-bg', testStepResult: { status: 'PASSED', duration: dur(1000) } } });
    if (fail) env.push({ attachment: { testCaseStartedId: startId, testStepId: 't1', body: 'Pricing spinner still visible', mediaType: 'text/x.cucumber.log+plain', contentEncoding: 'IDENTITY' } });
    env.push({ testStepFinished: { testCaseStartedId: startId, testStepId: 't1', testStepResult: fail ? { status: 'FAILED', duration: dur(10000), exception: { type: 'WebDriverTimeoutException', message: 'Timed out after 10 seconds' } } : { status: 'PASSED', duration: dur(2000) } } });
    env.push({ testStepFinished: { testCaseStartedId: startId, testStepId: 't2', testStepResult: { status: fail ? 'SKIPPED' : 'PASSED', duration: dur(fail ? 0 : 100) } } });
    env.push({ testCaseFinished: { testCaseStartedId: startId, willBeRetried: fail } });
  };
  run('a1', 0, true, 1);
  run('a2', 1, false, 20);
  for (const [sid, tc, step] of [['b1', 'tc2', 't3'], ['c1', 'tc3', 't4']]) {
    env.push({ testCaseStarted: { id: sid, testCaseId: tc, attempt: 0, timestamp: ts(40) } });
    env.push({ testStepFinished: { testCaseStartedId: sid, testStepId: step, testStepResult: { status: 'PASSED', duration: dur(300) } } });
    env.push({ testCaseFinished: { testCaseStartedId: sid, willBeRetried: false } });
  }
  env.push({ testRunFinished: { success: true, timestamp: ts(60) } });
  return env.map((e) => JSON.stringify(e)).join('\n') + '\n';
}

test('Cucumber Messages: scenarios, retries, outline rows, keywords and step locations', () => {
  const nd = messages();
  assert.ok(looksLikeCucumberMessages(nd));
  assert.ok(!looksLikeCucumberMessages('{"name":"package"}'));
  const { results, startTime } = parseCucumberMessages(nd);
  assert.equal(startTime, new Date(1764000000 * 1000).toISOString());
  assert.deepEqual(results.map((r) => [r.testId, r.outcome]), [
    ['Checkout > Place an order', 'failed'],
    ['Checkout > Place an order', 'passed'],
    ['Checkout > Shipping region (line 15)', 'passed'],
    ['Checkout > Shipping region (line 16)', 'passed'],
  ]);
  const failed = results[0];
  assert.deepEqual(failed.failedStep, { text: 'When I submit the order', location: 'Steps/CheckoutSteps.cs:10' });
  assert.equal(failed.errorMessage, 'Timed out after 10 seconds');
  assert.equal(failed.durationMs, 11050);
  assert.equal(failed.stdout, 'Given I am logged in as a customer [passed]\nWhen I submit the order [failed]\nPricing spinner still visible\nThen I see the order total [skipped]');
});

test('Cucumber Messages file: a retry that passes counts as flaky on the same commit', () => {
  const dir = repoWith({});
  for (let r = 1; r <= 3; r++) {
    writeFileSync(join(dir, `run${r}.ndjson`), messages());
    writeFileSync(join(dir, `run${r}.ndjson.meta.json`), JSON.stringify({ commit: 'abc', runId: `r${r}` }));
  }
  const runs = loadRuns([dir]);
  assert.equal(runs.length, 3);
  const { report } = runAnalysis({ paths: [dir] });
  assert.equal(report.flaky.length, 1);
  assert.equal(report.flaky[0].name, 'Place an order');
  assert.equal(report.flaky[0].sameCommitEvidence, true);
  assert.equal(report.flaky[0].failedStep?.location, 'Steps/CheckoutSteps.cs:10');
});
