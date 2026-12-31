import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanupArena, initArena } from '../lib/arena.mjs';
import { pruneWorktrees } from '../lib/worktree.mjs';

function fixture(t) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-cleanup-')));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const cwd = path.join(parent, 'main');
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@wallstack.local');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.env\n.wallstack/arena/\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'initial');
  const linked = path.join(parent, 'linked checkout');
  git('worktree', 'add', '-q', '-b', 'feature', linked);
  return { cwd, git, linked };
}

test('prune protects the calling checkout and compares other branches to main', t => {
  const { cwd, git, linked } = fixture(t);
  const removed = dir => pruneWorktrees({ cwd: dir, dryRun: true }).removed.map(entry => entry.branch);
  assert.deepEqual(removed(linked), []);
  git('-C', linked, 'commit', '-qm', 'local only', '--allow-empty');
  git('worktree', 'add', '-q', '-b', 'sibling', linked + '-second', 'feature');
  assert.deepEqual(removed(linked), []);
  assert.deepEqual(removed(cwd), []);
  assert.ok(fs.existsSync(linked));
});

test('prune preserves locked worktrees and ignored local data', t => {
  const { cwd, linked, git } = fixture(t);
  git('worktree', 'lock', linked);
  assert.deepEqual(pruneWorktrees({ cwd, dryRun: true }).removed, []);
  git('worktree', 'unlock', linked);
  fs.writeFileSync(path.join(linked, '.env'), 'fixture');
  assert.deepEqual(pruneWorktrees({ cwd, dryRun: true }).removed, []);
});

test('arena validates every slot and branch against Git before removing any worktree', t => {
  const { cwd, linked, git } = fixture(t);
  const { manifest, manifestPath } = initArena('demo', { cwd, brief: 'test' });
  for (const changed of [{ worktreePath: linked }, { branch: 'feature' }, { slotId: 'slot-c' }]) {
    const copy = structuredClone(manifest);
    Object.assign(copy.slots[1], changed);
    fs.writeFileSync(manifestPath, JSON.stringify(copy));
    assert.throws(() => cleanupArena('demo', { cwd }), /slot|worktree/i);
    for (const slot of manifest.slots) assert.ok(fs.existsSync(slot.worktreePath));
    assert.ok(fs.existsSync(linked));
    assert.equal(git('rev-parse', '--verify', 'feature').trim(), manifest.baseSha);
  }
});

test('arena never falls back to deleting a locked checkout when Git refuses', t => {
  const { cwd, git } = fixture(t);
  const { manifest } = initArena('demo', { cwd, brief: 'test' });
  const slot = manifest.slots[0];
  git('worktree', 'lock', slot.worktreePath);
  assert.throws(() => cleanupArena('demo', { cwd }), /lock|worktree/i);
  assert.ok(fs.existsSync(path.join(slot.worktreePath, 'BRIEF.md')));
  assert.equal(git('rev-parse', '--verify', slot.branch).trim(), manifest.baseSha);
});
