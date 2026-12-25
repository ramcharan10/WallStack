import fs from 'node:fs';
import path from 'node:path';
import { copyFileSafe, isIgnoredFsEntry, PACKAGE_ROOT, safeGit } from './paths.mjs';
import { BASELINE, WALLS, edgeKey, readPolicy } from '../.codex/hooks/wall-policy.mjs';
import { normalizePosix, scanFile, SKIP_DIRS } from '../.codex/hooks/wall-rules.mjs';

export { globToRegExp, matchesAnyGlob, extractImports } from '../.codex/hooks/wall-rules.mjs';

function collectRepoFiles(root) {
  const files = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isIgnoredFsEntry(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) walk(file);
      else if (entry.isFile()) files.push(normalizePosix(path.relative(root, file)));
    }
  }
  walk(root);
  return files.sort();
}

function collectChangedFiles(root, commit) {
  const changed = commit ? safeGit(root, ['diff', '--relative', '--name-only', '--no-renames', '-z', commit, '--', '.']) : '';
  const extra = safeGit(root, ['ls-files', '--others', '--exclude-standard', '-z', ...(commit ? [] : ['--cached'])]);
  if (changed === null || extra === null) throw new Error('Cannot determine wall scan scope from Git');
  return [...new Set((changed + extra).split('\0').filter(Boolean))].sort();
}

export function checkWalls(cwdInput = process.cwd(), options = {}) {
  const root = path.resolve(cwdInput);
  const policy = readPolicy(root, options.base);
  const existing = [], introduced = [], removed = [];
  const report = {
    configured: Boolean(policy), ok: true, rulesCount: 0, filesScanned: 0,
    reviewed: Boolean(policy?.reviewed), existing, introduced, removed, violations: introduced
  };
  if (!policy) return report;

  const { rules, commit, entries, isExisting } = policy;
  report.wallsPath = path.join(root, WALLS);
  report.rulesCount = rules.length;
  const selected = Array.isArray(options.files)
    ? options.files.map(normalizePosix)
    : options.diffOnly ? collectChangedFiles(root, commit) : null;
  const targets = new Set(selected || collectRepoFiles(root));
  const remaining = new Map(entries);
  for (const rel of targets) {
    const parts = rel.split('/');
    if (parts.some(isIgnoredFsEntry) || parts.slice(0, -1).some(p => SKIP_DIRS.has(p))) continue;
    const abs = path.join(root, rel);
    if (!fs.lstatSync(abs, { throwIfNoEntry: false })?.isFile()) continue;
    const content = fs.readFileSync(abs);
    if (content.includes(0)) continue;
    report.filesScanned++;
    for (const finding of scanFile(rel, content.toString('utf8'), rules)) {
      remaining.delete(edgeKey(finding));
      if (isExisting(finding)) existing.push(finding);
      else introduced.push(finding);
    }
  }
  for (const entry of remaining.values()) {
    if (!selected || targets.has(entry.file)) removed.push(entry);
  }
  report.ok = introduced.length === 0;
  return report;
}

export function writeWallsBaseline(cwdInput = process.cwd(), { prune = false } = {}) {
  const root = path.resolve(cwdInput);
  const dest = path.join(root, BASELINE);
  const report = checkWalls(root);
  if (!report.configured) throw new Error(`Missing ${WALLS}`);
  if (prune && !report.reviewed) throw new Error('No committed baseline to prune');
  if (!prune && (report.reviewed || fs.existsSync(dest))) throw new Error('Baseline exists. Use walls prune.');
  const edges = new Map();
  for (const finding of prune ? report.existing : report.introduced) {
    if (finding.type !== 'forbidden-import') continue;
    const { ruleId, file, dependency } = finding;
    edges.set(edgeKey(finding), { ruleId, file, dependency });
  }
  const entries = [...edges.values()];
  const content = JSON.stringify({ version: 1, entries }, null, 2) + '\n';
  const tmp = dest + '.tmp';
  fs.writeFileSync(tmp, content, { flag: 'wx' });
  fs.renameSync(tmp, dest);
  return { ok: true, dest, count: entries.length, entries };
}

export function initWalls(cwdInput = process.cwd(), { force = false } = {}) {
  const root = path.resolve(cwdInput);
  const src = path.join(PACKAGE_ROOT, 'templates', 'walls.template.json');
  const dest = path.join(root, WALLS);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const status = copyFileSafe(src, dest, { force });
  return { status, dest };
}

export function formatWallsReport(report) {
  if (!report.configured) {
    return 'WallStack Walls — not configured (.wallstack/walls.json missing). Run `wallstack walls init`.\n';
  }
  const lines = [
    `WallStack Walls — ${report.ok ? 'PASS' : `FAIL (${report.violations.length} violation(s))`}`,
    `Rules: ${report.rulesCount} | Files Scanned: ${report.filesScanned}`
  ];
  for (const name of ['introduced', 'existing', 'removed']) {
    const findings = report[name];
    if (findings.length === 0) continue;
    lines.push('', `${name} (${findings.length})`);
    for (const v of findings) {
      const location = v.line ? `${v.file}:${v.line}` : v.file;
      lines.push(`  [${v.ruleId}] ${location} — ${v.message || v.dependency}`);
      if (v.remediation) lines.push(`    fix: ${v.remediation}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
