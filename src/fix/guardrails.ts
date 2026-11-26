import { ALL_ANTI_PATTERNS, type AntiPatternRule } from '../frameworks/index.js';

/**
 * Guardrails reject "lazy" fixes that hide flakiness instead of removing it.
 * A fix must not add sleeps, raise timeouts, add retries, skip the test,
 * swallow exceptions, or weaken assertions.
 */

const count = (s: string, re: RegExp) => (s.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) ?? []).length;

// Sleeps in C#, Java, Python, Playwright (JS/.NET/Python), Cypress, WebdriverIO, TestCafe, plain JS
const SLEEP = /Thread\.[Ss]leep\s*\(|Task\.Delay\s*\(|[Ww]aitFor[Tt]imeout(Async)?\s*\(|wait_for_timeout\s*\(|time\.sleep\s*\(|cy\.wait\(\s*\d+|browser\.pause\(\s*\d+|\bt\.wait\(\s*\d+|new Promise\(\s*\(?\w*\)?\s*=>\s*setTimeout|\bsleep\s*\(/;
// Retries and quarantine: NUnit/xUnit, JUnit/TestNG, pytest-rerunfailures, Playwright/Cypress config, TestCafe
const RETRY = /[[,]\s*Retry\s*\(|RetryAttribute|retries\s*[:=]\s*[{1-9]|\.retry\s*\(|@RepeatedTest|@RetryingTest|@Retry|retryAnalyzer|rerunFailingTestsCount|reruns\s*=\s*[1-9]|--reruns|mark\.flaky|quarantine-?[Mm]ode|flaky\s*\(/i;
// Skips: NUnit/MSTest/xUnit, JUnit 4/5, TestNG, pytest, Mocha/Jest/Playwright/Cypress/TestCafe
const SKIP = /[[,]\s*(Ignore|Skip|Explicit)\b|Skip\s*=\s*"|@Ignore\b|@Disabled|enabled\s*=\s*false|\b(test|it|describe|fixture|context)\.(skip|fixme)\b|\bxit\s*\(|\bxdescribe\s*\(|pytest\.mark\.(skip|xfail)|pytest\.skip\(|Assert\.Ignore|Assert\.Inconclusive|Assumptions?\.assume/;
// Empty catch (C#, Java, JS) and Python except-pass
const SWALLOW = /catch\s*(\([^)]*\))?\s*\{\s*(\/\/[^\n]*)?\s*\}|except[^:\n]*:\s*\n?\s*pass\b|\.catch\(\s*\(\)\s*=>\s*\{?\s*\}?\s*\)/;
// Assertions: NUnit/xUnit/MSTest, FluentAssertions, JUnit/AssertJ/TestNG, pytest, Jest/Playwright/WDIO expect, Chai, Cypress should, TestCafe t.expect
const ASSERT = /\bAssert\.\w+|\bAssertions\.\w+|\bassert[A-Z]\w*\s*\(|\bexpect\s*\(|\.Should\(\)|\.should\(|\bassert\s|\bassertThat\s*\(|toHave\w*\(|toBe\w*\(|\.to\.(be|equal|have|eql|include)\b/;

/** Largest number that appears on a line mentioning a timeout, in milliseconds where we can tell. */
function maxTimeoutMs(code: string): number {
  let max = 0;
  for (const line of code.split(/\r?\n/)) {
    if (!/timeout|TimeSpan\.From|Duration\.of|WebDriverWait|setDefault(Navigation)?Timeout|Implicit(ly)?_?Wait/i.test(line)) continue;
    const secs = /(FromSeconds|Duration\.ofSeconds)\s*\(\s*(\d+(?:\.\d+)?)/i.exec(line);
    const mins = /(FromMinutes|Duration\.ofMinutes)\s*\(\s*(\d+(?:\.\d+)?)/i.exec(line);
    // Python/Java WebDriverWait(driver, 10), implicitly_wait(10), set_page_load_timeout(30): seconds
    const pySecs = /WebDriverWait\s*\(\s*\w+\s*,\s*(\d+(?:\.\d+)?)\s*\)|implicitly_wait\s*\(\s*(\d+)|_timeout\s*\(\s*(\d+)\s*\)/.exec(line);
    if (secs) max = Math.max(max, Number(secs[2]) * 1000);
    if (mins) max = Math.max(max, Number(mins[2]) * 60_000);
    if (pySecs) max = Math.max(max, Number(pySecs[1] ?? pySecs[2] ?? pySecs[3]) * 1000);
    for (const m of line.matchAll(/\b(\d{3,7})\b/g)) max = Math.max(max, Number(m[1]));
  }
  return max;
}

export function checkPatch(original: string, replacement: string): string[] {
  const reasons: string[] = [];
  if (count(replacement, SLEEP) > count(original, SLEEP)) reasons.push('Adds a fixed sleep/delay. Wait for a specific condition instead.');
  if (count(replacement, RETRY) > count(original, RETRY)) reasons.push('Adds retries, which hides the flakiness instead of fixing it.');
  if (count(replacement, SKIP) > count(original, SKIP)) reasons.push('Skips or ignores the test.');
  if (count(replacement, SWALLOW) > count(original, SWALLOW)) reasons.push('Adds an empty catch block that swallows failures.');
  if (count(replacement, ASSERT) < count(original, ASSERT)) reasons.push('Removes assertions, which weakens what the test checks.');
  const before = maxTimeoutMs(original);
  const after = maxTimeoutMs(replacement);
  if (after > before && before > 0) reasons.push(`Raises a timeout (${before}ms -> ${after}ms) instead of fixing what the test waits for.`);
  if (replacement.trim() === original.trim()) reasons.push('Patch makes no change.');
  return reasons;
}

export interface AntiPattern {
  line: number;
  code: string;
  problem: string;
}

/**
 * Spot well-known flaky patterns in a test body (numbered snippet from extractBlock).
 * Pass the detected framework's rules; by default every framework's rules are used.
 */
export function findAntiPatterns(numberedSnippet: string, rules: AntiPatternRule[] = ALL_ANTI_PATTERNS): AntiPattern[] {
  const out: AntiPattern[] = [];
  for (const raw of numberedSnippet.split('\n')) {
    const m = /^\s*(\d+)\s{2}(.*)$/.exec(raw);
    if (!m) continue;
    const [, lineNo, code] = m;
    if (/^\s*(\/\/|#|\*)/.test(code)) continue;
    for (const r of rules) {
      if (r.re.test(code)) {
        out.push({ line: Number(lineNo), code: code.trim(), problem: r.problem });
        break;
      }
    }
  }
  return out;
}
