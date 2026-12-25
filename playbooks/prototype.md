# Playbook: Prototype & Design Spike

- **Default Tier:** Tier 1–2 (exploratory — spike code is throwaway!)

## Steps
1. **Name the Unknown Question:** State the single technical uncertainty that reading docs cannot settle (e.g., library edge case, API latency, Codex hook behavior).
2. **Isolate the Spike:** Create a temporary branch/worktree (`wallstack worktree create spike-<slug>`) or isolated `/tmp/` sandbox so spike hacks never contaminate main.
3. **Timebox & Compare 2–3 Options (or Run `$arena`):** Build the smallest runnable proof for each distinct approach—skip polish, focus strictly on testing the risky assumption.
4. **Run Concrete Measurements:** Capture exact pass/fail behavior, failure modes, and timings.
5. **Throw Away Spike Code Before Production Build:** Record the winning architecture decision in `$architect` or `$delta`, delete the spike worktree (`wallstack worktree prune`), and implement production code cleanly via `$tdd`.
