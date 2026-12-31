import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

test('WallStack ships a single dependency-free CLI and matching plugin manifests', () => {
  const pkg = JSON.parse(readFileSync('package.json'));
  assert.equal(pkg.name, 'wallstack');
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
  assert.deepEqual(Object.keys(pkg.bin), ['wallstack']);
  assert.match(execFileSync(process.execPath, [pkg.bin.wallstack, '--help'], { encoding: 'utf8' }), /wallstack/i);
  assert.equal(readFileSync('plugin.json', 'utf8'), readFileSync('.codex-plugin/plugin.json', 'utf8'));
  assert.equal(JSON.parse(readFileSync('plugin.json')).name, 'wallstack');
  for (const path of ['.agents/skills/wallstack/SKILL.md','.wallstack/config.json','templates/wallstack-config.json']) {
    assert.ok(existsSync(path), path);
  }
});

test('published files contain runtime inputs and omit local materials', () => {
  const pkg = JSON.parse(readFileSync('package.json'));
  for (const rel of [
    'AGENTS.md', '.wallstack/walls.json', '.codex/agents/', '.codex/hooks/', '.codex/hooks.json',
    '.codex/config.template.toml', '.codex-plugin/plugin.json', '.agents/plugins/marketplace.json',
    '.agents/skills/', 'docs/guide/', 'docs/contracts/'
  ]) {
    assert.ok(pkg.files.includes(rel), rel);
  }
  for (const rel of ['.agents/', '.codex/', '.codex-plugin/']) {
    assert.ok(!pkg.files.includes(rel), rel);
  }
  assert.ok(!pkg.files.includes('docs/'));
  assert.ok(!pkg.files.includes('references/'));
  for (const rel of ['research/','references/','.wallstack/bench-results/','.wallstack/loop-logs/']) {
    assert.ok(readFileSync('.gitignore','utf8').split('\n').includes(rel),rel);
  }
});

test('package, marketplace and plugin link to the public project', () => {
  const url = 'https://github.com/ramcharan10/WallStack';
  const load = file => JSON.parse(readFileSync(file, 'utf8'));
  const pkg = load('package.json');
  const plugin = load('plugin.json');
  const market = load('.agents/plugins/marketplace.json');
  assert.equal(pkg.homepage, url);
  assert.equal(pkg.bugs.url, url + '/issues');
  assert.equal(pkg.repository.url, url + '.git');
  assert.equal(market.owner.url, url);
  assert.equal(market.plugins.find(entry => entry.name === pkg.name).version, pkg.version);
  assert.equal(plugin.version, pkg.version);
  assert.equal(plugin.homepage, url);
  assert.equal(plugin.repository, url);
  assert.equal(plugin.author.url, url);
  assert.equal(plugin.interface.websiteURL, url);
  assert.equal(plugin.interface.supportURL, url + '/issues');
});
