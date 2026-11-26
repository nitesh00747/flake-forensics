/**
 * Generates a realistic demo: 12 nightly TRX runs of a Selenium + NUnit suite
 * with one flaky test per root cause, a co-failing pair, and one broken test.
 *
 *   npm run demo:data && npm run demo
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'demo', 'results');
const NS = 'Contoso.Shop.Tests';
const RUNS = 12;
const AGENTS = ['build-agent-01', 'build-agent-02', 'build-agent-03'];

interface Spec {
  cls: string;
  name: string;
  failIn?: (run: number, agent: string, prev?: string) => boolean;
  error?: string;
  stack?: string;
  passOut?: string[];
  failOut?: string[];
  passMs?: number;
  failMs?: number;
}

const STABLE: Spec[] = [
  ['LoginTests', 'Login_InvalidPassword_ShowsError'],
  ['LoginTests', 'Logout_ReturnsToHomePage'],
  ['ProfileTests', 'ViewProfile_ShowsName'],
  ['ProfileTests', 'ChangePhone_Saves'],
  ['CheckoutTests', 'Cart_AddItem_UpdatesTotal'],
  ['CheckoutTests', 'Cart_RemoveItem_UpdatesTotal'],
  ['RegistrationTests', 'Register_RequiredFields_Validated'],
  ['CheckoutTests', 'Shipping_ZipOutsideRegion_Rejected'],
  ['OrderTests', 'Order_Invoices_Listed'],
  ['ReportsTests', 'Reports_Page_Loads'],
  ['AccountTests', 'Account_Settings_Load'],
  ['SearchTests', 'Search_ByOrderNumber_FindsOrder'],
].map(([cls, name], i) => ({ cls, name, passMs: 1200 + ((i * 397) % 1500) }));

const FLAKY: Spec[] = [
  {
    cls: 'LoginTests',
    name: 'Login_WithValidUser_ShowsDashboard',
    failIn: (r) => [2, 5, 9].includes(r),
    error: "OpenQA.Selenium.WebDriverTimeoutException : Timed out after 30 seconds\n  ----> OpenQA.Selenium.NoSuchElementException : no such element: Unable to locate element: {\"method\":\"css selector\",\"selector\":\"[data-testid='order-summary']\"}",
    stack: '   at OpenQA.Selenium.Support.UI.DefaultWait`1.Until[TResult](Func`2 condition)\n   at Contoso.Shop.Tests.LoginTests.Login_WithValidUser_ShowsDashboard() in /src/Tests/LoginTests.cs:line 31',
    passOut: ['Navigating to /login', 'Submitting credentials for user qa.shopper', 'Dashboard loaded in 2.1s'],
    failOut: ['Navigating to /login', 'Submitting credentials for user qa.shopper', 'Loading spinner still visible after 30s', 'GET /api/orders/summary pending'],
    passMs: 4200,
    failMs: 31800,
  },
  {
    cls: 'DashboardTests',
    name: 'Dashboard_ShowsRecentOrders',
    failIn: (r) => [2, 5, 9].includes(r),
    error: 'OpenQA.Selenium.WebDriverTimeoutException : Timed out after 20 seconds waiting for element to be visible: #recent-orders',
    passOut: ['Opening dashboard', 'Recent orders rendered: 3 rows'],
    failOut: ['Opening dashboard', 'Loading spinner still visible after 20s', 'GET /api/orders/summary pending'],
    passMs: 3100,
    failMs: 21400,
  },
  {
    cls: 'CheckoutTests',
    name: 'ApplyCoupon_DiscountShown',
    failIn: (r) => [4, 8, 11].includes(r),
    error: 'OpenQA.Selenium.NoSuchElementException : no such element: Unable to locate element: {"method":"xpath","selector":"//div[3]/button[2]"}',
    stack: '   at OpenQA.Selenium.WebDriver.FindElement(By by)\n   at Contoso.Shop.Tests.CheckoutTests.ApplyCoupon_DiscountShown() in /src/Tests/CheckoutTests.cs:line 24',
    passOut: ['Cart has 2 items', 'Entering coupon SAVE10', 'Discount applied: -$12.00'],
    failOut: ['Cart has 2 items', 'Promo banner displayed at top of cart', 'Entering coupon SAVE10'],
    passMs: 2600,
    failMs: 2900,
  },
  {
    cls: 'RegistrationTests',
    name: 'CreateAccount_NewCustomer',
    failIn: (r) => [3, 7].includes(r),
    error: "Microsoft.Data.SqlClient.SqlException : Violation of UNIQUE KEY constraint 'UQ_Customer_Email'. Cannot insert duplicate key in object 'dbo.Customer'. The duplicate key value is (shopper.test@example.com).",
    stack: '   at Contoso.Shop.Tests.Support.CustomerApi.Create(Customer c)\n   at Contoso.Shop.Tests.RegistrationTests.CreateAccount_NewCustomer() in /src/Tests/RegistrationTests.cs:line 19',
    passOut: ['Creating customer shopper.test@example.com', 'Account 10293 opened'],
    failOut: ['Creating customer shopper.test@example.com', 'Customer API returned 409 Conflict'],
    passMs: 5200,
    failMs: 1800,
  },
  {
    cls: 'ProfileTests',
    name: 'UpdateAddress_Persists',
    failIn: (_r, _a, prev) => prev === `${NS}.AccountTests.DeleteSavedAddresses`,
    error: "  Expected: \"221B Baker Street\"\n  But was:  null\nNUnit.Framework.AssertionException: no saved address found for profile",
    passOut: ['Opening profile', 'Editing saved address', 'Address saved'],
    failOut: ['Opening profile', 'No saved addresses to edit, creating blank form', 'Address saved'],
    passMs: 3300,
    failMs: 3100,
  },
  {
    cls: 'ReportsTests',
    name: 'ExportPdf_Downloads',
    failIn: (_r, agent) => agent === 'build-agent-03',
    error: 'OpenQA.Selenium.WebDriverException : session not created: This version of ChromeDriver only supports Chrome version 129\nCurrent browser version is 131.0.6778.86',
    passOut: ['Starting Chrome', 'Exporting sales report', 'Downloaded report.pdf (184 KB)'],
    failOut: ['Starting Chrome'],
    passMs: 6100,
    failMs: 900,
  },
  {
    cls: 'SubscriptionTests',
    name: 'Renewal_PriceCalculated',
    failIn: (r) => [6, 10].includes(r),
    error: 'Expected status 200 but was 500 Internal Server Error from POST /api/subscription/renew',
    passOut: ['Requesting renewal price for S-55120', 'Renewal price $171.40'],
    failOut: ['Requesting renewal price for S-55120', 'Server responded 500: NullReferenceException in PricingEngine.ApplyDiscounts'],
    passMs: 2100,
    failMs: 1900,
  },
];

const BROKEN: Spec = {
  cls: 'PaymentTests',
  name: 'Refund_FullAmount',
  failIn: () => true,
  error: '  Expected: 120.00m\n  But was:  0.00m\nRefund amount was not credited',
  passMs: 2000,
  failMs: 2000,
};

const ORDER_SWAP_RUNS = [1, 7, 10]; // runs where DeleteSavedAddresses runs right before UpdateAddress

function executionOrder(run: number): Spec[] {
  const deleteAddr: Spec = { cls: 'AccountTests', name: 'DeleteSavedAddresses', passMs: 1500 };
  const all = [...STABLE, ...FLAKY, BROKEN];
  const update = all.find((s) => s.name === 'UpdateAddress_Persists')!;
  const rest = all.filter((s) => s !== update);
  // rotate so order differs per run
  const rotated = [...rest.slice(run % rest.length), ...rest.slice(0, run % rest.length)];
  if (ORDER_SWAP_RUNS.includes(run)) return [...rotated, deleteAddr, update];
  return [...rotated, update, deleteAddr];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const dur = (ms: number) => {
  const s = ms / 1000;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = (s % 60).toFixed(7);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec.padStart(10, '0')}`;
};
let guidN = 0;
const guid = () => {
  const h = (++guidN).toString(16).padStart(12, '0');
  return `0f1a2b3c-4d5e-4f60-8a7b-${h}`;
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

for (let run = 1; run <= RUNS; run++) {
  const agent = AGENTS[(run - 1) % AGENTS.length];
  const commit = run <= 10 ? 'a41c9e2' : 'b77f013';
  const start = new Date(Date.UTC(2026, 10, 10 + run, 2, 0, 0));
  let t = start.getTime();
  let prev: string | undefined;
  const results: string[] = [];
  const defs: string[] = [];

  for (const spec of executionOrder(run)) {
    const id = `${NS}.${spec.cls}.${spec.name}`;
    const fails = spec.failIn?.(run, agent, prev) ?? false;
    const ms = fails ? spec.failMs ?? spec.passMs ?? 1500 : spec.passMs ?? 1500;
    const testId = guid();
    const execId = guid();
    const out = (fails ? spec.failOut : spec.passOut) ?? [];
    const stdout = out.map((l, i) => `[${new Date(t + i * 400).toISOString()}] ${l}`).join('\n');
    const errorInfo = fails
      ? `<ErrorInfo><Message>${esc(spec.error ?? 'failed')}</Message><StackTrace>${esc(spec.stack ?? `   at ${id}()`)}</StackTrace></ErrorInfo>`
      : '';
    results.push(
      `    <UnitTestResult executionId="${execId}" testId="${testId}" testName="${spec.name}" computerName="${agent}" duration="${dur(ms)}" startTime="${new Date(t).toISOString()}" endTime="${new Date(t + ms).toISOString()}" testType="13cdc9d9-ddb5-4fa4-a97d-d965ccfc6d4b" outcome="${fails ? 'Failed' : 'Passed'}" testListId="8c84fa94-04c1-424b-9868-57a2d4851a1d">
      <Output>${stdout ? `<StdOut>${esc(stdout)}</StdOut>` : ''}${errorInfo}</Output>
    </UnitTestResult>`,
    );
    defs.push(
      `    <UnitTest name="${spec.name}" storage="/src/bin/contoso.shop.tests.dll" id="${testId}">
      <Execution id="${execId}" />
      <TestMethod codeBase="/src/bin/Contoso.Shop.Tests.dll" adapterTypeName="executor://nunit3testexecutor/" className="${NS}.${spec.cls}" name="${spec.name}" />
    </UnitTest>`,
    );
    t += ms + 250;
    prev = id;
  }

  const trx = `<?xml version="1.0" encoding="utf-8"?>
<TestRun id="${guid()}" name="nightly-${run}" runUser="vsts" xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Times creation="${start.toISOString()}" queuing="${start.toISOString()}" start="${start.toISOString()}" finish="${new Date(t).toISOString()}" />
  <Results>
${results.join('\n')}
  </Results>
  <TestDefinitions>
${defs.join('\n')}
  </TestDefinitions>
</TestRun>
`;
  const file = join(OUT, `nightly-${String(run).padStart(2, '0')}.trx`);
  writeFileSync(file, trx);
  writeFileSync(`${file}.meta.json`, JSON.stringify({ commit, runId: `nightly-${run}`, agent }, null, 2));
}

console.log(`Wrote ${RUNS} TRX runs to ${OUT}`);
