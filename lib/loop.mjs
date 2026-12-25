import { openAttempt } from './attempt.mjs';
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, writeJson } from './paths.mjs';
import { checkFileInventory } from './verify.mjs';
import { checkWalls } from './walls.mjs';

export function pickNextReadyTask(tasks) {
  const pending = tasks.filter((t) => t.status !== 'done');
  if (pending.length === 0) return null;
  const doneIds = new Set(tasks.filter((t) => t.status === 'done').map((t) => t.id));
  const ready = pending.find((t) => {
    const deps = Array.isArray(t.dependsOn) ? t.dependsOn : [];
    return deps.every((depId) => doneIds.has(depId));
  });
  if (!ready) {
    throw new Error(
      `Task DAG blocked or cyclic: pending task(s) [${pending.map((t) => t.id).join(', ')}] have unsatisfied dependsOn edges.`
    );
  }
  return ready;
}

export function buildMinimalTaskContract(task, changeName, metricInfo = null) {
  const filesList = Array.isArray(task.files) && task.files.length > 0
    ? task.files.map((f) => `- ${f}`).join('\n')
    : '- Determine exact minimal target files';
  const criteriaList = Array.isArray(task.acceptanceCriteria) && task.acceptanceCriteria.length > 0
    ? task.acceptanceCriteria.map((c) => `- ${c}`).join('\n')
    : '- Satisfy the task title with real behavior and tests';

  const lines = [
    `Execute ONE atomic task from change "${changeName || 'active'}" under a Minimal Contract:`,
    '',
    `Task ID: ${task.id}`,
    `Title: ${task.title}`,
    '',
    'Allowed / Target Files (strict inventory boundary):',
    filesList,
    '',
    'Immutable Acceptance Criteria (do NOT weaken):',
    criteriaList,
    '',
    `Required Verification Command: \`${task.verificationCommand || 'npm test'}\``
  ];

  if (metricInfo) {
    lines.push(
      `Optimization Metric: \`${metricInfo.cmd}\` (goal: ${metricInfo.goal}, current best: ${metricInfo.best})`
    );
  }

  lines.push(
    '',
    'Rules:',
    '1. Begin with a 2-line Task Restatement (goal + verification oracle).',
    '2. Apply Red-Green TDD: establish a failing test before editing production logic.',
    '3. Limit changes to the declared target files. Keep the diff focused.',
    '4. Never skip tests (.skip/xit) or bypass hooks (--no-verify).',
    '5. Run the verification command after your final edit and report concrete results.'
  );

  return lines.join('\n');
}

function runVerification(command, cwd) {
  try {
    const stdout = execSync(command, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe'
    });
    return { passed: true, exitCode: 0, output: stdout };
  } catch (err) {
    return {
      passed: false,
      exitCode: typeof err.status === 'number' ? err.status : 1,
      output: `${err.stdout || ''}${err.stderr || ''}`
    };
  }
}

export function measureMetric(metricCmd, cwd) {
  try {
    const stdout = execSync(metricCmd, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe'
    }).trim();
    const matches = stdout.match(/-?\d+(?:\.\d+)?/g);
    if (!matches || matches.length === 0) {
      return { ok: false, value: null, error: `No numeric metric found in output: "${stdout.slice(0, 120)}"` };
    }
    const value = Number.parseFloat(matches[matches.length - 1]);
    return Number.isFinite(value)
      ? { ok: true, value, raw: stdout }
      : { ok: false, value: null, error: 'Parsed metric is not finite' };
  } catch (err) {
    return { ok: false, value: null, error: err.message };
  }
}

function isMetricImproved(candidate, best, goal) {
  if (best === null || best === undefined) return true;
  return goal === 'lower' ? candidate < best : candidate > best;
}

function parseAgentCommand(agentCmdStr, defaultBin, defaultArgs) {
  if (!agentCmdStr) return { bin: defaultBin, args: defaultArgs };
  const parts = agentCmdStr.trim().split(/\s+/).filter(Boolean);
  return { bin: parts[0], args: parts.slice(1) };
}

function writeLedger(logsDir, changeName, history, baselineMetric, metricGoal) {
  const lines = [
    `# WallStack Loop Ledger — ${changeName}`,
    '',
    baselineMetric !== null ? `- **Baseline Metric (${metricGoal}):** ${baselineMetric}` : '- **Mode:** Atomic Task Execution',
    '',
    '| Iter | Task | Verify | Walls | Inventory | Holdout | Metric | Decision | Duration |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |'
  ];
  for (const h of history) {
    const metricCell = h.metric !== null && h.metric !== undefined ? String(h.metric) : 'n/a';
    const holdoutCell = h.holdoutChecked ? (h.holdoutOk ? 'PASS' : 'FAIL') : 'n/a';
    const wallsCell = h.wallsChecked ? (h.wallsOk ? 'PASS' : 'FAIL') : 'n/a';
    lines.push(
      `| ${h.iteration} | ${h.taskId} | ${h.verified ? 'PASS' : 'FAIL'} | ${wallsCell} | ${h.inventoryOk ? 'PASS' : 'DRIFT'} | ${holdoutCell} | ${metricCell} | ${h.decision} | ${h.durationMs}ms |`
    );
  }
  fs.writeFileSync(path.join(logsDir, 'ledger.md'), `${lines.join('\n')}\n`, 'utf8');
}

export function runLoop(tasksFileInput, options = {}) {
  if (!tasksFileInput) {
    throw new Error('Missing tasks file path: `wallstack loop <path/to/tasks.json>`');
  }

  const cwd = path.resolve(options.cwd || process.cwd());
  const tasksPath = path.resolve(cwd, tasksFileInput);
  const data = readJsonSafe(tasksPath);
  if (!data || !Array.isArray(data.tasks)) {
    throw new Error(`Invalid or missing tasks.json at ${tasksPath}`);
  }

  const maxIterations = Number.isInteger(options.maxIterations) ? options.maxIterations : 10;
  const maxConsecutiveFailures = Number.isInteger(options.maxConsecutiveFailures)
    ? options.maxConsecutiveFailures
    : 2;
  const dryRun = Boolean(options.dryRun);
  const metricCmd = typeof options.metricCmd === 'string' && options.metricCmd.trim() ? options.metricCmd.trim() : null;
  const metricGoal = options.metricGoal === 'lower' ? 'lower' : 'higher';
  const holdoutCmd = typeof options.holdoutCmd === 'string' && options.holdoutCmd.trim() ? options.holdoutCmd.trim() : null;
  const revertOnRegress = Boolean(options.revertOnRegress);
  const allowUndeclaredFiles = Boolean(options.allowUndeclaredFiles);

  const { bin: agentBin, args: agentArgs } = parseAgentCommand(
    options.agentCmd,
    options.agentBin || 'codex',
    Array.isArray(options.agentArgs) ? options.agentArgs : ['exec', '--sandbox', 'workspace-write']
  );

  const ids = new Set();
  for (const task of data.tasks) {
    if (!/^[\w.-]+$/.test(task.id || '') || ids.has(task.id)) throw new Error('Invalid or duplicate task ID');
    ids.add(task.id);
  }
  const pending = data.tasks.filter((t) => t.status !== 'done');
  if (dryRun) {
    const planned = pending.slice(0, maxIterations).map((task) => ({
      id: task.id,
      title: task.title,
      verificationCommand: task.verificationCommand || 'npm test',
      declaredFiles: Array.isArray(task.files) ? task.files : [],
      contract: buildMinimalTaskContract(
        task,
        data.change,
        metricCmd ? { cmd: metricCmd, goal: metricGoal, best: 'measured-at-runtime' } : null
      )
    }));
    return {
      dryRun: true,
      tasksPath,
      change: data.change || path.basename(path.dirname(tasksPath)),
      totalTasks: data.tasks.length,
      pendingCount: pending.length,
      maxIterations,
      maxConsecutiveFailures,
      metricCmd,
      metricGoal,
      holdoutCmd,
      revertOnRegress,
      allowUndeclaredFiles,
      planned
    };
  }

  const logsDir = path.join(cwd, '.wallstack', 'loop-logs');
  fs.mkdirSync(logsDir, { recursive: true });

  let baselineMetric = null;
  let bestMetric = null;
  if (metricCmd) {
    const initial = revertOnRegress ? openAttempt(cwd) : null;
    let baseline;
    try {
      baseline = measureMetric(metricCmd, initial?.workspace || cwd);
    } finally {
      initial?.dispose();
    }
    if (!baseline.ok) {
      throw new Error(`Baseline --metric-cmd failed: ${baseline.error}`);
    }
    baselineMetric = baseline.value;
    bestMetric = baseline.value;
  }

  const history = [];
  let consecutiveFailures = 0;
  let iterations = 0;
  let circuitBreakerTripped = false;

  while (iterations < maxIterations) {
    const nextTask = pickNextReadyTask(data.tasks);
    if (!nextTask) break;

    iterations++;
    const contract = buildMinimalTaskContract(
      nextTask,
      data.change,
      metricCmd ? { cmd: metricCmd, goal: metricGoal, best: bestMetric } : null
    );
    const startedAt = Date.now();
    const attempt = revertOnRegress ? openAttempt(cwd) : null;
    try {
      const agentRun = spawnSync(agentBin, [...agentArgs, contract], {
        cwd: attempt?.workspace || cwd,
        encoding: 'utf8',
        stdio: 'pipe'
      });

      if (agentRun.error) {
        throw new Error(
          `Failed to launch agent binary "${agentBin}": ${agentRun.error.message}. Use --dry-run or install Codex CLI.`
        );
      }

      const verifyCmd = nextTask.verificationCommand || 'npm test';
      const inventory = attempt ? attempt.collect(nextTask, allowUndeclaredFiles) : allowUndeclaredFiles
        ? { checked: false, ok: true, undeclared: [] }
        : checkFileInventory(cwd, tasksPath, { taskId: nextTask.id });

      const verifyDir = attempt ? attempt.grade('verify') : cwd;
      const walls = checkWalls(verifyDir);
      const verify = runVerification(verifyCmd, verifyDir);
      let metricValue = null;
      let metricImproved = true;
      if (metricCmd && verify.passed && walls.ok && inventory.ok) {
        const measured = measureMetric(metricCmd, attempt ? attempt.grade('metric') : cwd);
        metricValue = measured.value;
        metricImproved = measured.ok && isMetricImproved(measured.value, bestMetric, metricGoal);
      }

      const visiblePassed =
        (agentRun.status ?? 1) === 0 &&
        verify.passed &&
        walls.ok &&
        inventory.ok &&
        metricImproved;

      // Never expose holdoutCmd in the worker prompt; run it strictly after visible checks pass.
      let holdout = null;
      if (holdoutCmd && visiblePassed) {
        holdout = runVerification(holdoutCmd, attempt ? attempt.grade('holdout') : cwd);
      }
      const holdoutOk = holdout ? holdout.passed : true;
      const succeeded = visiblePassed && holdoutOk;

      let decision = succeeded ? 'KEEP' : 'FAIL';
      if (succeeded) {
        if (metricValue !== null) bestMetric = metricValue;
        attempt?.commit(nextTask);
        nextTask.status = 'done';
        nextTask.completedAt = new Date().toISOString();
        if (metricValue !== null) nextTask.metric = metricValue;
        writeJson(tasksPath, data);
        consecutiveFailures = 0;
      } else {
        if (visiblePassed && !holdoutOk) {
          // Historical ledger code records disagreement, not intent.
          decision = attempt ? 'REVERTED_REWARD_HACK' : 'FAIL_HOLDOUT';
        } else if (revertOnRegress) {
          decision = 'REVERTED';
        }
        consecutiveFailures++;
      }

      const entry = {
        iteration: iterations,
        taskId: nextTask.id,
        title: nextTask.title,
        agentExitCode: agentRun.status ?? 1,
        verifyCommand: verifyCmd,
        verified: verify.passed,
        wallsChecked: walls.configured,
        wallsOk: walls.ok,
        wallViolations: walls.violations.length,
        inventoryOk: inventory.ok,
        undeclaredFiles: inventory.undeclared,
        holdoutChecked: Boolean(holdout),
        holdoutOk,
        metric: metricValue,
        metricImproved,
        decision,
        durationMs: Date.now() - startedAt,
        timestamp: new Date().toISOString()
      };
      history.push(entry);

      writeJson(
        path.join(logsDir, `iter-${String(iterations).padStart(2, '0')}-${nextTask.id}.json`),
        {
          ...entry,
          agentStdout: (agentRun.stdout || '').slice(0, 4000),
          verifyOutput: verify.output.slice(0, 4000),
          holdoutOutput: holdout ? holdout.output.slice(0, 4000) : ''
        }
      );

      if (!succeeded && consecutiveFailures >= maxConsecutiveFailures) {
        circuitBreakerTripped = true;
        break;
      }
    } finally {
      attempt?.dispose();
    }
  }

  writeLedger(logsDir, data.change || 'active', history, baselineMetric, metricGoal);

  return {
    dryRun: false,
    tasksPath,
    change: data.change || 'active',
    iterations,
    completedCount: data.tasks.filter((t) => t.status === 'done').length,
    totalTasks: data.tasks.length,
    baselineMetric,
    bestMetric,
    metricGoal: metricCmd ? metricGoal : null,
    circuitBreakerTripped,
    history
  };
}

export function formatLoopSummary(res) {
  if (res.dryRun) {
    const lines = [
      `WallStack Loop (DRY RUN) — change="${res.change}"`,
      `Tasks: ${res.pendingCount} pending of ${res.totalTasks} total (maxIterations=${res.maxIterations}, circuitBreaker=${res.maxConsecutiveFailures})`
    ];
    if (res.metricCmd) {
      lines.push(
        `Hillclimbing Mode: metric="${res.metricCmd}" (goal=${res.metricGoal}, revertOnRegress=${res.revertOnRegress})`
      );
    }
    if (res.holdoutCmd) {
      lines.push(`Holdout Anti-Reward-Hacking Gate: "${res.holdoutCmd}"`);
    }
    lines.push(`File Inventory Gate: ${res.allowUndeclaredFiles ? 'DISABLED' : 'ENABLED (strict declared files)'}`, '');
    for (const item of res.planned) {
      lines.push(`- [${item.id}] ${item.title}`);
      lines.push(`    verify: ${item.verificationCommand}`);
      if (item.declaredFiles.length > 0) {
        lines.push(`    files:  ${item.declaredFiles.join(', ')}`);
      }
    }
    lines.push('', 'Dry run complete. Remove --dry-run to execute fresh-context `codex exec` iterations.');
    return `${lines.join('\n')}\n`;
  }

  const lines = [
    `WallStack Loop Complete — change="${res.change}"`,
    `Progress: ${res.completedCount}/${res.totalTasks} tasks done in ${res.iterations} iteration(s)`
  ];
  if (res.baselineMetric !== null && res.baselineMetric !== undefined) {
    lines.push(`Metric (${res.metricGoal}): baseline=${res.baselineMetric} -> best=${res.bestMetric}`);
  }
  lines.push('Ledger: .wallstack/loop-logs/ledger.md');
  if (res.circuitBreakerTripped) {
    lines.push(
      'CIRCUIT BREAKER TRIPPED: Consecutive failures reached threshold. Inspect `.wallstack/loop-logs/` and challenge the underlying assumption before retrying.'
    );
  }
  return `${lines.join('\n')}\n`;
}
