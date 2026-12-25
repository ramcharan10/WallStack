# 2. Choose how much planning to use

Start with the outcome and how you will recognize it. Choose the smallest workflow that covers the risk.

| Tier | Example | Typical path |
| --- | --- | --- |
| 0 | Typo | Edit and inspect the output |
| 1 | Reproducible bug | `$debug`, `$tdd` and the affected suite |
| 2 | Feature with a new boundary | `$grill`, `$architect`, `$delta`, implementation, `$review` and `$qa` |
| 3 | Batch migration | Rehearse one change, define dependencies, then run bounded tasks with verification |

Use `$wallstack` when the scope is unclear. Invoke the relevant skill directly when you already know the task. Heavy skills with `allow_implicit_invocation: false` require explicit selection.

Delegate independent units when parallelism justifies coordination. Keep one writer per file and use [isolated roles](../contracts/codex-multiagent-v2.md). Recheck the combined result after integration.
