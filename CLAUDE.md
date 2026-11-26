# Flake Forensics: notes for Claude Code

## What this is
A CLI (TypeScript, Node 20+) that detects flaky tests from TRX / JUnit XML or straight from Azure DevOps, explains the root cause with evidence, and guides or applies validated fixes.

Distribution, in priority order (installing an Azure DevOps extension needs an org admin, which many users can't get):
1. **Claude Code plugin**: this repo is also a plugin marketplace (`.claude-plugin/marketplace.json` pointing to `plugins/flake-forensics/`). The `flaky-tests` skill drives the CLI, and Claude Code itself writes the fixes (no Anthropic API key needed).
2. **CLI via `npx github:nitesh00747/flake-forensics`**: `bin` points to the committed esbuild bundle, so no build step runs on install.
3. Plain `script:` step in Azure Pipelines, and the GitHub Action (`action.yml`).
4. `ado-extension/`: optional Marketplace extension, parked.

Positioning: framework-neutral (Playwright, Cypress, Selenium C#/Java/Python, WebdriverIO, TestCafe, Cucumber/Reqnroll, pytest, NUnit/JUnit), local / self-hosted, and evidence-based (show pass-vs-fail divergence, never "trust me"). Keep this file, the demos and all examples free of anyone's employer, industry-specific domain or internal project details; the repo is public. Demos use a fictional web shop (Contoso Shop).

## Commands
- `npm test`: node:test suite (regenerates demo data first)
- `npm run demo:data && npm run demo`: Selenium C# demo; report in `demo/output/flake-report.html`
- `npm run demo:bdd`: TestCafe + Cucumber demo; report in `demo/cucumber/output/flake-report.html`
- `README.md` is deliberately short (visuals in `docs/images/`); detailed docs live in `docs/GUIDE.md`. Regenerate `docs/images/report.png` from the BDD demo report if the report layout changes.
- `npm run typecheck` / `npm run build`
- `npm run bundle`: rebuild `plugins/flake-forensics/dist/flake-forensics.cjs`. **Commit it after any change in `src/`.** CI fails if it's stale.
- `claude plugin validate .`: validate the marketplace + plugin
- `./ado-extension/build.sh [--package]`: bundle the CLI into the ADO task (and build the .vsix)

## Architecture
- `src/types.ts`: shared types. `FlakyTest` is the central object.
- `src/frameworks/`: **one profile per framework** (`profiles.ts`): error signatures, anti-patterns, fix examples per root cause, vocabulary (setup/teardown/sleep words), and a run-one-test template (`{test} {name} {title} {titleRe} {file} {class}`). `detect.ts` reads package.json / .csproj / pom.xml / build.gradle / requirements files and ranks profiles. BDD runners (`bddRunner: true`) only decide how to run a scenario; the UI profile decides the advice. The classifier always uses **all** profiles' error signatures, so a wrong detection never hides a cause. To support a new framework, add a profile + tests in `test/frameworks.test.ts`.
- `src/parsers/`: `loadRuns()` returns `TestRun[]`. Formats: TRX, JUnit XML, Cucumber JSON (`cucumber.ts`), Cucumber Messages ndjson (`cucumber-messages.ts`: Reqnroll v3 `message` formatter, cucumber-js/JVM; each testCaseStarted is one result, so a retry that passes is same-commit flaky evidence). BDD results keep one result per scenario, outline rows keep their line number, and the failing step + its step-definition location are kept. `bdd-trace.ts` reads the Reqnroll/SpecFlow step trace (`-> done:` / `-> error:`) from TRX StdOut / JUnit system-out to recover the failing step. Non-report JSON/XML found while walking a folder is skipped. Commit comes from the `<file>.meta.json` sidecar, then `--commit`, then CI env vars. `assignOrder()` sets `previousTestId` per agent (used for order-dependency detection), and leaves it empty when tests on one agent overlap in time (parallel workers). `src/redact.ts` blanks secret-looking text in logs at load time.
- `src/analysis/detector.ts`: flaky = pass + fail on the same commit or inside one run (a retry); runs without a commit are not assumed to share code, so they need ≥3 flips. Fails everywhere = broken. Wilson interval drives severity. Co-failure via Jaccard of failing run sets.
- `src/analysis/divergence.ts`: pass vs fail comparison (fail-only log lines, duration, agent, predecessor, error clusters).
- `src/analysis/classifier.ts`: weighted evidence, combined per cause like probabilities (1 − Π(1 − w)). A weaker signature that only repeats failures already explained for the same cause is not listed. `confidence` is a relative score, shown to users as strong / moderate / weak evidence (`evidenceStrength()`), never as a percentage. Regex signatures plus statistical rules (agent concentration means environment; predecessor concentration means order dependency; long fail durations mean timing). Selector hits wrapped in a wait timeout count as timing.
- `src/fix/guardrails.ts`: `checkPatch()` rejects sleeps, bigger timeouts, retries, skips, empty catches and fewer assertions. `findAntiPatterns()` scans test bodies.
- `src/fix/ai-fixer.ts`: Claude returns JSON search/replace. The search text must occur exactly once. On guardrail rejection, retries once with feedback. A `client` can be injected for tests.
- `src/fix/apply.ts`: apply/revert, and `verify()` (N runs, default 10, stops at the first failure). Commands are built with `fillTemplate()`, which shell-escapes every value (test names are untrusted input) and quotes unquoted placeholders.
- `src/integrations/azure-devops.ts`: `fetch-ado`. Build definitions, then builds, then test runs (`buildUri`), then results (paged by 1000). One `TestRun` per ADO test run, so reruns inside a build count as same-commit evidence. Auth: `AZURE_DEVOPS_PAT`, then `AZURE_DEVOPS_TOKEN`, then `az account get-access-token`. **Tested with mocked fetch only; not yet run against a live org.**
- `src/config.ts`: `.flake-forensics.json` (ado settings, history path, verify command). Never store tokens there.
- `src/fix/step-lookup.ts`: finds a step definition from step text alone (C# `[When(@"...")]` regex or Cucumber expression, Java `@When`, JS/TS `When('...')` / regex literal, Python behave/pytest-bdd). Used when the report has no step location.
- `src/fix/guard-diff.ts`: `guard` command, which runs the guardrails over `git diff` plus untracked files. Used by the plugin skill to police Claude's own edits.
- `plugins/flake-forensics/skills/flaky-tests/`: `SKILL.md` (workflow) + `fix-playbook.md` (how to fix each cause). Uses `${CLAUDE_PLUGIN_ROOT}/dist/flake-forensics.cjs`.
- `src/integrations/pull-request.ts`: branch, commit, push, then a draft PR via the ADO REST 7.1 or GitHub API. **Not yet tested against live services.**

## Conventions
- Plain-language evidence strings. The engineer should understand why without reading code.
- Never "fix" environment or app-bug causes in test code.
- Keep the CLI dependency-light (commander, fast-xml-parser, @anthropic-ai/sdk).
- Add a test in `test/` for every new classifier rule or guardrail.

## Roadmap (next steps, roughly in order)
0. **Self-healing loop (designed, not built)** for suites that run in Azure DevOps with code in GitHub: in Azure DevOps, rerun only failed tests (TestCafe quarantine / Cucumber rerun file) to confirm flakiness; `handoff` command that creates a GitHub issue for script-cause failures only (fine-grained token, Issues: write) and assigns it to Copilot's agent, which follows a repo's own healer agent (e.g. `.claude/agents/self-healer.md`) via a thin `.github/agents/self-healer.md` wrapper; the draft PR triggers an Azure DevOps PR-validation run of only the healed tests; healed-but-unreviewed tests are never counted as passing.
1. **Live Azure DevOps test**: run `fetch-ado` against the real work pipeline; fix any API or paging issues (e.g. the `buildUri` filter, large result sets, Azure DevOps Server versions).
1b. Live PR test of `fix --ai --open-pr ado` on a throwaway repo (lower priority now that fixes happen inside Claude Code).
2. **Playwright trace diff**: parse `trace.zip` from passing and failing runs and align actions to find the first divergent action, network call or DOM state. This is the headline differentiator.
3. ~~Reqnroll awareness~~ done in v0.3 (step trace + step-text lookup). Next: Allure results, and SpecFlow+ LivingDoc only if asked (SpecFlow is end-of-life).
4. **NUnit retry / rerun data**: treat "failed then passed on rerun within one build" as same-commit evidence.
5. **ADO Test Plans integration**: link findings to test cases / work items; create a Bug for `possible-app-bug`.
6. **Quarantine mode**: emit a filter that skips known-flaky tests from gating while still tracking them.
7. **Dashboard**: trend of flaky count and time wasted per week.
8. **Local model option** (air-gapped customers).
