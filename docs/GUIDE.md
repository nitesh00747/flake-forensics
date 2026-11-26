# Flake Forensics: full guide

Find flaky tests, prove **why** they are flaky, and fix them properly.

Most tools stop at "this test is flaky". Flake Forensics compares passing runs against failing runs of the same test and shows the evidence: which log line differs first, which agent the failures happen on, which test ran right before every failure, how long the failing runs took. It names the root cause and guides a real fix. It never accepts sleeps, bigger timeouts or retries.

Works with the framework you already use. It detects it from your repo and gives advice, examples and run commands in that framework's own terms:

| Framework | Languages | Reads results from | Status |
|---|---|---|---|
| Selenium | C# | TRX, JUnit XML | Demo suite + unit tests |
| TestCafe + Cucumber | JS/TS | Cucumber JSON, JUnit/xUnit XML | Demo suite + unit tests |
| Selenium | Java, Python | JUnit XML | Beta |
| Playwright | JS/TS, .NET, Python | JUnit XML, TRX | Beta |
| Cypress | JS/TS | JUnit XML | Beta |
| WebdriverIO | JS/TS | JUnit XML | Beta |
| Cucumber (BDD) | JS, Java | Cucumber JSON, Cucumber Messages (`.ndjson`) | Unit tests |
| Reqnroll / SpecFlow (BDD) | .NET | TRX / JUnit (step trace read from the test output), Cucumber Messages (Reqnroll v3 `message` formatter) | Unit tests |
| NUnit, xUnit, MSTest, JUnit, TestNG, pytest | | TRX, JUnit XML | Unit tests |

**Status, honestly:** every row is checked against generated reports and hand-written error messages, not yet against a real project's CI history. "Beta" means only the error signatures and fix examples exist. If a real report is misread, please open an issue with a (redacted) sample.

For BDD suites it reports the **failing step** and finds its step definition, from the report's own location or by matching the step text against your `[When(...)]`, `@When(...)`, `When('...')` or `@when(...)` definitions.

Anything else that writes JUnit XML, TRX, Cucumber JSON or Cucumber Messages still gets the full analysis, with generic fix advice.

## Four ways to use it, none needing admin rights

| | How | Good for |
|---|---|---|
| **Claude Code plugin** | `/plugin install flake-forensics --marketplace nitesh00747/flake-forensics` | Day-to-day: find, explain and fix flaky tests from your laptop |
| **Command line** | `npx github:nitesh00747/flake-forensics analyze <results>` | Any machine with Node 20+ |
| **Pipeline script step** | One `script:` line in Azure Pipelines YAML | Running on every build, no extension install |
| **GitHub Action** | `uses: nitesh00747/flake-forensics@main` | GitHub repos |

### 1. Claude Code plugin (recommended)

In Claude Code:

```
/plugin install flake-forensics --marketplace nitesh00747/flake-forensics
```

On Claude Code versions before 2.1.275, use two steps instead: `/plugin marketplace add nitesh00747/flake-forensics`, then `/plugin install flake-forensics@flake-forensics`.

Then open your test repo in Claude Code and run:

```
/flake-forensics:flaky-tests
```

On first use it asks where the results come from (your Azure DevOps pipeline, or a folder of TRX files), saves that to `.flake-forensics.json`, analyses, shows a table of flaky tests with causes and evidence, and offers to fix them. Fixes are made by Claude Code itself (no separate API key), checked by `guard`, run repeatedly to verify, and left uncommitted for your review.

You can also just ask: *"which tests are flaky in the nightly pipeline?"* or *"fix the flaky login test"*.

### 2. Command line

```bash
npx github:nitesh00747/flake-forensics analyze ./TestResults --repo .
```

### 3. Azure Pipelines (no extension needed)

```yaml
- task: Cache@2
  inputs:
    key: 'flake-forensics | "$(Build.SourceBranchName)" | "$(Build.BuildId)"'
    restoreKeys: 'flake-forensics | "$(Build.SourceBranchName)"'
    path: $(Pipeline.Workspace)/.flake-forensics
- script: >
    npx -y github:nitesh00747/flake-forensics analyze $(Agent.TempDirectory)/TestResults
    --history $(Pipeline.Workspace)/.flake-forensics/history.jsonl
    --commit $(Build.SourceVersion) --repo $(Build.SourcesDirectory)
    --out $(Build.ArtifactStagingDirectory)/flake-forensics
  displayName: Flake Forensics
  condition: always()
- script: echo "##vso[task.uploadsummary]$(Build.ArtifactStagingDirectory)/flake-forensics/flake-report.md"
  condition: always()
```

### 4. GitHub Actions

See [`examples/github-workflow.yml`](../examples/github-workflow.yml).

## Pull results straight from Azure DevOps

No pipeline change needed. It reads the test runs your builds already publish.

```bash
# one time: a PAT with Build (Read) + Test Management (Read)
setx AZURE_DEVOPS_PAT "<token>"          # PowerShell (then open a new terminal)
export AZURE_DEVOPS_PAT=<token>          # bash

npx github:nitesh00747/flake-forensics fetch-ado \
  --org https://dev.azure.com/contoso --project Shop --pipeline "Nightly UI" \
  --branch main --builds 30 --analyze
```

Or put the settings in `.flake-forensics.json` (never the token):

```json
{
  "ado": { "org": "https://dev.azure.com/contoso", "project": "Shop", "pipeline": "Nightly UI", "branch": "main", "builds": 30 },
  "verify": "dotnet test --no-build --filter \"FullyQualifiedName={test}\""
}
```

Test names are shell-escaped before they go into `verify`, so a test name can't run commands. If your suite runs through its own npm script, put that script in `verify` (e.g. `"npm run test:ui -- --name \"{titleRe}\""`).

Then just `fetch-ado --analyze`. Auth falls back to `AZURE_DEVOPS_TOKEN` or a signed-in `az login` (company SSO) if there's no PAT. Azure DevOps Server (on-prem) works too: pass the collection URL as `--org`.

## Commands

| Command | What it does |
|---|---|
| `detect` | Show which test framework(s) the repo uses and the command that runs one test |
| `analyze [paths...]` | Detect flaky tests and their causes from TRX, JUnit XML, Cucumber JSON or Cucumber Messages (files or folders). With no paths, analyses the history file. Writes HTML / Markdown / JSON reports |
| `fetch-ado` | Pull results of recent builds from Azure DevOps into the history file |
| `guard [files...]` | Check uncommitted changes for lazy fixes: sleeps, bigger timeouts, retries, skips, empty catches, removed assertions |
| `fix [paths...] --repo .` | Rule-based fix advice. With `--ai` (needs `ANTHROPIC_API_KEY`), writes a patch, verifies it with `--verify "<cmd>"` (or `--verify auto` for the detected framework's command), and can open a draft PR with `--open-pr ado\|github` |

## Try the demos

```bash
git clone https://github.com/nitesh00747/flake-forensics && cd flake-forensics
npm install
npm run demo          # Selenium C# + NUnit, 12 nightly TRX runs
npm run demo:bdd      # TestCafe + Cucumber, 10 Cucumber JSON runs
```

Both demos are a made-up web shop with generated results: one flaky test is planted per root cause, so they show what the reports look like, not how accurate the tool is on real suites. Open `demo/output/flake-report.html` or `demo/cucumber/output/flake-report.html`. Every planted root cause is identified in both:

| Demo test | Root cause found | Key evidence |
|---|---|---|
| Login_WithValidUser_ShowsDashboard (C#) | Timing | Wait timed out; failing runs 31.8s vs 4.2s; first divergence "Loading spinner still visible" |
| ApplyCoupon_DiscountShown (C#) | Unstable selector | `//div[3]/button[2]`; "Promo banner displayed" only in failing runs |
| UpdateAddress_Persists (C#) | Order dependency | Fails 3/3 times right after `DeleteSavedAddresses`, never otherwise |
| ExportPdf_Downloads (C#) | Environment | Fails 100% on build-agent-03 (driver mismatch), 0% elsewhere |
| Place an order (BDD) | Timing | Failing step "And I submit the order", element not visible; points at the step definition with `t.wait(3000)` |
| Apply a coupon (BDD) | Unstable selector | `Selector('button').nth(2)`; promo banner only in failing runs |
| Register a new customer (BDD) | Test data collision | 409, hard-coded email |
| Subscription renewal price is calculated | Possible app bug | Server returned 500. Flagged as a bug; the test is left alone |

Tests that fail every time are reported as **broken, not flaky**.

## How it decides

1. **Detect**: flaky means it passed and failed **on the same code**: the same commit, or a retry inside the same run. Runs without commit info are not assumed to share code, so there a test must flip between pass and fail 3+ times (a regression that was later fixed is not flaky). Severity uses a Wilson confidence interval, not a raw percentage.
2. **Compare pass vs fail**: log lines that appear only in failing runs, duration, agent, preceding test, and clustered error messages. When tests on one machine overlap in time (parallel workers), "the preceding test" is unknown, so the test-order signal is turned off for that run and the report says so.
3. **Classify**: error signatures from every supported framework (Selenium, Playwright, Cypress, WebdriverIO, TestCafe, NUnit/JUnit/pytest, SQL, HTTP) combined with statistical signals. Failures tied to one agent point to the environment; failures tied to one preceding test point to an order dependency. The report says how strong the evidence is (strong / moderate / weak): it's how clearly the evidence favours the top cause over the next one, **not** a probability. The raw score is in the JSON as `confidence`.
4. **Locate**: finds the test (C#/Java methods, Python functions, JS/TS test titles, Cucumber scenarios), or for BDD the failing step's definition, and flags that framework's anti-patterns with line numbers.
5. **Fix safely**: guardrails reject lazy fixes (`guard` checks changed and new files), and environment problems and app bugs are never "fixed" in the test.

**Privacy:** logs are scanned for things that look like secrets (bearer tokens, `password=`, `api_key=`, GitHub/Slack/AWS keys, JWTs, `user:pass@` in URLs) and blanked out as they are loaded, before anything is written to the history file or reports. It's best effort: keep the history file and reports out of git (`.flake-forensics/`, `flake-forensics-report/`).

## Project layout

```
src/                     TypeScript source (parsers, analysis, frameworks, fix, integrations, report)
src/frameworks/          one profile per framework: error signatures, anti-patterns, fix examples, run-one-test command
plugins/flake-forensics/ Claude Code plugin: skill + bundled CLI (dist/flake-forensics.cjs)
.claude-plugin/          marketplace manifest, so this repo installs as a plugin
action.yml               GitHub Action
ado-extension/           optional Azure DevOps Marketplace extension (needs org admin to install)
demo/ scripts/ test/     demo data, generator, test suite
```

After changing `src/`, run `npm run bundle` and commit `plugins/flake-forensics/dist/` (CI checks it's up to date).

## License

MIT
