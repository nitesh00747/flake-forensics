import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import type { SourceLocation } from '../types.js';
import { extractBlock } from './source-locator.js';

/**
 * Find the step definition that a Gherkin step binds to, from the step text alone.
 * Used when a report names the failing step but not where its code lives
 * (Reqnroll / SpecFlow traces in TRX, some Cucumber reports).
 *
 *   C#    [When(@"I submit the order")]  [When("I enter shipping zip {string}")]
 *   Java  @When("I submit the order")
 *   JS/TS When('I submit the order', ...)   When(/^I submit (.*)$/, ...)
 *   Py    @when("I submit the order")      @when(parsers.parse("zip {zip}"))
 */

const EXT = new Set(['.cs', '.java', '.kt', '.js', '.ts', '.mjs', '.cjs', '.py']);
const SKIP = new Set(['node_modules', 'bin', 'obj', 'dist', 'build', 'target', '.git', '.venv', 'venv', '__pycache__']);

interface Definition {
  file: string;
  line: number;
  pattern: string;
  /** true = regular expression; false = Cucumber expression / plain text */
  isRegex: boolean;
}

const DEF_PATTERNS: { re: RegExp; ext: RegExp; regexOf?: (m: RegExpExecArray) => boolean; patternOf: (m: RegExpExecArray) => string }[] = [
  // C# attributes (verbatim @"..." uses "" for a quote; regular "..." uses \")
  {
    ext: /\.cs$/,
    re: /\[\s*(?:Given|When|Then|StepDefinition)\s*\(\s*(@?)"((?:[^"\\]|\\.|"")*)"/g,
    patternOf: (m) => (m[1] ? m[2].replace(/""/g, '"') : m[2].replace(/\\(.)/g, '$1')),
  },
  // Java / Kotlin annotations
  { ext: /\.(java|kt)$/, re: /@(?:Given|When|Then|And|But)\s*\(\s*"((?:[^"\\]|\\.)*)"/g, patternOf: (m) => m[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"') },
  // JS/TS string patterns
  { ext: /\.(js|ts|mjs|cjs)$/, re: /\b(?:Given|When|Then|defineStep|Step)\s*\(\s*(['"`])((?:(?!\1)[^\\]|\\.)*)\1/g, patternOf: (m) => m[2].replace(/\\(.)/g, '$1') },
  // JS/TS regex literal patterns
  { ext: /\.(js|ts|mjs|cjs)$/, re: /\b(?:Given|When|Then|defineStep|Step)\s*\(\s*\/((?:[^/\\\n]|\\.)+)\/[gimsuy]*\s*,/g, patternOf: (m) => m[1], regexOf: () => true },
  // Python behave / pytest-bdd
  { ext: /\.py$/, re: /@(?:given|when|then|step)\s*\(\s*(?:parsers\.\w+\(\s*)?[rbu]?(['"])(.+?)\1/g, patternOf: (m) => m[2] },
];

function listFiles(root: string, out: string[] = []): string[] {
  let entries: string[] = [];
  try {
    entries = readdirSync(root);
  } catch {
    return out;
  }
  for (const e of entries) {
    if (SKIP.has(e) || e.startsWith('.')) continue;
    const p = join(root, e);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) listFiles(p, out);
    else if (EXT.has(extname(e).toLowerCase()) && st.size < 2_000_000) out.push(p);
  }
  return out;
}

export function findStepDefinitions(repoRoot: string): Definition[] {
  const defs: Definition[] = [];
  for (const file of listFiles(repoRoot)) {
    const text = readFileSync(file, 'utf8');
    if (!/Given|When|Then|given|when|then|StepDefinition|defineStep/.test(text)) continue;
    for (const d of DEF_PATTERNS) {
      if (!d.ext.test(file)) continue;
      d.re.lastIndex = 0;
      for (let m = d.re.exec(text); m; m = d.re.exec(text)) {
        const pattern = d.patternOf(m);
        const line = text.slice(0, m.index).split('\n').length;
        defs.push({ file, line, pattern, isRegex: d.regexOf?.(m) ?? looksLikeRegex(pattern) });
      }
    }
  }
  return defs;
}

/** Reqnroll/SpecFlow default to regex; Cucumber expressions use {placeholders}. */
function looksLikeRegex(p: string): boolean {
  if (/\{(string|int|float|word|double|long|byte|short|bigdecimal|biginteger|)\}/.test(p)) return false;
  return /^\^|\$$|\(\.\*\)|\(\.\+\)|\\d|\\w|\\s|\[\^|\(\?:/.test(p);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Cucumber expression / Python parse format -> RegExp */
export function expressionToRegex(expr: string): RegExp {
  const parts: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const brace = /^\{([^}]*)\}/.exec(expr.slice(i));
    if (brace) {
      const name = brace[1];
      parts.push(
        name === 'string' ? `(?:"[^"]*"|'[^']*')`
          : name === 'int' || name === 'long' || name === 'byte' || name === 'short' || name === 'biginteger' ? '-?\\d+'
            : name === 'float' || name === 'double' || name === 'bigdecimal' ? '-?\\d*[.,]?\\d+'
              : name === 'word' ? '\\S+'
                : '.*?',
      );
      i += brace[0].length;
      continue;
    }
    const optional = /^\(([^)]*)\)/.exec(expr.slice(i));
    if (optional) {
      parts.push(`(?:${escapeRe(optional[1])})?`);
      i += optional[0].length;
      continue;
    }
    const alt = /^([^\s/(){}]+(?:\/[^\s/(){}]+)+)/.exec(expr.slice(i));
    if (alt) {
      parts.push(`(?:${alt[1].split('/').map(escapeRe).join('|')})`);
      i += alt[0].length;
      continue;
    }
    parts.push(escapeRe(expr[i]));
    i++;
  }
  return new RegExp(`^${parts.join('')}$`);
}

function toRegex(d: Definition): RegExp | undefined {
  try {
    if (d.isRegex) {
      const src = d.pattern.startsWith('^') ? d.pattern : `^${d.pattern}`;
      return new RegExp(src.endsWith('$') ? src : `${src}$`);
    }
    return expressionToRegex(d.pattern);
  } catch {
    return undefined;
  }
}

/** "When I submit the order" -> the step definition it binds to, or undefined. */
export function locateStepByText(repoRoot: string, stepText: string, defs = findStepDefinitions(repoRoot)): SourceLocation | undefined {
  const text = stepText.replace(/^\s*(Given|When|Then|And|But|\*)\s+/i, '').trim();
  const matches = defs.filter((d) => toRegex(d)?.test(text));
  if (matches.length === 0) return undefined;
  // Prefer the most specific pattern (longest literal), like Cucumber's own ambiguity rules would surface
  matches.sort((a, b) => b.pattern.length - a.pattern.length);
  const best = matches[0];
  return { file: relative(repoRoot, best.file), line: best.line, snippet: extractBlock(best.file, best.line) };
}
