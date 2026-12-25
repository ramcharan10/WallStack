import { execFileSync } from 'node:child_process';
export { computeTreeFingerprint } from '../.codex/hooks/evidence.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PACKAGE_ROOT = path.resolve(__dirname, '..');

export function isIgnoredFsEntry(name) {
  return name.startsWith('._') || name === '.DS_Store';
}

export function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function copyFileSafe(src, dest, { force = false } = {}) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest) && !force) {
    return 'skipped';
  }
  const existed = fs.existsSync(dest);
  fs.copyFileSync(src, dest);
  return existed ? 'updated' : 'created';
}

export function copyDirSafe(srcDir, destDir, { force = true } = {}) {
  const results = { created: [], updated: [], skipped: [] };
  if (!fs.existsSync(srcDir)) return results;

  function walk(currentSrc, currentDest) {
    fs.mkdirSync(currentDest, { recursive: true });
    for (const entry of fs.readdirSync(currentSrc, { withFileTypes: true })) {
      if (isIgnoredFsEntry(entry.name)) continue;
      const s = path.join(currentSrc, entry.name);
      const d = path.join(currentDest, entry.name);
      if (entry.isDirectory()) {
        walk(s, d);
      } else if (entry.isFile()) {
        const status = copyFileSafe(s, d, { force });
        results[status].push(d);
      }
    }
  }

  walk(srcDir, destDir);
  return results;
}

export function safeGit(cwd, args) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    return null;
  }
}

export function getPackageVersion() {
  const pkg = readJsonSafe(path.join(PACKAGE_ROOT, 'package.json'));
  return pkg?.version || '0.1.0';
}
