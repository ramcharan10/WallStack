---
name: ship
description: Evidence-carrying PR and release gate for OpenAI Codex. Verifies clean git/worktree hygiene, runs final verification + file-inventory check, archives completed deltas, and drafts a crisp <=40-line structured PR description.
---

# Ship — Evidence-Carrying PR & Release Gate

Invoke `$ship` when a branch is implemented, reviewed (`$review`), and cleaned (`$deslop`) and ready to land.

## Pre-Flight Gate (All Must Pass Before Opening/Updating PR)

1. **Git & Branch Hygiene:**
   - Confirm you are NOT committing directly to `main`/`master` unless explicitly instructed.
   - Inspect `git status --short` and `git diff --stat`: zero untracked scratch files, debug logs, or secrets.
2. **Fresh Verification + File Inventory:**
   - Run `wallstack verify` (passing `--tasks .wallstack/changes/<slug>/tasks.json` when an active delta exists).
   - Confirm exit code `0` *after* the final edit—never ship on stale test runs.
3. **Independent Evaluation & Deslop Confirmed:**
   - For Tier-2/3 changes, verify `$review` (`evaluator` Verdict: `PASS`), `$security` (if touching trust boundaries), and `$deslop` ran on the final code.
4. **Archive Completed Delta:**
   - If all tasks in `.wallstack/changes/<slug>/tasks.json` are `"done"`, run `wallstack delta archive <slug>` so active delta state stays zero-clutter.
5. **Commit Craft:**
   - Use clean Conventional Commit subjects (`feat(scope): ...`, `fix(scope): ...`, `refactor(scope): ...`). Never pass `--no-verify`.

## Evidence-Carrying PR Body Contract (Strictly ≤40 Lines)

Omit empty sections and link to long logs or tables.

```markdown
## Why
<1-3 lines stating the user/system problem and goal>

## What changed
- <Concrete behavioral/structural change>

## Scope
- <Files/modules touched + explicit non-goals>

## Tradeoffs
- <Key design decision & rejected alternative>

## Blast Radius
- <Affected callers/surfaces & rollback path>

## Verification
- `<exact command>` -> `<pass count / exit 0 / observed runtime proof>`
```

Open PRs ready for review (never half-baked drafts unless explicitly requested). Follow up with `$babysit` if monitoring CI and review threads.
