export * from './types.js';
export { PROFILES, GENERIC_PROFILE, ALL_ANTI_PATTERNS } from './profiles.js';
export { COMMON_PATTERNS, COMMON_ANTI_PATTERNS } from './patterns.js';
export { gatherFacts, detectFrameworks, profileFor, runCommandFor, fillTemplate, leafTitle, describeDetected, defaultShell, UnsafeValueError } from './detect.js';
export type { ShellKind } from './detect.js';
export type { Detected, RunVars } from './detect.js';

import { PROFILES } from './profiles.js';
import { COMMON_PATTERNS } from './patterns.js';
import type { ErrorPattern } from './types.js';

/** Every error signature from every framework, de-duplicated. Classification never depends on detection. */
export const ALL_ERROR_PATTERNS: ErrorPattern[] = [...new Set([...COMMON_PATTERNS, ...PROFILES.flatMap((p) => p.errorPatterns)])];

/** Failure text meaning "a wait gave up" in any framework */
export const ALL_WAIT_TIMEOUTS: RegExp[] = [...new Set(PROFILES.map((p) => p.waitTimeout).filter((r): r is RegExp => !!r))];
