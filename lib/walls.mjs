import fs from 'node:fs';
import path from 'node:path';
import { copyFileSafe, isIgnoredFsEntry, PACKAGE_ROOT } from './paths.mjs';
import { BASELINE, WALLS, changedSince, edgeKey, reviewContext, scanPaths } from '../.codex/hooks/wall-policy.mjs';
import { normalizePosix, SKIP_DIRS } from '../.codex/hooks/wall-rules.mjs';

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

export function checkWalls(cwdInput = process.cwd(), options = {}) {
  const root = path.resolve(cwdInput);
  const { policy, base } = options.review ?? reviewContext(root, options);
  const existing = [], introduced = [];
  const report = {
    configured: Boolean(policy), ok: true, rulesCount: 0, filesScanned: 0,
    reviewed: Boolean(policy?.reviewed), existing, introduced, removed: [], violations: introduced
  };
  if (!policy) return report;

  const { rules, entries } = policy;
  report.wallsPath = path.join(root, WALLS);
  report.rulesCount = rules.length;
  const selected = Array.isArray(options.files)
    ? options.files.map(normalizePosix)
    : options.diffOnly ? changedSince(root, base?.commit) : null;
  const targets = new Set(selected || collectRepoFiles(root));
  const scan = scanPaths(root, policy, targets);
  report.filesScanned = scan.filesScanned;
  existing.push(...scan.existing);
  introduced.push(...scan.introduced);
  for (const [key, entry] of entries) {
    if (!scan.seen.has(key) && (!selected || targets.has(entry.file))) report.removed.push(entry);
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
