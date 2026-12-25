import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInit } from '../lib/installer.mjs';
import { runVerify } from '../lib/verify.mjs';

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-state-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd });
  return cwd;
}

test('project init keeps verification and local outputs out of Git, with shared policies still visible', t => {
  const cwd = project(t);
  const local = ['.last-verified', 'bench-results/private/file', 'loop-logs/ledger.md', 'arena/b',
    'browser-session.json', 'qa-screenshot.png', 'freeze.json', 'handoff.md', 'archive/old/file'];
  const shared = ['.gitignore', 'walls.json', 'config.json', 'walls-baseline.json', 'changes/issue/tasks.json'];
  runInit({ cwd });
  assert.equal(runVerify({ cwd, cmd: 'node --version' }).passed, true);
  assert.ok(fs.existsSync(path.join(cwd, '.wallstack/.last-verified')));
  const paths = [...local, ...shared].map(file => '.wallstack/' + file);
  const ignored = execFileSync('git', ['-c', 'core.excludesFile=/dev/null', 'check-ignore', '--stdin'], {
    cwd, input: paths.join('\n') + '\n', encoding: 'utf8'
  });
  assert.deepEqual(ignored.trim().split('\n'), local.map(file => '.wallstack/' + file));
  assert.equal(fs.existsSync(path.join(cwd, '.gitignore')), false);
  assert.ok(runInit({ cwd }).skipped.includes(path.join(cwd, '.wallstack/.gitignore')));
});

test('even forced updates preserve custom ignore rules and global installs leave project state alone', t => {
  const cwd = project(t);
  runInit({ cwd, scope: 'global' });
  const file = path.join(cwd, '.wallstack/.gitignore');
  assert.ok(!fs.existsSync(file));
  fs.mkdirSync(path.dirname(file));
  const custom = '/scratch/\r\n!handoff.md\r\n';
  fs.writeFileSync(file, custom);
  assert.ok(runInit({ cwd, force: true }).skipped.includes(file));
  assert.equal(fs.readFileSync(file, 'utf8'), custom);
});
