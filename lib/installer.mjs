import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runDoctor } from './doctor.mjs';
import { readWallstackConfig } from '../.codex/hooks/project-config.mjs';
import { copyDirSafe, copyFileSafe, PACKAGE_ROOT, readJsonSafe, safeGit, writeJson } from './paths.mjs';
import { parseToml } from './toml.mjs';
import { detectVerifyCommand, writeDiscoveredWalls } from './walls-discover.mjs';

const VALID_SCOPES = new Set(['project', 'global']);

function mergeCounts(acc, part) {
  acc.created.push(...part.created);
  acc.updated.push(...part.updated);
  acc.skipped.push(...part.skipped);
}

function ensureCodexConfigHooks(configPath) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(
      configPath,
      '[features]\nhooks = true\nplugin_hooks = true\n',
      'utf8'
    );
    return 'created';
  }

  const text = fs.readFileSync(configPath, 'utf8');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(newline);
  const missing = new Set(['hooks', 'plugin_hooks']);
  let section = '';
  let features = -1;

  // Keep comments and whitespace intact. Leave ambiguous or unsupported TOML alone.
  for (const [i, line] of lines.entries()) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    const header = line.match(/^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/);
    if (header) {
      section = header[1].trim().replace(/^(['"])(.*)\1$/, '$2');
      if (section === 'features') {
        if (features !== -1) return 'skipped';
        features = i;
      }
      continue;
    }
    const assignment = line.match(/^(\s*(['"]?)([\w.-]+)\2\s*=\s*)(.*)$/);
    if (!assignment) return 'skipped';
    const [, prefix, , key, raw] = assignment;
    if (!section && /^features(?:\.|$)/.test(key)) return 'skipped';
    let value;
    try {
      value = parseToml('value = ' + raw).value;
    } catch {
      return 'skipped';
    }
    if (section !== 'features' || !['hooks', 'plugin_hooks'].includes(key)) continue;
    if (typeof value !== 'boolean' || !missing.delete(key)) return 'skipped';
    if (!value) lines[i] = prefix + raw.replace(/^false/, 'true');
  }
  if (features < 0) lines.push('[features]', ...Array.from(missing, (key) => key + ' = true'), '');
  else lines.splice(features + 1, 0, ...Array.from(missing, (key) => key + ' = true'));
  const updated = lines.join(newline);
  if (updated === text) return 'skipped';
  fs.writeFileSync(configPath, updated, 'utf8');
  return 'updated';
}

// Codex keys hook trust by array index. Upgrade exact known commands in place,
// preserving user groups, sibling handlers and any customized handler options.
function installCodexHooksJson(srcPath, destPath, { scope, copyHooks }) {
  const exists = fs.existsSync(destPath);
  const existing = exists ? readJsonSafe(destPath) : { hooks: {} };
  const incoming = readJsonSafe(srcPath);
  if (
    !existing ||
    typeof existing !== 'object' ||
    !existing.hooks ||
    typeof existing.hooks !== 'object' ||
    Array.isArray(existing.hooks) ||
    Object.values(existing.hooks).some((groups) =>
      !Array.isArray(groups) || groups.some((group) => !Array.isArray(group?.hooks))) ||
    !incoming?.hooks
  ) {
    return 'skipped';
  }

  const install = path.dirname(path.dirname(destPath));
  const quote = (value) => "'" + value.replaceAll("'", `'"'"'`) + "'";
  // Bind an explicit subproject installation portably across checkouts.
  const prefix = scope === 'project' ? safeGit(install, ['rev-parse', '--show-prefix'])?.trimEnd() : '';
  const subDir = prefix ? prefix.slice(0, -1) : '';

  function commandFor(script, standard) {
    const name = path.basename(script, '.mjs');
    if (copyHooks) {
      if (scope === 'global') return `node ${quote(install)}/${script} --global`;
      if (!subDir) return standard;
      return `root=$(git rev-parse --show-toplevel) && node "$root"/${quote(subDir)}/${script} --wallstack-project`;
    }
    if (scope === 'global') return `wallstack hook ${name} --global`;
    if (subDir) return `wallstack hook ${name} --project-dir ${quote(subDir)}`;
    return name === 'post-edit-sensor' ? `wallstack hook ${name} --project` : `wallstack hook ${name}`;
  }

  let changed = false;
  for (const [event, groups] of Object.entries(incoming.hooks)) {
    const slots = existing.hooks[event] ??= [];
    for (const group of groups) {
      const missing = [];
      for (const handler of group.hooks) {
        const script = handler.command.match(/\.codex\/hooks\/[\w-]+\.mjs$/)[0];
        const name = path.basename(script, '.mjs');
        const command = commandFor(script, handler.command);
        const known = new Set([
          command,
          handler.command,
          `node ${script}`,
          `node "\${PLUGIN_ROOT:-.}"/${script}`,
          `wallstack hook ${name}`,
          `wallstack hook ${name} --project`,
          `wallstack hook ${name} --global`
        ]);
        const matches = slots.filter((slot) => slot.matcher === group.matcher)
          .flatMap((slot) => slot.hooks)
          .filter((h) => h?.type === 'command' && known.has(h.command));
        if (!matches.length) missing.push({ ...handler, command });
        for (const match of matches) {
          if (match.command !== command) {
            match.command = command;
            changed = true;
          }
        }
      }
      if (missing.length) {
        slots.push({ ...group, hooks: missing });
        changed = true;
      }
    }
  }
  if (!changed) return 'skipped';
  writeJson(destPath, existing);
  return exists ? 'updated' : 'created';
}

function writeStarterAgentsMd(dest, detectedVerify, { force, copyHooks }) {
  if (fs.existsSync(dest) && !force) return 'skipped';
  const existed = fs.existsSync(dest);
  const templatePath = path.join(PACKAGE_ROOT, 'templates', 'AGENTS.template.md');
  let content = fs.readFileSync(templatePath, 'utf8');
  if (detectedVerify.command) {
    content = content.replace('- Test: `<e.g. npm test>`', () => `- Test: \`${detectedVerify.command}\``);
  }
  if (copyHooks) {
    content = content.replaceAll('`wallstack ', '`npx wallstack ')
      .replace('## Commands', '## Commands\n- Run WallStack commands from skills with `npx wallstack`, including `npx wallstack playbook <name>`.');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content, 'utf8');
  return existed ? 'updated' : 'created';
}

function writeWallstackConfig(dest, detectedVerify, { force = false } = {}) {
  const existed = fs.existsSync(dest);
  if (existed && !force) {
    if (detectedVerify.source !== '--verify-cmd') return 'skipped';
    const config = readWallstackConfig(path.dirname(path.dirname(dest)));
    if (config.verifyCommand === detectedVerify.command && config.strictEvidenceGate) return 'skipped';
    writeJson(dest, { ...config, verifyCommand: detectedVerify.command, strictEvidenceGate: true });
    return 'updated';
  }
  const starter = readJsonSafe(path.join(PACKAGE_ROOT, 'templates', 'wallstack-config.json')) || {};
  const next = {
    ...starter,
    verifyCommand: detectedVerify.command,
    strictEvidenceGate: detectedVerify.detected,
    ignoreDocOnlyChanges: true,
    strictAntiSkip: true
  };
  writeJson(dest, next);
  return existed ? 'updated' : 'created';
}

export function runInit(options = {}) {
  const scope = options.scope || 'project';
  const force = Boolean(options.force);
  const pluginOnly = Boolean(options.plugin);
  const copyHooks = Boolean(options.copyHooks);
  const withWorkflow = Boolean(options.withWorkflow);
  const configureCodex = options.configureCodex !== undefined
    ? Boolean(options.configureCodex)
    : !options.noCodex;
  const skipWalls = Boolean(options.noWalls);
  const targetDir = path.resolve(
    options.cwd || (scope === 'global' ? os.homedir() : process.cwd())
  );

  if (!VALID_SCOPES.has(scope)) {
    throw new Error(`Invalid --scope "${scope}". Expected: project | global.`);
  }
  if (pluginOnly && copyHooks) {
    throw new Error('Cannot combine --plugin and --copy-hooks.');
  }
  if (scope === 'global' && (pluginOnly || options.verifyCommand !== undefined)) {
    throw new Error('--plugin and --verify-cmd require project scope.');
  }
  if (options.verifyCommand !== undefined &&
      (typeof options.verifyCommand !== 'string' || !options.verifyCommand.trim() || /[\0\r\n]/.test(options.verifyCommand))) {
    throw new Error('--verify-cmd requires a nonempty, single-line test command.');
  }

  const mode = pluginOnly ? 'plugin' : copyHooks ? 'copy' : 'cli';
  const summary = {
    scope,
    mode,
    targetDir,
    created: [],
    updated: [],
    skipped: [],
    detectedVerify: null,
    discoveredWalls: null,
    doctor: null
  };

  // 1. Codex skills, agents, and hooks (omitted in --plugin mode so repo stays spotless)
  if (!pluginOnly) {
    mergeCounts(
      summary,
      copyDirSafe(
        path.join(PACKAGE_ROOT, '.agents', 'skills'),
        path.join(targetDir, '.agents', 'skills'),
        { force }
      )
    );
    mergeCounts(
      summary,
      copyDirSafe(
        path.join(PACKAGE_ROOT, '.codex', 'agents'),
        path.join(targetDir, '.codex', 'agents'),
        { force }
      )
    );
    if (copyHooks) {
      mergeCounts(
        summary,
        copyDirSafe(
          path.join(PACKAGE_ROOT, '.codex', 'hooks'),
          path.join(targetDir, '.codex', 'hooks'),
          { force }
        )
      );
    }

    const hooksJsonDest = path.join(targetDir, '.codex', 'hooks.json');
    const hooksStatus = installCodexHooksJson(
      path.join(PACKAGE_ROOT, '.codex', 'hooks.json'),
      hooksJsonDest,
      { scope, copyHooks }
    );
    summary[hooksStatus].push(hooksJsonDest);

    if (configureCodex) {
      const configDest = path.join(targetDir, '.codex', 'config.toml');
      const cfgTomlStatus = ensureCodexConfigHooks(configDest);
      summary[cfgTomlStatus].push(configDest);
    }
  }

  // 2. Project-scoped policy and state (strictly inside .wallstack/ + optional AGENTS.md)
  if (scope === 'project') {
    fs.mkdirSync(path.join(targetDir, '.wallstack', 'changes'), { recursive: true });
    fs.mkdirSync(path.join(targetDir, '.wallstack', 'archive'), { recursive: true });

    // Never overwrite a project's custom .wallstack/.gitignore, even on --force.
    const ignore = path.join(targetDir, '.wallstack', '.gitignore');
    try {
      fs.copyFileSync(path.join(PACKAGE_ROOT, 'templates', 'wallstack.gitignore'), ignore, fs.constants.COPYFILE_EXCL);
      summary.created.push(ignore);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      summary.skipped.push(ignore);
    }

    const detectedVerify = options.verifyCommand
      ? { command: options.verifyCommand, detected: true, source: '--verify-cmd' }
      : detectVerifyCommand(targetDir);
    if (!detectedVerify.command) {
      detectedVerify.command = detectedVerify.source === 'Xcode' ? 'xcodebuild test' : 'swift test';
    }
    summary.detectedVerify = detectedVerify;

    const wallstackCfgDest = path.join(targetDir, '.wallstack', 'config.json');
    const cfgStatus = writeWallstackConfig(wallstackCfgDest, detectedVerify, { force });
    summary[cfgStatus].push(wallstackCfgDest);
    if (cfgStatus === 'skipped') {
      const saved = readJsonSafe(wallstackCfgDest);
      summary.detectedVerify = {
        command: saved?.verifyCommand, detected: saved?.strictEvidenceGate === true, source: 'existing config'
      };
    }

    if (!skipWalls) {
      const wallRes = writeDiscoveredWalls(targetDir, { force });
      summary.discoveredWalls = wallRes.discovered;
      if (wallRes.status === 'skipped') summary.preservedWalls = readJsonSafe(wallRes.dest)?.rules?.length ?? null;
      summary[wallRes.status].push(wallRes.dest);
    }

    if (!pluginOnly) {
      const agentsDest = path.join(targetDir, 'AGENTS.md');
      const agentsStatus = writeStarterAgentsMd(agentsDest, summary.detectedVerify, { force, copyHooks });
      summary[agentsStatus].push(agentsDest);
    }

    if (withWorkflow) {
      const workflowDest = path.join(targetDir, 'WORKFLOW.md');
      const wfStatus = copyFileSafe(
        path.join(PACKAGE_ROOT, 'templates', 'WORKFLOW.template.md'),
        workflowDest,
        { force }
      );
      summary[wfStatus].push(workflowDest);
    }

    if (!options.skipDoctor) {
      summary.doctor = runDoctor(targetDir);
    }
  }

  return summary;
}

export function formatInitSummary(summary) {
  const lines = [
    `WallStack initialized (scope=${summary.scope}, mode=${summary.mode})`,
    `Target: ${summary.targetDir}`,
    `  Created: ${summary.created.length} | Updated: ${summary.updated.length} | Preserved: ${summary.skipped.length}`
  ];

  const cli = summary.mode === 'cli' ? 'wallstack' : 'npx wallstack';
  const modeFlag = summary.mode === 'plugin' ? ' --plugin' : summary.mode === 'copy' ? ' --copy-hooks' : '';
  if (summary.detectedVerify) {
    const dv = summary.detectedVerify;
    const command = dv.source === 'default' ? 'no test runner detected' : dv.command || 'check .wallstack/config.json';
    lines.push(`  Verify:  ${command} (${dv.source}, strict gate ${dv.detected ? 'ON' : 'OFF'})`);
    if (!dv.detected) {
      if (dv.source === 'Xcode') lines.push('  Xcode:   Choose a shared scheme and simulator destination for xcodebuild test.');
      lines.push(`  Setup:   Run ${cli} init${modeFlag} --verify-cmd "<your test command>" to enable the gate.`);
    }
  }
  if (summary.preservedWalls !== undefined) {
    lines.push(`  Walls:   Preserved .wallstack/walls.json (${summary.preservedWalls ?? 'unknown'} rule(s))`);
  } else if (summary.discoveredWalls) {
    lines.push(
      `  Walls:   ${summary.discoveredWalls.rules.length} rule(s) ready in .wallstack/walls.json (${summary.discoveredWalls.filesScanned} source files scanned)`
    );
    if (summary.discoveredWalls.legacyOpportunities.length > 0) {
      lines.push(
        `  Note:    ${summary.discoveredWalls.legacyOpportunities.length} legacy boundary crossing(s) found — run \`wallstack walls discover\` to inspect.`
      );
    }
  }
  if (summary.doctor) {
    lines.push(`  Doctor:  ${summary.doctor.ok ? 'PASS' : 'NEEDS ATTENTION (run `wallstack doctor`)'}`);
  }

  lines.push('', 'Next steps:');
  if (summary.scope === 'global') {
    lines.push('  Launch Codex and inspect the global hooks in /hooks.');
  } else if (summary.mode === 'plugin') {
    lines.push(
      '  1. Install the Codex plugin once: `codex plugin marketplace add ramcharan10/WallStack && codex plugin add wallstack@wallstack-marketplace`',
      '  2. Review `.wallstack/walls.json` and `.wallstack/config.json`, then commit `.wallstack/`.',
      '  3. Launch `codex`, review `/hooks`, then type `$` and select the WallStack skill.'
    );
  } else {
    lines.push(
      '  1. Review `.wallstack/walls.json` and `.wallstack/config.json`, then commit them.',
      '  2. Launch `codex`, run `/hooks` to approve the WallStack hooks, and start with `$wallstack`.'
    );
  }
  if (summary.mode === 'copy' && summary.scope === 'project') {
    lines.push(summary.detectedVerify?.detected
      ? '  3. Run `npx wallstack check` to check walls and run your tests.'
      : '  3. Run `npx wallstack check --walls-only` until you configure tests.');
  }
  return `${lines.join('\n')}\n`;
}
