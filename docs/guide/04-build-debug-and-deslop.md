# 4. Build and debug

For a regression, record the input, expected behavior, observed failure and exact command. Run the test before editing production code. A missing module or broken fixture can make a test fail without reproducing the defect.

Change the smallest relevant unit, then run the same test and the surrounding suite. If two attempts fail in the same way, revisit the assumption that selected the target. Inspect the caller and the actual runtime data.

```sh
wallstack blast-radius --json
wallstack garden --diff
wallstack walls
```

Check reverse importers and unresolved dependencies. Look for new suppressions and stale paths. Remove any temporary diagnostic code. Avoid unrelated cleanup.

For a bounded state machine, use `wallstack model-check init` and edit the generated model. Test a deliberate invariant failure with `--expect-fail`. Increase `--max-states` or narrow the model if the result is inconclusive.
