import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT, writeJson } from '../lib/paths.mjs';
import * as walls from '../lib/walls.mjs';

const rules = [
  { id: 'label', type: 'forbidden-pattern', files: 'src/**', pattern: 'BANNED', flags: 'g', remediation: 'Use SAFE' },
  { id: 'size', type: 'max-lines', files: 'src/small.js', max: 1, remediation: 'Extract helper' },
  { id: 'layer', type: 'forbidden-import', from: 'src/ui/**', deny: 'src/db/**', remediation: 'Use src/service.js' }
];
const edge = 'import "../db/a.js";';
const review = '.wallstack/walls-baseline.json';
const policy = '.wallstack/walls.json';

function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-rules-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = name => path.join(cwd, name);
  const put = (name, content) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), content);
  };
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = () => {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  fs.cpSync(path.join(PACKAGE_ROOT, '.codex/hooks'), file('hooks'), { recursive: true });
  writeJson(file(policy), { rules });
  const hook = (command, key = 'command') => spawnSync(process.execPath, [file('hooks/guard-patch.mjs')], {
    cwd, encoding: 'utf8', env: { ...process.env, WALLSTACK_HOOK_LOG: file('decisions.jsonl') },
    input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: { [key]: command } })
  });
  return { cwd, file, put, git, commit, hook };
}

function patch(...body) {
  return ['*** Begin Patch', ...body, '*** End Patch', ''].join('\r\n');
}

for (const [name, before, body, after, id] of [
  ['src/view.js', null, ['+BANNED'], 'BANNED\n', 'label'],
  ['src/small.js', null, ['+first', '+second'], 'first\nsecond\n', 'size'],
  ['src/small.js', 'first\r\n', ['@@', ' first', '+second'], 'first\nsecond\n', 'size'],
  ['src/ui/view.js', null, ['+' + edge], edge + '\n', 'layer'],
  ['src/small.js', 'first\r\nsecond\r\n', ['@@', '-first', ' second'], 'second\n', null],
  ['src/view.js', 'a\nb\nc\n', ['@@', '-a', '+SAFE', '@@ b', '-c', '+d', '*** End of File'], 'SAFE\nb\nd\n', null]
]) {
  test(`copied hook and scanner agree for ${before ? 'update' : 'add'} ${name} (${id || 'legal'})`, t => {
    const { cwd, file, put, hook } = fixture(t);
    if (before) put(name, before);
    const command = patch('*** Add File: src/other.js', '+SAFE', `*** ${before ? 'Update' : 'Add'} File: ${name}`, ...body);
    for (const key of ['command', 'patch']) {
      const result = hook(command, key);
      assert.equal(result.status, id ? 2 : 0, result.stderr);
      if (id) {
        const denial = JSON.parse(result.stdout).hookSpecificOutput;
        assert.equal(denial.permissionDecision, 'deny');
        assert.ok(denial.permissionDecisionReason.includes(`[${id}]`));
        assert.ok(result.stderr.includes(rules.find(r => r.id === id).remediation));
      }
      assert.equal(fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : null, before);
    }
    put(name, after);
    const report = walls.checkWalls(cwd);
    assert.deepEqual(report.violations.map(v => v.ruleId), id ? [id] : []);
    const events = fs.readFileSync(file('decisions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(events.length, 2);
    for (const event of events) {
      assert.equal(event.handler, 'guard-patch');
      assert.equal(event.decision, id ? 'deny' : 'allow');
      assert.ok(event.durationMs >= 0);
      if (id) assert.equal(event.remediation, report.violations[0].remediation);
    }
  });
}

test('move checks unchanged lines at destination and deletes remove findings', t => {
  const { cwd, put, file, hook } = fixture(t);
  put('src/lib/a.js', edge + '\r\nold\r\n');
  const move = hook(patch('*** Update File: src/lib/a.js', '*** Move to: src/ui/a.js', '@@', '-old', '+new'));
  assert.equal(move.status, 2);
  assert.match(move.stderr, /layer/);
  put('src/ui/a.js', edge + '\nnew\n');
  assert.equal(walls.checkWalls(cwd).violations[0].ruleId, 'layer');
  assert.equal(hook(patch('*** Delete File: src/ui/a.js')).status, 0);
  fs.unlinkSync(file('src/ui/a.js'));
  assert.equal(walls.checkWalls(cwd).ok, true);
});

test('missing, malformed, escaping and unprojectable patch inputs fail closed', t => {
  const { hook, put } = fixture(t);
  put('src/a.js', 'line\n');
  for (const invalid of [null, '', 'not a patch', patch(), patch('*** Update File: src/a.js', '@@', '-missing', '+changed'),
    patch('*** Add File: ../escape', '+line'), patch('*** Update File: src/a.js'), patch('*** Add File: src/b.js', 'bad'),
    patch('*** Delete File: src/a.js', '+line'), patch('*** Add File: src/b.js', '+line').trim().slice(0, -1)]) {
    assert.equal(hook(invalid).status, 2, JSON.stringify(invalid));
  }
});

test('reviewed dependency identities survive line moves, never a new edge or edited policy', t => {
  const { cwd, put, git, file, hook, commit } = fixture(t);
  git('init', '-b', 'main');
  put('src/ui/a.js', edge + '\n');
  const initial = commit();
  assert.equal(walls.checkWalls(cwd).ok, false);
  const saved = walls.writeWallsBaseline(cwd);
  assert.equal(saved.count, 1);
  assert.equal(walls.checkWalls(cwd).ok, false, 'uncommitted exceptions are untrusted');
  const reviewed = commit();
  assert.equal(walls.checkWalls(cwd, { base: initial }).ok, false);
  put('src/ui/a.js', '\n' + edge + '\n');
  const moved = walls.checkWalls(cwd);
  assert.equal(moved.ok, true);
  assert.equal(moved.existing[0].line, 2);
  assert.equal(hook(patch('*** Update File: src/ui/a.js', '@@', ' ' + edge, '+ok')).status, 0);
  const second = 'import "../db/b.js";';
  assert.equal(hook(patch('*** Update File: src/ui/a.js', '@@', ' ' + edge, '+' + second)).status, 2);
  put('src/ui/a.js', edge + '\n' + second + '\n');
  put('src/ui/b.js', edge + '\n');
  const added = walls.checkWalls(cwd);
  assert.equal(added.introduced.length, 2);
  assert.equal(added.existing.length, 1);
  assert.equal(added.ok, false);
  assert.throws(() => walls.writeWallsBaseline(cwd));
  for (const name of [review, policy]) assert.equal(hook(patch('*** Delete File: ' + name)).status, 2);
  const data = JSON.parse(fs.readFileSync(file(review)));
  data.entries.push({ ...data.entries[0], file: 'src/ui/b.js' });
  writeJson(file(review), data);
  writeJson(file(policy), { rules: [] });
  assert.equal(walls.checkWalls(cwd).introduced.length, 2);
  fs.unlinkSync(file(policy));
  commit();
  assert.equal(walls.checkWalls(cwd, { base: reviewed, diffOnly: true }).introduced.length, 2);
  assert.throws(() => walls.checkWalls(cwd, { base: 'not-a-revision' }));
});

for (const prune of [true, false]) {
  test(`removed imports cannot return after commit (prune=${prune})`, t => {
    const { cwd, put, git, commit, hook } = fixture(t);
    git('init', '-b', 'main');
    put('src/ui/a.js', edge + '\n');
    commit();
    walls.writeWallsBaseline(cwd);
    commit();
    git('rm', 'src/ui/a.js');
    assert.equal(walls.checkWalls(cwd, { diffOnly: true }).removed.length, 1);
    if (prune) assert.equal(walls.writeWallsBaseline(cwd, { prune }).count, 0);
    commit();
    assert.equal(hook(patch('*** Add File: src/ui/a.js', '+' + edge)).status, 2);
    put('src/ui/a.js', edge + '\n');
    const reintroduced = walls.checkWalls(cwd);
    assert.equal(reintroduced.ok, false);
    assert.equal(reintroduced.removed.length, 0);
  });
}

test('a requested Git base must provide its own policy even with local changes', t => {
  const { cwd, put, git, commit, file } = fixture(t);
  git('init', '-b', 'main');
  fs.unlinkSync(file(policy));
  put('src/ui/a.js', edge + '\n');
  const initial = commit();
  writeJson(file(policy), { rules: [] });
  assert.throws(() => walls.checkWalls(cwd, { base: initial }), /trusted/);
});

test('a frozen directory alias protects its canonical path too', t => {
  const { hook, put, file } = fixture(t);
  put('src/locked/a.js', 'ok\n');
  fs.symlinkSync(file('src/locked'), file('alias'));
  writeJson(file('.wallstack/config.json'), { frozenPaths: ['alias'] });
  const response = hook(patch('*** Add File: src/locked/new.js', '+SAFE'));
  assert.equal(response.status, 2);
  assert.match(response.stderr, /frozen path/);
});

test('a package install enforces committed rules and honors only reviewed package exceptions', t => {
  const { cwd, git, put, file, commit } = fixture(t);
  git('init', '-b', 'main');
  const prefix = 'packages/my app/';
  const project = file(prefix);
  writeJson(file(prefix + policy), { rules });
  put(prefix + 'src/ui/old.js', edge + '\n');
  put(prefix + 'src/ui/next.js', 'export const value = 1;\n');
  fs.cpSync(path.join(PACKAGE_ROOT, '.codex/hooks'), file(prefix + '.codex/hooks'), { recursive: true });
  const initial = commit();
  assert.equal(walls.writeWallsBaseline(project).count, 1);
  commit();
  const checked = walls.checkWalls(project);
  assert.equal(checked.reviewed, true);
  assert.equal(checked.existing.length, 1);
  assert.equal(checked.ok, true);
  writeJson(file(prefix + policy), { rules: [] });
  const command = patch('*** Update File: src/ui/next.js', '@@', ' export const value = 1;', '+' + edge);
  const denied = spawnSync(process.execPath, ['.codex/hooks/guard-patch.mjs', '--wallstack-project'], {
    cwd: project, encoding: 'utf8',
    input: JSON.stringify({ cwd: project, tool_name: 'apply_patch', tool_input: { command } })
  });
  assert.equal(denied.status, 2);
  assert.match(denied.stderr, /layer.*src\/ui\/next.js/);
  put(prefix + 'src/ui/next.js', edge + '\n');
  for (const opts of [{}, { diffOnly: true }]) {
    assert.deepEqual(walls.checkWalls(project, opts).introduced.map(v => v.file), ['src/ui/next.js']);
  }
  assert.equal(walls.checkWalls(project, { base: initial }).introduced.length, 2);
});
