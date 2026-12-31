import { execFileSync } from 'node:child_process';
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
      if (cli && fs.existsSync(path.join(dir, '.codex/hooks.json'))) return dir;
      fallback ??= dir;
    }
    if (dir === path.dirname(dir)) return cli ? start : fallback || start;
  }
}

function projectDirFlag() {
  const idx = process.argv.indexOf('--project-dir');
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith('--project-dir='));
  return eq ? eq.slice('--project-dir='.length) : null;
}

function sessionPath(cwd, installed) {
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (dir === installed || fs.realpathSync(dir) === installed) return dir;
    if (dir === path.dirname(dir)) return installed;
  }
}

export function projectRoot(cwd = process.cwd()) {
  const relProjectDir = projectDirFlag();
  if (relProjectDir) {
    const start = path.resolve(cwd);
    try {
      const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: start, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
      }).trim();
      if (top) return sessionPath(start, path.resolve(top, relProjectDir));
    } catch {
      // Fall back to direct locate outside Git.
    }
    return path.resolve(locate(start, false), relProjectDir);
  }
  // The installer binds subproject commands to the reviewed script location.
  if (process.argv.includes('--wallstack-project')) {
    const installed = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
    // Node canonicalizes the script path. Preserve the session's path spelling
    // when it reaches the same installation through a filesystem alias.
    return sessionPath(cwd, installed);
  }
  return locate(cwd, false);
}

export function cliProjectRoot(cwd = process.cwd()) {
  return locate(cwd, true);
}
