# 3. Specify a change and compare designs

For an existing codebase, describe what changes and what stays stable. Define at least one observable failure before choosing a design.

```sh
wallstack delta init catalog
wallstack delta list
wallstack loop .wallstack/changes/catalog/tasks.json --dry-run
```

Edit the generated `delta.md` and `tasks.json`. Give each task an ID, owned files or directories, acceptance criteria, a verification command and any `dependsOn` IDs. Keep tests and policies outside an optimization worker's scope.

For competing implementations, start a separate arena.

```sh
wallstack arena init catalog --brief "Display inventory through the catalog service" --candidates 2 --verify-cmd "npm test"
wallstack arena score catalog
```

Make candidate edits in the generated worktrees before scoring. Collect independent judgments using both packet orders. A failed mandatory check disqualifies a candidate. If all candidates fail, the CLI reports no winner and exits nonzero. Inspect and save the selected diff before `wallstack arena cleanup catalog` removes the worktrees.
