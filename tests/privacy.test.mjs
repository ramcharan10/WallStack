import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT, readJsonSafe, writeJson } from '../lib/paths.mjs';
import { checkPrivacyHygiene, containsPrivateValue } from '../lib/privacy.mjs';

test('public credits reject unrelated handles and names without flagging project notices', () => {
  const { author } = readJsonSafe(path.join(PACKAGE_ROOT, 'package.json'));
  for (const [prefix, subject] of [
    ['Built by', '@fixture-handle'], ['Creator:', '@fixture-handle'],
    ['Written by', 'Fixture Person'], ['Inspired by', '[Fixture Person](https://example.org/fixture)'],
    ['WallStack by', '@fixture-handle'], ['Author:', 'Fixture Person']
  ]) assert.equal(containsPrivateValue(prefix + ' ' + subject), true, prefix);
  for (const allowed of [
    'Created by @' + author, 'Created by WallStack', 'Files created by the installer',
    fs.readFileSync(path.join(PACKAGE_ROOT, 'LICENSE'), 'utf8')
  ]) assert.equal(containsPrivateValue(allowed), false);
});

test('public metadata links stay with the project and diagnostics omit the supplied URL', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-metadata-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const packageFile = 'package.json';
  const pluginFile = 'plugin.json';
  const catalogFile = '.agents/plugins/marketplace.json';
  const manifests = [packageFile, pluginFile, '.codex-plugin/plugin.json', catalogFile];
  for (const file of manifests) {
    fs.cpSync(path.join(PACKAGE_ROOT, file), path.join(root, file));
  }
  const check = () => {
    const errors = [];
    checkPrivacyHygiene(root, readJsonSafe(path.join(root, packageFile)), errors);
    return errors;
  };
  assert.deepEqual(check(), []);
  const config = path.join(root, '.codex', 'config.toml');
  fs.mkdirSync(path.dirname(config));
  fs.writeFileSync(config, '');
  assert.match(check().join('\n'), /Private file.*config\.toml/);
  fs.unlinkSync(config);
  const url = 'https://example.org/fixture';
  for (const [file, field] of [
    [packageFile, 'homepage'], [packageFile, 'repository.url'], [packageFile, 'bugs.url'],
    [pluginFile, 'author.url'], [pluginFile, 'repository'], [pluginFile, 'homepage'],
    [pluginFile, 'interface.websiteURL'], [pluginFile, 'interface.supportURL'],
    ['.codex-plugin/plugin.json', 'author.url'], [catalogFile, 'owner.url']
  ]) {
    const dest = path.join(root, file);
    const original = fs.readFileSync(dest);
    const data = JSON.parse(original);
    const keys = field.split('.');
    const key = keys.pop();
    keys.reduce((obj, part) => obj[part], data)[key] = url;
    writeJson(dest, data);
    const errors = check();
    assert.ok(errors.length, file + ' ' + field);
    assert.ok(!errors.join('\n').includes(url));
    fs.writeFileSync(dest, original);
  }
});

test('new release notes do not import contributor credits or pull request titles', () => {
  const release = fs.readFileSync(path.join(PACKAGE_ROOT, '.github/workflows/release.yml'), 'utf8');
  assert.doesNotMatch(release, /--generate-notes/);
  assert.match(release, /gh release create .*--notes /);
});

test('repository workflows only run on manual dispatch and release defaults to a dry run', () => {
  const dir = path.join(PACKAGE_ROOT, '.github/workflows');
  for (const file of fs.readdirSync(dir).filter(name => /\.ya?ml$/.test(name))) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    const events = source.match(/^on:\n((?:[ \t].*\n|\n)+)/m)?.[1];
    assert.ok(events, file);
    assert.deepEqual(events.split('\n').filter(line => /^  \S/.test(line)), ['  workflow_dispatch:'], file);
  }
  const release = fs.readFileSync(path.join(dir, 'release.yml'), 'utf8');
  assert.match(release, /dry_run:[\s\S]*?default: true/);
  assert.equal(release.match(/startsWith\(github.ref, 'refs\/tags\/v'\) && inputs.dry_run == false/g)?.length, 2);
});

test('issue triage accepts a manually selected issue on main and avoids PRs and phantom deltas', () => {
  const bot = fs.readFileSync(path.join(PACKAGE_ROOT, '.github/workflows/wallstack-bot.yml'), 'utf8');
  assert.match(bot, /github\.ref == 'refs\/heads\/main'/);
  assert.match(bot, /ISSUE_NUMBER: \$\{\{ inputs\.issue_number \}\}/);
  assert.match(bot, /\.pull_request == null/);
  assert.doesNotMatch(bot, /issue_comment:|github\.event\.issue/);
  assert.doesNotMatch(bot, /--create-delta/);
});
