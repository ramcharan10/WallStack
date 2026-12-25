# Playbook: Behavior-Preserving Refactor

- **Default Tier:** Tier 1–2

## Steps
1. **Lock Behavior First:** Verify existing test coverage on all entry points being touched. If coverage is missing, add characterization tests *before* moving a single line of code.
2. **Separate Structure from Behavior:** Keep refactoring and behavior changes in separate commits.
3. **Subtract First:** Delete dead branches, unused exports, stale feature flags, and pass-through wrappers before introducing new structure.
4. **Small Validated Steps:** Make atomic transformations, running the test suite after each step so regressions are immediately localizable.
5. **Simplify the control flow:** Flatten deep nesting, shrink mutable state, and verify the refactored code is strictly simpler to read than before.
6. **Independent Review (`$review`) & Verify:** Confirm zero behavioral drift, clean diff size, and green tests/typecheck.
