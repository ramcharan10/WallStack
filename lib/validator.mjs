import fs from 'node:fs';
import path from 'node:path';
import { isIgnoredFsEntry, PACKAGE_ROOT, readJsonSafe } from './paths.mjs';
import { parseToml } from './toml.mjs';
import { checkWalls } from './walls.mjs';

const VALID_SANDBOX_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access']);
const VALID_REASONING_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh']);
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
const EXPLICIT_ONLY_SKILLS = [
  'arena',
  'architect',
  'babysit',
  'compound',
  'handoff',
  'perf',
  'security',
  'ship'
];
const VALID_CODEX_HOOK_EVENTS = new Set([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'SessionEnd'
]);

function countLines(filePath) {
  const lines = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

export function parseFrontmatter(markdown) {
  const match = markdown.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) return null;
  const meta = {};
  for (const line of match[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon === -1) continue;
    const key = trimmed.slice(0, colon).trim();
    const val = trimmed.slice(colon + 1).trim().replace(/^['"]|['"]$/g, '');
    meta[key] = val;
  }
  return meta;
}

const REQUIRED_GITIGNORE_ENTRIES = [
  'research/',
  'references/',
  '.env',
  '.npmrc',
  '.codex/auth.json',
  '.codex/sessions/',
  '.claude/',
  '.cursor/',
  '.gemini/',
  '*.local'
];

const PRIVACY_PATTERNS = [
  { label: 'hardcoded macOS/Linux home path', regex: new RegExp('(?:^|[\\s"\'`(=])/(?:Users|home)/[A-Za-z0-9._-]+/') },
  { label: 'hardcoded Windows home path', regex: new RegExp('[A-Za-z]:\\\\Users\\\\[A-Za-z0-9._-]+\\\\') },
  { label: 'OpenAI/API key pattern', regex: new RegExp('\\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}\\b') },
  { label: 'GitHub PAT', regex: new RegExp('\\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\\b') },
  { label: 'npm token', regex: new RegExp('\\bnpm_[A-Za-z0-9]{20,}\\b') },
  { label: 'AWS access key ID', regex: new RegExp('\\bAKIA[0-9A-Z]{16}\\b') },
  { label: 'private key block', regex: new RegExp('-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----') }
];

function checkPrivacyHygiene(root, pkg, errors) {
  const gitignorePath = path.join(root, '.gitignore');
  if (fs.existsSync(gitignorePath)) {
    const ignoredLines = new Set(
      fs.readFileSync(gitignorePath, 'utf8').replace(/\r\n/g, '\n').split('\n').map((l) => l.trim())
    );
    for (const req of REQUIRED_GITIGNORE_ENTRIES) {
      if (!ignoredLines.has(req)) {
        errors.push(`.gitignore missing public-repo hygiene entry: ${req}`);
      }
    }
  }

  const scanRoots = [...new Set([...(Array.isArray(pkg?.files) ? pkg.files : []), '.github/', 'CONTRIBUTING.md'])];
  function walk(abs) {
    if (!fs.existsSync(abs)) return;
    const st = fs.lstatSync(abs);
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        if (entry.name === '.DS_Store' || entry.name.startsWith('._')) {
          errors.push(`Packaged directory contains OS metadata file: ${path.relative(root, path.join(abs, entry.name))}`);
          continue;
        }
        walk(path.join(abs, entry.name));
      }
      return;
    }
    if (!st.isFile()) return;
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) return;
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (rel === 'lib/validator.mjs') return;
    const text = buf.toString('utf8');
    for (const { label, regex } of PRIVACY_PATTERNS) {
      if (regex.test(text)) {
        errors.push(`Privacy hygiene check failed (${label}) in ${rel}`);
      }
    }
  }
  for (const rel of scanRoots) walk(path.join(root, rel));
}

function checkInternalRefs(filePath, rootDir, errors) {
  const content = fs.readFileSync(filePath, 'utf8');
  const refRegex = /`((?:playbooks|docs\/contracts|templates)\/[a-zA-Z0-9._-]+\.(?:md|json))`/g;
  let match;
  while ((match = refRegex.exec(content)) !== null) {
    const rel = match[1];
    if (!fs.existsSync(path.join(rootDir, rel))) {
      errors.push(`Dead internal reference in ${path.relative(rootDir, filePath)}: \`${rel}\``);
    }
  }
}

export function runValidate(repoRootInput = PACKAGE_ROOT) {
  const root = path.resolve(repoRootInput);
  const errors = [];
  const checks = [];

  // 1. Validate required JSON files & Codex plugin sync
  const jsonFiles = [
    'package.json',
    'plugin.json',
    '.codex-plugin/plugin.json',
    '.agents/plugins/marketplace.json',
    '.codex/hooks.json',
    'templates/wallstack-config.json',
    'templates/tasks.template.json',
    'templates/walls.template.json',
    '.wallstack/walls.json',
    'evals/tasks.sample.json'
  ];
  for (const rel of jsonFiles) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing required file: ${rel}`);
      continue;
    }
    const parsed = readJsonSafe(full);
    if (!parsed) {
      errors.push(`Invalid JSON in ${rel}`);
    }
  }

  for (const rel of ['templates/feature-map.template.md', 'templates/state-machine.template.mjs']) {
    if (!fs.existsSync(path.join(root, rel))) {
      errors.push(`Missing required template: ${rel}`);
    }
  }
  const rootPluginPath = path.join(root, 'plugin.json');
  const codexPluginPath = path.join(root, '.codex-plugin', 'plugin.json');
  if (fs.existsSync(rootPluginPath) && fs.existsSync(codexPluginPath)) {
    const a = fs.readFileSync(rootPluginPath, 'utf8');
    const b = fs.readFileSync(codexPluginPath, 'utf8');
    if (a !== b) {
      errors.push('plugin.json and .codex-plugin/plugin.json are out of sync');
    }
    const parsed = readJsonSafe(codexPluginPath);
    if (parsed) {
      for (const field of ['displayName', 'shortDescription', 'longDescription', 'developerName', 'category']) {
        if (!parsed.interface?.[field]) {
          errors.push(`.codex-plugin/plugin.json missing interface.${field}`);
        }
      }
      if (parsed.hooks !== './.codex/hooks.json') {
        errors.push('.codex-plugin/plugin.json must declare "hooks": "./.codex/hooks.json"');
      }
    }
  }
  checks.push('Codex plugin manifests');

  // 2. Validate .codex/hooks.json strict Codex 0.170 schema
  const hooksJson = readJsonSafe(path.join(root, '.codex', 'hooks.json'));
  if (hooksJson) {
    const unknownTop = Object.keys(hooksJson).filter((k) => !ALLOWED_HOOKS_TOP_KEYS.has(k));
    if (unknownTop.length > 0) {
      errors.push(`.codex/hooks.json has unknown top-level key(s) rejected by Codex 0.170: ${unknownTop.join(', ')}`);
    }
    if (!hooksJson.hooks || typeof hooksJson.hooks !== 'object' || Array.isArray(hooksJson.hooks)) {
      errors.push('.codex/hooks.json must wrap all events under a top-level "hooks" object');
    } else {
      for (const [event, groups] of Object.entries(hooksJson.hooks)) {
        if (!VALID_CODEX_HOOK_EVENTS.has(event)) {
          errors.push(`.codex/hooks.json unknown hook event "${event}"`);
        }
        if (!Array.isArray(groups)) {
          errors.push(`.codex/hooks.json hooks.${event} must be an array`);
          continue;
        }
        for (const [gi, group] of groups.entries()) {
          if (!group || typeof group !== 'object' || Array.isArray(group)) {
            errors.push(`.codex/hooks.json hooks.${event}[${gi}] must be an object`);
            continue;
          }
          const unknownGroupKeys = Object.keys(group).filter((k) => !ALLOWED_HOOK_GROUP_KEYS.has(k));
          if (unknownGroupKeys.length > 0) {
            errors.push(
              `.codex/hooks.json hooks.${event}[${gi}] has unknown key(s) rejected by Codex 0.170: ${unknownGroupKeys.join(', ')}`
            );
          }
          for (const [hi, h] of (group.hooks || []).entries()) {
            const unknownHandlerKeys = Object.keys(h || {}).filter(
              (k) => !ALLOWED_COMMAND_HANDLER_KEYS.has(k)
            );
            if (unknownHandlerKeys.length > 0) {
              errors.push(
                `.codex/hooks.json hooks.${event}[${gi}].hooks[${hi}] has unknown handler key(s) rejected by Codex 0.170: ${unknownHandlerKeys.join(', ')}`
              );
            }
            if (
              h?.additionalContextLimit !== undefined &&
              (!Number.isInteger(h.additionalContextLimit) || h.additionalContextLimit < 0)
            ) {
              errors.push(
                `.codex/hooks.json hooks.${event}[${gi}].hooks[${hi}].additionalContextLimit must be a non-negative integer`
              );
            }
            const m = typeof h.command === 'string' && h.command.match(/(\.codex\/hooks\/[^\s]+)/);
            if (m && !fs.existsSync(path.join(root, m[1]))) {
              errors.push(`Hook script missing for ${event}: ${m[1]}`);
            }
          }
        }
      }
    }
  }
  checks.push('Codex 0.170 hooks');

  // 3. Validate .codex/agents/*.toml (exactly 5 bounded agents)
  const agentsDir = path.join(root, '.codex', 'agents');
  if (!fs.existsSync(agentsDir)) {
    errors.push('Missing .codex/agents directory');
  } else {
    const tomlFiles = fs
      .readdirSync(agentsDir)
      .filter((f) => !isIgnoredFsEntry(f) && f.endsWith('.toml'));
    if (tomlFiles.length !== 5) {
      errors.push(`Expected exactly 5 bounded Codex agents, found ${tomlFiles.length}`);
    }
    for (const file of tomlFiles) {
      const full = path.join(agentsDir, file);
      try {
        const parsed = parseToml(fs.readFileSync(full, 'utf8'));
        for (const req of ['name', 'description', 'developer_instructions']) {
          if (typeof parsed[req] !== 'string' || !parsed[req].trim()) {
            errors.push(`.codex/agents/${file} missing required string "${req}"`);
          }
        }
        if (parsed.sandbox_mode && !VALID_SANDBOX_MODES.has(parsed.sandbox_mode)) {
          errors.push(`.codex/agents/${file} invalid sandbox_mode "${parsed.sandbox_mode}"`);
        }
        if (
          parsed.model_reasoning_effort &&
          !VALID_REASONING_EFFORTS.has(parsed.model_reasoning_effort)
        ) {
          errors.push(
            `.codex/agents/${file} invalid model_reasoning_effort "${parsed.model_reasoning_effort}"`
          );
        }
      } catch (err) {
        errors.push(`.codex/agents/${file} TOML parse error: ${err.message}`);
      }
    }
  }
  checks.push('Codex TOML agents (5)');

  // 4. Validate .agents/skills/*/SKILL.md (exactly 16 skills, <=160 lines each)
  const skillsDir = path.join(root, '.agents', 'skills');
  if (!fs.existsSync(skillsDir)) {
    errors.push('Missing .agents/skills directory');
  } else {
    const skillDirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !isIgnoredFsEntry(d.name))
      .map((d) => d.name);

    if (skillDirs.length !== 16) {
      errors.push(`Expected exactly 16 Codex Agent Skills, found ${skillDirs.length}`);
    }

    for (const dirName of skillDirs) {
      const skillFile = path.join(skillsDir, dirName, 'SKILL.md');
      if (!fs.existsSync(skillFile)) {
        errors.push(`Missing SKILL.md in .agents/skills/${dirName}`);
        continue;
      }
      const content = fs.readFileSync(skillFile, 'utf8');
      const fm = parseFrontmatter(content);
      if (!fm) {
        errors.push(`.agents/skills/${dirName}/SKILL.md missing YAML frontmatter`);
      } else {
        if (fm.name !== dirName) {
          errors.push(
            `.agents/skills/${dirName}/SKILL.md frontmatter name "${fm.name}" does not match folder "${dirName}"`
          );
        }
        if (!fm.description || fm.description.length < 20) {
          errors.push(`.agents/skills/${dirName}/SKILL.md description is missing or too vague`);
        }
      }

      const lines = countLines(skillFile);
      if (lines > 160) {
        errors.push(
          `.agents/skills/${dirName}/SKILL.md exceeds 160-line anti-bloat budget (${lines} lines)`
        );
      }

      const policyFile = path.join(skillsDir, dirName, 'agents', 'openai.yaml');
      const policyText = fs.existsSync(policyFile) ? fs.readFileSync(policyFile, 'utf8') : '';
      const hasExplicitPolicy = /allow_implicit_invocation\s*:\s*false\b/.test(policyText);
      if (EXPLICIT_ONLY_SKILLS.includes(dirName) && !hasExplicitPolicy) {
        errors.push(
          `.agents/skills/${dirName}/agents/openai.yaml must declare "allow_implicit_invocation: false" for Codex`
        );
      }
      if (fm && fm['disable-model-invocation'] === 'true' && !hasExplicitPolicy) {
        errors.push(
          `.agents/skills/${dirName}/SKILL.md sets disable-model-invocation: true (ignored by Codex); add agents/openai.yaml with allow_implicit_invocation: false`
        );
      }
      checkInternalRefs(skillFile, root, errors);
    }
  }
  checks.push('Agent Skills (16, <=160 lines, 8 explicit-only openai.yaml)');

  // 5. Validate playbooks/*.md (exactly 10 playbooks, <=90 lines each)
  const playbooksDir = path.join(root, 'playbooks');
  if (!fs.existsSync(playbooksDir)) {
    errors.push('Missing playbooks directory');
  } else {
    const pbFiles = fs
      .readdirSync(playbooksDir)
      .filter((f) => !isIgnoredFsEntry(f) && f.endsWith('.md'));
    if (pbFiles.length !== 10) {
      errors.push(`Expected exactly 10 playbooks, found ${pbFiles.length}`);
    }
    for (const file of pbFiles) {
      const full = path.join(playbooksDir, file);
      const lines = countLines(full);
      if (lines > 90) {
        errors.push(`playbooks/${file} exceeds 90-line budget (${lines} lines)`);
      }
      checkInternalRefs(full, root, errors);
    }
  }
  checks.push('Playbooks (10, <=90 lines)');

  // 6. Validate AGENTS.md & AGENTS.template.md <= 40 lines (project budget)
  for (const rel of ['AGENTS.md', 'templates/AGENTS.template.md']) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing ${rel}`);
    } else {
      const lines = countLines(full);
      if (lines > 40) {
        errors.push(`${rel} exceeds 40-line project budget (${lines} lines)`);
      }
    }
  }
  checks.push('AGENTS.md budget (<=40 lines)');

  // 7. Validate zero runtime dependencies in package.json
  const pkg = readJsonSafe(path.join(root, 'package.json'));
  if (pkg?.dependencies && Object.keys(pkg.dependencies).length > 0) {
    errors.push('package.json must maintain zero runtime dependencies');
  }
  checks.push('Zero runtime dependencies');

  // 8. Validate Layer-0 Architecture Walls self-check
  try {
    const wallReport = checkWalls(root);
    if (wallReport.configured && !wallReport.ok) {
      for (const v of wallReport.violations) {
        errors.push(`Wall violation [${v.ruleId}] at ${v.file}:${v.line}: ${v.message}`);
      }
    }
  } catch (err) {
    errors.push(`Walls validation error: ${err.message}`);
  }
  checks.push('Layer-0 Architecture Walls');

  // 9. Public GitHub & npm privacy hygiene check
  checkPrivacyHygiene(root, pkg, errors);
  checks.push('Public privacy & gitignore hygiene');

  return {
    ok: errors.length === 0,
    root,
    checks,
    errors
  };
}

export function formatValidateResult(res) {
  const lines = [`WallStack Validate — ${res.ok ? 'PASS' : 'FAIL'}`, `Root: ${res.root}`];
  lines.push(`Checks: ${res.checks.join(', ')}`);
  if (res.errors.length > 0) {
    lines.push('', 'Errors:');
    for (const err of res.errors) {
      lines.push(`  - ${err}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
