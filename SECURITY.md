# Security Policy

## Trust Boundaries

WallStack hooks (`guard-patch`, `guard-bash`, `post-edit-sensor`, `stop-evidence-gate`) are deterministic engineering guardrails, **not** an OS, container, or VM sandbox.

- **Untrusted repositories:** Always inspect `.codex/hooks.json`, `.wallstack/config.json`, `.wallstack/walls.json`, and task files before approving hooks in Codex (`/hooks`) or running `wallstack check`, `verify`, `loop`, or `bench`. Use an external sandbox or container when running agents or verification commands on untrusted code.
- **Local command execution:** `verifyCommand`, `--metric-cmd`, `--holdout-cmd`, and `postEditCommand` execute local shell commands. `postEditCommand` runs only in explicitly trusted project installations and is skipped by global and plugin hooks.
- **Scope of pre-write checks:** `guard-patch` inspects Codex `apply_patch` operations before writes hit disk. Edits made through other tools or shell commands are caught by `wallstack check` / `wallstack walls` and CI.

## Reporting a Vulnerability

Please report security issues privately via [GitHub Security Advisories](https://github.com/ramcharan10/WallStack/security/advisories/new) rather than opening a public issue.

Include:
- WallStack version (`wallstack --version`) and Codex CLI version (`codex --version`)
- Install mode (`npx` / `--copy-hooks`, global CLI, or plugin)
- Minimal reproduction steps and expected vs. actual behavior

Do not include private keys, credentials, or raw session rollouts in reports.
