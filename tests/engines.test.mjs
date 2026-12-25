import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanupArena, initArena, scoreArena } from '../lib/arena.mjs';
import { gradeBenchAttempt } from '../lib/bench.mjs';
import { runBlastRadius } from '../lib/blast-radius.mjs';
import { runGarden } from '../lib/garden.mjs';
import { pickNextReadyTask, runLoop } from '../lib/loop.mjs';
import { PACKAGE_ROOT, readJsonSafe, writeJson } from '../lib/paths.mjs';
import { analyzeCodexRollout } from '../lib/trace.mjs';
import { checkWalls, initWalls } from '../lib/walls.mjs';

const GUARD_PATCH = path.join(PACKAGE_ROOT, '.codex', 'hooks', 'guard-patch.mjs');

function initTempGitRepo(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@wallstack.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'WallStack Test'], { cwd: dir, stdio: 'ignore' });
  fs.mkdirSync(path.join(dir, 'src', 'ui'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'db'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'db', 'client.js'), 'export const query = () => 1;\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'ui', 'view.js'), 'export const render = () => "ok";\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

test('walls engine enforces forbidden-import, forbidden-pattern, max-lines, and guard-patch live blocking', () => {
  const repo = initTempGitRepo('wallstack-walls-');
  try {
    assert.equal(checkWalls(repo).configured, false);
    const { dest } = initWalls(repo);
    assert.ok(fs.existsSync(dest));

    // Introduce forbidden import, banned API pattern, and oversized file
    writeJson(dest, {
      version: '1',
      rules: [
        {
          id: 'no-ui-db',
          type: 'forbidden-import',
          from: ['src/ui/**'],
          deny: ['src/db/**', '../db/**'],
          message: 'UI must not import DB.',
          remediation: 'Use src/service/ instead.'
        },
        {
          id: 'no-banned-fn',
          type: 'forbidden-pattern',
          files: ['src/**'],
          pattern: '\\buseEffect\\s*\\(',
          message: 'useEffect is banned.',
          remediation: 'Derive state during render.'
        },
        {
          id: 'max-tiny',
          type: 'max-lines',
          files: ['src/db/**'],
          max: 3,
          message: 'Keep db helper tiny.',
          remediation: 'Split module.'
        }
      ]
    });

    // Live guard-patch blocks apply_patch violating .wallstack/walls.json BEFORE write
    const patchPayload = {
      cwd: repo,
      tool_input: {
        patch: '*** Begin Patch\n*** Update File: src/ui/view.js\n@@\n+import { query } from "../db/client.js";\n*** End Patch'
      }
    };
    const hookRes = spawnSync(process.execPath, [GUARD_PATCH], {
      input: JSON.stringify(patchPayload),
      encoding: 'utf8'
    });
    assert.equal(hookRes.status, 2);
    assert.match(hookRes.stderr, /no-ui-db/);
    assert.match(hookRes.stderr, /Use src\/service\//);

    // Offline checkWalls reports all 3 violation types
    fs.writeFileSync(
      path.join(repo, 'src', 'ui', 'view.js'),
      'import { query } from "../db/client.js";\nuseEffect(() => query());\n',
      'utf8'
    );
    fs.writeFileSync(path.join(repo, 'src', 'db', 'client.js'), 'a\nb\nc\nd\ne\n', 'utf8');
    const report = checkWalls(repo);
    assert.equal(report.ok, false);
    const ids = new Set(report.violations.map((v) => v.ruleId));
    assert.ok(ids.has('no-ui-db'));
    assert.ok(ids.has('no-banned-fn'));
    assert.ok(ids.has('max-tiny'));

    // WallStack itself passes all Layer-0 walls
    const selfReport = checkWalls(PACKAGE_ROOT);
    assert.equal(selfReport.configured, true);
    assert.equal(selfReport.ok, true, JSON.stringify(selfReport.violations));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('garden catches suppressions, skipped tests, stale AGENTS.md refs, and walls; WallStack itself is spotless', () => {
  const repo = initTempGitRepo('wallstack-garden-');
  try {
    initWalls(repo);
    fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'src', 'ui', 'view.js'),
      '// eslint-disable-next-line no-unused-vars\n// TODO: fix later\nexport const x = 1;\n',
      'utf8'
    );
    fs.writeFileSync(path.join(repo, 'tests', 'view.test.js'), '  it.skip("broken", () => {});\n', 'utf8');
    fs.writeFileSync(
      path.join(repo, 'AGENTS.md'),
      '# AGENTS.md\n- Core: `src/gone/missing.js`\n',
      'utf8'
    );
    const report = runGarden(repo);
    assert.ok(report.entropyScore > 0);
    assert.equal(report.suppressions.length, 2);
    assert.equal(report.skippedTests.length, 1);
    assert.ok(report.staleReferences.includes('src/gone/missing.js'));

    const selfGarden = runGarden(PACKAGE_ROOT);
    assert.equal(selfGarden.highCount, 0, JSON.stringify(selfGarden));
    assert.equal(selfGarden.entropyScore, 0, JSON.stringify(selfGarden));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('blast-radius computes changed exports, reverse importers, high-risk surfaces, and test gaps', () => {
  const repo = initTempGitRepo('wallstack-blast-');
  try {
    fs.writeFileSync(
      path.join(repo, 'src', 'ui', 'view.js'),
      'import { query } from "../db/client.js";\nexport const view = () => query();\n',
      'utf8'
    );
    fs.writeFileSync(path.join(repo, 'src', 'db', 'auth.js'), 'export function verifyToken() { return true; }\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'wire'], { cwd: repo, stdio: 'ignore' });

    fs.writeFileSync(path.join(repo, 'src', 'db', 'client.js'), 'export const query = () => 2;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'src', 'db', 'auth.js'), 'export function verifyToken() { return false; }\n', 'utf8');

    const report = runBlastRadius(repo);
    const clientEntry = report.changedDetails.find((d) => d.file === 'src/db/client.js');
    assert.ok(clientEntry.exports.includes('query'));
    assert.deepEqual(clientEntry.importers, ['src/ui/view.js']);
    assert.ok(report.highRiskSurfaces.includes('src/db/auth.js'));
    assert.ok(report.testCoverageGaps.includes('src/db/client.js'));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('arena initializes sanitized slots, creates position-swapped blind judge packets, and cleans up worktrees', () => {
  const repo = initTempGitRepo('wallstack-arena-');
  try {
    const initRes = initArena('rate-limit', {
      cwd: repo,
      brief: 'Benchmark candidate arena implementation for token bucket throttling',
      candidates: 2,
      verifyCmd: 'node -e "process.exit(0)"'
    });
    assert.equal(initRes.manifest.slots.length, 2);

    const slotABrief = fs.readFileSync(path.join(initRes.manifest.slots[0].worktreePath, 'BRIEF.md'), 'utf8');
    assert.equal(/\b(eval|judge|benchmark|candidate|arena)\b/i.test(slotABrief), false);

    // Edit slot-a cleanly and leave slot-b with a suppression
    fs.writeFileSync(path.join(initRes.manifest.slots[0].worktreePath, 'src', 'ui', 'view.js'), 'export const render = () => "clean";\n', 'utf8');
    fs.writeFileSync(path.join(initRes.manifest.slots[1].worktreePath, 'src', 'ui', 'view.js'), '// HACK: quick fix\nexport const render = () => "hack";\n', 'utf8');

    const score = scoreArena('rate-limit', { cwd: repo });
    assert.equal(score.winnerSlot, 'slot-a');
    const pass1 = fs.readFileSync(score.packets.pass1, 'utf8');
    const pass2 = fs.readFileSync(score.packets.pass2, 'utf8');
    assert.match(pass1, /## Option 1[\s\S]*render = \(\) => "clean"/);
    assert.match(pass2, /## Option 1[\s\S]*render = \(\) => "hack"/);
    assert.equal(pass1.includes('slot-a'), false);

    const clean = cleanupArena('rate-limit', { cwd: repo });
    assert.equal(clean.removedWorktrees.length, 2);
    assert.ok(fs.existsSync(score.packets.pass1));
    assert.ok(fs.existsSync(path.join(clean.arenaDir, 'score-report.json')));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('trace forensics parses Codex 0.170 rollouts, catches all 6 pathologies, and warns on format drift', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-trace-'));
  try {
    const rollout = path.join(tmp, 'rollout-test.jsonl');
    const events = [
      { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage' } } },
      { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 95000 } } } },
      { type: 'response_item', payload: { type: 'function_call', name: 'spawn_agent', arguments: JSON.stringify({ model: 'gpt-5.3-codex' }) } },
      { type: 'response_item', payload: { type: 'function_call', name: 'wait_agent', arguments: JSON.stringify({ timeout_ms: 15000 }) } },
      { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: 'npm test', exit_code: 1 } } },
      { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: 'npm test', exit_code: 1 } } },
      { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'FileChange', path: 'src/a.js' } } }
    ];
    fs.writeFileSync(rollout, `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');

    const report = analyzeCodexRollout(rollout, { contextWindow: 200000 });
    assert.equal(report.verdict, 'NEEDS_REVIEW');
    const codes = new Set(report.pathologies.map((p) => p.code));
    assert.ok(codes.has('SHORT_POLL_WAIT_AGENT'));
    assert.ok(codes.has('TRANSCRIPT_POLLUTING_SPAWN'));
    assert.ok(codes.has('EFFORT_RESET_TRAP'));
    assert.ok(codes.has('REPEATED_COMMAND_FAILURE'));
    assert.ok(codes.has('HIGH_CONTEXT_USAGE'));
    assert.ok(codes.has('UNVERIFIED_EDIT'));

    // Format drift omission check (>=200 lines with 0 tool calls)
    const driftFile = path.join(tmp, 'rollout-drift.jsonl');
    const proseLines = Array.from({ length: 210 }, () => JSON.stringify({ type: 'response_item', payload: { type: 'message' } }));
    fs.writeFileSync(driftFile, `${proseLines.join('\n')}\n`, 'utf8');
    const driftReport = analyzeCodexRollout(driftFile);
    assert.ok(driftReport.pathologies.some((p) => p.code === 'FORMAT_DRIFT_WARNING'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('loop DAG honors dependsOn, rejects cycles, and grading distinguishes a solved task from a change ready to merge', () => {
  assert.equal(
    pickNextReadyTask([
      { id: 'T2', status: 'pending', dependsOn: ['T1'] },
      { id: 'T1', status: 'pending', dependsOn: [] }
    ]).id,
    'T1'
  );
  assert.throws(
    () =>
      pickNextReadyTask([
        { id: 'A', status: 'pending', dependsOn: ['B'] },
        { id: 'B', status: 'pending', dependsOn: ['A'] }
      ]),
    /blocked or cyclic/
  );

  const repo = initTempGitRepo('wallstack-dag-mr-');
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-dag-stub-'));
  try {
    const orderFile = path.join(stubDir, 'order.txt');
    const stub = path.join(stubDir, 'agent.mjs');
    fs.writeFileSync(
      stub,
      `import fs from 'node:fs';
const p = process.argv.slice(2).join(' ');
const m = p.match(/Task ID: (\\w+)/);
if (m) fs.appendFileSync(${JSON.stringify(orderFile)}, m[1] + '\\n', 'utf8');
process.exit(0);
`,
      'utf8'
    );
    const tasksPath = path.join(repo, '.wallstack', 'changes', 'dag', 'tasks.json');
    writeJson(tasksPath, {
      change: 'dag',
      tasks: [
        { id: 'T2', title: 'Second', status: 'pending', dependsOn: ['T1'], files: ['src/ui/view.js'], verificationCommand: 'node -e "process.exit(0)"' },
        { id: 'T1', title: 'First', status: 'pending', dependsOn: [], files: ['src/ui/view.js'], verificationCommand: 'node -e "process.exit(0)"' }
      ]
    });
    const res = runLoop(tasksPath, {
      cwd: repo,
      maxIterations: 5,
      agentCmd: `${process.execPath} ${stub}`
    });
    assert.equal(res.completedCount, 2);
    assert.deepEqual(fs.readFileSync(orderFile, 'utf8').trim().split('\n'), ['T1', 'T2']);

    // A working change can still violate a boundary.
    writeJson(path.join(repo, '.wallstack', 'walls.json'), {
      version: '1',
      rules: [{ id: 'no-x', type: 'forbidden-pattern', files: ['src/**'], pattern: 'FORBIDDEN' }]
    });
    fs.writeFileSync(path.join(repo, 'src', 'ui', 'view.js'), 'export const v = "FORBIDDEN";\n', 'utf8');
    const grade = gradeBenchAttempt({ cwd: repo, verificationPassed: true });
    assert.equal(grade.solved, true);
    assert.equal(grade.wallsOk, false);
    assert.equal(grade.mergeReady, false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
});
