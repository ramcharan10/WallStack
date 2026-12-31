#!/usr/bin/env node
import { computeTreeFingerprint, freshEvidence, hasNonDocChanges, readEvidence } from './evidence.mjs';
import fs from 'node:fs';
import { projectRoot } from './project-root.mjs';
import { changedSince, gitPrefix, reviewContext, scanPaths } from './wall-policy.mjs';

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function block(reason) {
  process.stdout.write(`${JSON.stringify({ decision: 'block', reason })}\n`);
  process.stderr.write(`[wallstack stop-evidence-gate] BLOCKED: ${reason}\n`);
  process.exit(2);
}

const payload = readStdinJson();

// Codex 0.170 Stop-loop guard: never block recursively when Stop hook already ran.
if (payload.stop_hook_active === true) {
  process.stdout.write('{}\n');
  process.exit(0);
}

const cwd = projectRoot(payload.cwd || process.cwd());
let review;
try {
  review = reviewContext(cwd);
} catch (err) {
  block(`Wall check failed: ${err.message}. Repair the configuration and run \`wallstack check\`.`);
}
const { config, base, policy } = review;
const tree = computeTreeFingerprint(cwd);

// Local commits since the review base still need walls and verification.
let scope = [];
let prefix = '';
if (tree || policy || base) {
  let findings;
  try {
    prefix = gitPrefix(cwd);
    scope = changedSince(cwd, base?.commit).filter((file) => file !== '.wallstack/.last-verified');
    findings = policy ? scanPaths(cwd, policy, scope).introduced : [];
  } catch (err) {
    block(`Wall check failed: ${err.message}. Repair it and run \`wallstack check\`.`);
  }
  if (findings.length) {
    const list = findings.slice(0, 5).map((f) => `[${f.ruleId}] ${f.file}:${f.line}`).join(', ');
    const more = findings.length > 5 ? ` and ${findings.length - 5} more` : '';
    const fix = findings[0].remediation ? ` Fix: ${findings[0].remediation}` : '';
    block(`${findings.length} wall violation(s) ${base ? `since ${base.ref}` : 'before the first commit'}: ${list}${more}.` +
      `${fix} Then run \`wallstack check\`.`);
  }
}

const scopedPaths = prefix ? scope.map((file) => `${prefix}${file}`) : scope;
const changed = tree ? { changedPaths: [...new Set([...tree.changedPaths, ...scopedPaths])] } : null;
if (changed?.changedPaths.length === 0) {
  process.stdout.write('{}\n');
  process.exit(0);
}

if (changed && config.ignoreDocOnlyChanges !== false && !hasNonDocChanges(changed)) {
  process.stdout.write('{}\n');
  process.exit(0);
}

const marker = readEvidence(cwd);
const verifyCmd = config.verifyCommand;
if (freshEvidence(marker, tree, verifyCmd, base?.commit)) {
  process.stdout.write('{}\n');
  process.exit(0);
}

const since = base && base.commit !== base.head ? ` since ${base.ref}` : '';
const issue = changed
  ? `${changed.changedPaths.length} changed file(s)${since} lack a fresh verification record.`
  : 'Git snapshot unavailable.';
if (config.strictEvidenceGate === true) {
  const reason = `${issue} Run \`wallstack verify\` (executes \`${verifyCmd}\`) before concluding.`;
  block(reason);
}

process.stdout.write(
  `${JSON.stringify({
    systemMessage: `[wallstack] Reminder: ${issue} Ensure fresh verification output (\`${verifyCmd}\`) is included before concluding.`
  })}\n`
);
process.exit(0);
