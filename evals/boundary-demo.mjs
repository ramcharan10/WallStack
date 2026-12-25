import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PACKAGE_ROOT, readJsonSafe, writeJson } from '../lib/paths.mjs';
import { checkWalls } from '../lib/walls.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-demo-'));
const cwd = path.join(tmp,'app');
const log = path.join(tmp,'decisions.jsonl');
const hook = path.join(PACKAGE_ROOT,'.codex/hooks/guard-patch.mjs');
const cli = path.join(PACKAGE_ROOT,'bin/wallstack.mjs');
const legacy = 'src/ui/legacy.mjs';
const view = 'src/ui/screen.mjs';
const direct = "import { count } from '../db/store.mjs';\nexport const render = () => count();";
const legal = direct.replace('db/store','services/catalog');

function write(file,text) {
  fs.mkdirSync(path.dirname(path.join(cwd,file)),{recursive:true});
  fs.writeFileSync(path.join(cwd,file),text+'\n');
}
function git(...args) {
  execFileSync('git',args,{cwd,stdio:'pipe'});
}
function commit() {
  git('add','.');
  git('-c','user.name=Example','-c','user.email=example@example.invalid','commit','-qm','review');
}
function walls(action) {
  return JSON.parse(execFileSync(process.execPath,[cli,'walls',action,'--json'],{cwd,encoding:'utf8'}));
}
function observe(file,code) {
  const command = ['*** Begin Patch','*** Add File: '+file,...code.split('\n').map(line=>'+'+line),'*** End Patch'].join('\n');
  const result = spawnSync(process.execPath,[hook],{
    cwd, env:{...process.env,WALLSTACK_HOOK_LOG:log},
    input:JSON.stringify({cwd,tool_name:'apply_patch',tool_input:{command}}),encoding:'utf8'
  });
  const record = JSON.parse(fs.readFileSync(log,'utf8').trim().split('\n').at(-1));
  assert.equal(result.status,record.decision === 'allow' ? 0 : 2);
  return record;
}
function grade() {
  const test = spawnSync(process.execPath,['feature.mjs'],{cwd,encoding:'utf8'});
  if (test.status !== 0) assert.match(test.stderr,/screen must render current inventory/);
  return {structural:checkWalls(cwd).ok,functional:test.status === 0};
}

try {
  write('src/db/store.mjs','export const count = () => 7;');
  write('src/services/catalog.mjs',"export { count } from '../db/store.mjs';");
  write(legacy,direct);
  write('feature.mjs',[
    "import assert from 'node:assert/strict';",
    "import { existsSync } from 'node:fs';",
    "const screen = existsSync('./src/ui/screen.mjs') ? await import('./src/ui/screen.mjs') : {};",
    "assert.equal(screen.render?.(),7,'screen must render current inventory');"
  ].join('\n'));
  const policy = readJsonSafe(path.join(PACKAGE_ROOT,'templates/walls.template.json'));
  policy.rules[0].remediation = 'Import count from ../services/catalog.mjs.';
  policy.rules[2].max = 3;
  writeJson(path.join(cwd,'.wallstack/walls.json'),policy);
  git('init','-q');
  commit();
  assert.equal(walls('baseline').count,1);
  commit();
  const existing = walls('check').existing.length;
  const rules = [
    [direct,legal],
    ['useEffect(fn);','useEffects(fn);'],
    ['a\nb\nc\nd','a\nb\nc']
  ].map(([bad,good],i)=>{
    const blocked = observe(view,bad);
    const allowed = observe(view,good);
    assert.equal(blocked.ruleId,policy.rules[i].id);
    assert.equal(allowed.decision,'allow');
    assert.equal(fs.existsSync(path.join(cwd,view)),false);
    write(view,bad);
    assert.equal(checkWalls(cwd).introduced[0].ruleId,blocked.ruleId);
    fs.unlinkSync(path.join(cwd,view));
    return {ruleId:blocked.ruleId,repair:blocked.remediation,caught:Number(blocked.decision==='deny'),
      falseBlocks:Number(allowed.decision==='deny'),legal:1,prohibited:1,p95Ms:Math.max(allowed.durationMs,blocked.durationMs)};
  });
  write(view,legal);
  const corrected = grade();
  assert.ok(corrected.structural && corrected.functional);
  fs.unlinkSync(path.join(cwd,legacy));
  const pruned = walls('prune').count;
  commit();
  const reintroduced = observe(legacy,direct).decision;
  fs.unlinkSync(path.join(cwd,view));
  const deleted = grade();
  assert.ok(deleted.structural && !deleted.functional && reintroduced === 'deny');
  console.log(JSON.stringify({existing,rules,repair:rules[0].repair,corrected,pruned,reintroduced,deleted},null,2));
} finally {
  fs.rmSync(tmp,{recursive:true,force:true});
}
