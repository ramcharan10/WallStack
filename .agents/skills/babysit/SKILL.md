---
name: babysit
description: Active PR CI and review-thread shepherd for OpenAI Codex. Inspects PR checks and review comments via wallstack watch-pr, evaluates feedback on merit, fixes real failures cleanly, and keeps the branch green.
---

# Babysit — PR CI & Review-Thread Shepherd

Invoke `$babysit` after opening a PR to monitor CI checks, triage review feedback, and shepherd the branch to a clean merge without blind obedience to noisy bots.

## Protocol

### Step 1: Snapshot Live PR State
Run the deterministic zero-dep PR inspector:
```bash
wallstack watch-pr [pr-number]
```
*(Uses `gh pr view` / `gh pr checks` cleanly; pass `--json` for structured triage.)*

### Step 2: Triage Failing CI Checks First
1. Inspect exact failing job logs (`gh run view <id> --log-failed`)—never guess from job names alone.
2. Distinguish **real regressions caused by this PR** vs. **pre-existing base flakes**:
   - Real regression -> reproduce locally first (`$debug` / `$tdd`), fix minimally, verify fresh.
   - Pre-existing base flake -> note in one line with evidence; re-run only when confirmed unrelated.

### Step 3: Evaluate Every Review Comment on Its Merits
Treat human and bot review comments rigorously—**never blindly apply bad bot suggestions, and never ignore valid catches**:

| Comment Type | Action |
| :--- | :--- |
| **Real bug, security issue, edge case, or spec gap** | Add regression test, fix minimally, reply with commit SHA and proof. |
| **Legitimate simplification / readability win** | Apply cleanly without expanding scope. |
| **Incorrect bot nitpick / hallucinated API / style bloat** | Reject politely with concrete technical evidence (`file:line` or spec citation)—do NOT add slop just to appease a bot. |
| **Valid follow-up outside PR scope** | Acknowledge, keep PR focused, propose a separate issue/delta. |

### Step 4: Verify & Push Cleanly
1. Run `wallstack verify` fresh after addressing feedback.
2. Run `$deslop` if review fixes introduced new boilerplate.
3. Push without force-pushing shared branches (`guard-bash.mjs` enforces protected branches) and re-check `wallstack watch-pr` until green.
4. Never auto-merge unless the user explicitly authorized landing the PR.
