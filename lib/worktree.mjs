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
  return top.replace(/\n$/, '');
}

export function parseWorktreePorcelain(output) {
  const worktrees = [];
  let current = null;
  const records = output?.includes('\0') ? output.split('\0') : (output || '').split(/\r?\n/);
  for (const line of records) {
    if (!line) {
      if (current) worktrees.push(current);
      current = null;
      continue;
    }
    if (line.startsWith('worktree ')) {
      current = { path: line.slice(9), head: '', branch: null, detached: false, prunable: false, locked: false };
    } else if (current && line.startsWith('HEAD ')) {
      current.head = line.slice(5).trim().slice(0, 8);
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    } else if (current && line === 'detached') {
      current.detached = true;
    } else if (current && line.startsWith('locked')) {
      current.locked = true;
    } else if (current && line.startsWith('prunable')) {
      current.prunable = true;
    }
  }
  if (current) worktrees.push(current);
  return worktrees;
}

export function registeredWorktrees(cwd) {
  const raw = execFileSync('git', ['worktree', 'list', '--porcelain', '-z'], {
    cwd,
    encoding: 'utf8'
  });
  return parseWorktreePorcelain(raw);
}

function dirtyCountAt(cwd) {
  const status = safeGit(cwd, ['status', '--porcelain', '-z', '--no-renames', '--ignored=matching',
    '--untracked-files=normal', '--ignore-submodules=none']);
  return status === null ? null : status.split('\0').filter(Boolean).length;
}

export function listWorktrees(cwdInput = process.cwd()) {
  const root = assertGitRepo(path.resolve(cwdInput));
  const common = safeGit(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'])?.replace(/\n$/, '');
  if (!common) throw new Error('Cannot identify the primary Git directory');
  return registeredWorktrees(root).map(wt => {
    const exists = fs.existsSync(wt.path);
    const gitDir = exists && safeGit(wt.path, ['rev-parse', '--absolute-git-dir'])?.replace(/\n$/, '');
    return {
      ...wt,
      isPrimary: gitDir === common,
      isCurrent: wt.path === root || process.cwd() === wt.path || process.cwd().startsWith(wt.path + path.sep),
      exists,
      dirtyCount: gitDir ? dirtyCountAt(wt.path) : null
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
  const remote = safeGit(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])?.trim();
  const base = remote || ['refs/heads/main', 'refs/heads/master'].find(ref =>
    safeGit(root, ['rev-parse', '--verify', '--quiet', ref]));
  const merged = base && safeGit(root, ['for-each-ref', '--merged=' + base, '--format=%(refname)', 'refs/heads']);
  const mergedBranches = new Set((merged || '').split('\n'));

  const findings = [];
  for (const wt of worktrees) {
    if (wt.isPrimary || wt.isCurrent || wt.locked) continue;
    const isMerged = wt.branch && mergedBranches.has('refs/heads/' + wt.branch) &&
      !['main', 'master', remote?.slice('refs/remotes/origin/'.length)].includes(wt.branch);
    if (wt.prunable || !wt.exists) {
      findings.push({ type: 'prunable', path: wt.path, branch: wt.branch, detail: 'Missing directory — safe to prune' });
    } else if (wt.dirtyCount === null) {
      findings.push({ type: 'unknown', path: wt.path, branch: wt.branch, detail: 'Git status unavailable' });
    } else if (isMerged && wt.dirtyCount === 0) {
      findings.push({ type: 'merged-clean', path: wt.path, branch: wt.branch, detail: 'Branch already merged & working tree clean' });
    } else if (wt.dirtyCount > 0) {
      findings.push({ type: 'dirty', path: wt.path, branch: wt.branch, detail: `${wt.dirtyCount} uncommitted change(s)` });
    }
  }

  return { root, base, worktrees, findings };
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
        if (dirtyCountAt(finding.path) !== 0 ||
            safeGit(finding.path, ['symbolic-ref', '--quiet', 'HEAD'])?.trim() !== 'refs/heads/' + finding.branch ||
            safeGit(finding.path, ['merge-base', '--is-ancestor', 'HEAD', audit.base]) === null) {
          throw new Error('Worktree changed during prune: ' + finding.path);
        }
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
    const state = !wt.exists ? 'MISSING' : wt.dirtyCount === null ? 'UNKNOWN' : wt.dirtyCount > 0 ? `${wt.dirtyCount} dirty` : 'clean';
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
