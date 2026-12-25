import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runBlastRadius } from '../lib/blast-radius.mjs';
import { PACKAGE_ROOT, writeJson } from '../lib/paths.mjs';
import { extractImports } from '../lib/walls.mjs';

test('JS and TS imports keep the statement line, including multiline, type-only and dynamic imports', () => {
  const code = [
    'import type {', '  Item', '} from "./types";',
    'import Default, /* comment */ { type A as B } from "./util";',
    "export {", '  value as publicValue', "} from './impl';",
    "export type * as api from './types';",
    "import/* comment */'./setup';",
    "const data = import(", "  './data.json', { with: { type: 'json' } });",
    "const dep = require(", "  './dep.cjs'", ");",
    "import { from as name } from './from';",
    "import from from './from-default';",
    "import './a';export*from'./b';"
  ].join('\r\n');
  assert.deepEqual(extractImports(code, 'sample.ts').map(i => [i.specifier, i.line]), [
    ['./types', 1], ['./util', 4], ['./impl', 5], ['./types', 8], ['./setup', 9],
    ['./data.json', 10], ['./dep.cjs', 12], ['./from', 15], ['./from-default', 16], ['./a', 17], ['./b', 17]
  ]);
});

test('examples and computed specifiers stay separate from real imports in expressions', () => {
  const code = [
    "// import '../db/example';", '/*', "export * from './other';", '*/',
    "const s = \"require('example')\";", "const r = /import 'example'/;",
    "const hint = `import 'example' `;", "obj.require('example'); obj.import('example');",
    "import('./computed-' + name); require('./x' + name);",
    "import(`./folder/${name}`);", "const expr = `text ${import('./real')}`;",
    "const dep = import(`./constant`);", "import.meta.resolve('./lookup');",
    "import './final';"
  ].join('\n');
  assert.deepEqual(extractImports(code, 'file.mjs').map(i => [i.specifier, i.line]),
    [['./real', 11], ['./constant', 12], ['./final', 14]]);
});

test('an executable dependency is seen by the installed hook, walls CLI and reverse graph', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-imports-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd });
  const file = name => path.join(cwd, name);
  fs.cpSync(path.join(PACKAGE_ROOT, '.codex/hooks'), file('.codex/hooks'), { recursive: true });
  fs.mkdirSync(file('ui'));
  writeJson(file('.wallstack/walls.json'), { rules: [
    { type: 'forbidden-import', id: 'boundary', from: 'ui/**', deny: 'store.mjs', remediation: 'Use the service.' }
  ] });
  const source = ['// public view', 'import {', '  item', '} from "../store.mjs";', 'console.log(item);'];
  const command = ['*** Begin Patch', '*** Add File: ui/view.mjs', ...source.map(line => '+' + line), '*** End Patch', ''].join('\n');
  const hook = spawnSync(process.execPath, [file('.codex/hooks/guard-patch.mjs')], {
    cwd, encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: { command } })
  });
  fs.writeFileSync(file('ui/view.mjs'), source.join('\n'));
  fs.writeFileSync(file('ui/example.mjs'), "const hint = `import '../store.mjs'`;\n");
  fs.writeFileSync(file('store.mjs'), 'export const item = 42;\n');
  assert.equal(execFileSync(process.execPath, ['ui/view.mjs'], { cwd, encoding: 'utf8' }).trim(), '42');
  assert.equal(hook.status, 2, hook.stderr);
  assert.match(hook.stderr, /ui\/view\.mjs:2.*Use the service/);
  const cli = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'), 'walls', '--json'], {
    cwd, encoding: 'utf8'
  });
  assert.notEqual(cli.status, 0);
  assert.deepEqual(JSON.parse(cli.stdout).violations.map(v => [v.file, v.dependency, v.line]),
    [['ui/view.mjs', 'store.mjs', 2]]);
  const graph = runBlastRadius(cwd);
  assert.deepEqual(graph.changedDetails.find(change => change.file === 'store.mjs').importers, ['ui/view.mjs']);
});

test('spreads call real loaders while property calls stay out of the graph', () => {
  const source = [
    'module.exports = { ...require("./model.cjs") };',
    'const list = [...require("./data.cjs")];',
    'const p = fn(...import("./more.mjs"));',
    'obj.require("./example"); obj?.import("./example");'
  ].join('\n');
  assert.deepEqual(extractImports(source, 'module.cjs').map(i => i.specifier),
    ['./model.cjs', './data.cjs', './more.mjs']);
});
