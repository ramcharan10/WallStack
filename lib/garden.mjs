import fs from 'node:fs';
import path from 'node:path';
import { auditAgentsMd } from './auditor.mjs';
import { isIgnoredFsEntry, safeGit } from './paths.mjs';
import { checkWalls } from './walls.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.wallstack', 'dist', 'build', 'coverage']);
const SOURCE_DIR_PREFIXES = ['src/', 'lib/', 'bin/', '.codex/hooks/'];
const TEST_FILE_PATTERN = /(^|\/)(__tests__\/|tests?\/|spec\/|.*(\.test|\.spec|_test)\.[a-z0-9]+$|test_[^/]+\.py$)/i;
const SKIP_TEST_PATTERN = /^\s*(?:it|test|describe)\.(?:skip|only)\s*\(|^\s*(?:xit|xtest|xdescribe)\s*\(|^\s*@pytest\.mark\.skip\b|^\s*t\.Skip\s*\(/;
const COMMENT_LINE_PATTERN = /^\s*(?:\/\/|\/\*|\*|#)/;
const SUPPRESSION_PATTERN = /(?:eslint-disable|@ts-ignore|@ts-expect-error|\bnoqa\b|\bnolint\b|\bTODO:|\bHACK:|\bFIXME:|fine for now|do not remove|too risky)/i;

function normalizePosix(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function collectFiles(rootDir) {
  const out = [];
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (isIgnoredFsEntry(entry.name)) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        out.push(normalizePosix(path.relative(rootDir, path.join(dir, entry.name))));
      }
    }
  }
  walk(rootDir);
  return out.sort();
}

function collectChangedFiles(rootDir) {
  const porcelain = safeGit(rootDir, ['status', '--porcelain', '--untracked-files=all']);
  if (!porcelain) return [];
  const files = new Set();
  for (const rawLine of porcelain.split('\n')) {
    if (!rawLine || rawLine.length < 4) continue;
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(' -> ')) filePart = filePart.split(' -> ').pop().trim();
    filePart = filePart.replace(/^"|"$/g, '');
    if (isIgnoredFsEntry(path.basename(filePart))) continue;
    const norm = normalizePosix(filePart);
    if (norm.startsWith('.wallstack/')) continue;
    if (fs.existsSync(path.join(rootDir, norm)) && fs.statSync(path.join(rootDir, norm)).isFile()) {
      files.add(norm);
    }
  }
  return [...files].sort();
}

function isCodeFile(rel) {
  return /\.(?:[cm]?[jt]sx?|py|go|rs)$/i.test(rel);
}

function isScannedSourceDir(rel) {
  if (SOURCE_DIR_PREFIXES.some((prefix) => rel.startsWith(prefix))) return true;
  if (!TEST_FILE_PATTERN.test(rel) && !rel.startsWith('docs/') && !rel.startsWith('templates/')) {
    return isCodeFile(rel);
  }
  return false;
}

function readUtf8Safe(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 1024 * 1024) return null;
    const buf = fs.readFileSync(filePath);
    if (buf.includes(0)) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

export function runGarden(cwdInput = process.cwd(), options = {}) {
  const root = path.resolve(cwdInput);
  const diffOnly = Boolean(options.diffOnly);
  const maxLines = Number.isInteger(options.maxLines) && options.maxLines > 0 ? options.maxLines : 450;

  const files = diffOnly ? collectChangedFiles(root) : collectFiles(root);
  const suppressions = [];
  const skippedTests = [];
  const oversizedFiles = [];

  for (const rel of files) {
    if (!isCodeFile(rel)) continue;
    const content = readUtf8Safe(path.join(root, rel));
    if (content === null) continue;
    const lines = content.replace(/\r\n/g, '\n').split('\n');
    const physicalLines = lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
    const isTest = TEST_FILE_PATTERN.test(rel);

    if (isTest) {
      for (let i = 0; i < lines.length; i++) {
        if (SKIP_TEST_PATTERN.test(lines[i])) {
          skippedTests.push({
            file: rel,
            line: i + 1,
            snippet: lines[i].trim().slice(0, 120)
          });
        }
      }
      continue;
    }

    if (isScannedSourceDir(rel)) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (COMMENT_LINE_PATTERN.test(line) && SUPPRESSION_PATTERN.test(line)) {
          suppressions.push({
            file: rel,
            line: i + 1,
            snippet: line.trim().slice(0, 120)
          });
        }
      }
      if (!rel.startsWith('docs/') && physicalLines > maxLines) {
        oversizedFiles.push({ file: rel, lines: physicalLines, maxLines });
      }
    }
  }

  const walls = checkWalls(root, { diffOnly });
  const wallViolations = walls.violations || [];
  const agents = auditAgentsMd(root);
  const staleReferences = agents.exists ? agents.staleReferences || [] : [];

  const highCount =
    wallViolations.length +
    skippedTests.length +
    suppressions.length +
    staleReferences.length;

  const entropyScore = Math.min(
    100,
    wallViolations.length * 15 +
      skippedTests.length * 15 +
      suppressions.length * 8 +
      staleReferences.length * 10 +
      oversizedFiles.length * 5
  );

  return {
    root,
    diffOnly,
    filesScanned: files.length,
    entropyScore,
    highCount,
    suppressions,
    skippedTests,
    wallViolations,
    staleReferences,
    oversizedFiles
  };
}

export function formatGardenReport(report) {
  const lines = [
    `WallStack Garden — ${report.root}${report.diffOnly ? ' (diff only)' : ''}`,
    `Entropy Score: ${report.entropyScore}/100 (0 = spotless) | High Findings: ${report.highCount} | Files Scanned: ${report.filesScanned}`
  ];

  if (report.wallViolations.length > 0) {
    lines.push('', `Architecture Wall Violations (${report.wallViolations.length}):`);
    for (const v of report.wallViolations) {
      lines.push(`  - [${v.ruleId}] ${v.file}:${v.line}: ${v.message}`);
    }
  }
  if (report.skippedTests.length > 0) {
    lines.push('', `Skipped/Focused Tests (${report.skippedTests.length}):`);
    for (const s of report.skippedTests) {
      lines.push(`  - ${s.file}:${s.line}: ${s.snippet}`);
    }
  }
  if (report.suppressions.length > 0) {
    lines.push('', `Comment suppressions (${report.suppressions.length}):`);
    for (const c of report.suppressions) {
      lines.push(`  - ${c.file}:${c.line}: ${c.snippet}`);
    }
  }
  if (report.staleReferences.length > 0) {
    lines.push('', `Stale AGENTS.md References — Context Rot (${report.staleReferences.length}):`);
    for (const ref of report.staleReferences) {
      lines.push(`  - ${ref}`);
    }
  }
  if (report.oversizedFiles.length > 0) {
    lines.push('', `Oversized Source Files (${report.oversizedFiles.length}):`);
    for (const f of report.oversizedFiles) {
      lines.push(`  - ${f.file}: ${f.lines} lines (limit <= ${f.maxLines})`);
    }
  }
  if (report.entropyScore === 0) {
    lines.push('', 'Garden is spotless — zero entropy detected.');
  }

  return `${lines.join('\n')}\n`;
}
