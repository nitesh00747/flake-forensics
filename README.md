# Flake Forensics

**Stop guessing why tests are flaky. Prove it from your CI history.**

Finds tests that pass and fail on the same commit, shows the evidence for the cause, and fixes them without sleeps, retries or bigger timeouts.

[![ci](https://github.com/nitesh00747/flake-forensics/actions/workflows/ci.yml/badge.svg)](https://github.com/nitesh00747/flake-forensics/actions/workflows/ci.yml)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)
[![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-d97757)](#use-it)

<p align="center"><img src="docs/images/demo.gif" alt="Running Flake Forensics on the demo data: 12 builds analysed, flaky tests listed with their cause, then the evidence card for one test" width="100%"></p>

> *`UpdateAddress_Persists` fails only when it runs right after `DeleteSavedAddresses`: 3 of 3 times. After any other test it passed 9 of 9.*
> That's the kind of answer you can't get from one failure log. *(Example from the [demo data](#try-it-in-a-minute).)*

## How it works

<p align="center"><img src="docs/images/how-it-works.svg" alt="How Flake Forensics works: test results, find flaky tests, prove the cause, fix it, check the fix" width="100%"></p>

## What you get

<p align="center"><img src="docs/images/report.png" alt="A Flake Forensics report card from the demo: cause, evidence strength, run history, evidence, pass-vs-fail comparison and the fix" width="760"></p>

- **The cause, with proof**: timing, unstable selector, test data clash, test order, environment, or a real app bug.
- **Where runs differ**: the first log line or BDD step that only appears when the test fails.
- **The fix in your terms**: examples and run commands for your framework, and the exact lines to change.
- **A safety check**: `guard` rejects lazy fixes, and the test is rerun before you call it fixed.

## Use it

**In Claude Code** (recommended)

```
/plugin install flake-forensics --marketplace nitesh00747/flake-forensics
/flake-forensics:flaky-tests
```

Older Claude Code? Use `/plugin marketplace add nitesh00747/flake-forensics`, then `/plugin install flake-forensics@flake-forensics`.

**Anywhere else** (any terminal, CI step or AI agent), with Node 20+:

```bash
npx github:nitesh00747/flake-forensics analyze ./test-results --repo .
```

Point it at a folder of results, or pull them straight from Azure DevOps with `fetch-ado`. Open `flake-forensics-report/flake-report.html` to see the evidence.

## Works with

| Results | Frameworks |
|---|---|
| JUnit XML · TRX · Cucumber JSON · Cucumber Messages · Azure DevOps | Playwright · Cypress · Selenium (C#, Java, Python) · WebdriverIO · TestCafe · Cucumber · Reqnroll / SpecFlow · pytest · NUnit · JUnit · TestNG |

It detects your framework from the repo. Anything else that writes JUnit XML still gets the full analysis. Selenium C# and TestCafe + Cucumber have full demo suites; the others are beta ([status per framework](docs/GUIDE.md)).

Logs are scanned for secrets (tokens, passwords, keys) and blanked out before anything is saved.

## Why not just ask an AI?

| | Asking an AI about a failing test | Flake Forensics |
|---|---|---|
| Is it really flaky? | Guesses from one failure | Counts pass and fail on the **same commit** across runs |
| Why? | A plausible story | Evidence: diff of failing vs passing runs, timing, agent, test order |
| The fix | Often a sleep or a retry | Lazy fixes rejected by `guard`, fix rerun to prove it |

## Try it in a minute

```bash
git clone https://github.com/nitesh00747/flake-forensics && cd flake-forensics && npm install
npm run demo:bdd    # TestCafe + Cucumber demo; or: npm run demo (Selenium C#)
```

**Limits:** flaky detection needs repeated runs (10+ is good). It hasn't yet been validated on a real project's CI history; the demos use generated data. Azure DevOps fetching and PR creation haven't been tested against a live organisation.

**More:** [full guide](docs/GUIDE.md) (commands, Azure DevOps set-up, CI examples, how it decides) · MIT licence · Built with help from Claude Code
