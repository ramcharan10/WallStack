import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A stray .wallstack directory cannot shadow a Git repository's policy.
// Only a separately installed project can supply its own CLI defaults.
function locate(cwd, cli) {
  const start = path.resolve(cwd);
  let fallback;
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir; // Includes linked worktrees.
    if (fs.existsSync(path.join(dir, '.wallstack'))) {
      if (cli && fs.existsSync(path.join(dir, '.codex/hooks/project-root.mjs')) &&
          fs.existsSync(path.join(dir, '.codex/hooks.json'))) return dir;
      fallback ??= dir;
    }
    if (dir === path.dirname(dir)) return cli ? start : fallback || start;
  }
}

export function projectRoot(cwd = process.cwd()) {
  // The installer binds subproject commands to the reviewed script location.
  if (process.argv[2] === '--wallstack-project') {
    const installed = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
    // Node canonicalizes the script path. Preserve the session's path spelling
    // when it reaches the same installation through a filesystem alias.
    for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
      if (dir === installed || fs.realpathSync(dir) === installed) return dir;
      if (dir === path.dirname(dir)) return installed;
    }
  }
  return locate(cwd, false);
}

export function cliProjectRoot(cwd = process.cwd()) {
  return locate(cwd, true);
}
