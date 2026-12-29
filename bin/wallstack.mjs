#!/usr/bin/env node
import path from 'node:path';
import { cliProjectRoot } from '../.codex/hooks/project-root.mjs';
import { cleanupArena, formatArenaScore, initArena, scoreArena } from '../lib/arena.mjs';
import { formatAuditReport, runAudit } from '../lib/auditor.mjs';
import { benchCommand } from './bench.mjs';
import { printHelp, runHookDispatcher, runPlaybookCommand } from './cli-help.mjs';
import { formatBlastRadiusReport, runBlastRadius } from '../lib/blast-radius.mjs';
import { browseClick, browseEvaluate, browseGoto, browseScreenshot, browseStatus, browseText, startBrowse, stopBrowse } from '../lib/browse.mjs';
import { formatCheckReport, runCheck } from '../lib/check.mjs';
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
import { discoverWalls, formatDiscoverReport, writeDiscoveredWalls } from '../lib/walls-discover.mjs';
import { checkWalls, formatWallsReport, initWalls, writeWallsBaseline } from '../lib/walls.mjs';
import { formatWatchPrReport, runWatchPr } from '../lib/watch-pr.mjs';
import { auditWorktrees, createWorktree, formatWorktreeAudit, formatWorktreeList, listWorktrees, pruneWorktrees } from '../lib/worktree.mjs';

const BOOLEAN_FLAGS = new Set([
  'all', 'force', 'json', 'dry-run', 'status', 'with-workflow', 'configure-codex',
  'no-codex', 'no-walls', 'plugin', 'copy-hooks', 'write', 'off', 'garden', 'walls-only',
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

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '-h' || args[0] === '--help' || args[0] === 'help') {
    printHelp(args.includes('--all') || args.includes('-a'));
    process.exit(0);
  }
  if (args[0] === '-v' || args[0] === '--version') {
    process.stdout.write(`${getPackageVersion()}\n`);
    process.exit(0);
  }

  const command = args[0];
  if (command === 'init' && (args.includes('-h') || args.includes('--help'))) {
    printHelp();
    return;
  }
  if (command === 'hook') {
    runHookDispatcher(args.slice(1));
    return;
  }

  const { positional, flags } = parseFlags(args.slice(1));

  try {
    switch (command) {
      case 'init': {
        const valid = new Set(['scope', 'force', 'plugin', 'copy-hooks', 'with-workflow', 'configure-codex', 'no-codex', 'no-walls', 'verify-cmd']);
        for (const [key, value] of Object.entries(flags)) {
          if (!valid.has(key)) throw new Error(`Unknown init option --${key}. See wallstack init --help.`);
          if (BOOLEAN_FLAGS.has(key) ? value !== true : typeof value !== 'string' || !value.trim()) {
            throw new Error(`Invalid value for --${key}. See wallstack init --help.`);
          }
        }
        if (positional.length > 1 || positional[0]?.startsWith('-')) throw new Error('Usage: wallstack init [dir] [options]');
        const res = runInit({
          scope: typeof flags.scope === 'string' ? flags.scope : 'project',
          force: Boolean(flags.force),
          plugin: Boolean(flags.plugin),
          // npm exec temporarily places the CLI on PATH. Codex starts after that PATH is gone.
          copyHooks: Boolean(flags['copy-hooks']) || (!flags.plugin && process.env.npm_command === 'exec'),
          verifyCommand: flags['verify-cmd'],
          withWorkflow: Boolean(flags['with-workflow']),
          configureCodex: flags['no-codex'] ? false : true,
          noWalls: Boolean(flags['no-walls']),
          cwd: positional[0] || undefined
        });
        process.stdout.write(formatInitSummary(res));
        process.exit(0);
        break;
      }
      case 'check': {
        const cwd = positional[0] || cliProjectRoot();
        const res = runCheck({
          cwd,
          cmd: typeof flags.cmd === 'string' ? flags.cmd : undefined,
          base: typeof flags.base === 'string' ? flags.base : undefined,
          diff: Boolean(flags.diff),
          garden: Boolean(flags.garden),
          wallsOnly: Boolean(flags['walls-only']),
          tasksFile: typeof flags.tasks === 'string' ? path.resolve(positional[0] || '.', flags.tasks) : undefined,
          taskId: typeof flags['task-id'] === 'string' ? flags['task-id'] : undefined
        });
        process.stdout.write(flags.json ? `${JSON.stringify(res, null, 2)}\n` : formatCheckReport(res));
        process.exit(res.ok ? 0 : 1);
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
      case 'playbook': {
        runPlaybookCommand(flags.list ? null : positional[0]);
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
        if (flags.off) {
          const removed = clearFreeze(cliProjectRoot());
          process.stdout.write(removed ? 'Freeze lifted.\n' : 'No active freeze found.\n');
          process.exit(0);
        }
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
          `Freeze activated (enforced on Bash + Codex apply_patch). Allowed paths: ${saved.allowedPaths.join(', ')}\nRun \`wallstack freeze --off\` to lift.\n`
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
        if (sub === 'discover') {
          const targetDir = positional[1] || cliProjectRoot();
          if (flags.write) {
            const written = writeDiscoveredWalls(targetDir, { force: Boolean(flags.force) });
            process.stdout.write(
              flags.json
                ? `${JSON.stringify(written, null, 2)}\n`
                : `${formatDiscoverReport(written.discovered)}\nWalls policy ${written.status}: ${written.dest}\nReview and commit this file.\n`
            );
          } else {
            const report = discoverWalls(targetDir);
            process.stdout.write(flags.json ? `${JSON.stringify(report, null, 2)}\n` : formatDiscoverReport(report));
          }
          process.exit(0);
        }
        if (sub === 'baseline' || sub === 'prune') {
          const result = writeWallsBaseline(positional[1] || cliProjectRoot(), { prune: sub === 'prune' });
          console.log(flags.json ? JSON.stringify(result) : result.count + ' entries written to ' + result.dest + '. Review and commit the file.');
          process.exit(0);
        }
        if (sub === 'init') {
          const res = initWalls(positional[1] || cliProjectRoot(), { force: Boolean(flags.force) });
          process.stdout.write(`Walls config ${res.status}: ${res.dest}\n`);
          process.exit(0);
        }
        const target = positional[0] === 'check' ? positional[1] : positional[0];
        const report = checkWalls(target || cliProjectRoot(), { diffOnly: Boolean(flags.diff), base: flags.base });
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
