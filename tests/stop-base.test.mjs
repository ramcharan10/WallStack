import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInit, formatInitSummary } from '../lib/installer.mjs';
import { PACKAGE_ROOT, writeJson } from '../lib/paths.mjs';
import { runVerify } from '../lib/verify.mjs';
import { runCheck, formatCheckReport } from '../lib/check.mjs';
import { runStatus } from '../lib/status.mjs';
import { runGarden } from '../lib/garden.mjs';

const hook = path.join(PACKAGE_ROOT, '.codex/hooks/stop-evidence-gate.mjs');
const rules = [{ id: 'layer', type: 'forbidden-import', from: 'src/ui/**', deny: 'src/db/**', remediation: 'Use src/service.js' }];
const cmd = 'node -e "process.exit(0)"';

function repo(t, config = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-stop-base-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
  git('init', '-q', '-b', 'review');
  git('config', 'user.email', 'test@wallstack.local');
  git('config', 'user.name', 'WallStack Test');
  writeJson(path.join(cwd, '.wallstack/walls.json'), { version: '1', rules });
  writeJson(path.join(cwd, '.wallstack/config.json'), { strictEvidenceGate: true, verifyCommand: cmd, ...config });
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.wallstack/.last-verified\n');
  write(cwd, 'src/db/a.js', 'export const a = 1;\n');
  write(cwd, 'src/ui/view.js', 'export const view = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'reviewed');
  git('checkout', '-qb', 'work');
  return { cwd, git };
}

function write(cwd, file, text) {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
}

function stop(cwd, args = []) {
  const res = spawnSync(process.execPath, [hook, ...args], { input: JSON.stringify({ cwd }), encoding: 'utf8' });
  return { status: res.status, out: JSON.parse(res.stdout.trim()) };
}

test('Stop blocks a wall violation committed after the configured trusted base', t => {
  const { cwd, git } = repo(t, { trustedBase: 'review' });
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  git('commit', '-qam', 'agent commit');
  assert.equal(git('status', '--porcelain'), '');

  const blocked = stop(cwd);
  assert.equal(blocked.status, 2);
  assert.equal(blocked.out.decision, 'block');
  assert.match(blocked.out.reason, /wall violation\(s\) since review: \[layer\] src\/ui\/view\.js:1/);
  assert.match(blocked.out.reason, /Fix: Use src\/service\.js/);
});

test('Stop requires fresh verification for clean committed code after the base', t => {
  const { cwd, git } = repo(t, { trustedBase: 'review' });
  write(cwd, 'src/ui/view.js', 'export const view = 2;\n');
  git('commit', '-qam', 'legal change');

  const blocked = stop(cwd);
  assert.equal(blocked.status, 2);
  assert.match(blocked.out.reason, /1 changed file\(s\) since review lack a fresh verification record/);
  assert.equal(runVerify({ cwd }).passed, true);
  assert.deepEqual(stop(cwd), { status: 0, out: {} });
});

test('Stop detects the upstream branch when trustedBase is not configured', t => {
  const { cwd, git } = repo(t);
  git('branch', '-q', '--set-upstream-to=review');
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  git('commit', '-qam', 'agent commit');
  const blocked = stop(cwd);
  assert.equal(blocked.status, 2);
  assert.match(blocked.out.reason, /since @\{upstream\}/);
});

test('check, verify, garden and patch use the same upstream policy as Stop', t => {
  const { cwd, git } = repo(t);
  git('branch', '--set-upstream-to=review');
  writeJson(path.join(cwd, '.wallstack/walls.json'), { rules: [] });
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  git('commit', '-qam', 'change local policy');
  assert.equal(stop(cwd).status, 2);
  for (const options of [{ reviewBase: true }, {}, { base: 'review', diff: true }]) {
    const res = runCheck({ cwd, ...options });
    assert.equal(res.ok, false);
    assert.equal(res.verify.passed, false);
    assert.deepEqual(res.walls, res.verify.walls);
    assert.equal(runStatus(cwd).verification.fresh, false);
  }
  assert.equal(runVerify({ cwd }).wallsPassed, false);
  assert.equal(runGarden(cwd, { diffOnly: true }).wallViolations.length, 1);
  const command = '*** Begin Patch\n*** Add File: src/ui/another.js\n+import "../db/a.js";\n*** End Patch';
  const guard = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, '.codex/hooks/guard-patch.mjs')], {
    input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: { command } }), encoding: 'utf8'
  });
  assert.equal(guard.status, 2);
  assert.match(guard.stderr, /layer/);
});

test('a failed optional garden check or inventory cannot leave fresh passing evidence', t => {
  const { cwd } = repo(t);
  write(cwd, 'src/ui/view.js', '// ' + 'TODO' + ': remove me\n');
  const checked = runCheck({ cwd, garden: true });
  assert.equal(checked.ok, false);
  assert.equal(runStatus(cwd).verification.fresh, false);
  writeJson(path.join(cwd, 'tasks.json'), { tasks: [] });
  const invalid = runCheck({ cwd, tasksFile: 'tasks.json' });
  assert.match(formatCheckReport(invalid), /No declared files/);
});

test('Stop keeps uncommitted-only scope without a base and allows a clean tree', t => {
  const { cwd, git } = repo(t);
  write(cwd, 'src/ui/view.js', 'export const view = 2;\n');
  git('commit', '-qam', 'local only');
  assert.deepEqual(stop(cwd), { status: 0, out: {} });
});

test('Stop applies the trusted base policy even when a commit loosens walls.json', t => {
  const { cwd, git } = repo(t, { trustedBase: 'review' });
  writeJson(path.join(cwd, '.wallstack/walls.json'), { version: '1', rules: [] });
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  git('commit', '-qam', 'drop the rule');
  const blocked = stop(cwd);
  assert.equal(blocked.status, 2);
  assert.match(blocked.out.reason, /\[layer\] src\/ui\/view\.js:1/);
});

test('Stop fails closed when the configured trusted base cannot be resolved', t => {
  const { cwd } = repo(t, { trustedBase: 'missing-branch' });
  const blocked = stop(cwd);
  assert.equal(blocked.status, 2);
  assert.match(blocked.out.reason, /Wall check failed: Cannot find a merge-base with trustedBase "missing-branch"/);
});

test('Stop skips doc-only commits after the base', t => {
  const { cwd, git } = repo(t, { trustedBase: 'review' });
  write(cwd, 'NOTES.md', '# notes\n');
  git('add', '.');
  git('commit', '-qm', 'docs');
  assert.deepEqual(stop(cwd), { status: 0, out: {} });
});

test('Stop detects origin/main on an unpushed feature branch without origin/HEAD', t => {
  const { cwd, git } = repo(t);
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-origin-'));
  t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
  git('checkout', '-q', 'review');
  git('branch', '-m', 'main');
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main');
  git('checkout', '-qb', 'feat');
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  git('commit', '-qam', 'violate layer on unpushed branch');

  const blocked = stop(cwd);
  assert.equal(blocked.status, 2);
  assert.match(blocked.out.reason, /since refs\/remotes\/origin\/main: \[layer\] src\/ui\/view\.js:1/);
});

test('Stop avoids double-counting dirty files in a nested monorepo package', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-stop-nested-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
  const app = path.join(cwd, 'packages/app');
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@wallstack.local');
  git('config', 'user.name', 'WallStack Test');
  writeJson(path.join(app, '.wallstack/walls.json'), { version: '1', rules });
  writeJson(path.join(app, '.wallstack/config.json'), { strictEvidenceGate: true, verifyCommand: cmd });
  write(app, 'src/ui/view.js', 'export const view = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'init');

  write(app, 'src/ui/view.js', 'export const view = 2;\n');
  const blocked = stop(app, ['--project-dir', 'packages/app']);
  assert.equal(blocked.status, 2);
  assert.match(blocked.out.reason, /^1 changed file\(s\) lack a fresh verification record/);
  assert.equal(runVerify({ cwd: app }).passed, true);
  assert.deepEqual(stop(app, ['--project-dir', 'packages/app']), { status: 0, out: {} });
  write(cwd, 'another.js', 'changed\n');
  assert.equal(stop(app, ['--project-dir', 'packages/app']).status, 2);
});

test('an untracked nested repository never suppresses the independent Stop wall scan', t => {
  const { cwd, git } = repo(t, { strictEvidenceGate: false });
  git('init', '-q', 'nested');
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  assert.match(stop(cwd).out.reason || '', /\[layer\]/);
  write(cwd, 'src/ui/view.js', 'export const view = 3;\n');
  assert.equal(stop(cwd).status, 0);
  assert.equal(runVerify({ cwd }).passed, false, 'unrepresentable tree must never get passing evidence');
});

test('dirty submodule contents are bound to verification and cannot hide wall findings', t => {
  const { cwd, git } = repo(t, { strictEvidenceGate: false });
  const other = repo(t);
  git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', other.cwd, 'dep');
  git('commit', '-qm', 'add submodule');
  write(cwd, 'dep/src/ui/view.js', 'one\n');
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  assert.match(stop(cwd).out.reason || '', /\[layer\]/);
  write(cwd, 'src/ui/view.js', 'export const view = 3;\n');
  assert.equal(runVerify({ cwd }).passed, true);
  assert.equal(runStatus(cwd).verification.fresh, true);
  write(cwd, 'dep/src/ui/view.js', 'two\n');
  assert.equal(runStatus(cwd).verification.fresh, false);
});

test('verify enforces configured trustedBase even if a commit weakens walls.json', t => {
  const { cwd, git } = repo(t, { trustedBase: 'review' });
  writeJson(path.join(cwd, '.wallstack/walls.json'), { version: '1', rules: [] });
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  git('commit', '-qam', 'drop rule and violate');
  const res = runVerify({ cwd });
  assert.equal(res.passed, false);
  assert.equal(res.wallsPassed, false);
  assert.equal(res.wallViolations, 1);
});

test('init --pre-push installs a real Git pre-push gate and preserves existing custom hooks', t => {
  const { cwd, git } = repo(t);
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-prepush-remote-'));
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-prepush-bin-'));
  t.after(() => {
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  });
  fs.writeFileSync(
    path.join(binDir, 'wallstack'),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'))} "$@"\n`,
    { mode: 0o755 }
  );
  execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
  git('checkout', '-q', 'review');
  git('branch', '-m', 'main');
  git('remote', 'add', 'origin', remote);
  git('push', '-qu', 'origin', 'main');
  git('checkout', '-qb', 'feat');

  // Install pre-push hook without clobbering policy
  const installed = runInit({ cwd, plugin: true, prePush: true, skipDoctor: true });
  assert.equal(installed.prePush.status, 'created');
  assert.match(formatInitSummary(installed), /Installed pre-push hook/);

  // Re-running init preserves the managed hook cleanly
  const second = runInit({ cwd, plugin: true, prePush: true, skipDoctor: true });
  assert.equal(second.prePush.status, 'skipped');
  assert.equal(second.prePush.managed, true);

  // Pushing a commit that weakens walls.json + adds a violation is blocked by pre-push
  writeJson(path.join(cwd, '.wallstack/walls.json'), { version: '1', rules: [] });
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  git('commit', '-qam', 'bad push');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
  const blockedPush = spawnSync('git', ['push', 'origin', 'feat'], { cwd, env, encoding: 'utf8' });
  assert.notEqual(blockedPush.status, 0);
  assert.match(blockedPush.stdout + blockedPush.stderr, /\[layer\] src\/ui\/view\.js:1/);

  // Fixing the violation lets git push pass
  write(cwd, 'src/ui/view.js', 'export const view = 2;\n');
  const dirtyPush = spawnSync('git', ['push', 'origin', 'feat'], { cwd, env, encoding: 'utf8' });
  assert.notEqual(dirtyPush.status, 0, 'a fix only in the checkout must not approve the outgoing commit');
  assert.match(dirtyPush.stdout + dirtyPush.stderr, /\[layer\]/);
  git('branch', 'broken');
  git('commit', '-qam', 'fix violation');
  const okPush = spawnSync('git', ['push', 'origin', 'feat'], { cwd, env, encoding: 'utf8' });
  assert.equal(okPush.status, 0, okPush.stdout + okPush.stderr);
  for (const refs of [['broken'], ['feat:second', 'broken']]) {
    const result = spawnSync('git', ['push', 'origin', ...refs], { cwd, env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout + result.stderr, /\[layer\]/);
  }
  assert.equal(git('ls-remote', 'origin', 'refs/heads/broken', 'refs/heads/second'), '');
  assert.equal(spawnSync('git', ['push', 'origin', '--delete', 'feat'], { cwd, env }).status, 0);
  assert.equal(git('worktree', 'list', '--porcelain').split('worktree ').length, 2);

  // Preserves custom foreign pre-push hooks unless --force is given
  const hookPath = path.join(cwd, '.git/hooks/pre-push');
  fs.writeFileSync(hookPath, '#!/bin/sh\necho custom\n', { mode: 0o755 });
  const preserved = runInit({ cwd, plugin: true, prePush: true, skipDoctor: true });
  assert.equal(preserved.prePush.status, 'skipped');
  assert.equal(preserved.prePush.managed, false);
  assert.match(fs.readFileSync(hookPath, 'utf8'), /echo custom/);
  assert.match(formatInitSummary(preserved), /Preserved existing pre-push hook/);
  runInit({ cwd, plugin: true, prePush: true, force: true, skipDoctor: true });
  assert.match(fs.readFileSync(hookPath, 'utf8'), /echo custom/);

  // Validation errors for non-git dir and global scope
  const nonGit = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-nongit-'));
  t.after(() => fs.rmSync(nonGit, { recursive: true, force: true }));
  assert.throws(() => runInit({ cwd: nonGit, prePush: true, skipDoctor: true }), /requires a Git repository/);
  assert.throws(() => runInit({ cwd, scope: 'global', prePush: true, skipDoctor: true }), /require project scope/);
});

test('project installation never writes a shared hooks directory', t => {
  const { cwd, git } = repo(t);
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-shared-hooks-'));
  t.after(() => fs.rmSync(shared, { recursive: true, force: true }));
  git('config', 'core.hooksPath', shared);
  assert.throws(() => runInit({ cwd, prePush: true, plugin: true, skipDoctor: true }), /hooksPath|shared/i);
  assert.deepEqual(fs.readdirSync(shared), []);
});

test('reinstall upgrades the old managed hook, preserving custom additions and hard links', t => {
  const { cwd } = repo(t);
  const options = { cwd, prePush: true, plugin: true, skipDoctor: true };
  const hook = runInit(options).prePush.path;
  const installed = fs.readFileSync(hook, 'utf8');
  const old = installed.replaceAll('pre-push "$project" "$remote"', 'check "$project" --review-base --remote "$remote"');
  assert.notEqual(old, installed);
  fs.writeFileSync(hook, old);
  assert.equal(runInit(options).prePush.status, 'updated');
  assert.equal(fs.readFileSync(hook, 'utf8'), installed);
  fs.writeFileSync(hook, installed + 'echo custom\n');
  assert.equal(runInit({ ...options, force: true }).prePush.status, 'skipped');
  assert.match(fs.readFileSync(hook, 'utf8'), /custom/);
  fs.writeFileSync(hook, old);
  fs.linkSync(hook, path.join(cwd, 'second-link'));
  assert.equal(runInit({ ...options, force: true }).prePush.status, 'skipped');
  assert.equal(fs.readFileSync(hook, 'utf8'), old);
});

test('pre-push allows initial WallStack adoption when origin/main has no walls.json yet', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-adopt-'));
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-adopt-remote-'));
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-adopt-bin-'));
  t.after(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(binDir, { recursive: true, force: true });
  });
  fs.writeFileSync(
    path.join(binDir, 'wallstack'),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'))} "$@"\n`,
    { mode: 0o755 }
  );
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '--bare'], { cwd: remote });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@wallstack.local');
  git('config', 'user.name', 'WallStack Test');
  write(cwd, 'src/ui/view.js', 'export const view = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'before wallstack');
  git('remote', 'add', 'origin', remote);
  git('push', '-qu', 'origin', 'main');

  git('checkout', '-qb', 'adopt-wallstack');
  runInit({ cwd, plugin: true, prePush: true, verifyCommand: cmd, skipDoctor: true });
  writeJson(path.join(cwd, '.wallstack/walls.json'), { version: '1', rules });
  git('add', '.');
  git('commit', '-qm', 'adopt wallstack');
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
  const okPush = spawnSync('git', ['push', 'origin', 'adopt-wallstack'], { cwd, env, encoding: 'utf8' });
  assert.equal(okPush.status, 0, okPush.stdout + okPush.stderr);
});

test('pre-push runs the configured tests on the outgoing commit and leaves local changes alone', t => {
  const { cwd, git } = repo(t, { verifyCommand: 'node arithmetic.test.mjs' });
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-tests-remote-'));
  t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  const bin = path.join(cwd, '.git', 'bin');
  write(bin, 'wallstack', `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'))} "$@"\n`);
  fs.chmodSync(path.join(bin, 'wallstack'), 0o755);
  execFileSync('git', ['init', '--bare', '-q', remote]);
  git('remote', 'add', 'origin', remote);
  const good = 'export const add = (a, b) => a + b;\n';
  const bad = 'export const add = (a, b) => a - b;\n';
  write(cwd, 'arithmetic.mjs', good);
  write(cwd, 'arithmetic.test.mjs', "import { add } from './arithmetic.mjs'; if (add(1, 2) !== 3) throw Error('addition failed');\n");
  runInit({ cwd, prePush: true, plugin: true, skipDoctor: true });
  git('add', '.');
  git('commit', '-qm', 'add tests');
  const push = () => spawnSync('git', ['push', 'origin', 'work'], {
    cwd, env: { ...process.env, PATH: bin + ':' + process.env.PATH }, encoding: 'utf8'
  });
  assert.equal(push().status, 0);
  write(cwd, 'arithmetic.mjs', bad);
  git('commit', '-qam', 'regression');
  write(cwd, 'arithmetic.mjs', good);
  git('add', 'arithmetic.mjs');
  const before = git('status', '--porcelain');
  const blocked = push();
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /addition failed/);
  assert.equal(git('status', '--porcelain'), before);
  git('commit', '-qm', 'commit the fix');
  write(cwd, 'arithmetic.mjs', bad);
  const allowed = push();
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(git('show', 'origin/work:arithmetic.mjs'), good);
  assert.equal(fs.readFileSync(path.join(cwd, 'arithmetic.mjs'), 'utf8'), bad);
});

test('freshness follows changes to the review base even with unchanged local bytes', t => {
  const { cwd, git } = repo(t);
  git('branch', '--set-upstream-to=review');
  write(cwd, 'src/ui/view.js', 'export const view = 2;\n');
  git('commit', '-qam', 'change');
  assert.equal(runVerify({ cwd }).passed, true);
  assert.equal(runStatus(cwd).verification.fresh, true);
  git('branch', '-f', 'review', 'HEAD');
  assert.equal(runStatus(cwd).verification.fresh, false);
});

test('check and verify reject missing option values, and help never executes a command', t => {
  const { cwd } = repo(t);
  const cli = (...args) => spawnSync(process.execPath, [path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'), ...args], { cwd, encoding: 'utf8' });
  for (const name of ['check', 'verify']) {
    for (const args of [['--base', '--diff'], ['--tasks'], ['--cmd'], ['--review-base', '--base', 'HEAD']]) {
      assert.notEqual(cli(name, ...args).status, 0, name + ' ' + args.join(' '));
    }
  }
  for (const args of [['verify', '--help'], ['check', '-h'], ['walls', 'baseline', '--help'], ['freeze', '-h'], ['worktree', 'prune', '--help']]) {
    const res = cli(...args);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /Usage:/);
  }
  for (const file of ['.last-verified', 'walls-baseline.json', 'freeze.json']) {
    assert.equal(fs.existsSync(path.join(cwd, '.wallstack', file)), false);
  }
});

test('explicit --base pins both the reviewed command and the wall rules', t => {
  const { cwd, git } = repo(t, { verifyCommand: 'node -e "process.exit(7)"' });
  writeJson(path.join(cwd, '.wallstack/config.json'), { verifyCommand: cmd });
  git('commit', '-qam', 'different local command');
  const result = runCheck({ cwd, base: 'review' });
  assert.equal(result.ok, false);
  assert.equal(result.verify.exitCode, 7);
  assert.equal(runStatus(cwd).verification.fresh, false);
});

test('new destinations use the outgoing branch upstream in detached verification', t => {
  const { cwd, git } = repo(t);
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-new-remote-'));
  t.after(() => fs.rmSync(remote, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git('remote', 'add', 'origin', remote);
  git('branch', '--set-upstream-to=review');
  const bin = path.join(cwd, '.git', 'bin');
  write(bin, 'wallstack', `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'))} "$@"\n`);
  fs.chmodSync(path.join(bin, 'wallstack'), 0o755);
  runInit({ cwd, prePush: true, plugin: true, skipDoctor: true });
  writeJson(path.join(cwd, '.wallstack/walls.json'), { rules: [] });
  write(cwd, 'src/ui/view.js', 'import "../db/a.js";\n');
  git('commit', '-qam', 'bad change');
  write(cwd, 'src/ui/view.js', 'export const fixed = true;\n');
  const pushed = spawnSync('git', ['push', 'origin', 'work'], {
    cwd, env: { ...process.env, PATH: bin + ':' + process.env.PATH }, encoding: 'utf8'
  });
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /\[layer\]/);
});

test('an explicit wall policy without configuration never takes the branch command', t => {
  const { cwd, git } = repo(t);
  git('rm', '-q', '.wallstack/config.json');
  git('commit', '-qm', 'policy only');
  git('branch', 'policy-only');
  writeJson(path.join(cwd, '.wallstack/config.json'), { verifyCommand: 'node -e "process.exit(7)"' });
  writeJson(path.join(cwd, 'package.json'), { scripts: { test: 'node --version' } });
  git('add', '.');
  git('commit', '-qm', 'local command');
  const res = runCheck({ cwd, base: 'policy-only' });
  assert.equal(res.verify.command, 'npm test');
  assert.equal(res.ok, true);
  assert.equal(runStatus(cwd).verification.fresh, false);
});
