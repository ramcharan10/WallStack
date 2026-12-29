# Set up WallStack for Codex

Use WallStack with Git, Node.js 20+, and OpenAI Codex CLI 0.170+. Browser QA (`wallstack browse`) uses Node.js 22+ and Chrome or Chromium.

## 1. One project with npm

Run this in the root of a trusted Git project.

```sh
npx wallstack@latest init
```

With npx, setup automatically copies the hooks. They run directly with Node after npm exits. When using the global CLI, pass `--copy-hooks` to get the same behavior. In Codex, review project trust and use `/hooks` to approve the handlers. Try `$wallstack` with a concrete task, then run `npx wallstack check` after the edit. Prefix any `wallstack` command in this guide with `npx` if the CLI is not on PATH.

Review new and updated files before committing. A normal installation preserves existing skill, agent and script files with matching names. Check for conflicts before approving hooks. Use `--force` only if you intend to replace your skills, agents, copied hooks, starter policy and AGENTS.md. It preserves your custom `.wallstack/.gitignore`.

## 2. Global CLI

Install once globally, then initialize any trusted repository in one command:

```sh
npm install -g wallstack
cd your-project
wallstack init
```

`wallstack init`:
- Detects a test command from a package script, Python project, Go module, Rust crate or Swift package with tests. Review `.wallstack/config.json` before running the command.
- Proposes starter rules from source files and import patterns in `.wallstack/walls.json`. Inspect them with `wallstack walls`.
- Writes `.wallstack/.gitignore` so local verification records, freeze state, browser sessions, and benchmark logs stay out of Git (preserving any custom ignore rules even under `--force`).
- Merges handlers into `.codex/hooks.json`, enables `hooks` and `plugin_hooks` in `.codex/config.toml`, installs skills and agents, and runs `wallstack doctor`. The `--no-codex` option skips the TOML edit only.
- Does **not** pollute your repo root with `playbooks/` or `docs/contracts/`—skills read bundled playbooks via `wallstack playbook <name>`.

Inspect `.wallstack/walls.json` and `.wallstack/config.json`, commit them, then open `codex` and run `/hooks` once to approve the WallStack hooks. Upgrading later is just `npm install -g wallstack@latest` without modifying `.codex/hooks.json`.

## 3. Codex plugin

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

Review `/hooks` and type `$` to select WallStack. Avoid running both plugin hooks and project WallStack hooks in the same repo. The plugin supplies skills and hooks. Use `npx wallstack` for terminal commands. Project-local agent definitions are installed by the CLI modes above.

## Web apps

For JavaScript and TypeScript apps, check the detected test script and package manager. Use a noninteractive script that exits after one run. For example, if your app defines a `test:ci` script, set it during setup.

```sh
npx wallstack init --copy-hooks --verify-cmd "npm run test:ci"
```

After editing, run `npx wallstack check`. Use the browser to verify the affected user journey, including small screens and error states. Test server-side authorization and data rules separately.

## iOS apps and Swift packages

For a Swift package with tests, review the detected `swift test` command. For an Xcode app, use the shared scheme and simulator from your working test command. On a Mac with Xcode, `xcodebuild -list` lists schemes and `xcrun simctl list devices available` lists simulators. Adapt both names in this example.

```sh
npx wallstack init --copy-hooks --verify-cmd 'xcodebuild test -scheme MyApp -destination "platform=iOS Simulator,name=iPhone 16"'
npx wallstack check
```

Add `-workspace MyApp.xcworkspace` or `-project MyApp.xcodeproj` if needed. Use `--plugin` in place of `--copy-hooks` for an existing plugin install. Xcode-only projects need an explicit test command to enable the strict gate. Setup saves the command without running it. Keep secrets out of the command and ignore local build products in Git so the source snapshot stays stable.

Swift checks use file length and line patterns, including a suggested UI import restriction for clean domain or core folders. They cannot resolve a Swift module graph. Run XCTest or Swift Testing and verify the affected flow in Simulator or on a device.

## Other test runners

Pass a trusted, single-line shell command with `init --verify-cmd`. Repeating this option updates `verifyCommand` and turns on `strictEvidenceGate` while preserving other policy settings. Leave out `--force`. You can also edit those two fields directly.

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

## Local releases

The [maintainer guide](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md) covers release checks and direct npm publishing.
