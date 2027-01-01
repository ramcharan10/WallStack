import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repo = 'ramcharan10/WallStack';
const [number, reviewed, ...extra] = process.argv.slice(2);
const commitId = /^[a-f0-9]{40}$/;

function readPR() {
  const pr = JSON.parse(execFileSync('gh', ['pr', 'view', number, '--repo', 'github.com/' + repo,
    '--json', 'state,baseRefName,baseRefOid,headRefOid'], { encoding: 'utf8' }));
  if (pr.state !== 'OPEN' || pr.baseRefName !== 'main' ||
      ![pr.baseRefOid, pr.headRefOid].every(oid => commitId.test(oid))) {
    throw new Error('Expected an open WallStack pull request targeting main.');
  }
  return pr;
}

function report(head, state) {
  const descriptions = {
    pending: 'Running the WallStack checks locally',
    failure: 'Local verification did not complete successfully',
    success: 'Local tests, architecture and package checks passed'
  };
  execFileSync('gh', ['api', '--hostname', 'github.com', '--method', 'POST', '--silent',
    'repos/' + repo + '/statuses/' + head, '-f', 'context=WallStack local CI',
    '-f', 'state=' + state, '-f', 'description=' + descriptions[state]]);
  console.log('WallStack local CI', head, state);
}

function checkCommit(source, head, base) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-pr-')));
  const cwd = path.join(tmp, 'candidate');
  const checker = path.join(tmp, 'base');
  const env = {
    PATH: process.env.PATH, HOME: path.join(tmp, 'home'), TMPDIR: tmp,
    npm_config_offline: 'true', npm_config_cache: path.join(tmp, 'cache')
  };
  const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args],
    { cwd, env, encoding: 'utf8' }).trim();
  function assertClean() {
    if (git('rev-parse', 'HEAD') !== head ||
        git('status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none') ||
        git('ls-files', '-v', '-z').split('\0').some(entry => /^[a-zS] /.test(entry))) {
      throw new Error('The tested checkout changed. Rerun local CI on a clean commit.');
    }
  }
  try {
    fs.mkdirSync(env.HOME);
    fs.mkdirSync(cwd);
    git('init', '-q');
    git('fetch', '-q', '--no-tags', '--no-recurse-submodules', source, head);
    git('checkout', '-q', '--detach', head);
    git('update-ref', 'refs/remotes/origin/main', base);
    git('worktree', 'add', '-q', '--detach', checker, base);
    assertClean();
    const options = { cwd, env, stdio: 'inherit' };
    execFileSync(process.execPath, [path.join(checker, 'bin/wallstack.mjs'), 'walls', '--base', base], options);
    execFileSync('npm', ['run', 'ci:local'], options);
    assertClean();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  if (!/^[1-9]\d*$/.test(number) || (reviewed !== undefined && !commitId.test(reviewed)) || extra.length) {
    throw new Error('Use npm run ci:pr -- <PR number> [full reviewed commit ID].');
  }
  const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], { encoding: 'utf8' }).trim();
  const head = reviewed ?? git('rev-parse', '--verify', 'HEAD^{commit}');
  const { headRefOid, baseRefOid } = readPR();
  if (head !== headRefOid) throw new Error('Review and fetch the current PR head before running local CI.');
  try {
    git('merge-base', '--is-ancestor', baseRefOid, head);
  } catch {
    throw new Error('Fetch the PR and make sure it includes the latest main before running local CI.');
  }
  const source = git('rev-parse', '--show-toplevel');
  report(head, 'pending');
  try {
    checkCommit(source, head, baseRefOid);
    const latest = readPR();
    if (latest.headRefOid !== head || latest.baseRefOid !== baseRefOid) {
      throw new Error('The pull request changed during local CI. Review it again.');
    }
  } catch (error) {
    report(head, 'failure');
    throw error;
  }
  report(head, 'success');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
