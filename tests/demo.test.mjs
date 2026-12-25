import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

test('offline demo blocks a new edge, proves the alternative, retires debt and rejects deletion', () => {
  const result = JSON.parse(execFileSync(process.execPath,['evals/boundary-demo.mjs'],{encoding:'utf8'}));
  assert.equal(result.existing,1);
  assert.equal(result.pruned,0);
  assert.equal(result.corrected.functional,true);
  assert.equal(result.deleted.structural,true);
  assert.equal(result.deleted.functional,false);
  assert.equal(result.reintroduced,'deny');
  assert.ok(result.rules.every(r=>r.caught>0 && !r.falseBlocks && r.p95Ms >= 0));
  assert.match(result.repair,/service/);
});
