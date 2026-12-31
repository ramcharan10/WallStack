import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runGarden } from './garden.mjs';
import { readJsonSafe, safeGit, writeJson } from './paths.mjs';
import { checkWalls } from './walls.mjs';
import { registeredWorktrees } from './worktree.mjs';

const SLUG_RE = /^[a-z0-9][a-z0-9-_]{1,48}$/;
const SLOT_LETTERS = ['a', 'b', 'c'];
const CONTAMINATION_WORDS_RE = /\b(?:eval|evaluation|judge|judging|benchmark|candidate|arena)\b/gi;

function validateSlug(slug) {
  if (!slug || !SLUG_RE.test(slug)) {
    throw new Error(
      `Invalid arena slug "${slug || ''}". Use lowercase letters, digits, hyphens, or underscores (2-49 chars).`
    );
  }
}

function sanitizeBriefText(raw) {
  return String(raw || '')
    .replace(CONTAMINATION_WORDS_RE, 'task')
    .trim();
}

function runShellCheck(command, cwd) {
  if (!command) return { passed: true, exitCode: 0, output: '' };
  try {
    const out = execSync(command, { cwd, encoding: 'utf8', stdio: 'pipe' });
    return { passed: true, exitCode: 0, output: out };
  } catch (err) {
    return {
      passed: false,
      exitCode: typeof err.status === 'number' ? err.status : 1,
      output: `${err.stdout || ''}${err.stderr || ''}`
    };
  }
}

function measureChurn(cwd, baseRef) {
  const out = safeGit(cwd, ['diff', '--numstat', baseRef]) || '';
  let added = 0;
  let deleted = 0;
  for (const line of out.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const a = Number.parseInt(parts[0], 10);
    const d = Number.parseInt(parts[1], 10);
    if (!Number.isNaN(a)) added += a;
    if (!Number.isNaN(d)) deleted += d;
  }
  return { added, deleted, total: added + deleted };
}

function buildBlindPacket(title, orderedEntries, brief) {
  const lines = [
    `# ${title}`,
    '',
    'Score every option independently against the task brief using exact code evidence.',
    'Do NOT favor longer diffs or assume option ordering implies quality.',
    '',
    '## Task Brief',
    brief,
    ''
  ];

  orderedEntries.forEach((entry, idx) => {
    const label = `Option ${idx + 1}`;
    lines.push(
      `## ${label}`,
      `- Verify: ${entry.verifyPassed ? 'PASS' : 'FAIL'} | Walls: ${entry.wallsOk ? 'PASS' : 'FAIL'} | Holdout: ${entry.holdoutChecked ? (entry.holdoutPassed ? 'PASS' : 'FAIL') : 'n/a'} | Garden Entropy: ${entry.gardenEntropy} | Churn: +${entry.churn.added}/-${entry.churn.deleted}`,
      '',
      '```diff',
      entry.diff ? entry.diff.slice(0, 6000) : '(no diff)',
      '```',
      ''
    );
  });

  return `${lines.join('\n')}\n`;
}

export function initArena(slug, options = {}) {
  validateSlug(slug);
  const cwd = path.resolve(options.cwd || process.cwd());
  if (safeGit(cwd, ['rev-parse', '--is-inside-work-tree']) === null) {
    throw new Error('`wallstack arena init` requires a Git repository.');
  }

  const sanitizedBrief = sanitizeBriefText(options.brief);
  if (!sanitizedBrief) {
    throw new Error('Missing non-empty --brief "<task description>".');
  }

  const count = Math.min(3, Math.max(2, Number(options.candidates) || 2));
  const base = options.base || 'HEAD';
  const baseSha = (safeGit(cwd, ['rev-parse', base]) || '').trim();
  if (!baseSha) {
    throw new Error(`Invalid base ref "${base}".`);
  }

  const arenaDir = path.join(cwd, '.wallstack', 'arena', slug);
  const manifestPath = path.join(arenaDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    throw new Error(`Arena "${slug}" already exists at ${arenaDir}. Run cleanup first or pick a new slug.`);
  }

  fs.mkdirSync(arenaDir, { recursive: true });
  const slots = [];
  const cfg = readJsonSafe(path.join(cwd, '.wallstack', 'config.json')) || {};
  const verifyCmd = options.verifyCmd || cfg.verifyCommand || 'npm test';
  const holdoutCmd = options.holdoutCmd || null;

  for (let i = 0; i < count; i++) {
    const letter = SLOT_LETTERS[i];
    const slotId = `slot-${letter}`;
    const branch = `arena/${slug}-${letter}`;
    const worktreePath = path.join(arenaDir, slotId);

    execFileSync('git', ['worktree', 'add', '-b', branch, worktreePath, baseSha], {
      cwd,
      stdio: 'ignore'
    });

    // Write sanitized task brief inside slot (untracked, zero meta-leakage words).
    fs.writeFileSync(path.join(worktreePath, 'BRIEF.md'), `# Task Brief\n\n${sanitizedBrief}\n`, 'utf8');
    slots.push({ slotId, branch, worktreePath });
  }

  const manifest = {
    slug,
    createdAt: new Date().toISOString(),
    baseRef: base,
    baseSha,
    brief: sanitizedBrief,
    verifyCmd,
    holdoutCmd,
    slots
  };
  writeJson(manifestPath, manifest);
  return { arenaDir, manifestPath, manifest };
}

export function scoreArena(slug, options = {}) {
  validateSlug(slug);
  const cwd = path.resolve(options.cwd || process.cwd());
  const arenaDir = path.join(cwd, '.wallstack', 'arena', slug);
  const manifestPath = path.join(arenaDir, 'manifest.json');
  const manifest = readJsonSafe(manifestPath);
  if (!manifest || !Array.isArray(manifest.slots)) {
    throw new Error(`Arena manifest not found at ${manifestPath}`);
  }

  const results = [];
  for (const slot of manifest.slots) {
    const slotDir = slot.worktreePath;
    if (!fs.existsSync(slotDir)) {
      throw new Error(`Slot worktree missing: ${slotDir}`);
    }
    const verify = runShellCheck(manifest.verifyCmd, slotDir);
    const walls = checkWalls(slotDir);
    const holdout = manifest.holdoutCmd ? runShellCheck(manifest.holdoutCmd, slotDir) : null;
    const garden = runGarden(slotDir, { diffOnly: true });
    const churn = measureChurn(slotDir, manifest.baseSha);
    const diff = (safeGit(slotDir, ['diff', manifest.baseSha]) || '').trim();

    const deterministicScore =
      (verify.passed ? 40 : 0) +
      (walls.ok ? 25 : 0) +
      (!holdout || holdout.passed ? 20 : 0) +
      Math.max(0, 15 - garden.entropyScore);

    results.push({
      eligible: verify.passed && walls.ok && (!holdout || holdout.passed),
      slotId: slot.slotId,
      branch: slot.branch,
      verifyPassed: verify.passed,
      wallsOk: walls.ok,
      wallViolations: walls.violations.length,
      holdoutChecked: Boolean(holdout),
      holdoutPassed: holdout ? holdout.passed : true,
      gardenEntropy: garden.entropyScore,
      churn,
      deterministicScore,
      diff
    });
  }

  const ranked = [...results].sort(
    (a, b) => b.deterministicScore - a.deterministicScore || a.churn.total - b.churn.total
  );

  const pass1Path = path.join(arenaDir, 'judge-pass-1.md');
  const pass2Path = path.join(arenaDir, 'judge-pass-2.md');
  fs.writeFileSync(pass1Path, buildBlindPacket('Blind Review Packet — Pass 1', results, manifest.brief), 'utf8');
  fs.writeFileSync(
    pass2Path,
    buildBlindPacket('Blind Review Packet — Pass 2 (Position-Swapped)', [...results].reverse(), manifest.brief),
    'utf8'
  );

  const report = {
    slug,
    scoredAt: new Date().toISOString(),
    winnerSlot: ranked.find(r => r.eligible)?.slotId || null,
    results: ranked.map(({ diff: _diff, ...rest }) => rest),
    packets: { pass1: pass1Path, pass2: pass2Path }
  };

  writeJson(path.join(arenaDir, 'score-report.json'), report);
  return report;
}

export function cleanupArena(slug, options = {}) {
  validateSlug(slug);
  const cwd = path.resolve(options.cwd || process.cwd());
  const arenaDir = path.join(cwd, '.wallstack', 'arena', slug);
  const manifestPath = path.join(arenaDir, 'manifest.json');
  const manifest = readJsonSafe(manifestPath);
  if (!manifest || !Array.isArray(manifest.slots)) {
    throw new Error(`Arena manifest not found at ${manifestPath}`);
  }

  // A manifest is editable. Derive ownership from the slug, real path and
  // Git registration, and validate every slot before discarding any candidate.
  const realArena = path.join(fs.realpathSync(cwd), '.wallstack', 'arena', slug);
  if (manifest.slug !== slug || fs.realpathSync(arenaDir) !== realArena ||
      !fs.lstatSync(manifestPath).isFile() || ![2, 3].includes(manifest.slots.length)) {
    throw new Error('Invalid arena slot manifest');
  }
  const registered = registeredWorktrees(cwd);
  const owned = [];
  for (const [i, slot] of manifest.slots.entries()) {
    const slotId = 'slot-' + SLOT_LETTERS[i];
    const branch = 'arena/' + slug + '-' + SLOT_LETTERS[i];
    const worktree = path.join(realArena, slotId);
    if (slot?.slotId !== slotId || slot.branch !== branch || slot.worktreePath !== path.join(arenaDir, slotId)) {
      throw new Error('Invalid arena slot: ' + slotId);
    }
    const entry = registered.find(wt => wt.path === worktree);
    if (!entry && !fs.lstatSync(worktree, { throwIfNoEntry: false })) continue;
    if (entry?.branch !== branch || entry.locked || !fs.lstatSync(worktree, { throwIfNoEntry: false })?.isDirectory() ||
        fs.realpathSync(worktree) !== worktree || process.cwd() === worktree || process.cwd().startsWith(worktree + path.sep)) {
      throw new Error('Cannot verify ownership of arena worktree: ' + slotId);
    }
    owned.push({ slotId, branch, worktree });
  }
  const removedWorktrees = [];
  const removedBranches = [];
  for (const { slotId, branch, worktree } of owned) {
    execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd, stdio: 'pipe' });
    removedWorktrees.push(slotId);
    execFileSync('git', ['branch', '-D', '--', branch], { cwd, stdio: 'pipe' });
    removedBranches.push(branch);
  }

  return { slug, arenaDir, removedWorktrees, removedBranches };
}

export function formatArenaScore(report) {
  const lines = [
    `WallStack Arena Score — ${report.slug}`,
    `Top Deterministic Slot: ${report.winnerSlot || 'none'}`,
    '',
    '| Slot | Score | Verify | Walls | Holdout | Entropy | Churn |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: |'
  ];
  for (const r of report.results) {
    lines.push(
      `| ${r.slotId} | ${r.deterministicScore}/100 | ${r.verifyPassed ? 'PASS' : 'FAIL'} | ${r.wallsOk ? 'PASS' : 'FAIL'} | ${r.holdoutChecked ? (r.holdoutPassed ? 'PASS' : 'FAIL') : 'n/a'} | ${r.gardenEntropy} | +${r.churn.added}/-${r.churn.deleted} |`
    );
  }
  lines.push(
    '',
    `Blind Judge Pass 1: ${report.packets.pass1}`,
    `Blind Judge Pass 2: ${report.packets.pass2}`
  );
  return `${lines.join('\n')}\n`;
}
