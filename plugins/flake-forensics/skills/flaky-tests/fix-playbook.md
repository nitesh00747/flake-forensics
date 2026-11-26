# Fix playbook

Fix the cause, never the symptom. Write the fix in the repo's own framework and style (`FF detect` says which). These are **never** acceptable, and `FF guard` rejects them:

- Fixed sleeps: `Thread.Sleep` / `Thread.sleep`, `Task.Delay`, `waitForTimeout`, `wait_for_timeout`, `time.sleep`, `cy.wait(<ms>)`, `browser.pause(<ms>)`, `t.wait(<ms>)`
- A bigger timeout, retries or quarantine (`[Retry]`, `retries:`, `retryAnalyzer`, `@pytest.mark.flaky`, `--reruns`, `quarantineMode`)
- Skipping the test (`[Ignore]`, `@Disabled`, `test.skip`, `test.fixme`, `pytest.mark.skip`), empty `catch {}` / `except: pass`, deleting or weakening assertions

If the only way to make a test pass is one of the above, stop and tell the user why.

## Timing / async wait

Symptoms: a wait or action timed out, element stale / detached / covered / not visible, failing runs much slower than passing ones, a fail-only log line like "spinner still visible".

Fix: before the step that failed, wait for the **specific condition** it needs (element clickable, overlay gone, response received). After an action, wait for its visible result before asserting. Use assertions that retry instead of one-shot reads.

| Framework | The right pattern |
|---|---|
| Playwright (JS/TS) | `await expect(page.getByTestId('order-total')).toBeVisible()`; `page.waitForResponse(r => r.url().includes('/api/order'))` alongside the click |
| Playwright (.NET / Python) | `await Expect(Page.GetByTestId("order-total")).ToBeVisibleAsync()` / `expect(page.get_by_test_id("order-total")).to_be_visible()` |
| Cypress | `cy.intercept('POST','/api/order').as('order')` → click → `cy.wait('@order')`; `cy.get(...).should('be.visible')`. Never `{ force: true }` |
| Selenium (C#) | `new WebDriverWait(driver, TimeSpan.FromSeconds(10)).Until(d => ...)`, ignoring `StaleElementReferenceException` |
| Selenium (Java) | `new WebDriverWait(driver, Duration.ofSeconds(10)).until(ExpectedConditions.elementToBeClickable(...))` |
| Selenium (Python) | `WebDriverWait(driver, 10).until(EC.element_to_be_clickable((By.ID, "submit")))` |
| WebdriverIO | `await el.waitForClickable()`; `await expect(el).toBeDisplayed()` |
| TestCafe | `await t.expect(Selector('.spinner').exists).notOk()`; `await t.expect(Selector('[data-testid="order-total"]').visible).ok()` |

- Stale element: find the element again inside the wait instead of keeping an old reference.
- Covered element: wait for the overlay, banner or spinner to go. Don't force or JavaScript-click through it.
- If the project has a wait helper or base page method, use it.
- Use the existing timeout value. If the app is genuinely too slow for it, that is a performance bug to report, not a test fix.

## Unstable selector

Symptoms: element not found (without a wait timeout), "matched N elements" / strict mode violation, positional selectors like `//div[3]/button[2]`, `.nth(2)`, `.eq(2)`, generated CSS classes, or a fail-only log line showing the page layout changed (a banner or promo appeared).

Fix: an id, `data-testid` / `data-cy`, or role + accessible name. When several elements match, scope to a container first (`within`, `.find`, a parent locator). If no stable attribute exists, say so and suggest the dev team add a `data-testid`. Meanwhile use the most stable relative locator (label text, aria attributes, `withText`).

## Test data collision

Symptoms: duplicate key, unique constraint, `409 Conflict`, "already exists", deadlocks, especially with parallel workers or several agents.

Fix:
- Unique data per test: include a GUID/UUID, timestamp or worker index in emails, names and ids.
- Create what the test needs in its own setup (or a BDD `Before` hook), and delete it in teardown.
- If a shared account can't be avoided, run those tests serially (`[NonParallelizable]`, `test.describe.configure({ mode: 'serial' })`, a single spec, no `-n` for pytest-xdist) and say why in a comment.

## Order dependency / shared state

Symptoms: the report says it fails only right after one specific test.

Fix both sides:
- This test sets up its own preconditions instead of relying on seed data or an earlier test.
- The earlier test cleans up after itself in teardown / an `After` hook.
- Look for shared state: static or module-level variables, a reused browser session or cookies, shared accounts, a Cucumber World or context object that isn't reset.
- Confirm by running the two tests in the failing order.

## Environment / infrastructure

Symptoms: failures concentrated on one agent, browser/driver version mismatch, connection refused, DNS, out of memory, 502/503/504.

Do **not** change the test. Write up the finding for whoever owns the agents or environment: agent name, error, failure rate there vs elsewhere. Suggest pinning browser and driver versions (Selenium Manager, `npx playwright install --with-deps`, a fixed Docker image).

## Possible application bug

Symptoms: HTTP 500, unhandled server exceptions, errors originating in the app's own JavaScript, wrong values under load.

Do **not** change the test; it is doing its job. Draft a bug: endpoint or page, error, failure rate, run dates, and any server-side hint from the fail-only log lines.

## Unknown

Ask for more evidence instead of guessing: turn on screenshots, logs, videos or traces for failures (Playwright `trace: 'retain-on-failure'`, Cypress video, TestCafe `--screenshots on-fails`), and collect more runs. Then analyse again.
