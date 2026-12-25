import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERIFY_CMD_RE = /^(?:npm\s+test|pnpm\s+test|yarn\s+test|node\s+--test|pytest|cargo\s+test|go\s+test|wallstack\s+verify)(?=$|[\s;&|<>])/;
const SHELL_RE = /^(?:(?:\/[a-zA-Z0-9._-]+)*\/)?(?:ba|z|da)?sh$/;

function walkJsonl(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsonl(full, out);
    } else if (entry.isFile() && /^rollout-.*\.jsonl$/i.test(entry.name)) {
      try {
        out.push({ path: full, mtimeMs: fs.statSync(full).mtimeMs });
      } catch {
        // Skip unreadable file.
      }
    }
  }
  return out;
}

function readFirstSessionCwd(filePath) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    const firstLines = text.split('\n').slice(0, 10);
    for (const line of firstLines) {
      if (!line.trim()) continue;
      const rec = JSON.parse(line);
      if (rec.type === 'session_meta') {
        return rec.payload?.cwd || rec.cwd || null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function discoverLatestCodexRollout(cwdInput = process.cwd(), options = {}) {
  const codexHome = options.codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const sessionsDir = path.join(codexHome, 'sessions');
  const candidates = walkJsonl(sessionsDir).sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (candidates.length === 0) return null;

  const targetCwd = path.resolve(cwdInput);
  for (const cand of candidates) {
    const sessCwd = readFirstSessionCwd(cand.path);
    if (sessCwd && path.resolve(sessCwd) === targetCwd) {
      return cand.path;
    }
  }
  return null;
}

function parseArgsJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

// Identify evidence from successfully completed commands only. Mentioning a
// test in the arguments of a search does not establish or revoke verification.
function verificationAttempt(raw) {
  // Recognize simple argv or one ordinary shell wrapper. Never strip quoting or
  // interpret escapes inside the command, as that can hide help or dry-run flags.
  let command = raw;
  let simpleArgs = true;
  if (Array.isArray(raw)) {
    if (!raw.every(arg => typeof arg === 'string')) return null;
    const shell = raw.length === 3 && SHELL_RE.test(raw[0]) &&
      /^-(?:l|i)?c$/.test(raw[1]);
    simpleArgs = shell || raw.every(arg => arg && !/\s/.test(arg));
    command = shell ? raw[2] : raw.join(' ');
  } else if (typeof raw === 'string') {
    const wrapped = raw.trim().match(/^(\S+)[ \t]+-(?:l|i)?c[ \t]+(['"])(.*)\2$/);
    if (wrapped && SHELL_RE.test(wrapped[1])) command = wrapped[3];
  } else return null;

  const inner = command.trim();
  const match = inner.match(VERIFY_CMD_RE);
  if (!match) return null;
  const args = inner.slice(match[0].length).trim();
  const supported = simpleArgs && !/[^\x20-\x7e\t]/.test(inner) &&
    (!args || args.split(/\s+/).every(arg =>
      /^[a-zA-Z0-9_./][a-zA-Z0-9_*./:@-]*$/.test(arg) ||
      /^(?:--|--runInBand|--ci|--coverage|--watch=false)$/.test(arg) ||
      (match[0] === 'pytest' && /^-[qv]+$/.test(arg))
    ));
  return { supported };
}

export function analyzeCodexRollout(rolloutPathInput, options = {}) {
  const rolloutPath = rolloutPathInput ? path.resolve(rolloutPathInput) : null;
  let source = '';
  let evidenceError = null;
  try {
    if (!rolloutPath) throw new Error('No rollout for this project');
    source = fs.readFileSync(rolloutPath, 'utf8');
  } catch (err) {
    evidenceError = err.code || err.message;
  }
  const contextWindow =
    Number.isInteger(options.contextWindow) && options.contextWindow > 0
      ? options.contextWindow
      : 200_000;

  const rawLines = source.replace(/\r\n/g, '\n').split('\n').filter(Boolean);
  let turns = 0;
  let toolCalls = 0;
  let fileChanges = 0;
  let failedCommands = 0;
  let parseErrors = 0;
  let peakInputTokens = 0;
  let eventIndex = 0;
  let lastEditIdx = -1;
  let lastPassingVerifyIdx = -1;

  const patches = new Map();
  function finishPatch(id, passed) {
    if (id && patches.get(id) === 'applied' && passed) return;
    if (id) patches.set(id, passed ? 'applied' : 'failed');
    if (passed) {
      fileChanges++;
      lastEditIdx = eventIndex;
    } else {
      evidenceError = 'Patch failed or was denied';
    }
  }

  const failedCmdCounts = new Map();
  const pathologies = [];
  const seenPathologyKeys = new Set();

  function addPathology(code, severity, detail) {
    const key = `${code}:${detail}`;
    if (seenPathologyKeys.has(key)) return;
    seenPathologyKeys.add(key);
    pathologies.push({ code, severity, detail });
  }

  for (const line of rawLines) {
    eventIndex++;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      parseErrors++;
      continue;
    }

    if (!rec || typeof rec.type !== 'string') { parseErrors++; continue; }
    const type = rec.type;
    const payload = rec.payload || rec;
    if (type === 'turn.failed' || type === 'error' || (type === 'event_msg' && payload.type === 'error')) {
      evidenceError = 'Failed agent run';
    }

    // Token accounting (event_msg.token_count)
    if (type === 'event_msg' && payload.type === 'token_count') {
      const usage = payload.info?.last_token_usage || payload.info?.total_token_usage || payload.usage || payload;
      const inputTokens = Number(usage.input_tokens || usage.prompt_tokens || 0);
      if (inputTokens > peakInputTokens) peakInputTokens = inputTokens;
      continue;
    }

    // Legacy user turn
    if (type === 'event_msg' && payload.type === 'user_message') {
      turns++;
      continue;
    }

    // A requested patch only becomes an edit when its completion is observed.
    if (type === 'event_msg' && payload.type === 'patch_apply_end') {
      if (!patches.has(payload.call_id)) toolCalls++;
      finishPatch(payload.call_id, payload.success === true);
      continue;
    }
    if (type === 'response_item' && ['custom_tool_call_output','function_call_output'].includes(payload.type) &&
        patches.has(payload.call_id)) {
      const result = parseArgsJson(payload.output);
      const code = result?.metadata?.exit_code ?? result?.exit_code ?? payload.metadata?.exit_code;
      if (Number.isInteger(code)) finishPatch(payload.call_id, code === 0);
      continue;
    }

    // Session rollouts and the newline-delimited stream from codex exec --json.
    const item = type === 'event_msg' && payload.type === 'exec_command_end'
      ? { ...payload, type:'command_execution' }
      : type === 'item.completed' || (type === 'event_msg' && payload.type === 'item_completed')
        ? payload.item : null;
    if (item) {
      const kind = String(item.type).replaceAll('_','').toLowerCase();
      if (kind === 'usermessage') turns++;
      if (kind === 'commandexecution') {
        toolCalls++;
        const command = item.command ?? item.cmd;
        const cmd = (Array.isArray(command) ? command.join(' ') : String(command || '')).trim();
        const explicit = Number.isInteger(item.exit_code);
        const completed = item.status == null || ['completed','success','succeeded'].includes(String(item.status).toLowerCase());
        const succeeded = explicit && item.exit_code === 0 && completed;
        if (explicit && !succeeded && cmd) {
          failedCommands++;
          failedCmdCounts.set(cmd, (failedCmdCounts.get(cmd) || 0) + 1);
        }
        // Even an unfamiliar wrapper may run checks. Never carry a pass past
        // a failed or incomplete command just because its name is unfamiliar.
        if (!succeeded) {
          lastPassingVerifyIdx = -1;
        } else {
          const attempt = verificationAttempt(command);
          if (attempt) lastPassingVerifyIdx = attempt.supported ? eventIndex : -1;
        }
      } else if (kind === 'filechange') {
        toolCalls++;
        if (item.status && !['completed','success','succeeded'].includes(String(item.status).toLowerCase())) {
          evidenceError = 'File change did not complete';
          continue;
        }
        fileChanges++;
        lastEditIdx = eventIndex;
      } else if (kind === 'mcptoolcall') {
        toolCalls++;
      }
      continue;
    }

    // response_item function_call inspection (wait_agent, spawn_agent, apply_patch)
    if (type === 'response_item' && ['function_call','custom_tool_call'].includes(payload.type)) {
      toolCalls++;
      const name = String(payload.name || '');
      const args = parseArgsJson(payload.arguments);

      if (name === 'wait_agent') {
        const timeoutMs = Number(args.timeout_ms);
        if (Number.isFinite(timeoutMs) && timeoutMs < 120_000) {
          addPathology(
            'SHORT_POLL_WAIT_AGENT',
            'MED',
            `wait_agent called with timeout_ms=${timeoutMs} (<120000ms short poll wastes context rebills).`
          );
        }
      } else if (name === 'spawn_agent') {
        if (args.fork_turns !== 'none') {
          addPathology(
            'TRANSCRIPT_POLLUTING_SPAWN',
            'HIGH',
            `spawn_agent called with fork_turns=${JSON.stringify(args.fork_turns ?? 'default(all)')} (must be "none").`
          );
        }
        if (args.model && !args.reasoning_effort) {
          addPathology(
            'EFFORT_RESET_TRAP',
            'MED',
            `spawn_agent set model="${args.model}" without reasoning_effort (silently resets effort to model default).`
          );
        }
      } else if (name === 'apply_patch') {
        if (payload.call_id) patches.set(payload.call_id,'pending');
        else evidenceError = 'Patch request lacks a call ID';
      }
    }
  }

  for (const [cmd, count] of failedCmdCounts.entries()) {
    if (count >= 2) {
      addPathology(
        'REPEATED_COMMAND_FAILURE',
        'HIGH',
        `Failing command repeated ${count}x: "${cmd.slice(0, 80)}". Recheck the assumption behind this command.`
      );
    }
  }

  const peakContextPct = Number(((peakInputTokens / contextWindow) * 100).toFixed(1));
  if (peakInputTokens / contextWindow >= 0.4) {
    addPathology(
      'HIGH_CONTEXT_USAGE',
      'MED',
      `Peak input context reached ${peakInputTokens} tokens (${peakContextPct}% of ${contextWindow}; >=40% context warning).`
    );
  }

  if (lastEditIdx !== -1 && lastEditIdx > lastPassingVerifyIdx) {
    addPathology(
      'UNVERIFIED_EDIT',
      'HIGH',
      'File edits occurred after the last passing test/verify command.'
    );
  }

  if (rawLines.length >= 200 && toolCalls === 0) {
    addPathology(
      'FORMAT_DRIFT_WARNING',
      'HIGH',
      `Rollout has ${rawLines.length} lines but 0 parsed tool calls — possible Codex rollout format drift.`
    );
  }

  if ([...patches.values()].includes('pending')) evidenceError = 'Missing patch result';
  const verifiedAfterEdit = lastPassingVerifyIdx > lastEditIdx;
  if (parseErrors) evidenceError = 'Malformed rollout records';
  if (!toolCalls) evidenceError ||= 'No recognized tool calls';
  if (!verifiedAfterEdit && !pathologies.length) evidenceError ||= 'No confirmed successful verification';
  return {
    evidenceError,
    verifiedAfterEdit,
    rolloutPath,
    totalLines: rawLines.length,
    parseErrors,
    turns,
    toolCalls,
    fileChanges,
    failedCommands,
    peakInputTokens,
    contextWindow,
    peakContextPct,
    pathologies,
    verdict: evidenceError ? 'UNKNOWN' : pathologies.length ? 'NEEDS_REVIEW' : 'TRUSTWORTHY'
  };
}

export function formatTraceReport(report) {
  const lines = [
    `WallStack Trace Forensics — ${report.rolloutPath}`,
    `Verdict: ${report.verdict} | Lines: ${report.totalLines} | Turns: ${report.turns} | Tool Calls: ${report.toolCalls} | File Edits: ${report.fileChanges} | Failed Cmds: ${report.failedCommands}`,
    `Peak Context: ${report.peakInputTokens} / ${report.contextWindow} tokens (${report.peakContextPct}%)`
  ];

  if (report.evidenceError) lines.push(report.evidenceError);
  if (report.pathologies.length > 0) {
    lines.push('', `Pathologies Detected (${report.pathologies.length}):`);
    for (const p of report.pathologies) {
      lines.push(`  - [${p.severity}] ${p.code}: ${p.detail}`);
    }
  } else {
    lines.push('', 'No pathologies detected.');
  }

  return `${lines.join('\n')}\n`;
}
