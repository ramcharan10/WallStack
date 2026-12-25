# 5. Check the artifact and review the diff

Run the behavior check and exercise the user-facing operation. Use the [evidence checklist](../contracts/evidence-contract.md) to select a CLI, API, browser or migration check.

```sh
wallstack verify --tasks .wallstack/changes/catalog/tasks.json
wallstack status
wallstack trace path/to/rollout.jsonl
```

The inventory check compares dirty paths to declared files or directories. Use `--task-id` to narrow the check. Changes to tracked, staged or untracked file contents invalidate prior evidence. Ignored build outputs are outside the snapshot.

Ask a fresh reviewer to inspect the requirements and diff together. Check input validation, partial failures, teardown, compatibility and whether the assertions can detect a real failure. Reproduce consequential findings, fix them and rerun verification.

Archive completed tasks with `wallstack delta archive catalog`. Include the user-visible change, exact checks, remaining limitations and a recovery plan in the pull request. Use `wallstack watch-pr` to inspect CI and review status.
