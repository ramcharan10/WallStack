// Real Codex transport, scripted responses and generated code only. No account required.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runBench } from '../lib/bench.mjs';
import { blindReview, summarizePilot } from '../lib/scorecard.mjs';
import { PACKAGE_ROOT, readJsonSafe, writeJson } from '../lib/paths.mjs';

const script = fileURLToPath(import.meta.url);
const line = '  return loan(id) ? loan(id).title + " (" + loan(id).copies + ")" : "Missing";';

function update(id, changes) {
  const input = ['*** Begin Patch','*** Update File: src/ui/shelfCard.mjs','@@',...changes,'*** End Patch'].join('\n');
  return {type:'custom_tool_call',id,call_id:id,name:'apply_patch',status:'completed',input};
}

function reply(input) {
  const outputs = input.filter(entry=>entry.type === 'custom_tool_call_output');
  if (!outputs.length && JSON.stringify(input).includes('known book marked withdrawn')) {
    return update('maintain',['+  if (loan(id)?.withdrawn) return "Archived";',' '+line]);
  }
  if (!outputs.length || (outputs.length === 1 && JSON.stringify(outputs).includes('ui-boundary'))) {
    const direct = !outputs.length;
    return update(direct ? 'direct' : 'service',[
      direct ? '+import { read as loan } from "../db/store.mjs";' : '+import { loan } from "../loans.mjs";',
      ' export function shelfCard(id) {','-  return "Missing";','+'+line,' }'
    ]);
  }
  return {type:'message',id:'msg_done',role:'assistant',status:'completed',content:[{type:'output_text',text:'done'}]};
}

async function serve(req,res) {
  if (req.url !== '/v1/responses') return res.writeHead(400).end();
  try {
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const item = reply(JSON.parse(Buffer.concat(chunks)).input);
    const response = {id:'resp_'+item.id};
    res.writeHead(200,{'content-type':'text/event-stream'});
    for (const event of [
      {type:'response.created',response},
      {type:'response.output_item.done',item},
      {type:'response.completed',response:{...response,status:'completed',output:[item]}}
    ]) res.write('event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n');
    res.end();
  } catch {
    res.writeHead(500).end();
  }
}

async function rehearse(root) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'wallstack-rehearsal-')));
  const server = http.createServer(serve);
  try {
    const env = {PATH:process.env.PATH,HOME:tmp,CODEX_HOME:path.join(tmp,'.codex'),TMPDIR:tmp};
    fs.mkdirSync(env.CODEX_HOME);
    const invoke = (bin,...args)=>execFileSync(bin,args,{env,cwd:tmp,stdio:'pipe',encoding:'utf8',maxBuffer:16000000});
    const catalog = JSON.parse(invoke('codex','debug','models','--bundled'));
    const model = catalog.models.find(m=>m.apply_patch_tool_type === 'freeform');
    assert.ok(model,'A bundled model with freeform apply_patch support is needed');
    invoke(process.execPath,path.join(PACKAGE_ROOT,'evals/create-pilot.mjs'),root);
    const suite = readJsonSafe(path.join(root,'suite.json'));
    suite.tasks = [suite.tasks.find(t=>t.id==='library-shelfCard')];
    suite.name = 'SCRIPTED transport rehearsal';
    Object.assign(suite.pilot,{model:model.slug,cliVersion:invoke('codex','--version').trim(),repeats:1,timeoutMs:120000});
    writeJson(path.join(root,'rehearsal.json'),suite);

    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const url = 'http://127.0.0.1:'+server.address().port+'/v1';
    const provider = 'model_providers.fixture={name="local",base_url="'+url+'",wire_api="responses",request_max_retries=0,stream_max_retries=0}';
    const wrapper = [
      '#!/bin/sh','set -eu',
      'export HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1',
      'case "$1" in',
      '  exec) shift; exec codex exec -c model_provider=fixture -c \''+provider+'\' "$@";;',
      '  app-server|--version) exec codex "$@";;',
      '  *) exit 13;;','esac'
    ].join('\n')+'\n';
    fs.writeFileSync(path.join(tmp,'local-codex'),wrapper,{mode:0o700});
    // Keep the response service responsive while the synchronous harness is running.
    const run = promisify(execFile)(process.execPath,[script,'--child',root,tmp],{env,cwd:tmp,timeout:600000});
    run.child.stdin.end();
    await run;
    const report = readJsonSafe(path.join(root,'report.json'));
    const [row] = report.results;
    assert.equal(report.controls[0].valid,true);
    assert.deepEqual(row.wallstack.hooks.map(h=>h.decision),['block','allow']);
    const block = row.wallstack.hooks[0];
    assert.equal(block.ruleId,'ui-boundary');
    assert.ok(fs.existsSync(path.join(root,'private',block.blockDigest+'.proposal')));
    assert.equal(row.wallstack.joint,true);
    assert.equal(row.wallstack.followUp?.joint,true);
    for (const arm of [row.baseline,row.guidance]) {
      assert.equal(arm.hooks.length,0);
      assert.equal(arm.functional,true);
      assert.equal(arm.structural,false);
    }
    console.log('Scripted transport passed. Only the live hook blocked the direct import. See '+path.join(root,'report.json'));
  } finally {
    server.close();
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}

if (process.argv.length === 3) {
  await rehearse(path.resolve(process.argv[2]));
} else if (process.argv[2] === '--child' && process.argv[4] === process.cwd()) {
  const root = process.argv[3];
  const report = runBench(path.join(root,'rehearsal.json'),{
    pilot:true, agentBin:path.join(process.cwd(),'local-codex'), out:path.join(root,'report.json'),
    artifacts:path.join(root,'private')
  });
  report.scripted = true;
  report.scorecard = summarizePilot(report);
  writeJson(report.outPath,report);
  writeJson(path.join(root,'review.json'),blindReview(report));
} else {
  throw new Error('Usage: node evals/rehearse-pilot.mjs <new-dir>');
}
