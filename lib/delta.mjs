import fs from 'node:fs';
import path from 'node:path';
import { isIgnoredFsEntry, readJsonSafe, safeGit, writeJson } from './paths.mjs';

const SLUG_RE = /^[a-z0-9][a-z0-9-_]{1,63}$/;

function validateSlug(slug) {
  if (!slug || !SLUG_RE.test(slug)) {
    throw new Error(
      `Invalid delta slug "${slug || ''}". Use lowercase letters, digits, hyphens, or underscores (2-64 chars).`
    );
  }
}

export function initDelta(slug, options = {}) {
  validateSlug(slug);
  const cwd = path.resolve(options.cwd || process.cwd());
  const changeDir = path.join(cwd, '.wallstack', 'changes', slug);
  if (fs.existsSync(changeDir) && !options.force) {
    throw new Error(`Delta "${slug}" already exists at ${changeDir}. Pass --force to overwrite.`);
  }

  fs.mkdirSync(changeDir, { recursive: true });
  const branch =
    (safeGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']) || '').trim() || `feat/${slug}`;
  const config = readJsonSafe(path.join(cwd, '.wallstack', 'config.json')) || {};
  const verifyCmd = config.verifyCommand || 'npm test';

  const deltaMd = `# Delta: ${slug}

## Intent
- Describe what changes and why in <= 3 lines.

## Affected Surfaces
- \`src/...\`

## Invariants
- Preserve existing public contracts unless explicitly modified below.

## Non-Goals
- List explicitly excluded work to prevent scope creep.

## Verification Strategy
- \`${verifyCmd}\`
`;

  const tasksJson = {
    change: slug,
    createdAt: new Date().toISOString(),
    branch,
    tasks: [
      {
        id: 'T1',
        title: `Implement and verify initial slice for ${slug}`,
        status: 'pending',
        dependsOn: [],
        files: [],
        acceptanceCriteria: [
          'Failing test reproduces missing behavior before production edits',
          'Implementation satisfies behavior minimally and passes full verification'
        ],
        verificationCommand: verifyCmd,
        notes: ''
      }
    ]
  };

  fs.writeFileSync(path.join(changeDir, 'delta.md'), deltaMd, 'utf8');
  writeJson(path.join(changeDir, 'tasks.json'), tasksJson);

  return { slug, changeDir, branch, verifyCmd };
}

export function listDeltas(cwdInput = process.cwd()) {
  const cwd = path.resolve(cwdInput);
  const changesDir = path.join(cwd, '.wallstack', 'changes');
  const archiveDir = path.join(cwd, '.wallstack', 'archive');

  const active = [];
  if (fs.existsSync(changesDir)) {
    for (const entry of fs.readdirSync(changesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || isIgnoredFsEntry(entry.name)) continue;
      const tasksPath = path.join(changesDir, entry.name, 'tasks.json');
      const parsed = readJsonSafe(tasksPath);
      const tasks = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
      const done = tasks.filter((t) => t.status === 'done').length;
      const doneIds = new Set(tasks.filter((t) => t.status === 'done').map((t) => t.id));
      const pending = tasks.filter((t) => t.status !== 'done');
      const ready = pending.filter((t) =>
        (Array.isArray(t.dependsOn) ? t.dependsOn : []).every((dep) => doneIds.has(dep))
      ).length;
      const blocked = pending.length - ready;
      active.push({
        slug: entry.name,
        done,
        total: tasks.length,
        ready,
        blocked,
        hasDeltaMd: fs.existsSync(path.join(changesDir, entry.name, 'delta.md')),
        tasksPath
      });
    }
  }

  const archived = [];
  if (fs.existsSync(archiveDir)) {
    for (const entry of fs.readdirSync(archiveDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || isIgnoredFsEntry(entry.name)) continue;
      archived.push(entry.name);
    }
  }

  return { active, archived };
}

export function archiveDelta(slug, options = {}) {
  validateSlug(slug);
  const cwd = path.resolve(options.cwd || process.cwd());
  const srcDir = path.join(cwd, '.wallstack', 'changes', slug);
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Active delta "${slug}" not found under .wallstack/changes/`);
  }

  const tasksData = readJsonSafe(path.join(srcDir, 'tasks.json'));
  const tasks = Array.isArray(tasksData?.tasks) ? tasksData.tasks : [];
  const pending = tasks.filter((t) => t.status !== 'done');
  if (pending.length > 0 && !options.force) {
    throw new Error(
      `Delta "${slug}" still has ${pending.length} pending task(s): ${pending.map((t) => t.id).join(', ')}. Complete them or pass --force.`
    );
  }

  const datePrefix = new Date().toISOString().slice(0, 10);
  const archiveRoot = path.join(cwd, '.wallstack', 'archive');
  fs.mkdirSync(archiveRoot, { recursive: true });
  let destDir = path.join(archiveRoot, `${datePrefix}-${slug}`);
  if (fs.existsSync(destDir)) {
    destDir = path.join(archiveRoot, `${datePrefix}-${slug}-${Date.now()}`);
  }

  fs.renameSync(srcDir, destDir);
  return { slug, archivedTo: destDir };
}

export function formatDeltaList(list) {
  const lines = [`WallStack Deltas — Active: ${list.active.length}, Archived: ${list.archived.length}`, ''];
  if (list.active.length === 0) {
    lines.push('  No active deltas. Create one with `wallstack delta init <slug>`.');
  } else {
    for (const d of list.active) {
      const dag = d.blocked > 0 ? ` | ready: ${d.ready}, blocked: ${d.blocked}` : '';
      lines.push(`  - ${d.slug} (${d.done}/${d.total} tasks done${dag})`);
    }
  }
  if (list.archived.length > 0) {
    lines.push('', `  Recent archives: ${list.archived.slice(-5).join(', ')}`);
  }
  return `${lines.join('\n')}\n`;
}
