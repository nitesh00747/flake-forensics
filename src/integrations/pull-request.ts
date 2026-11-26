import { execFileSync } from 'node:child_process';
import type { FlakyTest, Patch } from '../types.js';
import { ROOT_CAUSE_LABELS, evidenceStrength } from '../types.js';
import { patchToDiff } from '../fix/apply.js';

export type PrProvider = 'ado' | 'github';

export interface PrResult {
  url: string;
  branch: string;
}

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: env ?? process.env }).trim();
}

/**
 * Git config passed through the environment (git 2.31+), so a token never appears on the
 * command line, where other processes on a shared build agent could read it.
 */
export function gitConfigEnv(entries: Record<string, string>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  const start = Number(base.GIT_CONFIG_COUNT ?? 0) || 0;
  Object.entries(entries).forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${start + i}`] = key;
    env[`GIT_CONFIG_VALUE_${start + i}`] = value;
  });
  env.GIT_CONFIG_COUNT = String(start + Object.keys(entries).length);
  return env;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);

export function prBody(f: FlakyTest, patch: Patch): string {
  const v = f.suggestion?.verification;
  return [
    `## Flaky test fix: \`${f.name}\``,
    '',
    `**Root cause:** ${ROOT_CAUSE_LABELS[f.rootCause]} (${evidenceStrength(f.confidence)})`,
    `**History:** failed ${f.failures} of ${f.runs} runs${f.sameCommitEvidence ? ' on the same commit' : ''}`,
    '',
    '### Evidence',
    ...f.evidence.slice(0, 5).map((e) => `- ${e.detail}`),
    f.divergence.firstDivergence ? `- First point where failing runs differ from passing runs: \`${f.divergence.firstDivergence}\`` : '',
    '',
    '### Fix',
    patch.explanation,
    '',
    '```diff',
    patchToDiff(patch),
    '```',
    '',
    '### Verification',
    v ? `${v.passed ? 'Passed' : 'Failed'}: ${v.passes}/${v.runs} consecutive runs of \`${v.command}\`` : 'Not verified automatically. Run the test repeatedly before merging.',
    '',
    '_Opened as a draft by Flake Forensics. Review before merging._',
  ]
    .filter((l) => l !== undefined)
    .join('\n');
}

/** Create a branch with the already-applied patch, push it and open a draft PR. */
export async function openPullRequest(provider: PrProvider, repoRoot: string, f: FlakyTest, patch: Patch): Promise<PrResult> {
  const branch = `flake-forensics/fix-${slug(f.name)}-${Date.now().toString(36)}`;
  const title = `Fix flaky test ${f.name} (${ROOT_CAUSE_LABELS[f.rootCause].toLowerCase()})`;
  const body = prBody(f, patch);

  const pushEnv =
    provider === 'ado' && process.env.SYSTEM_ACCESSTOKEN
      ? gitConfigEnv({ 'http.extraheader': `AUTHORIZATION: bearer ${process.env.SYSTEM_ACCESSTOKEN}` })
      : undefined;

  const base = git(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(repoRoot, ['checkout', '-b', branch]);
  try {
    git(repoRoot, ['add', patch.file]);
    git(repoRoot, ['-c', 'user.name=Flake Forensics', '-c', 'user.email=flake-forensics@noreply.local', 'commit', '-m', title]);
    git(repoRoot, ['push', 'origin', branch], pushEnv);
  } finally {
    git(repoRoot, ['checkout', base]);
  }

  if (provider === 'ado') return { url: await createAdoPr(branch, title, body), branch };
  return { url: await createGitHubPr(branch, title, body), branch };
}

async function createAdoPr(branch: string, title: string, description: string): Promise<string> {
  const org = process.env.SYSTEM_COLLECTIONURI; // https://dev.azure.com/org/
  const project = process.env.SYSTEM_TEAMPROJECT;
  const repoId = process.env.BUILD_REPOSITORY_ID;
  const token = process.env.SYSTEM_ACCESSTOKEN;
  const target = process.env.FF_TARGET_BRANCH || process.env.SYSTEM_PULLREQUEST_TARGETBRANCH || process.env.BUILD_SOURCEBRANCH || 'refs/heads/main';
  if (!org || !project || !repoId || !token) {
    throw new Error('Missing Azure DevOps variables (SYSTEM_COLLECTIONURI, SYSTEM_TEAMPROJECT, BUILD_REPOSITORY_ID, SYSTEM_ACCESSTOKEN). Map System.AccessToken into the task env.');
  }
  const url = `${org.replace(/\/$/, '')}/${encodeURIComponent(project)}/_apis/git/repositories/${repoId}/pullrequests?api-version=7.1`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sourceRefName: `refs/heads/${branch}`,
      targetRefName: target.startsWith('refs/') ? target : `refs/heads/${target}`,
      title,
      description: description.slice(0, 3900), // ADO limit is 4000 chars
      isDraft: true,
    }),
  });
  if (!res.ok) throw new Error(`Azure DevOps PR creation failed: ${res.status} ${await res.text()}`);
  const pr = (await res.json()) as { pullRequestId: number; repository: { webUrl: string } };
  return `${pr.repository.webUrl}/pullrequest/${pr.pullRequestId}`;
}

async function createGitHubPr(branch: string, title: string, body: string): Promise<string> {
  const repo = process.env.GITHUB_REPOSITORY; // owner/name
  const token = process.env.GITHUB_TOKEN;
  const base = process.env.FF_TARGET_BRANCH || process.env.GITHUB_BASE_REF || 'main';
  if (!repo || !token) throw new Error('Missing GITHUB_REPOSITORY or GITHUB_TOKEN.');
  const res = await fetch(`https://api.github.com/repos/${repo}/pulls`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, head: branch, base, body, draft: true }),
  });
  if (!res.ok) throw new Error(`GitHub PR creation failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { html_url: string }).html_url;
}
