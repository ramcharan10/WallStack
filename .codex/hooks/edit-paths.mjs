import fs from 'node:fs';
import path from 'node:path';

// Compare two spellings of an existing entry on this volume without writing a probe.
export function ignoresCase(root) {
  for (const entry of ['.wallstack', '.git', '.codex']) {
    const stat = fs.lstatSync(path.join(root, entry), { throwIfNoEntry: false });
    if (!stat) continue;
    const alias = fs.lstatSync(path.join(root, entry.toUpperCase()), { throwIfNoEntry: false });
    return stat.dev === alias?.dev && stat.ino === alias.ino;
  }
  return process.platform === 'win32';
}

// Preserve the missing suffix of new files while resolving existing aliases.
function canonical(file) {
  let dir = file;
  while (!fs.lstatSync(dir, { throwIfNoEntry: false })) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('Cannot resolve edit target');
    dir = parent;
  }
  return path.resolve(fs.realpathSync.native(dir), path.relative(dir, file));
}

const protectedPath = /^(?:\.wallstack(?:$|\/(?:config\.json|freeze\.json|walls(?:-baseline)?\.json|\.last-verified)$)|\.codex(?:$|\/hooks(?:\.json$|\/|$)))/i;

export function editPaths(root, config, freeze) {
  const fold = ignoresCase(root);
  const key = value => fold ? value.toLowerCase() : value;
  const realRoot = canonical(root);
  const resolve = file => key(canonical(path.resolve(root, file)));
  const frozen = (config.frozenPaths || []).map(resolve);
  const allowed = freeze?.allowedPaths.map(resolve);
  const within = (file, dirs) => dirs.some(dir => file === dir || file.startsWith(dir + path.sep));
  function check(file, destructive = false) {
    const real = canonical(file);
    const rel = path.relative(realRoot, real).split(path.sep).join('/');
    const raw = path.relative(root, file).split(path.sep).join('/');
    if (protectedPath.test(raw) || protectedPath.test(rel) ||
        (destructive && within(key(realRoot), [key(real)]))) {
      throw new Error('WallStack policy, evidence and hooks require separate review: ' + raw);
    }
    if (within(key(real), frozen) || (destructive && frozen.some(dir => within(dir, [key(real)])))) {
      throw new Error('Target is inside a permanent frozen path (frozenPaths): ' + raw);
    }
    if (allowed && !within(key(real), allowed) && !/^\.wallstack\/(?:changes\/|handoff\.md$)/.test(key(rel))) {
      throw new Error('Directory freeze is active. Run wallstack unfreeze before editing ' + raw);
    }
    return rel;
  }
  return { check, key };
}
