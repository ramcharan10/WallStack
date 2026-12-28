# AGENTS.md

<!-- WallStack Budget: Keep <= 40 lines.
     Include ONLY non-inferable commands, hard invariants, and frozen paths. -->

## Commands
- Install: `<e.g. npm ci>`
- Test: `<e.g. npm test>`
- Check walls + tests: `wallstack check`
- Build: `<e.g. npm run build>`

## Hard Invariants
- Never bypass hooks (`--no-verify`) or skip failing tests (`.skip`, `xit`).
- Every code change requires fresh verification output (`wallstack check` / `wallstack verify`) after the final edit.
- Keep diffs minimal; delete dead paths instead of adding fallback layers.
- Keep routine tests free of interactive approval prompts for unattended `codex exec` runs.

## Hard Gotchas (Non-Inferable Only)
- `<Add only repo-specific traps Codex cannot infer from reading code or tests>`

## Frozen / Off-Limits Paths
- `<e.g. db/migrations/applied/ — never modify historical migrations>`

## Active Work
- Active deltas live under `.wallstack/changes/<slug>/` (`delta.md`, `tasks.json`).
- Start complex work with `$wallstack` (or call `$grill`, `$review`, `$qa`, `$ship` directly).
