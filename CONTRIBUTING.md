# Contributing to WallStack

Reproduce a concrete failure, add a regression test and make the smallest change that fixes the observed behavior. Include a nearby valid operation in any test for a blocking rule. See the [evidence checklist](docs/contracts/evidence-contract.md).

## Local checks

Use Git, Node.js 22 or newer, the Codex CLI and Chrome or Chromium. The integration tests start local HTTP services, exercise real Codex project and plugin hooks with scripted responses, and drive a real browser. They create temporary homes and require no model credentials.

```sh
npm test
npm run validate
npm run audit
npm run doctor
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
