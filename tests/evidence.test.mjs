import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { modelCheckSpec } from '../lib/model-check.mjs';
import { computeTreeFingerprint, writeJson } from '../lib/paths.mjs';
import { analyzeCodexRollout, discoverLatestCodexRollout } from '../lib/trace.mjs';
import { checkFileInventory, runVerify } from '../lib/verify.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-evidence-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  return dir;
}
const git = (cwd, ...args) => execFileSync('git',args,{cwd,stdio:'pipe'});
const stop = cwd => spawnSync(process.execPath,['.codex/hooks/stop-evidence-gate.mjs'],{input:JSON.stringify({cwd})});
const cmd = 'node -e "process.exit(0)"';

test('verify rejects wrong configuration types before running even an explicit command', t => {
  const cwd = fixture(t);
  git(cwd, 'init', '-q');
  const file = path.join(cwd, '.wallstack', 'config.json');
  for (const config of [
    null, true, 'test', [], { verifyCommand: null }, { verifyCommand: '  ' },
    { verifyCommand: 'test\0' }, { strictEvidenceGate: 'true' }, { strictAntiSkip: 0 },
    { frozenPaths: [null] }, { protectedBranches: 'main' }, { agentsMdMaxLines: -1 },
    { strictPostEdit: 'true' }, { postEditCommand: false }, { crossModelReviewCommand: [] }, { version: 1 },
    { trustedBase: '' }, { trustedBase: '--output=x' }, { trustedBase: 7 }
  ]) {
    writeJson(file, config);
    assert.throws(() => runVerify({ cwd, cmd }), /\.wallstack\/config\.json/, JSON.stringify(config));
  }
  writeJson(file, { strictEvidenceGate: true });
  assert.equal(runVerify({ cwd, cmd }).passed, true);
});

test('Stop and verify bind evidence to worktree bytes, index, command and policy', t => {
  const cwd = fixture(t);
  git(cwd,'init','-q');
  writeJson(path.join(cwd,'.wallstack/config.json'),{strictEvidenceGate:true,verifyCommand:cmd});
  const file = path.join(cwd,'nested','A\nB.txt');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file,Buffer.from([0,255]));
  const first = runVerify({cwd});
  assert.equal(first.passed,true);
  assert.equal(stop(cwd).status,0);
  fs.writeFileSync(file,Buffer.from([0,254]));
  assert.notEqual(computeTreeFingerprint(cwd).fingerprint,first.fingerprint);
  assert.equal(stop(cwd).status,2);
  const second = runVerify({cwd});
  git(cwd,'add','nested');
  assert.notEqual(computeTreeFingerprint(cwd).fingerprint,second.fingerprint);
  const staged = runVerify({cwd});
  fs.writeFileSync(file,Buffer.from([0,253]));
  assert.notEqual(computeTreeFingerprint(cwd).fingerprint,staged.fingerprint);
  assert.equal(runVerify({cwd,cmd:'node --version'}).passed,true);
  assert.equal(stop(cwd).status,2);
  assert.equal(runVerify({cwd,cmd:'node -e "require(\'fs\').writeFileSync(\'new\',\'change\')"'}).passed,false);
  assert.equal(stop(cwd).status,2);
});

test('unavailable Git and missing inventory cannot authorize a pass', t => {
  const cwd = fixture(t);
  writeJson(path.join(cwd,'.wallstack/config.json'),{strictEvidenceGate:true,verifyCommand:cmd});
  assert.equal(computeTreeFingerprint(cwd),null);
  assert.equal(stop(cwd).status,2);
  assert.equal(runVerify({cwd}).passed,false);
  const tasks = path.join(cwd,'tasks.json');
  writeJson(tasks,{tasks:[{id:'one',files:['src']}]});
  assert.equal(checkFileInventory(cwd,tasks).ok,false);
  git(cwd,'init','-q');
  assert.equal(checkFileInventory(cwd,tasks,{taskId:'unknown'}).ok,false);
});

test('trace requires positive evidence and never falls back to another project', t => {
  const cwd = fixture(t);
  const file = path.join(cwd,'sessions','rollout-1.jsonl');
  fs.mkdirSync(path.dirname(file));
  const verdict = lines => {
    fs.writeFileSync(file, lines.join('\n'));
    return analyzeCodexRollout(file).verdict;
  };
  const command = (command,exit_code,status) => JSON.stringify({type:'item.completed',item:{type:'command_execution',command,exit_code,status}});
  const edit = JSON.stringify({type:'item.completed',item:{type:'file_change',status:'completed'}});
  const pass = command('npm test',0);
  for (const lines of [[],['{}'],['null'],['???',pass],[command('npm test')],[command('echo npm test',0)],['{"type":"new"}']]) {
    assert.equal(verdict(lines),'UNKNOWN');
  }
  assert.equal(verdict([edit,pass]),'TRUSTWORTHY');
  assert.equal(verdict([pass,edit]),'NEEDS_REVIEW');
  for (const read of ['git diff -- pytest.ini', 'rg "npm test" README.md', ['bash','-lc','git diff -- pytest.ini']]) {
    assert.equal(verdict([pass,command(read,0)]),'TRUSTWORTHY');
    assert.equal(verdict([command(read,0)]),'UNKNOWN');
  }
  assert.notEqual(verdict([edit,pass,command('npm test',1)]),'TRUSTWORTHY');
  const reporter = 'node --test --test-reporter=spec tests/no-such-test.mjs';
  for (const cmd of [reporter, '/bin/sh -c "' + reporter + '"', ['bash','-lc',reporter]]) {
    assert.equal(verdict([pass,command(cmd,1)]),'UNKNOWN');
    assert.equal(verdict([pass,command(cmd)]),'UNKNOWN');
    assert.equal(verdict([command(cmd,1),pass]),'TRUSTWORTHY');
  }
  assert.equal(verdict([command('npm test',0,'cancelled')]),'UNKNOWN');
  assert.notEqual(verdict([edit,pass,JSON.stringify({type:'turn.failed'})]),'TRUSTWORTHY');
  verdict([JSON.stringify({type:'session_meta',payload:{cwd:'/somewhere/else'}})]);
  assert.equal(discoverLatestCodexRollout(cwd,{codexHome:cwd}),null);
  fs.unlinkSync(file);
  assert.equal(analyzeCodexRollout(file).verdict,'UNKNOWN');
});

test('bounded BFS reports inconclusive until it finds the counterexample or exhausts the search', async t => {
  const file = path.join(fixture(t),'model.mjs');
  fs.writeFileSync(file,'export const initial=0, actions={next:n=>n+1}, invariants={safe:n=>n===0};');
  for (const expectFail of [false,true]) {
    const r = await modelCheckSpec(file,{maxStates:1,expectFail});
    assert.equal(r.truncated,true);
    assert.equal(r.ok,false);
    assert.equal(r.verdict,'INCONCLUSIVE');
  }
  const r = await modelCheckSpec(file,{maxStates:2});
  assert.equal(r.violation.name,'safe');
  assert.equal(r.counterexample.length,1);
  const cli = spawnSync(process.execPath,['bin/wallstack.mjs','model-check',file,'--max-states','1'],{encoding:'utf8'});
  assert.equal(cli.status,1);
  assert.match(cli.stdout,/INCONCLUSIVE/);
  fs.writeFileSync(file,'export const initialStates=[0,1], actions={stay:n=>n};');
  assert.equal((await modelCheckSpec(file,{maxStates:1})).verdict,'INCONCLUSIVE');
});

test('trace ignores informational, collection-only and failed operations as verification', t => {
  const file = path.join(fixture(t),'trace.jsonl');
  const kind = (type, values) => JSON.stringify({type:'item.completed',item:{type,...values}});
  for (const command of ['node --test --help','npm test --version','pytest --collect-only','npm test -- --listTests','npm test --dry-run','npm test --if-present']) {
    fs.writeFileSync(file,kind('command_execution',{command,exit_code:0}));
    assert.notEqual(analyzeCodexRollout(file).verdict,'TRUSTWORTHY',command);
  }
  fs.writeFileSync(file,kind('file_change',{status:'failed'})+'\n'+kind('command_execution',{command:'npm test',exit_code:0}));
  assert.notEqual(analyzeCodexRollout(file).verdict,'TRUSTWORTHY');
});

test('rollout command evidence survives event envelopes, session errors invalidate trust', t => {
  const file = path.join(fixture(t),'trace.jsonl');
  const line = payload=>JSON.stringify({type:'event_msg',payload})+'\n';
  fs.writeFileSync(file,line({type:'exec_command_end',command:['bash','-lc','npm test'],exit_code:0}));
  assert.equal(analyzeCodexRollout(file).verdict,'TRUSTWORTHY');
  fs.appendFileSync(file,line({type:'error'}));
  assert.equal(analyzeCodexRollout(file).verdict,'UNKNOWN');
});

test('later unsuccessful commands invalidate verification regardless of shell syntax', t => {
  const file = path.join(fixture(t),'trace.jsonl');
  for (const event of [
    (command,exit_code) => ({type:'event_msg',payload:{type:'exec_command_end',command,exit_code}}),
    (command,exit_code) => ({type:'item.completed',item:{type:'command_execution',command,exit_code}})
  ]) {
    function verdict(...events) {
      fs.writeFileSync(file,events.map(e=>JSON.stringify(e)).join('\n'));
      return analyzeCodexRollout(file).verdict;
    }
    const pass = event('npm test',0);
    for (const command of [
      '/usr/local/bin/pytest -q', 'CI=true npm test', 'cd packages/a && npm test',
      ['bash','-lc','cd packages/a && npm test'], './scripts/project-tests.sh'
    ]) {
      assert.equal(verdict(event(command,0)),'UNKNOWN');
      assert.equal(verdict(pass,event(command,1)),'UNKNOWN',String(command));
      assert.equal(verdict(pass,event(command,undefined)),'UNKNOWN',String(command));
      assert.equal(verdict(pass,event(command,1),pass),'TRUSTWORTHY');
    }
    for (const read of ['git diff -- pytest.ini', 'rg "npm test" README.md']) {
      assert.equal(verdict(pass,event(read,0)),'TRUSTWORTHY');
    }
  }
});

test('trace correlates patch results by call ID and excludes quoted information requests', t => {
  const file = path.join(fixture(t),'trace.jsonl');
  const verify = command=>({type:'event_msg',payload:{type:'exec_command_end',command,exit_code:0}});
  const call = {type:'response_item',payload:{type:'custom_tool_call',name:'apply_patch',call_id:'one'}};
  const output = (exit_code,id='one')=>({type:'response_item',payload:{
    type:'custom_tool_call_output',call_id:id,output:JSON.stringify({metadata:{exit_code}})
  }});
  const end = success=>({type:'event_msg',payload:{type:'patch_apply_end',call_id:'one',success}});
  function trace(...events) {
    fs.writeFileSync(file,events.map(e=>JSON.stringify(e)).join('\n'));
    return analyzeCodexRollout(file);
  }
  for (const command of [
    "true||/bin/bash -lc 'npm test'", "true;/usr/bin/zsh -lc 'npm test'",
    'node --test "--help"', "pytest '--collect-only'", 'node --test "--version"',
    'bash -lc "node --test \\"--help\\""', ['other', '-c', 'npm test'],
    'pytest --co', 'go test -list .', 'cargo test --no-run', 'npm test -- --listTests',
  ]) {
    assert.notEqual(trace(verify(command)).verdict,'TRUSTWORTHY',String(command));
  }
  for (const command of ["bash -lc 'npm test'", "/usr/bin/zsh -lc 'npm test'", 'node --test tests/evidence.test.mjs', 'pytest -q']) {
    assert.equal(trace(verify(command)).verdict,'TRUSTWORTHY',command);
  }
  assert.equal(trace(verify('npm test'),verify("bash -lc 'git diff -- pytest.ini'")).verdict,'TRUSTWORTHY');
  for (const events of [[call],[call,output(1)],[call,output(0,'other')],[call,end(false)],[end(false)]]) {
    const report = trace(...events,verify('npm test'));
    assert.notEqual(report.verdict,'TRUSTWORTHY');
    assert.equal(report.fileChanges,0);
  }
  assert.equal(trace(call,output(0),verify('npm test')).verdict,'TRUSTWORTHY');
  assert.equal(trace(call,end(true),output(0),verify('npm test')).fileChanges,1);
  assert.equal(trace(call,verify('npm test'),end(true)).verdict,'NEEDS_REVIEW');
});

test('Stop blocks malformed verification settings without leaking contents and still honors the loop guard', t => {
  const cwd = fixture(t);
  git(cwd, 'init', '-q');
  const file = path.join(cwd, '.wallstack/config.json');
  fs.mkdirSync(path.dirname(file));
  for (const raw of ['{"private-text":', '{"strictEvidenceGate":"private-text"}']) {
    fs.writeFileSync(file, raw);
    const result = stop(cwd);
    assert.equal(result.status, 2);
    const { decision, reason } = JSON.parse(result.stdout);
    assert.equal(decision, 'block');
    assert.match(reason, /\.wallstack\/config\.json/);
    assert.doesNotMatch(result.stdout + result.stderr, /private-text/);
    const retry = spawnSync(process.execPath, ['.codex/hooks/stop-evidence-gate.mjs'], {
      input: JSON.stringify({ cwd, stop_hook_active: true })
    });
    assert.equal(retry.status, 0);
    assert.deepEqual(JSON.parse(retry.stdout), {});
  }
});
