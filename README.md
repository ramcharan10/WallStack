# WallStack

Prompt rules in `AGENTS.md` are suggestions—agents can still cross layer boundaries or claim completion with stale tests. WallStack checks proposed Codex `apply_patch` edits against your architecture rules before they reach disk, and can block completion until a fresh verification run matches the exact Git snapshot. Other editors and shell writes need a final `wallstack check`.

Runs on Node.js 20+ with **zero runtime npm dependencies**. All scanners, pre-write guards, verification snapshots, and formal checks run offline with zero extra model calls.

```text
[wallstack guard-patch] BLOCKED: Wall [no-ui-importing-db] blocked edit in src/ui/Catalog.js:1:
  UI layer must not import database modules directly.
  Fix: Route data access through a service or repository module.
```

## Quickstart

Use Git, Node.js 20+, and OpenAI Codex CLI 0.170+.

### One project with npm

From the root of a trusted Git project, run one command. No global install is required.

```sh
npx wallstack@latest init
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
| JavaScript or TypeScript web app | Setup detects a test script and common lockfiles. Check literal imports between layers. Use a browser for user journeys. |
| Swift package | Packages with a test target can use `swift test`. Review generated file size limits and Swift boundary patterns. |
| iOS app | Supply the project's actual Xcode test command, including the shared scheme and simulator. See the [iOS example](docs/CODEX_SETUP.md#ios-apps-and-swift-packages). |
| Other languages | Setup recognizes Python, Go and Rust projects. Supply a custom command with `init --verify-cmd` for other runners. File limits and pattern rules work across languages. |

The strict verification gate turns on when setup detects a runner or you specify one. A passing command is only as useful as the tests it runs. See [scanner and evidence limits](docs/METHODOLOGY.md).

## Day-to-Day Usage

In **Codex chat**, you only need one front door:
- **`$wallstack`** — adaptive router (auto-scales from 0-ceremony trivial fixes to multi-agent features)
- Optional direct verbs: **`$grill`** (pressure-test design), **`$review`** (diff + security + deslop), **`$qa`** (live runtime/browser proof), **`$ship`** (final checks & release)

In the **terminal**, 5 core commands cover daily work:

| Command | Purpose |
| --- | --- |
| `wallstack init` | One-step setup: auto-detect test runner, infer walls, configure Codex, run doctor |
| `wallstack check` | Run architecture walls + verification tests in one pass (supports `--base`, `--diff`, `--garden`) |
| `wallstack freeze <path...>` | Lock Codex Bash + `apply_patch` edits to specific paths (`wallstack freeze --off` to lift) |
| `wallstack status` | Live dashboard: Git state, walls, verification freshness, freeze, active deltas |
| `wallstack doctor` | Verify Node, Git, Codex CLI, hooks schema, config, agents, and walls |

Run **`wallstack --help --all`** for the full pro engine:
- **Boundaries & drift:** `walls` (`discover`, `baseline`, `prune`), `garden`, `blast-radius`
- **Multi-agent & long runs:** `delta`, `worktree`, `arena` (double-blind worktree bakeoffs), `loop` (fresh-context hillclimbing with holdout revert guards), `watch-pr`, `intake`
- **Formal & live verification:** `verify`, `model-check` (zero-dep BFS state-space checker + Mermaid statecharts), `browse` (zero-dep Chrome CDP browser QA), `trace`, `bench` ([offline eval controls](evals/README.md))

## Try the Offline Demo

From a local checkout of this repo, run the live hook demonstration in a disposable Git repository (requires only Node.js and Git—no Codex CLI or API key needed):

```sh
npm run demo
```

To run the full test suite (`npm test`), have `@openai/codex` on `PATH` (for real Codex hook integration tests) and Chrome or Chromium installed (for browser QA tests); see [Contributing](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md).

## Documentation & Rigor

- [Setup & Codex Internals](docs/CODEX_SETUP.md) — plugin vs. CLI vs. `--copy-hooks`, monorepo subpackages, and `/hooks` trust
- [How Checks Work](docs/METHODOLOGY.md) — lexical scanner limits, reviewed baselines (`--base`), and verification snapshot proofs
- [Field Guide](docs/guide/README.md) — adaptive rigor, multi-agent isolation (`fork_turns: "none"`), and recipes
- [Offline Evaluation Protocol](evals/README.md) — blinded pilot controls and reproducible benchmarking
- [Security](https://github.com/ramcharan10/WallStack/blob/main/SECURITY.md) — trust boundaries, local command execution, and vulnerability reporting
- [Contributing](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md) — local checks, privacy hygiene, and zero-dependency invariants

WallStack is licensed under [MIT](LICENSE).
