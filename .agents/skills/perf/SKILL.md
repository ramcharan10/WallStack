---
name: perf
description: Profile an application, measure a reproducible baseline and verify whether a focused change improves performance without breaking behavior.
---

# Perf — Measure performance changes

Invoke `$perf` before making any performance, latency, throughput, memory, or token-cost optimization. **No reproducible baseline = no optimization edits.**

## Phase 1: Establish a Clean Baseline
1. Write or select a deterministic benchmark command outputting a clear scalar metric (e.g., `p95_ms`, `ops_per_sec`, `alloc_mb`, `tokens`).
2. Run the baseline **at least 3 times** to measure variance/spread before touching any code.
3. Record environment factors (CPU load, cold vs. warm cache, dataset size, Node/runtime version).

## Phase 2: Profile the Real Hot Path
1. Capture profiler or trace output (`node --cpu-prof`, flamegraph, `EXPLAIN ANALYZE`, timing spans) proving *where* time or memory actually goes.
2. Never optimize cold paths on intuition.

## Check that the measurements are comparable
Before trusting ANY measured speedup, audit for illusions:
- **Warmup / Cache Illusion:** Did Run 2 only look faster because OS page cache, JIT warmup, or memoization warmed up?
- **Dead-Code Elimination:** Did the compiler/runtime skip unused work?
- **Accuracy / Correctness Trade-Off:** Did the faster path drop edge-case handling or silently return stale data?
- **Spread vs. Signal:** Is the improvement strictly larger than run-to-run noise?

## Phase 4: Hillclimb Iteratively (One Variable at a Time)
- For manual loops: change ONE bottleneck at a time, re-run tests + benchmark, and **revert immediately** if the win is below noise or fails correctness.
- Use an independent `--holdout-cmd` to catch changes that improve the metric while breaking required behavior.
  ```bash
  wallstack loop .wallstack/changes/<slug>/tasks.json \
    --metric-cmd "<scalar benchmark command>" \
    --metric-goal lower \
    --holdout-cmd "<hidden held-out correctness/perf command>" \
    --revert-on-regress
  ```
- Inspect `.wallstack/loop-logs/ledger.md` for every `KEEP`, `REVERTED`, and `REVERTED_REWARD_HACK` attempt.

## Output Contract
Include exact before/after numbers (median + spread), exact benchmark command, profiler finding, and confirmation that full correctness tests remain green.
