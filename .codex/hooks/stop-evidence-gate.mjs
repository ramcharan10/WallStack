#!/usr/bin/env node
import { computeTreeFingerprint, freshEvidence } from './evidence.mjs';
import fs from 'node:fs';
import path from 'node:path';

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

const payload = readStdinJson();

// Codex 0.170 Stop-loop guard: never block recursively when Stop hook already ran.
if (payload.stop_hook_active === true) {
  process.stdout.write('{}\n');
  process.exit(0);
}

const cwd = payload.cwd || process.cwd();
const config = readJsonSafe(path.join(cwd, '.wallstack', 'config.json')) || {};
const tree = computeTreeFingerprint(cwd);

if (tree?.dirtyCount === 0) {
  process.stdout.write('{}\n');
  process.exit(0);
}

const marker = readJsonSafe(path.join(cwd, '.wallstack', '.last-verified'));
const verifyCmd = config.verifyCommand || 'npm test';
if (freshEvidence(marker, tree, verifyCmd)) {
  process.stdout.write('{}\n');
  process.exit(0);
}

const issue = tree ? tree.dirtyCount + ' modified file(s) lack a fresh verification record.' : 'Git snapshot unavailable.';
if (config.strictEvidenceGate === true) {
  const reason = `${issue} Run \`wallstack verify\` (executes \`${verifyCmd}\`) before concluding.`;
  process.stdout.write(`${JSON.stringify({ decision: 'block', reason })}\n`);
  process.stderr.write(`[wallstack stop-evidence-gate] BLOCKED: ${reason}\n`);
  process.exit(2);
}

process.stdout.write(
  `${JSON.stringify({
    systemMessage: `[wallstack] Reminder: ${issue} Ensure fresh verification output (\`${verifyCmd}\`) is included before concluding.`
  })}\n`
);
process.exit(0);
