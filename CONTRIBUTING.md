# Contributing to WallStack

New contributors are welcome. Start with a [bug report or feature request](https://github.com/ramcharan10/WallStack/issues/new/choose), a small documentation fix or a failing example. Please follow the [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities through the [private security channel](SECURITY.md).

## Your first pull request

1. Fork WallStack, clone your fork and create a branch from the latest `main`.
2. Run `node bin/wallstack.mjs platform --demo` to see the rules in action. No dependency installation is needed.
3. For a bug, reproduce the failure and add a regression test. Include a nearby valid operation when testing a blocking rule. See the [evidence checklist](docs/contracts/evidence-contract.md).
4. Run the relevant checks below. Open a pull request against `ramcharan10/WallStack:main` and describe what changed, how you tested it and any checks you could not run. Redact private paths and credentials.

## Local checks

Use Git, Node.js 22 or newer, the Codex CLI and Chrome or Chromium. The integration tests start local HTTP services, exercise real Codex project and plugin hooks with scripted responses, and drive a real browser. They create temporary homes and require no model credentials.

Run `npm run ci:local` from a checkout to run the checks below with your installed tools. It validates the files in a temporary npm archive and prints the archive's SHA-512 integrity value. A failed check makes the command fail. It does not push, publish or start GitHub Actions.

To investigate a failed step, run its command individually.

```sh
npm test
npm run validate
npm run audit
npm run doctor
npm run status
npm run walls
npm run garden
npm run demo
npm pack --dry-run
```

## Repository layout

| Directory | Purpose |
| --- | --- |
| `bin/` and `lib/` | CLI entry points and reusable checks |
| `.codex/` | Standalone hooks, five agent roles and a configuration template |
| `.agents/` and `.codex-plugin/` | Skill discovery, marketplace and plugin manifests |
| `.wallstack/` | This project's verification configuration and wall policy |
| `templates/` and `playbooks/` | Starter files and ten task workflows |
| `docs/` | Setup, field guide and the short contracts installed with skills |
| `evals/` and `tests/` | Reproducible examples and regression suites |

Keep the two plugin manifests identical. Keep the runtime dependency-free and preserve the limits in [AGENTS.md](AGENTS.md). Test proposed skill changes against relevant tasks with [the benchmark runner](evals/README.md). Keep private notes, reports, traces and raw patches outside the package.

## Release preparation

Maintainers update the [changelog](CHANGELOG.md) and keep the version in `package.json`, both plugin manifests and `.agents/plugins/marketplace.json` in sync. Run `npm run release:local -- 3.1.0` to test this candidate in an isolated copy. Use the current version or its next patch. The command validates the archive, exercises a one-off npm install and the Codex marketplace, then runs the full suite. It leaves the checkout and tags unchanged.

Merging to `main` runs CI. For a hosted rehearsal, manually run the [Release workflow](.github/workflows/release.yml) on `main` with the dry run enabled. Publishing is a separate maintainer action. Pushing a matching release tag such as `v3.1.0` triggers npm trusted publishing and creates a GitHub release with the archive and checksum. Confirm the npm trusted publisher configuration before tagging.

For an explicitly authorized local publication, `--publish` runs the registry identity and version checks, uploads the tested archive and verifies the public integrity value. Choose one publishing route per version.
