---
name: tdd
description: Use test-driven development for behavior changes. Reproduce the missing behavior, make a focused fix and verify the result against the real implementation.
---

# TDD — Test the observable behavior

Choose a check that can tell a broken implementation from a correct one.

## Before the first production edit

> Run the test against the existing behavior and confirm that the expected assertion fails.

If you already wrote production code before writing a failing test, stash or revert the logic, write the failing test, watch it fail for the exact right reason, and then re-apply minimally.

## Phase 1: Red (Prove the Missing Behavior Fails)
1. Write the smallest automated test expressing the exact contract, boundary case, or bug reproduction.
2. **Execute the test and verify it fails for the expected reason** (assertion failure, not a syntax/import typo).
3. Test **real public behavior**, not private implementation internals. Never mock away the exact unit under test.

## Phase 2: Green (Minimal Diff Implementation)
1. Specify input types, output shapes and invariants.
2. Write the smallest change that makes the failing test pass. Keep helpers specific to the current requirement.
3. Re-run BOTH the new test AND the full affected test suite. Confirm exit code `0`.

## Phase 3: Tidy (Behavior-Preserving Cleanup)
1. After all tests pass, remove duplication and dead branches. Inline wrappers when that makes the behavior easier to follow.
2. Re-run the full suite after tidying. Never mix new behavior into a tidy pass.

## Failure Escalation
- If two fixes based on the same assumption fail, switch to `$debug` and check that assumption.

## Red Flags & Anti-Rationalization Table

| Rationalization | Why It Fails & What to Do Instead |
| :--- | :--- |
| "This code is too simple to test first." | Simple edits hide off-by-one and null-boundary bugs; writing a 10-line test takes 30 seconds. |
| "I'll write tests after I see the implementation working." | Tests written after implementation test *what you wrote*, not *what was required*, and rarely catch missing branches. |
| "Let me mock the database/parser so this unit test passes." | Mocking the core unit produces fake-green tests that break in production. Use a real temp dir, in-memory fixture, or pure function boundary. |
| "One unrelated test is flaky, let me add `.skip` temporarily." | Strictly prohibited (blocked by `guard-patch.mjs` / `post-edit-sensor.mjs`). Diagnose or isolate properly. |
| "I already ran tests before my last tiny tweak." | Stale output is invalid proof (`docs/contracts/evidence-contract.md`); re-run fresh after the final edit. |
