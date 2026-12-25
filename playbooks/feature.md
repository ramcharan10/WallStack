# Playbook: Feature Development

- **Default Tier:** Tier 2 (or Tier 3 via `wallstack loop` if >5 atomic tasks)

## Steps
1. **Clarify Ambiguity (`$grill`):** If requirements, edge cases, or non-goals are fuzzy, ask 3–5 sharp questions before coding. Skip if spec is already unambiguous.
2. **Map Codebase (`explorer`):** Gather exact integration points, existing conventions, and test patterns.
3. **Propose Delta (`$delta`):** Create `.wallstack/changes/<slug>/delta.md` (What changes, Invariants, Non-goals) + `tasks.json` (atomic slices with immutable `acceptanceCriteria` & `verificationCommand`).
4. **Isolate Workspace:** Create a dedicated branch or `git worktree` (`git worktree add ../<repo>-<slug> -b feat/<slug>`).
5. **Execute Atomic Slices (`$tdd` / `worker`):** Lock types & invariants first, write failing test per slice, implement minimally, verify green.
6. **Independent Evaluation (`$review`):** Spawn fresh-context `evaluator` (Stage 1: Delta Compliance; Stage 2: Bugs, Security, Fake-Test Audit).
7. **Deslop (`$deslop`):** Remove dead helpers, single-caller wrappers, and AI comment bloat.
8. **Final Proof & Archive:** Run full verification commands, archive delta (`$delta archive`), and open an evidence-carrying PR.
9. **Compound (`$compound`):** Prevent a repeat with a boundary check or regression test.
