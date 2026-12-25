---
name: delta
description: brownfield change contract manager for Codex. Proposes scoped delta.md and immutable-criteria tasks.json under .wallstack/changes/<slug>/, enforces declared file inventories, and archives cleanly on ship.
---

# Delta — Brownfield Change Contracts

Use `$delta` for Tier-2 and Tier-3 changes to lock intent, file boundaries, and acceptance criteria without heavy greenfield PRD waterfall.

## Modes

### 1. Propose (`$delta propose <slug>`)
Scaffold via `wallstack delta init <slug>` (or create `.wallstack/changes/<slug>/` directly) with exactly two concise artifacts:
1. **`delta.md` (≤60 lines):**
   - **Intent:** What changes and why (≤3 lines).
   - **Affected Surfaces:** Exact files, modules, schemas, or APIs touched.
   - **Invariants:** Properties that must hold before, during, and after the change.
   - **Non-Goals:** Explicitly excluded scope.
   - **Verification Strategy:** Exact commands and live runtime checks required.
2. **`tasks.json`** (following `templates/tasks.template.json`):
   - Split work into atomic slices (`T1`, `T2`, ...) touching **1–4 declared files** each.
   - Every task MUST define:
     - `dependsOn`: optional array of prerequisite task IDs (enforced as a DAG by `wallstack loop`, which blocks/throws on unsatisfied or cyclic edges).
     - `files`: exact declared path inventory (enforced mechanically by `wallstack verify --tasks` and `wallstack loop`).
     - `acceptanceCriteria`: immutable testable assertions (never weaken during coding).
     - `verificationCommand`: executable command proving the slice passes.

### 2. Apply (`$delta apply <slug>`)
1. Isolate multi-file work in a dedicated worktree: `wallstack worktree create <slug>`.
2. Before editing each task, emit a **2-line Task Restatement** (task goal + `verificationCommand`).
3. Execute one `pending` task at a time via `$tdd` (or delegate to `worker` with `fork_turns: "none"` only when ≥5 units or truly parallel).
4. Run deterministic verification + file-inventory sensor before marking `"done"`:
   ```bash
   wallstack verify --tasks .wallstack/changes/<slug>/tasks.json --task-id <T#>
   ```
5. If an undeclared file was modified, either revert the stray churn or get explicit approval to update `tasks.json`.

### 3. Archive (`$delta archive <slug>`)
- Confirm every task is `"done"` and `$review` + `$deslop` + `$qa` passed.
- Run `wallstack delta archive <slug>` to move the folder into `.wallstack/archive/<YYYY-MM-DD>-<slug>/` so active context stays clutter-free.

## Anti-Rationalization Table

| Temptation | Required Discipline |
| :--- | :--- |
| "This test is tricky; let me edit `acceptanceCriteria` in `tasks.json`." | Forbidden. Acceptance criteria are immutable unless the user explicitly approves a scope change. |
| "I fixed a tiny unrelated bug in another file too." | File-inventory drift breaks reviewability; revert or separate into its own task. |
| "Let me leave completed deltas in `.wallstack/changes/`." | Stale deltas pollute `SessionStart` context; always archive on ship. |
