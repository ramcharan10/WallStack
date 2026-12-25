#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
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
      break;
    }
    if (n === 0) break;
    total += n;
    if (total > maxBytes) oversized = true;
    else parts.push(Buffer.from(chunk.subarray(0, n)));
  }
  if (oversized) return { oversized: true, payload: {} };
  try {
    const raw = Buffer.concat(parts).toString('utf8').trim();
    return { oversized: false, payload: raw ? JSON.parse(raw) : {} };
  } catch {
    return { oversized: false, payload: {} };
  }
}

function readJsonSafe(filePath) {
  try {
    return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : null;
  } catch {
    return null;
  }
}

function stripQuotedText(cmd) {
  return cmd.replace(/'[^']*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, '""');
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

function checkCatastrophicDeletion(cmd) {
  for (const seg of stripQuotedText(cmd).split(/[;&|]+/)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    let i = 0;
    while (tokens[i] === 'sudo' || tokens[i] === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i] || '')) i++;
    if (tokens[i] !== 'rm') continue;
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

function checkProtectedForcePush(cmd, cwd, protectedBranches) {
  for (const seg of stripQuotedText(cmd).split(/[;&|]+/)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    const gitIdx = tokens.indexOf('git');
    if (gitIdx === -1 || tokens[gitIdx + 1] !== 'push') continue;
    const rest = tokens.slice(gitIdx + 2);
    const hasForce = rest.some((t) => t === '-f' || t === '--force' || t.startsWith('--force-with-lease') || t.startsWith('+'));
    if (!hasForce) continue;
    const explicit = rest.filter((t) => !t.startsWith('-')).slice(1).map((r) => r.replace(/^\+/, '').split(':').pop()).filter(Boolean);
    for (const branch of explicit) {
      if (protectedBranches.includes(branch)) return `Force-pushing to protected branch "${branch}" is prohibited.`;
    }
    if (explicit.length === 0) {
      const cur = getCurrentBranch(cwd);
      if (protectedBranches.includes(cur)) return `Force-pushing while on protected branch "${cur}" is prohibited.`;
    }
  }
  return null;
}

function checkNoVerifyBypass(cmd) {
  for (const seg of stripQuotedText(cmd).split(/[;&|]+/)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    const gitIdx = tokens.indexOf('git');
    if (gitIdx === -1) continue;
    const sub = tokens[gitIdx + 1];
    if (sub !== 'commit' && sub !== 'push' && sub !== 'merge') continue;
    const rest = tokens.slice(gitIdx + 2);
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
      if (cmd[i + 1] === '>') i++;
      if (cmd[i + 1] === '&' && /[\d-]/.test(cmd[i + 2])) {
        i += 2;
        while (/\d/.test(cmd[i + 1])) i++;
      } else redirect = true;
    } else if (';&|\n'.includes(ch)) {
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

function extractMutationTargets(cmd) {
  const targets = [];
  for (const { words: tokens, outputs } of mutationSegments(cmd)) {
    for (const output of outputs) {
      if (!output.startsWith('/dev/')) targets.push(output);
    }
    if (!tokens.length) continue;
    let idx = 0;
    while (tokens[idx] === 'sudo' || tokens[idx] === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx] || '')) idx++;
    const bin = tokens[idx];
    const args = tokens.slice(idx + 1).filter((t) => !t.startsWith('-') && t !== '--');
    if (['rm', 'touch', 'mkdir', 'tee'].includes(bin)) targets.push(...args);
    else if ((bin === 'mv' || bin === 'cp') && args.length >= 2) {
      targets.push(args[args.length - 1]);
      if (bin === 'mv') targets.push(args[0]);
    } else if (bin === 'sed' && tokens.slice(idx + 1).some((t) => t === '-i' || t.startsWith('-i')) && args.length >= 2) {
      targets.push(...args.slice(1));
    }
  }
  return targets;
}

function matchesAnyPath(resolvedTarget, root, pathList) {
  return pathList.some((entry) => {
    const resolvedEntry = path.resolve(root, entry);
    return resolvedTarget === resolvedEntry || resolvedTarget.startsWith(`${resolvedEntry}${path.sep}`);
  });
}

function checkInlineRuntimeBypass(cmd, cwd, root, config) {
  const frozenPaths = Array.isArray(config.frozenPaths) ? config.frozenPaths : [];
  const freeze = readJsonSafe(path.join(root, '.wallstack', 'freeze.json'));
  const freezeActive = Boolean(freeze && Array.isArray(freeze.allowedPaths) && freeze.allowedPaths.length > 0);
  if (!freezeActive && frozenPaths.length === 0) return null;

  const isNodeMut = INLINE_NODE_RE.test(cmd) && NODE_WRITE_RE.test(cmd);
  const isPyMut = INLINE_PY_RE.test(cmd) && PY_WRITE_RE.test(cmd);
  const isScriptMut = INLINE_SCRIPT_RE.test(cmd) && SCRIPT_WRITE_RE.test(cmd);
  if (!isNodeMut && !isPyMut && !isScriptMut) return null;

  if (freezeActive) {
    return `Inline interpreter file mutation bypasses active freeze boundary (allowed: ${freeze.allowedPaths.join(', ')}). Use apply_patch inside allowed paths instead.`;
  }
  // Compare whole path references in interpreter source and positional arguments.
  // A substring match would also reject sibling names like "frozen-copy".
  for (const { words } of mutationSegments(cmd)) {
    for (const word of words.slice(1)) {
      const paths = Array.from(word.matchAll(/(['"\x60])(.*?)\1/gs), match => match[2]);
      if (!paths.length) paths.push(word);
      for (const ref of paths) {
        if (!ref) continue;
        if (matchesAnyPath(path.resolve(cwd, ref), root, frozenPaths) ||
            matchesAnyPath(path.resolve(root, ref), root, frozenPaths)) {
          return 'Inline interpreter file mutation references permanent frozenPaths boundary "' + ref + '".';
        }
      }
    }
  }
  return null;
}

function checkFreezeAndFrozenPaths(cmd, cwd, root, config) {
  const targets = extractMutationTargets(cmd);
  if (targets.length === 0) return null;
  const frozenPaths = Array.isArray(config.frozenPaths) ? config.frozenPaths : [];
  if (frozenPaths.length > 0) {
    for (const target of targets) {
      if (matchesAnyPath(path.resolve(cwd, target), root, frozenPaths)) {
        return `Target "${target}" is inside a permanent frozenPaths boundary (${frozenPaths.join(', ')}).`;
      }
    }
  }
  const freeze = readJsonSafe(path.join(root, '.wallstack', 'freeze.json'));
  if (!freeze || !Array.isArray(freeze.allowedPaths) || freeze.allowedPaths.length === 0) return null;
  const wallstackDir = path.resolve(root, '.wallstack');
  for (const target of targets) {
    const resolved = path.resolve(cwd, target);
    if (resolved === '/dev/null' || resolved === wallstackDir || resolved.startsWith(`${wallstackDir}${path.sep}`)) continue;
    if (!matchesAnyPath(resolved, root, freeze.allowedPaths)) {
      return `Directory freeze is active (allowed: ${freeze.allowedPaths.join(', ')}). Command attempts to mutate "${target}". Run \`wallstack unfreeze\` to lift.`;
    }
  }
  return null;
}

const { oversized, payload } = readStdinBounded();
if (oversized) block('PreToolUse payload exceeded 1 MiB limit (fail closed).');
const cwd = payload.cwd || process.cwd();
const command = payload?.tool_input?.command ?? payload?.input?.command ?? payload?.command ?? '';
if (!command || typeof command !== 'string') process.exit(0);

const root = projectRoot(cwd);
const config = readJsonSafe(path.join(root, '.wallstack', 'config.json')) || {};
const protectedBranches = Array.isArray(config.protectedBranches) ? config.protectedBranches : ['main', 'master'];

for (const candidate of unwrapCommand(command)) {
  const violation =
    checkCatastrophicDeletion(candidate) ||
    checkProtectedForcePush(candidate, cwd, protectedBranches) ||
    checkNoVerifyBypass(candidate) ||
    checkDangerousPatterns(candidate) ||
    checkInlineRuntimeBypass(candidate, cwd, root, config) ||
    checkFreezeAndFrozenPaths(candidate, cwd, root, config);
  if (violation) block(violation);
}

process.exit(0);
