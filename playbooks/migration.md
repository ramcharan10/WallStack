# Playbook: Migration & Bulk Change

- **Default Tier:** Tier 2–3

## Steps
1. **Delta & Rollback Plan (`$delta`):** Document exact source state, target state, compatibility window, and rollback procedure in `.wallstack/changes/<slug>/delta.md`.
2. **Automate repetitive edits:** If touching >5 similar files or records, write a deterministic codemod/migration script instead of hand-editing repetitively.
3. **Dry-Run & Sample Audit:** Run the script in dry-run mode or on a small slice; inspect the generated diff carefully before scaling.
4. **Apply in Clean Phases:** Separate mechanical codemod commits from manual edge-case commits so reviewers can audit each cleanly.
5. **Equivalence & Safety Verification:** Verify old/new invariants, run full test & build suites, and test rollback or idempotency on a local environment.
6. **Clean Up Legacy Scaffolding:** Remove temporary compatibility shims once cutover is verified.
