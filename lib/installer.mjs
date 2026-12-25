import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseToml } from './toml.mjs';
import { copyDirSafe, copyFileSafe, PACKAGE_ROOT, readJsonSafe, writeJson } from './paths.mjs';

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

// Codex 0.170 keys hook trust by array index: append WallStack groups after existing user groups.
function installCodexHooksJson(srcPath, destPath) {
  if (!fs.existsSync(destPath)) {
    return copyFileSafe(srcPath, destPath, { force: true });
  }

  const existing = readJsonSafe(destPath);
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

  const merged = {
    ...existing,
    hooks: { ...existing.hooks }
  };
  let changed = false;
  for (const [event, groups] of Object.entries(incoming.hooks)) {
    const prev = Array.isArray(merged.hooks[event]) ? merged.hooks[event] : [];
    const next = [...prev];
    for (const group of groups) {
      const hooks = group.hooks.filter(({ command }) => {
        const legacy = command.replace('"${PLUGIN_ROOT:-.}"/', '');
        return !next.some((prior) => prior?.matcher === group.matcher &&
          prior?.hooks?.some((h) => h?.command === command || h?.command === legacy));
      });
      if (hooks.length) next.push({ ...group, hooks });
    }
    if (next.length > prev.length) changed = true;
    merged.hooks[event] = next;
  }
  if (!changed) return 'skipped';
  writeJson(destPath, merged);
  return 'updated';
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
    hooksJsonDest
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
