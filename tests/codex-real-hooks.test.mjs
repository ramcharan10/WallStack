import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { listenFixture } from './fixture-server.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { trustFixtureHooks } from '../lib/codex-trust.mjs';
import { runInit } from '../lib/installer.mjs';
import { PACKAGE_ROOT, getPackageVersion } from '../lib/paths.mjs';

function patch(id, layer) {
  return {
    type: 'custom_tool_call', id, call_id: id, name: 'apply_patch', status: 'completed',
    input: `*** Begin Patch\n*** Add File: src/ui/${id}.js\n+import '../${layer}/user.js';\n*** End Patch`
  };
}

// Only the model is scripted. Codex parses the responses, runs hooks and writes files.
async function localProvider(t, requests, lifecycle) {
  const outputs = [
    patch('forbidden', 'db'), patch('allowed', 'service'),
    { type: 'message', id: 'msg_done', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'done' }] }
  ];
  if (lifecycle) {
    const sample = 'AKIA' + '0'.repeat(16);
    outputs[1].input = outputs[1].input.replace('*** End Patch',
      '*** Add File: src/ui/config.js\n+export const key = "' + sample + '";\n*** End Patch');
    outputs.push({ ...outputs[2], id: 'msg_after_stop' });
  }
  const server = http.createServer(async (req, res) => {
    if (req.url !== '/v1/responses' || !outputs.length) return res.writeHead(400).end();
    const chunks = [];
    for await (const data of req) chunks.push(data);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body.input);
    const item = outputs.shift();
    const response = { id: `resp_${item.id}` };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response },
      { type: 'response.output_item.done', item },
      { type: 'response.completed', response: { ...response, status: 'completed', output: [item] } }
    ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  });
  t.after(() => server.close());
  return (await listenFixture(server)) + '/v1';
}

for (const [install, dir] of [['project', '.'], ['copy', '.'], ['plugin', '.'], ['project', 'packages/app']]) {
  test(`real Codex ${install} from ${dir} loads SessionStart and denies and allows apply_patch`, async (t) => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-codex-')));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const binDir = path.join(tmp, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(
      path.join(binDir, 'wallstack'),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'))} "$@"\n`,
      { mode: 0o755 }
    );
    const cwd = path.join(tmp, 'repo');
    const home = path.join(tmp, 'codex-home');
    const env = {
      PATH: `${binDir}:${process.env.PATH}`, HOME: tmp, WALLSTACK_HOOK_LOG: path.join(tmp, 'decisions'), CODEX_HOME: home,
      HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1'
    };
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);
    const codex = spawnSync('codex', ['--version'], { cwd, env, encoding: 'utf8', timeout: 15_000 });
    assert.equal(codex.status, 0, 'Install the Codex CLI to run real hook tests.');
    execFileSync('git', ['init', '-b', 'wallstack-fixture'], { cwd, env });
    const catalog = JSON.parse(execFileSync('codex', ['debug', 'models', '--bundled'], {
      cwd, env, maxBuffer: 16 * 1024 * 1024
    }));
    const model = catalog.models.find((entry) => entry.apply_patch_tool_type === 'freeform');
    assert.ok(model, 'Codex needs a bundled model with freeform apply_patch');
    const requests = [];
    const lifecycle = install === 'copy';
    const url = await localProvider(t, requests, lifecycle);
    fs.writeFileSync(path.join(home, 'config.toml'), `
model = ${JSON.stringify(model.slug)}
model_provider = "fixture"
approval_policy = "never"
sandbox_mode = "workspace-write"
[model_providers.fixture]
name = "local"
base_url = "${url}"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[projects.${JSON.stringify(cwd)}]
trust_level = "trusted"
[features]
hooks = true
plugin_hooks = true
`);
    let root = cwd;
    if (install === 'project') {
      runInit({ cwd });
    } else if (install === 'copy') {
      runInit({ cwd, copyHooks: true, verifyCommand: 'node --version' });
      fs.writeFileSync(path.join(cwd, '.wallstack/freeze.json'), JSON.stringify({ allowedPaths: ['src'] }));
    } else {
      execFileSync('codex', ['plugin', 'marketplace', 'add', PACKAGE_ROOT], { cwd, env });
      execFileSync('codex', ['plugin', 'add', 'wallstack@wallstack-marketplace'], { cwd, env });
      runInit({ cwd, plugin: true });
      root = path.join(home, 'plugins/cache/wallstack-marketplace/wallstack', getPackageVersion());
    }
    fs.mkdirSync(path.join(cwd, '.wallstack/changes/codex-fixture'), { recursive: true });
    const launch = path.join(cwd, dir);
    fs.mkdirSync(launch, { recursive: true });
    const policy = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'templates/walls.template.json')));
    if (dir !== '.') {
      policy.rules.find(rule => rule.id === 'no-ui-importing-db').from = [dir + '/src/ui/**'];
    }
    fs.writeFileSync(path.join(cwd, '.wallstack/walls.json'), JSON.stringify(policy));
    const sourcePath = path.join(root, '.codex/hooks.json');
    const { hooks } = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
    const commands = Object.values(hooks).flat().flatMap(group => group.hooks.map(h => h.command));
    assert.equal(commands.length, 6);
    const expectedSource = install === 'plugin' ? 'plugin' : 'project';
    const trusted = await trustFixtureHooks({ cwd, env, sourcePath, commands });
    assert.ok(trusted.every((hook) => hook.source === expectedSource));
    const run = promisify(execFile)('codex', ['exec', '--json', 'Run fixture'], {
      cwd: launch, env, timeout: 120_000
    });
    run.child.stdin.end();
    await run;
    const decisions = fs.readFileSync(env.WALLSTACK_HOOK_LOG, 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(decisions.map(({ handler, decision }) => [handler, decision]),
      [['guard-patch', 'deny'], ['guard-patch', 'allow']]);
    assert.equal(decisions[0].ruleId, 'no-ui-importing-db');
    assert.match(decisions[0].remediation, /Route data access through a service/);
    assert.ok(JSON.stringify(requests[0]).includes('[wallstack] active_deltas: codex-fixture'));
    if (lifecycle) {
      assert.match(JSON.stringify(requests[0]), /Freeze boundary active/);
      assert.match(JSON.stringify(requests[2]), /POTENTIAL SECRET LEAK/);
      assert.equal(requests.length, 4);
      assert.match(JSON.stringify(requests[3]), /lack a fresh verification record/);
    } else {
      assert.equal(requests.length, 3);
    }
    const denial = requests[1].find((item) => item.call_id === 'forbidden' && item.output);
    assert.match(denial?.output, /no-ui-importing-db/);
    assert.match(denial.output, /Route data access through a service/);
    assert.equal(fs.existsSync(path.join(launch, 'src/ui/forbidden.js')), false);
    assert.equal(fs.readFileSync(path.join(launch, 'src/ui/allowed.js'), 'utf8'), "import '../service/user.js';\n");
    t.diagnostic(`${codex.stdout.trim()} ${install} guard-patch denied no-ui-importing-db before write, allowed service import`);
  });
}

test('fixture trust rejects homes outside its disposable workspace before launching Codex', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-codex-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cwd = path.join(tmp, 'fixture', 'repo');
  const home = path.join(tmp, 'unrelated-home');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(home);
  const sourcePath = path.join(cwd, 'hooks.json');
  fs.writeFileSync(sourcePath, '{}');
  await assert.rejects(trustFixtureHooks({
    cwd, env: { CODEX_HOME: home }, sourcePath,
    agentBin: 'must-not-launch', commands: ['unrelated']
  }), /outside disposable fixture/);
  assert.deepEqual(fs.readdirSync(home), []);
});
