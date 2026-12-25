---
name: review
description: Independent fresh-context adversarial code review for Codex. Dispatches the read-only evaluator subagent with fork_turns="none" for Two-Stage Review (Spec Compliance + Correctness/Fake-Test Audit) and optional cross-model second opinion.
---

# Review — Independent Adversarial Evaluation

Run `$review` on Tier-2 and Tier-3 branches. Give the evaluator the requirements, diff and verification results in a fresh context.

## Protocol

### Step 1: Assemble Ground-Truth Review Packet
1. Capture `git status --short`, `git diff --stat`, and the full branch diff (`git diff main...HEAD` or `git diff`).
2. Run deterministic pre-review sensors (0 LLM tokens):
   ```bash
   wallstack blast-radius
   wallstack walls
   wallstack verify
   ```
   (Pass `--tasks .wallstack/changes/<slug>/tasks.json` to `wallstack verify` when an active delta exists.)
3. Locate active `.wallstack/changes/<slug>/delta.md` and `tasks.json` (if present).

### Step 2: Dispatch Fresh-Context `evaluator` Subagent
Spawn `.codex/agents/evaluator.toml` using **`spawn_agent { fork_turns: "none" }`** (never `"all"` — copying your coding transcript re-introduces maker bias and rejects role overrides!). When setting `model`, always set `reasoning_effort` explicitly too (omitting it silently resets effort to the model's default).

Pass a crisp Minimal Contract containing:
- The active `delta.md` / `tasks.json` acceptance criteria (or exact user goal)
- The diff / changed file list
- Explicit two-stage rubric:
  - **Stage 1 — Spec & Delta Compliance:** Every acceptance criterion met with real behavior? Any undeclared scope creep or edits to `frozenPaths`?
  - **Stage 2 — Engineering, Blast-Radius & Anti-Reward-Hacking Audit:**
    - State *"the one fact this change is safe because of"* and check **beyond grep** (wire formats, DB columns, teardown order, downstream consumers).
    - Check for logic defects, unhandled errors, races, resource leaks, and unnecessary abstractions.
    - Audit for **fake-green tests** (mocked unit under test, skipped assertions), **Migration Blindness** (keeping legacy code paths just to stay green), and **proxy-only hacks**.

### Step 3: Optional Cross-Model Second Opinion
- Check `.wallstack/config.json` for `crossModelReviewCommand`.
- If configured, run it against the diff and merge any non-duplicate `CRITICAL` / `HIGH` findings.

### Step 4: Enforce Verdict Strictly
- Present all findings ranked by severity (`CRITICAL`, `HIGH`, `MEDIUM`, `NIT`) with exact `file:line` citations.
- If Verdict is **`CHANGES_REQUIRED`**:
  1. Fix every `CRITICAL` and `HIGH` issue (resume worker via `followup_task` if delegated).
  2. Re-run `wallstack verify` fresh.
  3. Re-dispatch `evaluator` (`fork_turns: "none"`) to verify fixes cleanly.
- Never downgrade a real bug to `NIT` to avoid a fix cycle.

## Anti-Rationalization Table

| Temptation | Required Discipline |
| :--- | :--- |
| "I'll just inspect my own diff quickly instead of spawning `evaluator`." | Same-context review rubber-stamps subtle bugs; always isolate with `fork_turns: "none"`. |
| "Let me poll `wait_agent` every 15 seconds while evaluator runs." | Wastes tokens/context rebills; use `wait_agent { timeout_ms: 300000 }`. |
| "All tests pass, so Stage 2 can be skipped." | Passing tests do not catch missing edge-case tests, security bugs, or over-mocking. |
