export type Outcome = 'passed' | 'failed' | 'skipped';

/** One execution of one test, normalised from TRX / JUnit / etc. */
export interface TestResult {
  /** Stable identity of the test, e.g. "MyApp.Tests.LoginTests.Login_WithValidUser" */
  testId: string;
  /** Short display name, e.g. "Login_WithValidUser" */
  name: string;
  className?: string;
  outcome: Outcome;
  durationMs: number;
  errorMessage?: string;
  stackTrace?: string;
  stdout?: string;
  /** Which run this result came from */
  runId: string;
  /** Commit SHA the run was built from. Same commit + different outcome = flaky. */
  commit: string;
  /** Build agent / machine / worker that executed the test */
  agent?: string;
  startTime?: string;
  /** Position of this test in its run's execution order (per agent) */
  order?: number;
  /** testId of the test that ran immediately before this one on the same agent */
  previousTestId?: string;
  /** BDD (Cucumber) only: the step that failed, and where its step definition lives */
  failedStep?: FailedStep;
  /** True when the result came from a BDD report (Cucumber JSON) */
  bdd?: boolean;
}

export interface FailedStep {
  /** e.g. "When I submit the order" */
  text: string;
  /** Step definition location as reported, e.g. "features/step_definitions/checkout.steps.js:42" */
  location?: string;
}

export interface TestRun {
  runId: string;
  commit: string;
  source: string;
  startTime?: string;
  results: TestResult[];
  /** Tests on one agent overlapped in time, so "the test before it" is unknown */
  parallel?: boolean;
}

export type RootCause =
  | 'timing'
  | 'selector'
  | 'test-data'
  | 'order-dependency'
  | 'environment'
  | 'possible-app-bug'
  | 'unknown';

/**
 * "confidence" is a score of how much the evidence favours the top cause over the runner-up.
 * It is not a calibrated probability, so reports show it as a word.
 */
export const evidenceStrength = (score: number): string => (score >= 0.8 ? 'strong evidence' : score >= 0.5 ? 'moderate evidence' : 'weak evidence');

export const ROOT_CAUSE_LABELS: Record<RootCause, string> = {
  timing: 'Timing / async wait',
  selector: 'Unstable selector',
  'test-data': 'Test data collision',
  'order-dependency': 'Order dependency / shared state',
  environment: 'Environment / infrastructure',
  'possible-app-bug': 'Possible application bug',
  unknown: 'Unknown',
};

export interface Evidence {
  /** Which root cause this evidence supports */
  cause: RootCause;
  /** How strongly (0..1) */
  weight: number;
  /** Plain-language explanation shown to the engineer */
  detail: string;
}

export interface Divergence {
  /** Lines that appear in failing runs' output but never in passing runs' output */
  failOnlyLogLines: string[];
  /** The first fail-only log line, the earliest point where fail and pass runs differ */
  firstDivergence?: string;
  avgPassDurationMs: number;
  avgFailDurationMs: number;
  /** Agents with their fail / total counts */
  agentStats: { agent: string; fails: number; total: number }[];
  /** Preceding tests with their fail / total counts */
  predecessorStats: { testId: string; fails: number; total: number }[];
  /** Normalised failure messages and how often each appeared */
  errorClusters: { message: string; count: number }[];
}

export interface FlakyTest {
  testId: string;
  name: string;
  runs: number;
  passes: number;
  failures: number;
  failureRate: number;
  /** Wilson 95% interval on the failure rate */
  wilsonLow: number;
  wilsonHigh: number;
  /** True when pass and fail were both seen on the same commit */
  sameCommitEvidence: boolean;
  severity: 'high' | 'medium' | 'low';
  rootCause: RootCause;
  confidence: number;
  evidence: Evidence[];
  divergence: Divergence;
  /** Other flaky tests that fail in the same runs (likely a shared cause) */
  coFailsWith: string[];
  /** Outcomes in chronological order, 'P' or 'F' */
  timeline: ('P' | 'F')[];
  /** BDD only: the step that failed most often */
  failedStep?: FailedStep;
  bdd?: boolean;
  /** Class, file or feature the test belongs to, as reported */
  className?: string;
  suggestion?: FixSuggestion;
}

export interface BrokenTest {
  testId: string;
  name: string;
  runs: number;
  lastError?: string;
}

export interface SourceLocation {
  file: string;
  line: number;
  snippet: string;
}

export interface FixSuggestion {
  /** Framework the advice is written for, e.g. "Playwright (JS/TS)" */
  framework?: string;
  /** Command that runs just this test, when the framework is known */
  runCommand?: string;
  summary: string;
  steps: string[];
  /** Language-specific example of the right pattern */
  example?: string;
  source?: SourceLocation;
  /** Present when an AI patch was generated */
  patch?: Patch;
  /** Guardrail violations that caused an AI patch to be rejected */
  rejectedReasons?: string[];
  verification?: VerificationResult;
}

export interface Patch {
  file: string;
  search: string;
  replace: string;
  explanation: string;
}

export interface VerificationResult {
  runs: number;
  passes: number;
  passed: boolean;
  command: string;
}

export interface AnalysisReport {
  generatedAt: string;
  totalRuns: number;
  totalTests: number;
  commits: string[];
  flaky: FlakyTest[];
  broken: BrokenTest[];
  stableCount: number;
  warnings: string[];
  /** Test frameworks detected in the repository, best match first */
  frameworks?: string[];
}
