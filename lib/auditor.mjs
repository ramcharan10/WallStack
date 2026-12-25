import fs from 'node:fs';
import path from 'node:path';
import { isIgnoredFsEntry, readJsonSafe } from './paths.mjs';

const OVER_OBEDIENT_PATTERNS = [
  { regex: /\bwrite clean(,|\s+and)?\s+(maintainable\s+)?code\b/i, label: 'Generic platitude ("write clean code")' },
  { regex: /\bfollow (industry )?best practices\b/i, label: 'Generic platitude ("follow best practices")' },
  { regex: /\bmaintain high code quality\b/i, label: 'Generic platitude ("maintain high code quality")' },
  { regex: /\bthink step[- ]by[- ]step\b/i, label: 'Redundant meta-prompt ("think step-by-step")' },
  { regex: /\byou are an expert\b/i, label: 'Persona filler ("you are an expert")' },
  { regex: /[├└]──/, label: 'Static directory tree dump (Codex can discover layout via ls/find)' },
  {
    regex: /\balways ask (?:the )?user before running (?:tests|commands|the dev server|browser)/i,
    label: 'Codex approval-stall trap (AGENTS.md ask-first rules override skills and stall unattended `codex exec`)'
  }
];

function findFirstExisting(dir, candidates) {
  return candidates.find((rel) => fs.existsSync(path.join(dir, rel))) || null;
}

function normalizeProseLine(line) {
  return line
    .replace(/^[\s>*#-]+/, '')
    .replace(/`[^`]+`/g, '')
    .replace(/[*_~[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function detectCrossFileRedundancy(targetDir, agentsContent) {
  const redundant = [];
  const readmePath = path.join(targetDir, 'README.md');
  if (fs.existsSync(readmePath)) {
    const readmeLines = new Set(
      fs
        .readFileSync(readmePath, 'utf8')
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map(normalizeProseLine)
        .filter((l) => l.length >= 35)
    );

    const agentsLines = agentsContent
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .map(normalizeProseLine)
      .filter((l) => l.length >= 35);

    const dupes = [...new Set(agentsLines.filter((l) => readmeLines.has(l)))];
    if (dupes.length >= 2) {
      redundant.push(
        `Cross-file redundancy: ${dupes.length} substantive line(s) in AGENTS.md duplicate README.md. Remove duplicated prose so Codex does not re-read stale summaries.`
      );
    }
  }

  const pkg = readJsonSafe(path.join(targetDir, 'package.json'));
  if (pkg?.dependencies && Object.keys(pkg.dependencies).length > 0) {
    const depNames = Object.keys(pkg.dependencies);
    const mentioned = depNames.filter((dep) => agentsContent.includes(dep));
    if (mentioned.length >= 5) {
      redundant.push(
        `Cross-file redundancy: AGENTS.md enumerates ${mentioned.length} package.json dependencies (Codex already reads package.json).`
      );
    }
  }

  return redundant;
}

function detectStaleCodeReferences(targetDir, agentsContent) {
  const stalePaths = new Set();
  const missingScripts = new Set();
  const pkg = readJsonSafe(path.join(targetDir, 'package.json'));
  const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : null;

  const spanRegex = /`([^`\n]+)`/g;
  let match;
  while ((match = spanRegex.exec(agentsContent)) !== null) {
    const raw = match[1].trim();
    if (!raw) continue;

    const scriptMatch = raw.match(/^npm\s+run\s+([a-zA-Z0-9:_-]+)\b/);
    if (scriptMatch && scripts) {
      const scriptName = scriptMatch[1];
      if (!Object.prototype.hasOwnProperty.call(scripts, scriptName)) {
        missingScripts.add(`npm run ${scriptName}`);
      }
      continue;
    }

    if (
      /\s/.test(raw) ||
      /^[-/~]|^https?:|^\.wallstack\//.test(raw) ||
      /[*<>{}$]/.test(raw) ||
      raw === '.codex/config.toml'
    ) {
      continue;
    }

    if (raw.includes('/') && /\.[a-z0-9]{1,8}$/i.test(raw)) {
      const normalized = raw.replace(/^\.\//, '');
      if (!fs.existsSync(path.join(targetDir, normalized))) {
        stalePaths.add(normalized);
      }
    }
  }

  return {
    stalePaths: [...stalePaths],
    missingScripts: [...missingScripts]
  };
}

export function auditAgentsMd(targetDir, maxLines = 40) {
  const agentsPath = path.join(targetDir, 'AGENTS.md');
  const result = {
    exists: false,
    path: agentsPath,
    lineCount: 0,
    maxLines,
    status: 'missing',
    warnings: [],
    errors: [],
    staleReferences: [],
    hasCommands: false,
    score: 0
  };

  if (!fs.existsSync(agentsPath)) {
    result.warnings.push('No root AGENTS.md found. Run `wallstack init` to scaffold a <=40-line starter.');
    return result;
  }

  result.exists = true;
  const content = fs.readFileSync(agentsPath, 'utf8');
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  result.lineCount = lines.length;

  let score = 20;

  if (result.lineCount > maxLines * 2) {
    result.errors.push(
      `AGENTS.md is ${result.lineCount} lines (hard bloat ceiling: ${maxLines * 2}). Trim redundant lines.`
    );
    score -= 14;
  } else if (result.lineCount > maxLines) {
    result.warnings.push(
      `AGENTS.md is ${result.lineCount} lines (recommended budget: <=${maxLines} lines). Trim inferable repo descriptions.`
    );
    score -= 6;
  }

  for (const { regex, label } of OVER_OBEDIENT_PATTERNS) {
    if (regex.test(content)) {
      result.warnings.push(`Over-Obedient Trap risk: ${label}.`);
      score -= 3;
    }
  }

  result.hasCommands =
    /`[^`]+`/.test(content) &&
    /\b(test|build|lint|typecheck|check|pytest|cargo|go test|npm|pnpm|yarn)\b/i.test(content);
  if (!result.hasCommands) {
    result.warnings.push('AGENTS.md lacks explicit backticked build/test commands.');
    score -= 4;
  }

  const redundancyWarnings = detectCrossFileRedundancy(targetDir, content);
  for (const warning of redundancyWarnings) {
    result.warnings.push(warning);
    score -= 3;
  }

  const { stalePaths, missingScripts } = detectStaleCodeReferences(targetDir, content);
  result.staleReferences = [...stalePaths, ...missingScripts];
  if (result.staleReferences.length > 0) {
    result.warnings.push(
      `Context rot: AGENTS.md references missing path(s)/script(s): ${result.staleReferences.join(', ')}.`
    );
    score -= Math.min(6, result.staleReferences.length * 3);
  }

  result.score = Math.max(0, Math.min(20, score));
  result.status = result.errors.length > 0 ? 'fail' : result.warnings.length > 0 ? 'warn' : 'pass';
  return result;
}

export function runAudit(targetDirInput = process.cwd()) {
  const targetDir = path.resolve(targetDirInput);
  const wallstackConfig = readJsonSafe(path.join(targetDir, '.wallstack', 'config.json')) || {};
  const maxLines = Number.isInteger(wallstackConfig.agentsMdMaxLines)
    ? wallstackConfig.agentsMdMaxLines
    : 40;

  const agents = auditAgentsMd(targetDir, maxLines);

  // Axis 2: Executable Test Oracle (20 pts)
  const pkg = readJsonSafe(path.join(targetDir, 'package.json'));
  const hasNodeTest = Boolean(pkg?.scripts?.test && !pkg.scripts.test.includes('no test specified'));
  const altTestMarker = findFirstExisting(targetDir, [
    'pytest.ini',
    'pyproject.toml',
    'Cargo.toml',
    'go.mod',
    'Makefile',
    'tests',
    'test'
  ]);
  const testScore = hasNodeTest ? 20 : altTestMarker ? 15 : 0;

  // Axis 3: Static Analysis / Type & Lint Sensors (15 pts)
  const staticMarker = findFirstExisting(targetDir, [
    '.wallstack/walls.json',
    'tsconfig.json',
    'eslint.config.js',
    'eslint.config.mjs',
    '.eslintrc.json',
    'biome.json',
    'ruff.toml',
    '.golangci.yml',
    'Cargo.toml'
  ]);
  const hasLintScript = Boolean(pkg?.scripts?.lint || pkg?.scripts?.typecheck || pkg?.scripts?.validate);
  const staticScore = staticMarker || hasLintScript ? 15 : 0;

  // Axis 4: CI / Git Hooks (15 pts)
  const hasCi =
    fs.existsSync(path.join(targetDir, '.github', 'workflows')) ||
    fs.existsSync(path.join(targetDir, '.gitlab-ci.yml')) ||
    fs.existsSync(path.join(targetDir, '.husky')) ||
    fs.existsSync(path.join(targetDir, '.pre-commit-config.yaml'));
  const ciScore = hasCi ? 15 : 0;

  // Axis 5: Codex Harness Integrity (15 pts)
  const hooksJson = readJsonSafe(path.join(targetDir, '.codex', 'hooks.json'));
  const hasValidHooks = Boolean(hooksJson && typeof hooksJson.hooks === 'object' && !Array.isArray(hooksJson.hooks));
  const hasAgents = fs.existsSync(path.join(targetDir, '.codex', 'agents'));
  const hasSkills = fs.existsSync(path.join(targetDir, '.agents', 'skills'));
  const harnessScore = (hasValidHooks ? 5 : 0) + (hasAgents ? 5 : 0) + (hasSkills ? 5 : 0);

  // Axis 6: Skill & State Hygiene (15 pts)
  const hasConfig = fs.existsSync(path.join(targetDir, '.wallstack', 'config.json'));
  const skillsDir = path.join(targetDir, '.agents', 'skills');
  let skillCount = 0;
  if (fs.existsSync(skillsDir)) {
    skillCount = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !isIgnoredFsEntry(d.name)).length;
  }
  const skillBloatWarning = skillCount > 20;
  let hygieneScore = hasConfig ? 10 : 5;
  if (!skillBloatWarning) hygieneScore += 5;

  const axes = [
    { name: 'AGENTS.md Tightness & Signal', score: agents.score, max: 20 },
    { name: 'Executable Test Oracle', score: testScore, max: 20 },
    { name: 'Static Analysis & Lint Sensors', score: staticScore, max: 15 },
    { name: 'Automated CI / Git Hooks', score: ciScore, max: 15 },
    { name: 'Codex Harness Integrity', score: harnessScore, max: 15 },
    { name: 'Skill & State Hygiene', score: hygieneScore, max: 15 }
  ];

  const totalScore = axes.reduce((sum, a) => sum + a.score, 0);
  const recommendations = [];

  for (const err of agents.errors) recommendations.push(`[HIGH] ${err}`);
  for (const warn of agents.warnings) recommendations.push(`[MED] ${warn}`);
  if (testScore === 0) recommendations.push('[HIGH] Add a fast, runnable test command.');
  if (staticScore === 0) recommendations.push('[MED] Add static typing or linting to catch slop at 0 LLM tokens.');
  if (ciScore === 0) recommendations.push('[MED] Add CI workflow or pre-commit hooks for mechanical verification.');
  if (harnessScore < 15) {
    recommendations.push('[LOW] Run `wallstack init` to install Codex 0.170 hooks, TOML agents, and skills.');
  }
  if (skillBloatWarning) {
    recommendations.push(`[HIGH] ${skillCount} skills detected (>20). Trim overlapping skills to prevent context pollution.`);
  }

  return {
    targetDir,
    totalScore,
    maxScore: 100,
    grade: totalScore >= 85 ? 'A' : totalScore >= 70 ? 'B' : totalScore >= 55 ? 'C' : 'D',
    agents,
    skillCount,
    axes,
    recommendations
  };
}

export function formatAuditReport(report) {
  const lines = [
    `WallStack Harness Audit — ${report.targetDir}`,
    `Overall Readiness: ${report.totalScore}/${report.maxScore} (Grade ${report.grade})`,
    ''
  ];

  for (const axis of report.axes) {
    const pad = axis.name.padEnd(32, ' ');
    lines.push(`  ${pad} ${String(axis.score).padStart(2, ' ')}/${axis.max}`);
  }

  lines.push('');
  lines.push(
    `AGENTS.md: ${report.agents.exists ? `${report.agents.lineCount} lines (budget <=${report.agents.maxLines}, status=${report.agents.status})` : 'missing'}`
  );

  if (report.recommendations.length > 0) {
    lines.push('', 'Prioritized Upgrades:');
    for (const rec of report.recommendations) {
      lines.push(`  - ${rec}`);
    }
  } else {
    lines.push('', 'No bloat or harness gaps detected.');
  }

  return `${lines.join('\n')}\n`;
}
