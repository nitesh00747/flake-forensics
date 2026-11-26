import type { FailedStep } from '../types.js';

/**
 * Reqnroll and SpecFlow write a step trace into each test's output, e.g.
 *
 *   Given I am logged in as an agent
 *   -> done: LoginSteps.GivenIAmLoggedInAsAnAgent() (0.5s)
 *   When I submit the order
 *   -> error: The element is not visible (0.3s)
 *   Then I see the order total
 *   -> skipped because of previous errors
 *
 * That trace ends up in TRX <StdOut> or JUnit <system-out>. Reading it recovers the failing
 * step, and the step-definition method of every step that ran, without any reporting set-up.
 */

const STEP_LINE = /^\s*(Given|When|Then|And|But|\*)\s+(.+?)\s*$/;
const RESULT_LINE = /^\s*->\s*(done|error|skipped|pending|No matching step definition found)\b:?\s*(.*)$/i;

export interface BddTrace {
  steps: { text: string; status: string; binding?: string }[];
  failedStep?: FailedStep;
}

/** Returns undefined when the output is not a Reqnroll / SpecFlow step trace. */
export function parseBddTrace(output?: string): BddTrace | undefined {
  if (!output || !/^\s*->\s*(done|error|skipped|pending|No matching step definition found)/im.test(output)) return undefined;
  const lines = output.split(/\r?\n/);
  const steps: BddTrace['steps'] = [];
  for (let i = 0; i < lines.length; i++) {
    const step = STEP_LINE.exec(lines[i]);
    if (!step) continue;
    // The result line follows the step line, possibly after the step's own log output
    for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
      if (STEP_LINE.test(lines[j])) break;
      const res = RESULT_LINE.exec(lines[j]);
      if (!res) continue;
      const status = res[1].toLowerCase().startsWith('no matching') ? 'undefined' : res[1].toLowerCase();
      // "done: LoginSteps.GivenIAmLoggedIn() (0.5s)" -> binding "LoginSteps.GivenIAmLoggedIn()"
      const binding = status === 'done' ? res[2].replace(/\s*\(\d+(\.\d+)?s\)\s*$/, '').trim() || undefined : undefined;
      steps.push({ text: `${step[1]} ${step[2]}`, status, binding });
      break;
    }
  }
  if (steps.length === 0) return undefined;
  const failed = steps.find((s) => s.status === 'error');
  return { steps, failedStep: failed ? { text: failed.text } : undefined };
}

/** Attach the failing step to a parsed result when its output carries a Reqnroll / SpecFlow trace. */
export function withBddTrace<T extends { stdout?: string; outcome: string; failedStep?: FailedStep; bdd?: boolean }>(r: T): T {
  const trace = parseBddTrace(r.stdout);
  if (!trace) return r;
  return { ...r, bdd: true, failedStep: r.outcome === 'failed' ? trace.failedStep ?? r.failedStep : r.failedStep };
}
