---
name: handoff
description: Check the worktree, update task status and write a short verified handoff for a fresh Codex session or WallStack loop.
---

# Handoff — Prepare the next session

Invoke `$handoff` when context feels cluttered, after deep debugging, or between planning and implementation.

## Step 1: Stabilize Working Tree & Worktrees
1. Inspect `git status --short` and `git diff --stat`.
2. Strip temporary debug prints or scratch files; commit clean verified checkpoints on the feature branch (never commit broken state to `main`).
3. Update `.wallstack/changes/<slug>/tasks.json` statuses (`done` / `in_progress` / `pending`) honestly—mark `"done"` ONLY if verified green.
4. Run `wallstack trace` (if Codex rollouts exist) to check peak context usage (`>=40%`), short-poll waits, or unverified edits before resetting, and run `wallstack worktree audit` if multiple worktrees exist.

## Step 2: Write `.wallstack/handoff.md` (Strictly ≤50 Lines)
Overwrite `.wallstack/handoff.md` with **verified ground-truth facts only** (zero narrative fluff):

```markdown
# Handoff Packet
- **Branch / HEAD:** `<branch> @ <short-sha>`
- **Worktree:** `<path or main>`
- **Active Delta:** `.wallstack/changes/<slug>/delta.md` (or `none`)
- **Freeze Boundary:** `<allowedPaths or none>`
- **Completed (Verified Green):**
  - `<task/item — exact command & result>`
- **Failed Hypotheses (DO NOT REPEAT):**
  - `<assumption tested & exact observed falsification>`
- **Next Concrete Action:**
  - `<exact task ID, declared files, acceptance criteria, and verificationCommand>`
```

## Step 3: Present Clean Resume Options
Give the user the exact next action:
- **Interactive fresh Codex session:** *"Start a fresh Codex session and tell it: `Read .wallstack/handoff.md and continue.`"*
- **Automated Tier-3 outer loop:**
  ```bash
  wallstack loop .wallstack/changes/<slug>/tasks.json
  ```
- **Or check dashboard anytime:** `wallstack status`
