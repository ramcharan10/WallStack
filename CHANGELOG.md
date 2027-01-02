# Changelog

## 3.1.1

- Added the WallStack logo to the GitHub and npm README. No runtime changes.

## 3.1.0 (2027-01-01)

Changes since [v3.0.0](https://github.com/ramcharan10/WallStack/releases/tag/v3.0.0) include the setup fixes prepared for 3.0.1.

### Added

- Preview Android, iOS, Swift and web projects with `wallstack platform`. Use `--demo` to compare blocked and allowed imports without touching project files.
- Inspect proposed rules and test commands for each project in a mixed repository. Ask the WallStack skill for [platform-specific guidance](docs/guide/09-platforms.md).
- Opt into `wallstack init --pre-push` to check outgoing commits in isolated worktrees.

### Changed

- Pull requests to WallStack require local CI. GitHub Actions run only when a maintainer starts them.
- One-off npm setup copies hook scripts so the project can run them after npm exits. Setup preserves existing files by default.
- Stop, verification and architecture checks use the reviewed configuration and consider local commits since the review base. Tests must match the current Git snapshot and configured command.
- Patch and shell checks handle more path variants, native imports and test shortcuts. Release checks inspect the packaged files and exercise an offline installation.

### Upgrading

Review your existing policy, test command and copied hooks before adopting new defaults. A normal reinstall preserves existing files. See the [setup guide](docs/CODEX_SETUP.md) for installation modes and the [verification limits](docs/METHODOLOGY.md) for what a passing check covers.

## 3.0.0

Introduced one-step setup, automatic discovery of project rules and verification for code changes. See the [GitHub release](https://github.com/ramcharan10/WallStack/releases/tag/v3.0.0).
