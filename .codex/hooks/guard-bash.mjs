#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readFreeze } from './project-config.mjs';
import { reviewSettings } from './wall-policy.mjs';
import { editPaths } from './edit-paths.mjs';
import { projectRoot } from './project-root.mjs';

const MAX_STDIN_BYTES = 1024 * 1024;
const INLINE_NODE_RE = /(?:^|[\s;&|])(?:node|nodejs)\s+(?:[^\n;&|]*\s)?(?:-e|--eval|-p|--print)(?:=|\s)/;
const INLINE_PY_RE = /(?:^|[\s;&|])python3?\s+(?:[^\n;&|]*\s)?-c(?:\s|['"])/;
const INLINE_SCRIPT_RE = /(?:^|[\s;&|])(?:perl|ruby)\s+(?:[^\n;&|]*\s)?(?:-e|-i)(?:\s|['"])/;
const NODE_WRITE_RE = /\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|rmSync|rmdirSync|unlink(?:Sync)?|rename(?:Sync)?|copyFile(?:Sync)?|openSync|createWriteStream|truncate(?:Sync)?|chmod(?:Sync)?|mkdirSync|getBuiltinModule|child_process|fs\.promises)\b|\bFunction\s*\(/;
const PY_WRITE_RE = /\bopen\s*\([^)]*,\s*['"][wax+r]*[wax+]|\b(?:write_text|write_bytes|unlink|rmtree|os\.remove|os\.rename|shutil\.move|shutil\.copy|subprocess)\b/;
const SCRIPT_WRITE_RE = /\bFile\.(?:write|delete|open|rename)\b|\s-i(?:\s|$)/;

function readStdinBounded(maxBytes = MAX_STDIN_BYTES) {
  const chunk = Buffer.alloc(65536);
  const parts = [];
  let total = 0;
  let oversized = false;
  while (true) {
    let n = 0;
    try {
      n = fs.readSync(0, chunk, 0, chunk.length, null);
    } catch (err) {
      if (err.code === 'EAGAIN') continue;
      block('Cannot read PreToolUse input.');
    }
    if (n === 0) break;
    total += n;
    if (total > maxBytes) oversized = true;
    else parts.push(Buffer.from(chunk.subarray(0, n)));
  }
  if (oversized) return { oversized: true, payload: {} };
  try {
    const raw = Buffer.concat(parts).toString('utf8').trim();
    return { oversized: false, payload: JSON.parse(raw) };
  } catch {
    block('Invalid PreToolUse JSON.');
  }
}

function unwrapCommand(cmd) {
  const results = [cmd];
  const shellRe = /\b(?:sh|bash|zsh)\s+-[a-zA-Z]*c\s+(?:"((?:\\.|[^"\\])*)"|'([^']*)')/g;
  let m;
  while ((m = shellRe.exec(cmd)) !== null) {
    const inner = (m[1] ?? m[2] ?? '').replace(/\\"/g, '"').trim();
    if (inner) results.push(inner);
  }
  const stripped = cmd
    .replace(/^\s*(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=[^\s]+\s+)*)+/, '')
    .replace(/^\s*xargs\s+(?:-[^\s]+\s+)*/, '')
    .trim();
  if (stripped && stripped !== cmd) results.push(stripped);
  return results;
}

function getCurrentBranch(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return '';
  }
}

function block(reason) {
  process.stdout.write(`${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `[wallstack guard-bash] ${reason}`
    }
  })}\n`);
  process.stderr.write(`[wallstack guard-bash] BLOCKED: ${reason}\n`);
  process.exit(2);
}

// Only peel prefixes in command position. Arguments to echo, printf and
// other programs can contain Git examples that must remain ordinary data.
function commandIndex(words) {
  let i = 0;
  while (i < words.length) {
    const token = words[i];
    if (['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{'].includes(token) ||
        /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      i++;
      continue;
    }
    const prefix = path.basename(token);
    if (!['env', 'sudo', 'command', 'exec', 'time'].includes(prefix)) break;
    i++;
    if ((prefix === 'command' || prefix === 'time') && words[i] === '-p') i++;
    if (prefix === 'env' && ['-i', '--ignore-environment'].includes(words[i])) i++;
    if (words[i] === '--') i++;
  }
  return i;
}

function checkCatastrophicDeletion(cmd) {
  for (const { words: tokens } of mutationSegments(cmd)) {
    if (tokens.length === 0) continue;
    const i = commandIndex(tokens);
    if (path.basename(tokens[i] || '') !== 'rm') continue;
    let recursive = false;
    let force = false;
    const targets = [];
    for (let j = i + 1; j < tokens.length; j++) {
      const tok = tokens[j];
      if (tok === '--') { targets.push(...tokens.slice(j + 1)); break; }
      if (tok.startsWith('--')) {
        if (tok === '--recursive') recursive = true;
        if (tok === '--force') force = true;
      } else if (tok.startsWith('-') && tok.length > 1) {
        if (tok.includes('r') || tok.includes('R')) recursive = true;
        if (tok.includes('f')) force = true;
      } else targets.push(tok);
    }
    if (recursive && force) {
      for (const target of targets) {
        const norm = target.replace(/\/+$/, '') || '/';
        if (['/', '/*', '~', '$HOME', '${HOME}', '.', '..'].includes(norm) || target === '/*') {
          return `Catastrophic deletion detected: \`rm\` with recursive+force targeting "${target}".`;
        }
      }
    }
  }
  return null;
}

function gitCommand(words, cwd) {
  let i = commandIndex(words);
  if (path.basename(words[i] || '') !== 'git') return null;
  i++;
  while (words[i]?.startsWith('-')) {
    if (cwd && words[i] === '-C' && words[i + 1]) cwd = path.resolve(cwd, words[i + 1]);
    if (cwd && words[i].startsWith('-C') && words[i].length > 2) cwd = path.resolve(cwd, words[i].slice(2));
    i += ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env'].includes(words[i]) ? 2 : 1;
  }
  return { sub: words[i], rest: words.slice(i + 1), cwd };
}

function checkProtectedForcePush(cmd, cwd, protectedBranches) {
  for (const { words: tokens } of mutationSegments(cmd)) {
    const git = gitCommand(tokens, cwd);
    if (git?.sub !== 'push') continue;
    const { rest } = git;
    const hasForce = rest.some((t) => t === '-f' || t === '--force' || t.startsWith('--force-with-lease') || t.startsWith('+'));
    if (!hasForce) continue;
    const explicit = rest.filter((t) => !t.startsWith('-')).slice(1).map((r) => r.replace(/^\+/, '').split(':').pop()).filter(Boolean);
    for (const branch of explicit) {
      if (protectedBranches.includes(branch.replace(/^refs\/heads\//, ''))) return `Force-pushing to protected branch "${branch}" is prohibited.`;
    }
    if (explicit.length === 0) {
      const cur = getCurrentBranch(git.cwd);
      if (protectedBranches.includes(cur)) return `Force-pushing while on protected branch "${cur}" is prohibited.`;
    }
  }
  return null;
}

function checkNoVerifyBypass(cmd) {
  for (const { words: tokens } of mutationSegments(cmd)) {
    const git = gitCommand(tokens);
    if (!git) continue;
    const { sub, rest } = git;
    if (sub !== 'commit' && sub !== 'push' && sub !== 'merge') continue;
    if (rest.includes('--no-verify')) {
      return `Bypassing git hooks via \`git ${sub} --no-verify\` is prohibited. Fix the underlying check instead.`;
    }
    if (sub === 'commit' && rest.some((t) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(t))) {
      return 'Bypassing git hooks via `git commit -n` is prohibited. Fix the underlying check instead.';
    }
  }
  return null;
}

function checkDangerousPatterns(cmd) {
  if (/\b(drop\s+database|drop\s+schema|truncate\s+table)\b/i.test(cmd)) {
    return 'Destructive SQL statement (DROP DATABASE / DROP SCHEMA / TRUNCATE TABLE) is blocked by default.';
  }
  if (/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/i.test(cmd)) {
    return 'Piping remote network content directly into a shell (`curl|sh`) is prohibited.';
  }
  if (/\b(cat|head|tail|printenv|env)\b[^|]*\.env\b[^|]*\|\s*(curl|wget|nc|ncat)\b/i.test(cmd)) {
    return 'Potential secret exfiltration from .env over network command is blocked.';
  }
  return null;
}

// Recognize literal arguments and output redirects without evaluating shell input.
// Quoted or escaped operators are part of a word, not command separators.
function* mutationSegments(cmd) {
  let words = [], outputs = [];
  let word = '', quote = '', redirect = false;
  function flush() {
    if (!word) return;
    if (redirect) outputs.push(word);
    else words.push(word);
    word = '';
    redirect = false;
  }
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (ch === '\\' && quote !== "'" && i + 1 < cmd.length &&
        (!quote || /[\\$"\x60\n]/.test(cmd[i + 1]))) {
      if (cmd[++i] !== '\n') word += cmd[i];
    } else if (quote) {
      if (ch === quote) quote = '';
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && !word) {
      i = cmd.indexOf('\n', i);
      if (i < 0) break;
      i--;
    } else if (ch === '>') {
      if (/^\d+$/.test(word)) word = '';
      flush();
      if (cmd[i + 1] === '>' || cmd[i + 1] === '|') i++;
      if (cmd[i + 1] === '&' && /[\d-]/.test(cmd[i + 2])) {
        i += 2;
        while (/\d/.test(cmd[i + 1])) i++;
      } else {
        if (cmd[i + 1] === '&') i++;
        redirect = true;
      }
    } else if (';&|()\n'.includes(ch)) {
      flush();
      yield { words, outputs };
      words = [];
      outputs = [];
      redirect = false;
    } else if (/\s/.test(ch)) flush();
    else word += ch;
  }
  flush();
  yield { words, outputs };
}

function checkMutations(command, root, cwd, paths, freeze) {
  for (const { words, outputs } of mutationSegments(command)) {
    for (const output of outputs) if (output !== '/dev/null') paths.check(path.resolve(cwd, output));
    const i = commandIndex(words);
    const git = gitCommand(words, cwd);
    const fileOp = ['mv', 'rm', 'restore'].includes(git?.sub);
    const bin = fileOp ? git.sub : path.basename(words[i] || '');
    const rest = fileOp ? git.rest : words.slice(i + 1);
    const dir = fileOp ? git.cwd : cwd;
    const check = (target, destructive = false) => paths.check(path.resolve(dir, target), destructive);
    const args = rest.filter(t => !t.startsWith('-'));
    if (bin === 'cd' && args.length) cwd = path.resolve(cwd, args[0]);
    if (git?.sub === 'rm' || git?.sub === 'restore') {
      if (rest.some(t => /^--pathspec-from-file(?:=|$)/.test(t))) {
        block('Cannot inspect Git pathspecs from a file. Specify the paths directly.');
      }
      // A pathspec can select tracked paths outside the current directory.
      // Ask Git to expand it without running the requested mutation.
      const specs = args.filter(t => t.startsWith(':') || /[*?\[]/.test(t));
      if (specs.length) {
        const matches = execFileSync('git', ['ls-files', '-z', '--', ...specs], {
          cwd: dir, encoding: 'utf8', stdio: 'pipe', maxBuffer: 32 * 1024 * 1024
        });
        for (const file of matches.split('\0')) if (file) check(file, true);
      }
    }
    if (['rm', 'rmdir', 'restore', 'touch', 'mkdir', 'tee', 'truncate', 'unlink'].includes(bin)) {
      for (const target of args) check(target, ['rm', 'rmdir', 'restore'].includes(bin));
    }
    if (['mv', 'cp', 'ln', 'install'].includes(bin) && args.length >= 2) {
      if (bin === 'mv') for (const src of args.slice(0, -1)) check(src, true);
      const dest = args.at(-1);
      const isDir = fs.statSync(path.resolve(dir, dest), { throwIfNoEntry: false })?.isDirectory();
      // A new destination or a copy of the source's contents can replace
      // descendants directly, without adding the source basename.
      const contents = bin === 'cp' && (args.slice(0, -1).some(src => /\/\.?$/.test(src)) ||
        rest.some(t => t === '--no-target-directory' || /^-[^-]*T/.test(t)));
      check(dest, !isDir || contents);
      if (isDir) {
        for (const src of args.slice(0, -1)) check(path.join(dest, path.basename(src)), true);
      }
    }
    if (bin === 'sed' && rest.some(t => t.startsWith('-i'))) args.slice(1).forEach(target => check(target));
    const cmd = [bin, ...rest].join(' ');
    const runtimeWrite = (INLINE_NODE_RE.test(cmd) && NODE_WRITE_RE.test(cmd)) ||
      (INLINE_PY_RE.test(cmd) && PY_WRITE_RE.test(cmd)) || (INLINE_SCRIPT_RE.test(cmd) && SCRIPT_WRITE_RE.test(cmd));
    if (!runtimeWrite) continue;
    if (freeze) block('Inline interpreter file mutation bypasses active freeze boundary. Use apply_patch.');
    for (const word of rest) {
      const refs = Array.from(word.matchAll(/(['"\x60])(.*?)\1/gs), match => match[2]);
      for (const ref of refs.length ? refs : [word]) {
        if (!ref) continue;
        check(ref);
        if (root !== cwd) paths.check(path.resolve(root, ref));
      }
    }
  }
}

const { oversized, payload } = readStdinBounded();
if (oversized) block('PreToolUse payload exceeded 1 MiB limit (fail closed).');
const command = payload?.tool_input?.command ?? payload?.input?.command ?? payload?.command;
if (!command || typeof command !== 'string') block('Missing Bash command.');

try {
  const cwd = path.resolve(payload.cwd || process.cwd());
  const root = projectRoot(cwd);
  const { config } = reviewSettings(root);
  const freeze = readFreeze(root);
  const paths = editPaths(root, config, freeze);
  for (const candidate of unwrapCommand(command)) {
    const violation = checkCatastrophicDeletion(candidate) ||
      checkProtectedForcePush(candidate, cwd, config.protectedBranches ?? ['main', 'master']) ||
      checkNoVerifyBypass(candidate) || checkDangerousPatterns(candidate);
    if (violation) block(violation);
    checkMutations(candidate, root, cwd, paths, freeze);
  }
} catch (err) {
  block(err.message);
}
