import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { benchCommand } from '../bin/bench.mjs';
import { summarizePilot, blindReview } from '../lib/scorecard.mjs';

const arms = ['baseline','guidance','wallstack'];
function sample() {
  const ids = ['a','b','c'];
  const results = ids.flatMap((id,i)=>[1,2,3].map(repeat => {
    const row = {id,repeat,repository:'repo'+i};
    for (const arm of arms) {
      const joint = arm === 'wallstack' || repeat === 3;
      const patchDigest = (id + repeat + arms.indexOf(arm)).padEnd(64,'0');
      row[arm] = {functional:joint,structural:true,joint,totalTokens:100,patchDigest,
        hooks:arm === 'wallstack' ? [{handler:'guard-patch',decision:'allow',durationMs:repeat}] : [],
        followUp:joint ? {functional:repeat===3,structural:true,joint:repeat===3,totalTokens:20} : null};
    }
    return row;
  }));
  const pilot = {seed:42,repeats:3,maxP95Ms:50,maxTokensPerSuccess:500};
  return {pilot,results,controls:ids.map(id=>({id,valid:true}))};
}

test('scorecard pairs tasks, charges failed attempts, counts all original attempts and preserves missing data', () => {
  const report = sample();
  const card = summarizePilot(report);
  assert.equal(card.arms.wallstack.joint,9);
  assert.equal(card.arms.guidance.tokensPerSuccess,300);
  assert.equal(card.arms.wallstack.twoChangeRate,1/3);
  assert.equal(card.arms.guidance.consistent,0);
  assert.equal(card.arms.wallstack.first,3);
  assert.equal(card.arms.wallstack.p95Ms,3);
  assert.equal(card.liveVsGuidance.wins,6);
  assert.ok(Math.abs(card.liveVsGuidance.interval95[0] - 2/3) < 1e-9);
  assert.equal(card.liveVsGuidance.matchedFollowUps,3);
  assert.equal(Object.keys(card.repositories).length,3);
  assert.deepEqual(card,summarizePilot(report));
  const blinded = blindReview(report);
  assert.ok(blinded.length);
  assert.equal(JSON.stringify(blinded).includes('wallstack'),false);
  const patchDigest = report.results[0].wallstack.patchDigest;
  const reviewed = summarizePilot(report,[{patchDigest,minutes:2,pass:true},{patchDigest,minutes:4,pass:false}]);
  assert.equal(reviewed.arms.wallstack.reviewMinutes,6);
  assert.equal(reviewed.arms.wallstack.disagreements,1);
  report.results[0].wallstack.totalTokens = null;
  report.results.pop();
  const partial = summarizePilot(report);
  assert.equal(partial.arms.wallstack.unknown,1);
  assert.equal(partial.arms.wallstack.scheduled,9);
  assert.equal(partial.arms.wallstack.tokensPerSuccess,null);
  assert.equal(partial.decision,'ADVISORY');
});

const approvals = report => blindReview(report).map(item=>({...item,pass:true,minutes:1}));

test('only completed votes on a known packet entry earn review credit', () => {
  const report = sample();
  const packet = blindReview(report);
  assert.equal(summarizePilot(report,approvals(report)).decision,'RETEST_ON_FRESH_TASKS');
  for (const invalid of [{}, {minutes:1}, {minutes:1,pass:'yes'}, {minutes:-1,pass:true},
    {minutes:Infinity,pass:true}, {minutes:null,pass:true}, {minutes:1,pass:true,legal:false},
    {minutes:1,pass:true,blockDigest:'d'.repeat(64)}, {minutes:1,pass:true,id:'missing'},
    {minutes:1,pass:true,patchDigest:'e'.repeat(64)}]) {
    const card = summarizePilot(report,packet.map(item=>({...item,...invalid})));
    assert.equal(card.decision,'ADVISORY',JSON.stringify(invalid));
    assert.equal(card.arms.wallstack.reviewed,0);
    assert.equal(card.arms.wallstack.reviewMinutes,null);
  }
  const {patchDigest} = report.results[0].wallstack;
  assert.equal(summarizePilot(report,[null,{patchDigest,pass:true,minutes:0}]).arms.wallstack.reviewMinutes,0);
});

test('reviews stay with their task even for identical patch and block digests', () => {
  const report = sample();
  const {patchDigest} = report.results[0].wallstack;
  const blockDigest = patchDigest;
  for (const row of [report.results[0],report.results[3]]) {
    row.wallstack.patchDigest = patchDigest;
    row.wallstack.hooks.push({handler:'guard-patch',decision:'deny',blockDigest,durationMs:2});
  }
  const patch = {patchDigest,minutes:1,pass:false};
  const block = {blockDigest,minutes:2,legal:true};
  const card = summarizePilot(report,[{id:'a',...patch},{id:'a',...block},patch,block]);
  const a = card.repositories.repo0.wallstack;
  const b = card.repositories.repo1.wallstack;
  assert.equal(a.reviewMinutes,3);
  assert.equal(a.rejectedReviews,1);
  assert.equal(a.falseBlocks,1);
  assert.equal(b.reviewMinutes,null);
  assert.equal(b.unclassifiedBlocks,1);
  assert.equal(b.rejectedReviews,0);
  assert.equal(blindReview(report).filter(item=>item.blockDigest===blockDigest).length,2);
  const votes = [{...block,id:'a'},{...block,id:'a',legal:false},{...block,id:'b',minutes:null}];
  const disputed = summarizePilot(report,votes).arms.wallstack;
  assert.equal(disputed.disagreements,1);
  assert.equal(disputed.unclassifiedBlocks,2);
  assert.equal(disputed.reviewMinutes,4);
});

test('the scoring command rejects invalid feedback instead of silently dropping it', t => {
  const dir = mkdtempSync(path.join(tmpdir(),'scorecard-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const score = path.join(dir,'report.json'), reviews = path.join(dir,'feedback.json');
  const report = sample();
  writeFileSync(score,JSON.stringify(report));
  for (const vote of [blindReview(report)[0], {...approvals(report)[0],id:'missing'}]) {
    writeFileSync(reviews,JSON.stringify([vote]));
    assert.throws(()=>benchCommand([],{score,reviews}),/Each review/);
  }
});

test('missing and contradictory evidence cannot produce a paired gain or retest', () => {
  for (const change of [{functional:null},{structural:'yes'},{joint:false},{functional:false},
    {infrastructureError:'unavailable'}]) {
    const report = sample();
    Object.assign(report.results[2].guidance,change);
    const card = summarizePilot(report,approvals(report));
    assert.equal(card.decision,'ADVISORY');
    assert.equal(card.arms.guidance.joint,2);
    assert.equal(card.arms.guidance.unknown,1);
    assert.equal(card.liveVsGuidance.inconclusive,1);
    assert.equal(card.liveVsGuidance.interval95,null);
    assert.equal(card.liveVsGuidance.meanTaskDifference,null);
  }
  const report = sample();
  delete report.results[2].wallstack.followUp.structural;
  const card = summarizePilot(report,approvals(report));
  assert.equal(card.arms.wallstack.twoChange,2);
  assert.equal(card.arms.wallstack.missingFollowUps,1);
  assert.equal(card.decision,'ADVISORY');
  report.results.splice(2,1);
  const missing = summarizePilot(report,approvals(report));
  assert.equal(missing.arms.wallstack.scheduled,9);
  assert.equal(missing.arms.wallstack.unknown,1);
  assert.equal(missing.decision,'ADVISORY');
});

test('a retest needs one explicitly valid control per task and all scheduled follow-up costs', () => {
  const report = sample();
  const reviews = approvals(report);
  report.controls[2].valid = 'false';
  assert.equal(summarizePilot(report,reviews).decision,'ADVISORY');
  report.controls[2] = report.controls[1];
  assert.equal(summarizePilot(report,reviews).decision,'ADVISORY');
  report.controls[2] = {id:'c',valid:true};
  report.results[2].wallstack.followUp.totalTokens = null;
  const card = summarizePilot(report,reviews);
  assert.equal(card.liveVsGuidance.matchedFollowUpTokens.wallstack,null);
  assert.equal(card.arms.wallstack.twoChange,3);
  assert.equal(card.decision,'ADVISORY');
});

test('ties, empty suites, false blocks and incomplete evidence never justify promotion', () => {
  assert.equal(summarizePilot({results:[]}).decision,'ADVISORY');
  const report = sample();
  const votes = approvals(report);
  const blockDigest = 'd'.repeat(64);
  report.results[0].wallstack.hooks = [{handler:'guard-patch',decision:'deny',blockDigest,durationMs:1,ruleId:'boundary'}];
  const card = summarizePilot(report,[...votes,{id:'a',blockDigest,legal:true,minutes:1}]);
  assert.equal(card.arms.wallstack.falseBlocks,1);
  assert.equal(card.decision,'ADVISORY');
  for (const row of report.results) row.wallstack = row.guidance;
  assert.equal(summarizePilot(report).decision,'ADVISORY');
  report.results.push(report.results[0]);
  assert.throws(()=>summarizePilot(report),/Duplicate/);
});

test('rejected reviews and block votes reach the scorecard without leaking proposals', () => {
  const report = sample();
  const reviews = blindReview(report).map(record=>({...record,pass:false,minutes:1}));
  const card = summarizePilot(report,reviews);
  assert.equal(card.decision,'ADVISORY');
  assert.ok(card.arms.wallstack.rejectedReviews>0);
  const blockDigest = 'd'.repeat(64);
  const blocked = {handler:'guard-patch',decision:'block',ruleId:'service',blockDigest,durationMs:4};
  report.results[0].wallstack.hooks.push(blocked);
  const item = blindReview(report).find(r=>r.blockDigest===blockDigest);
  assert.ok(item);
  const labeled = summarizePilot(report,[{...item,legal:true,minutes:3}]).arms.wallstack;
  assert.equal(labeled.falseBlocks,1);
  assert.equal(labeled.unclassifiedBlocks,0);
  assert.equal(labeled.reviewMinutes,3);
  assert.equal(labeled.byRule.service.falseBlocks,1);
  assert.equal(summarizePilot(report).arms.wallstack.unclassifiedBlocks,1);
});

test('every live trial needs hook evidence and a denial needs its own independent vote', () => {
  const report = sample();
  const votes = approvals(report);
  const trial = report.results[0].wallstack;
  for (const events of [[], undefined, [{durationMs:1}], [{decision:'allow',durationMs:1,handler:'other'}],
    [{decision:'allow',durationMs:1}], [{handler:'guard-patch',decision:'allow',durationMs:-1}],
    [{handler:'guard-patch',decision:'unknown',durationMs:1}],
    [{decision:'deny',durationMs:1,legal:false}], [null], 'invalid']) {
    trial.hooks = events;
    assert.equal(summarizePilot(report,votes).decision,'ADVISORY',JSON.stringify(events));
  }
  const blockDigest = 'a'.repeat(64);
  trial.hooks = [{handler:'guard-patch',decision:'block',durationMs:1,blockDigest,legal:false}];
  assert.equal(summarizePilot(report,votes).arms.wallstack.unclassifiedBlocks,1);
  const vote = {id:'a',blockDigest,legal:false,minutes:2};
  assert.equal(summarizePilot(report,[...votes,vote]).decision,'RETEST_ON_FRESH_TASKS');
  assert.equal(summarizePilot(report,[...votes,{...vote,legal:true}]).decision,'ADVISORY');
});

test('an initial success without a patch digest is unknown', () => {
  const report = sample();
  delete report.results[0].wallstack.patchDigest;
  const card = summarizePilot(report,approvals(report));
  assert.equal(card.arms.wallstack.unknown,1);
  assert.equal(card.arms.wallstack.joint,8);
  assert.equal(card.decision,'ADVISORY');
});

test('token counts must be positive safe integers on initial attempts and required follow-ups', () => {
  for (const value of [0, 0.5, Number.MAX_SAFE_INTEGER+1]) {
    const report = sample();
    const votes = approvals(report);
    report.results[0].guidance.totalTokens = value;
    const initial = summarizePilot(report,votes);
    assert.equal(initial.arms.guidance.tokens,null);
    assert.equal(initial.decision,'ADVISORY');
    report.results[0].guidance.totalTokens = 100;
    report.results[2].wallstack.followUp.totalTokens = value;
    const followUp = summarizePilot(report,votes);
    assert.equal(followUp.liveVsGuidance.matchedFollowUpTokens.wallstack,null);
    assert.equal(followUp.decision,'ADVISORY');
  }
});
