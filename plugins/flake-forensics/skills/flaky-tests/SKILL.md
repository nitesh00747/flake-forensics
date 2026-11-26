---
name: flaky-tests
description: Find flaky tests in this repo's test results (Azure DevOps pipeline history, or local TRX, JUnit XML or Cucumber JSON files), explain the root cause of each with evidence, and fix them properly in the repo's own framework (Playwright, Cypress, Selenium, WebdriverIO, TestCafe, pytest, Cucumber, NUnit/xUnit, JUnit/TestNG). Use when the user mentions flaky, intermittent, unstable or "sometimes failing" tests, or asks which tests to fix first.
argument-hint: "[path to results | ado | fix <test name>]"
---

# Flaky tests

You are helping a test automation engineer find and fix flaky tests in the current repository, whatever framework and language it uses.

The analysis engine needs Node 20+. Use the first that works:

1. Installed as a Claude Code plugin: `node "${CLAUDE_PLUGIN_ROOT}/dist/flake-forensics.cjs" <command> ...`
2. Otherwise (other agents, or a marketplace that only delivers this file): `npx -y github:nitesh00747/flake-forensics <command> ...`. Tell the user once that this downloads the open-source engine from GitHub, and ask before the first run.

Below, `FF` means whichever command works. Run it from the repository root.

Commands:
- `FF detect`: shows which test framework(s) the repo uses and the command that runs one test. Run this first.
- `FF fetch-ado [--org --project --pipeline --branch --builds N]`: pull test results of recent builds from Azure DevOps into `.flake-forensics/history.jsonl`. Reads defaults from `.flake-forensics.json`.
- `FF analyze [paths...] --repo .`: with paths, analyses those TRX / JUnit XML / Cucumber JSON / Cucumber Messages (.ndjson) files (folders are searched); without paths, analyses the history file. Writes `flake-forensics-report/flake-report.{md,json,html}`.
- `FF guard [files...]`: checks uncommitted changes for lazy-fix patterns. Exit code 1 means a violation.

Arguments given to this skill: `$ARGUMENTS`

## Step 1: Know the stack, then get test results

Run `FF detect`. Use the framework it names for everything below: its idioms, its setup/teardown, its run command. If it finds nothing, look at the repo yourself (package.json, .csproj, pom.xml, requirements.txt) before assuming anything. Never assume .NET or any other stack.

Test results come from the test runner's report. If the repo has none yet, tell the user how to produce one for their framework: Playwright `--reporter=junit`, Cypress/Mocha `mocha-junit-reporter`, Jest `jest-junit`, WebdriverIO `@wdio/junit-reporter`, TestCafe `testcafe-reporter-xunit`, pytest `--junitxml=...`, Maven Surefire / Gradle (JUnit XML by default), `dotnet test --logger trx` (Reqnroll/SpecFlow step traces inside it are read automatically), Cucumber `--format json:...` or `--format message:...`, Reqnroll v3 `formatters.message` in `reqnroll.json`.

Then pick the first option that applies:

1. **The user gave a path** to result files or a folder: use it.
2. **`.flake-forensics.json` exists with an `ado` section**, or the argument is `ado`: run `FF fetch-ado`.
3. **Neither**: ask the user, in one question, whether results should come from:
   - their **Azure DevOps pipeline** (recommended; nothing changes in the pipeline). Ask for the org URL (e.g. `https://dev.azure.com/contoso`), project, and pipeline name. Write them to `.flake-forensics.json`:
     ```json
     { "ado": { "org": "...", "project": "...", "pipeline": "...", "branch": "main", "builds": 30 } }
     ```
   - or a **local folder** of result files (e.g. `TestResults/`, `test-results/`, `reports/`).

### Azure DevOps credentials

`fetch-ado` uses, in order: `AZURE_DEVOPS_PAT`, then `AZURE_DEVOPS_TOKEN`, then the signed-in `az` CLI.
- **Never** ask the user to paste a token into the chat, and never write a token into any file.
- If credentials are missing, tell the user to create a PAT with **Build (Read)** and **Test Management (Read)** scopes and set it in their own terminal, then restart Claude Code:
  - PowerShell: `setx AZURE_DEVOPS_PAT "<token>"`
  - bash/zsh: `export AZURE_DEVOPS_PAT=<token>`
  - Or run `az login` if the Azure CLI is installed (works with company SSO, no PAT needed).

Suggest adding `.flake-forensics/` and `flake-forensics-report/` to `.gitignore` the first time.

## Step 2: Analyse

Run `FF analyze --repo .` (add the result paths if you are using local files). Then read `flake-forensics-report/flake-report.md`. Open the JSON only if you need details the Markdown doesn't have.

If the report warns about few runs, missing commit info or parallel runs, tell the user. Flaky detection needs repetition, and 10 or more runs is good. If it finds nothing on a first run, say why (usually too few runs) and how to get more: `FF fetch-ado --builds 30`, or keep adding result files.

## Step 3: Report to the user

Show a short table with one row per flaky test: test name, failures/runs, likely cause, evidence strength (strong / moderate / weak; it is not a probability, so don't present it as a percentage), and the single strongest piece of evidence. Then:
- List **always-failing** tests separately. Those are broken, not flaky.
- Point out tests that **fail together**; they usually share one cause, so one fix may clear several.
- Mention the HTML report at `flake-forensics-report/flake-report.html` for the full evidence.
- Recommend which test to fix first: highest severity with a cause that lives in test code.

Then ask which test(s) to fix, unless the arguments already named one (`fix <test name>`).

## Step 4: Fix, one test at a time

Before editing, read [fix-playbook.md](fix-playbook.md) and follow it for the test's root cause.

1. Open the test source. The report gives `file:line`. Also read what the test calls: page objects, helpers, fixtures, API clients. For BDD (Cucumber, Reqnroll, SpecFlow, Behave) the report names the **failing step** and its step-definition location; the fix almost always belongs in that step definition or the page object it calls, not in the `.feature` file. Never edit generated files (`*.feature.cs`, compiled output).
2. Use the evidence: the first divergent log line, the failure message, durations, the agent, and the preceding test. Explain the root cause to the user in two or three sentences before changing code.
3. Make the smallest change that removes the cause, in the code's existing style.
4. For `environment` and `possible-app-bug` causes, **do not change the test**. Draft the note or bug for the owner instead: what fails, how often, where, with the evidence.

## Step 5: Check the fix

1. Run `FF guard`. If it reports a violation, rework the fix. Do not argue with the guard.
2. Build the project.
3. Run the fixed test 10 times in a row; stop at the first failure. Use, in order: `verify` from `.flake-forensics.json`, the "Run just this test" command in the report, or the command from `FF detect`. Loop it in the user's shell:
   - PowerShell: `1..10 | % { <command>; if ($LASTEXITCODE) { break } }`
   - bash/zsh: `for i in $(seq 10); do <command> || break; done`
   If the original failure only shows under parallel runs (test-data or order causes), also run the related tests together, in the order that failed.
4. If the test needs an environment or credentials you can't reach from here, say so plainly and give the user the exact command to run. Don't claim it is verified.

## Step 6: Hand back

Show the diff and a short summary: cause, evidence, fix, and verification result. **Do not commit or push** unless the user asks. Offer a branch name (`fix/flaky-<test-name>`) and a commit message that states the root cause.
