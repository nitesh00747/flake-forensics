import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPatch } from './guardrails.js';

export interface GuardFinding {
  file: string;
  reasons: string[];
}

/**
 * Check uncommitted changes (or changes since `base`) against the fix guardrails.
 * Lets any editor, including Claude Code itself, prove a fix is not a lazy one.
 */
export function guardWorkingTree(repo: string, base = 'HEAD', files: string[] = []): GuardFinding[] {
  const opts = { cwd: repo, encoding: 'utf8' as const, maxBuffer: 50 * 1024 * 1024 };
  const diff = execFileSync('git', ['diff', '--no-color', '-U0', base, '--', ...files], opts);
  // New files are not in `git diff` until staged; check them too, or a lazy fix could hide in one
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '-z', '--', ...files], opts).split('\0').filter(Boolean);
  const added = untracked
    .filter((f) => CHECKED.test(f))
    .map((f) => {
      let text: string;
      try {
        text = readFileSync(join(repo, f), 'utf8');
      } catch {
        return '';
      }
      return [`+++ b/${f}`, ...text.split('\n').map((l) => `+${l}`)].join('\n');
    });
  return guardDiff([diff, ...added].join('\n'));
}

const CHECKED = /\.(cs|ts|tsx|js|jsx|mjs|cjs|java|kt|py|feature)$/i;

export function guardDiff(diff: string): GuardFinding[] {
  const perFile = new Map<string, { removed: string[]; added: string[] }>();
  let current: string | undefined;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      current = line.replace(/^\+\+\+ (b\/)?/, '').trim();
      if (current === '/dev/null') current = undefined;
      else if (!perFile.has(current)) perFile.set(current, { removed: [], added: [] });
      continue;
    }
    if (!current || line.startsWith('--- ') || line.startsWith('@@') || line.startsWith('diff ') || line.startsWith('index ')) continue;
    if (line.startsWith('-')) perFile.get(current)!.removed.push(line.slice(1));
    else if (line.startsWith('+')) perFile.get(current)!.added.push(line.slice(1));
  }
  const findings: GuardFinding[] = [];
  for (const [file, { removed, added }] of perFile) {
    if (!CHECKED.test(file)) continue;
    const reasons = checkPatch(removed.join('\n'), added.join('\n')).filter((r) => r !== 'Patch makes no change.');
    if (reasons.length) findings.push({ file, reasons });
  }
  return findings;
}
