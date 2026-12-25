import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseToml } from './toml.mjs';
import { copyDirSafe, copyFileSafe, PACKAGE_ROOT, readJsonSafe, safeGit, writeJson } from './paths.mjs';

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
      'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\nmodel_reasoning_effort = "high"\n\n[features]\nhooks = true\nplugin_hooks = true\n',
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
function installCodexHooksJson(srcPath, destPath, scope) {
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
  const quote = value => "'" + value.replaceAll("'", `'"'"'`) + "'";
  // Bind an explicit subproject installation to its own scripts, portably
  // across checkouts. A child package must never launch a parent's handlers.
  const prefix = scope === 'project' ? safeGit(install, ['rev-parse', '--show-prefix'])?.trimEnd() : '';
  function commandFor(script, standard) {
    if (scope === 'global') return `node ${quote(install)}/${script} --global`;
    if (!prefix) return standard;
    return `root=$(git rev-parse --show-toplevel) && node "$root"/${quote(prefix.slice(0, -1))}/${script} --wallstack-project`;
  }
  let changed = false;
  for (const [event, groups] of Object.entries(incoming.hooks)) {
    const slots = existing.hooks[event] ??= [];
    for (const group of groups) {
      const missing = [];
      for (const handler of group.hooks) {
        const script = handler.command.match(/\.codex\/hooks\/[\w-]+\.mjs$/)[0];
        const command = commandFor(script, handler.command);
        const known = new Set([command, handler.command, 'node ' + script, 'node "${PLUGIN_ROOT:-.}"/' + script]);
        const matches = slots.filter(slot => slot.matcher === group.matcher)
          .flatMap(slot => slot.hooks)
          .filter(h => h?.type === 'command' && known.has(h.command));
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

export function runInit(options = {}) {
  const scope = options.scope || 'project';
  const force = Boolean(options.force);
  const withWorkflow = Boolean(options.withWorkflow);
  const configureCodex = Boolean(options.configureCodex);
  const targetDir = path.resolve(
    options.cwd || (scope === 'global' ? os.homedir() : process.cwd())
  );

  if (!VALID_SCOPES.has(scope)) {
    throw new Error(`Invalid --scope "${scope}". Expected: project | global.`);
  }

  const summary = {
    scope,
    targetDir,
    created: [],
    updated: [],
    skipped: []
  };

  // 1. Codex Agent Skills (.agents/skills/)
  mergeCounts(
    summary,
    copyDirSafe(
      path.join(PACKAGE_ROOT, '.agents', 'skills'),
      path.join(targetDir, '.agents', 'skills'),
      { force: true }
    )
  );

  // 2. Codex native TOML subagents (.codex/agents/*.toml) & 0.170 hooks (.codex/hooks*)
  mergeCounts(
    summary,
    copyDirSafe(
      path.join(PACKAGE_ROOT, '.codex', 'agents'),
      path.join(targetDir, '.codex', 'agents'),
      { force: true }
    )
  );
  mergeCounts(
    summary,
    copyDirSafe(
      path.join(PACKAGE_ROOT, '.codex', 'hooks'),
      path.join(targetDir, '.codex', 'hooks'),
      { force: true }
    )
  );

  const hooksJsonDest = path.join(targetDir, '.codex', 'hooks.json');
  const hooksStatus = installCodexHooksJson(
    path.join(PACKAGE_ROOT, '.codex', 'hooks.json'),
    hooksJsonDest,
    scope
  );
  summary[hooksStatus].push(hooksJsonDest);

  const configTplDest = path.join(targetDir, '.codex', 'config.template.toml');
  const tplStatus = copyFileSafe(
    path.join(PACKAGE_ROOT, '.codex', 'config.template.toml'),
    configTplDest,
    { force: true }
  );
  summary[tplStatus].push(configTplDest);

  if (configureCodex) {
    const configDest = path.join(targetDir, '.codex', 'config.toml');
    const cfgTomlStatus = ensureCodexConfigHooks(configDest);
    summary[cfgTomlStatus].push(configDest);
  }

  // 3. Project-scoped methodology & state scaffolding
  if (scope === 'project') {
    mergeCounts(
      summary,
      copyDirSafe(path.join(PACKAGE_ROOT, 'playbooks'), path.join(targetDir, 'playbooks'), {
        force: true
      })
    );
    mergeCounts(
      summary,
      copyDirSafe(
        path.join(PACKAGE_ROOT, 'docs', 'contracts'),
        path.join(targetDir, 'docs', 'contracts'),
        { force: true }
      )
    );

    fs.mkdirSync(path.join(targetDir, '.wallstack', 'changes'), { recursive: true });
    fs.mkdirSync(path.join(targetDir, '.wallstack', 'archive'), { recursive: true });

    // Local run artifacts can contain private patches or host-specific details.
    // Never replace a project's custom ignore policy, even during a forced update.
    const ignore = path.join(targetDir, '.wallstack', '.gitignore');
    try {
      fs.copyFileSync(path.join(PACKAGE_ROOT, 'templates', 'wallstack.gitignore'), ignore, fs.constants.COPYFILE_EXCL);
      summary.created.push(ignore);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      summary.skipped.push(ignore);
    }

    const wallstackCfgDest = path.join(targetDir, '.wallstack', 'config.json');
    const cfgStatus = copyFileSafe(
      path.join(PACKAGE_ROOT, 'templates', 'wallstack-config.json'),
      wallstackCfgDest,
      { force }
    );
    summary[cfgStatus].push(wallstackCfgDest);

    const agentsDest = path.join(targetDir, 'AGENTS.md');
    const agentsStatus = copyFileSafe(
      path.join(PACKAGE_ROOT, 'templates', 'AGENTS.template.md'),
      agentsDest,
      { force }
    );
    summary[agentsStatus].push(agentsDest);

    if (withWorkflow) {
      const workflowDest = path.join(targetDir, 'WORKFLOW.md');
      const wfStatus = copyFileSafe(
        path.join(PACKAGE_ROOT, 'templates', 'WORKFLOW.template.md'),
        workflowDest,
        { force }
      );
      summary[wfStatus].push(workflowDest);
    }
  }

  return summary;
}

export function formatInitSummary(summary) {
  const lines = [
    `WallStack for OpenAI Codex initialized (scope=${summary.scope})`,
    `Target: ${summary.targetDir}`,
    `  Created: ${summary.created.length}`,
    `  Updated: ${summary.updated.length}`,
    `  Skipped (preserved existing): ${summary.skipped.length}`,
    '',
    'Next steps:',
    '  1. Customize AGENTS.md (keep <= 40 lines!) with your real build/test commands.',
    '  2. Enable `[features] hooks = true` in `.codex/config.toml` (or re-run with `--configure-codex`).',
    '  3. Launch `codex` and run `/hooks` to review and trust `.codex/hooks.json`.',
    '  4. Run `wallstack doctor` and `wallstack audit` to verify Codex readiness.'
  ];
  return `${lines.join('\n')}\n`;
}
