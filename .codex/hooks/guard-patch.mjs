#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from './project-root.mjs';
import { reviewContext } from './wall-policy.mjs';
import { readFreeze } from './project-config.mjs';
import { editPaths } from './edit-paths.mjs';
import { scanFile, SKIP_DIRS } from './wall-rules.mjs';
import { isTestPath, shortcutLines } from './test-guards.mjs';

const started = performance.now();

function readPayload() {
  const chunk = Buffer.alloc(65536);
  const parts = [];
  let total = 0;
  while (true) {
    let n;
    try {
      n = fs.readSync(0, chunk, 0, chunk.length, null);
    } catch (err) {
      if (err.code === 'EAGAIN') continue;
      throw err;
    }
    if (n === 0) break;
    total += n;
    if (total <= 1024 * 1024) parts.push(Buffer.from(chunk.subarray(0, n)));
  }
  if (total > 1024 * 1024) throw new Error('PreToolUse payload exceeded 1 MiB limit (fail closed).');
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

function logDecision(decision, finding, proposal) {
  const log = process.env.WALLSTACK_HOOK_LOG;
  if (!log) return;
  const entry = {
    handler: 'guard-patch', decision, durationMs: performance.now() - started,
    ruleId: finding?.ruleId ?? null, remediation: finding?.remediation ?? null
  };
  if (decision === 'deny' && process.env.WALLSTACK_REVIEW_BLOCKS === '1' && typeof proposal === 'string') {
    entry.proposal = proposal;
  }
  try {
    fs.appendFileSync(log, JSON.stringify(entry) + '\n', { mode: 0o600 });
  } catch {
    process.stderr.write('[wallstack guard-patch] decision log unavailable\n');
  }
}

function checkTarget(root, raw, paths) {
  const abs = path.resolve(root, raw);
  const rel = path.relative(root, abs).split(path.sep).join('/');
  const within = (dir, target = abs) => target === dir || target.startsWith(dir + path.sep);
  if (!rel || !within(root) || rel.includes('\\') || rel.includes('\0')) throw new Error('Invalid patch target');
  let prefix = root;
  for (const part of rel.split('/')) {
    prefix = path.join(prefix, part);
    if (fs.lstatSync(prefix, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`Cannot project a patch through a symbolic link: ${rel}`);
    }
  }
  return paths.check(abs);
}

function findContext(lines, expected, start, eof = false) {
  const last = lines.length - expected.length;
  if (!expected.length) return lines.length;
  for (const normalize of [s => s, s => s.trimEnd(), s => s.trim()]) {
    for (let i = eof ? last : start; i >= start && i <= last; i++) {
      if (expected.every((s, j) => normalize(lines[i + j]) === normalize(s))) return i;
    }
  }
  throw new Error('Patch context does not match the current file.');
}

function projectUpdate(source, body, checkAdded) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const chunks = [];
  let cursor = 0;
  let index = 0;
  while (index < body.length) {
    const header = body[index].match(/^@@(?: (.*))?$/);
    if (header) {
      index++;
      if (header[1]) {
        const next = findContext(lines, [header[1]], cursor) + 1;
        chunks.push(lines.slice(cursor, next));
        cursor = next;
      }
    }
    const before = [], after = [];
    while (index < body.length && !body[index].startsWith('@@') && body[index] !== '*** End of File') {
      const line = body[index++] || ' ';
      const content = line.slice(1);
      if (!' +-'.includes(line[0])) throw new Error('Invalid update line');
      if (line[0] !== '+') before.push(content);
      if (line[0] !== '-') after.push(content);
      if (line[0] === '+') checkAdded(content);
    }
    if (!before.length && !after.length) throw new Error('Empty update hunk');
    const eof = body[index] === '*** End of File';
    if (eof) index++;
    const start = findContext(lines, before, cursor, eof);
    chunks.push(lines.slice(cursor, start), after);
    cursor = start + before.length;
  }
  chunks.push(lines.slice(cursor));
  return chunks.flat().join('\n') + '\n';
}

function projectPatch(root, cwd, command, config, freeze) {
  if (typeof command !== 'string') throw new Error('Missing apply_patch command');
  const lines = command.trim().replace(/\r\n/g, '\n').split('\n');
  if (lines.shift() !== '*** Begin Patch' || lines.pop() !== '*** End Patch' || !lines.length) {
    throw new Error('Invalid apply_patch envelope');
  }

  const projected = new Map();
  const paths = editPaths(root, config, freeze);
  const names = new Map();
  const target = raw => {
    const file = checkTarget(root, path.resolve(cwd, raw.trim()), paths);
    const key = paths.key(file);
    if (!names.has(key)) names.set(key, file);
    return names.get(key);
  };
  let index = 0;
  while (index < lines.length) {
    const header = lines[index++].match(/^\*\*\* (Add|Update|Delete) File: (.+)$/);
    if (!header) throw new Error('Invalid file header');
    const [, operation, raw] = header;
    const file = target(raw);
    const move = operation === 'Update' && lines[index]?.startsWith('*** Move to: ');
    const dest = move ? target(lines[index++].slice('*** Move to: '.length)) : file;
    const begin = index;
    while (index < lines.length && (!lines[index].startsWith('***') || lines[index] === '*** End of File')) index++;
    const body = lines.slice(begin, index);
    const strict = config.strictAntiSkip === true && isTestPath(dest);
    const native = /\.(?:java|kt|swift)$/.test(dest);
    const reject = () => {
      throw new Error(`apply_patch introduces skipped/focused test shortcut in ${dest}`);
    };
    const checkAdded = line => {
      if (strict && !native && shortcutLines(dest, line).length) reject();
    };
    const checkNative = (result, before = '') => {
      if (!strict || !native) return;
      const lines = result.split('\n');
      const prior = before.split('\n');
      const existing = shortcutLines(dest, before).map(i => prior[i]);
      for (const i of shortcutLines(dest, result)) {
        const index = existing.indexOf(lines[i]);
        if (index < 0) reject();
        existing.splice(index, 1);
      }
    };

    if (operation === 'Add') {
      const content = body.map(line => {
        if (!line.startsWith('+')) throw new Error('Invalid add line');
        checkAdded(line.slice(1));
        return line.slice(1) + '\n';
      }).join('');
      checkNative(content);
      projected.set(file, content);
      continue;
    }
    const source = projected.has(file) ? projected.get(file) : fs.readFileSync(path.join(root, file), 'utf8');
    if (source === null) throw new Error(`Already deleted ${file}`);
    if (operation === 'Delete') {
      if (body.length) throw new Error('Unexpected content after Delete File');
      projected.set(file, null);
    } else {
      if (!move && !body.length) throw new Error('Missing update hunk');
      if (move) projected.set(file, null);
      const result = body.length ? projectUpdate(source, body, checkAdded) : source;
      if (move) result.split('\n').forEach(checkAdded);
      checkNative(result, move ? '' : source);
      projected.set(dest, result);
    }
  }
  return projected;
}

function checkPatch(payload, command) {
  const cwd = path.resolve(payload.cwd || process.cwd());
  const root = projectRoot(cwd);
  const { config, policy } = reviewContext(root);
  const freeze = readFreeze(root);
  const files = projectPatch(root, cwd, command, config, freeze);
  if (!policy) return;
  for (const [file, content] of files) {
    if (content === null || file.split('/').slice(0, -1).some(part => SKIP_DIRS.has(part))) continue;
    const hit = scanFile(file, content, policy.rules, policy.ignoreCase).find(finding => !policy.isExisting(finding));
    if (hit) {
      const reason = `Wall [${hit.ruleId}] blocked edit in ${file}:${hit.line}: ${hit.message.replace(/\.$/, '')}. Fix: ${hit.remediation}`;
      throw Object.assign(new Error(reason), { finding: hit });
    }
  }
}

let command;
try {
  const payload = readPayload();
  if (!payload.tool_name || payload.tool_name === 'apply_patch') {
    const input = payload.tool_input ?? payload.input ?? payload;
    command = typeof input === 'string' ? input : input.command ?? input.patch ?? input.input ?? input.raw ?? input.diff;
    checkPatch(payload, command);
    logDecision('allow');
  }
} catch (err) {
  const reason = `[wallstack guard-patch] ${err.message}`;
  const hookSpecificOutput = {
    hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason
  };
  logDecision('deny', err.finding, command);
  process.stdout.write(JSON.stringify({ hookSpecificOutput }) + '\n');
  process.stderr.write(`[wallstack guard-patch] BLOCKED: ${err.message}\n`);
  process.exitCode = 2;
}
