# Playbook: Performance Optimization

- **Default Tier:** Tier 1–2

## Steps
1. **Baseline Benchmark First:** Build or run a reproducible benchmark measuring exact latency/throughput/memory *before* guessing causes. No baseline = no optimization.
2. **Profile the Real Bottleneck:** Capture profiler/trace evidence proving where time or allocations actually go. Never optimize cold paths on intuition.
3. **Hypothesize & Isolate:** Change one variable at a time and document the expected win.
4. **Measure & Reject Non-Wins:** Re-run the exact baseline benchmark. **Revert any change** that adds complexity without a meaningful, reproducible gain.
5. **Verify Correctness (`$review` + Tests):** Ensure caching, concurrency, or algorithmic shortcuts introduced zero edge-case bugs or memory leaks.
6. **Record Proof:** Include before/after benchmark numbers and exact reproduction command in the PR Verification Evidence block.
