# Playbook: Active PR Babysit & Landing

- **Default Tier:** Tier 1 (branch already pushed / PR open)

## Steps
1. **Inspect Live PR State (`$babysit`):** Run `wallstack watch-pr [pr-number]` to list CI check status, mergeability, and unresolved review threads.
2. **Triage Red CI Checks:** Fetch exact failing logs (`gh run view <id> --log-failed`); distinguish branch regressions from unrelated base flakes.
3. **Audit Every Review Comment on Merit:**
   - Fix valid bugs, edge cases, and security catches with a regression test + minimal diff.
   - Politely push back on hallucinated or bloat-inducing bot nitpicks with exact `file:line` evidence.
4. **Re-Verify & Deslop:** Run `wallstack verify` fresh and `$deslop` any cleanup churn before pushing.
5. **Land Cleanly (`$ship`):** Confirm green CI + approved reviews + clean `delta archive`; never force-push shared branches or bypass hooks (`--no-verify`).
