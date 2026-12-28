#!/usr/bin/env node
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWallstackConfig } from './project-config.mjs';
import { projectRoot } from './project-root.mjs';

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const TEST_FILE_PATTERN = /(^|\/)(__tests__\/|tests?\/|spec\/|.*(\.test|\.spec|_test)\.[a-z0-9]+$|test_[^/]+\.py$)/i;
const SKIP_PATTERN = /\b(it|test|describe)\.skip\s*\(|\b(it|test|describe)\.only\s*\(|\b(xit|xtest|xdescribe)\s*\(|@pytest\.mark\.skip\b|\bt\.Skip\s*\(/;
const SECRET_PATTERNS = [
  { regex: /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}\b/, label: 'API secret key (sk-...)' },
  { regex: /\bghp_[A-Za-z0-9]{30,}\b/, label: 'GitHub personal access token (ghp_...)' },
  { regex: /\bAKIA[0-9A-Z]{16}\b/, label: 'AWS access key ID (AKIA...)' },
  { regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, label: 'Private key block' }
];

function scanLines(cwd, targetFile) {
  const skipHits = [];
  const secretHits = [];

  if (targetFile) {
    const resolved = path.resolve(cwd, targetFile);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const lines = fs.readFileSync(resolved, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (TEST_FILE_PATTERN.test(targetFile) && SKIP_PATTERN.test(line)) {
          skipHits.push(`${targetFile}:${idx + 1}: ${line.trim()}`);
        }
        for (const { regex, label } of SECRET_PATTERNS) {
          if (regex.test(line)) {
            secretHits.push(`${targetFile}:${idx + 1}: ${label}`);
          }
        }
      });
      if (skipHits.length > 0 || secretHits.length > 0) {
        return { skipHits, secretHits };
      }
    }
  }

  try {
    const diff = execFileSync('git', ['diff', '--unified=0'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    let currentFile = '';
    for (const line of diff.split('\n')) {
      if (line.startsWith('+++ b/')) {
        currentFile = line.slice(6).trim();
        continue;
      }
      if (!currentFile || !line.startsWith('+') || line.startsWith('+++')) continue;
      const added = line.slice(1);
      if (TEST_FILE_PATTERN.test(currentFile) && SKIP_PATTERN.test(added)) {
        skipHits.push(`${currentFile}: ${added.trim()}`);
      }
      for (const { regex, label } of SECRET_PATTERNS) {
        if (regex.test(added)) {
          secretHits.push(`${currentFile}: ${label}`);
        }
      }
    }
  } catch {
    // Non-git workspace or diff unavailable.
  }

  return { skipHits, secretHits };
}

const payload = readStdinJson();
const cwd = payload.cwd || process.cwd();
const root = projectRoot(cwd);
let config;
try {
  config = readWallstackConfig(root);
} catch (err) {
  process.stderr.write(`[wallstack post-edit-sensor] ${err.message}\n`);
  process.exit(2);
}
const targetFile =
  payload?.tool_input?.file_path ??
  payload?.tool_input?.path ??
  payload?.input?.file_path ??
  payload?.input?.path ??
  '';

const { skipHits, secretHits } = scanLines(cwd, targetFile);

if (secretHits.length > 0) {
  process.stderr.write(
    `[wallstack post-edit-sensor] POTENTIAL SECRET LEAK DETECTED:\n` +
      secretHits.map((h) => `  - ${h}`).join('\n') +
      '\nRemove hardcoded credentials immediately and rotate if exposed.\n'
  );
  process.exit(2);
}

if (skipHits.length > 0) {
  const message =
    `[wallstack post-edit-sensor] Detected skipped/focused test shortcut(s):\n` +
    skipHits.map((h) => `  - ${h}`).join('\n') +
    '\nFix the test or implementation instead of skipping assertions.\n';
  process.stderr.write(message);
  if (config.strictAntiSkip === true) {
    process.exit(2);
  }
}

// Only a project installation can opt into running a local shell command.
const explicitProject = process.argv.includes('--project') || process.argv.includes('--project-dir') ||
  process.argv.some((a) => a.startsWith('--project-dir='));
const local = !process.env.PLUGIN_ROOT && !process.argv.includes('--global') && (
  explicitProject ||
  path.resolve(fileURLToPath(new URL('../../', import.meta.url))) === fs.realpathSync(root)
);
if (local && typeof config.postEditCommand === 'string' && config.postEditCommand.trim()) {
  try {
    execSync(config.postEditCommand, {
      cwd: root,
      stdio: 'pipe',
      timeout: 20_000,
      encoding: 'utf8'
    });
  } catch (err) {
    const output = `${err.stdout || ''}${err.stderr || ''}`.trim();
    process.stderr.write(
      `[wallstack post-edit-sensor] postEditCommand failed (${config.postEditCommand}):\n${output.slice(0, 1200)}\n`
    );
    if (config.strictPostEdit === true) {
      process.exit(2);
    }
  }
}

process.exit(0);
