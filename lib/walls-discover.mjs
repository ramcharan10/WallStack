import fs from 'node:fs';
import path from 'node:path';
import { extractImports, matchesAnyGlob, normalizePosix, SKIP_DIRS } from '../.codex/hooks/wall-rules.mjs';
import { isIgnoredFsEntry, readJsonSafe, writeJson } from './paths.mjs';
import { WALLS } from '../.codex/hooks/wall-policy.mjs';

const CODE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx',
  '.py', '.go', '.rs'
]);
const TEST_FILE_RE = /(^|\/)(__tests__\/|tests?\/|spec\/|.*(\.test|\.spec|_test)\.[a-z0-9]+$|test_[^/]+\.py$)/i;

// Conventional architectural boundaries checked against real files in the repo.
// Only emitted automatically when both layers exist AND have zero current violations.
const LAYER_CANDIDATES = [
  {
    id: 'no-ui-importing-db',
    from: ['src/ui/**', 'src/components/**', 'src/views/**', 'app/components/**', 'components/**'],
    deny: ['**/db/**', 'src/db/**', 'db/**', '**/database/**', 'src/database/**', '**/prisma/**', 'prisma/**'],
    message: 'UI layer must not import database modules directly.',
    remediation: 'Route data access through a service or repository module.'
  },
  {
    id: 'no-lib-importing-bin',
    from: ['lib/**', 'src/lib/**'],
    deny: ['bin/**', '../bin/**', 'src/bin/**', '../cli/**', 'cli/**'],
    message: 'Core library modules must not import CLI entrypoints.',
    remediation: 'Move shared logic into lib/ and import it from bin/.'
  },
  {
    id: 'no-domain-importing-infra',
    from: ['src/domain/**', 'src/core/**', 'domain/**', 'core/**'],
    deny: ['**/ui/**', '**/components/**', '**/routes/**', '**/controllers/**', '**/db/**', '**/http/**'],
    message: 'Core domain modules must not depend on UI, HTTP, or database layers.',
    remediation: 'Invert the dependency via an explicit interface or service boundary.'
  },
  {
    id: 'no-services-importing-ui',
    from: ['src/services/**', 'services/**'],
    deny: ['**/ui/**', '**/components/**', '**/views/**', '**/pages/**'],
    message: 'Service layer must not import UI components or views.',
    remediation: 'Keep service modules UI-agnostic and return plain data.'
  },
  {
    id: 'no-utils-importing-features',
    from: ['src/utils/**', 'src/shared/**', 'utils/**', 'shared/**'],
    deny: ['**/routes/**', '**/controllers/**', '**/ui/**', '**/components/**', '**/db/**', '**/services/**'],
    message: 'Shared utility modules must not import higher-level application layers.',
    remediation: 'Keep utilities leaf-level or move coupled helpers into the feature module.'
  },
  {
    id: 'no-hooks-importing-internals',
    from: ['.codex/hooks/**'],
    deny: ['lib/**', 'bin/**', '../../lib/**', '../../bin/**'],
    message: 'Codex hooks must remain standalone without importing package internals.',
    remediation: 'Inline the minimal stdlib helper inside the hook module.'
  }
];

function collectCodeFiles(root) {
  const files = [];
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
        const rel = normalizePosix(path.relative(root, path.join(dir, entry.name)));
        if (CODE_EXTS.has(path.extname(rel).toLowerCase())) {
          files.push(rel);
        }
      }
    }
  }
  walk(root);
  return files.sort();
}

function countLines(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines.at(-1) === '') lines.pop();
  return lines.length;
}

function resolveImportCandidates(rel, specifier) {
  const out = [specifier];
  if (specifier.startsWith('.')) {
    out.push(normalizePosix(path.posix.normalize(path.posix.join(path.posix.dirname(rel), specifier))));
  }
  return out;
}

function matchingGlobs(files, globs) {
  return globs.filter((g) => files.some((f) => matchesAnyGlob(f, g)));
}

function detectCodeRoots(sourceFiles) {
  const roots = new Set();
  const preferred = ['src', 'lib', 'app', 'packages', 'server', 'client', 'pkg', 'cmd', 'internal'];
  for (const file of sourceFiles) {
    const top = file.split('/')[0];
    if (file.includes('/') && preferred.includes(top)) {
      roots.add(`${top}/**`);
    }
  }
  if (roots.size > 0) return [...roots].sort();
  if (sourceFiles.length > 0) return ['**/*'];
  return ['src/**'];
}

export function detectVerifyCommand(cwdInput = process.cwd()) {
  const root = path.resolve(cwdInput);
  const pkg = readJsonSafe(path.join(root, 'package.json'));
  const rawTest = typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test.trim() : '';
  const hasRealNodeTest = Boolean(rawTest && !/no test specified/i.test(rawTest));
  if (hasRealNodeTest) {
    if (fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) return { command: 'pnpm test', detected: true, source: 'package.json (pnpm)' };
    if (fs.existsSync(path.join(root, 'yarn.lock'))) return { command: 'yarn test', detected: true, source: 'package.json (yarn)' };
    if (fs.existsSync(path.join(root, 'bun.lock')) || fs.existsSync(path.join(root, 'bun.lockb'))) {
      return { command: 'bun test', detected: true, source: 'package.json (bun)' };
    }
    return { command: 'npm test', detected: true, source: 'package.json' };
  }
  if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'pytest.ini'))) {
    return { command: 'pytest', detected: true, source: 'Python project' };
  }
  if (fs.existsSync(path.join(root, 'go.mod'))) {
    return { command: 'go test ./...', detected: true, source: 'go.mod' };
  }
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) {
    return { command: 'cargo test', detected: true, source: 'Cargo.toml' };
  }
  return { command: 'npm test', detected: false, source: 'default' };
}

export function discoverWalls(cwdInput = process.cwd()) {
  const root = path.resolve(cwdInput);
  const allCode = collectCodeFiles(root);
  const sourceFiles = allCode.filter((f) => !TEST_FILE_RE.test(f));

  const importsByFile = new Map();
  const lineCounts = new Map();
  for (const rel of sourceFiles) {
    let text;
    try {
      const buf = fs.readFileSync(path.join(root, rel));
      if (buf.includes(0)) continue;
      text = buf.toString('utf8');
    } catch {
      continue;
    }
    lineCounts.set(rel, countLines(text));
    importsByFile.set(rel, extractImports(text, rel));
  }

  const rules = [];
  const legacyOpportunities = [];

  for (const cand of LAYER_CANDIDATES) {
    const activeFrom = matchingGlobs(sourceFiles, cand.from);
    const activeDeny = matchingGlobs(sourceFiles, cand.deny);
    if (activeFrom.length === 0 || activeDeny.length === 0) continue;

    let violations = 0;
    for (const rel of sourceFiles) {
      if (!matchesAnyGlob(rel, activeFrom)) continue;
      for (const imp of importsByFile.get(rel) || []) {
        const resolved = resolveImportCandidates(rel, imp.specifier);
        if (resolved.some((r) => matchesAnyGlob(r, activeDeny))) {
          violations++;
        }
      }
    }

    if (violations === 0) {
      rules.push({
        id: cand.id,
        type: 'forbidden-import',
        from: activeFrom,
        deny: activeDeny,
        message: cand.message,
        remediation: cand.remediation
      });
    } else {
      legacyOpportunities.push({
        id: cand.id,
        from: activeFrom,
        deny: activeDeny,
        existingEdges: violations
      });
    }
  }

  // Empirical max-lines rule tailored to existing source files (zero day-1 false positives)
  const codeRoots = detectCodeRoots(sourceFiles);
  const scopedCounts = [...lineCounts.entries()]
    .filter(([rel]) => codeRoots[0] === '**/*' || matchesAnyGlob(rel, codeRoots))
    .map(([, n]) => n)
    .sort((a, b) => a - b);

  const maxExisting = scopedCounts.length > 0 ? scopedCounts.at(-1) : 0;
  const maxLimit = maxExisting <= 450
    ? 450
    : maxExisting <= 1000
      ? Math.ceil(maxExisting / 50) * 50
      : Math.ceil(maxExisting / 100) * 100;

  if (codeRoots[0] !== '**/*') {
    rules.push({
      id: 'max-source-module-lines',
      type: 'max-lines',
      files: codeRoots,
      max: maxLimit,
      message: `Source module exceeds ${maxLimit} lines.`,
      remediation: `Split module by cohesive responsibility to stay <= ${maxLimit} lines.`
    });
  } else if (rules.length === 0) {
    rules.push({
      id: 'max-source-module-lines',
      type: 'max-lines',
      files: ['src/**'],
      max: 450,
      message: 'Source module exceeds 450 lines.',
      remediation: 'Split module by cohesive responsibility before adding more logic.'
    });
  }

  return {
    root,
    filesScanned: sourceFiles.length,
    policy: { version: '1', rules },
    rules,
    legacyOpportunities
  };
}

export function writeDiscoveredWalls(cwdInput = process.cwd(), { force = false } = {}) {
  const root = path.resolve(cwdInput);
  const dest = path.join(root, WALLS);
  const discovered = discoverWalls(root);
  if (fs.existsSync(dest) && !force) {
    return { status: 'skipped', dest, discovered };
  }
  const existed = fs.existsSync(dest);
  writeJson(dest, discovered.policy);
  return { status: existed ? 'updated' : 'created', dest, discovered };
}

export function formatDiscoverReport(report) {
  const lines = [
    `WallStack Walls Discover — ${report.root}`,
    `Source Files Scanned: ${report.filesScanned} | Proposed Rules: ${report.rules.length}`
  ];
  for (const r of report.rules) {
    if (r.type === 'forbidden-import') {
      lines.push(`  + [${r.id}] ${r.from.join(', ')} -/-> ${r.deny.join(', ')}`);
    } else if (r.type === 'max-lines') {
      lines.push(`  + [${r.id}] ${r.files.join(', ')} <= ${r.max} lines`);
    }
  }
  if (report.legacyOpportunities.length > 0) {
    lines.push('', 'Existing boundary crossings (add rule + run `wallstack walls baseline` to lock):');
    for (const opp of report.legacyOpportunities) {
      lines.push(`  ~ [${opp.id}] ${opp.from.join(', ')} -> ${opp.deny.join(', ')} (${opp.existingEdges} existing edge(s))`);
    }
  }
  return `${lines.join('\n')}\n`;
}
