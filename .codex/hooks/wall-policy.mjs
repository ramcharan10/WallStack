import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { scanFile } from './wall-rules.mjs';

export const WALLS = '.wallstack/walls.json';
export const BASELINE = '.wallstack/walls-baseline.json';

export function edgeKey({ ruleId, file, dependency }) {
  return JSON.stringify([ruleId, file, dependency]);
}

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024
  });
}

function trustedCommit(root, base) {
  if (base !== undefined) {
    if (typeof base !== 'string' || !base) throw new Error('Expected a trusted Git revision');
    return git(root, 'rev-parse', '--verify', '--end-of-options', base + '^{commit}').trim();
  }
  // A project installed under packages/ shares its enclosing Git worktree.
  // Keep blob and tree lookups relative to the package, including in worktrees.
  let dir = root;
  while (!fs.existsSync(path.join(dir, '.git'))) {
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  const head = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: root, encoding: 'utf8' });
  if (head.status === 1) return null; // A new repo before its first commit.
  if (head.status !== 0) throw new Error('Cannot load trusted wall policy from Git HEAD');
  return head.stdout.trim();
}

function readEntries(json) {
  const data = JSON.parse(json);
  if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error(`Invalid ${BASELINE}`);
  const entries = new Map();
  for (const entry of data.entries) {
    if (![entry?.ruleId, entry?.file, entry?.dependency].every(x => typeof x === 'string' && x)) {
      throw new Error(`Invalid dependency in ${BASELINE}`);
    }
    entries.set(edgeKey(entry), entry);
  }
  return entries;
}

// Only the reviewed revision can grant an exception. A local prune may revoke one.
export function readPolicy(root, base) {
  const commit = trustedCommit(root, base);
  const tracked = commit ? git(root, 'ls-tree', '--name-only', commit, '--', WALLS, BASELINE).split('\n') : [];
  const blob = file => git(root, 'cat-file', 'blob', `${commit}:./${file}`);
  const local = path.join(root, WALLS);
  if (!tracked.includes(WALLS)) {
    if (base !== undefined || tracked.includes(BASELINE)) throw new Error(`Missing trusted ${WALLS}`);
    if (!fs.existsSync(local)) return null;
  }
  const { rules } = JSON.parse(tracked.includes(WALLS) ? blob(WALLS) : fs.readFileSync(local, 'utf8'));
  if (!Array.isArray(rules)) throw new Error(`Invalid ${WALLS} (expected rules array)`);
  const reviewed = tracked.includes(BASELINE) && tracked.includes(WALLS);
  const entries = reviewed ? readEntries(blob(BASELINE)) : new Map();
  const working = path.join(root, BASELINE);
  if (reviewed && fs.existsSync(working)) {
    const current = readEntries(fs.readFileSync(working, 'utf8'));
    for (const key of entries.keys()) if (!current.has(key)) entries.delete(key);
  }

  // Stale entries cannot resurrect an edge absent from the trusted source tree.
  const prior = new Map();
  function isExisting(finding) {
    if (finding.type !== 'forbidden-import' || !entries.has(edgeKey(finding))) return false;
    const { file } = finding;
    if (!prior.has(file)) {
      const present = git(root, '--literal-pathspecs', 'ls-tree', commit, '--', file).startsWith('100');
      const edges = present ? scanFile(file, blob(file), rules).map(edgeKey) : [];
      prior.set(file, new Set(edges));
    }
    return prior.get(file).has(edgeKey(finding));
  }
  return { commit, rules, reviewed, entries, isExisting };
}
