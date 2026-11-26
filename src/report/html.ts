import type { AnalysisReport, FlakyTest, RootCause } from '../types.js';
import { ROOT_CAUSE_LABELS, evidenceStrength } from '../types.js';
import { patchToDiff } from '../fix/apply.js';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const CAUSE_CLASS: Record<RootCause, string> = {
  timing: 'c-timing',
  selector: 'c-selector',
  'test-data': 'c-data',
  'order-dependency': 'c-order',
  environment: 'c-env',
  'possible-app-bug': 'c-bug',
  unknown: 'c-unknown',
};

function causeBar(r: AnalysisReport): string {
  if (!r.flaky.length) return '';
  const counts = new Map<RootCause, number>();
  r.flaky.forEach((f) => counts.set(f.rootCause, (counts.get(f.rootCause) ?? 0) + 1));
  const segs = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return `<div class="causebar" role="img" aria-label="Root causes">${segs
    .map(([c, n]) => `<span class="${CAUSE_CLASS[c]}" style="flex:${n}" title="${esc(ROOT_CAUSE_LABELS[c])}: ${n}"></span>`)
    .join('')}</div>
  <ul class="legend">${segs.map(([c, n]) => `<li><i class="${CAUSE_CLASS[c]}"></i>${esc(ROOT_CAUSE_LABELS[c])} <b>${n}</b></li>`).join('')}</ul>`;
}

function card(f: FlakyTest, idx: number): string {
  const d = f.divergence;
  const s = f.suggestion;
  const strip = f.timeline.map((o) => `<i class="${o === 'P' ? 'p' : 'f'}" title="${o === 'P' ? 'passed' : 'failed'}"></i>`).join('');
  const agents = d.agentStats.length > 1
    ? `<table><thead><tr><th>Agent</th><th>Failed</th><th>Runs</th></tr></thead><tbody>${d.agentStats
        .map((a) => `<tr><td>${esc(a.agent)}</td><td>${a.fails}</td><td>${a.total}</td></tr>`)
        .join('')}</tbody></table>`
    : '';
  return `
<article class="card" id="t${idx}">
  <header>
    <div class="title">
      <span class="sev sev-${f.severity}">${f.severity}</span>
      <h3>${esc(f.name)}</h3>
    </div>
    <code class="fqn">${esc(f.testId)}</code>
    <div class="meta">
      <span class="cause ${CAUSE_CLASS[f.rootCause]}">${esc(ROOT_CAUSE_LABELS[f.rootCause])}</span>
      <span title="How clearly the evidence points at this cause over the next one (a score, not a probability)">${evidenceStrength(f.confidence)}</span>
      <span>failed ${f.failures} of ${f.runs} runs</span>
      ${f.sameCommitEvidence ? '<span>pass + fail on the same commit</span>' : ''}
    </div>
    <div class="strip" aria-label="Run history, oldest first">${strip}</div>
  </header>

  <section>
    <h4>Evidence</h4>
    <ul class="evidence">${f.evidence.map((e) => `<li><span class="w" style="--w:${Math.min(1, e.weight)}"></span>${esc(e.detail)}</li>`).join('')}</ul>
  </section>

  <section class="grid">
    <div>
      <h4>Pass vs fail</h4>
      <dl>
        <dt>Avg duration</dt><dd>${secs(d.avgPassDurationMs)} pass · ${secs(d.avgFailDurationMs)} fail</dd>
        ${f.failedStep ? `<dt>Failing step</dt><dd><code>${esc(f.failedStep.text)}</code></dd>` : ''}
        ${d.firstDivergence ? `<dt>First divergence</dt><dd><code>${esc(d.firstDivergence)}</code></dd>` : ''}
        ${f.coFailsWith.length ? `<dt>Fails together with</dt><dd>${f.coFailsWith.map((t) => `<code>${esc(t.split('.').pop())}</code>`).join(' ')}</dd>` : ''}
      </dl>
      ${d.failOnlyLogLines.length > 1 ? `<h5>Log lines only in failing runs</h5><pre class="log">${d.failOnlyLogLines.map(esc).join('\n')}</pre>` : ''}
      ${agents}
    </div>
    <div>
      <h4>Failure messages</h4>
      <ul class="errors">${d.errorClusters.slice(0, 4).map((e) => `<li><b>${e.count}×</b> <code>${esc(e.message)}</code></li>`).join('')}</ul>
    </div>
  </section>

  ${s ? `
  <section class="fix">
    <h4>Fix${s.framework ? ` · ${esc(s.framework)}` : ''}</h4>
    <p>${esc(s.summary)}</p>
    <ol>${s.steps.map((x) => `<li>${esc(x).replace(/`([^`]+)`/g, '<code>$1</code>')}</li>`).join('')}</ol>
    ${s.patch ? `<h5>Proposed patch</h5><p>${esc(s.patch.explanation)}</p><pre class="diff">${patchToDiff(s.patch).split('\n').map((l) => `<span class="${l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : ''}">${esc(l)}</span>`).join('\n')}</pre>` : ''}
    ${s.rejectedReasons?.length ? `<p class="rejected">AI patch rejected by guardrails: ${esc(s.rejectedReasons.join('; '))}</p>` : ''}
    ${s.verification ? `<p class="${s.verification.passed ? 'ok' : 'rejected'}">Verification: ${s.verification.passes}/${s.verification.runs} consecutive passes</p>` : ''}
    ${!s.patch && s.example ? `<h5>The right pattern</h5><pre>${esc(s.example)}</pre>` : ''}
    ${s.source ? `<details><summary>Test source · ${esc(s.source.file)}:${s.source.line}</summary><pre>${esc(s.source.snippet)}</pre></details>` : ''}
  </section>` : ''}
</article>`;
}

export function toHtml(r: AnalysisReport): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Flake Forensics report</title>
<style>
:root{--bg:#f6f5f1;--panel:#fff;--ink:#1d1c1a;--muted:#6b6862;--line:#e3e0d8;--pass:#2f8f5b;--fail:#c8452c;--accent:#1f4f8f;
--timing:#d08a1e;--selector:#7a5bc7;--data:#2f8f8a;--order:#c8452c;--env:#5b6b80;--bug:#a12a5e;--unknown:#a8a49a;
--mono:ui-monospace,"SF Mono","Cascadia Code",Consolas,monospace;--sans:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--panel:#1d1d1b;--ink:#ecebe6;--muted:#9b978e;--line:#33322e;--accent:#7fa8e0}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 var(--sans)}
main{max-width:1040px;margin:0 auto;padding:40px 16px 80px}
h1{font-size:28px;margin:0 0 4px;letter-spacing:-.01em}
.sub{color:var(--muted);margin:0 0 28px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin-bottom:20px}
.stat{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.stat b{display:block;font-size:26px;font-variant-numeric:tabular-nums}
.stat span{color:var(--muted);font-size:13px}
.stat.flaky b{color:var(--fail)}
.warn{border-left:3px solid var(--timing);background:var(--panel);padding:10px 14px;margin:0 0 12px;border-radius:0}
.causebar{display:flex;height:10px;border-radius:5px;overflow:hidden;gap:2px;margin:24px 0 10px}
.legend{list-style:none;padding:0;margin:0 0 32px;display:flex;flex-wrap:wrap;gap:6px 18px;color:var(--muted);font-size:13px}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}
.c-timing{background:var(--timing)}.c-selector{background:var(--selector)}.c-data{background:var(--data)}.c-order{background:var(--order)}.c-env{background:var(--env)}.c-bug{background:var(--bug)}.c-unknown{background:var(--unknown)}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:22px;margin-bottom:18px}
.card header{border-bottom:1px solid var(--line);padding-bottom:14px;margin-bottom:14px}
.title{display:flex;align-items:center;gap:10px}
h3{margin:0;font-size:18px;word-break:break-word}
.fqn{display:block;color:var(--muted);font:12px var(--mono);margin:4px 0 10px;word-break:break-all}
.sev{font:600 11px var(--mono);text-transform:uppercase;padding:2px 7px;border-radius:4px;border:1px solid}
.sev-high{color:var(--fail)}.sev-medium{color:var(--timing)}.sev-low{color:var(--muted)}
.meta{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:13px;color:var(--muted);align-items:center}
.cause{color:#fff;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:600}
.strip{display:flex;gap:3px;margin-top:12px;flex-wrap:wrap}
.strip i{width:14px;height:14px;border-radius:3px}.strip .p{background:var(--pass)}.strip .f{background:var(--fail)}
h4{margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
h5{margin:14px 0 6px;font-size:13px}
section{margin-top:16px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:24px}
.grid>div{min-width:0}
.card{overflow-wrap:anywhere}
@media (max-width:720px){.grid{grid-template-columns:1fr}.card{padding:16px}}
.evidence{list-style:none;padding:0;margin:0}
.evidence li{position:relative;padding:6px 0 6px 18px;border-bottom:1px dashed var(--line)}
.evidence li:last-child{border:0}
.evidence .w{position:absolute;left:0;top:12px;width:8px;height:8px;border-radius:50%;background:var(--accent);opacity:calc(.25 + var(--w)*.75)}
dl{margin:0;display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:14px}
dt{color:var(--muted)}dd{margin:0;word-break:break-word}
code,pre{font-family:var(--mono);font-size:12.5px}
pre{background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:12px;overflow:auto;white-space:pre}
.errors{list-style:none;padding:0;margin:0}.errors li{margin-bottom:8px;word-break:break-word}
table{border-collapse:collapse;margin-top:12px;font-size:13px}th,td{text-align:left;padding:4px 14px 4px 0;border-bottom:1px solid var(--line)}
.fix{border-top:1px solid var(--line);padding-top:14px}
.fix ol{padding-left:20px}.fix li{margin-bottom:4px}
.diff .add{color:var(--pass)}.diff .del{color:var(--fail)}
.rejected{color:var(--fail)}.ok{color:var(--pass)}
details summary{cursor:pointer;color:var(--accent);margin-top:10px}
.broken li{margin-bottom:6px}
footer{color:var(--muted);font-size:12px;margin-top:40px}
</style>
</head>
<body>
<main>
<h1>Flake Forensics</h1>
<p class="sub">Generated ${esc(new Date(r.generatedAt).toLocaleString())} · ${r.commits.length} commit(s)${r.frameworks?.length ? ` · ${esc(r.frameworks.join(', '))}` : ''}</p>
<div class="stats">
  <div class="stat"><b>${r.totalRuns}</b><span>runs analysed</span></div>
  <div class="stat"><b>${r.totalTests}</b><span>tests</span></div>
  <div class="stat flaky"><b>${r.flaky.length}</b><span>flaky</span></div>
  <div class="stat"><b>${r.broken.length}</b><span>always failing</span></div>
  <div class="stat"><b>${r.stableCount}</b><span>stable</span></div>
</div>
${r.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}
${causeBar(r)}
${r.flaky.map(card).join('')}
${r.broken.length ? `<article class="card"><h4>Always failing: broken, not flaky</h4><ul class="broken">${r.broken
    .map((b) => `<li><b>${esc(b.name)}</b>: ${b.runs} runs, all failed${b.lastError ? ` · <code>${esc(b.lastError)}</code>` : ''}</li>`)
    .join('')}</ul></article>` : ''}
<footer>Flake Forensics · evidence-based flaky test analysis</footer>
</main>
</body>
</html>`;
}
