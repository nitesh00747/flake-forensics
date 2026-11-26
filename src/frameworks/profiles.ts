import type { FrameworkProfile, RepoFacts } from './types.js';
import {
  COMMON_ANTI_PATTERNS,
  DOTNET_PATTERNS,
  PLAYWRIGHT_PATTERNS,
  PLAYWRIGHT_WAIT_TIMEOUT,
  SELENIUM_PATTERNS,
  SELENIUM_WAIT_TIMEOUT,
} from './patterns.js';

const has = (facts: RepoFacts, ...deps: string[]) => deps.some((d) => facts.npmDeps.has(d));
const hasFile = (facts: RepoFacts, re: RegExp) => [...facts.files].some((f) => re.test(f));
const DOTNET_RUN = 'dotnet test --no-build --filter "FullyQualifiedName={test}"';

/* ------------------------------------------------------------------ .NET */

const seleniumCsharp: FrameworkProfile = {
  id: 'selenium-csharp',
  name: 'Selenium (C#)',
  extensions: ['.cs'],
  detect: (f) => (/Selenium\.WebDriver/i.test(f.csproj) ? 3 : 0),
  errorPatterns: [...SELENIUM_PATTERNS, ...DOTNET_PATTERNS],
  waitTimeout: SELENIUM_WAIT_TIMEOUT,
  antiPatterns: [
    { re: /Thread\.Sleep\s*\(|Task\.Delay\s*\(/, problem: 'Fixed sleep: too short on a slow run, wasted time on a fast one. Wait for the condition you actually need.' },
    { re: /^(?!.*\bUntil\s*\().*\.FindElement\s*\(/, problem: 'FindElement with no explicit wait: fails if the element renders a moment later.' },
    { re: /ImplicitWait/, problem: 'Implicit waits mix badly with explicit waits and make timing unpredictable.' },
    { re: /\bstatic\b(?!.*\breadonly\b)(?!.*\bconst\b).*=/, problem: 'Mutable static state is shared between tests and can leak from one test to the next.' },
    { re: /DateTime\.(Now|Today|UtcNow)/, problem: 'Uses the current clock: results can change around midnight, month-end or time zones.' },
    { re: /\.Count\(\)\s*==|\.Count\s*==/, problem: 'Exact count on shared data: other tests running in parallel can change it.' },
  ],
  examples: {
    timing: `// Wait for the exact condition, not a fixed time
var wait = new WebDriverWait(driver, TimeSpan.FromSeconds(10));
wait.IgnoreExceptionTypes(typeof(NoSuchElementException), typeof(StaleElementReferenceException));
var button = wait.Until(d => { var e = d.FindElement(By.Id("submit")); return e.Displayed && e.Enabled ? e : null; });
button.Click();
// After an action, wait for its result (e.g. spinner gone) before asserting
wait.Until(d => d.FindElements(By.CssSelector(".spinner")).Count == 0);`,
    selector: `// Stable, unique attributes; scope to a container when several match
var cart = driver.FindElement(By.Id("cart"));
cart.FindElement(By.CssSelector("[data-testid='apply-coupon']")).Click();`,
    'test-data': `// Unique data per test so parallel workers never collide
var email = $"shopper.{Guid.NewGuid():N}@test.example";
// Create it in [SetUp] (or a Reqnroll [BeforeScenario] hook), remove it in [TearDown]`,
    'order-dependency': `[SetUp]
public void SetUp() => _api.ResetSavedAddresses(_user);   // the state THIS test needs
[TearDown]
public void TearDown() => _api.CleanUp(_user);`,
  },
  runOneTest: () => DOTNET_RUN,
  vocabulary: { setup: '[SetUp] / [BeforeScenario]', teardown: '[TearDown] / [AfterScenario]', sleep: 'Thread.Sleep / Task.Delay', serial: '[NonParallelizable]' },
};

const playwrightDotnet: FrameworkProfile = {
  id: 'playwright-dotnet',
  name: 'Playwright (.NET)',
  extensions: ['.cs'],
  detect: (f) => (/Microsoft\.Playwright/i.test(f.csproj) ? 4 : 0),
  errorPatterns: [...PLAYWRIGHT_PATTERNS, ...DOTNET_PATTERNS],
  waitTimeout: PLAYWRIGHT_WAIT_TIMEOUT,
  antiPatterns: [
    { re: /WaitForTimeoutAsync\s*\(|Task\.Delay\s*\(|Thread\.Sleep\s*\(/, problem: 'Fixed sleep: wait for a locator state or a response instead.' },
    { re: /Assert\.\w+\(\s*await\s+[^;]*\.(IsVisibleAsync|IsEnabledAsync|TextContentAsync|InnerTextAsync|CountAsync)\(/, problem: 'One-shot check: reads the state once. Use Expect(...).ToBeVisibleAsync() etc., which retry until true.' },
    { re: /DateTime\.(Now|Today|UtcNow)/, problem: 'Uses the current clock: results can change around midnight, month-end or time zones.' },
  ],
  examples: {
    timing: `// Locators auto-wait; assert with web-first assertions that retry
await Page.GetByRole(AriaRole.Button, new() { Name = "Submit" }).ClickAsync();
await Expect(Page.GetByTestId("dashboard")).ToBeVisibleAsync();`,
    selector: `await Page.Locator("#cart").GetByRole(AriaRole.Button, new() { Name = "Apply" }).ClickAsync();`,
    'test-data': `var email = $"shopper.{Guid.NewGuid():N}@test.example";`,
    'order-dependency': `[SetUp]
public async Task SetUp() => await _api.ResetAsync(_user);`,
  },
  runOneTest: () => DOTNET_RUN,
  vocabulary: { setup: '[SetUp]', teardown: '[TearDown]', sleep: 'WaitForTimeoutAsync / Task.Delay', serial: '[NonParallelizable]' },
};

/* ------------------------------------------------------------ JavaScript */

const JS_CLOCK = { re: /new Date\(\)|Date\.now\(\)/, problem: 'Uses the current clock in a check: results can change around midnight, month-end or time zones.' };

const playwrightJs: FrameworkProfile = {
  id: 'playwright-js',
  name: 'Playwright (JS/TS)',
  extensions: ['.ts', '.js', '.mjs', '.tsx'],
  detect: (f) => (has(f, '@playwright/test') ? 5 : hasFile(f, /^playwright\.config\./) ? 4 : 0),
  errorPatterns: PLAYWRIGHT_PATTERNS,
  waitTimeout: PLAYWRIGHT_WAIT_TIMEOUT,
  antiPatterns: [
    { re: /waitForTimeout\s*\(/, problem: 'Fixed sleep: wait for a locator state or a response instead.' },
    { re: /expect\(\s*await\s+[^)]*\.(isVisible|isEnabled|isChecked|textContent|innerText|count)\(\)/, problem: 'One-shot check: reads the state once. Use expect(locator).toBeVisible() / toHaveText(), which retry until true.' },
    { re: /page\.\$\$?\(|\.\$eval\(/, problem: 'ElementHandle API does not auto-wait. Use page.locator() / getByRole().' },
    { re: /\.nth\(\d+\)|\.first\(\)|\.last\(\)/, problem: 'Picks an element by position, which hides an ambiguous locator. Make the locator unique instead.' },
  ],
  examples: {
    timing: `// Web-first assertion retries until the condition holds
await page.getByRole('button', { name: 'Submit' }).click();
await expect(page.getByTestId('dashboard')).toBeVisible();
// Wait for the specific network call instead of waitForTimeout
await Promise.all([
  page.waitForResponse(r => r.url().includes('/api/order') && r.ok()),
  page.getByRole('button', { name: 'Place order' }).click(),
]);`,
    selector: `await page.getByTestId('apply-coupon').click();
await page.locator('#cart').getByRole('button', { name: 'Apply' }).click();`,
    'test-data': `const email = \`shopper.\${test.info().workerIndex}.\${Date.now()}@test.example\`;`,
    'order-dependency': `test.beforeEach(async ({ request }) => {
  await request.post('/test-api/reset', { data: { user } });   // the state THIS test needs
});`,
  },
  runOneTest: () => 'npx playwright test -g "{titleRe}"',
  vocabulary: { setup: 'test.beforeEach', teardown: 'test.afterEach', sleep: 'page.waitForTimeout', serial: "test.describe.configure({ mode: 'serial' })" },
};

const cypress: FrameworkProfile = {
  id: 'cypress',
  name: 'Cypress',
  extensions: ['.js', '.ts', '.cjs', '.mjs'],
  detect: (f) => (has(f, 'cypress') ? 5 : hasFile(f, /^cypress\.(config\.|json$)/) ? 4 : 0),
  errorPatterns: [
    { cause: 'timing', re: /Timed out retrying after \d+ ?ms/i, weight: 0.7, why: 'a Cypress retry window ran out' },
    { cause: 'selector', re: /Expected to find element: .*, but never found it/i, weight: 0.55, why: 'the selector never matched (or the page never got there)' },
    { cause: 'timing', re: /is being covered by another element|has CSS `pointer-events: none`|detached from the DOM/i, weight: 0.75, why: 'the element was covered, disabled or re-rendered when the command ran' },
    { cause: 'timing', re: /cy\.wait\(\) timed out waiting \d+ ?ms for the \d+(st|nd|rd|th) request/i, weight: 0.6, why: 'an intercepted request did not happen in time' },
    { cause: 'possible-app-bug', re: /The following error originated from your application code|uncaught exception/i, weight: 0.6, why: 'the application threw an error in the browser' },
    { cause: 'environment', re: /cy\.visit\(\) failed trying to load|failed trying to load|ESOCKETTIMEDOUT/i, weight: 0.7, why: 'the app or a dependency could not be reached' },
  ],
  waitTimeout: /Timed out retrying after/i,
  antiPatterns: [
    { re: /cy\.wait\(\s*\d+/, problem: 'Fixed cy.wait(ms): wait for an aliased request (cy.wait("@order")) or an assertion instead.' },
    { re: /\{\s*force:\s*true\s*\}/, problem: 'force: true clicks through overlays and hides the real problem (something covering the element).' },
    { re: /\.eq\(\d+\)|\.first\(\)|\.last\(\)/, problem: 'Picks an element by position. Use a unique data-cy / data-testid selector.' },
    { re: /cy\.get\(['"`]\.[a-z0-9_-]*[0-9a-f]{5,}/i, problem: 'Generated CSS class in the selector: changes on every build. Use data-cy / data-testid.' },
  ],
  examples: {
    timing: `// Wait for the request that loads the data, then assert (assertions retry)
cy.intercept('POST', '/api/order').as('order');
cy.get('[data-cy=place-order]').click();
cy.wait('@order');
cy.get('[data-cy=order-total]').should('be.visible');`,
    selector: `cy.get('[data-cy=cart]').within(() => {
  cy.get('[data-cy=apply-coupon]').click();
});`,
    'test-data': `const email = \`shopper.\${Cypress._.uniqueId()}.\${Date.now()}@test.example\`;`,
    'order-dependency': `beforeEach(() => {
  cy.request('POST', '/test-api/reset', { user });   // the state THIS test needs
});`,
  },
  runOneTest: () => 'npx cypress run --spec "{file}"',
  vocabulary: { setup: 'beforeEach', teardown: 'afterEach', sleep: 'cy.wait(ms)', serial: 'a single spec file' },
};

const webdriverio: FrameworkProfile = {
  id: 'webdriverio',
  name: 'WebdriverIO',
  extensions: ['.js', '.ts', '.mjs'],
  detect: (f) => (has(f, '@wdio/cli', 'webdriverio') ? 5 : hasFile(f, /^wdio\..*conf/) ? 4 : 0),
  errorPatterns: [
    ...SELENIUM_PATTERNS,
    { cause: 'timing', re: /still not (displayed|clickable|enabled) after \d+ ?ms|wait\w* timed out/i, weight: 0.8, why: 'a waitFor* call ran out of time' },
    { cause: 'selector', re: /still not existing after \d+ ?ms|wasn't found|element .* not found/i, weight: 0.6, why: 'the selector never matched' },
  ],
  waitTimeout: /still not (displayed|clickable|enabled) after/i,
  antiPatterns: [
    { re: /browser\.pause\(\s*\d+/, problem: 'Fixed browser.pause(ms): use waitForDisplayed / waitForClickable / expect(...).toBeDisplayed().' },
    { re: /\$\$\([^)]*\)\[\d+\]/, problem: 'Picks an element by position. Use a unique selector.' },
  ],
  examples: {
    timing: `const submit = await $('[data-testid="submit"]');
await submit.waitForClickable();
await submit.click();
await expect($('[data-testid="dashboard"]')).toBeDisplayed();`,
    selector: `await $('#cart').$('[data-testid="apply-coupon"]').click();`,
    'test-data': `const email = \`shopper.\${process.pid}.\${Date.now()}@test.example\`;`,
    'order-dependency': `beforeEach(async () => {
  await resetUser(user);   // the state THIS test needs
});`,
  },
  runOneTest: (f) => `npx wdio run ${[...f.files].find((x) => /^wdio\..*conf/.test(x)) ?? 'wdio.conf.js'} --spec "{file}"`,
  vocabulary: { setup: 'beforeEach', teardown: 'afterEach', sleep: 'browser.pause', serial: 'maxInstances: 1' },
};

const testcafe: FrameworkProfile = {
  id: 'testcafe',
  name: 'TestCafe',
  extensions: ['.js', '.ts'],
  detect: (f) => (has(f, 'testcafe') ? 5 : hasFile(f, /^\.testcaferc\./) ? 4 : f.npmScripts.some((s) => /:\s.*\btestcafe\b/.test(s)) ? 4 : 0),
  errorPatterns: [
    { cause: 'selector', re: /The specified selector does not match any element in the DOM tree/i, weight: 0.6, why: 'the selector did not match anything (changed, or the page was not there yet)' },
    { cause: 'timing', re: /The element that matches the specified selector is not visible|is overlapped by another element|Content of the iframe .* is not loaded/i, weight: 0.75, why: 'the element was hidden, covered or not loaded when the action ran' },
    { cause: 'environment', re: /Failed to load the page at|A request to .* has failed|browser .* disconnected|Unable to establish one or more of the specified browser connections/i, weight: 0.75, why: 'the page or browser could not be reached' },
    { cause: 'possible-app-bug', re: /A JavaScript error occurred on/i, weight: 0.6, why: 'the application threw an error in the browser' },
  ],
  antiPatterns: [
    { re: /\bt\.wait\(\s*\d+|\.wait\(\s*\d{3,}/, problem: 'Fixed t.wait(ms): use t.expect(...).ok() or a Selector with visibilityCheck, which retry.' },
    { re: /\.nth\(\d+\)/, problem: 'Picks an element by position. Use a unique attribute or .withText().' },
    { re: /if\s*\(\s*await\s+Selector\(/, problem: 'One-shot existence check: the element may appear a moment later. Assert with t.expect(...), which retries.' },
  ],
  examples: {
    timing: `// t.expect retries until the condition holds; actions wait for the element
await t
  .expect(Selector('.spinner').exists).notOk()
  .click(Selector('button').withText('Place order'))
  .expect(Selector('[data-testid="order-total"]').visible).ok();`,
    selector: `const applyCoupon = Selector('#cart').find('[data-testid="apply-coupon"]');
await t.click(applyCoupon);`,
    'test-data': `const email = \`shopper.\${Date.now()}.\${Math.random().toString(36).slice(2, 8)}@test.example\`;`,
    'order-dependency': `fixture('Orders').beforeEach(async (t) => {
  await resetUser(user);   // the state THIS test needs
});`,
  },
  runOneTest: () => 'npx testcafe chrome:headless "{file}" -t "{title}"',
  vocabulary: { setup: 'fixture.beforeEach / a Before hook', teardown: 'fixture.afterEach / an After hook', sleep: 't.wait(ms)', serial: 'concurrency 1' },
};

/* ------------------------------------------------------------ JVM / Python */

const seleniumJava: FrameworkProfile = {
  id: 'selenium-java',
  name: 'Selenium (Java)',
  extensions: ['.java', '.kt'],
  detect: (f) => (/selenium-java|org\.seleniumhq/i.test(f.jvmBuild) ? 3 : 0),
  errorPatterns: SELENIUM_PATTERNS,
  waitTimeout: SELENIUM_WAIT_TIMEOUT,
  antiPatterns: [
    { re: /Thread\.sleep\s*\(/, problem: 'Fixed sleep: wait for the condition you actually need with WebDriverWait.' },
    { re: /^(?!.*\buntil\s*\().*\.findElement\s*\(/, problem: 'findElement with no explicit wait: fails if the element renders a moment later.' },
    { re: /implicitlyWait/, problem: 'Implicit waits mix badly with explicit waits and make timing unpredictable.' },
    { re: /\bstatic\b(?!.*\bfinal\b).*=/, problem: 'Mutable static state is shared between tests and can leak from one test to the next.' },
    { re: /LocalDate(Time)?\.now\(\)|new Date\(\)/, problem: 'Uses the current clock: results can change around midnight, month-end or time zones.' },
  ],
  examples: {
    timing: `WebDriverWait wait = new WebDriverWait(driver, Duration.ofSeconds(10));
wait.until(ExpectedConditions.invisibilityOfElementLocated(By.cssSelector(".spinner")));
wait.until(ExpectedConditions.elementToBeClickable(By.id("submit"))).click();`,
    selector: `driver.findElement(By.id("cart")).findElement(By.cssSelector("[data-testid='apply-coupon']")).click();`,
    'test-data': `String email = "shopper." + UUID.randomUUID() + "@test.example";`,
    'order-dependency': `@BeforeEach   // TestNG: @BeforeMethod
void setUp() { api.resetSavedAddresses(user); }   // the state THIS test needs
@AfterEach
void tearDown() { api.cleanUp(user); }`,
  },
  runOneTest: (f) => (f.hasGradle && !f.hasMaven ? './gradlew test --tests "{test}"' : 'mvn -q test -Dtest="{class}#{name}"'),
  vocabulary: { setup: '@BeforeEach / @BeforeMethod', teardown: '@AfterEach / @AfterMethod', sleep: 'Thread.sleep', serial: '@Execution(SAME_THREAD) / parallel=false' },
};

const seleniumPython: FrameworkProfile = {
  id: 'selenium-python',
  name: 'Selenium (Python / pytest)',
  extensions: ['.py'],
  detect: (f) => (/\bselenium\b/i.test(f.python) ? 3 : 0),
  errorPatterns: SELENIUM_PATTERNS,
  waitTimeout: SELENIUM_WAIT_TIMEOUT,
  antiPatterns: [
    { re: /time\.sleep\s*\(/, problem: 'Fixed sleep: use WebDriverWait(...).until(EC....) for the condition you need.' },
    { re: /^(?!.*\buntil\s*\().*\.find_element\s*\(/, problem: 'find_element with no explicit wait: fails if the element renders a moment later.' },
    { re: /implicitly_wait\s*\(/, problem: 'Implicit waits mix badly with explicit waits and make timing unpredictable.' },
    { re: /datetime\.(now|today)\(\)|date\.today\(\)/, problem: 'Uses the current clock: results can change around midnight, month-end or time zones.' },
  ],
  examples: {
    timing: `wait = WebDriverWait(driver, 10)
wait.until(EC.invisibility_of_element_located((By.CSS_SELECTOR, ".spinner")))
wait.until(EC.element_to_be_clickable((By.ID, "submit"))).click()`,
    selector: `driver.find_element(By.ID, "cart").find_element(By.CSS_SELECTOR, "[data-testid='apply-coupon']").click()`,
    'test-data': `email = f"shopper.{uuid.uuid4().hex}@test.example"`,
    'order-dependency': `@pytest.fixture(autouse=True)
def clean_user(api, user):
    api.reset_saved_addresses(user)   # the state THIS test needs
    yield
    api.clean_up(user)`,
  },
  runOneTest: () => 'pytest "{file}" -k "{title}"',
  vocabulary: { setup: 'a pytest fixture', teardown: 'fixture teardown (after yield)', sleep: 'time.sleep', serial: 'running without -n (xdist)' },
};

const playwrightPython: FrameworkProfile = {
  id: 'playwright-python',
  name: 'Playwright (Python / pytest)',
  extensions: ['.py'],
  detect: (f) => (/pytest-playwright|\bplaywright\b/i.test(f.python) ? 4 : 0),
  errorPatterns: PLAYWRIGHT_PATTERNS,
  waitTimeout: PLAYWRIGHT_WAIT_TIMEOUT,
  antiPatterns: [
    { re: /wait_for_timeout\s*\(|time\.sleep\s*\(/, problem: 'Fixed sleep: wait for a locator state or a response instead.' },
    { re: /assert\s+[^\n]*\.(is_visible|is_enabled|text_content|inner_text|count)\(\)/, problem: 'One-shot check: reads the state once. Use expect(locator).to_be_visible(), which retries.' },
  ],
  examples: {
    timing: `page.get_by_role("button", name="Submit").click()
expect(page.get_by_test_id("dashboard")).to_be_visible()`,
    selector: `page.locator("#cart").get_by_role("button", name="Apply").click()`,
    'test-data': `email = f"shopper.{uuid.uuid4().hex}@test.example"`,
    'order-dependency': `@pytest.fixture(autouse=True)
def reset(api, user):
    api.reset(user)`,
  },
  runOneTest: () => 'pytest "{file}" -k "{title}"',
  vocabulary: { setup: 'a pytest fixture', teardown: 'fixture teardown (after yield)', sleep: 'wait_for_timeout / time.sleep', serial: 'running without -n (xdist)' },
};

/* ------------------------------------------------------------ BDD runners */

/** Name of the npm script that runs Cucumber (directly or through a TestCafe/Cucumber bridge), if any */
function bddScript(f: RepoFacts): string | undefined {
  const hit = f.npmScripts.find((s) => /:\s.*(cucumber-js|gherkin-testcafe|testcafe-cucumber|cucumber\.js)/.test(s));
  const name = hit?.match(/^(\S+): /)?.[1];
  return name && /^[\w:.-]+$/.test(name) ? name : undefined;
}

const cucumberJs: FrameworkProfile = {
  id: 'cucumber-js',
  name: 'Cucumber (JS)',
  extensions: ['.feature', '.js', '.ts'],
  bddRunner: true,
  detect: (f) => (has(f, '@cucumber/cucumber', 'cucumber') ? 3 : 0),
  errorPatterns: [],
  antiPatterns: [],
  examples: {},
  // A repo that wraps Cucumber in its own npm script (e.g. TestCafe + Cucumber runners) is run through that script
  runOneTest: (f) => {
    const script = bddScript(f);
    return script ? `npm run ${script} -- --name "{titleRe}"` : 'npx cucumber-js --name "{titleRe}"';
  },
  vocabulary: { setup: 'a Before hook', teardown: 'an After hook', sleep: 'fixed waits', serial: 'parallel: 0' },
};

const cucumberJvm: FrameworkProfile = {
  id: 'cucumber-jvm',
  name: 'Cucumber (Java)',
  extensions: ['.feature', '.java'],
  bddRunner: true,
  detect: (f) => (/io\.cucumber|cucumber-java/i.test(f.jvmBuild) ? 3 : 0),
  errorPatterns: [],
  antiPatterns: [],
  examples: {},
  runOneTest: () => 'mvn -q test -Dcucumber.filter.name="{titleRe}"',
  vocabulary: { setup: 'a @Before hook', teardown: 'an @After hook', sleep: 'Thread.sleep', serial: 'parallel=false' },
};

const reqnroll: FrameworkProfile = {
  id: 'reqnroll',
  name: 'Reqnroll / SpecFlow (.NET)',
  extensions: ['.feature', '.cs'],
  bddRunner: true,
  detect: (f) => (/Reqnroll|SpecFlow/i.test(f.csproj) ? 3 : 0),
  errorPatterns: [],
  antiPatterns: [],
  examples: {},
  runOneTest: () => DOTNET_RUN,
  vocabulary: { setup: '[BeforeScenario]', teardown: '[AfterScenario]', sleep: 'Thread.Sleep', serial: '[NonParallelizable]' },
};

/** Used when no framework is detected: advice in plain terms, all error signatures still apply. */
export const GENERIC_PROFILE: FrameworkProfile = {
  id: 'generic',
  name: 'Generic',
  extensions: [],
  detect: () => 0,
  errorPatterns: [],
  antiPatterns: [
    { re: /Thread\.Sleep\s*\(|Thread\.sleep\s*\(|Task\.Delay\s*\(|time\.sleep\s*\(|waitForTimeout\s*\(|wait_for_timeout\s*\(|cy\.wait\(\s*\d|browser\.pause\(\s*\d|\bt\.wait\(\s*\d|\bsleep\s*\(/, problem: 'Fixed sleep: too short on a slow run, wasted time on a fast one. Wait for the condition you actually need.' },
  ],
  examples: {
    timing: 'Wait for the specific condition the next step needs (element clickable, spinner gone, response received) instead of a fixed delay.',
    selector: 'Use a unique, stable attribute (id, data-testid, role + accessible name). Scope to a container when several elements match.',
    'test-data': 'Generate unique data per test (GUID, timestamp or worker index) and create/clean it in setup/teardown.',
    'order-dependency': 'Have each test create its own preconditions in setup, and have earlier tests clean up after themselves.',
  },
  vocabulary: { setup: 'setup', teardown: 'teardown', sleep: 'fixed sleeps', serial: 'running those tests serially' },
};

export const PROFILES: FrameworkProfile[] = [
  playwrightJs,
  cypress,
  webdriverio,
  testcafe,
  seleniumCsharp,
  playwrightDotnet,
  seleniumJava,
  seleniumPython,
  playwrightPython,
  cucumberJs,
  cucumberJvm,
  reqnroll,
];

export const ALL_ANTI_PATTERNS = [
  ...GENERIC_PROFILE.antiPatterns,
  ...PROFILES.flatMap((p) => p.antiPatterns),
  ...COMMON_ANTI_PATTERNS,
];
