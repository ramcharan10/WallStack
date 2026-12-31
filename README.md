# WallStack

[![CI](https://github.com/ramcharan10/WallStack/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ramcharan10/WallStack/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/wallstack)](https://www.npmjs.com/package/wallstack)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**The tests passed. Then Codex changed one line. Which version passed?**

WallStack checks Codex patches against your architecture rules before they reach disk. It records which Git snapshot passed your tests and flags the result as stale when the code changes.

For example, a screen can display the correct inventory count while reading directly from the database. The test passes, but the import breaks the project's architecture. With the rule enabled, the Codex `apply_patch` hook rejects that edit and suggests a repair.

```text
[wallstack guard-patch] BLOCKED: Wall [no-ui-importing-db] blocked edit in src/ui/Catalog.js:1:
  UI layer must not import database modules directly.
  Fix: Route data access through a service or repository module.
```

Run `wallstack check` to scan the project and run its tests. In strict mode the Stop hook checks the latest result when Codex tries to finish. Local hooks run on the agent's machine. Keep independent CI checks for shared branches. See [how checks work](docs/METHODOLOGY.md).

Node.js 20+ · Zero runtime npm dependencies · Local checks need no model API key

## Quickstart

Use Git, Node.js 20+, and OpenAI Codex CLI 0.170+.

### Try the platform checks from source

Platform detection and `--pre-push` require [WallStack 3.1.0](https://github.com/ramcharan10/WallStack/blob/main/CHANGELOG.md). If npm still shows 3.0.0, try these features from source.

```sh
git clone https://github.com/ramcharan10/WallStack.git
cd WallStack
node bin/wallstack.mjs platform --demo
node bin/wallstack.mjs platform /path/to/your/project
```

The demo compares blocked and allowed imports. The preview suggests a test command and shows which rules it can apply immediately. Both leave project files untouched. For a walkthrough in Codex, try `$wallstack android explain this project's checks`, `$wallstack ios` or `$wallstack web`.

### One project with npm

From the root of a trusted Git project, run one command. No global install is required.

```sh
npx wallstack@latest init --copy-hooks
```

Review the generated files, open Codex, approve the hooks you trust in `/hooks`, then type `$wallstack` and describe the change. Run `npx wallstack check` to run your tests and check the rules. Without a global install, prefix the CLI commands below with `npx`.

Setup copies the skills, agents and hook scripts into the project. It preserves existing files with the same names by default. Review the test command in `.wallstack/config.json` and the proposed rules in `.wallstack/walls.json` before committing.

### Multiple projects with a global CLI

```sh
npm install -g wallstack
cd your-project
wallstack init
```

This mode runs hooks through the installed CLI. Make sure Codex can find `wallstack` on its PATH. Review `/hooks` in each project.

### Codex plugin

```sh
codex plugin marketplace add ramcharan10/WallStack
codex plugin add wallstack@wallstack-marketplace
npx wallstack init --plugin
```

Run the last command in each project. Pick the WallStack skill from the `$` menu and review `/hooks`. Choose one installation mode per project to avoid duplicate hooks. See [Codex setup](docs/CODEX_SETUP.md) for plugin settings and upgrades.

## What works in my project?

| Project | What to verify |
| --- | --- |
| [Android](docs/CODEX_SETUP.md#android) | Kotlin and Java checks keep database and network clients out of screens. Setup looks for the Gradle wrapper and local JVM tests. Run device tests separately. |
| [iOS and Swift](docs/CODEX_SETUP.md#ios-apps-and-swift-packages) | Setup detects Swift packages, shared Xcode test schemes and available simulators. Rules separate domain logic, persistence and views. |
| [Web](docs/CODEX_SETUP.md#web-apps) | Setup checks package managers and one-shot test scripts. Rules catch browser code importing server modules and the reverse. Check real user journeys in a browser. |
| Other languages | Setup recognizes Python, Go and Rust projects. Supply a custom command with `init --verify-cmd` for other runners. File limits and pattern rules work across languages. |

The strict verification gate turns on when setup detects a command for every selected project or you supply one. In a mixed repository, inspect `wallstack platform --json` before choosing a narrower test scope. See the [platform guide](docs/guide/09-platforms.md) and [scanner and evidence limits](docs/METHODOLOGY.md).

## Day-to-Day Usage

Start with **`$wallstack`** in Codex chat. For a specific task, use `$grill` to question a design, `$review` to inspect changes, `$qa` to exercise a running app or `$ship` to check release readiness.

Use these core commands in the terminal.

| Command | Purpose |
| --- | --- |
| `wallstack platform` | Preview platform detection, rules and proposed test commands. Add `--demo` for examples. |
| `wallstack init` | One-step setup: auto-detect test runner, infer walls, configure Codex, run doctor |
| `wallstack init --pre-push` | Install an optional Git hook to check outgoing commits before a push |
| `wallstack check` | Run architecture walls + verification tests in one pass (supports `--base`, `--diff`, `--garden`) |
| `wallstack freeze <path...>` | Lock Codex Bash + `apply_patch` edits to specific paths (`wallstack freeze --off` to lift) |
| `wallstack status` | Live dashboard: Git state, walls, verification freshness, freeze, active deltas |
| `wallstack doctor` | Verify Node, Git, Codex CLI, hooks schema, config, agents, and walls |

Run **`wallstack --help --all`** for advanced commands.
- **Boundaries & drift:** `walls` (`discover`, `baseline`, `prune`), `garden`, `blast-radius`
- **Multi-agent & long runs:** `delta`, `worktree`, `arena` (double-blind worktree bakeoffs), `loop` (fresh-context hillclimbing with holdout revert guards), `watch-pr`, `intake`
- **Formal & live verification:** `verify`, `model-check` (zero-dep BFS state-space checker + Mermaid statecharts), `browse` (zero-dep Chrome CDP browser QA), `trace`, `bench` ([offline eval controls](evals/README.md))

## Try the Offline Demo

From a local checkout of this repo, run the live hook demonstration in a disposable Git repository (requires only Node.js and Git—no Codex CLI or API key needed):

```sh
npm run demo
```

To run the full test suite (`npm test`), have `@openai/codex` on `PATH` (for real Codex hook integration tests) and Chrome or Chromium installed (for browser QA tests); see [Contributing](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md).

## Documentation and community

- [Setup & Codex Internals](docs/CODEX_SETUP.md) — plugin vs. CLI vs. `--copy-hooks`, monorepo subpackages, and `/hooks` trust
- [How Checks Work](docs/METHODOLOGY.md) — lexical scanner limits, reviewed baselines (`--base`), and verification snapshot proofs
- [Field Guide](docs/guide/README.md) — adaptive rigor, multi-agent isolation (`fork_turns: "none"`), and recipes
- [Offline Evaluation Protocol](evals/README.md) — blinded pilot controls and reproducible benchmarking
- [Security](https://github.com/ramcharan10/WallStack/blob/main/SECURITY.md) — trust boundaries, local command execution, and vulnerability reporting
- [Contributing](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md) — local checks, privacy hygiene, and zero-dependency invariants
- [Code of conduct](https://github.com/ramcharan10/WallStack/blob/main/CODE_OF_CONDUCT.md) · [Report a bug or request a feature](https://github.com/ramcharan10/WallStack/issues/new/choose) · [Changelog](https://github.com/ramcharan10/WallStack/blob/main/CHANGELOG.md)

WallStack is licensed under [MIT](LICENSE).
