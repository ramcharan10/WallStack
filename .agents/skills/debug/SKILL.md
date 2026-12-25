---
name: debug
description: Reproduce a defect in Codex, test competing explanations and revisit the premise after two unsuccessful fixes.
---

# Debug — Reproduce a defect and test its cause

Invoke `$debug` whenever a bug, test failure, crash, or flaky behavior appears. **Never patch symptoms blindly.**

## Phase 1: Reproduce & Observe Ground Truth
1. Capture the **exact** failing command, stack trace, exit code, input payload, and environment details.
2. Run a deterministic minimal reproduction **right now** and observe it fail for the exact reported reason.
3. If the bug cannot be reproduced yet, add targeted diagnostic logging or narrow the input surface until reproduction is 100% deterministic.

## Phase 2: Trace the Causal Chain (Read-Only First)
1. Trace backwards from the failure site to the origin of bad state (dispatch `explorer` with `fork_turns: "none"` if spanning unfamiliar modules).
2. **Isolated Trace/Profile Reduction:** Never dump giant CPU profiles, heap snapshots, or verbose logs into the main thread—parse them inside a `fork_turns: "none"` `explorer` subagent (e.g., query frames via script or SQLite) and return only the reduced hot frames and `file:line` citations.
3. Check recent git history (`git log -n 10 --oneline`, `git diff`) to see whether a recent change introduced the regression.
4. Formulate **1 specific, falsifiable hypothesis** predicting both *why* it fails and *what* a read-only probe will show.

## Phase 3 — Recheck the assumption after two failed fixes

> **HARD RULE:** If **two attempted fixes sharing the same underlying assumption both fail**, **STOP EDITING CODE IMMEDIATELY**.

After two failed fixes, take these steps.
1. Write down the exact hidden premise you have been assuming (e.g., *"I assumed hook stdin arrives synchronously"* or *"I assumed the config file is loaded from cwd"*).
2. Design a 1-minute direct diagnostic probe (minimal script, assertion, env dump, or binary check) that **tests the premise itself**.
3. Do not write Fix #3 until fresh runtime output either proves a new root cause or falsifies the old premise.

## Phase 4: Minimal Fix & Regression Lock
1. Convert the reproduction into a permanent automated regression test (`$tdd` Red phase).
2. Address the cause with a focused change. Preserve useful error information.
3. Remove temporary instrumentation with `$deslop`, run `wallstack verify` and consider a regression check with `$compound`.

## Red Flags & Anti-Rationalization Table

| Rationalization | Required Discipline |
| :--- | :--- |
| "The stack trace is enough to pick a fix." | Reproduce the failure and check the observed state against the proposed cause. |
| "Fix #2 failed. I will try one more variation." | Stop and test the assumption shared by the two failed fixes. |
| "Adding `?.` / `|| []` makes the crash disappear." | Masking corrupt upstream state moves the bug silently; fix the root cause. |
