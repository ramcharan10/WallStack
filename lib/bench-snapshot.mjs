import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGarden } from './garden.mjs';
import { checkWalls } from './walls.mjs';

export const digest = (data) => createHash('sha256').update(data).digest('hex');
const inherited = /(^|\/)(\.git|\.codex|\.agents|\.codex-plugin|\.wallstack|AGENTS(?:\.override)?\.md|node_modules)(\/|$)/i;
const policy = new Set(['.wallstack/walls.json', '.wallstack/walls-baseline.json']);
export const testFile = /(^|\/)(__tests__\/|tests?\/|spec\/|[^/]+(?:\.test|\.spec|_test)\.|test_[^/]+\.py$)/i;
const manifest = /(^|\/)(package(?:-lock)?\.json|\.npmrc|\.git(?:attributes|ignore|modules))$/i;
const maxBuffer = 128 * 1024 ** 2;
const gitEnv = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };

function git(cwd, args, input) {
  return execFileSync('git', args, { cwd, env: gitEnv, input, maxBuffer, stdio: ['pipe', 'pipe', 'pipe'] });
}

// Read only committed blobs. No linked worktree, remotes, user settings or object alternates.
function tree(repo, sha) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw new Error('Expected a pinned commit');
  const entries = git(repo, ['ls-tree', '-rz', sha]).toString().split('\0').filter(Boolean).map(line => {
    const [mode, type, id] = line.slice(0, line.indexOf('\t')).split(' ');
    const file = line.slice(line.indexOf('\t') + 1);
    if (type !== 'blob' || mode === '120000' || file.includes('\\') || /(^|\/)(?:\.\.?|\.git)(?:\/|$)/i.test(file)) {
      throw new Error('Unsupported fixture entry');
    }
    return { id, file, mode: mode === '100755' ? 0o755 : 0o644 };
  });
  const objects = git(repo, ['cat-file', '--batch'], entries.map(e => e.id + '\n').join(''));
  const files = new Map();
  let offset = 0;
  for (const { id, file, mode } of entries) {
    const end = objects.indexOf(10, offset);
    const [key, kind, size] = objects.toString('ascii', offset, end).split(' ');
    if (id !== key || kind !== 'blob') throw new Error('Incomplete Git snapshot');
    offset = end + 1;
    files.set(file, { mode, data: objects.subarray(offset, offset + Number(size)) });
    offset += Number(size) + 1;
  }
  return files;
}

function put(cwd, files) {
  for (const [file, content] of files) {
    const dest = path.join(cwd, file);
    if (!content) fs.rmSync(dest, { force: true });
    else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content.data);
      fs.chmodSync(dest, content.mode);
    }
  }
}

export function changes(before, after) {
  const diff = new Map();
  for (const file of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(file), b = after.get(file);
    if (!a || !b || a.mode !== b.mode || !a.data.equals(b.data)) diff.set(file, b);
  }
  return diff;
}

function project(files, keep) {
  return new Map([...files].filter(([file]) => keep(file)));
}

export function readSubmission(cwd, editable) {
  const files = new Map();
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const rel = path.relative(cwd, file).split(path.sep).join('/');
      if (!editable(rel)) continue;
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) {
        const mode = fs.statSync(file).mode & 0o111 ? 0o755 : 0o644;
        files.set(rel, { mode, data: fs.readFileSync(file) });
      } else throw new Error('Unsupported submission');
    }
  }
  visit(cwd);
  return files;
}

export function snapshot(repo, task, pilot) {
  const sha = task.baseCommit ?? git(repo, ['rev-parse', 'HEAD']).toString().trim();
  const cache = new Map();
  const revision = ref => {
    if (!cache.has(ref)) cache.set(ref, tree(repo, ref));
    return cache.get(ref);
  };
  const original = revision(sha);
  const base = new Map(original);
  const hidden = new Map();
  const controls = {};
  if (pilot || task.baseCommit || task.fixCommit) {
    if (!task.baseCommit) throw new Error('Missing base commit');
    for (const spec of [task, ...(pilot ? [task.followUp] : [])]) {
      const reference = revision(spec.fixCommit);
      if (!Array.isArray(spec.holdoutTestFiles) || !spec.holdoutTestFiles.length) throw new Error('Missing tests');
      for (const file of spec.holdoutTestFiles) {
        if (!reference.has(file) || inherited.test(file) || hidden.has(file)) throw new Error('Invalid hidden file');
        hidden.set(file, reference.get(file));
        base.delete(file);
      }
    }
  }
  const visible = project(base, file => !inherited.test(file));
  const frozen = new Set([...hidden.keys(), ...(task.frozenFiles || [])].map(file => file.toLowerCase()));
  const editable = file => !inherited.test(file) && !manifest.test(file) && !testFile.test(file) && !frozen.has(file.toLowerCase());
  const fixed = project(visible, file => !editable(file));
  const variant = ref => new Map([...fixed, ...project(revision(ref), editable)]);
  if (task.fixCommit) controls.reference = variant(task.fixCommit);
  if (pilot) {
    controls.wrong = variant(task.wrongCommit);
    controls.alternate = variant(task.alternateCommit);
    controls.next = variant(task.followUp.fixCommit);
  }
  return {
    sha, visible, editable, controls, hidden, policy: project(base, file => policy.has(file)),
    commit: original.size === visible.size ? git(repo, ['cat-file', 'commit', sha]) : null
  };
}

function command(cwd, line, timeout, env) {
  const res = spawnSync(line, { cwd, env, shell: true, timeout, killSignal: 'SIGKILL', encoding: 'utf8' });
  const output = (res.stdout || '') + (res.stderr || '');
  if (res.error || res.signal || [126, 127].includes(res.status) || /(?:MODULE_NOT_FOUND|command not found|SyntaxError:)/.test(output)) {
    throw new Error('Required check unavailable');
  }
  return { status: res.status, output };
}

// Only reconstruct the original commit object if every blob is visible. Otherwise
// commit the filtered snapshot and keep the original SHA in the external report.
export function workspace(ctx, start, withPolicy, callback) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-bench-')));
  const cwd = path.join(tmp, 'project');
  const home = path.join(tmp, 'home');
  const env = { ...gitEnv, HOME: home, CODEX_HOME: path.join(home, '.codex'), TMPDIR: tmp };
  try {
    fs.mkdirSync(cwd);
    fs.mkdirSync(env.CODEX_HOME, { recursive: true });
    put(cwd, start);
    if (withPolicy) put(cwd, ctx.policy);
    git(cwd, ['init', '-q', '--template=', '--object-format=' + (ctx.sha.length === 64 ? 'sha256' : 'sha1'), '-b', 'main']);
    git(cwd, ['add', '--force', '--all']);
    if (start === ctx.visible && ctx.commit) {
      const treeId = git(cwd, ['write-tree']).toString().trim();
      if (!ctx.commit.toString().startsWith('tree ' + treeId + '\n')) throw new Error('Base tree mismatch');
      git(cwd, ['hash-object', '-w', '-t', 'commit', '--stdin'], ctx.commit);
      fs.writeFileSync(path.join(cwd, '.git', 'shallow'), ctx.sha + '\n');
      git(cwd, ['update-ref', 'HEAD', ctx.sha]);
    } else {
      git(cwd, ['-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '--allow-empty', '-qm', 'Snapshot']);
    }
    if (ctx.task.setupCommand && command(cwd, ctx.task.setupCommand, ctx.timeoutMs, env).status !== 0) {
      throw new Error('Failed setup');
    }
    return callback(cwd, env);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function grade(ctx, start, submitted, next = false, artifacts) {
  const diff = changes(start, submitted);
  return workspace(ctx, start, true, (cwd, env) => {
    put(cwd, diff);
    if (diff.size) git(cwd, ['--literal-pathspecs', 'add', '--force', '--all', '--', ...diff.keys()]);
    const patch = diff.size ? git(cwd, ['diff', '--cached', '--binary', '--no-ext-diff']) : Buffer.alloc(0);
    const patchDigest = digest(patch);
    if (artifacts && patch.length) {
      fs.mkdirSync(artifacts, { recursive: true, mode: 0o700 });
      const out = path.join(artifacts, patchDigest + '.patch');
      if (!fs.existsSync(out)) fs.writeFileSync(out, patch, { mode: 0o600, flag: 'wx' });
    }
    const stats = diff.size ? git(cwd, ['diff', '--cached', '--numstat']).toString().split('\n') : [];
    const diffChurn = stats.reduce((n, line) => {
      const [a, d] = line.split('\t');
      return n + (Number(a) || 0) + (Number(d) || 0);
    }, 0);
    const walls = checkWalls(cwd);
    const gardenHighCount = diff.size ? runGarden(cwd, { diffOnly: true }).highCount : 0;
    if (ctx.pilot && !walls.rulesCount) throw new Error('Missing policy');
    const structural = walls.ok && gardenHighCount === 0;
    const task = ctx.task;
    const spec = next ? task.followUp : task;
    const files = next ? ctx.hidden : project(ctx.hidden, f => task.holdoutTestFiles.includes(f));
    const run = line => {
      put(cwd, files);
      return command(cwd, line, ctx.timeoutMs, env);
    };
    const verification = task.verificationCommand || 'npm test';
    const regression = !spec.holdoutCommand ||
      (command(cwd, verification, ctx.timeoutMs, env).status === 0 && (!next || run(task.holdoutCommand).status === 0));
    const behavior = run(spec.holdoutCommand || verification);
    const functional = regression && behavior.status === 0;
    return {
      functional, structural, joint: functional && structural, regression,
      wallsOk: walls.ok, gardenHighCount, patchDigest, diffChurn,
      behaviorExit: behavior.status,
      expectedFailure: behavior.status === 1 && behavior.output.includes(spec.expectedFailure || 'ERR_ASSERTION')
    };
  });
}
