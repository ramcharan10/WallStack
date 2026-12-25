import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInit } from '../lib/installer.mjs';
import { PACKAGE_ROOT } from '../lib/paths.mjs';

test('init preserves unrelated hooks and appends each missing handler exactly once', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-init-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, '.codex', 'hooks.json');
  const expected = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, '.codex/hooks.json'))).hooks;
  const foreign = { matcher: 'apply_patch', hooks: [{ type: 'command', command: 'node .codex/hooks/mine.mjs' }] };
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [foreign, expected.PreToolUse[0]] } }));

  assert.ok(runInit({ cwd }).updated.includes(file));
  const installed = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(installed).hooks, { ...expected, PreToolUse: [foreign, ...expected.PreToolUse] });
  assert.ok(runInit({ cwd }).skipped.includes(file));
  assert.equal(fs.readFileSync(file, 'utf8'), installed);
  runInit({ cwd, force: true });
  assert.equal(fs.readFileSync(file, 'utf8'), installed);
});

test('upgrading a project preserves trusted slots with the original relative commands', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-upgrade-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = path.join(cwd, '.codex', 'hooks.json');
  const legacy = { matcher: 'apply_patch', hooks: [
    { type: 'command', command: 'node .codex/hooks/guard-patch.mjs', timeout: 10 }
  ] };
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [legacy] } }));
  runInit({ cwd });
  const { PreToolUse } = JSON.parse(fs.readFileSync(file)).hooks;
  assert.deepEqual(PreToolUse.filter((group) => group.matcher === 'apply_patch'), [legacy]);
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
