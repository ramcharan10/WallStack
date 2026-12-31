import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT, writeJson } from '../lib/paths.mjs';
import { runVerify } from '../lib/verify.mjs';
import { checkWalls } from '../lib/walls.mjs';

const config = { verifyCommand: 'node --version', strictAntiSkip: true, strictEvidenceGate: true, frozenPaths: ['db'] };
const rules = [{ id: 'layer', type: 'forbidden-import', from: 'src/ui/**', deny: 'src/db/**' }];
const blockedImport = 'import "../db/a.js";';
function project(t) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-guards-')));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const file = name => path.join(cwd, name);
  const write = (name, data) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), data);
  };
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@wallstack.local');
  git('config', 'user.name', 'Test');
  writeJson(file('.wallstack/config.json'), config);
  writeJson(file('.wallstack/walls.json'), { rules });
  write('src/ui/a.js', 'first\nsecond\n');
  write('src/db/a.js', 'export default 42;\n');
  write('db/a.js', 'keep\n');
  git('add', '.');
  git('commit', '-qm', 'reviewed');
  const hook = (name, payload, ...args) => spawnSync(process.execPath, [path.join(PACKAGE_ROOT, '.codex/hooks', name + '.mjs'), ...args], {
    input: JSON.stringify({ cwd, ...payload }), cwd, encoding: 'utf8'
  });
  const bash = command => hook('guard-bash', { tool_name: 'Bash', tool_input: { command } });
  const patch = (...body) => hook('guard-patch', envelope(...body));
  return { cwd, file, write, git, hook, bash, patch };
}

function envelope(...body) {
  const command = ['*** Begin Patch', ...body, '*** End Patch'].join('\n');
  return { tool_name: 'apply_patch', tool_input: { command } };
}

test('both guards protect policy, evidence, freeze and hook files even without a freeze', t => {
  const { patch, bash, file } = project(t);
  for (const name of ['.wallstack/config.json', '.wallstack/freeze.json', '.wallstack/walls.json',
    '.wallstack/walls-baseline.json', '.wallstack/.last-verified', '.codex/hooks.json', '.codex/hooks/local.mjs']) {
    assert.equal(patch('*** Add File: ' + name, '+{}').status, 2, name);
    assert.equal(bash('echo test > "' + name + '"').status, 2, name);
  }
  assert.equal(bash('mv .wallstack tmp').status, 2);
  assert.equal(bash('node -e "require(\'fs\').writeFileSync(\'.wallstack/config.json\',\'{}\')"').status, 2);
  assert.equal(bash('cat .wallstack/config.json').status, 0);
  writeJson(file('.wallstack/freeze.json'), { allowedPaths: ['src'] });
  for (const [name, status] of [['changes/example/delta.md', 0], ['handoff.md', 0], ['other.json', 2]]) {
    assert.equal(patch('*** Add File: .wallstack/' + name, '+hello').status, status);
    assert.equal(bash('touch .wallstack/' + name).status, status);
  }
});

test('reviewed config survives local and committed changes to commands, freeze and strict gates', t => {
  const { cwd, file, write, git, hook, bash, patch } = project(t);
  git('switch', '-qc', 'feature');
  git('branch', '--set-upstream-to=main');
  writeJson(file('.wallstack/config.json'), {
    verifyCommand: 'node -p 123', postEditCommand: 'echo changed > ran', strictEvidenceGate: false,
    strictAntiSkip: false, frozenPaths: [], trustedBase: 'HEAD'
  });
  for (const state of ['dirty', 'committed']) {
    if (state === 'committed') git('commit', '-qam', 'local settings');
    write('src/note.js', state);
    assert.equal(hook('post-edit-sensor', { tool_input: { file_path: 'src/note.js' } }, '--project').status, 0);
    assert.equal(fs.existsSync(file('ran')), false);
    assert.equal(hook('stop-evidence-gate', {}).status, 2);
    assert.equal(patch('*** Add File: tests/t.js', '+test.only("bad", () => {})').status, 2);
    assert.equal(bash('touch db/other.js').status, 2);
    assert.equal(runVerify({ cwd }).command, config.verifyCommand);
  }
});

test('invalid guard settings fail closed and symlink aliases cannot redirect writes', t => {
  const { file, write, patch, bash } = project(t);
  fs.symlinkSync(file('db'), file('alias'));
  assert.equal(bash('touch alias/new.js').status, 2);
  for (const invalid of ['{', '{"allowedPaths":false}', '{"allowedPaths":[]}']) {
    write('.wallstack/freeze.json', invalid);
    assert.equal(bash('touch other').status, 2);
    assert.equal(patch('*** Add File: other', '+ok').status, 2);
  }
  fs.unlinkSync(file('.wallstack/freeze.json'));
  write('.wallstack/config.json', '{');
  assert.equal(bash('touch other').status, 2);
});

test('case aliases agree across freeze, imports, scans and repeated patch hunks on the actual volume', t => {
  const { cwd, file, write, patch, bash } = project(t);
  const insensitive = fs.existsSync(file('SRC/UI/A.JS'));
  const expected = insensitive ? 2 : 0;
  assert.equal(patch('*** Add File: SRC/ui/new.js', '+' + blockedImport).status, expected);
  assert.equal(patch('*** Add File: DB/new.js', '+ok').status, expected);
  assert.equal(bash('touch DB/new.js').status, expected);
  const upper = 'import "../DB/a.js";';
  assert.equal(patch('*** Add File: src/ui/new.js', '+' + upper).status, expected);
  write('src/ui/new.js', upper + '\n');
  assert.equal(checkWalls(cwd).ok, !insensitive);
  if (!insensitive) write('src/ui/A.js', 'first\nsecond\n');
  const repeated = patch('*** Update File: src/ui/a.js', '@@', '-first', '+import',
    '*** Update File: src/ui/A.js', '@@', '-second', '+"../db/a.js";');
  assert.equal(repeated.status, expected, repeated.stderr);
});

test('moving a file to a test path rechecks the whole result under strict anti-skip', t => {
  const { patch } = project(t);
  const res = patch('*** Add File: scratch.js', '+test.only("focus", () => {});',
    '*** Update File: scratch.js', '*** Move to: tests/real.js');
  assert.equal(res.status, 2);
  assert.match(res.stderr, /skipped\/focused/);
});

test('Bash respects quoted operands, directory changes and malformed input', t => {
  const { cwd, bash } = project(t);
  for (const command of ['cd db && touch local', 'printf hello >| db/log', 'git push --force origin "main"',
    '/bin/rm -rf "/"', 'git -C . push -f origin main', 'touch db/item']) {
    assert.equal(bash(command).status, 2, command);
  }
  assert.equal(bash('echo git push --force origin main').status, 0);
  const malformed = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, '.codex/hooks/guard-bash.mjs')], {
    cwd, input: '{', encoding: 'utf8'
  });
  assert.equal(malformed.status, 2);
});

test('Bash checks literal commands inside conditionals and execution prefixes, leaving arguments alone', t => {
  const { bash } = project(t);
  for (const [command, reason] of [
    ['if true; then git push -f origin main; fi', /protected branch/],
    ['if git commit -n -m example; then echo done; fi', /Bypassing git hooks/],
    ['time -p git push --force origin main', /protected branch/],
    ['exec env NAME=value command git commit -n', /Bypassing git hooks/],
    ['while true; do touch db/item; break; done', /frozen path/],
    ['{ rm -rf /; }', /Catastrophic deletion/]
  ]) {
    const result = bash(command);
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, reason);
  }
  for (const command of ['echo "if git push -f origin main"', 'printf "%s" "exec git commit -n"',
    'if git status; then git push origin main; fi', 'time git push -f origin feature']) {
    assert.equal(bash(command).status, 0, command);
  }
});

test('post-edit scans every patch destination, including untracked and staged additions', t => {
  const { write, git, hook, cwd } = project(t);
  const sample = 'AKIA' + '0'.repeat(16);
  const secret = 'export const sample = "' + sample + '";';
  write('src/config file.js', secret);
  write('src/good.js', 'ok');
  const scan = payload => hook('post-edit-sensor', payload);
  const commands = [
    envelope('*** Add File: src/good.js', '+ok', '*** Add File: src/config file.js', '+' + secret),
    envelope('*** Update File: src/foo.js', '*** Move to: src/config file.js'),
    { cwd: path.join(cwd, 'src'), ...envelope('*** Add File: config file.js', '+' + secret) },
    { tool_name: 'Bash', tool_input: { command: 'touch src/good.js' } }
  ];
  for (const state of ['untracked', 'staged']) {
    if (state === 'staged') git('add', 'src/config file.js');
    for (const payload of commands) {
      const result = scan(payload);
      assert.equal(result.status, 2, JSON.stringify(payload));
      assert.match(result.stderr, /POTENTIAL SECRET LEAK/);
      assert.ok(!result.stderr.includes(sample));
    }
  }
  write('tests/focus.js', 'test.only("case", () => {});');
  const skip = scan(envelope('*** Add File: tests/focus.js', '+test.only("case", () => {});'));
  assert.equal(skip.status, 2);
  assert.match(skip.stderr, /skipped\/focused/);
  assert.equal(scan(envelope('*** Add File: src/good.js', '+ok')).status, 0);
});

test('a subproject launched via a filesystem alias accepts legal patches and denies violations', t => {
  const { cwd, file, write, hook } = project(t);
  write('packages/app/src/ui/view.js', 'ok');
  writeJson(file('packages/app/.wallstack/walls.json'), { rules });
  fs.symlinkSync(cwd, file('alias'));
  for (const [line, status] of [['ok', 0], [blockedImport, 2]]) {
    const result = hook('guard-patch', {
      cwd: file('alias/packages/app'), ...envelope('*** Add File: src/ui/x.js', '+' + line)
    }, '--project-dir', 'packages/app');
    assert.equal(result.status, status, result.stderr);
    if (status === 2) assert.match(result.stderr, /layer/);
  }
});

test('writing verification evidence cannot overwrite a linked file', t => {
  const { cwd, file } = project(t);
  const target = file('src/ui/a.js');
  const before = fs.readFileSync(target, 'utf8');
  fs.symlinkSync(target, file('.wallstack/.last-verified'));
  assert.throws(() => runVerify({ cwd }), /marker|evidence|regular file/i);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
});

test('Bash protects frozen descendants when a parent or containing directory is moved', t => {
  const { bash, git, file } = project(t);
  writeJson(file('.wallstack/config.json'), { ...config, frozenPaths: ['src/ui/a.js'] });
  git('commit', '-qam', 'freeze single file');
  for (const command of ['mv src backup', 'rm -r src/ui', 'mv tmp/a.js src/ui', 'cp tmp/a.js src/ui']) {
    assert.equal(bash(command).status, 2, command);
  }
  assert.equal(bash('mv tmp/b.js src/ui').status, 0);
});

test('Git file operations and recursive copies respect protected and frozen descendants', t => {
  const { git, file, bash } = project(t);
  writeJson(file('.wallstack/config.json'), { ...config, frozenPaths: ['src/ui/a.js'] });
  git('commit', '-qam', 'freeze individual file');
  for (const command of ['git mv .codex backup', 'git rm .wallstack/config.json', 'git mv src other',
    'git -C src rm ui/a.js', 'git mv other/a.js src/ui', 'cp -R tmp/ui src']) {
    assert.equal(bash(command).status, 2, command);
  }
  for (const command of ['git status', 'git diff -- .wallstack/config.json', 'git mv b.js src/ui']) {
    assert.equal(bash(command).status, 0, command);
  }
});

test('Git pathspecs cannot remove policy files even without any configured freezes', t => {
  const { git, file, bash } = project(t);
  writeJson(file('.wallstack/config.json'), { ...config, frozenPaths: [] });
  git('commit', '-qam', 'no frozen paths');
  for (const spec of ['.', ':/.wallstack/config.json', ':(glob).wallstack/*.json']) {
    assert.match(git('ls-files', '--', spec).toString(), /\.wallstack\/config\.json/);
    assert.equal(bash(`git rm -r -- '${spec}'`).status, 2, spec);
  }
  assert.equal(bash('git -C src restore -- :/.wallstack/config.json').status, 2);
  assert.equal(bash('git rm --pathspec-from-file=list').status, 2);
  assert.equal(bash('git rm -- :/src/ui/a.js').status, 0);
  assert.equal(bash('git restore -- "src/*.js"').status, 0);
});

test('recursive copies of directory contents protect the destination itself', t => {
  const { git, file, bash } = project(t);
  writeJson(file('.wallstack/config.json'), { ...config, frozenPaths: ['src/ui/a.js', 'new/a.js'] });
  git('commit', '-qam', 'freeze existing and future files');
  for (const command of ['cp -R tmp/ui/ src/ui', 'cp -R backup/. .', 'cp -R tmp/ui new']) {
    assert.equal(bash(command).status, 2, command);
  }
  assert.equal(bash('cp -R tmp/other src/ui').status, 0);
  assert.equal(bash('cp tmp/a.js .').status, 0);
});
