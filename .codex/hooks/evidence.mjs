// Installed alongside the Stop hook. The CLI imports the same implementation.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const marker = '.wallstack/.last-verified';
const policies = ['.wallstack/config.json', '.wallstack/walls.json', '.wallstack/walls-baseline.json'];

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, encoding: 'utf8'
  });
}

export function changedFiles(cwd) {
  // Disabling rename detection makes both ends visible to inventory checks.
  // Porcelain paths start at the Git root, even for a nested installation.
  // Keep outside edits visible to inventory checks as explicit ../ paths.
  const prefix = fs.existsSync(path.join(cwd, '.git')) ? '' : git(cwd, 'rev-parse', '--show-prefix').replace(/\n$/, '');
  const raw = git(cwd, 'status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '-z');
  if (raw.includes('\ufffd')) throw new Error('Cannot verify non-UTF-8 file names');
  return raw.split('\0').filter(Boolean).map(line => ({
    state: line.slice(0, 2), file: prefix ? path.posix.relative(prefix, line.slice(3)) : line.slice(3)
  })).filter(({file}) => file !== marker);
}

function digestFile(file) {
  const st = fs.lstatSync(file, {throwIfNoEntry:false});
  if (!st) return null;
  if (st.isSymbolicLink()) return ['link',fs.readlinkSync(file)];
  if (!st.isFile()) throw new Error('Unsupported dirty entry');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let n;
    while ((n = fs.readSync(fd, buffer))) hash.update(buffer.subarray(0,n));
  } finally {
    fs.closeSync(fd);
  }
  return [st.mode, hash.digest('hex')];
}

export function computeTreeFingerprint(cwd) {
  try {
    const root = git(cwd, 'rev-parse', '--show-toplevel').trimEnd();
    const changes = changedFiles(root);
    const hash = createHash('sha256');
    // The branch header gives an explicit initial state even before the first commit.
    const head = git(root,'status','--porcelain=v2','--branch','--untracked-files=no','-z').split('\0')[0];
    if (!head.startsWith('# branch.oid ')) return null;
    hash.update(head).update('\0').update(git(root,'ls-files','--stage','-z'));
    for (const {state,file} of changes) {
      hash.update(JSON.stringify([state,file,digestFile(path.join(root,file))]));
    }
    for (const file of policies) hash.update(JSON.stringify([file,digestFile(path.join(cwd,file))]));
    return { dirtyCount: changes.length, changedPaths: changes.map((c) => c.file), fingerprint: hash.digest('hex') };
  } catch {
    return null;
  }
}

const DOC_ONLY_RE = /(?:^|\/)(?:README|CHANGELOG|CONTRIBUTING|LICENSE|NOTICE)(?:\.[a-z0-9]+)?$|\.(?:md|mdx)$|(?:^|\/)(?:\.gitignore|\.editorconfig)$/i;

export function hasNonDocChanges(tree) {
  if (!tree || !Array.isArray(tree.changedPaths)) return true;
  return tree.changedPaths.some((file) => !DOC_ONLY_RE.test(file));
}

export function freshEvidence(record, tree, command) {
  return Boolean(tree && record?.passed === true && record.command === command &&
    record.fingerprint === tree.fingerprint);
}
