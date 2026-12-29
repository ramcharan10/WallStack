# Contributing to WallStack

Reproduce a concrete failure, add a regression test and make the smallest change that fixes the observed behavior. Include a nearby valid operation in any test for a blocking rule. See the [evidence checklist](docs/contracts/evidence-contract.md).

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

## Local release

Run `npm run release:local -- 3.0.1` to test the next patch in an isolated copy. Use a machine that permits HTTP on the loopback interface. The command checks the source, aligns all four version fields in the copy, validates the archive, exercises a one-off npm install and the Codex marketplace, then runs the full suite. The original checkout and Git tags stay unchanged.

For an npm release, append `--publish`. This reruns the checks, verifies the single npm owner and publisher contact across registry records, refuses an existing version, publishes the tested archive directly, and compares the resulting registry integrity value. No Git push or hosted workflow is involved. Synchronize the four source manifests when recording the release in Git.
