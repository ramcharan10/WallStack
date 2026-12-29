# What the checks establish

## Patch and repository checks

The patch hook reads `tool_input.command`, projects add, update, move and delete operations, and inspects the proposed files. It rejects malformed patches it cannot project. The repository scanner and hook share the same rules. A denial includes the rule identifier and remediation. The final scan also sees changes made outside the patch tool.

| Rule | Patch | Final scan | Reviewed baseline |
| --- | --- | --- | --- |
| Forbidden import | Resulting imports | Supported source files | Rule, source path and dependency |
| Forbidden pattern | Resulting lines | Matching files | Never |
| Maximum lines | Resulting file length | Matching files | Never |

The JavaScript and TypeScript scanner reads literal imports, re-exports, dynamic imports and direct `require()` calls across lines. Diagnostics point to the start of the statement or call. Comments and quoted examples do not create edges. Python, Go and Rust use line patterns. For Swift, use `forbidden-pattern` or `max-lines` rules. The `forbidden-import` scanner does not resolve Swift modules. Swift line patterns can match comments or multiline strings.

The scanner is lexical. Complex JSX, ambiguous regular expressions, escaped paths, computed specifiers, shadowed identifiers and aliases can need a project-specific check. `blast-radius` records unresolved edges. Its test associations are hypotheses. Verify behavior with the actual test runner.

## Adopting a boundary

1. Commit the reviewed `.wallstack/walls.json`. With no reviewed baseline, violations fail the scan.
2. Run `wallstack walls baseline` once. Inspect `.wallstack/walls-baseline.json` and commit only the dependencies you accept. A local addition cannot grant a new exception.
3. Run `wallstack walls --json`. Moving an existing import down a line preserves its identity. A different importer or dependency becomes an introduced violation.
4. Delete the old edge, run `wallstack walls prune` and review the reduced list. Once removed from the trusted tree the dependency cannot use a stale entry to return.
5. Use a separate trusted base for pull requests. Fetch the base commit and run `wallstack walls --base "$BASE_SHA"` with the trusted checker. Review changes to rules and the checker itself separately.

## Evidence limits

- `verify` compares snapshots before and after the command. It hashes the index, dirty file contents, untracked files visible to Git and project policy. An unavailable snapshot or a changed tree fails verification. The marker itself is excluded. A one-off `--cmd` cannot satisfy a different configured command.
- `trace` reports observations from a specific rollout. A recognizable successful test command must follow the last observed edit. The reader accepts simple commands such as `npm test` and `node --test tests/unit.mjs` directly or inside one shell wrapper. Any later failed or incomplete command clears the pass until another recognized check succeeds. This includes commands such as searches that return a nonzero exit code for no matches. Successful searches and diffs leave the result intact. Complex shell syntax, ambiguous escapes and unfamiliar flags do not count as verification. Missing, malformed or unrecognized evidence is unknown. A clean trace alone cannot prove correctness.
- `model-check` explores a finite state graph breadth first. Reaching a bound with unexplored states yields `INCONCLUSIVE` and a nonzero exit. An observed counterexample is still evidence. Use `--expect-fail` to exercise a known broken model.
- `arena` ranks only candidates that pass mandatory checks for the winner. It still presents the other candidates for inspection.
- `bench` evaluates behavior and structure independently. See the [evaluation protocol](../evals/README.md) for controls, costs and review.

Run `npm run demo` in a checkout for an offline demonstration. For each of three starter rules it checks a known violation and a legal edit against the live hook code. The two observations per rule are a smoke test. Their latency is too small a sample for a performance claim.
