---
name: arena
description: Multi-candidate parallel bakeoff and graft workflow for Codex. Spawns 2-3 isolated candidates in separate worktrees/directories against one rubric, cross-judges via architect/evaluator, picks the best base, and grafts winning ideas.
---

# Arena — Multi-Candidate Bakeoff & Graft

Invoke `$arena` on novel, high-risk, or contested design/implementation tasks where a single first attempt could lock in the wrong architecture (*Exhaust the Design Space*).

## Phase 1: Frame & Lock Rubric
1. State the exact target artifact and constraints in a single shared brief.
2. Define **3–6 concrete, gradeable rubric criteria** (e.g., diff minimality, edge-case handling, invariant safety, performance, readability).
   - **Rule:** Keep the rubric for Phase 3 judging; give candidates ONLY the shared problem brief and distinct design directions (e.g., Candidate A: minimal inline refactor; Candidate B: state-machine extraction; Candidate C: zero-allocation streaming).
3. Provision sanitized double-blind worktrees (zero `eval`/`judge`/`candidate`/`arena` words inside `BRIEF.md`):
   ```bash
   wallstack arena init <slug> --brief "<problem statement>" --candidates 2 --verify-cmd "<cmd>" --holdout-cmd "<hidden cmd>"
   ```

## Phase 2: Fan Out in Parallel (Codex Multi-Agent V2)
1. Spawn 2–3 isolated `worker` subagents in parallel using **`spawn_agent { fork_turns: "none" }`**—one per `slot-a` / `slot-b` / `slot-c` worktree.
2. Each worker reads ONLY `BRIEF.md` inside its own slot, implements its assigned direction, runs the verification command, and returns a brief rationale.
3. Wait cleanly with event-driven **`wait_agent { timeout_ms: 300000 }`** (never short-poll).

## Phase 3: Deterministic Gate + Position-Swapped Blind Judging
1. Run deterministic scoring and generate two position-swapped blind judge packets (`judge-pass-1.md` & `judge-pass-2.md`):
   ```bash
   wallstack arena score <slug>
   ```
2. Dispatch `.codex/agents/architect.toml` (or `evaluator.toml`) with **`fork_turns: "none"`** to score both packets criterion-by-criterion (order flips count as ties to cancel position bias).
3. Read the top outputs yourself and resolve any disagreement explicitly.

## Phase 4: Pick Base, Graft & Clean Up
1. Select the single strongest base slot and graft concrete winning ideas cleanly (never merge conflicting architectures).
2. Run `wallstack verify` fresh on the grafted result.
3. Remove temporary arena worktrees/branches while preserving score reports: `wallstack arena cleanup <slug>`.

## Anti-Rationalization Table

| Temptation | Required Discipline |
| :--- | :--- |
| "Let me use `$arena` for a routine 15-line bug fix." | Massive token waste; reserve `$arena` for genuinely contested or irreversible architecture forks. |
| "Let me spawn candidates with `fork_turns: 'all'`." | Copies parent bias and breaks `agent_type` overrides; always use `fork_turns: "none"`. |
| "Candidate A feels cleaner overall." | Holistic gut feel hides missing edge cases; score every rubric criterion explicitly. |
