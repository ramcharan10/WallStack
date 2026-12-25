# Playbook: Read-Only Investigation

- **Default Tier:** Tier 1 (strictly read-only — zero production edits)

## Steps
1. **Restate Question (2 Lines):** Define the exact system question (`/how` does X work, `/why` does Y happen) and what concrete evidence answers it.
2. **Trace Call Graph (`explorer` with `fork_turns: "none"`):** Map entry points, data transformations, state ownership, external calls, and tests with exact `path:line` citations.
3. **Verify Runtime Assumptions (Read-Only):** Inspect git blame/history (`git log -S`), configs, or read-only diagnostic commands—never guess behavior from symbol names alone.
4. **Build Hypothesis Matrix (if diagnosing an anomaly):** List competing hypotheses, the exact evidence confirming or falsifying each, and the single proven explanation.
5. **Deliver Crisp Answer:** Present exact `path:line` trace, minimal diagram if stateful, and explicit unknowns—without making unsolicited edits.
