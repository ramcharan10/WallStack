# AGENTS.md

## Commands
- Full local CI: `npm run ci:local`
- Test: `npm test`
- Validate schemas & anti-bloat budgets: `npm run validate`
- Audit harness readiness: `npm run audit`
- Doctor environment: `npm run doctor`
- Status dashboard: `npm run status`

## Hard Invariants
- Zero external runtime dependencies in `package.json` (Node.js `>= 20` stdlib only).
- `AGENTS.md` and `templates/AGENTS.template.md` must stay `<= 40` lines.
- Every `.agents/skills/*/SKILL.md` must stay `<= 160` lines (16 skills total).
- Every `playbooks/*.md` must stay `<= 90` lines (10 playbooks total).
- Exactly 5 bounded Codex agents in `.codex/agents/*.toml` (`explorer`, `architect`, `worker`, `evaluator`, `security-auditor`).
- Never bypass hooks (`--no-verify`) or skip assertions (`.skip`, `xit`).

## Hard Gotchas
- `plugin.json` and `.codex-plugin/plugin.json` must remain byte-for-byte in sync.
- `.codex/hooks.json` must wrap all events under a top-level `"hooks"` key (Codex 0.170 skips the entire file on unknown top-level keys).
- Always spawn isolated Codex V2 subagents with `fork_turns: "none"`; workers must never spawn child reviewers.
