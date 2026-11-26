import type { AnalysisReport } from '../types.js';
import { ROOT_CAUSE_LABELS, evidenceStrength } from '../types.js';

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: number) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = c(31), green = c(32), yellow = c(33), dim = c(2), bold = c(1);

export function printSummary(r: AnalysisReport): void {
  console.log('');
  console.log(bold('Flake Forensics'));
  console.log(`${r.totalRuns} runs · ${r.totalTests} tests · ${red(`${r.flaky.length} flaky`)} · ${r.broken.length} broken · ${green(`${r.stableCount} stable`)}`);
  if (r.frameworks?.length) console.log(dim(`Frameworks: ${r.frameworks.join(', ')}`));
  r.warnings.forEach((w) => console.log(yellow(`! ${w}`)));
  console.log('');
  for (const f of r.flaky) {
    const sev = f.severity === 'high' ? red('HIGH  ') : f.severity === 'medium' ? yellow('MEDIUM') : dim('LOW   ');
    const strip = f.timeline.map((o) => (o === 'P' ? green('■') : red('■'))).join('');
    console.log(`${sev} ${bold(f.name)}  ${f.failures}/${f.runs} failed  ${strip}`);
    console.log(`       ${ROOT_CAUSE_LABELS[f.rootCause]} (${evidenceStrength(f.confidence)})`);
    if (f.evidence[0]) console.log(dim(`       ${f.evidence[0].detail}`));
    if (f.suggestion) console.log(`       Fix: ${f.suggestion.summary}`);
    console.log('');
  }
  if (r.broken.length) {
    console.log(bold('Always failing (not flaky):'));
    r.broken.forEach((b) => console.log(`  ${red('x')} ${b.name}${b.lastError ? dim(`  ${b.lastError.slice(0, 100)}`) : ''}`));
    console.log('');
  }
}
