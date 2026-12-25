import { freshEvidence } from '../.codex/hooks/evidence.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { readWallstackConfig } from '../.codex/hooks/project-config.mjs';
import { auditAgentsMd } from './auditor.mjs';
import { listDeltas } from './delta.mjs';
import { getFreezeStatus } from './freeze.mjs';
import { computeTreeFingerprint, readJsonSafe, safeGit } from './paths.mjs';

export function runStatus(targetDirInput = process.cwd()) {
  const cwd = path.resolve(targetDirInput);
  const config = readWallstackConfig(cwd);
  const maxLines = config.agentsMdMaxLines ?? 40;

  const headSha = (safeGit(cwd, ['rev-parse', '--short', 'HEAD']) || '').trim() || null;
  const branch = safeGit(cwd, ['symbolic-ref', '--short', 'HEAD'])?.trim() || (headSha ? 'HEAD' : null);
  const gitDir = (safeGit(cwd, ['rev-parse', '--git-dir']) || '').trim();
  const isWorktree = gitDir.includes(`${path.sep}worktrees${path.sep}`) || gitDir.includes('/worktrees/');
  const tree = computeTreeFingerprint(cwd);

  const agents = auditAgentsMd(cwd, maxLines);
  const deltas = listDeltas(cwd);
  const freeze = getFreezeStatus(cwd);
  const handoffExists = fs.existsSync(path.join(cwd, '.wallstack', 'handoff.md'));
  const lastVerified = readJsonSafe(path.join(cwd, '.wallstack', '.last-verified'));
  const verifyFresh = freshEvidence(lastVerified, tree, config.verifyCommand);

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
    frozenPaths: config.frozenPaths ?? [],
    wallsRulesCount,
    handoffExists,
    verification: lastVerified
      ? {
          passed: lastVerified.passed,
          fresh: verifyFresh,
          expectedCommand: config.verifyCommand,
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
    const { passed, fresh, command, expectedCommand } = st.verification;
    let label = passed ? 'PASS (fresh)' : 'FAIL';
    if (passed && !fresh) {
      const reason = command !== expectedCommand
        ? `command mismatch, expected \`${expectedCommand}\``
        : st.git.dirtyFiles === null ? 'Git snapshot unavailable' : 'edits occurred since verify';
      label = `PASS (stale — ${reason})`;
    }
    lines.push(`  Verification: ${label} — \`${command}\``);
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
