import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { formatInitSummary, runInit } from '../lib/installer.mjs';
import { PACKAGE_ROOT } from '../lib/paths.mjs';

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-setup-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

function init(cwd, args, env = {}) {
  return spawnSync(process.execPath, [path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'), 'init', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, ...env }
  });
}

test('init help, unsupported options and missing option values never install anything', t => {
  const cwd = project(t);
  for (const args of [['--help'], ['-h'], ['--dry-run'], ['--plgin'], ['--scope'], ['--verify-cmd'], ['--verify-cmd', '  ']]) {
    const result = init(cwd, args);
    if (args[0].endsWith('h') || args[0] === '--help') {
      assert.equal(result.status, 0);
      assert.match(result.stdout, /--copy-hooks/);
    } else assert.notEqual(result.status, 0);
    assert.deepEqual(fs.readdirSync(cwd), [], args.join(' '));
  }
});

test('project setup preserves existing skill, agent and hook files on a normal install', t => {
  const cwd = project(t);
  const files = ['.agents/skills/review/SKILL.md', '.codex/agents/worker.toml', '.codex/hooks/guard-patch.mjs'];
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), 'project-specific');
  }
  const result = runInit({ cwd, skipDoctor: true, copyHooks: true });
  for (const file of files) {
    assert.equal(fs.readFileSync(path.join(cwd, file), 'utf8'), 'project-specific');
    assert.ok(result.skipped.includes(path.join(cwd, file)));
  }
});

test('plugin init writes only policy and can record an explicit Xcode command without running it', t => {
  const cwd = project(t);
  const cmd = 'xcodebuild test -scheme "Demo App" -destination "platform=iOS Simulator,name=Demo"';
  const result = init(cwd, ['--plugin', '--verify-cmd', cmd]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readdirSync(cwd), ['.wallstack']);
  const config = JSON.parse(fs.readFileSync(path.join(cwd, '.wallstack/config.json')));
  assert.equal(config.verifyCommand, cmd);
  assert.equal(config.strictEvidenceGate, true);
  assert.match(result.stdout, /xcodebuild test/);
});

test('second setup reports actual preserved config and wall count', t => {
  const cwd = project(t);
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  fs.mkdirSync(path.join(cwd, '.wallstack'));
  fs.writeFileSync(path.join(cwd, '.wallstack/config.json'), JSON.stringify({ verifyCommand: 'make test', strictEvidenceGate: false }));
  fs.writeFileSync(path.join(cwd, '.wallstack/walls.json'), '{"rules":[]}');
  const output = formatInitSummary(runInit({ cwd, skipDoctor: true }));
  assert.match(output, /make test/);
  assert.match(output, /gate OFF/);
  assert.match(output, /0 rule/);
  assert.doesNotMatch(output, /gate ON/);
});

test('npm exec installs hooks that still run when the temporary CLI is gone', t => {
  const cwd = project(t);
  const result = init(cwd, [], { npm_command: 'exec' });
  assert.equal(result.status, 0, result.stderr);
  const { hooks } = JSON.parse(fs.readFileSync(path.join(cwd, '.codex/hooks.json')));
  const command = hooks.PreToolUse.find(group => group.matcher === 'apply_patch').hooks[0].command;
  assert.match(command, /\.codex\/hooks\/guard-patch\.mjs/);
  const patch = '*** Begin Patch\n*** Add File: hello.js\n+export const x = 1;\n*** End Patch';
  const run = spawnSync('sh', ['-c', command], {
    cwd, encoding: 'utf8', env: { PATH: path.dirname(process.execPath) + ':/usr/bin:/bin' },
    input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: { command: patch } })
  });
  assert.equal(run.status, 0, run.stderr);
});

test('setup enables hooks without selecting a model, sandbox or approval policy', t => {
  const cwd = project(t);
  runInit({ cwd, copyHooks: true, skipDoctor: true });
  const toml = fs.readFileSync(path.join(cwd, '.codex/config.toml'), 'utf8');
  assert.match(toml, /\[features\]\nhooks = true/);
  assert.doesNotMatch(toml, /approval_policy|sandbox_mode|model_reasoning_effort/);
  const instructions = fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8');
  assert.match(instructions, /npx wallstack check/);
  assert.ok(instructions.trim().split('\n').length <= 40);
});

test('Xcode setup leaves the gate off until a trusted command is provided and preserves local policy', t => {
  const cwd = project(t);
  fs.mkdirSync(path.join(cwd, 'Demo.xcodeproj'));
  const options = { cwd, plugin: true, skipDoctor: true };
  const first = runInit(options);
  const config = path.join(cwd, '.wallstack/config.json');
  const initial = JSON.parse(fs.readFileSync(config));
  assert.equal(initial.strictEvidenceGate, false);
  const guidance = formatInitSummary(first);
  assert.match(guidance, /Run wallstack init --plugin --verify-cmd/);
  assert.match(guidance, /codex plugin marketplace add "\$WALLSTACK_SOURCE"/);
  assert.doesNotMatch(guidance, /npx wallstack|marketplace add ramcharan10\//);
  initial.frozenPaths = ['Secrets'];
  fs.writeFileSync(config, JSON.stringify(initial));
  const verifyCommand = 'xcodebuild test -scheme Demo';
  runInit({ ...options, verifyCommand });
  assert.deepEqual(JSON.parse(fs.readFileSync(config)), { ...initial, verifyCommand, strictEvidenceGate: true });
  assert.ok(runInit({ ...options, verifyCommand }).skipped.includes(config));
});

test('verbose build output does not fail a passing verification', async t => {
  const cwd = project(t);
  assert.equal(spawnSync('git', ['init', '-q'], { cwd }).status, 0);
  const { runVerify } = await import('../lib/verify.mjs');
  const result = runVerify({ cwd, cmd: 'node -e "process.stdout.write(String(0).repeat(2 * 1024 * 1024))"' });
  assert.equal(result.commandPassed, true);
  assert.equal(result.output.length, 2 * 1024 * 1024);
  assert.equal(result.passed, true);
});

test('discovery counts project code and leaves copies of bundled hooks out of starter rules', t => {
  const cwd = project(t);
  fs.mkdirSync(path.join(cwd, 'Demo'));
  fs.writeFileSync(path.join(cwd, 'Demo/App.swift'), 'import SwiftUI');
  const { discoveredWalls } = runInit({ cwd, copyHooks: true, skipDoctor: true });
  assert.equal(discoveredWalls.filesScanned, 1);
  assert.deepEqual(discoveredWalls.rules.find(rule => rule.type === 'max-lines').files, ['Demo/**/*.swift']);
});
