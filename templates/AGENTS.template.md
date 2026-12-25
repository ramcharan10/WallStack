# AGENTS.md

<!-- WallStack Budget: Keep <= 40 lines.
     Include ONLY non-inferable commands, hard invariants, and frozen paths. -->

## Commands
- Install: `<e.g. npm ci>`
- Test: `<e.g. npm test>`
- Typecheck / Lint: `<e.g. npm run typecheck && npm run lint>`
- Build: `<e.g. npm run build>`

## Hard Invariants
- Never bypass hooks (`--no-verify`) or skip failing tests (`.skip`, `xit`).
- Every non-trivial fix requires fresh runtime test output after the final edit.
- Keep diffs minimal; delete dead paths instead of adding fallback layers.
- Do not add "always ask user before running tests" rules here if using unattended `codex exec`.

## Hard Gotchas (Non-Inferable Only)
- `<Add only repo-specific traps Codex cannot infer from reading code or tests>`

## Frozen / Off-Limits Paths
- `<e.g. db/migrations/applied/ — never modify historical migrations>`

## Active Work
- Active deltas live under `.wallstack/changes/<slug>/` (`delta.md`, `tasks.json`).
- Invoke opt-in skills on demand (`$wallstack`, `$grill`, `$architect`, `$arena`, `$delta`, `$tdd`, `$debug`, `$review`, `$security`, `$deslop`, `$qa`, `$perf`, `$ship`, `$babysit`, `$handoff`, `$compound`).
