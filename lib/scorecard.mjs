import { createHash } from 'node:crypto';

const arms = ['baseline', 'guidance', 'wallstack'];
const count = (rows, predicate) => rows.filter(predicate).length;
const average = values => values.length ? values.reduce((a,b) => a+b,0) / values.length : null;
const percentile = (values, p) => values.length
  ? [...values].sort((a,b) => a-b)[Math.ceil(values.length*p)-1] : null;
const measured = v => Number.isFinite(v) && v >= 0;
const validTokens = v => Number.isSafeInteger(v) && v > 0;
const total = (values,valid=measured) => values.length && values.every(valid) ? values.reduce((a,b) => a+b,0) : null;
const validDigest = v => typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v);
const unknownGrade = trial => typeof trial?.functional !== 'boolean' || typeof trial.structural !== 'boolean' ||
  trial.joint !== (trial.functional && trial.structural) || Boolean(trial.infrastructureError);
const unknown = trial => unknownGrade(trial) || (trial.joint && !validDigest(trial.patchDigest));
const success = trial => !unknown(trial) && trial.joint;
const hooksOf = trial => Array.isArray(trial?.hooks) ? trial.hooks : [];
const blocked = hook => ['deny','block'].includes(hook?.decision);
const validHook = hook => hook?.handler === 'guard-patch' && measured(hook.durationMs) &&
  (hook.decision === 'allow' || blocked(hook));
const key = (id,kind,digest) => JSON.stringify([id,kind,digest]);

// Keep all repeats of a task in the same bootstrap sample.
function interval(deltas, seed) {
  if (deltas.length < 2) return null;
  const estimates = [];
  for (let i=0; i<2000; i++) {
    let sum = 0;
    for (let j=0; j<deltas.length; j++) {
      seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
      sum += deltas[Math.floor((seed / 2**32) * deltas.length)];
    }
    estimates.push(sum/deltas.length);
  }
  return [percentile(estimates,0.025),percentile(estimates,0.975)];
}

function compare(tasks, newer, older, seed) {
  const pairs = tasks.flat();
  const difference = row => Number(success(row[newer])) - Number(success(row[older]));
  const complete = pairs.filter(row => !unknown(row[newer]) && !unknown(row[older]));
  const effects = complete.length === pairs.length ? tasks.map(rows => average(rows.map(difference))) : [];
  const matched = pairs.filter(row => success(row[newer]) && success(row[older]));
  const matchedCost = arm => total(matched.map(row=>row[arm].followUp?.totalTokens),validTokens);
  const wins = count(complete, row=>difference(row)>0);
  const losses = count(complete, row=>difference(row)<0);
  return {
    wins, losses, ties:complete.length-wins-losses, inconclusive:pairs.length-complete.length,
    meanTaskDifference:average(effects), interval95:interval(effects,seed),
    matchedFollowUps:matched.length,
    matchedFollowUpTokens:{[newer]:matchedCost(newer), [older]:matchedCost(older)}
  };
}

function tally(tasks, arm, reviews) {
  const rows = tasks.flat();
  const trials = rows.map(row=>row[arm]);
  const joint = count(trials,success);
  const tokens = total(trials.map(t=>t?.totalTokens),validTokens);
  const hooks = rows.flatMap(row=>hooksOf(row[arm]).map(h=>({...h,key:key(row.id,'block',h?.blockDigest)})));
  const completeHooks = trials.every(t=>hooksOf(t).length > 0) && hooks.every(validHook);
  const blocks = hooks.filter(blocked).map(h=>{
    const votes = (reviews.get(h.key) || []).map(r=>r.legal);
    const disputed = votes.includes(true) && votes.includes(false);
    return {...h,disputed,legal:disputed ? null : votes[0]};
  });
  const byRule = Object.fromEntries([...new Set(blocks.map(h=>h.ruleId || 'other'))].map(rule=>{
    const events = blocks.filter(h=>(h.ruleId || 'other') === rule);
    return [rule,{
      blocked:events.length, falseBlocks:count(events,h=>h.legal === true),
      confirmed:count(events,h=>h.legal === false), p95Ms:percentile(events.map(h=>h.durationMs),0.95)
    }];
  }));
  const patch = row => key(row.id,'patch',row[arm]?.patchDigest);
  const reviewed = [...new Set(rows.map(patch))].filter(k=>reviews.has(k));
  const passing = new Set(rows.filter(row=>success(row[arm])).map(patch));
  const rejected = reviewed.filter(k=>reviews.get(k).some(r=>!r.pass));
  const labels = new Set([...reviewed,...blocks.map(h=>h.key)]);
  const minutes = [...labels].flatMap(k=>(reviews.get(k) || []).map(r=>r.minutes));
  const scheduled = trials.length;
  const twoChange = count(trials,t=>success(t) && !unknownGrade(t.followUp) && t.followUp.joint);
  return {
    scheduled, functional:count(trials,t=>t?.functional === true),
    structural:count(trials,t=>t?.structural === true),
    joint, rate:scheduled ? joint/scheduled : null,
    failures:count(trials,t=>!unknown(t) && !success(t)), unknown:count(trials,unknown),
    infrastructureErrors:count(trials,t=>t?.infrastructureError),
    first:count(tasks,rows=>success(rows[0][arm])),
    consistent:count(tasks,rows=>rows.every(r=>success(r[arm]))),
    twoChange, twoChangeRate:scheduled ? twoChange/scheduled : null,
    missingFollowUps:count(trials,t=>success(t) && unknownGrade(t.followUp)),
    missingFollowUpCosts:count(trials,t=>success(t) && !validTokens(t.followUp?.totalTokens)),
    tokens, tokensPerSuccess:joint && tokens !== null ? tokens/joint : null,
    hookCount:hooks.length, blocks:blocks.length, byRule,
    falseBlocks:count(blocks,h=>h.legal === true),
    unclassifiedBlocks:count(blocks,h=>typeof h.legal !== 'boolean'),
    p95Ms:completeHooks ? percentile(hooks.map(h=>h.durationMs),0.95) : null,
    reviewMinutes:total(minutes), reviewed:reviewed.length,
    rejectedReviews:count(rejected,k=>passing.has(k)),
    disagreements:count(rejected,k=>reviews.get(k).some(r=>r.pass))+count(blocks,b=>b.disputed)
  };
}

export function blindReview(report) {
  const packets = new Map();
  function add(label,item) {
    packets.set(createHash('sha256').update(label).digest('hex'),item);
  }
  for (const row of report.results) {
    for (const arm of arms) {
      for (const hook of hooksOf(row[arm])) {
        if (!blocked(hook) || !validDigest(hook.blockDigest)) continue;
        add(key(row.id,'block',hook.blockDigest),{id:row.id,blockDigest:hook.blockDigest,minutes:null,legal:null});
      }
      const patchDigest = row[arm]?.patchDigest;
      if (!validDigest(patchDigest)) continue;
      add(key(row.id,'patch',patchDigest),{id:row.id,patchDigest,minutes:null,pass:null});
    }
  }
  return [...packets.keys()].sort().map(key=>packets.get(key));
}

function collectReviews(report, feedback, strict) {
  const reviews = new Map();
  const error = 'Each review needs nonnegative minutes, a matching task and either patchDigest with pass or blockDigest with legal';
  if (!Array.isArray(feedback)) throw new Error(error);
  if (!feedback.length) return reviews;
  const packet = blindReview(report);
  for (const vote of feedback) {
    const block = vote?.blockDigest !== undefined;
    const digest = block ? vote.blockDigest : vote?.patchDigest;
    const valid = measured(vote?.minutes) && typeof digest === 'string' && digest.trim() &&
      (block ? typeof vote.legal === 'boolean' && vote.pass === undefined && vote.patchDigest === undefined
        : typeof vote.pass === 'boolean' && vote.legal === undefined);
    const matches = valid ? packet.filter(item=>(vote.id === undefined || item.id === vote.id) &&
      (block ? item.blockDigest : item.patchDigest) === digest) : [];
    if (matches.length !== 1) {
      if (strict) throw new Error(error);
      continue;
    }
    const label = key(matches[0].id,block ? 'block' : 'patch',digest);
    if (!reviews.has(label)) reviews.set(label,[]);
    reviews.get(label).push(vote);
  }
  return reviews;
}

export function summarizePilot(report, feedback = [], {strictReviews=false} = {}) {
  const reviews = collectReviews(report,feedback,strictReviews);
  const {seed=1,repeats=3,maxP95Ms,maxTokensPerSuccess} = report.pilot || {};
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 1000) throw new Error('Invalid pilot repeats');
  const groups = new Map();
  const controls = report.controls || [];
  for (const c of controls) groups.set(c.id,[]);
  const validControls = groups.size === controls.length && controls.every(c=>c.valid === true);
  for (const row of report.results) {
    if (!Number.isInteger(row.repeat) || row.repeat < 1 || row.repeat > repeats) throw new Error('Invalid repeat number');
    if (!groups.has(row.id)) groups.set(row.id,[]);
    const group = groups.get(row.id);
    if (group[row.repeat-1]) throw new Error('Duplicate task repeat');
    group[row.repeat-1] = row;
  }
  const tasks = [...groups].map(([id,rows]) => {
    const repository = rows.find(Boolean)?.repository || controls.find(c=>c.id===id)?.repository || 'unknown';
    return Array.from({length:repeats},(_,i)=>rows[i] || {id,repository,repeat:i+1});
  });
  const aggregate = subset => Object.fromEntries(arms.map(arm=>[arm,tally(subset,arm,reviews)]));
  const outcomes = aggregate(tasks);
  const names = [...new Set(tasks.map(group=>group[0].repository))];
  const repositories = Object.fromEntries(names.map(name=>[name,aggregate(tasks.filter(group=>group[0].repository===name))]));
  const liveVsGuidance = compare(tasks,'wallstack','guidance',seed);
  const guidanceVsBaseline = compare(tasks,'guidance','baseline',seed);
  const live = outcomes.wallstack;
  const reasons = [];
  if (report.scripted) reasons.push('Scripted rehearsal');
  if (!tasks.length || tasks.length !== controls.length || !validControls) reasons.push('Missing or invalid controls');
  if (!(liveVsGuidance.interval95?.[0] > 0)) reasons.push('No clear paired gain');
  if (live.functional < outcomes.guidance.functional) reasons.push('Functional regressions');
  if (live.falseBlocks || live.unclassifiedBlocks) reasons.push('Legal or unclassified blocks');
  if (Object.values(outcomes).some(a=>a.unknown || a.missingFollowUps || a.missingFollowUpCosts || a.tokens === null)) {
    reasons.push('Incomplete evidence');
  }
  if (!measured(maxP95Ms) || live.p95Ms === null || live.p95Ms > maxP95Ms) reasons.push('Latency budget unmet or unknown');
  if (!measured(maxTokensPerSuccess) || live.tokensPerSuccess === null || live.tokensPerSuccess > maxTokensPerSuccess) {
    reasons.push('Cost budget unmet or unknown');
  }
  if (Object.values(outcomes).some(a=>a.rejectedReviews)) reasons.push('Review rejected a joint success');
  if (Object.values(outcomes).some(a=>!a.reviewed || a.disagreements)) reasons.push('Review incomplete or disputed');
  return {tasks:tasks.length, repeats, arms:outcomes, repositories, liveVsGuidance, guidanceVsBaseline,
    decision:reasons.length ? 'ADVISORY' : 'RETEST_ON_FRESH_TASKS', reasons};
}
