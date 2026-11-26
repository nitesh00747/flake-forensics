import { XMLParser } from 'fast-xml-parser';
import type { TestResult } from '../types.js';
import { withBddTrace } from './bdd-trace.js';

type Parsed = Omit<TestResult, 'runId' | 'commit'>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (name) => ['testsuite', 'testcase', 'failure', 'error'].includes(name),
});

function text(v: unknown): string | undefined {
  if (v == null) return undefined;
  if (typeof v === 'string') return v.trim() || undefined;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('#text' in o) return String(o['#text']).trim() || undefined;
    if ('message' in o) return String(o.message).trim() || undefined;
  }
  return undefined;
}

/** Parse JUnit XML (Playwright, Jest, pytest, Maven Surefire, NUnit3 junit export...). */
export function parseJUnit(xml: string): { results: Parsed[]; startTime?: string } {
  const doc = parser.parse(xml);
  const suites: any[] = doc.testsuites?.testsuite ?? doc.testsuite ?? [];
  const results: Parsed[] = [];
  let startTime: string | undefined;

  for (const suite of suites) {
    startTime ??= suite.timestamp;
    for (const tc of suite.testcase ?? []) {
      const className: string | undefined = tc.classname || suite.name;
      const name: string = tc.name ?? 'unknown';
      const failure = (tc.failure ?? tc.error)?.[0];
      const skipped = tc.skipped !== undefined;
      let errorMessage: string | undefined;
      let stackTrace: string | undefined;
      if (failure !== undefined) {
        const msgAttr = typeof failure === 'object' ? failure.message : undefined;
        const body = text(failure);
        errorMessage = msgAttr || body?.split('\n')[0];
        stackTrace = body;
      }
      results.push(withBddTrace({
        testId: className ? `${className}.${name}` : name,
        name,
        className,
        outcome: failure !== undefined ? 'failed' : skipped ? 'skipped' : 'passed',
        durationMs: Math.round(Number(tc.time ?? 0) * 1000),
        errorMessage,
        stackTrace,
        stdout: text(tc['system-out']),
        agent: suite.hostname,
      }));
    }
  }
  return { results, startTime };
}
