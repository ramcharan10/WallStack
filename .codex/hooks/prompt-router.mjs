#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from './project-root.mjs';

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
// Never inject advisory workflow state into delegated child subagent turns.
if (payload.is_subagent === true || payload.parent_session_id) {
  process.exit(0);
}

const prompt = String(payload.prompt ?? payload.user_prompt ?? payload.input ?? '');
if (/\b(no workflow|just chat|plain answer)\b/i.test(prompt)) {
  process.exit(0);
}

const cwd = projectRoot(payload.cwd || process.cwd());
const notes = [];

const freeze = readJsonSafe(path.join(cwd, '.wallstack', 'freeze.json'));
if (freeze && Array.isArray(freeze.allowedPaths) && freeze.allowedPaths.length > 0) {
  notes.push(`[wallstack] Freeze boundary active: edits restricted to ${freeze.allowedPaths.join(', ')}.`);
}

if (/\$(handoff|resume)\b/i.test(prompt) || /\bresume\b.*\bhandoff\b/i.test(prompt)) {
  const handoffPath = path.join(cwd, '.wallstack', 'handoff.md');
  if (fs.existsSync(handoffPath)) {
    notes.push('[wallstack] Read .wallstack/handoff.md before acting.');
  }
}

const platform = prompt.match(/\$wallstack\s+(android|ios|web)\b/i)?.[1].toLowerCase();
if (platform) {
  notes.push(`[wallstack] Use platforms/${platform}.md relative to the WallStack skill. Preview with wallstack platform --platform ${platform}.`);
} else if (/\$(wallstack|delta|arena|review|security)\b/i.test(prompt)) {
  notes.push('[wallstack] Codex V2 reminder: spawn isolated subagents with fork_turns="none"; workers never spawn child reviewers.');
}

if (notes.length > 0) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: notes.slice(0, 3).join('\n') }
  }) + '\n');
}
process.exit(0);
