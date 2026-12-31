import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getPackageVersion, PACKAGE_ROOT } from '../lib/paths.mjs';

export const VALID_HOOKS = new Set([
  'session-context', 'prompt-router', 'guard-bash',
  'guard-patch', 'post-edit-sensor', 'stop-evidence-gate'
]);

export function printHelp(showAll = false) {
  const version = getPackageVersion();
  const core = `WallStack v${version} — Deterministic Architecture Walls & Verification Harness for OpenAI Codex

Usage:
  wallstack <command> [options]

Core Commands:
  platform  Preview detected projects, proposed architecture rules and test commands without writing files
            Usage: wallstack platform [dir] [--platform android|ios|web] [--scheme name] [--simulator name] [--json]
                   wallstack platform --demo [--platform android|ios|web] [--json]
  init      One-step setup: auto-detect test command, infer walls, wire Codex hooks, run doctor
            Usage: wallstack init [dir] [--plugin | --copy-hooks] [--verify-cmd "<test command>"]
                   [--platform android|ios|web] [--scheme name] [--simulator name]
                   [--pre-push] [--no-codex] [--no-walls] [--scope project|global] [--with-workflow] [--force]
            npx wallstack init copies local hooks. --plugin sets up project policy only.
            --verify-cmd saves a trusted shell command and enables the verification gate.
            --platform focuses the test command. Project-wide architecture checks stay active.
            --pre-push installs a Git hook that checks each outgoing commit.
            --force replaces existing skills, agents, copied hooks and starter policy.
  check     Run architecture walls + verification tests in one pass (with optional --garden)
            Usage: wallstack check [dir] [--base ref | --review-base] [--diff] [--walls-only] [--garden] [--json]
  freeze    Lock or lift allowed edit boundaries for Codex Bash + apply_patch
            Usage: wallstack freeze <path...> | wallstack freeze --status | wallstack freeze --off
  status    Live repo dashboard (git, walls, verification freshness, freeze, active deltas)
            Usage: wallstack status [dir] [--json]
  doctor    Verify Node, Git, Codex CLI, hooks.json schema, config, agents, and walls
            Usage: wallstack doctor [dir]

In Codex chat, start with \`$wallstack\` (plus opt-in \`$grill\`, \`$review\`, \`$qa\`, \`$ship\`).
`;
  if (!showAll) {
    process.stdout.write(
      `${core}\nRun \`wallstack --help --all\` for advanced commands (walls, verify, delta, worktree, arena, loop, model-check, browse, trace, bench, garden, blast-radius, intake, watch-pr, audit, playbook, hook, validate).\n\nOptions:\n  -h, --help [--all]   Show core or full command help\n  -v, --version        Show version\n`
    );
    return;
  }
  process.stdout.write(`${core}
Advanced Commands:
  walls        Check, discover, baseline, or prune Layer-0 architecture walls (.wallstack/walls.json)
               Usage: wallstack walls [check] [dir] [--base trusted-ref] [--diff] [--json]
                      wallstack walls discover [dir] [--write] [--force] [--json]
                      wallstack walls init [--force] | baseline | prune
  verify       Run verifyCommand + walls + optional file-inventory check, stamp .wallstack/.last-verified
               Usage: wallstack verify [dir] [--cmd "<command>"] [--tasks <tasks.json>] [--task-id <id>]
                      [--base ref | --review-base] [--diff] [--json]
  pre-push     Check outgoing Git commits from Git's pre-push stdin
               Usage: wallstack pre-push [dir] [remote]
  unfreeze     Alias for \`wallstack freeze --off\`
  delta        Manage brownfield change contracts (.wallstack/changes/<slug>/)
               Usage: wallstack delta init <slug> | list | archive <slug> [--force]
  worktree     Manage isolated Codex git worktrees
               Usage: wallstack worktree create <slug> [--base <ref>] | list | audit | prune [--dry-run]
  arena        Double-blind multi-worktree bakeoff with position-swapped blind judge packets
               Usage: wallstack arena init <slug> --brief "<goal>" [--candidates 2|3] [--base ref] [--verify-cmd cmd] [--holdout-cmd cmd]
                      wallstack arena score <slug> [--json] | cleanup <slug>
  loop         Run fresh-context Codex task/hillclimbing loop with holdout & metric revert guards
               Usage: wallstack loop <tasks.json> [--max-iterations N] [--metric-cmd "<cmd>"] [--holdout-cmd "<cmd>"] [--revert-on-regress] [--dry-run]
  model-check  Zero-dep BFS state-space model checker with Mermaid statecharts (+ optional TLC/Lean4)
               Usage: wallstack model-check init [dest] | <spec.mjs|.tla|.lean> [--max-states N] [--expect-fail] [--no-deadlock] [--json]
  browse       Zero-dep headless Chrome CDP browser QA daemon (Node 22+ WebSocket)
               Usage: wallstack browse start | goto <url> | text [sel] | click <sel> | eval <js> | screenshot [out] | status | stop
  trace        Audit Codex JSONL rollouts for incomplete checks and repeated failures
               Usage: wallstack trace [rollout.jsonl] [--context-window N] [--json]
  bench        Compare Codex conditions, replay Git history, or validate blinded pilot controls
               Usage: wallstack bench <suite.json> [--compare-skill <SKILL.md>] [--pilot] [--dry-run]
  garden       Scan entropy: wall drift, skipped tests, suppressions, stale AGENTS.md, bloat
               Usage: wallstack garden [dir] [--diff] [--strict] [--json]
  blast-radius Compute reverse-importer graph, exported symbols, high-risk surfaces & test gaps
               Usage: wallstack blast-radius [baseRef] [--json]
  intake       Triage GitHub issues against Feature Maps and scaffold a delta
               Usage: wallstack intake init-features [--force] | triage [issueNumber] [--issue-file path] [--create-delta] [--json]
  watch-pr     Inspect active PR CI checks, mergeability, and review status via GitHub CLI
               Usage: wallstack watch-pr [pr-number] [--json]
  audit        Audit AGENTS.md bloat, redundancy & Codex stall traps + 6-axis readiness score
               Usage: wallstack audit [dir] [--json]
  playbook     Read a bundled playbook or contract directly from the WallStack package
               Usage: wallstack playbook [name] | wallstack playbook --list
  hook         Internal Codex hook dispatcher (used cleanly by .codex/hooks.json)
               Usage: wallstack hook <session-context|prompt-router|guard-bash|guard-patch|post-edit-sensor|stop-evidence-gate>
  validate     Self-validate Codex manifests, 0.170 hooks.json, TOML agents, walls, privacy & budgets

Options:
  -h, --help [--all]   Show core or full command help
  -v, --version        Show version
`);
}

export function runHookDispatcher(hookArgs) {
  const name = hookArgs[0];
  if (!name || !VALID_HOOKS.has(name)) {
    process.stderr.write(`[wallstack hook] Unknown hook "${name || ''}". Expected one of: ${[...VALID_HOOKS].join(', ')}\n`);
    process.exit(2);
  }
  const scriptPath = path.join(PACKAGE_ROOT, '.codex', 'hooks', `${name}.mjs`);
  const res = spawnSync(process.execPath, [scriptPath, ...hookArgs.slice(1)], {
    stdio: 'inherit'
  });
  if (res.error) {
    process.stderr.write(`[wallstack hook] Failed to launch ${name}: ${res.error.message}\n`);
    process.exit(2);
  }
  process.exit(typeof res.status === 'number' ? res.status : 2);
}

export function runPlaybookCommand(name) {
  const pbDir = path.join(PACKAGE_ROOT, 'playbooks');
  const ctDir = path.join(PACKAGE_ROOT, 'docs', 'contracts');
  const playbooks = fs.readdirSync(pbDir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
  const contracts = fs.readdirSync(ctDir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
  if (!name) {
    process.stdout.write(`Playbooks:\n  ${playbooks.join(', ')}\nContracts:\n  ${contracts.join(', ')}\n`);
    return;
  }
  const clean = name.replace(/^.*\//, '').replace(/\.md$/, '');
  const pbFile = path.join(pbDir, `${clean}.md`);
  const ctFile = path.join(ctDir, `${clean}.md`);
  const target = fs.existsSync(pbFile) ? pbFile : fs.existsSync(ctFile) ? ctFile : null;
  if (!target) {
    throw new Error(`Unknown playbook or contract "${name}". Available: ${[...playbooks, ...contracts].join(', ')}`);
  }
  process.stdout.write(fs.readFileSync(target, 'utf8'));
}
