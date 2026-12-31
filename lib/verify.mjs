import { changedFiles, writeEvidence } from '../.codex/hooks/evidence.mjs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { reviewContext } from '../.codex/hooks/wall-policy.mjs';
import { runGarden } from './garden.mjs';
import {
  computeTreeFingerprint,
  isIgnoredFsEntry,
  readJsonSafe
} from './paths.mjs';
import { checkWalls } from './walls.mjs';

function normalizeRel(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function isDeclaredFile(changedRel, declaredList) {
  const normChanged = normalizeRel(changedRel);
  for (const rawDeclared of declaredList) {
    const normDecl = normalizeRel(rawDeclared);
    if (!normDecl) continue;
    if (normChanged === normDecl || normChanged.startsWith(`${normDecl}/`)) {
      return true;
    }
  }
  return false;
}

export function checkFileInventory(cwd, tasksFileInput, { taskId } = {}) {
  const resolvedCwd = path.resolve(cwd);
  const tasksPath = path.resolve(resolvedCwd, tasksFileInput);
  const data = readJsonSafe(tasksPath);
  if (!data || !Array.isArray(data.tasks)) {
    throw new Error(`Invalid or missing tasks.json for inventory check: ${tasksPath}`);
  }

  const relevantTasks = taskId
    ? data.tasks.filter((t) => t.id === taskId)
    : data.tasks;

  const declared = [
    ...new Set(
      relevantTasks.flatMap((t) => (Array.isArray(t.files) ? t.files : [])).map(normalizeRel)
    )
  ].filter(Boolean);

  const unavailable = { checked:false, ok:false, declared, changed:[], undeclared:[] };
  if (!declared.length) return { ...unavailable, error:'No declared files for the selected task' };
  let changed;
  try {
    const excluded = /^\.wallstack\/(?:loop-logs|changes|bench-results)\//;
    changed = changedFiles(resolvedCwd).map(({file}) => file)
      .filter(file => !isIgnoredFsEntry(path.basename(file)) && !excluded.test(file));
  } catch {
    return { ...unavailable, error:'Git inventory unavailable' };
  }

  const undeclared = changed.filter((f) => !isDeclaredFile(f, declared));
  return {
    checked: true,
    ok: undeclared.length === 0,
    tasksPath,
    declared,
    changed,
    undeclared
  };
}

export function runVerify(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const review = reviewContext(cwd, options);
  const command = options.cmd || review.config.verifyCommand;
  const startedAt = Date.now();
  const before = computeTreeFingerprint(cwd);

  let commandPassed = false;
  let exitCode = 0;
  let output = '';

  try {
    output = execSync(command, {
      cwd,
      encoding: 'utf8',
      // Native builds and verbose test runners often exceed Node's 1 MiB default.
      maxBuffer: 64 * 1024 * 1024,
      stdio: 'pipe'
    });
    commandPassed = true;
  } catch (err) {
    commandPassed = false;
    exitCode = typeof err.status === 'number' ? err.status : 1;
    output = `${err.code === 'ENOBUFS' ? 'Verification output exceeded 64 MiB. Use a quieter test command.\n' : ''}${err.stdout || ''}${err.stderr || ''}`;
  }

  let inventory = null;
  if (options.tasksFile) {
    inventory = checkFileInventory(cwd, options.tasksFile, { taskId: options.taskId });
  }

  const diffOnly = Boolean(options.diff);
  const walls = checkWalls(cwd, { review, diffOnly });
  const garden = options.garden ? runGarden(cwd, { review, diffOnly, walls }) : null;
  const inventoryPassed = inventory ? inventory.ok : true;
  const wallsPassed = walls.ok;
  const tree = computeTreeFingerprint(cwd);
  const snapshotError = !before || !tree ? 'Git snapshot unavailable'
    : before.fingerprint !== tree.fingerprint ? 'Files changed during verification' : null;
  const passed = commandPassed && inventoryPassed && wallsPassed && !garden?.highCount && !snapshotError;
  if (commandPassed && !passed) {
    exitCode = 2;
  }

  const durationMs = Date.now() - startedAt;
  const record = {
    reviewCommit: review.base?.commit ?? null,
    diffOnly,
    snapshotError,
    command,
    passed,
    commandPassed,
    inventoryPassed,
    wallsPassed,
    wallViolations: walls.violations.length,
    undeclaredFiles: inventory?.undeclared || [],
    exitCode,
    durationMs,
    fingerprint: tree ? tree.fingerprint : null,
    dirtyCount: tree?.dirtyCount ?? null,
    timestamp: new Date().toISOString()
  };

  writeEvidence(cwd, record);

  return { ...record, inventory, walls, garden, output };
}

export function formatVerifyResult(res) {
  const status = res.passed ? 'PASSED' : `FAILED (exit ${res.exitCode})`;
  const lines = [
    `WallStack Verify — ${status} in ${res.durationMs}ms`,
    `Command: ${res.command}`,
    `Fingerprint: ${res.fingerprint || 'non-git'}`,
    'Recorded: .wallstack/.last-verified'
  ];

  if (res.snapshotError) lines.push(res.snapshotError);
  if (res.inventory?.error) lines.push(res.inventory.error);
  if (res.inventory?.checked) {
    lines.push(
      `File Inventory: ${res.inventory.ok ? 'PASS' : `FAIL (${res.inventory.undeclared.length} undeclared file(s))`}`
    );
    for (const file of res.inventory.undeclared) {
      lines.push(`  - undeclared edit: ${file}`);
    }
  }

  if (res.walls?.configured) {
    lines.push(
      `Architecture Walls: ${res.walls.ok ? `PASS (${res.walls.rulesCount} rules)` : `FAIL (${res.walls.violations.length} violation(s))`}`
    );
    for (const v of res.walls.violations) {
      lines.push(`  - [${v.ruleId}] ${v.file}:${v.line}: ${v.message}`);
    }
  }

  if (!res.commandPassed && res.output) {
    lines.push('', 'Output:', res.output.trim().slice(0, 2000));
  }
  return `${lines.join('\n')}\n`;
}
