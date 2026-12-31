import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInit } from '../lib/installer.mjs';
import { PACKAGE_ROOT, readJsonSafe, writeJson } from '../lib/paths.mjs';
import { formatValidateResult, runValidate } from '../lib/validator.mjs';
import { detectVerifyCommand, discoverWalls } from '../lib/walls-discover.mjs';
import { checkWalls } from '../lib/walls.mjs';

const CLI = path.join(PACKAGE_ROOT, 'bin', 'wallstack.mjs');

function runCli(args, cwd = PACKAGE_ROOT, input = undefined) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, input, encoding: 'utf8' });
}

function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-v3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@wallstack.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'WallStack Test'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

test('wallstack hook dispatches allow and deny decisions and fails closed on unknown hooks', (t) => {
  const repo = makeRepo(t);
  writeJson(path.join(repo, '.wallstack/walls.json'), {
    version: '1',
    rules: [{ id: 'no-ui-db', type: 'forbidden-import', from: ['src/ui/**'], deny: ['**/db/**'], message: 'No UI->DB', remediation: 'Use service' }]
  });
  const bad = runCli(['hook', 'guard-patch'], repo, JSON.stringify({
    cwd: repo, tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Add File: src/ui/a.js\n+import "../db/store.js";\n*** End Patch' }
  }));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /no-ui-db/);

  const good = runCli(['hook', 'guard-patch'], repo, JSON.stringify({
    cwd: repo, tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Add File: src/ui/a.js\n+import "../services/store.js";\n*** End Patch' }
  }));
  assert.equal(good.status, 0);

  const unknown = runCli(['hook', 'does-not-exist'], repo, '{}');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown hook/);
});

test('walls discover infers clean boundaries with zero day-1 false positives and flags legacy crossings', (t) => {
  const repo = makeRepo(t);
  fs.mkdirSync(path.join(repo, 'src/ui'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src/db'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src/services'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'bin'), { recursive: true });

  fs.writeFileSync(path.join(repo, 'src/ui/view.js'), 'import "../services/api.js";\n');
  fs.writeFileSync(path.join(repo, 'src/services/api.js'), 'import "../db/repo.js";\n');
  fs.writeFileSync(path.join(repo, 'src/db/repo.js'), 'export const query = () => 1;\n');
  fs.writeFileSync(path.join(repo, 'lib/core.js'), 'import "../bin/cli.js";\n');
  fs.writeFileSync(path.join(repo, 'bin/cli.js'), 'export const run = () => 1;\n');

  const discovered = discoverWalls(repo);
  const ids = discovered.rules.map((r) => r.id);
  assert.ok(ids.includes('no-ui-importing-db'));
  assert.ok(ids.includes('no-services-importing-ui'));
  assert.ok(ids.includes('max-source-module-lines'));
  assert.ok(!ids.includes('no-lib-importing-bin'), 'crossing layer must not cause day-1 false positives');
  assert.equal(discovered.legacyOpportunities.some((o) => o.id === 'no-lib-importing-bin' && o.existingEdges === 1), true);

  const writeRes = runCli(['walls', 'discover', '--write', repo], repo);
  assert.equal(writeRes.status, 0, writeRes.stderr);
  assert.equal(checkWalls(repo).ok, true, 'discovered walls must pass with zero day-1 violations');
});

test('init auto-detects test runners, enables smart gates, and --plugin writes zero .codex/.agents files', (t) => {
  const pyRepo = makeRepo(t);
  fs.writeFileSync(path.join(pyRepo, 'pyproject.toml'), '[tool.pytest.ini_options]\n');
  assert.deepEqual(detectVerifyCommand(pyRepo), { command: 'pytest', detected: true, source: 'Python project' });

  const goRepo = makeRepo(t);
  fs.writeFileSync(path.join(goRepo, 'go.mod'), 'module example.com/app\n');
  assert.equal(detectVerifyCommand(goRepo).command, 'go test ./...');

  const emptyRepo = makeRepo(t);
  const emptyInit = runInit({ cwd: emptyRepo, plugin: true });
  assert.equal(emptyInit.mode, 'plugin');
  assert.equal(fs.existsSync(path.join(emptyRepo, '.codex')), false);
  assert.equal(fs.existsSync(path.join(emptyRepo, '.agents')), false);
  assert.equal(fs.existsSync(path.join(emptyRepo, 'playbooks')), false);
  assert.equal(fs.existsSync(path.join(emptyRepo, 'docs')), false);
  assert.ok(fs.existsSync(path.join(emptyRepo, '.wallstack/walls.json')));
  const emptyCfg = readJsonSafe(path.join(emptyRepo, '.wallstack/config.json'));
  assert.equal(emptyCfg.strictEvidenceGate, false, 'empty repo without tests should not false-block');
  assert.equal(emptyCfg.strictAntiSkip, true);

  const nodeRepo = makeRepo(t);
  writeJson(path.join(nodeRepo, 'package.json'), { name: 'demo', scripts: { test: 'node --test' } });
  fs.writeFileSync(path.join(nodeRepo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  runInit({ cwd: nodeRepo, plugin: true });
  const nodeCfg = readJsonSafe(path.join(nodeRepo, '.wallstack/config.json'));
  assert.equal(nodeCfg.verifyCommand, 'pnpm test');
  assert.equal(nodeCfg.strictEvidenceGate, true);
  assert.equal(nodeCfg.ignoreDocOnlyChanges, true);
});

test('code-aware stop-evidence-gate allows pure markdown edits and blocks unverified code edits', (t) => {
  const repo = makeRepo(t);
  fs.writeFileSync(path.join(repo, 'README.md'), '# Init\n');
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });
  writeJson(path.join(repo, '.wallstack/config.json'), {
    verifyCommand: 'node -e "process.exit(0)"',
    strictEvidenceGate: true,
    ignoreDocOnlyChanges: true
  });
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'config'], { cwd: repo, stdio: 'ignore' });

  fs.writeFileSync(path.join(repo, 'README.md'), '# Updated docs\n');
  const docsStop = runCli(['hook', 'stop-evidence-gate'], repo, JSON.stringify({ cwd: repo }));
  assert.equal(docsStop.status, 0, docsStop.stderr);

  fs.writeFileSync(path.join(repo, 'index.js'), 'export const x = 1;\n');
  const codeStop = runCli(['hook', 'stop-evidence-gate'], repo, JSON.stringify({ cwd: repo }));
  assert.equal(codeStop.status, 2);
  assert.equal(JSON.parse(codeStop.stdout.trim()).decision, 'block');

  const checked = runCli(['check'], repo);
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.match(checked.stdout, /WallStack Check — PASS/);

  const afterCheck = runCli(['hook', 'stop-evidence-gate'], repo, JSON.stringify({ cwd: repo }));
  assert.equal(afterCheck.status, 0);
});

test('freeze --off lifts active freeze and playbook command reads bundled playbooks and contracts', (t) => {
  const repo = makeRepo(t);
  assert.equal(runCli(['freeze', 'src'], repo).status, 0);
  assert.match(runCli(['freeze', '--status'], repo).stdout, /Freeze ACTIVE/);
  assert.equal(runCli(['freeze', '--off'], repo).status, 0);
  assert.match(runCli(['freeze', '--status'], repo).stdout, /Freeze INACTIVE/);

  const listPb = runCli(['playbook', '--list']);
  assert.equal(listPb.status, 0);
  assert.match(listPb.stdout, /bug-fix/);
  assert.match(listPb.stdout, /evidence-contract/);

  const readPb = runCli(['playbook', 'bug-fix']);
  assert.equal(readPb.status, 0);
  assert.ok(readPb.stdout.length > 50);
});

function validationFixture(t) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-privacy-'));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  const { files } = readJsonSafe(path.join(PACKAGE_ROOT, 'package.json'));
  for (const rel of [...files, 'package.json', 'CONTRIBUTING.md', '.gitignore']) {
    fs.cpSync(path.join(PACKAGE_ROOT, rel), path.join(copy, rel), { recursive: true });
  }
  assert.equal(runValidate(copy).ok, true);
  return copy;
}

test('validate privacy hygiene catches hardcoded home paths, tokens, and missing gitignore entries', (t) => {
  const copy = validationFixture(t);
  const leakHome = '/' + 'Users' + '/alice/secret/project';
  fs.appendFileSync(path.join(copy, 'README.md'), `\nSee ${leakHome}\n`);
  const homeFail = runValidate(copy);
  assert.equal(homeFail.ok, false);
  assert.ok(homeFail.errors.some((e) => /home path/i.test(e)));

  fs.writeFileSync(path.join(copy, 'README.md'), '# Clean\n');
  fs.writeFileSync(path.join(copy, '.gitignore'), 'node_modules/\n');
  const ignoreFail = runValidate(copy);
  assert.equal(ignoreFail.ok, false);
  assert.ok(ignoreFail.errors.some((e) => /\.gitignore missing/i.test(e)));
});

test('privacy checks cover registry inputs and tracked files without printing private values', t => {
  const root = validationFixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q');
  const email = ['private+dev', 'mail.example'].join('@');
  const phone = ['+61', '491', '570', '006'].join(' ');
  const token = 'npm_' + 'a'.repeat(30);
  const foreignName = ['P', 'Stack'].join('');
  const project = path.join(root, 'package.json');
  const pkg = readJsonSafe(project);
  fs.writeFileSync(path.join(root, '.env'), email);
  fs.writeFileSync(path.join(root, 'guide.md'), 'WallStack, test@example.org');
  git('add', 'guide.md');
  assert.deepEqual(runValidate(root).errors, []);

  writeJson(project, { ...pkg, author: { name: pkg.author, email } });
  fs.appendFileSync(path.join(root, 'lib/validator.mjs'), '\n// ' + token);
  fs.writeFileSync(path.join(root, 'guide.md'), [phone, foreignName].join('\n'));
  const errors = runValidate(root).errors.join('\n');
  assert.match(errors, /email address.*package\.json/i);
  assert.match(errors, /npm token.*lib\/validator\.mjs/);
  assert.match(errors, /phone number.*guide\.md/i);
  assert.match(errors, /external project.*guide\.md/i);
  for (const secret of [email, phone, token, foreignName]) assert.ok(!errors.includes(secret));
});

test('privacy checks reject foreign creator metadata and sensitive tracked filenames', t => {
  const root = validationFixture(t);
  const project = path.join(root, 'package.json');
  const pkg = readJsonSafe(project);
  writeJson(project, { ...pkg, author: 'Another Developer' });
  fs.writeFileSync(path.join(root, '.npmrc'), '');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-f', '.npmrc'], { cwd: root });
  const errors = runValidate(root).errors.join('\n');
  assert.match(errors, /author.*package\.json/i);
  assert.match(errors, /private file.*\.npmrc/i);
});

test('extracted packages include implicit files in the privacy scan and redact diagnostics', t => {
  const root = validationFixture(t);
  const email = ['private', 'example.org.other'].join('@');
  const license = path.join(root, 'LICENSE.md');
  fs.writeFileSync(license, 'test@example.org. WallStack by @ramcharan10');
  assert.deepEqual(runValidate(root).errors, []);

  fs.writeFileSync(license, email, 'utf16le');
  fs.writeFileSync(path.join(root, '._' + email), '');
  fs.writeFileSync(path.join(root, 'extra.md'), ['file://', 'Users', 'private'].join('/') + '\nCreated by ' + '@someone');
  const output = formatValidateResult(runValidate(root));
  assert.match(output, /email address.*LICENSE.md/);
  assert.match(output, /external creator reference.*extra.md/);
  assert.match(output, /home path.*extra.md/);
  assert.match(output, /filename \(redacted\)/);
  assert.ok(!output.includes(email) && !output.includes(root));
});

test('privacy scan rejects external symlinks without reporting the target', t => {
  const root = validationFixture(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-external-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const ignore = path.join(root, '.gitignore');
  fs.renameSync(ignore, path.join(outside, 'local'));
  fs.symlinkSync(outside, ignore, 'dir');
  const output = formatValidateResult(runValidate(root));
  assert.match(output, /\.gitignore must be a regular file/);
  assert.match(output, /outside the project/);
  assert.ok(!output.includes(outside));
});

test('packed validation rejects version drift even when both plugin files agree', t => {
  const root = validationFixture(t);
  const file = path.join(root, '.agents/plugins/marketplace.json');
  const market = readJsonSafe(file);
  market.plugins[0].version += '-stale';
  writeJson(file, market);
  assert.match(runValidate(root).errors.join('\n'), /marketplace.*version/i);
});

test('npm excludes local Codex state and packed validation rejects it by path', t => {
  const root = validationFixture(t);
  const local = ['.codex/config.toml', '.codex/log/local.log', '.codex/sessions/run.jsonl', '.codex/auth.json'];
  for (const rel of local) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'fixture');
  }
  const errors = runValidate(root).errors.join('\n');
  for (const rel of ['.codex/config.toml', '.codex/log', '.codex/sessions', '.codex/auth.json']) {
    assert.ok(errors.includes('Private file in public repository or package: ' + rel), rel);
  }
  const [archive] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--offline', '--json'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, npm_config_cache: path.join(root, '.cache') }
  }));
  const packed = new Set(archive.files.map(file => file.path));
  for (const rel of local) assert.ok(!packed.has(rel), rel);
  for (const rel of ['.codex/config.template.toml', '.codex/hooks.json', '.agents/plugins/marketplace.json']) {
    assert.ok(packed.has(rel), rel);
  }
});
