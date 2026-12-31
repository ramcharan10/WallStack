import path from 'node:path';
import { runGarden } from './garden.mjs';
import { runVerify } from './verify.mjs';
import { checkWalls } from './walls.mjs';
import { reviewContext } from '../.codex/hooks/wall-policy.mjs';

export function runCheck(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  if (!options.wallsOnly) {
    const verify = runVerify({ ...options, cwd });
    return { cwd, ok: verify.passed, walls: verify.walls, verify, garden: verify.garden };
  }

  const review = reviewContext(cwd, options);
  const diffOnly = Boolean(options.diff);
  const walls = checkWalls(cwd, { review, diffOnly });
  const garden = options.garden ? runGarden(cwd, { review, diffOnly, walls }) : null;
  return { cwd, ok: walls.ok && !garden?.highCount, walls, verify: null, garden };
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
    if (res.verify.inventory?.error) lines.push('    - ' + res.verify.inventory.error);
    for (const file of res.verify.undeclaredFiles) lines.push('    - undeclared edit: ' + file);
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
