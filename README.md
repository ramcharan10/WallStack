# WallStack

WallStack gives OpenAI Codex feedback on proposed edits and checks the resulting code in Git. It runs on Node.js 20+ with **zero runtime npm dependencies**. The scanners, model checker, verification records and offline evaluation controls run without model calls.

## Install v2.2.0

Use Git, Node.js 20+ with npm, and Codex CLI 0.170 or newer.

```sh
npm install --global https://github.com/ramcharan10/WallStack/releases/download/v2.2.0/wallstack-2.2.0.tgz
wallstack --version
```

The [GitHub release](https://github.com/ramcharan10/WallStack/releases/tag/v2.2.0) includes the installable package, SHA-256 checksum and setup instructions.

**Upgrading a project from v2.1.0** — Save your work first. Run `wallstack init --configure-codex` at the original installation root to refresh the copied files. Inspect the diff and review the updated commands in `/hooks` inside Codex. Existing project settings and rules are preserved by default. For a plugin installation, see the [plugin instructions](docs/CODEX_SETUP.md#plugin-installation).

## Try it locally

From this checkout, run the demonstration in a disposable Git repository.

```sh
node bin/wallstack.mjs --help
npm run demo
```

A legacy screen imports the database directly. The demo records that existing dependency, blocks a second screen from doing the same thing, and points to the catalog service. It checks the corrected screen against real data, retires the old exception and tries to bring it back. Finally, it deletes the screen. The architecture is clean, but the feature test fails.

## Use it in a project

From your project root, run the CLI from this checkout or install a local tarball made with `npm pack`. The examples below assume the `wallstack` binary is on your PATH.

```sh
wallstack init --configure-codex
wallstack walls init
wallstack doctor
```

Review the installed scripts and trust the hooks with `/hooks` in Codex. Edit `.wallstack/walls.json` for your project and set `verifyCommand` in `.wallstack/config.json`. Review and commit the policy separately. See the [setup guide](docs/CODEX_SETUP.md) for installation options and the [field guide](docs/guide/README.md) for workflows.

## Start with one boundary

The [starter rules](templates/walls.template.json) cover imports, banned patterns and file lengths. For an existing project, run `wallstack walls` first. If a forbidden import is already in use, `wallstack walls baseline` proposes a reviewable list. Only a committed baseline can grant exceptions.

```sh
wallstack walls --json
wallstack walls --diff
wallstack verify
```

After removing a legacy dependency, run `wallstack walls prune` and commit the smaller list with the fix. In CI use `wallstack walls --base <trusted-commit>` with a fetched, reviewed revision. This prevents a candidate from granting itself an exception. See [how checks work](docs/METHODOLOGY.md).

## Commands

| Goal | Commands |
| --- | --- |
| Check the environment and instructions | `doctor`, `audit`, `status`, `validate` |
| Inspect changes | `walls`, `garden`, `blast-radius`, `trace` |
| Scope and verify tasks | `delta`, `freeze`, `unfreeze`, `verify`, `model-check` |
| Coordinate work | `worktree`, `loop`, `arena`, `intake`, `watch-pr` |
| Exercise a running browser | `browse` with Chrome and native WebSocket support |
| Replay fixes and compare conditions | `bench`, [offline controls and pilot](evals/README.md) |

Live runs use Codex and can consume tokens. Git workspaces separate changes. Run only trusted code and commands in an appropriate sandbox. A hook can miss edits made through another tool, so keep independent tests and a full scan in CI.

## Contribute

Read [CONTRIBUTING.md](CONTRIBUTING.md) for prerequisites and checks. WallStack is licensed under [MIT](LICENSE).
