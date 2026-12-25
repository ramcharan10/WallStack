#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from './project-root.mjs';

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function safeGit(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return '';
  }
}

function summarizeActiveChanges(cwd) {
  const changesDir = path.join(cwd, '.wallstack', 'changes');
  if (!fs.existsSync(changesDir)) return [];
  const entries = fs
    .readdirSync(changesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('._'));
  const summaries = [];
  for (const entry of entries.slice(0, 3)) {
    const tasksPath = path.join(changesDir, entry.name, 'tasks.json');
    const parsed = readJsonSafe(tasksPath);
    if (parsed && Array.isArray(parsed.tasks)) {
      const done = parsed.tasks.filter((t) => t.status === 'done').length;
      summaries.push(`${entry.name} (${done}/${parsed.tasks.length} done)`);
    } else {
      summaries.push(entry.name);
    }
  }
  return summaries;
}

const payload = readStdinJson();
const cwd = projectRoot(payload.cwd || process.cwd());
const lines = [];

const branch = safeGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
if (branch) {
  const gitDir = safeGit(cwd, ['rev-parse', '--git-dir']);
  const isWorktree = gitDir.includes(`${path.sep}worktrees${path.sep}`) || gitDir.includes('/worktrees/');
  const dirtyCount = safeGit(cwd, ['status', '--porcelain']).split('\n').filter(Boolean).length;
  lines.push(`[wallstack] branch=${branch}${isWorktree ? ' (worktree)' : ''} dirty_files=${dirtyCount}`);
}

const changes = summarizeActiveChanges(cwd);
if (changes.length > 0) {
  lines.push(`[wallstack] active_deltas: ${changes.join(', ')}`);
}

const freeze = readJsonSafe(path.join(cwd, '.wallstack', 'freeze.json'));
if (freeze && Array.isArray(freeze.allowedPaths) && freeze.allowedPaths.length > 0) {
  lines.push(`[wallstack] FREEZE ACTIVE (allowed: ${freeze.allowedPaths.join(', ')})`);
}

const config = readJsonSafe(path.join(cwd, '.wallstack', 'config.json'));
if (config && Array.isArray(config.frozenPaths) && config.frozenPaths.length > 0) {
  lines.push(`[wallstack] frozen_paths: ${config.frozenPaths.join(', ')}`);
}

if (fs.existsSync(path.join(cwd, '.wallstack', 'handoff.md'))) {
  lines.push('[wallstack] handoff packet present: .wallstack/handoff.md');
}

const lastVerified = readJsonSafe(path.join(cwd, '.wallstack', '.last-verified'));
if (lastVerified) {
  lines.push(
    `[wallstack] last_verify: ${lastVerified.passed ? 'PASS' : 'FAIL'} (${lastVerified.command})`
  );
}

if (lines.length > 0) {
  const additionalContext = lines.slice(0, 8).join('\n');
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext }
  }) + '\n');
}
process.exit(0);
