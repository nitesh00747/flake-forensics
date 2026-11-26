import type { FailedStep, Outcome, TestResult } from '../types.js';

type Parsed = Omit<TestResult, 'runId' | 'commit'>;

/**
 * Cucumber Messages: newline-delimited JSON, one "envelope" per line.
 * Produced by Reqnroll v3+ (`message` formatter), cucumber-js (`--format message`),
 * Cucumber-JVM (`message` plugin) and others. See https://github.com/cucumber/messages.
 */

interface Duration {
  seconds?: number | string;
  nanos?: number;
}
interface StepResult {
  status?: string;
  duration?: Duration;
  message?: string;
  exception?: { type?: string; message?: string };
}
type Envelope = Record<string, any>;

const ENVELOPE_KEYS = ['meta', 'source', 'gherkinDocument', 'pickle', 'stepDefinition', 'hook', 'testRunStarted', 'testCase', 'testCaseStarted', 'testStepFinished', 'testCaseFinished', 'testRunFinished', 'attachment', 'parameterType', 'undefinedParameterType'];

/** True when the text is a Cucumber Messages stream. */
export function looksLikeCucumberMessages(text: string): boolean {
  const first = text.split(/\r?\n/, 5).find((l) => l.trim());
  if (!first || !first.trimStart().startsWith('{')) return false;
  try {
    const obj = JSON.parse(first);
    return Object.keys(obj).some((k) => ENVELOPE_KEYS.includes(k));
  } catch {
    return false;
  }
}

const durationMs = (d?: Duration) => (d ? Number(d.seconds ?? 0) * 1000 + (d.nanos ?? 0) / 1e6 : 0);

function outcomeOf(statuses: string[]): Outcome {
  if (statuses.some((s) => s === 'failed' || s === 'ambiguous')) return 'failed';
  if (statuses.length && statuses.includes('passed') && statuses.every((s) => s === 'passed' || s === 'skipped')) return 'passed';
  return 'skipped';
}

export function parseCucumberMessages(ndjson: string): { results: Parsed[]; startTime?: string } {
  const envelopes: Envelope[] = [];
  for (const line of ndjson.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      envelopes.push(JSON.parse(line));
    } catch {
      /* tolerate a truncated last line */
    }
  }

  // --- Index the static parts: documents, pickles, step definitions, test cases
  const featureByUri = new Map<string, string>();
  const keywordByNode = new Map<string, string>(); // gherkin step id -> "When"
  const lineByNode = new Map<string, number>(); // scenario / example row id -> line
  const pickles = new Map<string, any>();
  const stepDefs = new Map<string, string>(); // id -> location text
  const testCases = new Map<string, any>();
  let startTime: string | undefined;

  const walkChildren = (children: any[] = []) => {
    for (const c of children) {
      const block = c.scenario ?? c.background;
      if (block) {
        lineByNode.set(block.id, block.location?.line);
        for (const st of block.steps ?? []) keywordByNode.set(st.id, String(st.keyword ?? '').trim());
        for (const ex of block.examples ?? []) for (const row of ex.tableBody ?? []) lineByNode.set(row.id, row.location?.line);
      }
      if (c.rule) walkChildren(c.rule.children);
    }
  };

  for (const e of envelopes) {
    if (e.gherkinDocument) {
      const doc = e.gherkinDocument;
      featureByUri.set(doc.uri, doc.feature?.name?.trim() || doc.uri);
      walkChildren(doc.feature?.children);
    } else if (e.pickle) pickles.set(e.pickle.id, e.pickle);
    else if (e.stepDefinition) {
      const ref = e.stepDefinition.sourceReference ?? {};
      const loc = ref.uri
        ? `${ref.uri}${ref.location?.line ? `:${ref.location.line}` : ''}`
        : ref.javaMethod
          ? `${ref.javaMethod.className}.${ref.javaMethod.methodName}()`
          : undefined;
      if (loc) stepDefs.set(e.stepDefinition.id, loc);
    } else if (e.testCase) testCases.set(e.testCase.id, e.testCase);
    else if (e.testRunStarted?.timestamp) startTime ??= isoOf(e.testRunStarted.timestamp);
  }

  // --- Replay executions: one result per testCaseStarted (retries become separate results)
  interface Exec {
    testCaseId: string;
    started?: string;
    steps: Map<string, StepResult>;
    logs: Map<string, string[]>;
  }
  const execs = new Map<string, Exec>();
  const order: string[] = [];
  for (const e of envelopes) {
    if (e.testCaseStarted) {
      const s = e.testCaseStarted;
      execs.set(s.id, { testCaseId: s.testCaseId, started: isoOf(s.timestamp), steps: new Map(), logs: new Map() });
      order.push(s.id);
    } else if (e.testStepFinished) {
      execs.get(e.testStepFinished.testCaseStartedId)?.steps.set(e.testStepFinished.testStepId, e.testStepFinished.testStepResult ?? {});
    } else if (e.attachment?.testCaseStartedId && /^text\//.test(e.attachment.mediaType ?? '') && e.attachment.contentEncoding !== 'BASE64') {
      const x = execs.get(e.attachment.testCaseStartedId);
      if (x) {
        const key = e.attachment.testStepId ?? '';
        x.logs.set(key, [...(x.logs.get(key) ?? []), ...String(e.attachment.body ?? '').split(/\r?\n/).filter(Boolean)]);
      }
    }
  }

  // Outline rows share a name; keep them apart by their line
  const nameCount = new Map<string, number>();
  for (const p of pickles.values()) nameCount.set(`${p.uri}::${p.name}`, (nameCount.get(`${p.uri}::${p.name}`) ?? 0) + 1);

  const results: Parsed[] = [];
  for (const execId of order) {
    const x = execs.get(execId)!;
    const tc = testCases.get(x.testCaseId);
    const pickle = tc && pickles.get(tc.pickleId);
    if (!tc || !pickle) continue;

    const pickleSteps = new Map<string, any>((pickle.steps ?? []).map((ps: any) => [ps.id, ps]));
    const lines: string[] = [];
    const statuses: string[] = [];
    let total = 0;
    let failed: { text: string; result: StepResult; location?: string } | undefined;

    for (const ts of tc.testSteps ?? []) {
      const res = x.steps.get(ts.id);
      const status = String(res?.status ?? 'unknown').toLowerCase();
      total += durationMs(res?.duration);
      const ps = ts.pickleStepId ? pickleSteps.get(ts.pickleStepId) : undefined;
      const text = ps ? `${keywordByNode.get(ps.astNodeIds?.[0]) ?? stepKeyword(ps.type)} ${ps.text}`.trim() : 'Hook';
      if (ps || status === 'failed') {
        statuses.push(status);
        lines.push(`${text} [${status}]`, ...(x.logs.get(ts.id) ?? []));
      }
      if (!failed && (status === 'failed' || status === 'ambiguous')) {
        failed = { text, result: res ?? {}, location: (ts.stepDefinitionIds ?? []).map((id: string) => stepDefs.get(id)).find(Boolean) };
      }
    }

    const feature = featureByUri.get(pickle.uri) ?? pickle.uri ?? 'Feature';
    const baseName = String(pickle.name ?? 'Scenario').trim();
    const rowLine = lineByNode.get(pickle.astNodeIds?.[1]) ?? lineByNode.get(pickle.astNodeIds?.[0]);
    const name = (nameCount.get(`${pickle.uri}::${pickle.name}`) ?? 0) > 1 && rowLine ? `${baseName} (line ${rowLine})` : baseName;
    const message = failed ? (failed.result.message ?? failed.result.exception?.message)?.trim() : undefined;
    const failedStep: FailedStep | undefined = failed ? { text: failed.text, location: failed.location } : undefined;

    results.push({
      testId: `${feature} > ${name}`,
      name,
      className: feature,
      outcome: outcomeOf(statuses),
      durationMs: Math.round(total),
      errorMessage: message || undefined,
      stackTrace: message || undefined,
      stdout: lines.join('\n'),
      startTime: x.started,
      failedStep,
      bdd: true,
    });
  }
  return { results, startTime };
}

function stepKeyword(type?: string): string {
  return type === 'Context' ? 'Given' : type === 'Action' ? 'When' : type === 'Outcome' ? 'Then' : '*';
}

function isoOf(ts?: { seconds?: number | string; nanos?: number }): string | undefined {
  if (!ts || ts.seconds === undefined) return undefined;
  return new Date(Number(ts.seconds) * 1000 + Math.floor((ts.nanos ?? 0) / 1e6)).toISOString();
}
