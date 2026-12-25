# 8. Diagnose common failures

| Symptom | Check |
| --- | --- |
| Codex ignores a hook | Inspect `/hooks`, permissions and the top-level `hooks` object. Check that only one installation supplies the handler. |
| Commands work in the shell but fail in the worker | Verify the working directory, sandbox, executable path and committed dependencies. |
| An old import now fails | Check rule ID, importer path and dependency against the approved baseline and the trusted base commit. |
| A corrected patch still fails | Inspect the entire proposed file. Another line can still violate a rule. |
| Stop asks for verification again | Compare the configured command to the last record and inspect staged and untracked edits. |
| A trace is unknown | Supply the explicit JSONL file for this project. Check parse errors and whether a successful test was recorded. |
| The model search is inconclusive | Increase the state budget or simplify the state space. |
| The benchmark rejects its controls | Run the expected failing assertion on the base and the passing case on the reference. Inspect missing tools or setup errors. |
| Browser QA cannot start | Check Chrome availability, native WebSocket support and access to loopback ports. |

For a reproducible hook problem, capture the client version, install type, rule ID, decision, sanitized remediation and resulting file state. Keep private rollouts local.
