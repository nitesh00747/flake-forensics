import type { FixSuggestion, FlakyTest, SourceLocation } from '../types.js';
import { shortName } from '../analysis/classifier.js';
import { findAntiPatterns } from './guardrails.js';
import {
  COMMON_ANTI_PATTERNS,
  GENERIC_PROFILE,
  detectFrameworks,
  profileFor,
  runCommandFor,
  type Detected,
  type FrameworkProfile,
  type RepoFacts,
  type Vocabulary,
} from '../frameworks/index.js';

/** What we know about the repo, so advice uses the right framework's words, examples and run command. */
export interface SuggestionContext {
  facts: RepoFacts;
  detected: Detected[];
}

export function suggestionContext(facts: RepoFacts): SuggestionContext {
  return { facts, detected: detectFrameworks(facts) };
}

function steps(f: FlakyTest, v: Vocabulary): { summary: string; steps: string[] } {
  const d = f.divergence;
  switch (f.rootCause) {
    case 'timing':
      return {
        summary: 'The test acts or asserts before the page/app is ready. Replace fixed waits and one-shot reads with waits for a specific condition.',
        steps: [
          'Find the step that failed (see the error and the first divergent log line).',
          'Before that step, wait for the specific thing it depends on: element clickable, spinner gone, API response received.',
          `Remove any ${v.sleep} in the test; fixed waits cause this, they do not fix it.`,
          'Do not raise the timeout. If the app is genuinely slow, that is a performance bug to report.',
        ],
      };
    case 'selector':
      return {
        summary: 'The locator is fragile: it sometimes matches nothing, or more than one element.',
        steps: [
          'Replace position-based XPath / nth-child selectors with an id, data-testid or accessible role + name.',
          'If several elements match (e.g. a hidden mobile copy), scope the locator to its container.',
          'Ask the dev team to add data-testid attributes to elements tests depend on.',
        ],
      };
    case 'test-data':
      return {
        summary: 'Runs collide on shared test data (same user, email or record).',
        steps: [
          'Generate unique data per test (GUID / timestamp / worker index in emails and names).',
          'Create the data the test needs in setup and delete it in teardown, rather than relying on seeded records.',
          `If a shared account is unavoidable, stop running those tests in parallel (${v.serial}).`,
        ],
      };
    case 'order-dependency': {
      const pred = d.predecessorStats.find((p) => p.fails >= 2);
      return {
        summary: `The test depends on what ran before it${pred ? `; it fails after ${shortName(pred.testId)}` : ''}.`,
        steps: [
          pred ? `Check what ${shortName(pred.testId)} changes (data, cookies, settings, static fields) and does not undo.` : 'Find which earlier test changes shared state.',
          `Make this test set up its own preconditions in ${v.setup} instead of assuming them.`,
          `Make the earlier test clean up after itself in ${v.teardown}.`,
          'Confirm by running the two tests in that order locally.',
        ],
      };
    }
    case 'environment': {
      const top = d.agentStats[0];
      return {
        summary: 'The failures come from the machine or infrastructure, not the test code. Do not change the test.',
        steps: [
          top ? `Check agent "${top.agent}": browser/driver versions, disk space, memory, network access.` : 'Check the build agents for version drift and resources.',
          'Pin browser and driver versions in the pipeline (Selenium Manager, `npx playwright install`, or a fixed Docker image).',
          'Route this to whoever owns the build agents, with this report attached.',
        ],
      };
    }
    case 'possible-app-bug':
      return {
        summary: 'The application itself intermittently returns an error. This may be a real race condition in the product. Do not hide it in the test.',
        steps: [
          'Raise a bug with the failing request, time and environment.',
          'Check server logs around the failure times for exceptions.',
          'Keep the test as is. It is doing its job.',
        ],
      };
    default:
      return {
        summary: 'No clear signature yet. Collect more evidence.',
        steps: [
          'Turn on logging / screenshots / traces for failing runs (e.g. Playwright trace "retain-on-failure", Cypress video, TestCafe screenshots).',
          'Run the test 20-50 times locally and in CI to get more failure samples.',
          'Re-run this analysis once more failures are recorded.',
        ],
      };
  }
}

export function ruleBasedSuggestion(f: FlakyTest, source?: SourceLocation, ctx?: SuggestionContext): FixSuggestion {
  const profile: FrameworkProfile = ctx ? profileFor(source?.file, ctx.detected) : GENERIC_PROFILE;
  const { summary, steps: s } = steps(f, profile.vocabulary);
  const extra: string[] = [];
  if (f.failedStep) {
    extra.push(`Failing step: "${f.failedStep.text}"${f.failedStep.location ? ` (step definition at ${f.failedStep.location})` : ''}. The fix usually belongs in that step definition or the page object it calls.`);
  }
  if (source) {
    // Group repeats of the same problem so the list stays short
    const rules = [...profile.antiPatterns, ...GENERIC_PROFILE.antiPatterns, ...COMMON_ANTI_PATTERNS];
    const grouped = new Map<string, { lines: number[]; code: string }>();
    for (const ap of findAntiPatterns(source.snippet, rules)) {
      const g = grouped.get(ap.problem) ?? { lines: [], code: ap.code };
      g.lines.push(ap.line);
      grouped.set(ap.problem, g);
    }
    for (const [problem, g] of grouped) {
      const where = g.lines.length === 1 ? `line ${g.lines[0]}` : `lines ${g.lines.join(', ')}`;
      extra.push(`Spotted in the test: ${source.file} ${where}${g.lines.length === 1 ? ` (\`${g.code}\`)` : ''}: ${problem}`);
    }
  }
  const runCommand = ctx
    ? runCommandFor({ bdd: f.bdd, profile, detected: ctx.detected, facts: ctx.facts, vars: { test: f.testId, name: f.name, file: source?.file } })
    : undefined;
  if (runCommand && !['environment', 'possible-app-bug'].includes(f.rootCause)) extra.push(`Run just this test to check a fix: \`${runCommand}\``);
  return {
    framework: profile === GENERIC_PROFILE ? undefined : profile.name,
    runCommand,
    summary,
    steps: [...s, ...extra],
    example: profile.examples[f.rootCause] ?? GENERIC_PROFILE.examples[f.rootCause],
    source,
  };
}
