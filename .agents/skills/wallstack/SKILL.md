---
name: wallstack
description: Adaptive front-door workflow router for OpenAI Codex. Use on complex, ambiguous, or multi-file engineering tasks to classify Complexity Tiers 0-3, match one playbook, enforce 2-line task restatement, and coordinate Codex Multi-Agent V2 subagents cleanly.
---

# WallStack Adaptive Router (Codex-Native)

Invoke `$wallstack` when a task benefits from structured routing. Never inject ceremony into trivial edits.

## Step 1: Classify Complexity Tier

| Tier | Signal | Exact Action |
| :--- | :--- | :--- |
| **Tier 0 (Trivial)** | Clear intent, <20 LOC, single file, low risk | **Exit this router immediately.** Edit directly and run the relevant check (0 extra skill ceremony). |
| **Tier 1 (Focused)** | Bug fix, isolated refactor, perf tuning, or UI polish | Emit 2-line Task Restatement -> load ONE playbook -> `$tdd`/`$debug`/`$perf` -> `$deslop` -> `$qa` -> `wallstack check`. |
| **Tier 2 (Feature / Arch)** | Multi-file change, API/schema impact, or fuzzy scope | `$grill` -> `$architect` (or `$arena` if contested) -> `$delta` -> worktree `$tdd` -> `$review` + `$security` -> `$deslop` -> `$ship` -> `$compound`. |
| **Tier 3 (Batch / Overnight)** | >5 atomic tasks, migration, or metric optimization | `$delta` (`tasks.json`) -> `$handoff` / `wallstack loop` (or hillclimbing `--metric-cmd --revert-on-regress`) -> `$review` -> `$ship`. |

Run any needed `wallstack` CLI commands (`check`, `verify`, `freeze`, `delta`, `arena`, `browse`) directly inside Codex—never bounce the user to a separate terminal.

## Step 2: 2-Line Task Restatement (Tier 1+ Mandatory)

Before modifying any file, output two lines:
1. **Goal:** The exact outcome and smallest diff that satisfies it.
2. **Done Oracle:** The exact command or runtime observation that proves completion.

## Step 3: Load ONE Matching Playbook

Read **only** the single playbook matching the job (locally or via `wallstack playbook <name>` when installed without copied playbooks):
- Bug / regression -> `playbooks/bug-fix.md`
- Feature -> `playbooks/feature.md`
- Refactor -> `playbooks/refactor.md`
- Performance -> `playbooks/perf-optimization.md`
- Migration / codemod -> `playbooks/migration.md`
- UI / UX polish -> `playbooks/ui-polish.md`
- Read-only trace -> `playbooks/investigation.md`
- Throwaway spike -> `playbooks/prototype.md`
- Metric optimization loop -> `playbooks/hillclimb.md`
- Active PR shepherd -> `playbooks/pr-babysit.md`

## Step 4: Codex Multi-Agent V2 Dispatch Rules

Follow `docs/contracts/codex-multiagent-v2.md` strictly:
- **Delegation:** Do NOT delegate 1–4 small units to `worker`. Delegate past 5+ units or genuinely parallel work (`$arena`).
- **Isolated Forks:** Always pass `spawn_agent { fork_turns: "none" }` so `.codex/agents/*.toml` roles (`explorer`, `architect`, `worker`, `evaluator`, `security-auditor`) attach cleanly without copying parent noise.
- **No Duplicate Review Spawns:** Only this controller dispatches `evaluator` or `security-auditor`; `worker` must never spawn child reviewers.
- **Waiting & Fix Rounds:** Never short-poll `wait_agent`; use `timeout_ms: 300000` when idle, and resume workers with `followup_task` for fix rounds.
- **Mandatory `<testing>` Block:** Every `worker` contract must specify failing test first + exact `verificationCommand`.

## Red Flags (Stop & Correct Immediately)

| Rationalization | Reality |
| :--- | :--- |
| "Let me spawn 4 agents for this 30-line bug fix." | Violates 5-unit crossover math; fix directly in the primary session. |
| "I'll skip restating the done oracle—it's obvious." | Define a measurable completion check before editing. |
| "Build passed, so I'm done." | Violates `docs/contracts/evidence-contract.md`; fresh runtime output is mandatory. |
