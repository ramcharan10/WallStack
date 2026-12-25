# Set up WallStack for Codex

Use the CLI with Git and Node.js 20 or newer. Live hooks require Codex CLI 0.170 or newer. For browser QA, use Node.js 22+ and Chrome or Chromium. Install the CLI from a local checkout with `npm pack` followed by `npm install -g /path/to/the-generated.tgz`, or invoke `node /path/to/WallStack/bin/wallstack.mjs` directly.

## Project installation

From the root of a trusted project, run the following commands.

```sh
wallstack init --configure-codex
wallstack walls init
wallstack doctor
```

Inspect the diff before committing. The installer copies the skills, agents, hook scripts, playbooks and short contracts. It preserves the existing `AGENTS.md` and configuration by default. It refreshes managed scripts, upgrades recognized WallStack commands in place and appends missing handlers after existing hooks. Review changed commands in `/hooks` even when their positions stay the same. Use `--with-workflow` for a workflow starter. Review any use of `--force` first.

Project setup adds `.wallstack/.gitignore` for local verification records, private benchmark files, browser state and other run outputs. Commit this file with shared policies and active changes. If you already have one, compare it with the [default exclusions](../templates/wallstack.gitignore). Even `--force` preserves your existing ignore rules. Git continues tracking files that were already committed.

### Working in a package directory

You can launch Codex from `packages/app`. The hooks read policy, freezes and evidence from the Git root. Outside Git they look for the closest ancestor with `.wallstack/`. Verification needs a Git snapshot.

From a subdirectory, `wallstack verify`, `status`, `doctor`, `walls`, `blast-radius`, `freeze` and `unfreeze` default to the enclosing project. The verification command runs at its root. Relative edit targets, freeze arguments and the path to `--tasks` resolve from your current directory.

```sh
cd packages/app
wallstack freeze src
wallstack freeze --status
wallstack verify
wallstack unfreeze
```

The example restricts supported edits to `packages/app/src`. The Bash guard recognizes common commands and literal paths including quotes and escaped spaces. Shell expansion and arbitrary programs can change other files. Review the diff before committing.

Install once at the Git root for shared policy. If a package needs its own installation, `wallstack init` inside that package binds its commands to its own scripts using a checkout-relative path. A separate parent installation can still apply its own rules. Review both layers with `/hooks` and check the stored paths after moving a package.

## Plugin installation

As an alternative, register a local checkout with Codex.

```sh
codex plugin marketplace add /path/to/WallStack
codex plugin add wallstack@wallstack-marketplace
```

The plugin provides skills and hooks. Keep the separate CLI available for commands and use `wallstack walls init` in the target project. Avoid installing the same hooks twice. For plugin use ensure the following features are enabled in your Codex configuration.

```toml
[features]
hooks = true
plugin_hooks = true
```

## Review and enable hooks

Open Codex in the project, review project trust and inspect `/hooks`. Approve only commands you have checked. Review changes to trusted handlers after upgrades. The static doctor checks configuration, while `node --test tests/codex-real-hooks.test.mjs` in this checkout exercises the installed client with a local response service.

| Event | Handler | What to check |
| --- | --- | --- |
| SessionStart | `session-context` | Active changes, freeze state and last verification |
| UserPromptSubmit | `prompt-router` | Short routing hints |
| PreToolUse on Bash | `guard-bash` | Command safety checks and restricted paths |
| PreToolUse on apply_patch | `guard-patch` | Proposed file contents, wall rules and restricted paths |
| PostToolUse | `post-edit-sensor` | Optional project checks |
| Stop | `stop-evidence-gate` | Verification evidence for dirty files |

## Configuration

Review the [starter settings](../templates/wallstack-config.json). Set `verifyCommand` to your actual regression command. Enable `strictEvidenceGate` to block an unverified stop, `strictAntiSkip` to check added test lines and `frozenPaths` to protect project paths on supported tool calls. Only a project installation runs `postEditCommand`, from the project root with the runner’s permissions. Review it before trusting the project and keep it fast. Plugin and global hooks still scan edits, but skip that shell command. Global installs bind hook scripts to the installation directory. If you move it, review the paths in `.codex/hooks.json` before enabling hooks.

An absent `.wallstack/config.json` uses defaults, including `npm test`. Invalid settings stop `doctor`, `verify`, `status`, the post-edit command and the first Stop check. Correct the reported field before rerunning. A passing `wallstack verify --cmd` only counts as fresh evidence when the command matches the configured command and the Git snapshot still matches.

When moving an existing installation to WallStack, transfer project settings and policies into `.wallstack/`, update workflows and CLI calls, and remove superseded hook entries after review. Trust the final configuration in Codex.
