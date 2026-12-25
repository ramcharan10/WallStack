import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runLoop } from '../lib/loop.mjs';
import { runBlastRadius } from '../lib/blast-radius.mjs';
import { initArena, scoreArena, cleanupArena } from '../lib/arena.mjs';
import { writeJson } from '../lib/paths.mjs';

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-attempt-'));
  t.after(() => fs.rmSync(tmp, {recursive:true,force:true}));
  const cwd = path.join(tmp,'project');
  fs.mkdirSync(cwd);
  const git = (...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:'pipe'}).trimEnd();
  git('init','-q');
  git('config','user.email','test@example.invalid');
  git('config','user.name','Test');
  const write = (file,data) => fs.writeFileSync(path.join(cwd,file),data);
  const read = file => fs.readFileSync(path.join(cwd,file),'utf8');
  write('change.js','before');
  write('mine','original');
  git('add','.');
  git('commit','-qm','before');
  write('mine','staged');
  git('add','mine');
  write('mine','unstaged');
  write('untouched','untracked');
  const tasks = path.join(cwd,'.wallstack/changes/task/tasks.json');
  writeJson(tasks,{tasks:[{id:'one',title:'fix',files:['change.js'],verificationCommand:'node --version'}]});
  function attempt(code, overrides={}) {
    const agent = path.join(tmp,'agent.mjs');
    fs.writeFileSync(agent,"import fs from 'node:fs';\n"+code);
    return runLoop(tasks, {cwd,maxIterations:1,agentBin:process.execPath,agentArgs:[agent],revertOnRegress:true,...overrides});
  }
  return {cwd,git,write,read,attempt};
}

test('loop discards only its failed attempt and commits only a verified scoped patch', t => {
  const {git,read,attempt} = setup(t);
  function preserved() {
    assert.equal(read('mine'),'unstaged');
    assert.equal(git('show',':mine'),'staged');
    assert.equal(read('untouched'),'untracked');
    assert.equal(git('show','HEAD:mine'),'original');
  }
  const code = "fs.writeFileSync('change.js','after');";
  const fail = attempt(code+'process.exit(7)');
  assert.equal(fail.history[0].decision,'REVERTED');
  assert.equal(read('change.js'),'before');
  preserved();
  const pass = attempt(code);
  assert.equal(pass.history[0].decision,'KEEP');
  assert.equal(git('show','HEAD:change.js'),'after');
  preserved();
});

test('loop rejects drift, no-op and a collision with pre-existing edits', t => {
  const {write,read,attempt,git} = setup(t);
  const sha = git('rev-parse','HEAD');
  const edit = "fs.writeFileSync('change.js','after');";
  assert.equal(attempt(edit+"fs.writeFileSync('unexpected','no');").completedCount,0);
  assert.equal(attempt('').completedCount,0);
  write('change.js','my draft');
  assert.throws(() => attempt(edit), /local|overlap|dirty/);
  assert.equal(read('change.js'),'my draft');
  assert.equal(git('rev-parse','HEAD'),sha);
});

test('arena cannot select a winner when every candidate fails a mandatory gate', t => {
  const {cwd} = setup(t);
  const arena = initArena('none',{cwd,brief:'fix a bug',verifyCmd:'node --version',holdoutCmd:'node -e "process.exit(1)"'});
  try {
    for (const slot of arena.manifest.slots) fs.writeFileSync(path.join(slot.worktreePath,'change.js'),'updated');
    const result = scoreArena('none',{cwd});
    assert.equal(result.winnerSlot,null);
    assert.equal(result.results.length,2);
    assert.equal(result.results.every(r=>!r.eligible),true);
  } finally {
    cleanupArena('none',{cwd});
  }
});

test('blast radius exposes unresolved local edges and reports only test associations', t => {
  const {cwd,write} = setup(t);
  write('change.js',"import x from './missing.js';\n");
  const result = runBlastRadius(cwd);
  assert.equal(result.unresolvedImports[0].specifier,'./missing.js');
  assert.equal(result.coverageMeasured,false);
});
