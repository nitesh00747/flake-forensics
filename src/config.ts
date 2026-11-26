import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Optional project config, `.flake-forensics.json` in the folder you run from:
 * {
 *   "ado": { "org": "contoso", "project": "Shop", "pipeline": "Nightly-UI", "branch": "main", "builds": 30 },
 *   "history": ".flake-forensics/history.jsonl",
 *   "verify": "dotnet test --no-build --filter \"FullyQualifiedName={test}\""
 * }
 * Never put secrets here; the PAT goes in the AZURE_DEVOPS_PAT environment variable.
 */
export interface FfConfig {
  ado?: { org?: string; project?: string; pipeline?: string; branch?: string; builds?: number };
  history?: string;
  verify?: string;
}

export const CONFIG_FILE = '.flake-forensics.json';
export const DEFAULT_HISTORY = '.flake-forensics/history.jsonl';

export function loadConfig(dir = process.cwd()): FfConfig {
  const p = join(dir, CONFIG_FILE);
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as FfConfig;
  } catch (e) {
    throw new Error(`${CONFIG_FILE} is not valid JSON: ${(e as Error).message}`);
  }
}
