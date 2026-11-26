import { XMLParser } from 'fast-xml-parser';
import type { Outcome, TestResult } from '../types.js';
import { withBddTrace } from './bdd-trace.js';

type Parsed = Omit<TestResult, 'runId' | 'commit'>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (name) => ['UnitTestResult', 'UnitTest', 'InnerResults'].includes(name),
});

/** "00:00:01.2340000" -> 1234 */
export function parseTrxDuration(d?: string): number {
  if (!d) return 0;
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(d.trim());
  if (!m) return 0;
  return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
}

function text(v: unknown): string | undefined {
  if (v == null) return undefined;
  if (typeof v === 'string') return v.trim() || undefined;
  if (typeof v === 'object' && '#text' in (v as Record<string, unknown>)) {
    return String((v as Record<string, unknown>)['#text']).trim() || undefined;
  }
  return String(v).trim() || undefined;
}

function mapOutcome(o?: string): Outcome {
  switch ((o || '').toLowerCase()) {
    case 'passed':
      return 'passed';
    case 'failed':
    case 'error':
    case 'timeout':
    case 'aborted':
      return 'failed';
    default:
      return 'skipped';
  }
}

/** Parse a Visual Studio / dotnet test TRX file (MSTest, NUnit, xUnit adapters). */
export function parseTrx(xml: string): { results: Parsed[]; startTime?: string } {
  const doc = parser.parse(xml);
  const run = doc.TestRun;
  if (!run) throw new Error('Not a TRX file: missing <TestRun>');

  // Map testId -> fully qualified class name from TestDefinitions
  const classById = new Map<string, { className?: string; method?: string }>();
  const defs = run.TestDefinitions?.UnitTest ?? [];
  for (const def of defs) {
    classById.set(def.id, { className: def.TestMethod?.className, method: def.TestMethod?.name });
  }

  const results: Parsed[] = [];
  for (const r of run.Results?.UnitTestResult ?? []) {
    const def = classById.get(r.testId) ?? {};
    // NUnit's adapter often stores the assembly-qualified class name ("Ns.Class, Assembly")
    const className = def.className?.split(',')[0]?.trim();
    const name: string = r.testName ?? def.method ?? 'unknown';
    const testId = className && !name.startsWith(className) ? `${className}.${name}` : name;
    const out = r.Output ?? {};
    results.push(withBddTrace({
      testId,
      // Keep data-driven arguments intact: ShippingRegion("33101","South") must not be split on dots
      name: name.includes('(') ? name.slice(name.slice(0, name.indexOf('(')).lastIndexOf('.') + 1) : name.split('.').pop() ?? name,
      className,
      outcome: mapOutcome(r.outcome),
      durationMs: parseTrxDuration(r.duration),
      errorMessage: text(out.ErrorInfo?.Message),
      stackTrace: text(out.ErrorInfo?.StackTrace),
      stdout: text(out.StdOut),
      agent: r.computerName,
      startTime: r.startTime,
    }));
  }
  return { results, startTime: run.Times?.start };
}
