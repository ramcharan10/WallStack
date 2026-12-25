---
# Optional WallStack workflow for issue-driven changes.
# Adapt tracker & workspace settings if graduating from local `wallstack loop`
# to an issue-tracker-driven autonomous daemon.
tracker:
  kind: github_issues
  labels:
    ready: "agent-ready"
    in_progress: "agent-in-progress"
    review: "agent-review"
workspace:
  isolation: git_worktree
  cleanup_on_merge: true
agent:
  command: "codex exec"
  max_turns: 25
  max_retries: 2
hooks:
  after_create: "npm ci"
  before_finish: "npm test"
---

# Repository Autonomous Workflow Policy

1. Read `AGENTS.md` and inspect `.wallstack/changes/` before editing.
2. Isolate all changes in the assigned issue branch/worktree; never push directly to `main`.
3. Follow WallStack `$tdd`: establish a failing test or reproduction first, implement the minimal diff, then run the full `verificationCommand`.
4. Run `$deslop` and `$review` (independent `evaluator` check) before opening a PR.
5. Attach the WallStack **Verification Evidence** block to the pull request description.
6. If two fixes sharing a premise fail, stop, document findings on the issue, and escalate to a human reviewer.
