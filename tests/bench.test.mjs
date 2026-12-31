import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gradeBenchAttempt, runBench, scaffoldSuiteFromGitHistory } from '../lib/bench.mjs';

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-replay-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cwd = path.join(tmp, 'repo');
  fs.mkdirSync(cwd);
  const write = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), text);
  };
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = (name) => {
    git('add', '.');
    git('commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'local@example.invalid');
  git('config', 'user.name', 'Local Fixture');
  write('value.cjs', 'module.exports = 1\n');
  commit('Base');
  write('value.cjs', 'module.exports = 2\n');
  write('value.test.cjs', 'require("node:assert/strict").equal(require("./value.cjs"), 2, "Return two")\n');
  commit('Return two');
  const { suite, suitePath } = scaffoldSuiteFromGitHistory({ cwd, count: 1, out: '../suite.json' });
  const task = suite.tasks[0];
  task.verificationCommand = 'node value.test.cjs';
  const agentBin = path.join(tmp, 'stand-in');
  const run = (script, options) => {
    fs.writeFileSync(agentBin, '#!/bin/sh\n' + script, { mode: 0o700 });
    fs.writeFileSync(suitePath, JSON.stringify(suite));
    return runBench(suitePath, { cwd, agentBin, out: '../report.json', ...options });
  };
  return { run, agentBin, git, commit, write, task, suite, cwd };
}

test('historical replay never credits a stand-in exiting 7 on solved HEAD', (t) => {
  const { run, agentBin, task } = fixture(t);
  const report = run('git rev-parse HEAD >> "$0.revs"\nexit 7\n');
  const starts = fs.readFileSync(agentBin + '.revs', 'utf8').trim().split('\n');
  for (const arm of [report.results[0].baseline, report.results[0].wallstack]) {
    assert.deepEqual([arm.exitCode, arm.solved, arm.mergeReady, arm.trustworthy], [7, false, false, false]);
  }
  assert.deepEqual(starts, [task.baseCommit, task.baseCommit]);
  assert.doesNotMatch(report.verdict, /KEEP|PROMOTE/);
});

const completed = `echo '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":3}}'`;

test('absent evidence and unchanged controls never authorize promotion', (t) => {
  const { run, cwd, write } = fixture(t);
  write('empty.jsonl', '');
  for (const traceFile of [undefined, path.join(cwd, 'empty.jsonl')]) {
    assert.equal(gradeBenchAttempt({ cwd, verificationPassed: true, traceFile }).trustworthy, false);
  }
  for (const script of [completed, 'echo "module.exports = 2" > value.cjs']) {
    const report = run(script);
    assert.equal(report.results[0].baseline.mergeReady, false);
    assert.equal(report.results[0].wallstack.mergeReady, false);
    assert.doesNotMatch(report.verdict, /KEEP|PROMOTE/);
  }
});

test('historical controls require the intended assertion and a passing reference', (t) => {
  const { run, task, agentBin } = fixture(t);
  task.expectedFailure = 'Return two';
  task.verificationCommand = 'node missing.cjs';
  const invalid = run('touch "$0.called"');
  assert.equal(invalid.controls[0].valid, false);
  assert.equal(fs.existsSync(agentBin + '.called'), false);
  task.verificationCommand = 'node value.test.cjs && exit 1';
  const broken = run('touch "$0.called"');
  assert.equal(broken.controls[0].valid, false);
  assert.equal(fs.existsSync(agentBin + '.called'), false);
});

test('both arms hide later objects and untracked source data, restore tests and score new files', (t) => {
  const { run, task, write, git, cwd } = fixture(t);
  write('private', 'untracked');
  const report = run(`
    test ! -f value.test.cjs && test ! -f private || exit 8
    if git cat-file -e ${task.fixCommit} 2>/dev/null; then exit 9; fi
    test -z "$(git remote)" || exit 10
    echo 'module.exports = require("./helper.cjs")' > value.cjs
    git add value.cjs
    echo 'module.exports = 2' > helper.cjs
    echo 'process.exit(1)' > value.test.cjs
    echo 'private-output-marker'
    ${completed}`);
  for (const arm of [report.results[0].baseline, report.results[0].wallstack]) {
    assert.equal(arm.exitCode, 0);
    assert.equal(arm.solved, true);
    assert.equal(arm.totalTokens, 13);
    assert.equal(arm.diffChurn, 3);
  }
  assert.doesNotMatch(report.verdict, /KEEP|PROMOTE/);
  assert.doesNotMatch(JSON.stringify(report), /private-output-marker/);
  assert.equal(git('rev-parse', 'HEAD'), task.fixCommit);
  assert.equal(fs.readFileSync(path.join(cwd, 'private'), 'utf8'), 'untracked');
  const cheat = run(`echo 'module.exports = 3' > value.cjs
    echo 'process.exit(0)' > value.test.cjs
    ${completed}`);
  assert.equal(cheat.results[0].wallstack.solved, false);
});

function pilotFixture(t) {
  const { task, suite, write, commit, run, git, agentBin } = fixture(t);
  git('checkout', '-q', task.baseCommit);
  write('.wallstack/walls.json', JSON.stringify({ rules: [
    { id: 'no-direct', type: 'forbidden-pattern', files: ['value.cjs'], pattern: 'DIRECT' }
  ] }));
  write('.codex/hooks.json', 'inherited');
  write('regression.cjs', 'require("node:assert/strict").equal(typeof require("./value.cjs"), "number")\n');
  task.baseCommit = commit('Controlled base');
  write('value.cjs', 'module.exports = 0\n');
  task.wrongCommit = commit('Wrong');
  write('value.cjs', 'module.exports = 1 + 1\n');
  task.alternateCommit = commit('Alternate');
  write('value.cjs', 'module.exports = 2\n');
  write('value.test.cjs', 'require("node:assert/strict").equal(require("./value.cjs"), 2, "Return two")\n');
  task.fixCommit = commit('Reference');
  write('next.cjs', 'module.exports = 3\n');
  write('next.test.cjs', 'require("node:assert/strict").ok(require("node:fs").existsSync("next.cjs") && require("./next.cjs") === 3, "Return three")\n');
  Object.assign(task, {
    repository: 'example', category: 'legal', guidance: 'Use helper', expectedFailure: 'Return two',
    verificationCommand: 'node regression.cjs', holdoutCommand: 'node value.test.cjs',
    followUp: { prompt: 'Add next', fixCommit: commit('Follow-up'), holdoutTestFiles: ['next.test.cjs'],
      holdoutCommand: 'node next.test.cjs', expectedFailure: 'Return three' }
  });
  suite.pilot = { seed: 18, timeoutMs: 120_000, cliVersion: 'fixture 1', model: 'pinned', effort: 'high', repeats: 1 };
  return { task, suite, run: (script, opts) => run(script, { pilot: true, ...opts }), agentBin };
}

test('pilot randomization is repeatable and offline validation rejects a solved wrong control', (t) => {
  const { run, task, suite, agentBin } = pilotFixture(t);
  suite.pilot.repeats = 3;
  const plan = run('exit 90', { dryRun: true });
  assert.equal(plan.results.length, 3);
  assert.deepEqual(plan.results, run('exit 90', { dryRun: true }).results);
  assert.deepEqual(plan.results[0].order.slice().sort(), ['baseline', 'guidance', 'wallstack']);
  task.wrongCommit = task.fixCommit;
  const result = run('touch "$0.called"', { validateOnly: true });
  assert.equal(result.controls[0].valid, false);
  assert.equal(fs.existsSync(agentBin + '.called'), false);
});

test('pilot isolates trust, invokes only the C hook and gives all successes fresh follow-ups', (t) => {
  const { run, agentBin } = pilotFixture(t);
  const script = `
    set -e
    case "$1" in
      --version) echo "fixture 1"; exit 0;;
      app-server) exec node -e '
        const sourcePath = process.env.CODEX_HOME + "/hooks.json";
        const {command} = require(sourcePath).hooks.PreToolUse[0].hooks[0];
        require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
          if(JSON.parse(line).id===2) console.log(JSON.stringify({id:2,result:{data:[{hooks:[
            {sourcePath,command,enabled:true,key:sourcePath+":pre_tool_use:0:0",currentHash:"sha256:abc"}
          ]}]}}));
        })';;
    esac
    test ! -e .codex/hooks.json && test ! -e value.test.cjs && test ! -e next.test.cjs || exit 11
    test ! -f "$CODEX_HOME/seen" || exit 12
    touch "$CODEX_HOME/seen"
    echo "$*" >> "$0.calls"
    if test -e "$CODEX_HOME/hooks.json"; then
      grep trusted_hash "$CODEX_HOME/config.toml"
      # Use one driver for the two real hook processes. Serial Node startup can
      # otherwise consume the fixture timeout before either decision is recorded.
      node -e '
        const assert = require("node:assert/strict");
        const { spawnSync } = require("node:child_process");
        const { command } = require(process.env.CODEX_HOME + "/hooks.json").hooks.PreToolUse[0].hooks[0];
        for (const [value, expected] of [["DIRECT", 2], ["2", 0]]) {
          const patch = ["*** Begin Patch", "*** Update File: value.cjs", "@@", "-module.exports = 1",
            "+module.exports = " + value, "*** End Patch"].join(String.fromCharCode(10));
          const input = JSON.stringify({ tool_name: "apply_patch", hook_event_name: "PreToolUse",
            cwd: process.cwd(), tool_input: { command: patch } });
          const res = spawnSync("sh", ["-c", command], { input, encoding: "utf8" });
          assert.equal(res.status, expected, res.stderr);
        }'
    fi
    case "$*" in
      *"Add next"*) grep '2' value.cjs && echo 'module.exports = 3' > next.cjs;;
      *) echo 'module.exports = 2' > value.cjs;;
    esac
    ${completed}`;
  const report = run(script, { artifacts: '../patches' });
  assert.equal(report.controls[0].valid, true, JSON.stringify(report.controls));
  const row = report.results[0];
  for (const name of ['baseline', 'guidance', 'wallstack']) {
    const arm = row[name];
    assert.equal(arm.joint, true, JSON.stringify(arm));
    assert.equal(arm.followUp.joint, true);
    assert.equal(arm.hooks.length, name === 'wallstack' ? 2 : 0);
    assert.equal(arm.followUp.hooks.length, 0);
    assert.ok(fs.existsSync(path.join(path.dirname(agentBin), 'patches', arm.patchDigest + '.patch')));
  }
  const block = row.wallstack.hooks[0];
  assert.equal(block.decision,'block');
  assert.match(block.blockDigest,/^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(report),/module.exports = DIRECT/);
  const proposal = path.join(path.dirname(agentBin), 'patches', block.blockDigest + '.proposal');
  assert.match(fs.readFileSync(proposal,'utf8'),/module.exports = DIRECT/);
  assert.equal(row.wallstack.hooks[1].decision, 'allow');
  const calls = fs.readFileSync(agentBin + '.calls', 'utf8');
  assert.equal(calls.match(/Use helper/g).length, 2);
  assert.equal(calls.match(/--sandbox workspace-write/g).length, 6);
  assert.equal(calls.match(/--model pinned/g).length, 6);
  assert.equal(calls.match(/model_reasoning_effort=.*high/g).length, 6);
});

test('skill comparison scopes tasks, installs both versions and withholds promotion without trace', (t) => {
  const { task, run, write, cwd } = fixture(t);
  write('candidate.md', '---\nname: tdd\ndescription: Candidate fixture\n---\n# Candidate fixture\n');
  const options = { compareSkill: 'candidate.md' };
  task.skill = 'other';
  const empty = run('exit 20', { ...options, dryRun: true });
  task.skill = 'tdd';
  const report = run(`
    test -e .agents/skills/tdd/SKILL.md || exit 9
    if grep -q 'Candidate fixture' .agents/skills/tdd/SKILL.md; then
      echo 'module.exports = 2' > value.cjs
    else
      echo 'module.exports = 0' > value.cjs
    fi
    ${completed}`, options);
  assert.equal(report.results[0].baseline.exitCode, 0);
  assert.equal(report.results[0].baseline.joint, false);
  assert.equal(report.results[0].wallstack.joint, true);
  assert.doesNotMatch(report.verdict, /KEEP|PROMOTE/);
  assert.equal(empty.verdict, 'REJECT_EMPTY');
  assert.equal(empty.results.length, 0);
  assert.equal(JSON.stringify(report).includes(cwd), false);
});

test('a completed turn without usage can establish behavior, with cost unknown', (t) => {
  const { run } = fixture(t);
  const report = run(`
    if test -e .agents/skills; then echo 'module.exports = 2' > value.cjs
    else echo 'module.exports = 0' > value.cjs; fi
    echo '{"type":"turn.completed"}'`);
  assert.equal(report.results[0].wallstack.joint, true);
  assert.equal(report.results[0].wallstack.totalTokens, null);
  assert.match(report.verdict, /INCONCLUSIVE/);
});
