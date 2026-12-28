import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInit } from '../lib/installer.mjs';
import { PACKAGE_ROOT } from '../lib/paths.mjs';

function makeWallstackBinDir(t) {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-bin-'));
  t.after(() => fs.rmSync(binDir, { recursive: true, force: true }));
  const shim = path.join(binDir, 'wallstack');
  fs.writeFileSync(
    shim,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'))} "$@"\n`,
    { mode: 0o755 }
  );
  return binDir;
}

test('init preserves unrelated hooks and appends each missing handler exactly once', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-init-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, '.codex', 'hooks.json');
  const foreign = { matcher: 'apply_patch', hooks: [{ type: 'command', command: 'node .codex/hooks/mine.mjs' }] };
  const existingBash = { matcher: 'Bash', hooks: [{ type: 'command', command: 'wallstack hook guard-bash', timeout: 10 }] };
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [foreign, existingBash] } }));

  assert.ok(runInit({ cwd }).updated.includes(file));
  const installed = fs.readFileSync(file, 'utf8');
  const parsed = JSON.parse(installed).hooks;
  assert.equal(parsed.PreToolUse.length, 3);
  assert.deepEqual(parsed.PreToolUse[0], foreign);
  assert.equal(parsed.PreToolUse[1].hooks[0].command, 'wallstack hook guard-bash');
  assert.equal(parsed.PreToolUse[2].hooks[0].command, 'wallstack hook guard-patch');
  assert.equal(parsed.PostToolUse[0].hooks[0].command, 'wallstack hook post-edit-sensor --project');
  assert.ok(runInit({ cwd }).skipped.includes(file));
  assert.equal(fs.readFileSync(file, 'utf8'), installed);
  runInit({ cwd, force: true });
  assert.equal(fs.readFileSync(file, 'utf8'), installed);
});

test('upgrades replace only recognized legacy commands and preserve user slots and options', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-upgrade-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, '.codex', 'hooks.json');
  const user = { type: 'command', command: 'node .codex/hooks/guard-patch.mjs --custom' };
  const legacy = { matcher: 'apply_patch', hooks: [
    user, { type: 'command', command: 'node .codex/hooks/guard-patch.mjs', timeout: 30 }, user
  ] };
  const bash = { matcher: 'Bash', hooks: [
    { type: 'command', command: 'node "${PLUGIN_ROOT:-.}"/.codex/hooks/guard-bash.mjs' }
  ] };
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [legacy, bash] } }));
  runInit({ cwd });
  legacy.hooks[1].command = 'wallstack hook guard-patch';
  bash.hooks[0].command = 'wallstack hook guard-bash';
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).hooks.PreToolUse, [legacy, bash]);
  assert.ok(runInit({ cwd }).skipped.includes(file));
  const options = { cwd, scope: 'global' };
  assert.ok(runInit(options).updated.includes(file));
  assert.equal(JSON.parse(fs.readFileSync(file)).hooks.PreToolUse.length, 2);
  assert.equal(JSON.parse(fs.readFileSync(file)).hooks.PreToolUse[1].hooks[0].command, 'wallstack hook guard-bash --global');
  assert.ok(runInit(options).skipped.includes(file));
});

test('configure-codex enables existing feature keys in place and preserves other sections', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-config-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, '.codex/config.toml');
  fs.mkdirSync(path.dirname(file));
  const before = [
    '[profiles.dev.features]', 'hooks = true', 'plugin_hooks = true',
    '[features] # project settings', '  hooks=false  # review', 'other = false', 'plugin_hooks = false',
    '[profiles.other.features]', 'hooks = false', ''
  ].join('\r\n');
  fs.writeFileSync(file, before);
  const options = { cwd, configureCodex: true };
  assert.ok(runInit(options).updated.includes(file));
  const expected = before.replace('hooks=false', 'hooks=true').replace('plugin_hooks = false', 'plugin_hooks = true');
  assert.equal(fs.readFileSync(file, 'utf8'), expected);
  assert.ok(runInit(options).skipped.includes(file));
  assert.equal(fs.readFileSync(file, 'utf8'), expected);
});

test('configure-codex inserts only missing flags and never duplicates disabled ones', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-config-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, '.codex/config.toml');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '[features]\nhooks = false\n[other]\nplugin_hooks = true\n');
  const options = { cwd, configureCodex: true };
  runInit(options);
  const installed = fs.readFileSync(file, 'utf8');
  const [features, other] = installed.split('[other]');
  assert.deepEqual(features.trim().split('\n').sort(), ['[features]', 'hooks = true', 'plugin_hooks = true']);
  assert.equal(other, '\nplugin_hooks = true\n');
  assert.ok(runInit(options).skipped.includes(file));
  assert.equal(fs.readFileSync(file, 'utf8'), installed);
});

test('init leaves malformed configuration untouched', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-config-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, '.codex/config.toml');
  const hooks = path.join(cwd, '.codex/hooks.json');
  fs.mkdirSync(path.dirname(file));
  const invalidHooks = '{"hooks":{"PreToolUse":{"bad":"shape"}}}';
  fs.writeFileSync(hooks, invalidHooks);
  for (const bad of ['[features\nhooks = false', '[features]\nhooks = "false"', '[features]\nhooks = false\nhooks = true']) {
    fs.writeFileSync(file, bad);
    const result = runInit({ cwd, configureCodex: true });
    assert.ok(result.skipped.includes(file));
    assert.ok(result.skipped.includes(hooks));
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
    assert.equal(fs.readFileSync(hooks, 'utf8'), invalidHooks);
  }
});

for (const copyHooks of [false, true]) {
  test(`a project explicitly installed below a Git root runs its own reviewed handlers and policy (copyHooks=${copyHooks})`, (t) => {
    const outer = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-outer-')));
    t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
    const binDir = makeWallstackBinDir(t);
    execFileSync('git', ['init', '-q'], { cwd: outer });
    const project = path.join(outer, 'packages', "my 'app' $test");
    const dir = path.join(project, 'src');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(outer, '.codex/hooks'), { recursive: true });
    fs.writeFileSync(path.join(outer, '.codex/hooks/guard-patch.mjs'), 'process.exit(77);');
    runInit({ cwd: project, copyHooks });
    const manifest = path.join(project, '.codex/hooks.json');
    const { hooks } = JSON.parse(fs.readFileSync(manifest));
    const command = hooks.PreToolUse.find((g) => g.matcher === 'apply_patch').hooks[0].command;
    assert.ok(!command.includes(outer), 'commands must stay portable across clones');
    assert.ok(runInit({ cwd: project, copyHooks }).skipped.includes(manifest));
    fs.writeFileSync(path.join(project, '.wallstack/config.json'), JSON.stringify({ frozenPaths: ['src/frozen'] }));
    for (const cwd of [project, dir]) {
      const target = cwd === project ? 'src/frozen/file.js' : 'frozen/file.js';
      const patch = '*** Begin Patch\n*** Add File: ' + target + '\n+ok\n*** End Patch';
      const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
      delete env.PLUGIN_ROOT;
      const result = spawnSync('sh', ['-c', command], {
        cwd, env, encoding: 'utf8',
        input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: { command: patch } })
      });
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /frozen path/);
    }
  });
}
