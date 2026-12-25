#!/usr/bin/env node
import path from 'node:path';
import { cliProjectRoot } from '../.codex/hooks/project-root.mjs';
import { cleanupArena, formatArenaScore, initArena, scoreArena } from '../lib/arena.mjs';
import { formatAuditReport, runAudit } from '../lib/auditor.mjs';
import { benchCommand } from './bench.mjs';
import { formatBlastRadiusReport, runBlastRadius } from '../lib/blast-radius.mjs';
import { browseClick, browseEvaluate, browseGoto, browseScreenshot, browseStatus, browseText, startBrowse, stopBrowse } from '../lib/browse.mjs';
import { archiveDelta, formatDeltaList, initDelta, listDeltas } from '../lib/delta.mjs';
import { formatDoctorReport, runDoctor } from '../lib/doctor.mjs';
import { clearFreeze, getFreezeStatus, setFreeze } from '../lib/freeze.mjs';
import { formatGardenReport, runGarden } from '../lib/garden.mjs';
import { formatInitSummary, runInit } from '../lib/installer.mjs';
import { formatIntakeReport, initFeatureMaps, triageIssue } from '../lib/intake.mjs';
import { formatLoopSummary, runLoop } from '../lib/loop.mjs';
import { formatModelCheckReport, initStateMachineSpec, modelCheckSpec } from '../lib/model-check.mjs';
import { getPackageVersion } from '../lib/paths.mjs';
import { formatStatusReport, runStatus } from '../lib/status.mjs';
import { analyzeCodexRollout, discoverLatestCodexRollout, formatTraceReport } from '../lib/trace.mjs';
import { formatValidateResult, runValidate } from '../lib/validator.mjs';
import { formatVerifyResult, runVerify } from '../lib/verify.mjs';
import { checkWalls, formatWallsReport, initWalls, writeWallsBaseline } from '../lib/walls.mjs';
import { formatWatchPrReport, runWatchPr } from '../lib/watch-pr.mjs';
import { auditWorktrees, createWorktree, formatWorktreeAudit, formatWorktreeList, listWorktrees, pruneWorktrees } from '../lib/worktree.mjs';

const BOOLEAN_FLAGS = new Set([
  'force', 'json', 'dry-run', 'status', 'with-workflow', 'configure-codex',
  'revert-on-regress', 'allow-undeclared-files', 'diff', 'strict',
  'pilot', 'validate-only', 'create-delta', 'expect-fail', 'no-deadlock'
]);

function parseFlags(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('--')) { positional.push(tok); continue; }
    const eq = tok.indexOf('=');
    if (eq !== -1) { flags[tok.slice(2, eq)] = tok.slice(eq + 1); continue; }
    const key = tok.slice(2);
    if (BOOLEAN_FLAGS.has(key)) { flags[key] = true; continue; }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) { flags[key] = next; i++; } else flags[key] = true;
  }
  return { positional, flags };
}

function printHelp() {
  process.stdout.write(`WallStack v${getPackageVersion()} — Evidence-Backed Engineering Harness for OpenAI Codex

Usage:
  wallstack <command> [options]

Commands:
  init       Install WallStack for Codex (16 skills, 10 playbooks, 5 TOML agents, 6 hooks, <=40-line AGENTS.md)
             Options: --scope project|global --configure-codex --with-workflow --force
  status     Show live repo dashboard (git, AGENTS.md budget, deltas, freeze, verification freshness)
             Usage: wallstack status [dir] [--json]
  delta      Manage brownfield deltas (.wallstack/changes/<slug>/)
             Usage: wallstack delta init <slug> | list | archive <slug> [--force]
  worktree   Manage isolated Codex git worktrees
             Usage: wallstack worktree create <slug> [--base <ref>] | list | audit | prune [--dry-run]
  watch-pr   Inspect active PR CI checks, mergeability, and review status via GitHub CLI
             Usage: wallstack watch-pr [pr-number] [--json]
  audit      Audit AGENTS.md bloat, redundancy & Codex stall traps + 6-axis readiness score
             Usage: wallstack audit [dir] [--json]
  doctor     Verify Node, Git, Codex CLI, 0.170 hooks.json schema, config.toml, agents, and skills
             Usage: wallstack doctor [dir]
  freeze     Restrict Bash AND Codex apply_patch edits to specific path(s)
             Usage: wallstack freeze <path...> | wallstack freeze --status
  unfreeze   Lift active directory freeze boundary
  verify     Run verifyCommand, optional tasks.json file-inventory sensor, and stamp .wallstack/.last-verified
             Usage: wallstack verify [dir] [--cmd "<command>"] [--tasks <tasks.json>] [--task-id <id>]
  loop       Run Tier-3 fresh-context Codex loop (with optional metric checks)
             Usage: wallstack loop <tasks.json> [--max-iterations N] [--max-consecutive-failures K]
                    [--metric-cmd "<cmd>"] [--metric-goal higher|lower] [--holdout-cmd "<cmd>"]
                    [--revert-on-regress] [--allow-undeclared-files] [--agent-cmd "<cmd>"] [--dry-run]
  bench      Compare Codex conditions, replay Git history or validate pilot controls
             Usage: wallstack bench <suite.json> [--compare-skill <candidate-SKILL.md>] [--dry-run] [--out report.json]
                    wallstack bench <suite.json> --pilot [--validate-only | --dry-run] [--artifacts dir] [--json]
                    wallstack bench --score results.json [--review-packet packet.json] [--reviews reviews.json]
                    wallstack bench --from-pr [N] [--out <suite.json>]
  walls        Check or initialize Layer-0 architecture & banned-API walls (.wallstack/walls.json)
               Usage: wallstack walls [check] [dir] [--base trusted-ref] [--diff] [--json]
                      wallstack walls init [--force] | wallstack walls baseline | wallstack walls prune
  garden       Scan entropy: wall drift, skipped tests, suppressions, stale AGENTS.md, bloat
               Usage: wallstack garden [dir] [--diff] [--strict] [--json]
  blast-radius Compute reverse-importer graph, exported symbols, high-risk surfaces & test gaps
               Usage: wallstack blast-radius [baseRef] [--json]
  arena        Run double-blind multi-worktree bakeoff with position-swapped judge packets
               Usage: wallstack arena init <slug> --brief "<goal>" [--candidates 2|3] [--base ref] [--verify-cmd cmd] [--holdout-cmd cmd]
                      wallstack arena score <slug> [--json] | wallstack arena cleanup <slug>
  trace        Audit Codex JSONL rollouts (0.16x/0.170+ & legacy) for incomplete checks and repeated failures
               Usage: wallstack trace [rollout.jsonl] [--context-window N] [--json]
  browse       Zero-dep headless Chrome CDP browser QA daemon (Node built-in WebSocket + fetch)
               Usage: wallstack browse start | goto <url> | text [sel] | click <sel> | eval <js> | screenshot [out] | status | stop
  model-check  Zero-dep BFS state-space model checker with Mermaid statecharts (+ optional TLC/Lean4)
               Usage: wallstack model-check init [dest] | <spec.mjs|.tla|.lean> [--max-states N] [--expect-fail] [--no-deadlock] [--out-dir dir] [--json]
  intake       Triage GitHub issues, match features and prepare a change plan
               Usage: wallstack intake init-features [--force] | triage [issueNumber] [--issue-file path] [--create-delta] [--json]
  validate     Self-validate Codex manifests, 0.170 hooks.json, TOML agents, walls, frontmatter & budgets

Options:
  -h, --help      Show help
  -v, --version   Show version
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '-h' || args[0] === '--help' || args[0] === 'help') {
    printHelp();
    process.exit(0);
  }
  if (args[0] === '-v' || args[0] === '--version') {
    process.stdout.write(`${getPackageVersion()}\n`);
    process.exit(0);
  }

  const command = args[0];
  const { positional, flags } = parseFlags(args.slice(1));

  try {
    switch (command) {
      case 'init': {
        const res = runInit({
          scope: typeof flags.scope === 'string' ? flags.scope : 'project',
          force: Boolean(flags.force),
          withWorkflow: Boolean(flags['with-workflow']),
          configureCodex: Boolean(flags['configure-codex']),
          cwd: positional[0] || undefined
        });
        process.stdout.write(formatInitSummary(res));
        process.exit(0);
        break;
      }
      case 'status': {
        const st = runStatus(positional[0] || cliProjectRoot());
        if (flags.json) {
          process.stdout.write(`${JSON.stringify(st, null, 2)}\n`);
        } else {
          process.stdout.write(formatStatusReport(st));
        }
        process.exit(0);
        break;
      }
      case 'delta': {
        const sub = positional[0] || 'list';
        if (sub === 'init') {
          const res = initDelta(positional[1], {
            force: Boolean(flags.force),
            cwd: process.cwd()
          });
          process.stdout.write(
            `Created delta "${res.slug}" at ${res.changeDir}\nEdit delta.md and tasks.json before running \`$delta apply ${res.slug}\`.\n`
          );
        } else if (sub === 'list') {
          const list = listDeltas(positional[1] || process.cwd());
          process.stdout.write(flags.json ? `${JSON.stringify(list, null, 2)}\n` : formatDeltaList(list));
        } else if (sub === 'archive') {
          const res = archiveDelta(positional[1], {
            force: Boolean(flags.force),
            cwd: process.cwd()
          });
          process.stdout.write(`Archived delta "${res.slug}" -> ${res.archivedTo}\n`);
        } else {
          throw new Error(`Unknown delta subcommand "${sub}". Use: init | list | archive.`);
        }
        process.exit(0);
        break;
      }
      case 'worktree': {
        const sub = positional[0] || 'list';
        if (sub === 'create') {
          const res = createWorktree(positional[1], {
            base: typeof flags.base === 'string' ? flags.base : 'HEAD',
            branch: typeof flags.branch === 'string' ? flags.branch : undefined,
            dir: typeof flags.dir === 'string' ? flags.dir : undefined,
            cwd: process.cwd()
          });
          process.stdout.write(
            `Created worktree at ${res.destPath} (branch: ${res.branchName}, base: ${res.baseRef})\nNext: cd "${res.destPath}" && codex\n`
          );
        } else if (sub === 'list') {
          const list = listWorktrees(positional[1] || process.cwd());
          process.stdout.write(flags.json ? `${JSON.stringify(list, null, 2)}\n` : formatWorktreeList(list));
        } else if (sub === 'audit') {
          const audit = auditWorktrees(positional[1] || process.cwd());
          process.stdout.write(flags.json ? `${JSON.stringify(audit, null, 2)}\n` : formatWorktreeAudit(audit));
        } else if (sub === 'prune') {
          const res = pruneWorktrees({
            dryRun: Boolean(flags['dry-run']),
            cwd: positional[1] || process.cwd()
          });
          process.stdout.write(
            `${res.dryRun ? '[DRY RUN] ' : ''}Pruned ${res.removed.length} clean merged worktree(s).\n`
          );
        } else {
          throw new Error(`Unknown worktree subcommand "${sub}". Use: create | list | audit | prune.`);
        }
        process.exit(0);
        break;
      }
      case 'watch-pr': {
        const summary = runWatchPr(positional[0], { cwd: process.cwd() });
        process.stdout.write(
          flags.json ? `${JSON.stringify(summary, null, 2)}\n` : formatWatchPrReport(summary)
        );
        process.exit(summary.nextAction === 'FIX_CI' || summary.nextAction === 'RESOLVE_CONFLICT' ? 1 : 0);
        break;
      }
      case 'audit': {
        const report = runAudit(positional[0] || process.cwd());
        if (flags.json) {
          process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
        } else {
          process.stdout.write(formatAuditReport(report));
        }
        process.exit(report.agents.status === 'fail' ? 1 : 0);
        break;
      }
      case 'doctor': {
        const report = runDoctor(positional[0] || cliProjectRoot());
        process.stdout.write(formatDoctorReport(report));
        process.exit(report.ok ? 0 : 1);
        break;
      }
      case 'freeze': {
        if (flags.status) {
          const active = getFreezeStatus(cliProjectRoot());
          process.stdout.write(
            active
              ? `Freeze ACTIVE (allowed: ${active.allowedPaths.join(', ')})\n`
              : 'Freeze INACTIVE\n'
          );
          process.exit(0);
        }
        const saved = setFreeze(positional.map(file => path.resolve(file)), cliProjectRoot());
        process.stdout.write(
          `Freeze activated (enforced on Bash + Codex apply_patch). Allowed paths: ${saved.allowedPaths.join(', ')}\nRun \`wallstack unfreeze\` to lift.\n`
        );
        process.exit(0);
        break;
      }
      case 'unfreeze': {
        const removed = clearFreeze(cliProjectRoot());
        process.stdout.write(removed ? 'Freeze lifted.\n' : 'No active freeze found.\n');
        process.exit(0);
        break;
      }
      case 'verify': {
        const cwd = positional[0] || cliProjectRoot();
        const res = runVerify({
          cmd: typeof flags.cmd === 'string' ? flags.cmd : undefined,
          tasksFile: typeof flags.tasks === 'string' ? path.resolve(positional[0] || '.', flags.tasks) : undefined,
          taskId: typeof flags['task-id'] === 'string' ? flags['task-id'] : undefined,
          cwd
        });
        process.stdout.write(formatVerifyResult(res));
        process.exit(res.passed ? 0 : 1);
        break;
      }
      case 'loop': {
        const res = runLoop(positional[0], {
          maxIterations: flags['max-iterations'] ? Number.parseInt(flags['max-iterations'], 10) : 10,
          maxConsecutiveFailures: flags['max-consecutive-failures']
            ? Number.parseInt(flags['max-consecutive-failures'], 10)
            : 2,
          metricCmd: typeof flags['metric-cmd'] === 'string' ? flags['metric-cmd'] : undefined,
          metricGoal: typeof flags['metric-goal'] === 'string' ? flags['metric-goal'] : 'higher',
          holdoutCmd: typeof flags['holdout-cmd'] === 'string' ? flags['holdout-cmd'] : undefined,
          revertOnRegress: Boolean(flags['revert-on-regress']),
          allowUndeclaredFiles: Boolean(flags['allow-undeclared-files']),
          agentCmd: typeof flags['agent-cmd'] === 'string' ? flags['agent-cmd'] : undefined,
          dryRun: Boolean(flags['dry-run'])
        });
        process.stdout.write(formatLoopSummary(res));
        process.exit(!res.dryRun && (res.circuitBreakerTripped || res.completedCount < res.totalTasks) ? 1 : 0);
        break;
      }
      case 'bench': {
        process.exitCode = benchCommand(positional, flags);
        break;
      }
      case 'walls': {
        const sub = positional[0];
        if (sub === 'baseline' || sub === 'prune') {
          const result = writeWallsBaseline(positional[1] || cliProjectRoot(), {prune:sub === 'prune'});
          console.log(flags.json ? JSON.stringify(result) : result.count + ' entries written to ' + result.dest + '. Review and commit the file.');
          process.exit(0);
        }
        if (sub === 'init') {
          const res = initWalls(positional[1] || cliProjectRoot(), { force: Boolean(flags.force) });
          process.stdout.write(`Walls config ${res.status}: ${res.dest}\n`);
          process.exit(0);
        }
        const target = positional[0] === 'check' ? positional[1] : positional[0];
        const report = checkWalls(target || cliProjectRoot(), {diffOnly:Boolean(flags.diff), base:flags.base});
        process.stdout.write(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatWallsReport(report));
        process.exit(report.ok ? 0 : 1);
        break;
      }
      case 'garden': {
        const report = runGarden(positional[0] || process.cwd(), { diffOnly: Boolean(flags.diff) });
        process.stdout.write(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatGardenReport(report));
        process.exit(flags.strict && report.highCount > 0 ? 1 : 0);
        break;
      }
      case 'blast-radius': {
        const report = runBlastRadius(cliProjectRoot(), { baseRef: positional[0] || null });
        process.stdout.write(
          flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatBlastRadiusReport(report)
        );
        process.exit(0);
        break;
      }
      case 'arena': {
        const sub = positional[0] || '';
        const slug = positional[1];
        if (sub === 'init') {
          const res = initArena(slug, {
            cwd: process.cwd(),
            brief: typeof flags.brief === 'string' ? flags.brief : '',
            candidates: flags.candidates ? Number.parseInt(String(flags.candidates), 10) : 2,
            base: typeof flags.base === 'string' ? flags.base : 'HEAD',
            verifyCmd: typeof flags['verify-cmd'] === 'string' ? flags['verify-cmd'] : undefined,
            holdoutCmd: typeof flags['holdout-cmd'] === 'string' ? flags['holdout-cmd'] : undefined
          });
          process.stdout.write(
            `Arena "${slug}" initialized (${res.manifest.slots.length} isolated slots):\n` +
              res.manifest.slots.map((s) => `  - ${s.slotId}: ${s.worktreePath} (${s.branch})`).join('\n') +
              '\nNext: execute workers with `fork_turns: "none"` reading only `BRIEF.md`, then run `wallstack arena score ' + slug + '`.\n'
          );
        } else if (sub === 'score') {
          const report = scoreArena(slug, { cwd: process.cwd() });
          process.stdout.write(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatArenaScore(report));
          if (!report.winnerSlot) process.exit(1);
        } else if (sub === 'cleanup') {
          const res = cleanupArena(slug, { cwd: process.cwd() });
          process.stdout.write(
            `Cleaned arena "${res.slug}" (removed ${res.removedWorktrees.length} worktree(s), preserved reports in ${res.arenaDir}).\n`
          );
        } else {
          throw new Error(`Unknown arena subcommand "${sub}". Use: init | score | cleanup.`);
        }
        process.exit(0);
        break;
      }
      case 'trace': {
        const rolloutFile = positional[0] || discoverLatestCodexRollout(process.cwd());
        const ctxWindow = flags['context-window']
          ? Number.parseInt(String(flags['context-window']), 10)
          : 200_000;
        const report = analyzeCodexRollout(rolloutFile, { contextWindow: ctxWindow });
        process.stdout.write(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatTraceReport(report));
        process.exit(report.verdict === 'TRUSTWORTHY' ? 0 : 1);
        break;
      }
      case 'browse': {
        const sub = positional[0] || 'status';
        const out = (data, msg) => process.stdout.write(flags.json ? `${JSON.stringify(data, null, 2)}\n` : `${msg}\n`);
        if (sub === 'start') { const s = await startBrowse({ cwd: process.cwd(), port: flags.port ? Number.parseInt(String(flags.port), 10) : 0 }); out(s, `Chrome CDP started on port ${s.port} (pid=${s.pid})`); }
        else if (sub === 'goto') { const r = await browseGoto({ cwd: process.cwd(), url: positional[1] }); out(r, `Loaded ${r.url} — "${r.title}" (consoleErrors=${r.consoleErrors.length}, exceptions=${r.exceptions.length})`); if (r.consoleErrors.length || r.exceptions.length) process.exit(1); }
        else if (sub === 'text') { const r = await browseText({ cwd: process.cwd(), selector: positional[1] || 'body' }); out(r, r.text); }
        else if (sub === 'click') { const r = await browseClick({ cwd: process.cwd(), selector: positional[1] }); out(r, `Clicked <${r.tag}> "${r.text}"`); }
        else if (sub === 'eval') { process.stdout.write(`${JSON.stringify(await browseEvaluate({ cwd: process.cwd(), expression: positional[1] }), null, 2)}\n`); }
        else if (sub === 'screenshot') { const r = await browseScreenshot({ cwd: process.cwd(), out: positional[1] }); out(r, `Screenshot saved -> ${r.path} (${r.bytes} bytes)`); }
        else if (sub === 'status') { const r = await browseStatus({ cwd: process.cwd() }); out(r, r.running ? `Browser RUNNING on port ${r.session.port} (${r.version})` : 'Browser STOPPED'); }
        else if (sub === 'stop') { const r = await stopBrowse({ cwd: process.cwd() }); process.stdout.write(r.stopped ? `Browser stopped (pid=${r.pid}).\n` : 'No active browser session.\n'); }
        else throw new Error(`Unknown browse subcommand "${sub}". Use: start | goto | text | click | eval | screenshot | status | stop.`);
        process.exit(0);
        break;
      }
      case 'model-check': {
        if (positional[0] === 'init') {
          const res = initStateMachineSpec(positional[1], { cwd: process.cwd(), force: Boolean(flags.force) });
          process.stdout.write(`State-machine spec ${res.status}: ${res.dest}\n`);
          process.exit(0);
        }
        const report = await modelCheckSpec(positional[0], {
          cwd: process.cwd(),
          maxStates: flags['max-states'] ? Number.parseInt(String(flags['max-states']), 10) : 5000,
          checkDeadlock: !flags['no-deadlock'],
          expectFail: Boolean(flags['expect-fail']),
          outDir: typeof flags['out-dir'] === 'string' ? flags['out-dir'] : undefined
        });
        process.stdout.write(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatModelCheckReport(report));
        process.exit(report.ok ? 0 : 1);
        break;
      }
      case 'intake': {
        const sub = positional[0] || '';
        if (sub === 'init-features') {
          const res = initFeatureMaps(process.cwd(), { force: Boolean(flags.force) });
          process.stdout.write(`Feature maps ready at ${res.featuresDir} (${res.created.length} file(s) written)\n`);
        } else if (sub === 'triage') {
          const report = triageIssue({
            cwd: process.cwd(),
            issueNumber: positional[1],
            issueFile: typeof flags['issue-file'] === 'string' ? flags['issue-file'] : undefined,
            createDelta: Boolean(flags['create-delta']),
            force: Boolean(flags.force)
          });
          process.stdout.write(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatIntakeReport(report));
        } else {
          throw new Error(`Unknown intake subcommand "${sub}". Use: init-features | triage.`);
        }
        process.exit(0);
        break;
      }
      case 'validate': {
        const res = runValidate(positional[0] || undefined);
        process.stdout.write(formatValidateResult(res));
        process.exit(res.ok ? 0 : 1);
        break;
      }
      default: {
        process.stderr.write(`Unknown command: "${command}"\nRun \`wallstack --help\` for usage.\n`);
        process.exit(1);
      }
    }
  } catch (err) {
    process.stderr.write(`[wallstack error] ${err.message}\n`);
    process.exit(1);
  }
}

main();
