# 7. Evaluate a rule or skill

Start with a failure that should be prevented. Follow the [prevention checklist](../contracts/preventing-defects.md). If a wall is appropriate, test a permitted neighbor, a prohibited edge and a legacy exception. Record both the remediation and the resulting behavior.

```sh
wallstack bench --from-pr 5 --out suite.json
wallstack bench suite.json --dry-run
wallstack bench suite.json --validate-only
```

The scaffold uses Git history. Review every task, pin a broken base and a fixed revision, identify hidden tests and choose a specific assertion marker. Confirm the unchanged base fails for the intended reason. Supply a separate task-specific suite when comparing a skill.

Use the [paired pilot](../../evals/README.md) to separate the effect of written guidance from immediate feedback. Check both functional and structural outcomes, including the second change. Keep a rule advisory when evidence, cost or review is incomplete.
