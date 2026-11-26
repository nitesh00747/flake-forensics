import type Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FlakyTest, Patch, SourceLocation } from '../types.js';
import { ROOT_CAUSE_LABELS } from '../types.js';
import { checkPatch } from './guardrails.js';

export const DEFAULT_MODEL = process.env.FF_MODEL || 'claude-sonnet-5-5';

const SYSTEM = `You are a senior test automation engineer who fixes flaky tests at the root cause.

Rules you must follow:
- Never add fixed sleeps or delays (Thread.Sleep/sleep, Task.Delay, waitForTimeout, time.sleep, cy.wait(ms), browser.pause, t.wait).
- Never raise a timeout, add retries or quarantine, skip/ignore the test, swallow exceptions, or remove/weaken assertions.
- Use the idioms of the test framework named below.
- Wait for a specific condition instead (element clickable, response received, spinner gone, web-first assertion).
- Make test data unique per run, and make each test set up and clean up its own state.
- Keep the change minimal and in the same style as the surrounding code.
- If the root cause is the environment or a real application bug, do not change the test. Return {"noFix": true, "reason": "..."}.

Respond with ONE JSON object and nothing else:
{"file": "<path relative to repo>", "search": "<exact contiguous text copied from the file, unique in that file>", "replace": "<replacement text>", "explanation": "<2-4 sentences: root cause, evidence, why this fixes it>"}
or
{"noFix": true, "reason": "<why the test should not be changed>"}`;

function buildPrompt(f: FlakyTest, src: SourceLocation, fileContent: string, feedback?: string): string {
  const d = f.divergence;
  const lines = [
    `Flaky test: ${f.testId}`,
    `Outcome: ${f.failures} failures in ${f.runs} runs (${Math.round(f.failureRate * 100)}%), same-commit evidence: ${f.sameCommitEvidence}`,
    `Classified root cause: ${ROOT_CAUSE_LABELS[f.rootCause]} (confidence ${f.confidence})`,
    `Test framework: ${f.suggestion?.framework ?? 'unknown (infer from the code)'}`,
    f.failedStep ? `Failing BDD step: "${f.failedStep.text}"${f.failedStep.location ? ` defined at ${f.failedStep.location}` : ''}` : '',
    '',
    'Evidence:',
    ...f.evidence.map((e) => `- [${e.cause}] ${e.detail}`),
    '',
    'Failure messages (normalised, with counts):',
    ...d.errorClusters.slice(0, 5).map((c) => `- (${c.count}x) ${c.message}`),
    '',
    `Average duration: pass ${d.avgPassDurationMs}ms, fail ${d.avgFailDurationMs}ms`,
    d.failOnlyLogLines.length ? `Log lines seen ONLY in failing runs (first = earliest divergence):\n${d.failOnlyLogLines.map((l) => `  > ${l}`).join('\n')}` : 'No log lines unique to failing runs.',
    '',
    `Test is defined in ${src.file} around line ${src.line}. Full file:`,
    '```',
    fileContent,
    '```',
  ];
  if (feedback) lines.push('', `Your previous patch was rejected: ${feedback}. Produce a different fix that follows the rules.`);
  return lines.join('\n');
}

function extractJson(text: string): any {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Model did not return JSON');
  return JSON.parse(text.slice(start, end + 1));
}

export interface AiFixResult {
  patch?: Patch;
  noFixReason?: string;
  rejectedReasons?: string[];
}

export async function generateAiFix(
  f: FlakyTest,
  src: SourceLocation,
  repoRoot: string,
  opts: { model?: string; apiKey?: string; attempts?: number; client?: Pick<Anthropic, 'messages'> } = {},
): Promise<AiFixResult> {
  let client = opts.client;
  if (!client) {
    const apiKey = opts.apiKey || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set. Set it, or run without --ai for rule-based suggestions.');
    // Loaded lazily: analysis never needs the SDK, and it is only used with --ai
    const { default: AnthropicClient } = await import('@anthropic-ai/sdk');
    client = new AnthropicClient({ apiKey });
  }
  const fileContent = readFileSync(join(repoRoot, src.file), 'utf8');
  const attempts = opts.attempts ?? 2;
  let feedback: string | undefined;
  let lastRejected: string[] = [];

  for (let i = 0; i < attempts; i++) {
    const res = await client.messages.create({
      model: opts.model || DEFAULT_MODEL,
      max_tokens: 4000,
      system: SYSTEM,
      messages: [{ role: 'user', content: buildPrompt(f, src, fileContent, feedback) }],
    });
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    let json: any;
    try {
      json = extractJson(text);
    } catch (e) {
      feedback = 'response was not valid JSON';
      lastRejected = [feedback];
      continue;
    }
    if (json.noFix) return { noFixReason: String(json.reason ?? 'Model judged the test should not change.') };

    const patch: Patch = { file: json.file || src.file, search: json.search ?? '', replace: json.replace ?? '', explanation: json.explanation ?? '' };
    const target = patch.file === src.file ? fileContent : readFileSync(join(repoRoot, patch.file), 'utf8');
    const occurrences = patch.search ? target.split(patch.search).length - 1 : 0;
    const reasons = occurrences === 1 ? checkPatch(patch.search, patch.replace) : [`search text found ${occurrences} times in ${patch.file} (must be exactly once)`];
    if (reasons.length === 0) return { patch };
    lastRejected = reasons;
    feedback = reasons.join('; ');
  }
  return { rejectedReasons: lastRejected };
}
