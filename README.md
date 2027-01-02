<p align="center">
  <img src="https://raw.githubusercontent.com/ramcharan10/WallStack/main/docs/brand/wallstack.png" width="112" height="112" alt="WallStack logo">
</p>

<h1 align="center">WallStack</h1>

[![Local CI required](https://img.shields.io/badge/CI-local%20required-blue)](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md#required-local-ci)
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

For the npm installer, see [Install from npm](#install-from-npm). Upgrade from 3.0.0 before setup. Its installer can overwrite existing skills, agents and copied hooks.

To preview platform checks from a local checkout, run the following commands.

```sh
git clone https://github.com/ramcharan10/WallStack.git
cd WallStack
node bin/wallstack.mjs platform --demo
node bin/wallstack.mjs platform /path/to/your/project
```

The demo compares blocked and allowed imports. The preview suggests a test command and shows which rules it can apply immediately. Both leave project files untouched. For a walkthrough in Codex, try `$wallstack android explain this project's checks`, `$wallstack ios` or `$wallstack web`.

### Set up a project from source

From the reviewed WallStack checkout, install the CLI in an isolated location. On macOS or Linux, run the following in the shell you use for Git and Codex.

```sh
export WALLSTACK_SOURCE="$PWD"
npm install --global --prefix "$HOME/.local/wallstack" .
export PATH="$HOME/.local/wallstack/bin:$PATH"
wallstack --version
```

Keep the checkout in place and the same CLI on PATH in future sessions. Choose project hooks below or the [Codex plugin](#codex-plugin).

```sh
cd /path/to/your/project
wallstack init
```

Review the generated files, especially the test command in `.wallstack/config.json` and the rules in `.wallstack/walls.json`. In Codex, approve the hooks you trust in `/hooks`, then type `$wallstack` and describe the change. Run `wallstack check` to scan the project and run its tests.

### Codex plugin

With the source CLI above on PATH, install the plugin from the same checkout. Run these commands in your trusted project.

```sh
codex plugin marketplace add "$WALLSTACK_SOURCE"
codex plugin add wallstack@wallstack-marketplace
wallstack init --plugin
```

Run the last command in each project. Pick the WallStack skill from the `$` menu and review `/hooks`. Use the matching CLI for `wallstack check` and `wallstack verify`. Choose one installation mode per project to avoid duplicate hooks.

### Install from npm

For a one-off install in a trusted project, use `npx wallstack@3.1 init --copy-hooks` and `npx wallstack@3.1 check`. See [Codex setup](docs/CODEX_SETUP.md) for the global CLI and upgrades.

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

Contributing to WallStack? Run `npm run ci:local` with the Codex CLI on `PATH` and Chrome or Chromium installed. It runs the full test suite and checks the packaged CLI and plugin. Every PR to `main` requires a [local CI result](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md#required-local-ci) for its latest commit. GitHub Actions run only on request.

## Documentation and community

- [Setup & Codex Internals](docs/CODEX_SETUP.md) — plugin vs. CLI vs. `--copy-hooks`, monorepo subpackages, and `/hooks` trust
- [How Checks Work](docs/METHODOLOGY.md) — lexical scanner limits, reviewed baselines (`--base`), and verification snapshot proofs
- [Field Guide](docs/guide/README.md) — adaptive rigor, multi-agent isolation (`fork_turns: "none"`), and recipes
- [Offline Evaluation Protocol](evals/README.md) — blinded pilot controls and reproducible benchmarking
- [Security](https://github.com/ramcharan10/WallStack/blob/main/SECURITY.md) — trust boundaries, local command execution, and vulnerability reporting
- [Contributing](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md) — local checks, privacy hygiene, and zero-dependency invariants
- [Code of conduct](https://github.com/ramcharan10/WallStack/blob/main/CODE_OF_CONDUCT.md) · [Report a bug or request a feature](https://github.com/ramcharan10/WallStack/issues/new/choose) · [Changelog](https://github.com/ramcharan10/WallStack/blob/main/CHANGELOG.md)

WallStack is licensed under [MIT](LICENSE).
