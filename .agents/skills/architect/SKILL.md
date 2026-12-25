---
name: architect
description: Plan a change around its data, ownership, state transitions and failure cases. Compare designs before implementation.
---

# Architect — Data Shapes, State Machines & Invariants

Invoke `$architect` before writing code that crosses module boundaries, alters persistence/APIs, or introduces concurrent/stateful behavior. **Do not edit production code in this phase.**

## Protocol

1. **Map Existing Boundaries (`explorer` with `fork_turns: "none"`):**
   - Trace current entry points, ownership boundaries, types, and existing tests with exact `path:line` citations.
2. **Name the Data Shape First:**
   - Define exact inputs, outputs, persistent schemas, and error types before touching control flow.
   - Replace loose booleans/stringly-typed flags (`isLoading`, `isError`, `hasRetried`) with explicit discriminated unions or state machines.
3. **Remove unnecessary complexity:**
   - Identify obsolete abstractions, legacy shims, or dead flags that can be deleted *before* adding new design surface.
4. **Enumerate Hard Invariants & Lock Layer-0 Walls:**
   - List 3–6 invariants that must never be violated (atomicity, idempotency, authz, ordering, cleanup).
   - Map concrete failure modes: partial writes, network timeouts, duplicate delivery, concurrent callers, crash/restart recovery.
   - Encode module boundaries and banned APIs directly into `.wallstack/walls.json` (`wallstack walls init`) so Codex's `guard-patch.mjs` and `wallstack verify` enforce them at **0 LLM tokens**.
   - For high-risk state machines, retries, or concurrent flows, model and exhaustively check invariants via `wallstack model-check init` + `wallstack model-check <spec.mjs>` (outputs Mermaid statechart + shortest counterexample path; supports `--expect-fail` mutation proof).
5. **Pressure-Test via `architect` Subagent (Optional on High-Risk Design):**
   - Dispatch `.codex/agents/architect.toml` (`fork_turns: "none"`) to critique coupling, migration risk, and simpler alternatives.
   - If 2+ genuinely distinct designs compete, escalate to `$arena` instead of guessing.

## Output Shape (Compact Architecture Note)

- **Target Data Shapes & Interfaces** (exact type/schema signatures)
- **State Transitions / Ownership Boundaries** (concise table or ASCII flow)
- **Hard Invariants** (numbered list)
- **Failure-Mode Matrix** (`Failure -> Detection -> Recovery`)
- **Recommended Next Step:** `$delta propose <slug>`

## Anti-Rationalization Table

| Temptation | Required Discipline |
| :--- | :--- |
| "I'll design the types as I code." | Control-flow-first coding produces tangled adapters and leaky state; lock shapes first. |
| "Let me add a generic plugin layer for future extensibility." | Introduce an extension point when a real caller needs one. |
| "Three booleans are faster than a state enum." | Scattered booleans create 2^n impossible states; model valid states explicitly. |
