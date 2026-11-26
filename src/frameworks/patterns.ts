import type { AntiPatternRule, ErrorPattern } from './types.js';

/**
 * Error signatures shared by several frameworks. Each profile lists the sets it can produce;
 * the classifier always uses the union, so a wrong framework guess never hides a cause.
 */

/** Any language, any framework: data, infrastructure, server errors, assertions */
export const COMMON_PATTERNS: ErrorPattern[] = [
  { cause: 'timing', re: /timed? ?out|exceeded/i, weight: 0.6, why: 'a wait timed out' },
  { cause: 'timing', re: /(AssertionError|Expected|expect\().*(but was|Received|Actual|to equal|to be|!=|==)/is, weight: 0.3, why: 'an assertion saw a different value on some runs, often reading state before it settled' },
  { cause: 'test-data', re: /duplicate key|UNIQUE (KEY )?constraint|Violation of (PRIMARY|UNIQUE) KEY|IntegrityError|already exists|DuplicateKeyException|unique_violation/i, weight: 0.9, why: 'two runs tried to create the same record' },
  { cause: 'test-data', re: /\b409\b|Conflict|deadlock|record (is )?locked|concurrency (violation|conflict)|optimistic lock/i, weight: 0.7, why: 'tests competed for the same data' },
  { cause: 'environment', re: /ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN|connection (refused|reset)|network is unreachable|Name or service not known|ConnectException|UnknownHostException/i, weight: 0.8, why: 'a network dependency was unreachable' },
  { cause: 'environment', re: /OutOfMemory|out of memory|No space left on device|disk full|ENOSPC|heap out of memory/i, weight: 0.85, why: 'the machine ran out of resources' },
  { cause: 'environment', re: /\b50[234]\b|Bad Gateway|Service Unavailable|Gateway Time-?out/i, weight: 0.6, why: 'an upstream service was unavailable' },
  { cause: 'environment', re: /certificate|SSL|TLS handshake|CERT_/i, weight: 0.5, why: 'a certificate / TLS problem on some machines' },
  { cause: 'possible-app-bug', re: /\b500\b|Internal Server Error|unhandled exception|status code 500/i, weight: 0.7, why: 'the application itself returned a server error' },
];

/** Selenium WebDriver in any language (C#, Java, Python, JS) and WebdriverIO */
export const SELENIUM_PATTERNS: ErrorPattern[] = [
  { cause: 'timing', re: /WebDriverTimeoutException|\bTimeoutException\b/, weight: 0.8, why: 'an explicit wait timed out' },
  { cause: 'timing', re: /StaleElementReference|stale element reference|element is not attached/i, weight: 0.8, why: 'the element was re-rendered between finding it and using it' },
  { cause: 'timing', re: /ElementClickIntercepted|element click intercepted|not clickable at point|Other element would receive the click/i, weight: 0.75, why: 'something (spinner, overlay, banner) was covering the element' },
  { cause: 'timing', re: /ElementNotInteractable|element not interactable/i, weight: 0.6, why: 'the element existed but was not ready to use' },
  { cause: 'selector', re: /NoSuchElement|Unable to locate element|no such element/i, weight: 0.7, why: 'the locator did not match anything' },
  { cause: 'selector', re: /InvalidSelector|invalid selector|is not a valid (XPath|selector)/i, weight: 0.6, why: 'the selector itself is invalid on some page states' },
  { cause: 'environment', re: /SessionNotCreated|session not created|chrome not reachable|DevToolsActivePort|only supports Chrome version|unknown error: cannot find Chrome binary|NoSuchSession|invalid session id/i, weight: 0.85, why: 'the browser or driver failed to start or crashed' },
];
export const SELENIUM_WAIT_TIMEOUT = /WebDriverTimeoutException|\bTimeoutException\b/;

/** Playwright in any language */
export const PLAYWRIGHT_PATTERNS: ErrorPattern[] = [
  { cause: 'timing', re: /TimeoutError|Timeout \d+ ?ms exceeded/i, weight: 0.8, why: 'an action or wait hit its timeout' },
  { cause: 'timing', re: /intercepts pointer events|element is not visible|element is not stable|element is not enabled|detached from (the )?DOM/i, weight: 0.75, why: 'the element was covered, moving or not ready when the action ran' },
  { cause: 'selector', re: /strict mode violation|resolved to \d+ elements/i, weight: 0.9, why: 'the locator matched more than one element' },
  { cause: 'environment', re: /Target (page, context or browser )?(has been )?closed|browser has disconnected|Executable doesn't exist|Host system is missing dependencies/i, weight: 0.85, why: 'the browser crashed or is not installed correctly on that machine' },
];
export const PLAYWRIGHT_WAIT_TIMEOUT = /TimeoutError|Timeout \d+ ?ms exceeded/i;

/** .NET test runners */
export const DOTNET_PATTERNS: ErrorPattern[] = [
  { cause: 'timing', re: /TaskCanceledException|Task was canceled|OperationCanceled/i, weight: 0.5, why: 'an async operation was cancelled before it finished' },
];

/** Line-level smells that apply in every language */
export const COMMON_ANTI_PATTERNS: AntiPatternRule[] = [
  { re: /"[\w.+-]+@[\w-]+\.\w+"|'[\w.+-]+@[\w-]+\.\w+'/, problem: 'Hard-coded email/identifier: parallel runs will collide on the same record. Generate unique data per test.' },
  { re: /nth-child|:nth-of-type|\(\/\/[^)]*\)\[\d+\]|\/\/div\[\d+\]|\/html\//, problem: 'Position-based selector: breaks whenever layout or order changes. Prefer an id, data-testid or role.' },
];
