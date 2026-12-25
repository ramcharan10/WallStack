---
name: grill
description: Interactive pre-code premise and scope interrogation. Use when requirements are ambiguous, trade-offs are unclear, or a feature risks over-engineering—before writing any production code.
---

# Grill — Premise Interrogation & Scope Reframing

Invoke `$grill` to expose hidden assumptions, cut scope bloat, and lock decisions **before editing production code**.

## Protocol

1. **Ground Yourself in Reality First:**
   - Read the actual files, types, schemas, or tests involved (or dispatch `explorer` with `fork_turns: "none"`).
   - **Never ask a user a question the codebase already answers.**
2. **Challenge the Premise:**
   - What exact user or operational failure does this solve?
   - Can deleting, simplifying, or tightening an existing invariant solve 80% of the problem with zero new surface area?
   - What happens if we do the smallest reversible wedge first?
3. **Ask 3–5 Sharp, High-Leverage Questions Max:**
   - Focus strictly on decisions that change **data shapes, public contracts, failure modes, security boundaries, or UX states**.
   - Provide a **concrete recommended default** for every question so the user can reply with one line.
   - Never ask trivial naming or formatting bikeshed questions.
4. **Surface Non-Goals & Top Failure Modes:**
   - Explicitly list what will NOT be built in this slice.
   - Name the 1–3 nastiest edge cases (concurrency, retries, partial failure, backward compatibility).
5. **Forks That Can Be Tested by Running Code:**
   - If a technical fork can be settled empirically in <5 minutes (e.g., library behavior or perf), flag it for `playbooks/prototype.md` or `$arena` instead of debating in prose.

## Output Format (Strictly ≤30 Lines)

```markdown
### Problem & Smallest Wedge
<1-2 crisp sentences>

### Decisions Needed (with Recommended Defaults)
1. <Question> — **Recommended:** <default>
2. ...

### Explicit Non-Goals
- <Out of scope item>

### Risks / Edge Cases to Lock Down
- <Concrete edge case>

### Next Step
Once confirmed: run `$architect` (if novel design) or `$delta propose <slug>`.
```

## Anti-Rationalization Table

| Temptation | Required Discipline |
| :--- | :--- |
| "I'll ask 12 comprehensive PM questions." | Cognitive overload kills momentum; cap strictly at 3–5 load-bearing decisions. |
| "Let me guess silently and start coding." | Resolve assumptions that change acceptance criteria. |
| "I'll just edit a quick stub while asking." | Never mutate production code during `$grill`. |
