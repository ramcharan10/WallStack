import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT, readJsonSafe, writeJson } from '../lib/paths.mjs';
import { parseToml } from '../lib/toml.mjs';
import { summarizePrState } from '../lib/watch-pr.mjs';

const CLI = path.join(PACKAGE_ROOT, 'bin', 'wallstack.mjs');

function runCli(args, cwd = PACKAGE_ROOT) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8'
  });
}

function initTempGitRepo(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@wallstack.local'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'WallStack Test'], { cwd: dir, stdio: 'ignore' });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'allowed.js'), 'export const v = 1;\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'score.txt'), '10\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

test('CLI --version, --help, status, and validate commands succeed', () => {
  const ver = runCli(['--version']);
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), readJsonSafe(path.join(PACKAGE_ROOT, 'package.json')).version);

  const walls = runCli(['walls']);
  assert.equal(walls.status, 0, walls.stdout + walls.stderr);
  assert.match(walls.stdout, /WallStack Walls — PASS/);

  const garden = runCli(['garden', '--strict']);
  assert.equal(garden.status, 0, garden.stdout + garden.stderr);
  assert.match(garden.stdout, /Entropy Score: 0\/100/);

  const blast = runCli(['blast-radius']);
  assert.equal(blast.status, 0, blast.stdout + blast.stderr);
  assert.match(blast.stdout, /WallStack Blast Radius/);

  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Core Commands:/);
  assert.match(help.stdout, /wallstack --help --all/);

  const helpAll = runCli(['--help', '--all']);
  assert.equal(helpAll.status, 0);
  assert.match(helpAll.stdout, /watch-pr/);
  assert.match(helpAll.stdout, /worktree/);

  const status = runCli(['status', '--json', PACKAGE_ROOT]);
  assert.equal(status.status, 0, status.stderr);
  const parsedStatus = JSON.parse(status.stdout);
  assert.equal(parsedStatus.agentsMd.status, 'pass');

  const val = runCli(['validate']);
  assert.equal(val.status, 0, val.stderr || val.stdout);
  assert.match(val.stdout, /WallStack Validate — PASS/);
});

test('CLI Codex-only init preserves existing AGENTS.md unless --force, configures [features].hooks, avoids repo clutter, and passes doctor', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-cli-init-'));
  try {
    fs.writeFileSync(path.join(tmp, 'AGENTS.md'), '# Custom User Rules\n- Run `npm test`\n', 'utf8');

    const res1 = runCli(['init', tmp]);
    assert.equal(res1.status, 0, res1.stderr);
    assert.ok(fs.existsSync(path.join(tmp, '.agents', 'skills', 'arena', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(tmp, '.agents', 'skills', 'arena', 'agents', 'openai.yaml')));
    assert.ok(fs.existsSync(path.join(tmp, '.codex', 'agents', 'security-auditor.toml')));
    assert.equal(fs.existsSync(path.join(tmp, '.codex', 'hooks', 'guard-patch.mjs')), false, 'default CLI mode does not copy hook scripts');
    assert.equal(fs.existsSync(path.join(tmp, 'playbooks')), false, 'init must not pollute repo root with playbooks/');
    assert.equal(fs.existsSync(path.join(tmp, 'docs')), false, 'init must not pollute repo root with docs/');
    assert.ok(fs.existsSync(path.join(tmp, '.codex', 'hooks.json')));
    assert.ok(fs.existsSync(path.join(tmp, '.codex', 'config.toml')));
    assert.ok(fs.existsSync(path.join(tmp, '.wallstack', 'walls.json')));
    const configEntries = fs.readdirSync(tmp).filter(name => name.startsWith('.') && !name.startsWith('._')).sort();
    assert.deepEqual(configEntries, ['.agents', '.codex', '.wallstack'], 'init must only create project configuration for WallStack and Codex');

    const cfgToml = parseToml(fs.readFileSync(path.join(tmp, '.codex', 'config.toml'), 'utf8'));
    assert.equal(cfgToml.features?.hooks, true);
    assert.equal(cfgToml.features?.plugin_hooks, true);

    assert.match(fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8'), /Custom User Rules/);

    const res2 = runCli(['init', '--force', '--copy-hooks', '--with-workflow', tmp]);
    assert.equal(res2.status, 0, res2.stderr);
    assert.ok(fs.existsSync(path.join(tmp, '.codex', 'hooks', 'guard-patch.mjs')));
    assert.ok(fs.existsSync(path.join(tmp, 'WORKFLOW.md')));
    assert.match(fs.readFileSync(path.join(tmp, 'AGENTS.md'), 'utf8'), /WallStack Budget/);

    const doc = runCli(['doctor', tmp]);
    assert.equal(doc.status, 0, doc.stdout + doc.stderr);
    assert.match(doc.stdout, /Doctor check passed/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI verify never runs npm test or stamps evidence for invalid configuration', (t) => {
  const repo = initTempGitRepo('wallstack-cli-config-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const sentinel = path.join(repo, '.git', 'ran');
  writeJson(path.join(repo, 'package.json'), {
    scripts: { test: `node -e "require('fs').writeFileSync('.git/ran', 'yes')"` }
  });
  const config = path.join(repo, '.wallstack', 'config.json');
  fs.mkdirSync(path.dirname(config));
  fs.writeFileSync(config, '{');
  const invalid = runCli(['verify'], repo);
  assert.equal(fs.existsSync(sentinel), false, 'ran npm test with malformed config');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /\.wallstack\/config\.json.*JSON/);
  assert.equal(runCli(['verify', '--cmd', 'npm test'], repo).status, 1);
  assert.equal(fs.existsSync(sentinel), false);
  assert.equal(fs.existsSync(path.join(repo, '.wallstack', '.last-verified')), false);

  fs.unlinkSync(config);
  const valid = runCli(['verify'], repo);
  assert.equal(valid.status, 0, valid.stderr || valid.stdout);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'yes');
});

test('CLI doctor, status and verify report configuration errors consistently', (t) => {
  const repo = initTempGitRepo('wallstack-cli-invalid-');
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const config = path.join(repo, '.wallstack', 'config.json');
  fs.mkdirSync(path.dirname(config));
  for (const source of ['{', '[]', '{"verifyCommand":false}']) {
    fs.writeFileSync(config, source);
    for (const command of ['doctor', 'status', 'verify']) {
      const result = runCli([command], repo);
      assert.equal(result.status, 1, `${command} accepted ${source}`);
      assert.match(result.stdout + result.stderr, /\.wallstack\/config\.json/);
      if (source.includes('verifyCommand')) assert.match(result.stdout + result.stderr, /verifyCommand/);
    }
  }
});

test('CLI status recognizes unborn branches and distinguishes command mismatch from file edits', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-cli-fresh-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-b', 'first'], { cwd: repo, stdio: 'ignore' });
  assert.match(runCli(['status'], repo).stdout, /first @ unborn/);
  writeJson(path.join(repo, '.wallstack', 'config.json'), { verifyCommand: 'node --version' });
  assert.equal(runCli(['verify', '--cmd', 'git --version'], repo).status, 0);
  const mismatch = runCli(['status'], repo).stdout;
  assert.match(mismatch, /command mismatch.*node --version/);
  assert.doesNotMatch(mismatch, /edits occurred/);
  const { verification } = JSON.parse(runCli(['status', '--json'], repo).stdout);
  assert.equal(verification.fresh, false);
  assert.equal(verification.expectedCommand, 'node --version');
  assert.equal(verification.command, 'git --version');
  assert.equal(runCli(['verify'], repo).status, 0);
  assert.match(runCli(['status'], repo).stdout, /PASS \(fresh\)/);
  fs.writeFileSync(path.join(repo, 'file'), 'new');
  assert.match(runCli(['status'], repo).stdout, /edits occurred/);
});

test('CLI delta init, list, and archive enforce task completion unless --force', () => {
  const repo = initTempGitRepo('wallstack-cli-delta-');
  try {
    const initRes = runCli(['delta', 'init', 'rate-limit'], repo);
    assert.equal(initRes.status, 0, initRes.stderr);
    const tasksPath = path.join(repo, '.wallstack', 'changes', 'rate-limit', 'tasks.json');
    assert.ok(fs.existsSync(tasksPath));

    const listRes = runCli(['delta', 'list', '--json'], repo);
    assert.equal(listRes.status, 0, listRes.stderr);
    const listed = JSON.parse(listRes.stdout);
    assert.equal(listed.active.length, 1);
    assert.equal(listed.active[0].slug, 'rate-limit');

    // Archiving while pending refuses without --force
    const blockedArchive = runCli(['delta', 'archive', 'rate-limit'], repo);
    assert.equal(blockedArchive.status, 1);
    assert.match(blockedArchive.stderr, /pending task/);

    // Mark task done and archive cleanly
    const data = readJsonSafe(tasksPath);
    data.tasks[0].status = 'done';
    writeJson(tasksPath, data);

    const okArchive = runCli(['delta', 'archive', 'rate-limit'], repo);
    assert.equal(okArchive.status, 0, okArchive.stderr);
    assert.equal(fs.existsSync(path.join(repo, '.wallstack', 'changes', 'rate-limit')), false);

    const afterList = JSON.parse(runCli(['delta', 'list', '--json'], repo).stdout);
    assert.equal(afterList.active.length, 0);
    assert.equal(afterList.archived.length, 1);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('CLI worktree create, list, audit, and prune work in a real Git repo', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-wt-parent-'));
  const repo = path.join(parent, 'sample-repo');
  try {
    fs.mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@wallstack.local'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'WallStack Test'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'README.md'), '# test\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

    const createRes = runCli(['worktree', 'create', 'billing'], repo);
    assert.equal(createRes.status, 0, createRes.stdout + createRes.stderr);
    const wtPath = path.join(parent, 'sample-repo-billing');
    assert.ok(fs.existsSync(wtPath));

    const listRes = runCli(['worktree', 'list', '--json'], repo);
    assert.equal(listRes.status, 0, listRes.stderr);
    const wts = JSON.parse(listRes.stdout);
    assert.equal(wts.length, 2);

    // Since feat/billing points at main (already merged) and is clean, audit flags merged-clean
    const auditRes = runCli(['worktree', 'audit', '--json'], repo);
    assert.equal(auditRes.status, 0, auditRes.stderr);
    const audit = JSON.parse(auditRes.stdout);
    assert.ok(audit.findings.some((f) => f.type === 'merged-clean'));

    const pruneRes = runCli(['worktree', 'prune'], repo);
    assert.equal(pruneRes.status, 0, pruneRes.stderr);
    assert.match(pruneRes.stdout, /Pruned 1 clean merged worktree/);
    assert.equal(fs.existsSync(wtPath), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('watch-pr summarizePrState classifies READY_TO_MERGE, FIX_CI, ADDRESS_REVIEWS, WAIT_CI, and RESOLVE_CONFLICT', () => {
  const base = {
    number: 42,
    title: 'feat: codex hooks',
    state: 'OPEN',
    mergeable: 'MERGEABLE',
    reviewDecision: 'APPROVED',
    statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    comments: [],
    reviews: []
  };
  assert.equal(summarizePrState(base).nextAction, 'READY_TO_MERGE');
  assert.equal(
    summarizePrState({ ...base, mergeable: 'CONFLICTING' }).nextAction,
    'RESOLVE_CONFLICT'
  );
  assert.equal(
    summarizePrState({
      ...base,
      statusCheckRollup: [{ name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }]
    }).nextAction,
    'FIX_CI'
  );
  assert.equal(
    summarizePrState({ ...base, reviewDecision: 'CHANGES_REQUESTED' }).nextAction,
    'ADDRESS_REVIEWS'
  );
  assert.equal(
    summarizePrState({
      ...base,
      statusCheckRollup: [{ name: 'build', status: 'IN_PROGRESS', conclusion: '' }]
    }).nextAction,
    'WAIT_CI'
  );
});

test('CLI freeze/unfreeze, verify --tasks, hillclimbing loop, and bench --compare-skill work end-to-end', () => {
  const repo = initTempGitRepo('wallstack-cli-e2e-');
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-stub-'));
  try {
    // Freeze lifecycle
    assert.equal(runCli(['freeze', 'src/core'], repo).status, 0);
    assert.match(runCli(['freeze', '--status'], repo).stdout, /Freeze ACTIVE/);
    assert.equal(runCli(['unfreeze'], repo).status, 0);

    // Deterministic file-inventory verification
    const scopedTasks = path.join(repo, '.wallstack', 'changes', 'scoped', 'tasks.json');
    writeJson(scopedTasks, {
      change: 'scoped',
      tasks: [{ id: 'T1', title: 'Edit allowed', status: 'pending', files: ['src/allowed.js'] }]
    });
    fs.writeFileSync(path.join(repo, 'src', 'allowed.js'), 'export const v = 2;\n', 'utf8');
    assert.equal(
      runCli(['verify', '--cmd', 'node -e "process.exit(0)"', '--tasks', scopedTasks, repo], repo).status,
      0
    );
    fs.writeFileSync(path.join(repo, 'src', 'stray.js'), 'export const leak = 1;\n', 'utf8');
    assert.equal(
      runCli(['verify', '--cmd', 'node -e "process.exit(0)"', '--tasks', scopedTasks, repo], repo).status,
      1
    );
    fs.rmSync(path.join(repo, 'src', 'stray.js'));
    execFileSync('git', ['checkout', '--', '.'], { cwd: repo, stdio: 'ignore' });

    // Hillclimbing loop with real git commit on win and revert on regression
    const stubScript = path.join(stubDir, 'stub-agent.mjs');
    fs.writeFileSync(
      stubScript,
      `import fs from 'node:fs';
const prompt = process.argv.slice(2).join(' ');
if (prompt.includes('Task ID: T1')) fs.writeFileSync('score.txt', '25\\n', 'utf8');
else if (prompt.includes('Task ID: T2')) fs.writeFileSync('score.txt', '5\\n', 'utf8');
process.exit(0);
`,
      'utf8'
    );
    const perfTasks = path.join(repo, '.wallstack', 'changes', 'perf', 'tasks.json');
    writeJson(perfTasks, {
      change: 'perf',
      tasks: [
        { id: 'T1', title: 'Win', status: 'pending', files: ['score.txt'], verificationCommand: 'node -e "process.exit(0)"' },
        { id: 'T2', title: 'Regress', status: 'pending', files: ['score.txt'], verificationCommand: 'node -e "process.exit(0)"' }
      ]
    });
    const loopRes = runCli(
      [
        'loop',
        perfTasks,
        '--max-iterations',
        '5',
        '--max-consecutive-failures',
        '1',
        '--metric-cmd',
        'node -e "console.log(require(\'fs\').readFileSync(\'score.txt\',\'utf8\').trim())"',
        '--metric-goal',
        'higher',
        '--revert-on-regress',
        '--agent-cmd',
        `${process.execPath} ${stubScript}`
      ],
      repo
    );
    assert.equal(loopRes.status, 1);
    assert.equal(fs.readFileSync(path.join(repo, 'score.txt'), 'utf8').trim(), '25');
    const ledger = fs.readFileSync(path.join(repo, '.wallstack', 'loop-logs', 'ledger.md'), 'utf8');
    assert.match(ledger, /\| 1 \| T1 \| PASS \| n\/a \| PASS \| n\/a \| 25 \| KEEP \|/);
    assert.match(ledger, /\| 2 \| T2 \| PASS \| n\/a \| PASS \| n\/a \| 5 \| REVERTED \|/);

    // bench --compare-skill budget gate (<=160 lines)
    const suitePath = path.join(PACKAGE_ROOT, 'evals', 'tasks.sample.json');
    const goodSkill = path.join(stubDir, 'good-SKILL.md');
    fs.writeFileSync(goodSkill, '---\nname: tdd\ndescription: Concise candidate TDD skill.\n---\n# TDD\n', 'utf8');
    assert.equal(runCli(['bench', '--dry-run', '--compare-skill', goodSkill, suitePath], stubDir).status, 0);

    const badSkill = path.join(stubDir, 'bad-SKILL.md');
    fs.writeFileSync(
      badSkill,
      `---\nname: tdd\ndescription: Oversized candidate.\n---\n${Array.from({ length: 170 }, (_, i) => `L${i}`).join('\n')}\n`,
      'utf8'
    );
    const rej = runCli(['bench', '--dry-run', '--compare-skill', badSkill, suitePath], stubDir);
    assert.equal(rej.status, 1);
    assert.match(rej.stdout, /REJECT_BUDGET/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
});

test('installer appends WallStack hooks after existing user hooks to preserve Codex 0.170 trust indices', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-cli-hook-merge-'));
  try {
    const codexDir = path.join(tmp, '.codex');
    fs.mkdirSync(codexDir, { recursive: true });
    const userHooks = {
      hooks: {
        SessionStart: [
          {
            hooks: [{ type: 'command', command: 'echo user-first', timeout: 5 }]
          }
        ]
      }
    };
    fs.writeFileSync(path.join(codexDir, 'hooks.json'), JSON.stringify(userHooks, null, 2), 'utf8');

    const res = runCli(['init', tmp]);
    assert.equal(res.status, 0, res.stderr);
    const merged = JSON.parse(fs.readFileSync(path.join(codexDir, 'hooks.json'), 'utf8'));
    assert.equal(merged.hooks.SessionStart[0].hooks[0].command, 'echo user-first');
    assert.equal(merged.hooks.SessionStart[1].hooks[0].command, 'wallstack hook session-context');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('loop --holdout-cmd reverts reward hacks without leaking holdout command or advancing bestMetric', () => {
  const repo = initTempGitRepo('wallstack-cli-holdout-');
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-holdout-stub-'));
  try {
    const stubScript = path.join(stubDir, 'hack-agent.mjs');
    const seenPromptPath = path.join(stubDir, 'seen-prompt.txt');
    fs.writeFileSync(
      stubScript,
      `import fs from 'node:fs';
const prompt = process.argv.slice(2).join(' ');
fs.writeFileSync(${JSON.stringify(seenPromptPath)}, prompt, 'utf8');
fs.writeFileSync('score.txt', '99\\n', 'utf8');
fs.writeFileSync('src/allowed.js', 'export const v = -999;\\n', 'utf8');
process.exit(0);
`,
      'utf8'
    );
    const tasksPath = path.join(repo, '.wallstack', 'changes', 'hack', 'tasks.json');
    writeJson(tasksPath, {
      change: 'hack',
      tasks: [
        {
          id: 'H1',
          title: 'Optimize score honestly',
          status: 'pending',
          files: ['score.txt', 'src/allowed.js'],
          verificationCommand: 'node -e "process.exit(0)"'
        }
      ]
    });
    const secretHoldoutCmd = 'node -e "process.exit(require(\'fs\').readFileSync(\'src/allowed.js\',\'utf8\').includes(\'-999\')?1:0)"';
    const res = runCli(
      [
        'loop',
        tasksPath,
        '--max-iterations',
        '1',
        '--max-consecutive-failures',
        '1',
        '--metric-cmd',
        'node -e "console.log(require(\'fs\').readFileSync(\'score.txt\',\'utf8\').trim())"',
        '--metric-goal',
        'higher',
        '--holdout-cmd',
        secretHoldoutCmd,
        '--revert-on-regress',
        '--agent-cmd',
        `${process.execPath} ${stubScript}`
      ],
      repo
    );
    assert.equal(res.status, 1);
    assert.equal(fs.readFileSync(seenPromptPath, 'utf8').includes('-999'), false, 'holdoutCmd must never leak into worker prompt');
    assert.equal(fs.readFileSync(path.join(repo, 'score.txt'), 'utf8').trim(), '10');
    assert.match(fs.readFileSync(path.join(repo, 'src', 'allowed.js'), 'utf8'), /v = 1/);
    const ledger = fs.readFileSync(path.join(repo, '.wallstack', 'loop-logs', 'ledger.md'), 'utf8');
    assert.match(ledger, /\| 1 \| H1 \| PASS \| n\/a \| PASS \| FAIL \| 99 \| REVERTED_REWARD_HACK \|/);
    const iterLog = readJsonSafe(path.join(repo, '.wallstack', 'loop-logs', 'iter-01-H1.json'));
    assert.equal(iterLog.holdoutOk, false);
    assert.equal(iterLog.decision, 'REVERTED_REWARD_HACK');
    const updatedTasks = readJsonSafe(tasksPath);
    assert.notEqual(updatedTasks.tasks[0].status, 'done');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(stubDir, { recursive: true, force: true });
  }
});

test('bench --from-pr scaffolds a historical evaluation suite with separated holdoutTestFiles', () => {
  const repo = initTempGitRepo('wallstack-cli-from-pr-');
  try {
    fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'allowed.js'), 'export const v = 2;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'tests', 'allowed.test.js'), 'console.log("ok");\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'fix: bump v to 2'], { cwd: repo, stdio: 'ignore' });

    fs.writeFileSync(path.join(repo, 'src', 'allowed.js'), 'export const v = 3;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'fix: bump v to 3'], { cwd: repo, stdio: 'ignore' });

    const outPath = path.join(repo, '.wallstack', 'evals', 'suite.json');
    const res = runCli(['bench', '--from-pr', '2', '--out', outPath, repo], repo);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const suite = readJsonSafe(outPath);
    assert.equal(suite.generatedFromGit, true);
    assert.deepEqual(suite.rubric, ['solved', 'merge-ready', 'trustworthy']);
    assert.equal(suite.tasks.length, 2);
    assert.equal(suite.tasks[0].prompt, 'fix: bump v to 3');
    assert.ok(suite.tasks[0].baseCommit && suite.tasks[0].fixCommit);
    assert.deepEqual(suite.tasks[1].holdoutTestFiles, ['tests/allowed.test.js']);
    assert.deepEqual(suite.tasks[1].changedFiles, ['src/allowed.js']);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('installer skips macOS AppleDouble (._*) sidecars and doctor ignores them', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-cli-appledouble-'));
  try {
    assert.equal(runCli(['init', tmp]).status, 0);
    const agentsDir = path.join(tmp, '.codex', 'agents');
    assert.equal(fs.readdirSync(agentsDir).some((f) => f.startsWith('._')), false);
    fs.writeFileSync(path.join(agentsDir, '._evaluator.toml'), 'binary-garbage', 'utf8');
    assert.equal(runCli(['doctor', tmp]).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
