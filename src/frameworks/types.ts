import type { RootCause } from '../types.js';

/** A signature in failure text that points to a root cause. */
export interface ErrorPattern {
  cause: RootCause;
  re: RegExp;
  weight: number;
  /** Plain-language reason, completes "N of M failures suggest ..." */
  why: string;
}

/** A line-level code smell that commonly causes flakiness. */
export interface AntiPatternRule {
  re: RegExp;
  problem: string;
}

/** What we know about a repository, gathered once and shared by all detectors. */
export interface RepoFacts {
  /** Dependency names from every package.json (dependencies + devDependencies) */
  npmDeps: Set<string>;
  /** npm script names and commands, "name: command" */
  npmScripts: string[];
  /** Concatenated text of .csproj files */
  csproj: string;
  /** Concatenated text of pom.xml / build.gradle(.kts) files */
  jvmBuild: string;
  hasMaven: boolean;
  hasGradle: boolean;
  /** Concatenated text of requirements*.txt, pyproject.toml, setup.cfg, Pipfile, pytest.ini, tox.ini */
  python: string;
  /** Base names of files found near the root, e.g. "playwright.config.ts" */
  files: Set<string>;
}

/** Words that differ between frameworks, used to keep advice in the user's own terms. */
export interface Vocabulary {
  setup: string;
  teardown: string;
  sleep: string;
  serial: string;
}

export interface FrameworkProfile {
  id: string;
  /** Display name, e.g. "Playwright (JS/TS)" */
  name: string;
  /** Source file extensions this framework's tests are written in */
  extensions: string[];
  /** 0 = not present; higher = more certain */
  detect(facts: RepoFacts): number;
  /** True for BDD runners (Cucumber, Reqnroll): they decide how to run a scenario, not how to fix UI code */
  bddRunner?: boolean;
  errorPatterns: ErrorPattern[];
  /** Failure text meaning "a wait gave up"; a not-found wrapped in one is timing, not a bad selector */
  waitTimeout?: RegExp;
  antiPatterns: AntiPatternRule[];
  /** Short example of the right pattern per root cause */
  examples: Partial<Record<RootCause, string>>;
  /** Command template to run one test. Placeholders: {test} {name} {title} {titleRe} {file} {class} */
  runOneTest?(facts: RepoFacts): string | undefined;
  vocabulary: Vocabulary;
}
