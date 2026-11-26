import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Patch, VerificationResult } from '../types.js';
import { fillTemplate, type RunVars } from '../frameworks/index.js';

export function applyPatch(repoRoot: string, patch: Patch): { original: string } {
  const path = join(repoRoot, patch.file);
  const original = readFileSync(path, 'utf8');
  const parts = original.split(patch.search);
  if (parts.length !== 2) throw new Error(`Cannot apply patch: search text appears ${parts.length - 1} times in ${patch.file}`);
  writeFileSync(path, parts.join(patch.replace));
  return { original };
}

export function revertPatch(repoRoot: string, patch: Patch, original: string): void {
  writeFileSync(join(repoRoot, patch.file), original);
}

/** Render a patch as a unified-style diff for reports and PR descriptions. */
export function patchToDiff(patch: Patch): string {
  const minus = patch.search.split('\n').map((l) => `-${l}`);
  const plus = patch.replace.split('\n').map((l) => `+${l}`);
  return [`--- a/${patch.file}`, `+++ b/${patch.file}`, ...minus, ...plus].join('\n');
}

/**
 * Run the verification command N times. Every run must pass.
 * Placeholders: {test} full id, {name} test name, {title} leaf title, {titleRe} regex-escaped title,
 * {file} test file, {class} class name.
 */
export function verify(command: string, runs: number, vars: RunVars, cwd: string, onProgress?: (i: number, ok: boolean) => void): VerificationResult {
  const cmd = fillTemplate(command, vars);
  let passes = 0;
  let attempted = 0;
  for (let i = 1; i <= runs; i++) {
    attempted = i;
    const r = spawnSync(cmd, { shell: true, cwd, stdio: 'pipe', timeout: 15 * 60_000 });
    const ok = r.status === 0;
    if (ok) passes++;
    onProgress?.(i, ok);
    if (!ok) break; // one failure is enough to reject the fix
  }
  return { runs: attempted, passes, passed: passes === runs, command: cmd };
}
