import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  browseClick,
  browseEvaluate,
  browseGoto,
  browseScreenshot,
  browseStatus,
  browseText,
  findChromeBinary,
  startBrowse,
  stopBrowse
} from '../lib/browse.mjs';
import { initFeatureMaps, triageIssue } from '../lib/intake.mjs';
import { initStateMachineSpec, modelCheckSpec } from '../lib/model-check.mjs';
import { readJsonSafe } from '../lib/paths.mjs';

test('model-check verifies valid state machine, catches invariant bug + deadlock, and supports expectFail', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-mc-'));
  try {
    const { dest } = initStateMachineSpec('valid.mjs', { cwd: dir });
    const outDir = path.join(dir, 'charts');
    const okRes = await modelCheckSpec(dest, { cwd: dir, outDir });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.foundDefect, false);
    assert.match(okRes.mermaid, /stateDiagram-v2/);
    assert.ok(fs.existsSync(path.join(outDir, 'statechart.mmd')));

    // Invariant violation with shortest counterexample
    const badSpec = path.join(dir, 'bad.mjs');
    fs.writeFileSync(
      badSpec,
      `export const name = 'bad-machine';
export const initial = { phase: 'idle', count: 0 };
export const actions = {
  inc: (s) => (s.count < 3 ? { phase: 'busy', count: s.count + 1 } : null)
};
export const invariants = {
  underTwo: (s) => s.count < 2
};
`,
      'utf8'
    );
    const badRes = await modelCheckSpec(badSpec, { cwd: dir });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.violation.kind, 'INVARIANT_VIOLATION');
    assert.equal(badRes.violation.name, 'underTwo');
    assert.equal(badRes.counterexample.length, 2);

    // Able-to-Fail mutation proof (--expect-fail)
    const mutRes = await modelCheckSpec(badSpec, { cwd: dir, expectFail: true });
    assert.equal(mutRes.ok, true);

    // Deadlock detection
    const deadSpec = path.join(dir, 'dead.mjs');
    fs.writeFileSync(
      deadSpec,
      `export const initial = { phase: 'start' };
export const actions = { go: (s) => (s.phase === 'start' ? { phase: 'stuck' } : null) };
export const terminal = () => false;
`,
      'utf8'
    );
    const deadRes = await modelCheckSpec(deadSpec, { cwd: dir });
    assert.equal(deadRes.ok, false);
    assert.equal(deadRes.violation.kind, 'DEADLOCK');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('intake initializes Feature Maps, classifies issue, matches code surfaces, and scaffolds delta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-intake-'));
  try {
    const fm = initFeatureMaps(dir);
    assert.ok(fs.existsSync(path.join(fm.featuresDir, 'README.md')));
    fs.writeFileSync(
      path.join(fm.featuresDir, 'checkout.md'),
      `# Checkout Payment Flow\n\n## Code surfaces\n- \`src/checkout/pay.js\`\n\n## Gotchas\n- Double submit race\n`,
      'utf8'
    );

    const issueFile = path.join(dir, 'issue.json');
    fs.writeFileSync(
      issueFile,
      JSON.stringify({
        number: 42,
        title: 'Checkout payment crash on double submit',
        body: 'Clicking pay twice throws an unhandled exception.',
        labels: ['bug']
      }),
      'utf8'
    );

    const report = triageIssue({ cwd: dir, issueFile, createDelta: true });
    assert.equal(report.classification.category, 'BUG');
    assert.equal(report.featureMatches[0].file, '.wallstack/features/checkout.md');
    assert.deepEqual(report.codeSurfaces, ['src/checkout/pay.js']);
    assert.ok(report.delta);
    const tasks = readJsonSafe(report.delta.tasksPath);
    assert.deepEqual(tasks.tasks[0].files, ['src/checkout/pay.js']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('browse rejects invalid startup timeouts before launching a browser', async () => {
  for (const startupTimeoutMs of [0, -1, 0.5, Infinity]) {
    await assert.rejects(startBrowse({ startupTimeoutMs }), {
      name: 'RangeError',
      message: 'startupTimeoutMs must be a positive integer'
    });
  }
});

const chromeBin = findChromeBinary();

test(
  'browse drives real headless Chrome over native Node WebSocket CDP end-to-end',
  { skip: !chromeBin ? 'No Chrome/Chromium binary installed locally' : false },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-browse-'));
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<!doctype html><html><head><title>WallStack QA Demo</title></head><body>
        <h1 id="status">Initial</h1>
        <button id="go" onclick="document.getElementById('status').textContent='Verified Live'">Click</button>
      </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/`;
    const shotPath = path.join(dir, 'shot.png');

    try {
      // Hosted runners sometimes need more time to initialize a fresh profile.
      const session = await startBrowse({ cwd: dir, startupTimeoutMs: 30_000 });
      assert.ok(session.port > 0 && session.pid > 0);
      assert.equal((await browseStatus({ cwd: dir })).running, true);

      const nav = await browseGoto({ cwd: dir, url });
      assert.equal(nav.title, 'WallStack QA Demo');
      assert.equal(nav.consoleErrors.length, 0);
      assert.equal(nav.exceptions.length, 0);

      assert.equal((await browseText({ cwd: dir, selector: '#status' })).text, 'Initial');
      const clk = await browseClick({ cwd: dir, selector: '#go' });
      assert.equal(clk.clicked, true);
      assert.equal((await browseText({ cwd: dir, selector: '#status' })).text, 'Verified Live');
      assert.equal(await browseEvaluate({ cwd: dir, expression: '2 + 40' }), 42);

      const shot = await browseScreenshot({ cwd: dir, out: shotPath });
      assert.ok(shot.bytes > 100);
      const header = fs.readFileSync(shotPath).subarray(0, 4);
      assert.deepEqual([...header], [0x89, 0x50, 0x4e, 0x47]);

      const stopped = await stopBrowse({ cwd: dir });
      assert.equal(stopped.stopped, true);
      assert.ok(fs.existsSync(shotPath), 'screenshot must survive browser teardown');
      assert.equal((await browseStatus({ cwd: dir })).running, false);
    } finally {
      await stopBrowse({ cwd: dir }).catch(() => {});
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);
