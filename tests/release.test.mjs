import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getPackageVersion, PACKAGE_ROOT, readJsonSafe } from '../lib/paths.mjs';
import { checkHistory, checkPublisher, checkRegistry, integrity, publishVerified, stageRelease } from '../scripts/release.mjs';

test('stage a patch with matching npm, plugin and marketplace versions without mutating source', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-release-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dir = path.join(tmp, 'source');
  const original = getPackageVersion();
  const target = original.replace(/\d+$/, patch => String(Number(patch) + 1));
  assert.throws(() => stageRelease(PACKAGE_ROOT, dir, '../target'), /release version/);
  stageRelease(PACKAGE_ROOT, dir, target);
  const read = file => readJsonSafe(path.join(dir, file));
  assert.equal(read('package.json').version, target);
  assert.equal(read('plugin.json').version, target);
  assert.equal(read('.agents/plugins/marketplace.json').plugins[0].version, target);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'plugin.json')), fs.readFileSync(path.join(dir, '.codex-plugin/plugin.json')));
  for (const rel of ['.npmrc', '.codex/auth.json', '.codex/config.toml', 'research', 'dist']) {
    assert.equal(fs.existsSync(path.join(dir, rel)), false);
  }
  assert.equal(getPackageVersion(), original);
});

test('publishing requires the approved verified alias and a single matching owner', () => {
  const owner = 'fixture';
  const alias = ['fixture', 'icloud.com'].join('@');
  const profile = { name: owner, email: alias, email_verified: true };
  const maintainer = { name: owner, email: alias };
  checkPublisher(profile, [maintainer], owner);
  checkPublisher(profile, [owner + ' <' + alias + '>'], owner);
  for (const [account, listed] of [
    [null, [maintainer]], [{ ...profile, email_verified: false }, [maintainer]],
    [{ ...profile, name: 'other' }, [maintainer]], [profile, []], [profile, [maintainer, maintainer]],
    [{ ...profile, email: alias + '.invalid' }, [maintainer]], [profile, [{ ...maintainer, name: 'other' }]],
    [profile, [{ ...maintainer, email: alias + '.invalid' }]]
  ]) assert.throws(() => checkPublisher(account, listed, owner), e => /withheld/.test(e.message) && !e.message.includes('@'));
});

test('a verified new profile does not conceal old publisher or maintainer addresses', () => {
  const profile = { name: 'fixture', email: ['public', 'icloud.com'].join('@'), email_verified: true };
  const stale = { name: profile.name, email: ['previous', 'example.org'].join('@') };
  const versions = ['0.0.0-stage', '1.0.0'];
  const doc = { name: 'wallstack', maintainers: [profile],
    versions: { '0.0.0-stage': { version: '0.0.0-stage' }, '1.0.0': { version: '1.0.0', _npmUser: profile } } };
  checkHistory(doc, profile, versions);
  assert.throws(() => checkHistory(doc, profile, ['1.0.0']), /inconsistent/);
  for (const field of ['_npmUser', 'maintainers', 'contributors']) {
    const record = doc.versions['0.0.0-stage'];
    record[field] = field === '_npmUser' ? stale : [stale];
    assert.throws(() => checkHistory(doc, profile, versions),
      e => e.message.includes('withheld') && !e.message.includes(stale.email));
    delete record[field];
  }
});

test('an old registry contact is allowed only on listed releases of the same owner', () => {
  const profile = { name: 'fixture', email: ['public', 'icloud.com'].join('@'), email_verified: true };
  const old = { name: profile.name, email: ['old', 'example.org'].join('@') };
  const prior = ['0.0.0-stage', '3.0.0'];
  const doc = { name: 'wallstack', maintainers: [old], 'dist-tags': { latest: '3.0.0' },
    versions: Object.fromEntries(prior.map(version => [version, { version, _npmUser: old, maintainers: [old] }])) };
  checkHistory(doc, profile, prior, prior);
  assert.throws(() => checkHistory(doc, { ...profile, email: old.email }, prior, prior), /withheld/);
  doc.versions[prior[0]].contributors = [{ ...old, name: 'unrelated' }];
  assert.throws(() => checkHistory(doc, profile, prior, prior), /withheld/);
  delete doc.versions[prior[0]].contributors;
  doc['dist-tags'].latest = '3.0.1';
  doc.maintainers = [profile];
  const versions = [...prior, '3.0.1'];
  doc.versions['3.0.1'] = { version: '3.0.1', _npmUser: old };
  assert.throws(() => checkHistory(doc, profile, versions, prior), /withheld/);
  doc.versions['3.0.1']._npmUser = profile;
  checkHistory(doc, profile, versions, prior);
});

test('offline release refuses an owner mismatch, stale record, duplicate version and altered bytes before upload', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-registry-'));
  const previous = process.env.npm_execpath;
  t.after(() => {
    if (previous === undefined) delete process.env.npm_execpath;
    else process.env.npm_execpath = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const archive = path.join(root, 'candidate.tgz');
  fs.writeFileSync(archive, 'test candidate');
  const digest = integrity(archive);
  const upload = path.join(root, 'upload');
  const fake = path.join(root, 'registry.cjs');
  fs.writeFileSync(fake, `
    const fs = require('node:fs');
    const [command, arg, field] = process.argv.slice(2);
    const current = JSON.parse(fs.readFileSync(__dirname + '/registry.json'));
    const email = ['fixture', 'icloud.com'].join('@');
    if (command === 'view' && field === 'versions') console.log(JSON.stringify(current.versions));
    else if (command === 'profile' && current.error) {
      console.error('npm error code ' + current.error + ' sensitive-account-marker');
      process.exit(1);
    }
    else if (command === 'profile' && arg === 'get')
      console.log(JSON.stringify({name:'fixture', email, email_verified:true}));
    else if (command === 'owner' && arg === 'ls' && field === 'wallstack')
      console.log('fixture <' + email + (current.mismatch ? '.invalid' : '') + '>');
    else if (command === 'publish') fs.writeFileSync(__dirname + '/upload', fs.readFileSync(arg));
    else if (command === 'view' && field === 'dist.integrity') console.log(JSON.stringify(current.digest));
    else process.exit(1);
  `);
  process.env.npm_execpath = fake;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://registry.npmjs.org/wallstack');
    assert.equal(options.redirect, 'error');
    const publicOwner = { name: 'fixture', email: ['fixture', 'icloud.com'].join('@') };
    const current = readJsonSafe(path.join(root, 'registry.json'));
    const original = current.stale ? { ...publicOwner, email: 'previous' } : publicOwner;
    const versions = { '1.0.0': { version: '1.0.0', _npmUser: original } };
    if (fs.existsSync(upload)) versions['1.0.1'] = {
      version: '1.0.1', _npmUser: publicOwner, dist: { integrity: integrity(upload) }
    };
    return Response.json({ name: 'wallstack', maintainers: [publicOwner], versions, 'dist-tags': { latest: '1.0.1' } });
  });
  const setup = changes => {
    fs.writeFileSync(path.join(root, 'registry.json'), JSON.stringify({ versions: ['1.0.0'], digest, ...changes }));
  };
  let logins = 0;
  const preflight = login => checkRegistry('1.0.1', 'fixture', [], login);
  setup({ error: 'E401' });
  await assert.rejects(preflight(() => { logins++; }), e =>
    e.message.includes('E401') && !e.message.includes('sensitive-account-marker'));
  assert.equal(logins, 1, 'one login per attempt, even if credentials remain invalid');
  setup({ error: 'ENOTFOUND' });
  await assert.rejects(preflight(() => { logins++; }), /ENOTFOUND/);
  assert.equal(logins, 1, 'network errors must not start authentication');
  setup({ error: 'E401' });
  const ready = await preflight(() => { logins++; setup({}); });
  assert.equal(logins, 2);
  assert.equal(ready.profile.name, 'fixture');
  assert.equal(fs.existsSync(upload), false);
  const attempt = changes => {
    setup(changes);
    return publishVerified(archive, '1.0.1', digest, 'fixture');
  };
  await assert.rejects(attempt({ mismatch: true }), e => /withheld/.test(e.message) && !e.message.includes('@'));
  await assert.rejects(attempt({ stale: true }), /existing npm version/);
  await assert.rejects(attempt({ versions: ['1.0.0', '1.0.1'] }), /already published/);
  fs.writeFileSync(archive, 'changed');
  await assert.rejects(attempt({}), /Archive changed/);
  assert.equal(fs.existsSync(upload), false);
  fs.writeFileSync(archive, 'test candidate');
  await attempt({});
  assert.equal(integrity(upload), digest);
});
