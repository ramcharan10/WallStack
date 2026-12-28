# Set up WallStack for Codex

Use WallStack with Git, Node.js 20+, and OpenAI Codex CLI 0.170+. Browser QA (`wallstack browse`) uses Node.js 22+ and Chrome or Chromium.

## 1. CLI setup (recommended)

Install once globally, then initialize any trusted repository in one command:

```sh
npm install -g wallstack
cd your-project
wallstack init
```

`wallstack init`:
- Auto-detects your test command (`package.json`, `pytest`, `go test ./...`, `cargo test`) and writes `.wallstack/config.json`.
- Scans your real import graph via `wallstack walls discover` and writes a zero-false-positive starter `.wallstack/walls.json`.
- Writes `.wallstack/.gitignore` so local verification records, freeze state, browser sessions, and benchmark logs stay out of Git (preserving any custom ignore rules even under `--force`).
- Writes `.codex/hooks.json` pointing to clean `wallstack hook <name>` commands, enables `[features] hooks = true` and `plugin_hooks = true` in `.codex/config.toml` (pass `--no-codex` to skip), installs `.agents/skills/` and `.codex/agents/`, and runs `wallstack doctor`.
- Does **not** pollute your repo root with `playbooks/` or `docs/contracts/`—skills read bundled playbooks via `wallstack playbook <name>`.

Inspect `.wallstack/walls.json` and `.wallstack/config.json`, commit them, then open `codex` and run `/hooks` once to approve the WallStack hooks. Upgrading later is just `npm install -g wallstack@latest` without modifying `.codex/hooks.json`.

## 2. Codex Plugin setup (zero `.codex/` files in your repo)

Register WallStack directly from GitHub as a Codex plugin, then scaffold only `.wallstack/` per project:

```sh
codex plugin marketplace add ramcharan10/WallStack
codex plugin add wallstack@wallstack-marketplace
cd your-project
npx wallstack init --plugin
```

Enable plugin hooks in your Codex config (`~/.codex/config.toml` or `.codex/config.toml`):

```toml
[features]
hooks = true
plugin_hooks = true
```

Avoid running both plugin hooks and project `.codex/hooks.json` hooks simultaneously on the same repo.

## 3. Self-contained repo hooks (`--copy-hooks`)

If your team prefers zero global CLI dependency on `PATH` and wants standalone hook scripts committed directly in Git:

```sh
wallstack init --copy-hooks
```

This copies the standalone `.codex/hooks/*.mjs` scripts into the project alongside `.codex/hooks.json`.

## Working in a monorepo package directory

You can launch Codex from `packages/app`. Hooks resolve policy, freezes, and evidence from the Git root unless you ran `wallstack init` inside that package (which binds hooks portably via `--project-dir 'packages/app'`).

```sh
cd packages/app
wallstack freeze src
wallstack check
wallstack freeze --off
```

## Review and enable hooks

Open Codex in your project, review project trust, and inspect `/hooks`. Approve only commands you have checked.

| Event | Handler | What it enforces |
| --- | --- | --- |
| SessionStart | `session-context` | Active changes, freeze state, and last verification |
| UserPromptSubmit | `prompt-router` | Short routing hints (never injected into subagents) |
| PreToolUse on Bash | `guard-bash` | Destructive command safety, `--no-verify` blocks, and freeze boundaries |
| PreToolUse on apply_patch | `guard-patch` | Pre-write projection against wall rules, anti-skip, and frozen paths |
| PostToolUse | `post-edit-sensor` | Secret leak hard-block, anti-skip check, and optional local `postEditCommand` |
| Stop | `stop-evidence-gate` | Code-aware Git-snapshot verification gate (skips pure Markdown/doc edits) |

## Configuration

Review `.wallstack/config.json` ([starter template](../templates/wallstack-config.json)):
- `verifyCommand` — your real regression command (auto-detected by `init`).
- `strictEvidenceGate` — blocks unverified completion when code files changed (`true` by default when `init` detects a test runner).
- `ignoreDocOnlyChanges` — `true` by default so pure Markdown/README edits do not trigger test gates.
- `strictAntiSkip` — `true` by default to block newly added `.skip`/`.only`/`xit` lines in test files.
- `frozenPaths` — permanent off-limits paths blocked on Bash and `apply_patch`.
- `postEditCommand` — optional fast shell check executed **only** in explicitly trusted project installations (skipped by global and plugin hooks).

## Publishing to npm (maintainers)

`.github/workflows/release.yml` runs the full test, wall, schema, and privacy suite and publishes via npm OIDC Trusted Publishing (`npm publish --provenance --access public`) when you push a `v*` tag (for example `git tag v3.0.0 && git push origin v3.0.0`), after configuring the GitHub repository as a Trusted Publisher in npmjs.com package settings.
