# Set up WallStack for Codex

Use the CLI with Git and Node.js 20 or newer. Live hooks require Codex CLI 0.170 or newer. For browser QA, use Node.js 22+ and Chrome or Chromium. Install the CLI from a local checkout with `npm pack` followed by `npm install -g /path/to/the-generated.tgz`, or invoke `node /path/to/WallStack/bin/wallstack.mjs` directly.

## Project installation

From the root of a trusted project, run the following commands.

```sh
wallstack init --configure-codex
wallstack walls init
wallstack doctor
```

Inspect the diff before committing. The installer copies the skills, agents, hook scripts, playbooks and short contracts. It preserves the existing `AGENTS.md` and configuration by default. It refreshes managed scripts and appends missing handlers after existing hooks. Use `--with-workflow` for a workflow starter. Review any use of `--force` first.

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

Review the [starter settings](../templates/wallstack-config.json). Set `verifyCommand` to your actual regression command. Enable `strictEvidenceGate` to block an unverified stop, `strictAntiSkip` to check added test lines and `frozenPaths` to protect project paths on supported tool calls. Keep `postEditCommand` fast. Scripts execute with the permissions of the runner.

When moving an existing installation to WallStack, transfer project settings and policies into `.wallstack/`, update workflows and CLI calls, and remove superseded hook entries after review. Trust the final configuration in Codex.
