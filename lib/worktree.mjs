import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { safeGit } from './paths.mjs';

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,80}$/;

function assertGitRepo(cwd) {
  const top = safeGit(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) {
    throw new Error(`Not inside a git repository: ${cwd}`);
  }
  return top.trim();
}

export function parseWorktreePorcelain(output) {
  const worktrees = [];
  let current = null;
  for (const rawLine of (output || '').replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line) {
      if (current) worktrees.push(current);
      current = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      current = { path: line.slice(9).trim(), head: '', branch: null, detached: false, prunable: false };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice(5).trim().slice(0, 8);
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    } else if (current && line === 'detached') {
      current.detached = true;
    } else if (current && line.startsWith('prunable')) {
      current.prunable = true;
    }
  }
  if (current) worktrees.push(current);
  return worktrees;
}

export function listWorktrees(cwdInput = process.cwd()) {
  const root = assertGitRepo(path.resolve(cwdInput));
  const raw = execFileSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: root,
    encoding: 'utf8'
  });
  const parsed = parseWorktreePorcelain(raw);
  return parsed.map((wt, idx) => {
    const exists = fs.existsSync(wt.path);
    const dirtyCount = exists
      ? (safeGit(wt.path, ['status', '--porcelain']) || '')
          .split('\n')
          .filter((l) => l.trim()).length
      : 0;
    return {
      ...wt,
      isPrimary: idx === 0,
      exists,
      dirtyCount
    };
  });
}

export function createWorktree(slug, options = {}) {
  if (!slug || !SLUG_RE.test(slug)) {
    throw new Error(`Invalid worktree slug "${slug || ''}".`);
  }
  const root = assertGitRepo(path.resolve(options.cwd || process.cwd()));
  const repoName = path.basename(root);
  const safeFolderSlug = slug.replace(/\//g, '-');
  const destPath = options.dir
    ? path.resolve(root, options.dir)
    : path.resolve(path.dirname(root), `${repoName}-${safeFolderSlug}`);
  const branchName = options.branch || (slug.includes('/') ? slug : `feat/${slug}`);
  const baseRef = options.base || 'HEAD';

  if (fs.existsSync(destPath)) {
    throw new Error(`Target worktree path already exists: ${destPath}`);
  }

  execFileSync('git', ['worktree', 'add', '-b', branchName, destPath, baseRef], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe'
  });

  return { root, destPath, branchName, baseRef };
}

export function auditWorktrees(cwdInput = process.cwd()) {
  const root = assertGitRepo(path.resolve(cwdInput));
  const worktrees = listWorktrees(root);
  const mergedRaw = safeGit(root, ['branch', '--merged']) || '';
  const mergedBranches = new Set(
    mergedRaw
      .split('\n')
      .map((l) => l.replace(/^[*+\s]+/, '').trim())
      .filter(Boolean)
  );

  const findings = [];
  for (const wt of worktrees) {
    if (wt.isPrimary) continue;
    const isMerged = Boolean(wt.branch) && mergedBranches.has(wt.branch) && wt.branch !== 'main' && wt.branch !== 'master';
    if (wt.prunable || !wt.exists) {
      findings.push({ type: 'prunable', path: wt.path, branch: wt.branch, detail: 'Missing directory — safe to prune' });
    } else if (isMerged && wt.dirtyCount === 0) {
      findings.push({ type: 'merged-clean', path: wt.path, branch: wt.branch, detail: 'Branch already merged & working tree clean' });
    } else if (wt.dirtyCount > 0) {
      findings.push({ type: 'dirty', path: wt.path, branch: wt.branch, detail: `${wt.dirtyCount} uncommitted change(s)` });
    }
  }

  return { root, worktrees, findings };
}

export function pruneWorktrees(options = {}) {
  const root = assertGitRepo(path.resolve(options.cwd || process.cwd()));
  const dryRun = Boolean(options.dryRun);
  const audit = auditWorktrees(root);
  const removed = [];

  if (!dryRun) {
    execFileSync('git', ['worktree', 'prune'], { cwd: root, stdio: 'ignore' });
  }

  for (const finding of audit.findings) {
    if (finding.type === 'merged-clean') {
      if (!dryRun) {
        execFileSync('git', ['worktree', 'remove', finding.path], { cwd: root, stdio: 'pipe' });
      }
      removed.push(finding);
    }
  }

  return { root, dryRun, removed, remainingFindings: audit.findings.filter((f) => f.type !== 'merged-clean') };
}

export function formatWorktreeList(worktrees) {
  const lines = [`WallStack Worktrees (${worktrees.length})`, ''];
  for (const wt of worktrees) {
    const label = wt.branch || '(detached)';
    const role = wt.isPrimary ? 'primary' : 'linked';
    const state = !wt.exists ? 'MISSING' : wt.dirtyCount > 0 ? `${wt.dirtyCount} dirty` : 'clean';
    lines.push(`  [${role}] ${label} @ ${wt.head} (${state}) -> ${wt.path}`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatWorktreeAudit(audit) {
  const lines = [`WallStack Worktree Audit — ${audit.worktrees.length} worktree(s)`, ''];
  if (audit.findings.length === 0) {
    lines.push('  All linked worktrees look healthy.');
  } else {
    for (const f of audit.findings) {
      lines.push(`  [${f.type.toUpperCase()}] ${f.branch || '(detached)'} (${f.path}): ${f.detail}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
