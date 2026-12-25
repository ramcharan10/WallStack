import test from 'node:test';
import assert from 'node:assert/strict';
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
        hooks:arm === 'wallstack' ? [{decision:'allow',durationMs:repeat}] : [],
        followUp:joint ? {joint:repeat===3,totalTokens:20} : null};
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

test('ties, empty suites, false blocks and incomplete evidence never justify promotion', () => {
  assert.equal(summarizePilot({results:[]}).decision,'ADVISORY');
  const report = sample();
  report.results[0].wallstack.hooks = [{decision:'deny',legal:true,durationMs:1,ruleId:'boundary'}];
  assert.equal(summarizePilot(report).arms.wallstack.falseBlocks,1);
  assert.equal(summarizePilot(report).decision,'ADVISORY');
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
  const blocked = {decision:'block',ruleId:'service',blockDigest,durationMs:4};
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
