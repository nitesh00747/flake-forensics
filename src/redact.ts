/**
 * Blank out things that look like secrets in test logs as soon as they are loaded, so they
 * never reach the history file, the reports or an AI prompt (those may be cached, shared
 * or committed by mistake). Best effort: it catches common token shapes only.
 */
const SECRET_PATTERNS: [RegExp, string][] = [
  [/\b(authorization|proxy-authorization)\s*[:=]\s*(bearer|basic|token)?\s*[^\s"',;]+/gi, '$1: [redacted]'],
  [/\bbearer\s+[A-Za-z0-9\-._~+/]{12,}=*/gi, 'Bearer [redacted]'],
  [/\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret|token)(["']?\s*[:=]\s*["']?)[^\s"',;&]{6,}/gi, '$1$2[redacted]'],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted-jwt]'],
  [/(\w+:\/\/)[^\s:@/]+:[^\s@/]+@/g, '$1[redacted]@'],
];

export function redactSecrets(text: string | undefined): string | undefined {
  if (!text) return text;
  return SECRET_PATTERNS.reduce((t, [re, rep]) => t.replace(re, rep), text);
}


/** Redact the free-text fields of a test result in place. */
export function redactResult<T extends { errorMessage?: string; stdout?: string; stackTrace?: string }>(r: T): T {
  r.errorMessage = redactSecrets(r.errorMessage);
  r.stdout = redactSecrets(r.stdout);
  r.stackTrace = redactSecrets(r.stackTrace);
  return r;
}
