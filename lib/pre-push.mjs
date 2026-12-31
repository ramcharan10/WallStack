import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { formatCheckReport, runCheck } from './check.mjs';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', maxBuffer: 32 * 1024 * 1024 }).replace(/\n$/, '');
}

// New refs have no destination tip. Resolve the source branch's upstream
// before detaching, even if a different branch points to the same commit.
function sourceUpstream(root, source) {
  if (source === 'HEAD') source = git(root, 'rev-parse', '--symbolic-full-name', 'HEAD');
  if (!source.startsWith('refs/heads/')) return null;
  const records = git(root, 'for-each-ref', '--format=%(refname)%09%(upstream)', source);
  const upstream = records.split('\n').find(line => line.startsWith(source + '\t'))?.split('\t')[1];
  return upstream ? git(root, 'rev-parse', '--verify', '--end-of-options', upstream + '^{commit}') : null;
}

function cleanAt(root, commit) {
  return git(root, 'rev-parse', 'HEAD') === commit &&
    !git(root, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none') &&
    !git(root, 'ls-files', '-v', '-z').split('\0').some(entry => /^[a-zS] /.test(entry));
}

// Git supplies one local ref/OID and one destination ref/OID per line. Never
// substitute the current checkout for another ref, or test an uncommitted fix.
export function runPrePush(project, remote, input) {
  const root = git(project, 'rev-parse', '--show-toplevel');
  const prefix = git(project, 'rev-parse', '--show-prefix');
  const seen = new Set();
  for (const line of input.split(/\r?\n/)) {
    if (!line) continue;
    const match = line.match(/^(\S+) ([a-f0-9]{40}|[a-f0-9]{64}) (\S+) ([a-f0-9]{40}|[a-f0-9]{64})$/);
    if (!match) throw new Error('Malformed Git pre-push record');
    const [, source, oid, ref, previous] = match;
    if (/^0+$/.test(oid)) continue; // Deleting a ref sends no tree.
    const commit = git(root, 'rev-parse', '--verify', oid + '^{commit}');
    const pushBase = /^0+$/.test(previous) ? sourceUpstream(root, source) : previous;
    const key = commit + ':' + pushBase;
    if (seen.has(key)) continue;
    seen.add(key);
    const check = (dir) => {
      const cwd = path.join(dir, prefix);
      if (fs.realpathSync(cwd) !== path.resolve(fs.realpathSync(dir), prefix)) {
        throw new Error('Refusing a redirected pre-push project');
      }
      const result = runCheck({ cwd, remote, pushBase });
      process.stderr.write(`Checking ${ref} at ${commit}\n${formatCheckReport(result)}`);
      if (!result.ok) throw new Error('Outgoing commit failed verification');
      if (git(dir, 'rev-parse', 'HEAD') !== commit || result.verify.dirtyCount !== 0) {
        throw new Error('Checkout changed during pre-push verification');
      }
    };
    if (cleanAt(root, commit)) {
      check(root);
      continue;
    }
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-push-'));
    const dir = path.join(temp, 'checkout');
    try {
      git(root, 'worktree', 'add', '-q', '--detach', dir, commit);
      try {
        check(dir);
      } finally {
        git(root, 'worktree', 'remove', '--force', dir);
      }
    } finally {
      if (fs.readdirSync(temp).length === 0) fs.rmdirSync(temp);
    }
  }
}
