import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

// Ask this exact CLI for its hook keys and hashes. They depend on ordering,
// source (project vs plugin) and the installed plugin's contents.
async function listHooks(agentBin, cwd, env, timeoutMs) {
  const child = spawn(agentBin, ['app-server'], {
    cwd,
    env: { ...env, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' },
    stdio: ['pipe', 'pipe', 'ignore'], timeout: timeoutMs
  });
  await once(child, 'spawn');
  const output = createInterface({ input: child.stdout });
  child.stdin.on('error', () => output.close());
  const send = (message) => child.stdin.write(JSON.stringify(message) + '\n');
  try {
    send({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'wallstack', version: '1' }, capabilities: { experimentalApi: true }
    } });
    send({ method: 'initialized' });
    send({ id: 2, method: 'hooks/list', params: { cwds: [cwd] } });
    for await (const line of output) {
      const { id, result, error } = JSON.parse(line);
      if (error) throw new Error(error.message);
      if (id === 2) {
        const entry = result.data[0];
        if (entry.errors?.length) throw new Error(JSON.stringify(entry.errors));
        return entry.hooks;
      }
    }
    throw new Error('Codex app-server exited before returning hooks/list');
  } finally {
    child.stdin.end();
    output.close();
  }
}

// Only for newly created, disposable homes. Never trust inherited hooks.
export async function trustFixtureHooks({ agentBin = 'codex', cwd, env, sourcePath, commands, timeoutMs = 15_000 }) {
  const home = fs.realpathSync(env.CODEX_HOME);
  const source = fs.realpathSync(sourcePath);
  const fixture = path.dirname(fs.realpathSync(cwd));
  const temp = fs.realpathSync(os.tmpdir());
  if ((fixture !== temp && !fixture.startsWith(temp + path.sep)) ||
      !home.startsWith(fixture + path.sep) || !source.startsWith(fixture + path.sep)) {
    throw new Error('Refusing to configure hook trust outside disposable fixture');
  }
  const config = path.join(home, 'config.toml');
  if (!fs.lstatSync(config).isFile()) throw new Error('Expected a regular fixture config');
  const hooks = await listHooks(agentBin, cwd, env, timeoutMs);
  const selected = commands.map((command) => {
    const matches = hooks.filter((hook) => hook.enabled && hook.command === command &&
      hook.sourcePath === source && hook.currentHash && hook.key);
    if (matches.length !== 1) throw new Error(`Expected one active hook for ${command} in ${source}`);
    return matches[0];
  });
  const states = selected.map(({ key, currentHash }) => {
    const [declaration, content] = currentHash.split('/');
    return `\n[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(declaration)}\n` +
      (content ? `trusted_content_hash = ${JSON.stringify(content)}\n` : '');
  });
  fs.appendFileSync(config, states.join(''));
  return selected;
}
