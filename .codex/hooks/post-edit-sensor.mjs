#!/usr/bin/env node
import { changedFiles } from './evidence.mjs';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewSettings } from './wall-policy.mjs';
import { projectRoot } from './project-root.mjs';
import { shortcutLines } from './test-guards.mjs';

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const SECRET_PATTERNS = [
  { regex: /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}\b/, label: 'API secret key (sk-...)' },
  { regex: /\bghp_[A-Za-z0-9]{30,}\b/, label: 'GitHub personal access token (ghp_...)' },
  { regex: /\bAKIA[0-9A-Z]{16}\b/, label: 'AWS access key ID (AKIA...)' },
  { regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, label: 'Private key block' }
];

function editedFiles(payload, root, cwd) {
  const input = payload.tool_input ?? payload.input ?? {};
  const command = typeof input === 'string' ? input : input.command ?? input.patch;
  const files = new Set();
  if (input.file_path || input.path) files.add(path.resolve(cwd, input.file_path || input.path));
  if (typeof command === 'string' && command.trimStart().startsWith('*** Begin Patch')) {
    // Read the final destinations on disk, including files still unknown to Git.
    for (const line of command.split(/\r?\n/)) {
      const match = line.match(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/);
      if (match) files.add(path.resolve(cwd, match[1].trim()));
    }
  } else if (!files.size && (command || payload.tool_name === 'Bash')) {
    if (fs.existsSync(path.join(root, '.git')) || process.argv.some(arg => arg.startsWith('--project-dir') || arg === '--wallstack-project')) {
      for (const { file } of changedFiles(root)) {
        if (file !== '..' && !file.startsWith('../')) files.add(path.resolve(root, file));
      }
    }
  }
  return files;
}

function scanLines(files, root) {
  const skipHits = [], secretHits = [];
  const realRoot = fs.realpathSync(root);
  for (const file of files) {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const name = path.relative(realRoot, fs.realpathSync(file)).split(path.sep).join('/');
    if (name === '..' || name.startsWith('../') || path.isAbsolute(name)) throw new Error('Outside project');
    const bytes = fs.readFileSync(file);
    if (bytes.includes(0)) continue;
    const source = bytes.toString('utf8');
    for (const index of shortcutLines(name, source)) skipHits.push(name + ':' + (index + 1));
    const lines = source.split('\n');
    for (const [index, line] of lines.entries()) {
      const location = name + ':' + (index + 1);
      for (const { regex, label } of SECRET_PATTERNS) {
        if (regex.test(line)) secretHits.push(location + ': ' + label);
      }
    }
  }
  return { skipHits, secretHits };
}

function warn(message) {
  process.stderr.write(message);
  warnings.push(message);
}

const warnings = [];
const payload = readStdinJson();
const cwd = payload.cwd || process.cwd();
const root = projectRoot(cwd);
let config;
try {
  config = reviewSettings(root).config;
} catch (err) {
  process.stderr.write(`[wallstack post-edit-sensor] ${err.message}\n`);
  process.exit(2);
}
let skipHits, secretHits;
try {
  ({ skipHits, secretHits } = scanLines(editedFiles(payload, root, cwd), root));
} catch {
  process.stderr.write('[wallstack post-edit-sensor] Cannot inspect edited files. Check paths and Git status.\n');
  process.exit(2);
}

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
  warn(message);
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
      timeout: 12_000,
      encoding: 'utf8'
    });
  } catch (err) {
    warn('[wallstack post-edit-sensor] postEditCommand failed (' + (err.code ?? err.status ?? 'unknown') + '). Run the configured check for details.\n');
    if (config.strictPostEdit === true) {
      process.exit(2);
    }
  }
}

if (warnings.length) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PostToolUse', additionalContext: warnings.join('').slice(0, 1500)
  } }) + '\n');
}
