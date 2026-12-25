import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT } from '../lib/paths.mjs';
import { parseFrontmatter, runValidate } from '../lib/validator.mjs';

function lineCount(relPath) {
  const lines = fs
    .readFileSync(path.join(PACKAGE_ROOT, relPath), 'utf8')
    .replace(/\r\n/g, '\n')
    .split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

test('wallstack self-validator passes with zero errors', () => {
  const res = runValidate(PACKAGE_ROOT);
  assert.equal(res.ok, true, `Validation errors:\n${res.errors.join('\n')}`);
});

test('AGENTS.md budget: root and template stay <= 40 lines', () => {
  assert.ok(lineCount('AGENTS.md') <= 40, `root AGENTS.md has ${lineCount('AGENTS.md')} lines`);
  assert.ok(
    lineCount('templates/AGENTS.template.md') <= 40,
    `AGENTS.template.md has ${lineCount('templates/AGENTS.template.md')} lines`
  );
});

test('all 16 deep Codex Agent Skills stay <= 160 lines with valid frontmatter', () => {
  const skillsDir = path.join(PACKAGE_ROOT, '.agents', 'skills');
  const expected = [
    'architect',
    'arena',
    'babysit',
    'compound',
    'debug',
    'delta',
    'deslop',
    'grill',
    'handoff',
    'perf',
    'qa',
    'review',
    'security',
    'ship',
    'tdd',
    'wallstack'
  ];
  const actual = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('._'))
    .map((d) => d.name)
    .sort();
  assert.deepEqual(actual, expected);

  for (const name of expected) {
    const rel = path.join('.agents', 'skills', name, 'SKILL.md');
    const lines = lineCount(rel);
    assert.ok(lines <= 160, `${rel} is ${lines} lines (>160)`);
    const fm = parseFrontmatter(fs.readFileSync(path.join(PACKAGE_ROOT, rel), 'utf8'));
    assert.equal(fm?.name, name);
    assert.ok(fm?.description && fm.description.length >= 20);
  }
});

test('all 10 playbooks stay <= 90 lines and package.json has zero runtime deps', () => {
  const playbooksDir = path.join(PACKAGE_ROOT, 'playbooks');
  const files = fs
    .readdirSync(playbooksDir)
    .filter((f) => !f.startsWith('._') && f.endsWith('.md'))
    .sort();
  assert.equal(files.length, 10);
  for (const file of files) {
    const lines = lineCount(path.join('playbooks', file));
    assert.ok(lines <= 90, `playbooks/${file} is ${lines} lines (>90)`);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0);
});
