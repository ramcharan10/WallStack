import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runAudit } from '../lib/auditor.mjs';
import { PACKAGE_ROOT } from '../lib/paths.mjs';

test('starter AGENTS.md passes the audit without triggering its own approval warning', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-audit-template-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.copyFileSync(path.join(PACKAGE_ROOT, 'templates', 'AGENTS.template.md'), path.join(dir, 'AGENTS.md'));
  const { agents } = runAudit(dir);
  assert.equal(agents.status, 'pass', agents.warnings.join('; '));
});

test('auditor fails bloated AGENTS.md with Over-Obedient Trap and Codex approval-stall heuristics', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-audit-bloat-'));
  try {
    const bloated = [
      '# AGENTS.md',
      'You are an expert software engineer.',
      'Always write clean code and follow industry best practices.',
      'Always ask the user before running tests.',
      'Think step by step before acting.',
      '├── src/',
      '└── tests/',
      ...Array.from({ length: 90 }, (_, i) => `Generic rule line ${i + 1}`)
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), bloated, 'utf8');

    const report = runAudit(dir);
    assert.equal(report.agents.status, 'fail');
    assert.ok(report.agents.errors.some((e) => e.includes('hard bloat ceiling')));
    assert.ok(report.agents.warnings.some((w) => w.includes('write clean code')));
    assert.ok(report.agents.warnings.some((w) => w.includes('Static directory tree dump')));
    assert.ok(report.agents.warnings.some((w) => w.includes('Codex approval-stall trap')));
    assert.ok(report.totalScore < 60);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditor flags cross-file redundancy with README.md', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-audit-redundancy-'));
  try {
    const duplicatedLines = [
      'This service handles authentication tokens and rotates signing keys every twenty-four hours.',
      'All database migrations live under prisma/migrations and are applied automatically on startup.'
    ];
    fs.writeFileSync(path.join(dir, 'README.md'), `# App\n\n${duplicatedLines.join('\n')}\n`, 'utf8');
    fs.writeFileSync(
      path.join(dir, 'AGENTS.md'),
      `# AGENTS.md\n- Run \`npm test\`\n- ${duplicatedLines[0]}\n- ${duplicatedLines[1]}\n`,
      'utf8'
    );

    const report = runAudit(dir);
    assert.ok(
      report.agents.warnings.some((w) => w.includes('Cross-file redundancy')),
      `Expected cross-file redundancy warning, got: ${report.agents.warnings.join('; ')}`
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditor flags stale code paths and missing npm scripts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-audit-context-rot-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'tmp-app', scripts: { test: 'node --test' } }, null, 2),
      'utf8'
    );
    fs.writeFileSync(
      path.join(dir, 'AGENTS.md'),
      [
        '# AGENTS.md',
        '- Run `npm test`',
        '- Lint: `npm run missing-lint`',
        '- Core entry: `src/deleted-module.mjs`'
      ].join('\n'),
      'utf8'
    );

    const report = runAudit(dir);
    assert.ok(report.agents.staleReferences.includes('npm run missing-lint'));
    assert.ok(report.agents.staleReferences.includes('src/deleted-module.mjs'));
    assert.ok(
      report.agents.warnings.some((w) => w.includes('Context rot')),
      `Expected context rot warning, got: ${report.agents.warnings.join('; ')}`
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditor gives WallStack repo itself a passing AGENTS.md and Grade A score', () => {
  const report = runAudit(PACKAGE_ROOT);
  assert.equal(report.agents.status, 'pass', `Warnings: ${report.agents.warnings.join('; ')}`);
  assert.ok(report.agents.lineCount <= 40);
  assert.equal(report.grade, 'A', `Expected Grade A, got ${report.totalScore} (${report.grade})`);
});
