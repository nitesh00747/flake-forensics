import type { AnalysisReport } from '../types.js';
import { ROOT_CAUSE_LABELS, evidenceStrength } from '../types.js';
import { patchToDiff } from '../fix/apply.js';

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Markdown report: good for PR comments, ADO build summaries and wikis. */
export function toMarkdown(r: AnalysisReport): string {
  const out: string[] = [];
  out.push('# Flake Forensics report', '');
  out.push(`Analysed **${r.totalRuns} runs** of **${r.totalTests} tests**: **${r.flaky.length} flaky**, ${r.broken.length} always failing, ${r.stableCount} stable.`, '');
  if (r.frameworks?.length) out.push(`Frameworks detected: ${r.frameworks.join(', ')}`, '');
  r.warnings.forEach((w) => out.push(`> Warning: ${w}`, ''));

  if (r.flaky.length) {
    out.push('| Severity | Test | Fails | Likely cause | Evidence |', '|---|---|---|---|---|');
    for (const f of r.flaky) {
      out.push(`| ${f.severity} | \`${f.name}\` | ${f.failures}/${f.runs} (${pct(f.failureRate)}) | ${ROOT_CAUSE_LABELS[f.rootCause]} | ${evidenceStrength(f.confidence)} |`);
    }
    out.push('');
  }

  for (const f of r.flaky) {
    out.push(`## ${f.name}`, '', `\`${f.testId}\``, '');
    out.push(`**${ROOT_CAUSE_LABELS[f.rootCause]}** · failed ${f.failures} of ${f.runs} runs · timeline \`${f.timeline.join('')}\``, '');
    out.push('**Evidence**', ...f.evidence.map((e) => `- ${e.detail}`), '');
    if (f.divergence.firstDivergence) out.push(`**Where failing runs first differ:** \`${f.divergence.firstDivergence}\``, '');
    if (f.coFailsWith.length) out.push(`**Fails together with:** ${f.coFailsWith.map((t) => `\`${t.split('.').pop()}\``).join(', ')} (probably the same cause)`, '');
    const s = f.suggestion;
    if (s) {
      out.push(`**Fix${s.framework ? ` (${s.framework})` : ''}:** ${s.summary}`, '', ...s.steps.map((x, i) => `${i + 1}. ${x}`), '');
      if (s.source) out.push(`Source: \`${s.source.file}:${s.source.line}\``, '');
      if (s.patch) out.push('**Proposed patch**', '', s.patch.explanation, '', '```diff', patchToDiff(s.patch), '```', '');
      if (s.rejectedReasons?.length) out.push(`AI patch rejected by guardrails: ${s.rejectedReasons.join('; ')}`, '');
      if (s.verification) out.push(`Verification: ${s.verification.passes}/${s.verification.runs} passing runs (${s.verification.passed ? 'verified' : 'NOT verified'})`, '');
      else if (s.example) out.push('Example of the right pattern:', '', '```', s.example, '```', '');
    }
  }

  if (r.broken.length) {
    out.push('## Always failing (broken, not flaky)', '');
    r.broken.forEach((b) => out.push(`- \`${b.name}\`: ${b.runs} runs, all failed${b.lastError ? `: ${b.lastError}` : ''}`));
    out.push('');
  }
  return out.join('\n');
}
