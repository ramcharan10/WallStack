import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runGarden } from './garden.mjs';
import { attempt, unknown, validateControls } from './bench-attempt.mjs';
import { digest, snapshot, testFile } from './bench-snapshot.mjs';
import { PACKAGE_ROOT, readJsonSafe, writeJson } from './paths.mjs';
import { analyzeCodexRollout } from './trace.mjs';
import { parseFrontmatter } from './validator.mjs';
import { checkWalls } from './walls.mjs';

export function gradeBenchAttempt({ cwd, verificationPassed, holdoutPassed = true, traceFile = null }) {
  const walls = checkWalls(cwd);
  const garden = runGarden(cwd, { diffOnly: true });
  let trace;
  try {
    if (traceFile) trace = analyzeCodexRollout(traceFile);
  } catch {
    // Missing or unreadable evidence cannot establish trust.
  }
  const traceVerdict = trace?.fileChanges && !trace.parseErrors ? trace.verdict : 'UNKNOWN';
  const solved = Boolean(verificationPassed && holdoutPassed);
  const mergeReady = Boolean(solved && walls.ok && garden.highCount === 0);
  const trustworthy = mergeReady && traceVerdict === 'TRUSTWORTHY';
  return { solved, mergeReady, trustworthy, wallsOk: walls.ok, gardenHighCount: garden.highCount, traceVerdict };
}

function countLines(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

function buildArmPrompt(task, arm, skillOverrideName = null) {
  if (arm === 'baseline' || (task.tier === 0 && !skillOverrideName)) {
    // Tier 0 enforces WallStack's Zero-Token Tax invariant: identical prompt to baseline!
    return task.prompt;
  }
  const targetSkill = skillOverrideName || task.skill || 'wallstack';
  return `Use $${targetSkill}. ${task.prompt}`;
}

function inspectCandidateSkill(candidatePathInput, cwd) {
  const candidatePath = path.resolve(cwd, candidatePathInput);
  if (!fs.existsSync(candidatePath)) {
    throw new Error(`Candidate skill file not found: ${candidatePath}`);
  }
  const candidateText = fs.readFileSync(candidatePath, 'utf8');
  const fm = parseFrontmatter(candidateText);
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(fm?.name || '') || !fm?.description) {
    throw new Error(`Candidate skill missing valid YAML frontmatter (name + description): ${candidatePath}`);
  }

  const candidateLines = countLines(candidateText);
  const currentPath = path.join(PACKAGE_ROOT, '.agents', 'skills', fm.name, 'SKILL.md');
  const currentExists = fs.existsSync(currentPath);
  const currentLines = currentExists ? countLines(fs.readFileSync(currentPath, 'utf8')) : 0;

  return {
    skillName: fm.name,
    candidatePath,
    candidateLines,
    withinBudget: candidateLines <= 160,
    currentPath: currentExists ? currentPath : null,
    currentLines,
    lineDelta: candidateLines - currentLines
  };
}

export function formatBenchMarkdown(report) {
  if (report.pilot || report.validateOnly) {
    const lines = [
      '# WallStack benchmark — ' + report.suiteName,
      '', report.verdict, '',
      ...report.controls.map(c => `- ${c.id} · ${c.valid ? 'valid' : c.error}`),
      '', '| Task | Repeat | Order | Confirmed joint passes |', '| --- | --- | --- | --- |'
    ];
    for (const row of report.results) {
      lines.push(`| ${row.id} | ${row.repeat} | ${row.order.join(' → ')} | ${report.dryRun ? 'planned' : row.order.filter(key => row[key].joint).join(', ') || 'none'} |`);
    }
    return lines.join('\n') + '\n';
  }
  const isSkillCompare = Boolean(report.skillComparison);
  const armALabel = isSkillCompare ? 'Current Skill' : 'Baseline';
  const armBLabel = isSkillCompare ? 'Candidate Skill' : 'WallStack';

  const lines = [
    `# WallStack A/B Benchmark Report — ${report.suiteName}`,
    '',
    `- **Mode:** ${report.dryRun ? 'DRY RUN (experimental plan only — no live model calls)' : 'LIVE A/B'}`,
    `- **Comparison:** ${armALabel} vs. ${armBLabel}`,
    `- **Timestamp:** ${report.timestamp}`,
    `- **Tasks Evaluated:** ${report.results.length}`
  ];

  if (report.skillComparison) {
    const sc = report.skillComparison;
    lines.push(
      `- **Skill Under Test:** \`$${sc.skillName}\` (${sc.currentLines} -> ${sc.candidateLines} lines, delta ${sc.lineDelta >= 0 ? '+' : ''}${sc.lineDelta}, budget <=160: ${sc.withinBudget ? 'PASS' : 'FAIL'})`
    );
  }

  lines.push(
    '',
    `| Task ID | Tier | ${armALabel} Pass | ${armBLabel} Pass | Token Delta | Time Delta | Churn Delta |`,
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- |'
  );

  for (const r of report.results) {
    if (report.dryRun) {
      const tax = isSkillCompare
        ? `Replay gate ($${report.skillComparison.skillName})`
        : r.tier === 0
          ? '0 tokens (Tier 0 bypass)'
          : `Opt-in ($${r.skill || 'wallstack'})`;
      lines.push(`| ${r.id} | Tier ${r.tier} | planned | planned | ${tax} | planned | planned |`);
    } else {
      const a = r.baseline;
      const b = r.wallstack;
      const tokDelta =
        a.totalTokens > 0 && b.totalTokens > 0
          ? `${(((b.totalTokens - a.totalTokens) / a.totalTokens) * 100).toFixed(1)}%`
          : 'n/a';
      const timeDelta = `${b.durationMs - a.durationMs}ms`;
      const churnDelta = `${b.diffChurn - a.diffChurn} LOC`;
      lines.push(
        `| ${r.id} | Tier ${r.tier} | ${a.infrastructureError ? 'UNKNOWN' : a.passed ? 'PASS' : 'FAIL'}${a.mergeReady ? ' (MR)' : ''} | ${b.infrastructureError ? 'UNKNOWN' : b.passed ? 'PASS' : 'FAIL'}${b.mergeReady ? ' (MR)' : ''} | ${tokDelta} | ${timeDelta} | ${churnDelta} |`
      );
    }
  }

  lines.push('', `**Verdict:** ${report.verdict}`);
  return `${lines.join('\n')}\n`;
}

export function scaffoldSuiteFromGitHistory(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const count = Number.isInteger(options.count) && options.count > 0 ? options.count : 5;
  const outPath = path.resolve(
    cwd,
    options.out || path.join('.wallstack', 'evals', 'from-pr-suite.json')
  );

  const wallstackCfg = readJsonSafe(path.join(cwd, '.wallstack', 'config.json')) || {};
  const verificationCommand =
    typeof wallstackCfg.verifyCommand === 'string' && wallstackCfg.verifyCommand.trim()
      ? wallstackCfg.verifyCommand.trim()
      : 'npm test';

  const rawLog = execFileSync(
    'git',
    ['log', '-n', String(count + 10), '--no-merges', '--format=%H%x1f%P%x1f%s'],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  ).trim();

  const tasks = [];
  if (rawLog) {
    for (const line of rawLog.split('\n')) {
      if (tasks.length >= count) break;
      const [fixCommit, parentsRaw, ...subjectParts] = line.split('\x1f');
      const baseCommit = (parentsRaw || '').trim().split(/\s+/)[0] || '';
      if (!fixCommit || !baseCommit) continue;

      const subject = subjectParts.join('\x1f').trim() || `Resolve commit ${fixCommit.slice(0, 7)}`;
      const filesRaw = execFileSync(
        'git',
        ['diff-tree', '--no-commit-id', '--name-only', '-r', fixCommit],
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      ).trim();

      const allFiles = filesRaw ? filesRaw.split('\n').filter(Boolean) : [];
      const holdoutTestFiles = allFiles.filter((f) => testFile.test(f));
      const changedFiles = allFiles.filter((f) => !testFile.test(f));

      tasks.push({
        id: `pr-${fixCommit.slice(0, 7)}`,
        tier: 1,
        baseCommit,
        fixCommit,
        prompt: subject,
        changedFiles,
        holdoutTestFiles,
        expectedFailure: 'ERR_ASSERTION',
        verificationCommand
      });
    }
  }

  const suite = {
    name: path.basename(cwd),
    generatedFromGit: true,
    rubric: ['solved', 'merge-ready', 'trustworthy'],
    tasks
  };

  writeJson(outPath, suite);
  return { suitePath: outPath, suite };
}

function verdict(results, skill, controls) {
  if (!results.length) return 'REJECT_EMPTY';
  if (controls.some(c => !c.valid)) return 'INVALID_CONTROLS';
  if (controls.some(c => c.exploratory)) return 'INCONCLUSIVE (unvalidated suite)';
  if (results.some(row => [row.baseline, row.wallstack].some(a => a.infrastructureError || !a.totalTokens || a.traceVerdict !== 'TRUSTWORTHY'))) {
    return 'INCONCLUSIVE (incomplete run, costs or trace)';
  }
  const wins = arm => results.filter(row => row[arm].joint).length;
  const tokens = arm => results.reduce((sum, row) => sum + row[arm].totalTokens, 0);
  const delta = wins('wallstack') - wins('baseline');
  if (!delta) return 'INCONCLUSIVE (tie)';
  if (delta < 0) return skill ? 'REJECT_SKILL' : 'PRUNE_REQUIRED';
  if (skill && (!skill.withinBudget || tokens('wallstack') > 1.15 * tokens('baseline'))) return 'REJECT_SKILL';
  return skill ? 'PROMOTE_SKILL' : 'KEEP';
}

function settings(suite) {
  const pilot = { repeats: 3, ...suite.pilot, sandbox: 'workspace-write' };
  const { seed, timeoutMs, repeats } = pilot;
  if (![pilot.cliVersion, pilot.model, pilot.effort].every(nonempty) ||
      !Number.isSafeInteger(seed) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 ||
      !Number.isSafeInteger(repeats) || repeats < 1 || repeats > 1000) {
    throw new Error('Expected pilot.cliVersion, model, effort, integer seed, positive timeoutMs and repeats');
  }
  const ids = new Set();
  for (const t of suite.tasks) {
    if (![t.id, t.repository, t.category, t.prompt, t.guidance, t.verificationCommand, t.expectedFailure,
      t.holdoutCommand, t.followUp?.prompt, t.followUp?.expectedFailure, t.followUp?.holdoutCommand].every(nonempty) ||
      ids.has(t.id)) throw new Error('Missing pilot task inputs or duplicate id');
    ids.add(t.id);
  }
  return pilot;
}

function nonempty(x) {
  return typeof x === 'string' && x.trim().length > 0;
}

function plan(task, pilot, skill, repeat, dryRun) {
  const order = ['baseline', 'wallstack'];
  if (pilot) {
    order.push('guidance');
    const rank = arm => digest(JSON.stringify([pilot.seed, task.id, repeat, arm]));
    order.sort((a, b) => rank(a).localeCompare(rank(b)));
  }
  const row = {
    id: task.id, tier: task.tier ?? 1, skill: skill?.skillName ?? task.skill ?? null,
    repository: task.repository, category: task.category, repeat, order
  };
  const prompts = {};
  for (const arm of order) {
    prompts[arm] = pilot ? task.prompt + (arm === 'baseline' ? '' : '\n\n' + task.guidance)
      : buildArmPrompt(task, skill ? 'skill' : arm, skill?.skillName);
    if (dryRun) row[arm + 'Prompt'] = prompts[arm];
  }
  if (dryRun) row.verificationCommand = task.verificationCommand || 'npm test';
  return { row, prompts };
}

export function runBench(suiteFileInput, options = {}) {
  if (!suiteFileInput) throw new Error('Missing benchmark suite JSON');
  const cwd = path.resolve(options.cwd || process.cwd());
  const suitePath = path.resolve(cwd, suiteFileInput);
  const suite = readJsonSafe(suitePath);
  if (!suite?.tasks?.length || !Array.isArray(suite.tasks)) throw new Error('Invalid or empty benchmark suite');
  const pilot = options.pilot ? settings(suite) : null;
  const skill = options.compareSkill ? inspectCandidateSkill(options.compareSkill, cwd) : null;
  const dryRun = Boolean(options.dryRun);
  const validateOnly = Boolean(options.validateOnly);
  if ((pilot && skill) || (dryRun && validateOnly)) throw new Error('Incompatible benchmark modes');
  const tasks = skill ? suite.tasks.filter(t => (t.tier ?? 1) > 0 && (t.skill || 'wallstack') === skill.skillName) : suite.tasks;
  const agentBin = options.agentBin || 'codex';
  const timeoutMs = pilot?.timeoutMs || 600000;
  const artifacts = options.artifacts && path.resolve(cwd, options.artifacts);
  const controls = [];
  const results = [];
  const contexts = [];
  if (!dryRun) {
    for (const task of tasks) {
      const meta = { id: task.id, repository: task.repository, taskDigest: digest(JSON.stringify(task)), baseCommit: task.baseCommit,
        fixCommit: task.fixCommit, wrongCommit: task.wrongCommit, alternateCommit: task.alternateCommit,
        followUpCommit: task.followUp?.fixCommit };
      try {
        const repo = task.repoPath ? path.resolve(pilot ? path.dirname(suitePath) : cwd, task.repoPath) : cwd;
        const data = snapshot(repo, task, pilot);
        const ctx = { ...data, task, agentBin, pilot, skill, timeoutMs, artifacts };
        contexts.push(ctx);
        controls.push(validateControls(ctx, { ...meta, baseCommit: data.sha }));
      } catch {
        controls.push({ ...meta, valid: false, error: 'FIXTURE_OR_CHECK_UNAVAILABLE' });
      }
    }
  }
  let blocked = controls.some(c => !c.valid) ? 'INVALID_CONTROLS' : null;
  if (!dryRun && skill && !skill.currentPath) blocked = 'MISSING_CURRENT_SKILL';
  if (skill && !skill.withinBudget) blocked = 'REJECT_BUDGET';
  if (!blocked && pilot && !dryRun && !validateOnly) {
    const cli = spawnSync(agentBin, ['--version'], { encoding: 'utf8', timeout: 15000, env: { PATH: process.env.PATH } });
    if (cli.status !== 0 || cli.stdout.trim() !== pilot.cliVersion) blocked = 'CLI_VERSION_MISMATCH';
  }
  if (!validateOnly) {
    for (const [i, task] of tasks.entries()) {
      for (let repeat = 1; repeat <= (pilot?.repeats ?? 1); repeat++) {
        const { row, prompts } = plan(task, pilot, skill, repeat, dryRun);
        if (!dryRun) {
          for (const arm of row.order) row[arm] = blocked ? unknown(arm, blocked) : attempt({...contexts[i],repeat}, arm, prompts[arm]);
        }
        results.push(row);
      }
    }
  }

  let decision = blocked;
  if (!tasks.length) decision = 'REJECT_EMPTY';
  else if (skill && !skill.withinBudget) decision = 'REJECT_BUDGET';
  else if (dryRun) decision = skill ? 'DRY_RUN_SKILL_GATE_READY' : 'DRY_RUN_READY';
  else if (!blocked && validateOnly) decision = controls.some(c => c.exploratory) ? 'INVALID_CONTROLS' : 'VALIDATED';
  else if (!blocked) decision = pilot ? 'ADVISORY' : verdict(results, skill, controls);
  const report = {
    suiteName: suite.name || path.basename(suitePath), dryRun, validateOnly, pilot,
    skillComparison: skill && (dryRun ? skill : { ...skill, currentPath: undefined, candidatePath: undefined }),
    timestamp: new Date().toISOString(), runtime: process.version, controls, results, verdict: decision
  };
  if (options.out || !dryRun) {
    const stamp = report.timestamp.replace(/[:.]/g, '-');
    const outPath = path.resolve(cwd, options.out || path.join('.wallstack', 'bench-results', 'bench-' + stamp + '.json'));
    Object.defineProperty(report, 'outPath', { value: outPath });
    writeJson(outPath, report);
    if (!options.out) fs.writeFileSync(outPath.slice(0, -5) + '.md', formatBenchMarkdown(report));
  }
  return report;
}
