# Engineering principles

1. Make the requirement observable. Pair a failing example with a nearby valid example.
2. Enforce simple boundaries in code. Keep the repair specific enough to act on.
3. Verify product behavior independently of architecture. A green scan cannot establish that a feature works.
4. Preserve the developer's work. Scope changes, isolate attempts and inspect every file before committing.
5. Report uncertainty. Keep missing evidence distinct from failed behavior.
6. Measure an automation against the same tasks, budgets and independent checks before expanding its role.

See [preventing repeat defects](contracts/preventing-defects.md), [verification evidence](contracts/evidence-contract.md) and [delegation](contracts/codex-multiagent-v2.md).
