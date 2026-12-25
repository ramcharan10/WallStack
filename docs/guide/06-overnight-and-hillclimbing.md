# 6. Run bounded tasks safely

Review the task file and commands first. They run local code. Store the independent checks outside worker-editable files and restrict the worker's environment.

```sh
wallstack loop .wallstack/changes/catalog/tasks.json --dry-run
wallstack loop .wallstack/changes/catalog/tasks.json \
  --metric-cmd "node measure.mjs" --metric-goal lower \
  --holdout-cmd "node acceptance.mjs" --revert-on-regress \
  --max-iterations 3 --max-consecutive-failures 1
```

With `--revert-on-regress`, each attempt starts from committed HEAD. Include required source, policy and test fixtures in that commit. Ignored dependencies, uncommitted changes and local Git configuration are absent in disposable copies. The worker's patch must be nonempty and within scope. Verification, measurement and the additional check receive separate copies of the submitted patch. Inspect the generated commands before running them.

A winner is applied to the original checkout and committed with just the changed paths. A collision with local work stops the loop. A failed attempt is discarded with its private workspace. Without `--revert-on-regress` the worker edits the current checkout directly.

Inspect `.wallstack/loop-logs/ledger.md`. The historical code `REVERTED_REWARD_HACK` means the visible checks passed and the independent check failed. It makes no determination about intent. An unfinished run exits nonzero.

Use `$handoff` to summarize remaining work before changing sessions. Include task IDs, the last verified revision and unresolved risks.
