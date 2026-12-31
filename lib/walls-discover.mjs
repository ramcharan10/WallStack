import fs from 'node:fs';
import path from 'node:path';
import { CODE_EXTENSIONS, matchesAnyGlob, scanFile } from '../.codex/hooks/wall-rules.mjs';
import { ignoresCase } from '../.codex/hooks/edit-paths.mjs';
import { isTestPath } from '../.codex/hooks/test-guards.mjs';
import { writeJson } from './paths.mjs';
import { WALLS } from '../.codex/hooks/wall-policy.mjs';
import { inspectProject } from './platforms.mjs';
import { platformRules } from './platform-rules.mjs';
export { detectVerifyCommand } from './platforms.mjs';


// Conventional architectural boundaries checked against real files in the repo.
// Only emitted automatically when both layers exist AND have zero current violations.
const LAYER_CANDIDATES = [
  {
    id: 'no-ui-importing-db',
    from: ['src/ui/**', 'src/components/**', 'src/views/**', 'app/components/**', 'components/**',
      'apps/*/src/components/**', 'packages/*/src/components/**'],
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

function countLines(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines.at(-1) === '') lines.pop();
  return lines.length;
}

function matchingGlobs(files, globs, fold) {
  return globs.filter(g => files.some(f => matchesAnyGlob(f, g, fold)));
}

// Restrict the inferred budget to source extensions. Assets under the same root
// (e.g. CSS, fixtures and image catalogs) were never part of the calibration.
function sourcePatterns(sourceFiles) {
  const patterns = new Set();
  for (const file of sourceFiles) {
    const dirs = file.split('/').slice(0, -1);
    const workspace = dirs.length >= 2 && ['apps', 'packages'].includes(dirs[0])
      ? dirs.splice(0, 2).join('/') + '/' : '';
    const prefix = dirs.length ? dirs[0] + '/**/' : '';
    patterns.add(workspace + prefix + '*' + path.extname(file));
  }
  return patterns.size ? [...patterns].sort() : [...CODE_EXTENSIONS].map(ext => 'src/**/*' + ext);
}

export function discoverWalls(cwdInput = process.cwd(), project = inspectProject(cwdInput)) {
  const { root, files: allCode, platforms, verification } = project;
  const fold = ignoresCase(root);
  const sourceFiles = allCode.filter(f => !isTestPath(f));
  const importFiles = sourceFiles.filter(f => !/\.(?:swift|java|kt)$/.test(f));
  const candidates = platformRules(platforms, sourceFiles);
  for (const cand of LAYER_CANDIDATES) {
    const from = matchingGlobs(importFiles, cand.from, fold);
    const deny = matchingGlobs(importFiles, cand.deny, fold);
    if (from.length && deny.length) candidates.push({ ...cand, type: 'forbidden-import', from, deny });
  }
  const counts = new Map();
  const first = new Map();
  const lineCounts = new Map();
  for (const rel of allCode) {
    const buf = fs.readFileSync(path.join(root, rel));
    if (buf.includes(0)) continue;
    const text = buf.toString('utf8');
    lineCounts.set(rel, countLines(text));
    for (const hit of scanFile(rel, text, candidates, fold)) {
      counts.set(hit.ruleId, (counts.get(hit.ruleId) ?? 0) + 1);
      if (!first.has(hit.ruleId)) first.set(hit.ruleId, { file: rel, line: hit.line });
    }
  }
  const rules = candidates.filter(r => !counts.has(r.id));
  const legacyOpportunities = candidates.filter(r => counts.has(r.id))
    .map(r => ({ ...r, existingEdges: counts.get(r.id), first: first.get(r.id) }));

  // Include tests matched by the same globs when calibrating the line limit.
  const codeRoots = sourcePatterns(sourceFiles);
  const scopedCounts = [...lineCounts.entries()]
    .filter(([rel]) => matchesAnyGlob(rel, codeRoots, fold))
    .map(([, n]) => n)
    .sort((a, b) => a - b);

  const maxExisting = scopedCounts.length > 0 ? scopedCounts.at(-1) : 0;
  const maxLimit = maxExisting <= 450
    ? 450
    : maxExisting <= 1000
      ? Math.ceil(maxExisting / 50) * 50
      : Math.ceil(maxExisting / 100) * 100;

  rules.push({
    id: 'max-source-module-lines',
    type: 'max-lines',
    files: codeRoots,
    max: maxLimit,
    message: `Source module exceeds ${maxLimit} lines.`,
    remediation: `Split module by cohesive responsibility to stay <= ${maxLimit} lines.`
  });

  return {
    root, platforms, verification, existingConfig: project.existingConfig,
    filesScanned: sourceFiles.length,
    policy: { version: '1', rules },
    rules,
    legacyOpportunities
  };
}

export function writeDiscoveredWalls(cwdInput = process.cwd(), { force = false, project } = {}) {
  const root = path.resolve(cwdInput);
  const dest = path.join(root, WALLS);
  const discovered = discoverWalls(root, project);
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
      const scope = r.clientOnly ? 'client modules' : r.from.join(', ');
      lines.push(`  + [${r.id}] ${scope} -/-> ${r.deny.concat(r.localDeny ?? []).join(', ')}`);
    } else if (r.type === 'forbidden-pattern') {
      lines.push(`  + [${r.id}] ${r.files.join(', ')} — ${r.message}`);
    } else if (r.type === 'max-lines') {
      lines.push(`  + [${r.id}] ${r.files.join(', ')} <= ${r.max} lines`);
    }
  }
  if (report.legacyOpportunities.length > 0) {
    lines.push('', 'Existing boundary crossings (add rule + run `wallstack walls baseline` to lock):');
    for (const opp of report.legacyOpportunities) {
      lines.push(`  ~ [${opp.id}] ${opp.first.file}:${opp.first.line} (${opp.existingEdges} existing edge(s)). ${opp.remediation}`);
    }
  }
  return `${lines.join('\n')}\n`;
}
