# Preventing repeat defects

1. Make the invalid state difficult to express. Narrow an API or introduce a dependency boundary.
2. Check the boundary mechanically using a compiler, schema, hook or CI check. Include a legal example and a failing one.
3. Add a regression test for the behavior users need. Confirm the test detects the original defect.
4. Record a short project-specific instruction in `AGENTS.md` only if the rule cannot be checked and is hard to infer.

Before enabling a new rule, review existing findings, measure false blocks and run the affected tasks. Keep uncertain rules advisory. Use `wallstack audit` to check the local instruction budget.
