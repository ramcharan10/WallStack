import { freshEvidence } from '../.codex/hooks/evidence.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { auditAgentsMd } from './auditor.mjs';
import { listDeltas } from './delta.mjs';
import { getFreezeStatus } from './freeze.mjs';
import { computeTreeFingerprint, readJsonSafe, safeGit } from './paths.mjs';

export function runStatus(targetDirInput = process.cwd()) {
  const cwd = path.resolve(targetDirInput);
  const config = readJsonSafe(path.join(cwd, '.wallstack', 'config.json')) || {};
  const maxLines = Number.isInteger(config.agentsMdMaxLines) ? config.agentsMdMaxLines : 40;

  const branch = (safeGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim() || null;
  const headSha = (safeGit(cwd, ['rev-parse', '--short', 'HEAD']) || '').trim() || null;
  const gitDir = (safeGit(cwd, ['rev-parse', '--git-dir']) || '').trim();
  const isWorktree = gitDir.includes(`${path.sep}worktrees${path.sep}`) || gitDir.includes('/worktrees/');
  const tree = computeTreeFingerprint(cwd);

  const agents = auditAgentsMd(cwd, maxLines);
  const deltas = listDeltas(cwd);
  const freeze = getFreezeStatus(cwd);
  const handoffExists = fs.existsSync(path.join(cwd, '.wallstack', 'handoff.md'));
  const lastVerified = readJsonSafe(path.join(cwd, '.wallstack', '.last-verified'));
  const verifyFresh = freshEvidence(lastVerified, tree, config.verifyCommand || 'npm test');

  const ledgerPath = path.join(cwd, '.wallstack', 'loop-logs', 'ledger.md');
  const hasLedger = fs.existsSync(ledgerPath);
  const wallsCfg = readJsonSafe(path.join(cwd, '.wallstack', 'walls.json'));
  const wallsRulesCount = Array.isArray(wallsCfg?.rules) ? wallsCfg.rules.length : 0;

  return {
    cwd,
    git: {
      branch,
      headSha,
      isWorktree,
      dirtyFiles: tree?.dirtyCount ?? null
    },
    agentsMd: {
      exists: agents.exists,
      lines: agents.lineCount,
      maxLines: agents.maxLines,
      status: agents.status
    },
    deltas,
    freeze: freeze ? freeze.allowedPaths : [],
    frozenPaths: Array.isArray(config.frozenPaths) ? config.frozenPaths : [],
    wallsRulesCount,
    handoffExists,
    verification: lastVerified
      ? {
          passed: lastVerified.passed,
          fresh: verifyFresh,
          command: lastVerified.command,
          timestamp: lastVerified.timestamp
        }
      : null,
    hasLedger
  };
}

export function formatStatusReport(st) {
  const lines = [`WallStack Status — ${st.cwd}`, ''];

  if (st.git.branch) {
    lines.push(
      `  Git:          ${st.git.branch} @ ${st.git.headSha || 'unborn'}${st.git.isWorktree ? ' (worktree)' : ''} | dirty files: ${st.git.dirtyFiles}`
    );
  } else {
    lines.push('  Git:          not a git repository');
  }

  lines.push(
    `  AGENTS.md:    ${st.agentsMd.exists ? `${st.agentsMd.lines}/${st.agentsMd.maxLines} lines (${st.agentsMd.status.toUpperCase()})` : 'missing'}`
  );

  if (st.verification) {
    const label = st.verification.passed
      ? st.verification.fresh
        ? 'PASS (fresh)'
        : 'PASS (stale — edits occurred since verify)'
      : 'FAIL';
    lines.push(`  Verification: ${label} — \`${st.verification.command}\``);
  } else {
    lines.push('  Verification: none recorded (run `wallstack verify`)');
  }

  lines.push(
    `  Freeze:       ${st.freeze.length > 0 ? `ACTIVE (${st.freeze.join(', ')})` : 'inactive'}`
  );
  lines.push(
    `  Walls:        ${st.wallsRulesCount > 0 ? `${st.wallsRulesCount} rule(s) active (.wallstack/walls.json)` : 'not configured (`wallstack walls init`)'}`
  );
  if (st.frozenPaths.length > 0) {
    lines.push(`  Frozen Paths: ${st.frozenPaths.join(', ')}`);
  }
  lines.push(`  Handoff:      ${st.handoffExists ? '.wallstack/handoff.md present' : 'none'}`);
  if (st.hasLedger) {
    lines.push('  Loop Ledger:  .wallstack/loop-logs/ledger.md');
  }

  lines.push('');
  if (st.deltas.active.length === 0) {
    lines.push(`  Active Deltas: none (archived: ${st.deltas.archived.length})`);
  } else {
    lines.push(`  Active Deltas (${st.deltas.active.length}, archived: ${st.deltas.archived.length}):`);
    for (const d of st.deltas.active) {
      lines.push(`    - ${d.slug}: ${d.done}/${d.total} tasks done`);
    }
  }

  return `${lines.join('\n')}\n`;
}
