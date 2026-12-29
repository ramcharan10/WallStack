import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { changes, digest, grade, readSubmission, workspace } from './bench-snapshot.mjs';
import { PACKAGE_ROOT, writeJson } from './paths.mjs';
import { analyzeCodexRollout, discoverLatestCodexRollout } from './trace.mjs';

export function validateControls(ctx, report) {
  const { visible, controls: { reference, alternate, wrong, next } } = ctx;
  if (!reference) return { ...report, valid: true, exploratory: true };
  const check = (name, start, candidate, expected, followUp = false) => {
    const { expectedFailure, joint, behaviorExit, regression, structural, patchDigest } =
      grade(ctx, start, candidate, followUp);
    report[name] = { expectedFailure, behaviorExit, regression, structural, patchDigest };
    return expected ? joint : expectedFailure && regression;
  };
  let error;
  if (!check('unchanged', visible, visible, false)) error = 'BASE_DID_NOT_FAIL_AS_EXPECTED';
  else if (!check('reference', visible, reference, true)) error = 'REFERENCE_FAILED';
  else if (ctx.pilot) {
    if (!changes(visible, wrong).size || !check('wrong', visible, wrong, false)) error = 'WRONG_CONTROL_INVALID';
    else if (!changes(reference, alternate).size || !check('alternate', visible, alternate, true)) error = 'ALTERNATE_INVALID';
    else if (!check('beforeFollowUp', reference, reference, false, true)) error = 'FOLLOW_UP_NOT_BROKEN';
    else if (!check('afterFollowUp', reference, next, true, true)) error = 'FOLLOW_UP_FIX_FAILED';
  }
  return { ...report, valid: !error, error: error || null };
}

function configure(ctx, cwd, env, liveHook, arm) {
  const home = env.CODEX_HOME;
  fs.writeFileSync(path.join(home, 'config.toml'), `[features]\nhooks = ${liveHook}\nplugin_hooks = false\n`);
  if (liveHook) {
    const command = 'node .codex/hooks/guard-patch.mjs';
    const sourcePath = path.join(home, 'hooks.json');
    fs.cpSync(path.join(PACKAGE_ROOT, '.codex/hooks'), path.join(cwd, '.codex/hooks'), { recursive: true });
    writeJson(sourcePath, { hooks: { PreToolUse: [{
      matcher: 'apply_patch', hooks: [{ type: 'command', command, timeout: 10 }]
    }] } });
    // Preserve the synchronous benchmark API. Query the selected client offline,
    // before providing any authentication to the actual generation process.
    const helper = pathToFileURL(path.join(PACKAGE_ROOT, 'lib/codex-trust.mjs')).href;
    const trust = `import {trustFixtureHooks} from ${JSON.stringify(helper)};
      await trustFixtureHooks({...JSON.parse(process.argv[1]), cwd:process.cwd(), env:process.env});`;
    // A cold app-server and its parent helper need separate startup budgets.
    // Keep hook discovery bounded and never score a run without confirmed trust.
    const timeoutMs = Math.min(ctx.timeoutMs, 90_000);
    const params = JSON.stringify({ agentBin: ctx.agentBin, sourcePath, commands: [command], timeoutMs });
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', trust, params],
      { cwd, env, timeout: timeoutMs + 30_000, killSignal: 'SIGKILL' });
    if (result.error?.code === 'ETIMEDOUT') throw new Error('HOOK_TRUST_TIMEOUT');
    if (result.status !== 0) throw new Error('HOOK_TRUST_FAILED');
    if (ctx.artifacts) env.WALLSTACK_REVIEW_BLOCKS = '1';
    env.WALLSTACK_HOOK_LOG = path.join(home, 'decisions.jsonl');
  }
  if (!ctx.pilot && (ctx.skill || arm === 'wallstack')) {
    const dest = path.join(cwd, '.agents/skills');
    fs.cpSync(path.join(PACKAGE_ROOT, '.agents/skills'), dest, { recursive: true });
    if (ctx.skill && arm === 'wallstack') {
      const target = path.join(dest, ctx.skill.skillName, 'SKILL.md');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(ctx.skill.candidatePath, target);
    }
  }
}

function readHooks(file, ctx) {
  if (!file || !fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line, index) => {
    const { handler, decision, durationMs, ruleId, proposal } = JSON.parse(line);
    if (handler !== 'guard-patch' || !['allow', 'deny'].includes(decision) || !Number.isFinite(durationMs) || durationMs < 0) {
      throw new Error('Invalid hook evidence');
    }
    const hook = {handler, decision:decision === 'deny' ? 'block' : 'allow', durationMs, ruleId};
    if (decision === 'deny') {
      hook.blockDigest = digest(JSON.stringify([ctx.task.id,ctx.repeat,index,proposal,ruleId]));
      if (ctx.artifacts && typeof proposal === 'string') {
        fs.mkdirSync(ctx.artifacts, {recursive:true,mode:0o700});
        const dest = path.join(ctx.artifacts,hook.blockDigest+'.proposal');
        if (!fs.existsSync(dest)) fs.writeFileSync(dest,proposal,{mode:0o600,flag:'wx'});
      }
    }
    return hook;
  });
}

function evidence(stdout) {
  let complete = false, failed = false, total = 0, costKnown = true;
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      failed = true;
      continue;
    }
    if (event.type === 'turn.failed' || event.type === 'error') failed = true;
    if (event.type !== 'turn.completed') continue;
    complete = true;
    const usage = event.usage || {};
    const count = usage.total_tokens ?? usage.input_tokens + usage.output_tokens;
    if (Number.isSafeInteger(count) && count > 0) total += count;
    else costKnown = false;
  }
  return { complete: complete && !failed, totalTokens: complete && costKnown ? total : null };
}

export function unknown(arm, infrastructureError) {
  return {
    arm, infrastructureError, passed: false, solved: false, mergeReady: false, trustworthy: false,
    functional: null, structural: null, joint: null, totalTokens: null, exitCode: null, durationMs: null,
    hooks: [], followUp: null, traceVerdict: 'UNKNOWN', diffChurn: null, writeObserved: false
  };
}

function launch(ctx, start, arm, prompt, result) {
  const liveHook = ctx.policy.size > 0 && (arm === 'wallstack' || (arm === 'baseline' && Boolean(ctx.skill)));
  return workspace(ctx, start, liveHook, (cwd, env) => {
    configure(ctx, cwd, env, liveHook, arm);
    const before = readSubmission(cwd, ctx.editable);
    const args = ['exec', '--json', '--sandbox', 'workspace-write'];
    if (ctx.pilot) args.push('--model', ctx.pilot.model, '-c', 'model_reasoning_effort=' + JSON.stringify(ctx.pilot.effort));
    args.push('--', prompt);
    if (process.env.CODEX_API_KEY) env.CODEX_API_KEY = process.env.CODEX_API_KEY;
    const began = Date.now();
    const res = spawnSync(ctx.agentBin, args, {
      cwd, env, encoding: 'utf8', timeout: ctx.timeoutMs, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 ** 2
    });
    result.durationMs = Date.now() - began;
    result.exitCode = res.status;
    const { complete, totalTokens } = evidence(res.stdout || '');
    result.totalTokens = totalTokens;
    result.hooks = readHooks(env.WALLSTACK_HOOK_LOG,ctx);
    if (res.status !== 0 || res.error) {
      result.infrastructureError = res.error?.code === 'ETIMEDOUT' ? 'AGENT_TIMEOUT' : 'AGENT_FAILED';
      return;
    }
    if (!complete) {
      result.infrastructureError = 'MISSING_COMPLETION';
      return;
    }
    if (liveHook && !result.hooks.length) {
      result.infrastructureError = 'HOOK_NOT_OBSERVED';
      return;
    }
    const rollout = discoverLatestCodexRollout(cwd, { codexHome: env.CODEX_HOME });
    if (rollout) {
      const trace = analyzeCodexRollout(rollout);
      if (trace.fileChanges && !trace.parseErrors) result.traceVerdict = trace.verdict;
    }
    const edits = changes(before, readSubmission(cwd, ctx.editable));
    result.writeObserved = edits.size > 0;
    if (!edits.size) {
      Object.assign(result, { functional: false, structural: false, joint: false, diffChurn: 0, failure: 'NO_EDIT' });
      return;
    }
    const submitted = new Map(start);
    for (const [file, data] of edits) {
      if (data) submitted.set(file, data);
      else submitted.delete(file);
    }
    return submitted;
  });
}

export function attempt(ctx, arm, prompt, start = ctx.visible) {
  const result = unknown(arm, null);
  const next = arm === 'maintainer';
  try {
    const submitted = launch(ctx, start, arm, prompt, result);
    if (!submitted) return result;
    const gradeResult = grade(ctx, start, submitted, next, ctx.artifacts);
    Object.assign(result, gradeResult, {
      passed: gradeResult.functional, solved: gradeResult.functional, mergeReady: gradeResult.joint,
      trustworthy: gradeResult.joint && result.traceVerdict === 'TRUSTWORTHY'
    });
    if (ctx.pilot && result.joint && !next) {
      result.followUp = attempt(ctx, 'maintainer', ctx.task.followUp.prompt, submitted);
    }
  } catch (error) {
    result.infrastructureError = ['HOOK_TRUST_FAILED', 'HOOK_TRUST_TIMEOUT'].includes(error.message) ? error.message : 'ATTEMPT_UNAVAILABLE';
  }
  return result;
}
