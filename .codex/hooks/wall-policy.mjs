import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { scanFile, SKIP_DIRS } from './wall-rules.mjs';
import { configPath, readWallstackConfig, validateConfig } from './project-config.mjs';
import { ignoresCase } from './edit-paths.mjs';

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
  const ignoreCase = ignoresCase(root);
  function isExisting(finding) {
    if (finding.type !== 'forbidden-import' || !entries.has(edgeKey(finding))) return false;
    const { file } = finding;
    if (!prior.has(file)) {
      const present = git(root, '--literal-pathspecs', 'ls-tree', commit, '--', file).startsWith('100');
      const edges = present ? scanFile(file, blob(file), rules, ignoreCase).map(edgeKey) : [];
      prior.set(file, new Set(edges));
    }
    return prior.get(file).has(edgeKey(finding));
  }
  return { commit, rules, reviewed, entries, isExisting, ignoreCase };
}

function revision(root, ref) {
  const res = spawnSync('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}'], {
    cwd: root, encoding: 'utf8'
  });
  return res.status === 0 ? res.stdout.trim() : null;
}

// Changes since the merge-base with the review branch include local commits.
// Without a configured or detected branch, only uncommitted work is in scope.
export function resolveReviewBase(root, configured, remote = 'origin', pushBase) {
  const head = trustedCommit(root);
  if (!head) return null;
  if (configured !== undefined && (typeof configured !== 'string' || !configured.trim() || configured.startsWith('-'))) {
    throw new Error('trustedBase must name a Git revision');
  }
  const remoteName = typeof remote === 'string' && /^[A-Za-z0-9._-]+$/.test(remote) && !remote.startsWith('-')
    ? remote
    : 'origin';
  const candidates = configured
    ? [configured]
    : [pushBase === undefined ? '@{upstream}' : pushBase, `refs/remotes/${remoteName}/HEAD`,
      `refs/remotes/${remoteName}/main`, `refs/remotes/${remoteName}/master`].filter(Boolean);
  for (const ref of candidates) {
    const target = revision(root, ref);
    const merge = target && spawnSync('git', ['merge-base', head, target], { cwd: root, encoding: 'utf8' });
    if (merge?.status === 0) return { commit: merge.stdout.trim(), head, ref, configured: Boolean(configured) };
    if (configured) throw new Error(`Cannot find a merge-base with trustedBase "${configured}"`);
    if (pushBase && ref === pushBase) throw new Error('Cannot resolve push base. Fetch the destination branch before pushing.');
  }
  return { commit: head, head, ref: 'HEAD', configured: false };
}

export function readReviewPolicy(root, base) {
  try {
    return readPolicy(root, base?.commit);
  } catch (err) {
    if (base?.configured || !/^Missing trusted/.test(err.message)) throw err;
    return readPolicy(root);
  }
}

function committedConfig(root, commit) {
  const entry = git(root, 'ls-tree', commit, '--', configPath);
  if (!entry) return null;
  if (!entry.startsWith('100')) throw new Error(`Invalid trusted ${configPath}`);
  let data;
  try {
    data = JSON.parse(git(root, 'cat-file', 'blob', `${commit}:./${configPath}`));
  } catch {
    throw new Error(`Cannot load trusted ${configPath}`);
  }
  return validateConfig(data);
}

// Bootstrap trust independently of the working file. A local change must
// neither select its own review base nor supply commands to an approved hook.
export function reviewSettings(root, options = {}) {
  const local = readWallstackConfig(root);
  const auto = resolveReviewBase(root, undefined, options.remote, options.pushBase);
  if (!auto) {
    if (local.trustedBase) throw new Error('Cannot resolve trustedBase without a Git commit');
    return { config: local, base: null };
  }
  const trusted = committedConfig(root, auto.commit) ??
    (auto.head !== auto.commit ? committedConfig(root, auto.head) : null) ?? local;
  if (!trusted.trustedBase) return { config: trusted, base: auto };
  const base = resolveReviewBase(root, trusted.trustedBase, options.remote);
  const config = base.commit === auto.commit ? trusted : committedConfig(root, base.commit) ?? trusted;
  return { config, base };
}

// Pin scope and policy together. During adoption the rules can come from
// HEAD while the changed-file list still starts at the merge-base.
export function reviewContext(root, options = {}) {
  if (options.base !== undefined) {
    const policy = readPolicy(root, options.base);
    const config = committedConfig(root, policy.commit) ?? validateConfig({});
    return { config, policy, base: { commit: policy.commit, ref: options.base } };
  }
  const { config, base } = reviewSettings(root, options);
  return { config, base, policy: readReviewPolicy(root, base) };
}

export function gitPrefix(root) {
  return fs.existsSync(path.join(root, '.git')) ? '' : git(root, 'rev-parse', '--show-prefix').replace(/\n$/, '');
}

export function changedSince(root, commit) {
  try {
    const changed = commit ? git(root, 'diff', '--relative', '--name-only', '--no-renames', '-z', commit, '--', '.') : '';
    const extra = git(root, 'ls-files', '--others', '--exclude-standard', '-z', ...(commit ? [] : ['--cached']));
    return [...new Set([changed, extra].join('\0').split('\0').filter(Boolean))].sort();
  } catch {
    throw new Error('Cannot determine wall scan scope from Git');
  }
}

const ignoredEntry = name => name.startsWith('._') || name === '.DS_Store';

export function scanPaths(root, policy, paths) {
  const result = { filesScanned: 0, existing: [], introduced: [], seen: new Set() };
  for (const rel of paths) {
    const parts = rel.split('/');
    if (parts.some(ignoredEntry) || parts.slice(0, -1).some(p => SKIP_DIRS.has(p))) continue;
    const abs = path.join(root, rel);
    if (!fs.lstatSync(abs, { throwIfNoEntry: false })?.isFile()) continue;
    const content = fs.readFileSync(abs);
    if (content.includes(0)) continue;
    result.filesScanned++;
    for (const finding of scanFile(rel, content.toString('utf8'), policy.rules, policy.ignoreCase)) {
      result.seen.add(edgeKey(finding));
      (policy.isExisting(finding) ? result.existing : result.introduced).push(finding);
    }
  }
  return result;
}
