import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PACKAGE_ROOT, getPackageVersion, readJsonSafe } from '../lib/paths.mjs';
import { reviewSettings } from '../.codex/hooks/wall-policy.mjs';
import { checkInstalledPackage } from './installed-package.mjs';
import { integrity, publishVerified, stageRelease } from './release.mjs';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-ci-'));
const env = { ...process.env, npm_config_offline: 'true', npm_config_cache: path.join(scratch, 'cache') };
const failed = [];
let cwd = PACKAGE_ROOT;

function run(label, command, args) {
  console.log(`\n== ${label} ==`);
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.status === 0) return true;
  failed.push(label);
  console.error(`${label} failed (${result.error?.code ?? result.signal ?? result.status})`);
  return false;
}

function npm(label, ...args) {
  return run(label, process.execPath, [process.env.npm_execpath, ...args]);
}

try {
  const args = process.argv.slice(2);
  const release = args[0] === '--release';
  const publish = release && args[2] === '--publish';
  if (args.length && !(release && args.length === (publish ? 3 : 2))) {
    throw new Error('Use npm run ci:local or npm run release:local -- <version> [--publish].');
  }
  if (!process.env.npm_execpath) throw new Error('Start local checks via npm.');
  const version = release ? args[1] : getPackageVersion();
  console.log(`Local CI for WallStack ${version} with Node ${process.version}`);
  const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin';
  if (process.platform === 'darwin' && fs.existsSync(path.join(bundled, 'codex'))) env.PATH += path.delimiter + bundled;

  // Without a hosted runner, check the tree against the reviewed branch's wall policy.
  const { base } = reviewSettings(PACKAGE_ROOT);
  if (base && base.commit !== base.head) {
    run(`walls since ${base.ref}`, process.execPath, ['bin/wallstack.mjs', 'walls', '--base', base.commit]);
  }

  if (release) {
    if (!npm('source validation', 'run', 'validate')) throw new Error('Source validation failed.');
    cwd = path.join(scratch, 'source');
    stageRelease(PACKAGE_ROOT, cwd, version);
  }
  for (const task of ['validate', 'walls', 'audit', 'doctor', 'status', 'garden', 'demo']) {
    npm(task, 'run', task);
  }
  const archive = path.join(scratch, 'wallstack-' + version + '.tgz');
  let expected;
  if (failed.length === 0 && npm('pack', 'pack', '--silent', '--pack-destination', scratch)
      && run('extract', 'tar', ['-xzf', archive, '-C', scratch])
      && run('packed files', process.execPath, ['bin/wallstack.mjs', 'validate', path.join(scratch, 'package')])) {
    expected = integrity(archive);
    console.log('Archive integrity ' + expected);
    try {
      checkInstalledPackage(scratch, archive, version, env);
    } catch (error) {
      failed.push('package installation');
      console.error('Package installation failed:', error.message);
    }
  }
  npm('test', 'test');
  if (failed.length || !expected) throw new Error('Local CI failed — ' + failed.join(', '));
  if (integrity(archive) !== expected) throw new Error('Archive changed during validation.');
  console.log('\nLocal CI passed');
  if (publish) {
    await publishVerified(archive, version, expected, readJsonSafe(path.join(cwd, 'package.json')).author);
    console.log('Verified the published npm archive for wallstack@' + version);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
