# Playbook: Metric Hillclimbing Loop

- **Default Tier:** Tier 3

## Steps
1. **Lock Immutable Correctness + Metric Oracles:** Define BOTH a strict correctness `verificationCommand` (must exit `0`) AND a reproducible scalar `--metric-cmd` (e.g., latency ms, bundle bytes, eval pass score).
2. **Measure Baseline Variance (`$perf`):** Run `--metric-cmd` 3× before any edits so you know run-to-run noise vs. real signal.
3. **Create Bounded Tasks (`$delta`):** Propose `.wallstack/changes/<slug>/tasks.json` declaring exact mutable target files per optimization hypothesis.
4. **Run Automated Keep/Revert Loop (with Hidden Holdout Oracle):**
   Keep the independent check outside the worker prompt. Run it against the candidate after the visible tests pass.
   ```bash
   wallstack loop .wallstack/changes/<slug>/tasks.json \
     --metric-cmd "<scalar command>" \
     --metric-goal lower \
     --holdout-cmd "<hidden real-world verification command>" \
     --revert-on-regress \
     --max-consecutive-failures 2
   ```
   Visible-pass / holdout-fail iterations revert as `REVERTED_REWARD_HACK` in `.wallstack/loop-logs/ledger.md`.
5. **Audit the Ledger:** Inspect `.wallstack/loop-logs/ledger.md`, run `$deslop` + `$review` on the cumulative winning diff, and verify final gains cleanly.
