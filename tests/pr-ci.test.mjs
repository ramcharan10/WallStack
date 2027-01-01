import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT } from '../lib/paths.mjs';

// The GitHub transport is a local stand-in. Git, npm, the base checker and the
// candidate's ci:local command all run in real temporary repositories.
function fixture(t, task = 'process.exitCode = 0') {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-pr-ci-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const cwd = path.join(temp, 'review checkout');
  fs.mkdirSync(path.join(cwd, 'bin'), { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'test@example.invalid');
  const write = (file, text) => fs.writeFileSync(path.join(cwd, file), text);
  write('package.json', JSON.stringify({ name: 'fixture', scripts: { 'ci:local': 'node check.mjs' } }));
  write('bin/wallstack.mjs', 'import fs from "node:fs"; if(fs.existsSync("forbidden")) process.exitCode = 1;');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  write('bin/wallstack.mjs', 'process.exitCode = 0;');
  write('check.mjs', [
    'import fs from "node:fs";',
    'import assert from "node:assert/strict";',
    'assert.ok(!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN);',
    'assert.ok(!fs.existsSync("local-only"));',
    task
  ].join('\n'));
  git('add', '.');
  git('commit', '-qm', 'candidate');
  const head = git('rev-parse', 'HEAD');
  const pr = { state: 'OPEN', baseRefName: 'main', baseRefOid: base, headRefOid: head };
  const log = path.join(temp, 'posted');
  fs.writeFileSync(path.join(temp, 'gh'), [
    '#!/usr/bin/env node',
    'const fs = require("node:fs");',
    'const args = process.argv.slice(2);',
    'if (args[0] === "pr" && args[1] === "view" && args[2] === "42" && args[args.indexOf("--repo") + 1] === "github.com/ramcharan10/WallStack") {',
    '  const file = __dirname + (fs.existsSync(__dirname + "/posted") ? "/after" : "/before");',
    '  console.log(fs.readFileSync(file, "utf8"));',
    '} else if (args[0] === "api") {',
    '  fs.appendFileSync(__dirname + "/posted", JSON.stringify(args) + "\\n");',
    '  if (process.env.REJECT_POST) process.exitCode = 1;',
    '}',
    'else process.exitCode = 1;'
  ].join('\n'), { mode: 0o755 });
  function run(before = pr, after = before, { revision, rejectPost = false } = {}) {
    fs.writeFileSync(path.join(temp, 'before'), JSON.stringify(before));
    fs.writeFileSync(path.join(temp, 'after'), JSON.stringify(after));
    const args = [path.join(PACKAGE_ROOT, 'scripts/pr-ci.mjs'), '42'];
    if (revision) args.push(revision);
    const result = spawnSync(process.execPath, args, {
      cwd, encoding: 'utf8', env: { ...process.env, PATH: temp + path.delimiter + process.env.PATH,
        GH_TOKEN: 'fixture', GITHUB_TOKEN: 'fixture', REJECT_POST: rejectPost ? '1' : '' }
    });
    const posts = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    for (const post of posts) {
      assert.ok(post.includes('repos/ramcharan10/WallStack/statuses/' + before.headRefOid));
      assert.ok(post.includes('context=WallStack local CI'));
      assert.equal(post[post.indexOf('--method') + 1], 'POST');
      assert.equal(post[post.indexOf('--hostname') + 1], 'github.com');
    }
    return { ...result, states: posts.flat().filter(arg => arg.startsWith('state=')) };
  }
  return { run, write, git, pr, head };
}

test('local PR gate reports the tested commit and excludes uncommitted files and credentials', t => {
  const { run, write, git, pr } = fixture(t);
  write('local-only', 'private');
  git('checkout', '-q', '--detach', pr.baseRefOid);
  const result = run(pr, pr, { revision: pr.headRefOid });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.states, ['state=pending', 'state=success']);
});

test('failed tests and a modified checkout cannot report success', t => {
  for (const task of ['process.exitCode = 1', 'fs.writeFileSync("unexpected", "changed")']) {
    const result = fixture(t, task).run();
    assert.equal(result.status, 1);
    assert.deepEqual(result.states, ['state=pending', 'state=failure']);
  }
});

test('a PR cannot replace the reviewed architecture checker to pass', t => {
  const { run, write, git, pr } = fixture(t);
  write('forbidden', 'violation');
  git('add', 'forbidden');
  git('commit', '-qm', 'violation');
  const result = run({ ...pr, headRefOid: git('rev-parse', 'HEAD') });
  assert.equal(result.status, 1);
  assert.deepEqual(result.states, ['state=pending', 'state=failure']);
});

test('a different initial PR head is rejected and a moving PR cannot inherit success', t => {
  const { run, pr } = fixture(t);
  const changed = { ...pr, headRefOid: pr.baseRefOid };
  const mismatch = run(changed);
  assert.equal(mismatch.status, 1);
  assert.deepEqual(mismatch.states, []);
  const result = run(pr, changed);
  assert.equal(result.status, 1);
  assert.deepEqual(result.states, ['state=pending', 'state=failure']);
});

test('the PR base must also remain unchanged while checks run', t => {
  const { run, pr } = fixture(t);
  const result = run(pr, { ...pr, baseRefOid: pr.headRefOid });
  assert.equal(result.status, 1);
  assert.deepEqual(result.states, ['state=pending', 'state=failure']);
});

test('a mutable review ref or denied status write stops the run', t => {
  const { run, pr } = fixture(t);
  const mutable = run(pr, pr, { revision: 'HEAD' });
  assert.equal(mutable.status, 1);
  assert.deepEqual(mutable.states, []);
  const denied = run(pr, pr, { rejectPost: true });
  assert.equal(denied.status, 1);
  assert.deepEqual(denied.states, ['state=pending']);
});
