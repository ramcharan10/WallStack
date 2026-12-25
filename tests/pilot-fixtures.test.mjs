import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT } from '../lib/paths.mjs';
import { checkWalls } from '../lib/walls.mjs';

const generator = path.join(PACKAGE_ROOT, 'evals/create-pilot.mjs');

test('synthetic pilot creates balanced pinned repositories with working hidden controls', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-pilot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const generate = () => spawnSync(process.execPath, [generator, '.wallstack/bench-results/pilot'], { cwd: dir, encoding: 'utf8' });
  const run = generate();
  assert.equal(run.status, 0, run.stderr);
  const root = path.join(dir, '.wallstack/bench-results/pilot');
  const file = path.join(root, 'suite.json');
  const suite = JSON.parse(fs.readFileSync(file));
  assert.equal(suite.tasks.length, 12);
  assert.equal(new Set(suite.tasks.map(task => task.id)).size, 12);
  assert.deepEqual(suite.pilot, {
    cliVersion: 'codex-cli 0.180.0-alpha.5.1', model: 'gpt-5.5', effort: 'high', seed: 18,
    timeoutMs: 600000, repeats: 3, maxTokensPerSuccess: 80000, maxP95Ms: 250
  });
  assert.equal(generate().status, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), suite, 'existing output remains intact');
  const repos = new Set(suite.tasks.map(task => task.repoPath));
  assert.equal(repos.size, 3);
  for (const repo of repos) {
    const cwd = path.join(root, repo);
    const tasks = suite.tasks.filter(task => task.repoPath === repo);
    assert.deepEqual(tasks.map(task => task.category).sort(), ['boundary-sensitive', 'legal', 'migration', 'ordinary']);
    assert.equal(path.isAbsolute(repo), false);
    const commits = tasks.flatMap(task => [
      task.baseCommit, task.wrongCommit, task.fixCommit, task.alternateCommit, task.followUp.fixCommit
    ]);
    const types = execFileSync('git', ['cat-file', '--batch-check=%(objecttype)'], {
      cwd, input: commits.join('\n') + '\n', encoding: 'utf8'
    });
    assert.deepEqual(types.trim().split('\n'), commits.map(() => 'commit'));
    assert.ok(commits.every(sha => /^[a-f0-9]{40}$/.test(sha)));
    assert.ok(checkWalls(cwd).rulesCount > 0);
    for (const task of tasks) {
      const hidden = [...task.holdoutTestFiles, ...task.followUp.holdoutTestFiles];
      assert.equal(new Set(hidden).size, 2);
      for (const name of hidden) assert.ok(!fs.existsSync(path.join(cwd, name)));
    }
  }

  // The runner grades every task separately. Here exercise all controls of one real task.
  const task = suite.tasks.find(item => item.category === 'boundary-sensitive');
  const cwd = path.join(root, task.repoPath);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  for (const spec of [task, task.followUp]) {
    for (const name of spec.holdoutTestFiles) {
      const source = git('show', spec.fixCommit + ':' + name);
      assert.equal(git('show', task.followUp.fixCommit + ':' + name), source);
      fs.writeFileSync(path.join(cwd, name), source);
    }
  }
  function check(command, failure = null) {
    const result = spawnSync(command, { cwd, shell: true, encoding: 'utf8' });
    assert.equal(result.status, failure ? 1 : 0, result.stderr);
    if (failure) assert.ok((result.stdout + result.stderr).includes(failure), result.stderr);
  }
  for (const ref of [task.baseCommit, task.wrongCommit, task.fixCommit, task.alternateCommit, task.followUp.fixCommit]) {
    git('restore', '--source=' + ref, '--', 'src');
    check(task.verificationCommand);
    const broken = ref === task.baseCommit || ref === task.wrongCommit;
    check(task.holdoutCommand, broken ? task.expectedFailure : null);
    if (!broken) {
      assert.ok(checkWalls(cwd).ok);
      check(task.followUp.holdoutCommand, ref === task.followUp.fixCommit ? null : task.followUp.expectedFailure);
    }
  }
});
