import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { readWallstackConfig } from '../.codex/hooks/project-config.mjs';
import { isIgnoredFsEntry, readJsonSafe } from './paths.mjs';
import { parseToml } from './toml.mjs';

const ALLOWED_HOOKS_TOP_KEYS = new Set(['hooks', 'description']);
const ALLOWED_HOOK_GROUP_KEYS = new Set(['matcher', 'hooks']);
const ALLOWED_COMMAND_HANDLER_KEYS = new Set([
  'type',
  'command',
  'commandWindows',
  'command_windows',
  'timeout',
  'async',
  'statusMessage',
  'additionalContextLimit'
]);
const VALID_HOOK_NAMES = new Set([
  'session-context',
  'prompt-router',
  'guard-bash',
  'guard-patch',
  'post-edit-sensor',
  'stop-evidence-gate'
]);

function checkCommand(bin, args = ['--version']) {
  try {
    const out = execFileSync(bin, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return { ok: true, output: out.split('\n')[0] };
  } catch {
    return { ok: false, output: 'not found in PATH' };
  }
}

export function runDoctor(targetDirInput = process.cwd()) {
  const targetDir = path.resolve(targetDirInput);
  const checks = [];

  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  checks.push({
    name: 'Node.js runtime (>=20)',
    status: nodeMajor >= 20 ? 'pass' : 'fail',
    detail: `v${process.versions.node}`
  });

  const gitRes = checkCommand('git', ['--version']);
  checks.push({
    name: 'Git CLI',
    status: gitRes.ok ? 'pass' : 'fail',
    detail: gitRes.output
  });

  const codexRes = checkCommand('codex', ['--version']);
  checks.push({
    name: 'OpenAI Codex CLI (0.170+ recommended)',
    status: codexRes.ok ? 'pass' : 'warn',
    detail: codexRes.ok
      ? codexRes.output
      : 'not found in PATH (install `@openai/codex` for live agent execution)'
  });

  const ghRes = checkCommand('gh', ['--version']);
  checks.push({
    name: 'GitHub CLI (`gh` — optional for watch-pr)',
    status: ghRes.ok ? 'pass' : 'warn',
    detail: ghRes.ok ? ghRes.output : 'not found in PATH (needed only for `wallstack watch-pr`)'
  });

  // Check .codex/hooks.json (strict Codex 0.170 schema!)
  const hooksJsonPath = path.join(targetDir, '.codex', 'hooks.json');
  if (fs.existsSync(hooksJsonPath)) {
    const hooksJson = readJsonSafe(hooksJsonPath);
    if (!hooksJson || typeof hooksJson !== 'object') {
      checks.push({ name: '.codex/hooks.json', status: 'fail', detail: 'Invalid JSON syntax' });
    } else {
      const unknownKeys = Object.keys(hooksJson).filter((k) => !ALLOWED_HOOKS_TOP_KEYS.has(k));
      if (unknownKeys.length > 0 || !hooksJson.hooks || typeof hooksJson.hooks !== 'object') {
        checks.push({
          name: '.codex/hooks.json',
          status: 'fail',
          detail: `Invalid Codex 0.170 schema (must wrap events in top-level "hooks" key; unknown top-level keys: ${unknownKeys.join(', ') || 'none'})`
        });
      } else {
        const missingScripts = [];
        const invalidHandlerKeys = [];
        let usesCliHooks = false;
        for (const [event, entries] of Object.entries(hooksJson.hooks)) {
          if (!Array.isArray(entries)) continue;
          for (const [gi, group] of entries.entries()) {
            const unknownGroupKeys = Object.keys(group || {}).filter(
              (k) => !ALLOWED_HOOK_GROUP_KEYS.has(k)
            );
            if (unknownGroupKeys.length > 0) {
              invalidHandlerKeys.push(`${event}[${gi}]: ${unknownGroupKeys.join(',')}`);
            }
            for (const [hi, h] of (group.hooks || []).entries()) {
              const unknownHandlerKeys = Object.keys(h || {}).filter(
                (k) => !ALLOWED_COMMAND_HANDLER_KEYS.has(k)
              );
              if (unknownHandlerKeys.length > 0) {
                invalidHandlerKeys.push(`${event}[${gi}].hooks[${hi}]: ${unknownHandlerKeys.join(',')}`);
              }
              if (
                h?.additionalContextLimit !== undefined &&
                (!Number.isInteger(h.additionalContextLimit) || h.additionalContextLimit < 0)
              ) {
                invalidHandlerKeys.push(`${event}[${gi}].hooks[${hi}].additionalContextLimit`);
              }
              const cliHookMatch = typeof h.command === 'string' && h.command.match(/^wallstack\s+hook\s+([a-z0-9-]+)\b/);
              if (cliHookMatch) {
                usesCliHooks = true;
                if (!VALID_HOOK_NAMES.has(cliHookMatch[1])) {
                  missingScripts.push(`wallstack hook ${cliHookMatch[1]}`);
                }
                continue;
              }
              const match = typeof h.command === 'string' && h.command.match(/(\.codex\/hooks\/[^\s]+)/);
              if (match && !fs.existsSync(path.join(targetDir, match[1]))) {
                missingScripts.push(match[1]);
              }
            }
          }
        }
        const ok = missingScripts.length === 0 && invalidHandlerKeys.length === 0;
        const details = [];
        if (missingScripts.length > 0) details.push(`Missing hook handler(s): ${missingScripts.join(', ')}`);
        if (invalidHandlerKeys.length > 0) details.push(`Invalid Codex 0.170 key(s): ${invalidHandlerKeys.join('; ')}`);
        checks.push({
          name: '.codex/hooks.json (Codex 0.170 schema)',
          status: ok ? 'pass' : 'fail',
          detail: ok
            ? `Valid "hooks" wrapper & handlers (${usesCliHooks ? 'CLI dispatcher' : 'local scripts'}; run \`/hooks\` in Codex to trust)`
            : details.join(' | ')
        });
        if (usesCliHooks) {
          const wsRes = checkCommand('wallstack', ['--version']);
          checks.push({
            name: 'WallStack CLI on PATH (required for `wallstack hook`)',
            status: wsRes.ok ? 'pass' : 'warn',
            detail: wsRes.ok
              ? `v${wsRes.output}`
              : 'not found in PATH (install globally with `npm i -g wallstack`, or run `wallstack init --copy-hooks`)'
          });
        }
      }
    }
  } else {
    checks.push({
      name: '.codex/hooks.json',
      status: 'warn',
      detail: 'Not present in target directory (run `wallstack init`)'
    });
  }

  // Check .codex/config.toml feature flags
  const configTomlPath = path.join(targetDir, '.codex', 'config.toml');
  if (fs.existsSync(configTomlPath)) {
    try {
      const parsed = parseToml(fs.readFileSync(configTomlPath, 'utf8'));
      const hooksEnabled = parsed?.features?.hooks === true || parsed?.features?.plugin_hooks === true;
      checks.push({
        name: '.codex/config.toml ([features].hooks)',
        status: hooksEnabled ? 'pass' : 'warn',
        detail: hooksEnabled
          ? 'Native Codex hooks feature enabled'
          : 'Enable `[features] hooks = true` (or run `wallstack init`)'
      });
    } catch (err) {
      checks.push({
        name: '.codex/config.toml',
        status: 'fail',
        detail: `TOML parse error: ${err.message}`
      });
    }
  } else {
    checks.push({
      name: '.codex/config.toml',
      status: 'warn',
      detail: 'Not present locally (run `wallstack init` or configure `~/.codex/config.toml`)'
    });
  }

  // Check .codex/agents/*.toml
  const agentsDir = path.join(targetDir, '.codex', 'agents');
  if (fs.existsSync(agentsDir)) {
    const tomlFiles = fs
      .readdirSync(agentsDir)
      .filter((f) => !isIgnoredFsEntry(f) && f.endsWith('.toml'));
    const errors = [];
    for (const file of tomlFiles) {
      try {
        const parsed = parseToml(fs.readFileSync(path.join(agentsDir, file), 'utf8'));
        for (const req of ['name', 'description', 'developer_instructions']) {
          if (!parsed[req]) errors.push(`${file} missing "${req}"`);
        }
      } catch (err) {
        errors.push(`${file}: ${err.message}`);
      }
    }
    checks.push({
      name: '.codex/agents/*.toml',
      status: errors.length === 0 && tomlFiles.length > 0 ? 'pass' : 'fail',
      detail:
        errors.length === 0
          ? `${tomlFiles.length} valid Codex V2 subagent(s)`
          : errors.join('; ')
    });
  } else {
    checks.push({
      name: '.codex/agents/*.toml',
      status: 'warn',
      detail: 'No .codex/agents directory found'
    });
  }

  // Check .agents/skills/
  const skillsDir = path.join(targetDir, '.agents', 'skills');
  if (fs.existsSync(skillsDir)) {
    const dirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !isIgnoredFsEntry(d.name));
    const validCount = dirs.filter((d) =>
      fs.existsSync(path.join(skillsDir, d.name, 'SKILL.md'))
    ).length;
    const explicitOnlyCount = dirs.filter((d) => {
      const policyPath = path.join(skillsDir, d.name, 'agents', 'openai.yaml');
      return (
        fs.existsSync(policyPath) &&
        /allow_implicit_invocation\s*:\s*false\b/.test(fs.readFileSync(policyPath, 'utf8'))
      );
    }).length;
    checks.push({
      name: '.agents/skills/',
      status: validCount > 0 ? 'pass' : 'warn',
      detail: `${validCount} skill(s) discovered (${explicitOnlyCount} explicit-only via agents/openai.yaml)`
    });
  } else {
    checks.push({
      name: '.agents/skills/',
      status: 'warn',
      detail: 'No .agents/skills directory found'
    });
  }

  try {
    readWallstackConfig(targetDir);
    const detail = fs.existsSync(path.join(targetDir, '.wallstack', 'config.json'))
      ? 'Valid .wallstack/config.json'
      : 'No .wallstack/config.json, using defaults';
    checks.push({ name: 'WallStack configuration', status: 'pass', detail });
  } catch (err) {
    checks.push({ name: 'WallStack configuration', status: 'fail', detail: err.message });
  }

  // Check .wallstack/walls.json (Layer-0 Architecture Walls)
  const wallsPath = path.join(targetDir, '.wallstack', 'walls.json');
  if (fs.existsSync(wallsPath)) {
    const wallsDoc = readJsonSafe(wallsPath);
    const validWalls = Boolean(wallsDoc && Array.isArray(wallsDoc.rules));
    checks.push({
      name: '.wallstack/walls.json (Layer-0 Walls)',
      status: validWalls ? 'pass' : 'fail',
      detail: validWalls
        ? `${wallsDoc.rules.length} architecture rule(s) configured`
        : 'Invalid JSON or missing "rules" array'
    });
  } else {
    checks.push({
      name: '.wallstack/walls.json (Layer-0 Walls)',
      status: 'warn',
      detail: 'Not configured (run `wallstack walls init` to enforce Layer-0 boundaries)'
    });
  }

  const ok = checks.every((c) => c.status !== 'fail');
  return { targetDir, ok, checks };
}

export function formatDoctorReport(report) {
  const icons = { pass: 'PASS', warn: 'WARN', fail: 'FAIL' };
  const lines = [`WallStack Doctor — ${report.targetDir}`, ''];
  for (const check of report.checks) {
    lines.push(`  [${icons[check.status]}] ${check.name}: ${check.detail}`);
  }
  lines.push('', report.ok ? 'Doctor check passed.' : 'Doctor found blocking issue(s).');
  return `${lines.join('\n')}\n`;
}
