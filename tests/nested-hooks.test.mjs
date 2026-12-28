import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInit } from '../lib/installer.mjs';
import { PACKAGE_ROOT, writeJson } from '../lib/paths.mjs';
import { runVerify } from '../lib/verify.mjs';

function fixture(t, mode) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wallstack 'test $dir-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const binDir = path.join(tmp, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(
    path.join(binDir, 'wallstack'),
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'))} "$@"\n`,
    { mode: 0o755 }
  );
  const root = path.join(tmp, 'repo');
  const cwd = path.join(root, 'packages/app');
  fs.mkdirSync(cwd, { recursive: true });
  if (mode !== 'non-git') execFileSync('git', ['init', '-b', 'fixture'], { cwd: root });
  const install = mode === 'project' || mode === 'project-copy' || mode === 'non-git' ? root : path.join(tmp, 'install');
  const copyHooks = mode === 'project-copy' || mode === 'plugin';
  runInit({ cwd: install, scope: mode === 'global' ? 'global' : 'project', copyHooks });
  writeJson(path.join(root, '.wallstack/config.json'), {
    strictEvidenceGate: true, strictAntiSkip: true, verifyCommand: 'node -v',
    postEditCommand: 'echo ok > ran-check', frozenPaths: ['packages/app/frozen']
  });
  writeJson(path.join(root, '.wallstack/freeze.json'), { allowedPaths: ['packages/app', 'src'] });
  fs.copyFileSync(path.join(PACKAGE_ROOT, 'templates/walls.template.json'), path.join(root, '.wallstack/walls.json'));
  const { hooks } = JSON.parse(fs.readFileSync(path.join(install, '.codex/hooks.json')));
  const commands = Object.values(hooks).flat().flatMap(group => group.hooks.map(h => h.command));
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
  delete env.PLUGIN_ROOT;
  if (mode === 'plugin') env.PLUGIN_ROOT = install;
  function run(name, payload = {}, status = 0, launch = cwd) {
    const command = commands.find(cmd => cmd.includes('/' + name + '.mjs') || cmd.includes('hook ' + name));
    const result = spawnSync('sh', ['-c', command], {
      cwd: launch, encoding: 'utf8', env, input: JSON.stringify({ cwd, ...payload })
    });
    assert.equal(result.status, status, result.stderr || command);
    return result;
  }
  return { cwd, root, run };
}

for (const mode of ['project', 'project-copy', 'non-git', 'plugin', 'global']) {
  test(mode + ' hooks find root policy and resolve relative files from the nested payload cwd', t => {
    const { cwd, root, run } = fixture(t, mode);
    assert.match(run('session-context').stdout, /FREEZE ACTIVE/);
    assert.match(run('prompt-router').stdout, /Freeze boundary active/);
    const bash = (command, status) => run('guard-bash', { tool_input: { command } }, status);
    bash('touch local.js', 0);
    assert.match(bash('touch frozen/x.js', 2).stderr, /frozenPaths/);
    assert.match(bash('touch ../other.js', 2).stderr, /freeze is active/);
    const patch = (file, status, launch) => run('guard-patch', {
      tool_name: 'apply_patch',
      tool_input: { command: "*** Begin Patch\n*** Add File: " + file + "\n+import '../db/x.js';\n*** End Patch" }
    }, status, launch);
    patch('local.js', 0);
    patch('../../src/service/x.js', 0);
    assert.match(patch('../../src/ui/x.js', 2).stderr, /no-ui-importing-db/);
    assert.match(patch('frozen/x.js', 2, root).stderr, /frozen path/);
    assert.match(patch('../../../outside.js', 2).stderr, /Invalid patch target/);
    fs.writeFileSync(path.join(cwd, 'local.test.js'), 'it.only("bad", () => {});\n');
    const sensor = run('post-edit-sensor', { tool_input: { file_path: 'local.test.js' } }, 2, root);
    assert.match(sensor.stderr, /skipped\/focused/);
    assert.equal(JSON.parse(run('stop-evidence-gate', {}, 2).stdout).decision, 'block');
    if (mode === 'project' || mode === 'project-copy') {
      assert.equal(runVerify({ cwd: root }).passed, true);
      assert.deepEqual(JSON.parse(run('stop-evidence-gate').stdout), {});
    }
    run('post-edit-sensor');
    assert.equal(fs.existsSync(path.join(root, 'ran-check')), mode === 'project' || mode === 'project-copy' || mode === 'non-git');
    assert.equal(fs.existsSync(path.join(cwd, 'ran-check')), false);
  });
}

test('global hooks ignore shadow scripts and project commands, including from the repo root', t => {
  const { root, run } = fixture(t, 'global');
  const scripts = path.join(root, '.codex/hooks');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'post-edit-sensor.mjs'), 'process.exit(77)');
  run('post-edit-sensor', { cwd: root }, 0, root);
  assert.equal(fs.existsSync(path.join(root, 'ran-check')), false);
});

test('nested configuration cannot shadow Git root walls during a patch move', t => {
  const { cwd, run } = fixture(t, 'project');
  writeJson(path.join(cwd, '.wallstack/walls.json'), { rules: [] });
  fs.writeFileSync(path.join(cwd, 'old file.js'), "import '../db/x.js';\n");
  const command = [
    '*** Begin Patch', '*** Update File: old file.js',
    '*** Move to: ../../src/ui/new file.js', '*** End Patch'
  ].join('\n');
  const result = run('guard-patch', { tool_input: { command } }, 2);
  assert.match(result.stderr, /no-ui-importing-db.*src\/ui\/new file.js/);
});

test('quoted and escaped Bash paths resolve from the package under root restrictions', t => {
  const { root, run } = fixture(t, 'project');
  writeJson(path.join(root, '.wallstack/config.json'), {
    frozenPaths: ['packages/app/frozen', 'src/private files']
  });
  const bash = (command, status) => run('guard-bash', { tool_input: { command } }, status);
  for (const command of [
    'touch "frozen/a b.txt"',
    "echo ok >> '../../src/private files/log.txt'",
    'cp "file one" ../../src/private\\ files/copy',
    'mv "../../src/private files/docs.md" "safe copy.md"',
    'printf ok | tee ../../src/"private files"/log',
    'sed -i "s/a/b/" "frozen/new file.txt"'
  ]) assert.match(bash(command, 2).stderr, /frozenPaths/, command);
  for (const command of [
    "mkdir '../other files'",
    'echo ok > "../other files/log"',
    'touch ../other\\ files/doc'
  ]) assert.match(bash(command, 2).stderr, /freeze is active/, command);
  for (const command of [
    'touch "safe file.txt" safe\\ copy.txt',
    "echo 'touch frozen/a; echo example > ../bad' > 'local log'",
    'printf "%s" "sample && touch frozen/b | tee ../bad"',
    'cp "../../src/private files/docs.md" "safe copy.md" 2>&1',
    'touch "safe; touch frozen/a"',
    'touch "../../src/private files copy/x"'
  ]) bash(command, 0);
});

test('inline interpreter writes honor root and package paths without a temporary freeze', t => {
  const { root, run } = fixture(t, 'project');
  fs.unlinkSync(path.join(root, '.wallstack/freeze.json'));
  const write = (name, status) => run('guard-bash', {
    tool_input: { command: "node -e \"require('fs').writeFileSync('" + name + "', 'data')\"" }
  }, status);
  for (const name of ['frozen/x.js', '../app/frozen/x.js', 'packages/app/frozen/x.js']) {
    assert.match(write(name, 2).stderr, /frozenPaths/);
  }
  for (const name of ['safe/frozen/x.js', 'frozen-copy/x.js', '../../packages/app/frozen-copy/x.js']) {
    write(name, 0);
  }
});

test('CLI freeze and verification from a package directory use the same project as the hooks', t => {
  const { cwd, root, run } = fixture(t, 'project');
  const cli = (...args) => execFileSync(process.execPath, [path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'), ...args],
    { cwd, encoding: 'utf8', stdio: 'pipe' });
  cli('freeze', 'src');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, '.wallstack/freeze.json'))).allowedPaths, ['packages/app/src']);
  assert.match(cli('freeze', '--status'), /packages\/app\/src/);
  run('guard-bash', { tool_input: { command: 'touch src/ok.js' } });
  run('guard-bash', { tool_input: { command: 'touch other.js' } }, 2);
  const command = '*** Begin Patch\n*** Add File: other.js\n+ok\n*** End Patch';
  assert.match(run('guard-patch', { tool_input: { command } }, 2).stderr, /freeze/i);
  cli('unfreeze');
  assert.equal(fs.existsSync(path.join(root, '.wallstack/freeze.json')), false);
  run('guard-patch', { tool_input: { command } });
  assert.equal(JSON.parse(cli('walls', '--json')).configured, true);
  assert.match(cli('doctor'), /Valid \.wallstack\/config/);
  writeJson(path.join(cwd, 'inventory.json'), {tasks:[{id:'first', files:['.agents','.codex','.wallstack',
    'AGENTS.md','docs','playbooks','packages']}]});
  assert.match(cli('verify', '--tasks', 'inventory.json'), /File Inventory: PASS/);
  const status = JSON.parse(cli('status', '--json'));
  assert.equal(status.verification.command, 'node -v');
  assert.equal(status.verification.fresh, true);
  assert.equal(fs.existsSync(path.join(cwd, '.wallstack')), false);
  assert.deepEqual(JSON.parse(run('stop-evidence-gate').stdout), {});
});

test('a freeze created before project setup still binds to Git root', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-new-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const cwd = path.join(root, 'src');
  fs.mkdirSync(cwd);
  execFileSync(process.execPath, [path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'), 'freeze', '.'], { cwd });
  const state = path.join(root, '.wallstack/freeze.json');
  assert.ok(fs.existsSync(state));
  assert.deepEqual(JSON.parse(fs.readFileSync(state)).allowedPaths, ['src']);
});

test('a project post-edit command never runs when its strict setting is invalid', t => {
  const { root, run } = fixture(t, 'project');
  writeJson(path.join(root, '.wallstack/config.json'), {
    strictPostEdit: 'true', postEditCommand: 'echo ok > ran-check'
  });
  assert.match(run('post-edit-sensor', {}, 2).stderr, /strictPostEdit/);
  assert.ok(!fs.existsSync(path.join(root, 'ran-check')));
});

test('package-relative inventory and blast radius resolve paths in the enclosing Git repository', t => {
  const { cwd, root } = fixture(t, 'project');
  runInit({ cwd });
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'initial');
  fs.writeFileSync(path.join(cwd, 'module.js'), 'export const ok = true;\n');
  writeJson(path.join(cwd, '.wallstack/changes/task/tasks.json'), { tasks: [{ id: 'one', files: ['module.js'] }] });
  const radius = JSON.parse(execFileSync(process.execPath, [path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'),
    'blast-radius', '--json'], { cwd, encoding: 'utf8' }));
  assert.deepEqual(radius.changedFiles, ['module.js']);
  const verified = runVerify({ cwd, cmd: 'node --version', tasksFile: '.wallstack/changes/task/tasks.json' });
  assert.deepEqual(verified.inventory.changed, ['module.js']);
  assert.equal(verified.passed, true);
  fs.writeFileSync(path.join(root, 'outside.js'), 'unrelated\n');
  const extra = runVerify({ cwd, cmd: 'node --version', tasksFile: '.wallstack/changes/task/tasks.json' });
  assert.equal(extra.passed, false);
  assert.deepEqual(extra.inventory.undeclared, ['../../outside.js']);
});
