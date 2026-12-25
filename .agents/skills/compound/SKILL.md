---
name: compound
description: Turn a recurring defect into a focused WallStack rule, automated check or regression test. Use after a fix reveals a gap in project checks.
---

# Prevent a repeat defect

Use this skill when a bug, review finding or incident exposed a missing check. For routine work with no new finding, stop here.

1. Describe up to three failure cases. For each one, explain the cause and why existing checks missed it.
2. Reproduce the failure and choose a similar valid case. Keep both examples.
3. Choose the simplest reliable prevention from `docs/contracts/preventing-defects.md`.
   - For an invalid dependency or API, narrow the interface or add a rule to `.wallstack/walls.json`. Check both the proposed patch and the final tree.
   - For a structural constraint, use a type, schema, linter, hook or CI check.
   - For a behavioral regression, write a test against the affected entry point.
   - If an essential project fact cannot be checked or inferred, add one instruction of at most 15 words under `## Hard Gotchas` in `AGENTS.md`. Keep the file within 40 lines.
4. Confirm the new check rejects the failure and accepts the valid case. Run `wallstack audit` and `wallstack verify`. Report the changed files and observed results.

Skill changes require human review. Keep each skill within 160 lines and compare changes with a validated task suite using `wallstack bench`. See `evals/README.md`.
