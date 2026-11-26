import type { FailedStep, Outcome, TestResult } from '../types.js';

type Parsed = Omit<TestResult, 'runId' | 'commit'>;

interface CukeStep {
  keyword?: string;
  name?: string;
  hidden?: boolean;
  result?: { status?: string; duration?: number; error_message?: string };
  match?: { location?: string };
  output?: string[];
}
interface CukeElement {
  id?: string;
  name?: string;
  type?: string;
  keyword?: string;
  line?: number;
  start_timestamp?: string;
  steps?: CukeStep[];
  before?: CukeStep[];
  after?: CukeStep[];
}
interface CukeFeature {
  uri?: string;
  name?: string;
  elements?: CukeElement[];
}

/** True when the text is a Cucumber JSON report (cucumber-js, Cucumber-JVM, Reqnroll/SpecFlow JSON formatters). */
export function looksLikeCucumber(text: string): boolean {
  const t = text.trimStart();
  if (!t.startsWith('[')) return false;
  return /"elements"\s*:/.test(t.slice(0, 200_000)) && /"steps"\s*:/.test(t.slice(0, 200_000));
}

/** Cucumber reports step durations in nanoseconds. */
const nsToMs = (ns?: number) => (ns ? ns / 1e6 : 0);

function outcomeOf(steps: CukeStep[]): Outcome {
  const statuses = steps.map((s) => (s.result?.status ?? '').toLowerCase());
  if (statuses.some((s) => s === 'failed' || s === 'ambiguous')) return 'failed';
  if (statuses.length && statuses.every((s) => s === 'passed' || s === 'skipped') && statuses.includes('passed')) return 'passed';
  return 'skipped'; // undefined / pending / all skipped
}

function stepText(s: CukeStep): string {
  const kw = (s.keyword ?? '').trim();
  if (!s.name && (kw === 'Before' || kw === 'After' || s.hidden)) return `${kw || 'Hook'} hook`;
  return `${kw} ${s.name ?? ''}`.trim();
}

/**
 * One scenario run = one test result. Background steps (separate elements in Cucumber-JVM)
 * are folded into the scenario that follows. Step lines are written to stdout with their status,
 * so pass-vs-fail comparison points straight at the step where runs diverge.
 */
export function parseCucumber(json: string): { results: Parsed[]; startTime?: string } {
  const features = JSON.parse(json) as CukeFeature[];
  const results: Parsed[] = [];
  let startTime: string | undefined;

  for (const feature of features) {
    const featureName = feature.name?.trim() || feature.uri || 'Feature';
    const elements = feature.elements ?? [];
    const nameCount = new Map<string, number>();
    elements.forEach((e) => e.type !== 'background' && nameCount.set(e.name ?? '', (nameCount.get(e.name ?? '') ?? 0) + 1));

    let background: CukeStep[] = [];
    for (const el of elements) {
      if (el.type === 'background') {
        background = el.steps ?? [];
        continue;
      }
      const steps = [...(el.before ?? []), ...background, ...(el.steps ?? []), ...(el.after ?? [])];
      background = [];
      startTime ??= el.start_timestamp;

      // Scenario Outline rows share a name; the line number keeps each row a separate, stable test
      const baseName = el.name?.trim() || el.id || 'Scenario';
      const name = (nameCount.get(el.name ?? '') ?? 0) > 1 && el.line ? `${baseName} (line ${el.line})` : baseName;
      const outcome = outcomeOf(steps);

      const failed = steps.find((s) => ['failed', 'ambiguous'].includes((s.result?.status ?? '').toLowerCase()));
      const failedStep: FailedStep | undefined = failed ? { text: stepText(failed), location: failed.match?.location } : undefined;

      const stdout = steps
        .filter((s) => !s.hidden || (s.result?.status ?? '').toLowerCase() === 'failed')
        .flatMap((s) => [`${stepText(s)} [${(s.result?.status ?? 'unknown').toLowerCase()}]`, ...(s.output ?? [])])
        .join('\n');

      results.push({
        testId: `${featureName} > ${name}`,
        name,
        className: featureName,
        outcome,
        durationMs: Math.round(steps.reduce((sum, s) => sum + nsToMs(s.result?.duration), 0)),
        errorMessage: failed?.result?.error_message?.trim() || undefined,
        stackTrace: failed?.result?.error_message?.trim() || undefined,
        stdout,
        startTime: el.start_timestamp,
        failedStep,
        bdd: true,
      });
    }
  }
  return { results, startTime };
}
