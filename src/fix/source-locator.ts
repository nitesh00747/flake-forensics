import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import type { SourceLocation } from '../types.js';
import { leafTitle } from '../frameworks/detect.js';

const SOURCE_EXT = new Set(['.cs', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.java', '.kt', '.py', '.feature']);
const SKIP_DIRS = new Set(['node_modules', 'bin', 'obj', 'dist', 'build', 'target', '.git', '.venv', 'venv', '__pycache__', 'TestResults', 'playwright-report', 'cypress/videos']);

function listSourceFiles(root: string, out: string[] = []): string[] {
  for (const entry of readdirSync(root)) {
    if (SKIP_DIRS.has(entry) || entry.startsWith('.')) continue;
    const p = join(root, entry);
    const st = statSync(p);
    if (st.isDirectory()) listSourceFiles(p, out);
    else if (SOURCE_EXT.has(extname(p).toLowerCase()) && st.size < 2_000_000) out.push(p);
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** "Scenario: Register a new customer" -> "RegisterANewCustomer" (Reqnroll / SpecFlow naming) */
export function scenarioToMethod(title: string): string {
  return title
    .replace(/[^A-Za-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('');
}

/**
 * Find where a test is defined. Tries, in order:
 *  - C# / Java / Kotlin method definitions:   void|Task Name(
 *  - Python test functions:                   def name(
 *  - JS/TS test titles (Playwright, Cypress, WebdriverIO, TestCafe, Jest, Mocha):  test('...title...'
 *  - Cucumber / Reqnroll scenarios:           Scenario: title  (exact, or collapsed to a method name)
 *  - any whole-word mention
 * A file named in the result (e.g. JUnit classname "tests/checkout.spec.ts") is preferred.
 */
export function locateTest(repoRoot: string, testId: string, name: string, className?: string): SourceLocation | undefined {
  // Leaf title: drop describe blocks ("Checkout › applies coupon"), parameters ("Name(1)", "test_x[chrome]")
  const method = leafTitle(name);
  const classHint = (className ?? testId.split('.').slice(-2, -1)[0] ?? '').split(/[./\\]/).pop();
  const fileHint = (className ?? '').replace(/\\/g, '/');
  const files = listSourceFiles(repoRoot);

  const methodDef = new RegExp(`\\b(void|Task|async\\s+Task|public\\s+\\w+|fun)\\s+${escape(method)}\\s*\\(`);
  const pyDef = new RegExp(`^\\s*(async\\s+)?def\\s+${escape(method)}\\s*\\(`);
  const titleDef = new RegExp(`\\b(test|it|specify|scenario)(\\.only)?\\s*\\(\\s*['"\`][^'"\`]*${escape(method)}`);
  const wordRe = /^[\w$]+$/.test(method) ? new RegExp(`\\b${escape(method)}\\b`) : undefined;
  const lowerTitle = method.toLowerCase();

  const candidates: { file: string; line: number; score: number }[] = [];
  for (const file of files) {
    const rel = relative(repoRoot, file).replace(/\\/g, '/');
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    const inClass = classHint ? lines.some((l) => new RegExp(`\\bclass\\s+${escape(classHint)}\\b`).test(l)) : false;
    const namedFile = fileHint && (rel === fileHint || rel.endsWith(`/${fileHint}`) || fileHint.endsWith(rel)) ? 5 : 0;
    lines.forEach((l, i) => {
      let score = 0;
      if (methodDef.test(l) || pyDef.test(l)) score = 10;
      else if (titleDef.test(l)) score = 9;
      else if (/^\s*Scenario( Outline| Template)?:/i.test(l)) {
        const title = l.replace(/^\s*Scenario( Outline| Template)?:/i, '').trim();
        if (title.toLowerCase() === lowerTitle) score = 9;
        else if (scenarioToMethod(title).toLowerCase() === method.toLowerCase()) score = 8;
      } else if (wordRe?.test(l)) score = 1;
      if (score > 0) candidates.push({ file, line: i + 1, score: score + (inClass ? 2 : 0) + namedFile });
    });
  }
  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return { file: relative(repoRoot, best.file), line: best.line, snippet: extractBlock(best.file, best.line) };
}

/**
 * Resolve a Cucumber step-definition location to source:
 *  - "features/step_definitions/checkout.steps.js:42"   (cucumber-js)
 *  - "com.acme.steps.CheckoutSteps.submitOrder()"         (Cucumber-JVM)
 *  - "CheckoutSteps.SubmitOrder()"                        (Reqnroll-style)
 */
export function locateStepDefinition(repoRoot: string, location: string): SourceLocation | undefined {
  const pathLine = /^(.+\.\w+):(\d+)(:\d+)?$/.exec(location.trim());
  if (pathLine) {
    const [, path, line] = pathLine;
    const candidates = [join(repoRoot, path), path];
    for (const abs of candidates) {
      try {
        if (statSync(abs).isFile()) return { file: relative(repoRoot, abs), line: Number(line), snippet: extractBlock(abs, Number(line)) };
      } catch {
        /* try next */
      }
    }
    // Absolute path from another machine: match by the trailing part
    const tail = path.replace(/\\/g, '/').split('/').slice(-3).join('/');
    const hit = listSourceFiles(repoRoot).find((f) => f.replace(/\\/g, '/').endsWith(tail));
    if (hit) return { file: relative(repoRoot, hit), line: Number(line), snippet: extractBlock(hit, Number(line)) };
    return undefined;
  }
  const jvm = /([\w$]+)\.([\w$]+)\s*\(/.exec(location);
  if (jvm) return locateTest(repoRoot, `${jvm[1]}.${jvm[2]}`, jvm[2], jvm[1]);
  return undefined;
}

/** Grab the test body: from the definition line to its closing brace (or ~40 lines). */
export function extractBlock(absFile: string, line: number, maxLines = 60): string {
  const lines = readFileSync(absFile, 'utf8').split(/\r?\n/);
  const start = Math.max(0, line - 1 - 3); // include attributes / decorators above
  let depth = 0;
  let opened = false;
  let end = Math.min(lines.length, line - 1 + maxLines);
  for (let i = line - 1; i < Math.min(lines.length, line - 1 + maxLines); i++) {
    for (const ch of lines[i]) {
      if (ch === '{') {
        depth++;
        opened = true;
      } else if (ch === '}') depth--;
    }
    if (opened && depth <= 0) {
      end = i + 1;
      break;
    }
  }
  if (!opened) end = Math.min(lines.length, line - 1 + 15);
  return lines
    .slice(start, end)
    .map((l, i) => `${String(start + i + 1).padStart(4)}  ${l}`)
    .join('\n');
}
