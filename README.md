# WallStack

Prompt packs ask OpenAI Codex to follow rules. **WallStack enforces them before a single byte hits disk**—and blocks completion until fresh test evidence matches the exact Git snapshot.

Runs on Node.js 20+ with **zero runtime npm dependencies**. All scanners, pre-write guards, verification snapshots, and formal checks run offline with zero extra model calls.

```text
[wallstack guard-patch] BLOCKED: Wall [no-ui-importing-db] blocked edit in src/ui/Catalog.js:1:
  UI layer must not import database modules directly.
  Fix: Route data access through a service or repository module.
```

## Quickstart (60 seconds)

Use Git, Node.js 20+, and OpenAI Codex CLI 0.170+.

### Option A — CLI (recommended)

```sh
npm install -g wallstack
cd your-project
wallstack init
```

`wallstack init` handles everything in one step:
- Auto-detects your test command (`package.json`, `pytest`, `go test`, `cargo test`)
- Auto-infers clean architectural boundaries from your real import graph into `.wallstack/walls.json` (zero day-1 false positives)
- Enables Codex hooks cleanly via `wallstack hook <name>` (no `playbooks/` or `docs/` clutter in your repo)
- Turns on anti-skip guards and a code-aware verification gate (ignores pure Markdown/doc edits)
- Runs `wallstack doctor`

Open `codex`, run `/hooks` once to trust the WallStack hooks, commit `.wallstack/`, and start working with **`$wallstack`**.

### Option B — Codex Plugin Marketplace (zero `.codex/` files in your repo)

```sh
codex plugin marketplace add ramcharan10/WallStack
codex plugin add wallstack@wallstack-marketplace
cd your-project && npx wallstack init --plugin
```

*(Need self-contained repo hooks without a global CLI on `PATH`? Run `wallstack init --copy-hooks`. See [docs/CODEX_SETUP.md](docs/CODEX_SETUP.md) for all modes and security details.)*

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

From a local checkout of this repo, run the live hook demonstration in a disposable Git repository (no API key needed):

```sh
npm run demo
```

## Documentation & Rigor

- [Setup & Codex Internals](docs/CODEX_SETUP.md) — plugin vs. CLI vs. `--copy-hooks`, monorepo subpackages, and `/hooks` trust
- [How Checks Work](docs/METHODOLOGY.md) — lexical scanner limits, reviewed baselines (`--base`), and verification snapshot proofs
- [Field Guide](docs/guide/README.md) — adaptive rigor, multi-agent isolation (`fork_turns: "none"`), and recipes
- [Offline Evaluation Protocol](evals/README.md) — blinded pilot controls and reproducible benchmarking
- [Contributing](CONTRIBUTING.md) — local checks, privacy hygiene, and zero-dependency invariants

WallStack is licensed under [MIT](LICENSE).
