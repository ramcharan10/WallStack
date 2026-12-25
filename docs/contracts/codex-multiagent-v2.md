# Delegation

Handle small changes directly. Consider parallel work for independent tasks with disjoint file ownership. The five-task threshold is a local default. Measure the effect on your workload.

- Start each role with `fork_turns: "none"`. Specify a model and reasoning effort together when overriding defaults.
- Give workers a scoped goal, files, a failure to reproduce, and an exact verification command. Use a separate checkout for each writer.
- Only the controller dispatches review. Workers report their evidence and remaining risks directly.
- Use completion notifications. When idle, wait for 300000 ms or longer. Resume the original worker with `followup_task` for corrections.
- Review the integrated diff and rerun checks after resolving conflicts.
