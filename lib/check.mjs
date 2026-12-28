import path from 'node:path';
import { runGarden } from './garden.mjs';
import { runVerify } from './verify.mjs';
import { checkWalls } from './walls.mjs';

export function runCheck(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const includeGarden = Boolean(options.garden);
  const wallsOnly = Boolean(options.wallsOnly);

  const walls = checkWalls(cwd, {
    base: options.base,
    diffOnly: Boolean(options.diff)
  });

  const verify = wallsOnly
    ? null
    : runVerify({
        cwd,
        cmd: options.cmd,
        tasksFile: options.tasksFile,
        taskId: options.taskId
      });

  const garden = includeGarden
    ? runGarden(cwd, { diffOnly: Boolean(options.diff) })
    : null;

  const wallsOk = walls.ok;
  const verifyOk = verify ? verify.passed : true;
  const gardenOk = garden ? garden.highCount === 0 : true;
  const ok = wallsOk && verifyOk && gardenOk;

  return {
    cwd,
    ok,
    walls,
    verify,
    garden
  };
}

export function formatCheckReport(res) {
  const lines = [
    `WallStack Check — ${res.ok ? 'PASS' : 'FAIL'}`,
    `Root: ${res.cwd}`
  ];

  if (res.walls.configured) {
    lines.push(
      `  Walls:    ${res.walls.ok ? `PASS (${res.walls.rulesCount} rules, ${res.walls.filesScanned} files)` : `FAIL (${res.walls.violations.length} violation(s))`}`
    );
    for (const v of res.walls.violations) {
      lines.push(`    - [${v.ruleId}] ${v.file}:${v.line}: ${v.message}`);
      if (v.remediation) lines.push(`      fix: ${v.remediation}`);
    }
  } else {
    lines.push('  Walls:    not configured (run `wallstack init` or `wallstack walls discover --write`)');
  }

  if (res.verify) {
    lines.push(
      `  Verify:   ${res.verify.passed ? `PASS (${res.verify.durationMs}ms)` : `FAIL (exit ${res.verify.exitCode})`} — \`${res.verify.command}\``
    );
    if (res.verify.snapshotError) lines.push(`    - ${res.verify.snapshotError}`);
    if (!res.verify.commandPassed && res.verify.output) {
      lines.push('', 'Verify output:', res.verify.output.trim().slice(0, 1500));
    }
  }

  if (res.garden) {
    lines.push(
      `  Garden:   ${res.garden.highCount === 0 ? 'PASS' : `FAIL (${res.garden.highCount} high finding(s))`} (Entropy ${res.garden.entropyScore}/100)`
    );
  }

  return `${lines.join('\n')}\n`;
}
