import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Exercise what npm users receive, including the one-off PATH used by npx.
// This directory and all Codex / npm state belong to the temporary CI run.
export function checkInstalledPackage(stage, archive, version, baseEnv) {
  const home = path.join(stage, 'home');
  const cwd = path.join(stage, 'web project');
  const env = {
    ...baseEnv, HOME: home, CODEX_HOME: path.join(home, '.codex'),
    npm_config_userconfig: path.join(home, '.npmrc'), npm_config_offline: 'true',
    npm_config_audit: 'false', npm_config_fund: 'false'
  };
  delete env.PLUGIN_ROOT;
  delete env.CODEX_API_KEY;
  delete env.OPENAI_API_KEY;
  const exec = (bin, args) => execFileSync(bin, args, { cwd, env, encoding: 'utf8', timeout: 120_000 });
  const npm = (...args) => exec(process.execPath, [env.npm_execpath, ...args]);
  fs.mkdirSync(env.CODEX_HOME, { recursive: true });
  for (const dir of ['src/ui', 'src/db']) fs.mkdirSync(path.join(cwd, dir), { recursive: true });
  exec('git', ['init', '-q']);
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(cwd, 'src/db/data.mjs'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(cwd, 'src/ui/page.mjs'), 'export const title = "Store";\n');
  fs.writeFileSync(path.join(cwd, 'page.test.mjs'),
    'import assert from "node:assert/strict"; import { title } from "./src/ui/page.mjs"; assert.equal(title, "Store");\n');

  const init = npm('exec', '--yes', '--package=' + archive, '--', 'wallstack', 'init');
  assert.match(init, /mode=copy/);
  const { hooks } = JSON.parse(fs.readFileSync(path.join(cwd, '.codex/hooks.json')));
  const handler = hooks.PreToolUse.find(group => group.matcher === 'apply_patch').hooks[0];
  assert.match(handler.command, /guard-patch\.mjs/);
  const command = "*** Begin Patch\n*** Add File: src/ui/cart.mjs\n+import '../db/data.mjs';\n*** End Patch";
  const blocked = spawnSync('sh', ['-c', handler.command], {
    cwd, env, encoding: 'utf8', timeout: 30_000,
    input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: { command } })
  });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /no-ui-importing-db/);
  assert.equal(fs.existsSync(path.join(cwd, 'src/ui/cart.mjs')), false);
  exec('git', ['add', '.']);
  exec('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Review setup']);
  const page = path.join(cwd, 'src/ui/page.mjs');
  fs.appendFileSync(page, 'export const stock = 7;\n');
  assert.match(npm('exec', '--yes', '--package=' + archive, '--', 'wallstack', 'check'), /WallStack Check — PASS/);

  const root = path.join(stage, 'package');
  assert.equal(exec(process.execPath, [path.join(root, 'bin/wallstack.mjs'), '--version']).trim(), version);
  exec('codex', ['plugin', 'marketplace', 'add', root]);
  exec('codex', ['plugin', 'add', 'wallstack@wallstack-marketplace']);
  const installed = path.join(env.CODEX_HOME, 'plugins/cache/wallstack-marketplace/wallstack', version);
  assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'plugin.json'))).version, version);
  assert.ok(fs.existsSync(path.join(installed, '.agents/skills/wallstack/SKILL.md')));
  const stop = () => spawnSync(process.execPath, [path.join(installed, '.codex/hooks/stop-evidence-gate.mjs')], {
    cwd, env, encoding: 'utf8', timeout: 30_000, input: JSON.stringify({ cwd })
  });
  const fresh = stop();
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.deepEqual(JSON.parse(fresh.stdout), {});
  fs.appendFileSync(page, 'export const shown = stock + 1;\n');
  const stale = stop();
  assert.equal(stale.status, 2);
  assert.match(stale.stderr, /lack a fresh verification record/);
  console.log('Packaged npx setup, patch denial and Codex plugin checks for fresh and stale results passed.');
}
