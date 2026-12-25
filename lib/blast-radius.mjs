import fs from 'node:fs';
import path from 'node:path';
import { isIgnoredFsEntry, safeGit } from './paths.mjs';
import { extractImports } from './walls.mjs';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.wallstack', 'dist', 'build', 'coverage']);
const TEST_FILE_PATTERN = /(^|\/)(__tests__\/|tests?\/|spec\/|.*(\.test|\.spec|_test)\.[a-z0-9]+$|test_[^/]+\.py$)/i;
const HIGH_RISK_SURFACE_PATTERN = /^(bin\/|\.codex\/hooks\/|package\.json$|plugin\.json$|\.codex\/hooks\.json$|templates\/)|(?:schema|migration|\.sql$|auth|security)/i;
const UI_HOOK_CLI_PATTERN = /^(bin\/|\.codex\/hooks\/|app\/|pages\/|src\/(?:ui|components|routes)\/)/i;

function normalizePosix(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isCodeFile(rel) {
  return /\.(?:[cm]?[jt]sx?|py|go|rs)$/i.test(rel);
}

function collectRepoFiles(rootDir) {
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

function collectChangedFiles(rootDir, baseRef) {
  const files = new Set();
  if (baseRef) {
    const out = safeGit(rootDir, ['diff', '--name-only', `${baseRef}...HEAD`]);
    if (out) {
      for (const line of out.split('\n')) {
        const clean = normalizePosix(line.trim());
        if (clean && !clean.startsWith('.wallstack/')) files.add(clean);
      }
    }
    return [...files].sort();
  }

  const porcelain = safeGit(rootDir, ['status', '--porcelain', '--untracked-files=all']);
  if (!porcelain) return [];
  for (const rawLine of porcelain.split('\n')) {
    if (!rawLine || rawLine.length < 4) continue;
    let filePart = rawLine.slice(3).trim();
    if (filePart.includes(' -> ')) filePart = filePart.split(' -> ').pop().trim();
    filePart = filePart.replace(/^"|"$/g, '');
    if (isIgnoredFsEntry(path.basename(filePart))) continue;
    const norm = normalizePosix(filePart);
    if (!norm.startsWith('.wallstack/')) files.add(norm);
  }
  return [...files].sort();
}

function extractExports(content, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const symbols = new Set();
  const lines = content.replace(/\r\n/g, '\n').split('\n');

  for (const line of lines) {
    if (['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'].includes(ext)) {
      const m = line.match(/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class|type|interface)\s+([A-Za-z0-9_$]+)/);
      if (m) symbols.add(m[1]);
    } else if (ext === '.py') {
      const m = line.match(/^(?:def|class)\s+([A-Za-z0-9_]+)/);
      if (m && !m[1].startsWith('_')) symbols.add(m[1]);
    } else if (ext === '.go') {
      const m = line.match(/^func\s+(?:\([^)]+\)\s+)?([A-Z][A-Za-z0-9_]*)/);
      if (m) symbols.add(m[1]);
    } else if (ext === '.rs') {
      const m = line.match(/^pub\s+(?:async\s+)?(?:fn|struct|enum)\s+([A-Za-z0-9_]+)/);
      if (m) symbols.add(m[1]);
    }
  }
  return [...symbols].sort();
}

function stemOf(relPath) {
  return path.posix.basename(relPath).replace(/(\.test|\.spec|_test)?\.[a-z0-9]+$/i, '');
}

function resolveImportCandidates(importerRel, specifier, allFilesSet) {
  const hits = new Set();
  if (specifier.startsWith('.')) {
    const base = normalizePosix(path.posix.normalize(path.posix.join(path.posix.dirname(importerRel), specifier)));
    const variants = [
      base,
      `${base}.mjs`, `${base}.js`, `${base}.ts`, `${base}.tsx`, `${base}.jsx`, `${base}.py`,
      `${base}/index.mjs`, `${base}/index.js`, `${base}/index.ts`
    ];
    for (const v of variants) {
      if (allFilesSet.has(v)) hits.add(v);
    }
  }
  return hits;
}

export function runBlastRadius(cwdInput = process.cwd(), options = {}) {
  const root = path.resolve(cwdInput);
  const baseRef = typeof options.baseRef === 'string' && options.baseRef.trim() ? options.baseRef.trim() : null;
  const changedFiles = collectChangedFiles(root, baseRef);
  const repoFiles = collectRepoFiles(root);
  const allFilesSet = new Set(repoFiles);

  // Build reverse importer map across all code files
  const reverseImporters = new Map();
  const unresolvedImports = [];
  const testFiles = repoFiles.filter((f) => TEST_FILE_PATTERN.test(f));

  for (const rel of repoFiles) {
    if (!isCodeFile(rel)) continue;
    let content;
    try {
      content = fs.readFileSync(path.join(root, rel), 'utf8');
    } catch {
      continue;
    }
    for (const imp of extractImports(content, rel)) {
      const resolved = resolveImportCandidates(rel, imp.specifier, allFilesSet);
      if (!resolved.size && !imp.specifier.startsWith('node:')) {
        unresolvedImports.push({file:rel, specifier:imp.specifier, kind:imp.specifier.startsWith('.') ? 'relative' : 'external-or-alias'});
      }
      for (const target of resolved) {
        if (!reverseImporters.has(target)) reverseImporters.set(target, new Set());
        reverseImporters.get(target).add(rel);
      }
    }
  }

  const changedDetails = [];
  const highRiskSurfaces = [];
  const testCoverageGaps = [];
  const allImporters = new Set();

  for (const file of changedFiles) {
    const abs = path.join(root, file);
    const exists = fs.existsSync(abs) && fs.statSync(abs).isFile();
    const exports = exists && isCodeFile(file) ? extractExports(fs.readFileSync(abs, 'utf8'), file) : [];
    const importers = [...(reverseImporters.get(file) || [])].sort();
    for (const imp of importers) allImporters.add(imp);

    const highRisk = HIGH_RISK_SURFACE_PATTERN.test(file);
    if (highRisk) highRiskSurfaces.push(file);

    if (exists && isCodeFile(file) && !TEST_FILE_PATTERN.test(file)) {
      const stem = stemOf(file);
      const hasImporterTest = importers.some((imp) => TEST_FILE_PATTERN.test(imp));
      const hasStemTest = testFiles.some((tf) => stemOf(tf) === stem);
      if (!hasImporterTest && !hasStemTest) {
        testCoverageGaps.push(file);
      }
    }

    const likelyTests = testFiles.filter(tf => importers.includes(tf) || stemOf(tf) === stemOf(file));
    changedDetails.push({ file, exports, importers, highRisk, likelyTests });
  }

  const needsLevel5 = changedFiles.some((f) => UI_HOOK_CLI_PATTERN.test(f));
  const recommendedProofLevel = needsLevel5
    ? 'Level 5 (running app / live CLI / hook execution)'
    : 'Level 4 (script/test importing real production code)';

  return {
    root,
    baseRef,
    changedFiles,
    changedDetails,
    unresolvedImports,
    coverageMeasured: false,
    reverseImporterCount: allImporters.size,
    highRiskSurfaces,
    testCoverageGaps,
    recommendedProofLevel
  };
}

export function formatBlastRadiusReport(report) {
  const lines = [
    `WallStack Blast Radius — ${report.root}${report.baseRef ? ` (vs ${report.baseRef})` : ' (working tree)'}`,
    `Changed Files: ${report.changedFiles.length} | Reverse Importers: ${report.reverseImporterCount} | Recommended Proof: ${report.recommendedProofLevel}`
  ];

  lines.push('Test associations use imports and file names. No test coverage was measured.');
  lines.push('Unresolved imports (including packages and aliases): ' + report.unresolvedImports.length);
  for (const edge of report.unresolvedImports.filter(i => i.kind === 'relative')) {
    lines.push('  - ' + edge.file + ' -> ' + edge.specifier);
  }
  if (report.changedFiles.length === 0) {
    lines.push('', 'No changed files detected.');
    return `${lines.join('\n')}\n`;
  }

  if (report.highRiskSurfaces.length > 0) {
    lines.push('', `High-Risk Beyond-Grep Surfaces (${report.highRiskSurfaces.length}):`);
    for (const f of report.highRiskSurfaces) lines.push(`  - ${f}`);
  }

  lines.push('', 'Changed File Impact:');
  for (const d of report.changedDetails) {
    const exp = d.exports.length > 0 ? `exports=[${d.exports.slice(0, 6).join(', ')}]` : 'exports=[]';
    const imp = d.importers.length > 0 ? `importers=[${d.importers.join(', ')}]` : 'importers=[]';
    lines.push(`  - ${d.file} | ${exp} | ${imp}`);
  }

  if (report.testCoverageGaps.length > 0) {
    lines.push('', `Potential Test Coverage Gaps (${report.testCoverageGaps.length}):`);
    for (const f of report.testCoverageGaps) lines.push(`  - ${f}`);
  }

  return `${lines.join('\n')}\n`;
}
