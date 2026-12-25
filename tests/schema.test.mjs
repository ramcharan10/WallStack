import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT } from '../lib/paths.mjs';
import { parseToml } from '../lib/toml.mjs';

test('plugin.json and .codex-plugin/plugin.json are valid Codex manifests and byte-for-byte in sync', () => {
  const rootRaw = fs.readFileSync(path.join(PACKAGE_ROOT, 'plugin.json'), 'utf8');
  const codexRaw = fs.readFileSync(path.join(PACKAGE_ROOT, '.codex-plugin', 'plugin.json'), 'utf8');
  assert.equal(rootRaw, codexRaw, 'plugin.json and .codex-plugin/plugin.json must stay in sync');

  const manifest = JSON.parse(rootRaw);
  assert.equal(manifest.name, 'wallstack');
  assert.equal(manifest.skills, './.agents/skills/');
  assert.equal(manifest.hooks, './.codex/hooks.json');
  assert.equal(manifest.interface.displayName, 'WallStack');
  assert.equal(manifest.interface.category, 'Developer Tools');
  assert.ok(Array.isArray(manifest.interface.defaultPrompt) && manifest.interface.defaultPrompt.length >= 2);
});

test('.agents/plugins/marketplace.json exposes wallstack plugin', () => {
  const marketplace = JSON.parse(
    fs.readFileSync(path.join(PACKAGE_ROOT, '.agents', 'plugins', 'marketplace.json'), 'utf8')
  );
  assert.equal(marketplace.name, 'wallstack-marketplace');
  assert.ok(Array.isArray(marketplace.plugins));
  const entry = marketplace.plugins.find((p) => p.name === 'wallstack');
  assert.ok(entry, 'marketplace must expose wallstack entry');
  assert.equal(entry.source, '.');
  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
  const plugin = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'plugin.json'), 'utf8'));
  assert.equal(entry.version, pkg.version, 'marketplace and npm versions must match');
  assert.equal(plugin.version, pkg.version, 'Codex and npm versions must match');
});

test('.codex/hooks.json conforms strictly to Codex 0.170 top-level "hooks" schema with Bash + apply_patch guards', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, '.codex', 'hooks.json'), 'utf8'));
  const topKeys = Object.keys(doc);
  assert.deepEqual(topKeys, ['hooks'], 'Codex 0.170 skips hooks.json on unknown top-level keys');

  const ALLOWED_GROUP_KEYS = new Set(['matcher', 'hooks']);
  const ALLOWED_HANDLER_KEYS = new Set([
    'type',
    'command',
    'commandWindows',
    'command_windows',
    'timeout',
    'async',
    'statusMessage',
    'additionalContextLimit'
  ]);

  for (const evt of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
    assert.ok(Array.isArray(doc.hooks[evt]) && doc.hooks[evt].length > 0, `missing hooks.${evt}`);
    for (const group of doc.hooks[evt]) {
      for (const gk of Object.keys(group)) {
        assert.ok(ALLOWED_GROUP_KEYS.has(gk), `unexpected group key "${gk}" in hooks.${evt}`);
      }
      for (const h of group.hooks) {
        for (const hk of Object.keys(h)) {
          assert.ok(ALLOWED_HANDLER_KEYS.has(hk), `unexpected handler key "${hk}" in hooks.${evt}`);
        }
        assert.equal(h.type, 'command');
        const match = h.command.match(/(\.codex\/hooks\/[^\s]+)/);
        assert.ok(match, `expected hook script path in "${h.command}"`);
        assert.ok(fs.existsSync(path.join(PACKAGE_ROOT, match[1])), `missing ${match[1]}`);
      }
    }
  }

  assert.equal(doc.hooks.SessionStart[0].hooks[0].additionalContextLimit, 0);

  const preMatchers = doc.hooks.PreToolUse.map((g) => g.matcher).sort();
  assert.deepEqual(preMatchers, ['Bash', 'apply_patch']);
});

test('all 8 explicit-only Codex skills ship agents/openai.yaml with allow_implicit_invocation: false', () => {
  const explicitSkills = [
    'arena',
    'architect',
    'babysit',
    'compound',
    'handoff',
    'perf',
    'security',
    'ship'
  ];
  for (const name of explicitSkills) {
    const policyPath = path.join(PACKAGE_ROOT, '.agents', 'skills', name, 'agents', 'openai.yaml');
    assert.ok(fs.existsSync(policyPath), `missing ${policyPath}`);
    const content = fs.readFileSync(policyPath, 'utf8');
    assert.match(content, /allow_implicit_invocation\s*:\s*false\b/);
  }
});

test('.codex/agents/*.toml defines exactly 5 bounded Codex V2 agents with valid schema', () => {
  const agentsDir = path.join(PACKAGE_ROOT, '.codex', 'agents');
  const files = fs
    .readdirSync(agentsDir)
    .filter((f) => !f.startsWith('._') && f.endsWith('.toml'))
    .sort();
  assert.deepEqual(files, [
    'architect.toml',
    'evaluator.toml',
    'explorer.toml',
    'security-auditor.toml',
    'worker.toml'
  ]);

  const parsed = Object.fromEntries(
    files.map((f) => [f, parseToml(fs.readFileSync(path.join(agentsDir, f), 'utf8'))])
  );

  assert.equal(parsed['explorer.toml'].sandbox_mode, 'read-only');
  assert.equal(parsed['explorer.toml'].model_reasoning_effort, 'medium');

  assert.equal(parsed['architect.toml'].sandbox_mode, 'read-only');
  assert.equal(parsed['architect.toml'].model_reasoning_effort, 'high');

  assert.equal(parsed['worker.toml'].sandbox_mode, 'workspace-write');
  assert.equal(parsed['worker.toml'].model_reasoning_effort, 'high');
  assert.match(parsed['worker.toml'].developer_instructions, /do NOT spawn subagents/i);

  assert.equal(parsed['evaluator.toml'].sandbox_mode, 'read-only');
  assert.equal(parsed['evaluator.toml'].model_reasoning_effort, 'high');

  assert.equal(parsed['security-auditor.toml'].sandbox_mode, 'read-only');
  assert.equal(parsed['security-auditor.toml'].model_reasoning_effort, 'high');

  for (const [file, cfg] of Object.entries(parsed)) {
    assert.ok(cfg.name && cfg.description && cfg.developer_instructions, `missing required fields in ${file}`);
  }
});

test('.codex/config.template.toml enables Codex hooks feature and JSON templates parse cleanly', () => {
  const cfg = parseToml(
    fs.readFileSync(path.join(PACKAGE_ROOT, '.codex', 'config.template.toml'), 'utf8')
  );
  assert.equal(cfg.sandbox_mode, 'workspace-write');
  assert.equal(cfg.approval_policy, 'on-request');
  assert.equal(cfg.features?.hooks, true);
  assert.equal(cfg.features?.plugin_hooks, true);

  const wallstackCfg = JSON.parse(
    fs.readFileSync(path.join(PACKAGE_ROOT, 'templates', 'wallstack-config.json'), 'utf8')
  );
  assert.equal(wallstackCfg.agentsMdMaxLines, 40);
  assert.ok(Array.isArray(wallstackCfg.frozenPaths));

  const tasksTpl = JSON.parse(
    fs.readFileSync(path.join(PACKAGE_ROOT, 'templates', 'tasks.template.json'), 'utf8')
  );
  assert.ok(Array.isArray(tasksTpl.tasks) && tasksTpl.tasks.length >= 1);

  const evalSuite = JSON.parse(
    fs.readFileSync(path.join(PACKAGE_ROOT, 'evals', 'tasks.sample.json'), 'utf8')
  );
  assert.ok(Array.isArray(evalSuite.tasks) && evalSuite.tasks.length >= 3);
});
