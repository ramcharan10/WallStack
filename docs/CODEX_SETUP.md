# Set up WallStack for Codex

Use WallStack with Git, Node.js 20+, and OpenAI Codex CLI 0.170+. Browser QA (`wallstack browse`) uses Node.js 22+ and Chrome or Chromium.

This guide covers 3.1.0. Check `npx wallstack@latest --version` first. For platform detection or the pre-push hook on an older npm release, [try the CLI from source](../README.md#try-the-platform-checks-from-source).

## 1. One project with npm

Run this in the root of a trusted Git project.

```sh
npx wallstack@latest init --copy-hooks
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
- Detects Android, Swift and Xcode projects, web packages and other runners including Python, Go and Rust. Preview the proposed command with `wallstack platform`. Review `.wallstack/config.json` before running it.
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

## Android

Run `wallstack platform --demo --platform android` for a before-and-after example. Run `wallstack platform` at the Gradle root to inspect your own project. Use `$wallstack android` in Codex.

Setup recognizes Android Gradle plugins or a main manifest. It proposes `./gradlew test` (Windows `gradlew.bat test`) when the wrapper and local test sources are present. Missing wrappers and instrumentation-only projects need a command you choose. Check the actual test count in Gradle's report. A successful task can still report `NO-SOURCE`.

```sh
wallstack init
wallstack check
```

For a specific module and variant, use its actual task, for example `wallstack init --verify-cmd "./gradlew :app:testDebugUnitTest :app:lintDebug"`. To run instrumented tests, connect a device or start an emulator and run `./gradlew connectedAndroidTest`. See [Android's testing commands](https://developer.android.com/studio/test/command-line).

## Web apps

Try `$wallstack web` in Codex. Check the detected package manager and script. WallStack considers `test:ci`, `test`, `test:unit` and `test:run` in order. It recognizes common watch flags and adds one-shot arguments to simple Vitest and React Scripts commands. Review wrapper scripts and use a noninteractive command that exits after one run.

```sh
npx wallstack init --copy-hooks --verify-cmd "npm run test:ci"
```

After editing, run `npx wallstack check`. Use the browser to verify the affected user journey, including small screens and error states. Test server-side authorization and data rules separately.

## iOS apps and Swift packages

Try `$wallstack ios` in Codex. Host-compatible Swift packages with tests use `swift test`. For an Xcode app, setup looks for a unique shared scheme with tests or a test plan. On macOS it can select an available iOS simulator by name. Review the result against `xcodebuild -list` and `xcrun simctl list devices available`. Choose the actual scheme and simulator when detection is ambiguous.

```sh
npx wallstack platform --scheme MyApp --simulator "iPhone 16"
npx wallstack init --copy-hooks --scheme MyApp --simulator "iPhone 16"
npx wallstack check
```

Setup prefers a workspace that references the project. For private schemes, unusual names or a specific destination, use `--verify-cmd` with your trusted `xcodebuild test` command. Use `--plugin` for an existing plugin install. Setup saves the command without running it. Ignore build products in Git so the snapshot stays stable.

Swift scans read module names from import declarations. Run XCTest or Swift Testing and verify the affected flow in Simulator or on a device. See the [platform guide](guide/09-platforms.md) for mixed projects and custom boundaries.

## Other test runners

Pass a trusted, single-line shell command with `init --verify-cmd`. Repeating this option updates `verifyCommand` and turns on `strictEvidenceGate` while preserving other policy settings. Leave out `--force`. For tracked configurations, review and land the change on the trusted branch before relying on it. Use `wallstack verify --cmd "<command>"` to try a command locally.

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
| PostToolUse | `post-edit-sensor` | Reports suspected secrets and skipped tests after edits and runs an optional local `postEditCommand` |
| Stop | `stop-evidence-gate` | Wall scan and Git-snapshot verification for changes since the review base, including local commits (skips pure Markdown/doc edits) |

## Configuration

Review `.wallstack/config.json` ([starter template](../templates/wallstack-config.json)):
- `verifyCommand` — your real regression command (auto-detected by `init`).
- `strictEvidenceGate` — blocks unverified completion when code files changed (`true` by default when `init` detects a test runner).
- `ignoreDocOnlyChanges` — `true` by default so pure Markdown/README edits do not trigger test gates.
- `strictAntiSkip` — `true` by default to block newly added `.skip`/`.only`/`xit` lines in test files.
- `frozenPaths` — permanent off-limits paths blocked on Bash and `apply_patch`.
- `trustedBase` — reviewed branch such as `origin/main`. Patch, Stop, walls, check, verify and garden use its merge-base. An unresolvable value blocks. The default uses the upstream, then `origin/HEAD`, `origin/main`, `origin/master` and finally `HEAD`. `--review-base` explicitly requests the default. `--base <ref>` selects that exact revision. A full scan covers the project. Stop and `--diff` cover changed paths.
- `postEditCommand` — optional fast shell check executed **only** in explicitly trusted project installations (skipped by global and plugin hooks).

### Reviewing policy changes

The guards reserve configuration, freeze state, wall rules, baselines, verification records and copied hooks for separate review. Manage them from a trusted terminal. During a freeze, working notes in `.wallstack/changes/` and `.wallstack/handoff.md` remain writable unless permanently frozen.

WallStack reads tracked settings from the automatically selected merge-base first, then from `HEAD` during adoption. A configured `trustedBase` can direct it to a separate reviewed branch. If neither revision has settings, inspect the local configuration before enabling hooks. The project test runner and scripts it loads must also be trusted.

### Checking outgoing commits

Run `wallstack init --pre-push` to install or upgrade the Git hook. Custom hooks are preserved. If you manage a shared `core.hooksPath`, integrate `wallstack pre-push . "$1"` yourself and forward Git's original stdin to each check.

The hook checks each incoming ref update from Git, ignoring deletions. It uses the previous remote tip or the source branch's upstream for a new destination, then the remote defaults. A clean checkout matching the outgoing commit can run in place. Other commits run in temporary detached worktrees. Ignored dependencies and build products are absent there. If a test requires those local files, check out the outgoing commit with a clean working tree and prepare its dependencies before pushing.

## Local releases

The [maintainer guide](https://github.com/ramcharan10/WallStack/blob/main/CONTRIBUTING.md) covers release checks and direct npm publishing.
