import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { PACKAGE_ROOT } from '../lib/paths.mjs';
import { runInit } from '../lib/installer.mjs';
import { detectVerifyCommand, writeDiscoveredWalls } from '../lib/walls-discover.mjs';
import { checkWalls } from '../lib/walls.mjs';
import { runCheck } from '../lib/check.mjs';

function fixture(t, files) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-platform-workflows-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  function write(file, content) {
    const dest = path.join(cwd, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content, { mode: file.endsWith('gradlew') ? 0o755 : 0o644 });
  }
  for (const [file, text] of Object.entries(files)) write(file, text);
  const cli = (...args) => spawnSync(process.execPath, [path.join(PACKAGE_ROOT, 'bin/wallstack.mjs'), ...args],
    { cwd, encoding: 'utf8' });
  const read = file => JSON.parse(fs.readFileSync(path.join(cwd, file)));
  return { cwd, write, cli, read };
}

const project = 'Travel App.xcodeproj';
const schemes = project + '/xcshareddata/xcschemes/';
const testScheme = '<Scheme><TestAction><Testables><TestableReference skipped="NO"/></Testables></TestAction></Scheme>';
const ios = {
  [project + '/project.pbxproj']: 'SDKROOT = iphoneos;',
  [schemes + 'Travel App.xcscheme']: testScheme,
  [schemes + 'Archive.xcscheme']: '<Scheme><TestAction/></Scheme>',
  'Travel App.xcworkspace/contents.xcworkspacedata': '<FileRef location="group:Travel App.xcodeproj"/>',
  'Travel/Domain/Fare.swift': 'import Foundation',
  'Travel/Views/Home.swift': 'import SwiftUI',
  'Travel/Data/Cache.swift': 'import Foundation'
};

test('iOS preview selects a single shared test scheme, prefers its workspace and writes nothing', t => {
  const { cwd, cli, read } = fixture(t, ios);
  const args = ['--simulator', 'iPhone 16 Pro'];
  const preview = cli('platform', ...args, '--json');
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(fs.existsSync(path.join(cwd, '.wallstack')), false);
  const { platforms, verification } = JSON.parse(preview.stdout);
  assert.deepEqual(platforms.map(p => p.id), ['ios']);
  assert.equal(verification.command, 'xcodebuild test -workspace "Travel App.xcworkspace" -scheme "Travel App" -destination "platform=iOS Simulator,name=iPhone 16 Pro"');
  const install = cli('init', '--plugin', ...args);
  assert.equal(install.status, 0, install.stderr);
  const config = read('.wallstack/config.json');
  assert.equal(config.verifyCommand, verification.command);
  assert.equal(config.strictEvidenceGate, true);
  assert.match(install.stdout, /\$wallstack ios/);
});

test('iOS ambiguity requires a choice and unsafe names never enter a command', t => {
  const { cwd, cli, write } = fixture(t, { ...ios, [schemes + 'Travel QA.xcscheme']: testScheme });
  const options = ['--simulator', 'iPhone 16 Pro'];
  const preview = cli('platform', ...options);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /--scheme/);
  assert.match(preview.stdout, /Travel QA/);
  assert.equal(detectVerifyCommand(cwd).detected, false);
  const selected = cli('platform', '--scheme', 'Travel QA', ...options, '--json');
  assert.equal(selected.status, 0, selected.stderr);
  assert.match(JSON.parse(selected.stdout).verification.command, /-scheme "Travel QA"/);
  write(schemes + '$(touch injected).xcscheme', testScheme);
  for (const args of [['--simulator', 'iPhone $(touch injected)'], ['--scheme', '$(touch injected)'], ['--scheme', 'Missing'], ['--platform', 'unknown']]) {
    assert.notEqual(cli('init', ...args).status, 0);
  }
  assert.equal(fs.existsSync(path.join(cwd, '.wallstack')), false);
  assert.equal(fs.existsSync(path.join(cwd, 'injected')), false);
});

test('Swift checks keep UI out of persistence and storage frameworks out of domain logic', t => {
  const { cwd, write } = fixture(t, ios);
  writeDiscoveredWalls(cwd);
  write('Travel/Domain/Fare.swift', '/*\nimport UIKit\n*/\nimport SwiftData');
  write('Travel/Data/Cache.swift', '@preconcurrency import SwiftUI');
  write('Travel/Views/Home.swift', 'import SwiftUI');
  assert.deepEqual(checkWalls(cwd).violations.map(v => [v.ruleId, v.line]), [
    ['no-ios-data-importing-ui', 1], ['no-ios-domain-importing-persistence', 4]
  ]);
});

test('Swift packages and Xcode projects without testable shared schemes keep distinct setup paths', t => {
  const { cwd, cli } = fixture(t, { 'Package.swift': 'let p = Package(targets: [.testTarget(name:"TripTests")])' });
  const swift = cli('platform', '--json');
  assert.equal(swift.status, 0, swift.stderr);
  assert.equal(JSON.parse(swift.stdout).platforms[0].command, 'swift test');
  const empty = fixture(t, { [project + '/project.pbxproj']: 'SDKROOT = iphoneos;',
    [schemes+'Empty.xcscheme']: '<TestAction><TestableReference skipped="YES"/></TestAction>' });
  assert.equal(detectVerifyCommand(empty.cwd).detected, false);
  assert.equal(detectVerifyCommand(cwd).detected, true);
});

function web(scripts = {}, extras = {}) {
  return JSON.stringify({ dependencies: { next: '15' }, scripts, ...extras });
}

test('web setup prefers CI scripts, respects the declared package manager and avoids watch mode', t => {
  const { cwd, write } = fixture(t, { 'package.json': web(), 'src/app/page.tsx': '' });
  const cases = [
    ['npm', { test: 'vitest' }, 'npm test -- --run'],
    ['bun', { test: 'vitest run' }, 'bun run test'],
    ['pnpm', { test: 'jest --watch', 'test:ci': 'jest --ci' }, 'pnpm run test:ci'],
    ['yarn', { 'test:unit': 'vitest run' }, 'yarn run test:unit'],
    ['npm', { test: 'react-scripts test' }, 'npm test -- --watchAll=false']
  ];
  for (const [manager, scripts, command] of cases) {
    write('package.json', web(scripts, { packageManager: manager + '@1.0' }));
    assert.equal(detectVerifyCommand(cwd).command, command);
  }
  for (const raw of ['jest --watch', 'vitest --ui', 'echo "Error: no test specified" && exit 1']) {
    write('package.json', web({ test: raw }));
    assert.equal(detectVerifyCommand(cwd).detected, false, raw);
  }
});

test('web runner discovery never executes package scripts and the chosen command reaches real verification', t => {
  const { cwd, cli, read, write } = fixture(t, {
    'package.json': web({ test: 'node missing.js', 'test:ci': 'node test.cjs' }),
    'test.cjs': 'process.exit(8)'
  });
  execFileSync('git', ['init', '-q'], { cwd });
  const preview = cli('platform', '--json');
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).platforms[0].id, 'web');
  assert.equal(cli('init', '--plugin').status, 0);
  assert.equal(read('.wallstack/config.json').verifyCommand, 'npm run test:ci');
  assert.equal(fs.existsSync(path.join(cwd, '.wallstack/.last-verified')), false);
  assert.equal(runCheck({ cwd }).ok, false);
  write('test.cjs', 'require("node:assert/strict").equal(1+2,3)');
  assert.equal(runCheck({ cwd }).ok, true);
});

test('web boundaries protect client code and server code independently, including single-file components', t => {
  const { cwd, write } = fixture(t, {
    'package.json': web({ test: 'node --test' }),
    'src/app/Panel.tsx': 'export default 1',
    'src/server/load.ts': 'import "node:fs"',
    'src/client/Welcome.vue': '<template>import "node:fs"</template>',
    'src/client/Card.svelte': '<script>import "safe"</script>',
    '.next/server/bundle.js': 'import "client-only";'
  });
  writeDiscoveredWalls(cwd);
  assert.equal(checkWalls(cwd).ok, true);
  const verify = (file, body, id, line) => {
    write(file, body);
    assert.deepEqual(checkWalls(cwd).violations.map(v => [v.ruleId, v.line]), [[id, line]]);
    write(file, '');
  };
  const rule = 'no-web-client-importing-server';
  verify('src/app/Panel.tsx', '/* banner */\n"use client";\nimport "next/headers";', rule, 3);
  verify('src/client/Welcome.vue', '<template>Hello</template>\n<script setup lang="ts">\nimport "@/server/db"\n</script>', rule, 3);
  verify('src/client/Card.svelte', '<script>\nimport "node:fs/promises"\n</script>', rule, 2);
  verify('src/app/Panel.client.tsx', 'import "../server?raw"', rule, 1);
  verify('src/server/load.ts', 'import "client-only"', 'no-web-server-importing-client', 1);
  write('src/app/Panel.tsx', 'import "node:fs"; // use client');
  assert.equal(checkWalls(cwd).ok, true);
});

test('a mixed workspace previews every runner, gates all of them and supports an explicit focus', t => {
  const { cwd, cli, read, write } = fixture(t, {
    'android/gradlew': '#!/bin/sh\n[ -f settings.gradle ] && exit 0\nexit 9',
    'android/gradlew.bat': '@if exist settings.gradle exit /b 0\n@exit /b 9',
    'android/settings.gradle': 'include ":app"',
    'android/app/src/main/AndroidManifest.xml': '<manifest/>',
    'android/app/src/test/java/UnitTest.java': 'class UnitTest {}',
    'apps/site/package.json': web({ test: 'node test.cjs' }),
    'apps/site/test.cjs': 'process.exit(5)',
    'apps/site/src/client/page.ts': 'export default 1'
  });
  execFileSync('git', ['init', '-q'], { cwd });
  const preview = cli('platform', '--json');
  assert.equal(preview.status, 0, preview.stderr);
  const report = JSON.parse(preview.stdout);
  assert.deepEqual(report.platforms.map(p => [p.id, p.directory]), [['android', 'android'], ['web', 'apps/site']]);
  assert.match(report.verification.command, /gradlew.*test.*&&.*npm test/);
  assert.ok(report.rules.some(r => r.id === 'no-web-client-importing-server'));
  const focus = cli('platform', '--platform', 'web', '--json');
  assert.equal(focus.status, 0, focus.stderr);
  assert.doesNotMatch(JSON.parse(focus.stdout).verification.command, /gradlew/);
  runInit({ cwd, plugin: true, skipDoctor: true });
  assert.equal(read('.wallstack/config.json').strictEvidenceGate, true);
  assert.equal(runCheck({ cwd }).ok, false);
  write('apps/site/test.cjs', 'require("node:assert/strict").ok(process.cwd().endsWith("site"))');
  assert.equal(runCheck({ cwd }).ok, true);
  write('apps/site/package.json', web());
  assert.equal(detectVerifyCommand(cwd).detected, false);
});

test('mixed setups do not leak a command through an unsafe directory or replace existing policy', t => {
  const { cwd, cli, read } = fixture(t, { 'apps/site$(echo bad)/package.json': web({ test: 'node --test' }) });
  const preview = cli('platform', '--json');
  assert.equal(preview.status, 0, preview.stderr);
  const plan = JSON.parse(preview.stdout);
  assert.equal(plan.platforms.length, 1);
  assert.equal(plan.verification.command, '');
  runInit({ cwd, plugin: true, verifyCommand: 'node --version', skipDoctor: true });
  assert.equal(cli('init', '--plugin', '--platform', 'web').status, 0);
  assert.equal(read('.wallstack/config.json').verifyCommand, 'node --version');
});

test('the beginner demo runs actual policy examples in memory and never needs a project', t => {
  const { cwd, cli } = fixture(t, {});
  const result = cli('platform', '--demo', '--json');
  assert.equal(result.status, 0, result.stderr);
  const examples = JSON.parse(result.stdout);
  assert.deepEqual(examples.map(e => e.platform), ['android', 'ios', 'web']);
  for (const example of examples) {
    assert.equal(example.blocked.length, 1);
    assert.equal(example.allowed.length, 0);
    assert.equal(example.blocked[0].file, example.file);
    assert.ok(example.blocked[0].remediation.length > 15);
  }
  const preview = cli('platform', '--demo', '--platform', 'android');
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /androidx.room/);
  assert.doesNotMatch(preview.stdout, /SwiftUI/);
  assert.notEqual(cli('platform', '--demo', '--platform', 'bogus').status, 0);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('the copied platform skill routes only explicit modes, including skill installs outside this repo', t => {
  const { cwd, read } = fixture(t, { 'package.json': web({test:'node --test'}) });
  runInit({ cwd, copyHooks: true, skipDoctor: true });
  const skill = path.join(cwd, '.agents/skills/wallstack');
  const instructions = fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8');
  const prompt = (text, extra) => spawnSync(process.execPath, [path.join(cwd, '.codex/hooks/prompt-router.mjs')], {
    cwd, encoding: 'utf8', input: JSON.stringify({ cwd, prompt: text, ...extra })
  });
  for (const id of ['android', 'ios', 'web']) {
    const relative = 'platforms/' + id + '.md';
    assert.ok(instructions.includes(relative), relative);
    assert.ok(fs.statSync(path.join(skill, relative)).isFile());
    const result = prompt('$wallstack ' + id + ' review this change');
    assert.equal(result.status, 0, result.stderr);
    const hint = JSON.parse(result.stdout).hookSpecificOutput.additionalContext;
    assert.ok(hint.includes(relative), hint);
    assert.equal(prompt('$wallstack ' + id, { is_subagent: true }).stdout, '');
  }
  assert.equal(prompt('what is a web app?').stdout, '');
  assert.ok(read('.codex/hooks.json').hooks.UserPromptSubmit);
});

test('native test shortcuts trigger the same decision before and after edits without blocking normal tests', t => {
  const { cwd, write } = fixture(t, {});
  runInit({ cwd, copyHooks: true, skipDoctor: true });
  for (const [file, line, clean] of [
    ['app/src/androidTest/java/dev/AppTest.java', '@Ignore("broken")', '@Test'],
    ['app/src/test/kotlin/dev/AppTest.kt', '@Disabled', '@Test'],
    ['DemoUITests/Launch.swift', 'throw XCTSkip("temporary")', 'XCTAssertTrue(ready)'],
    ['DemoTests/Price.swift', '@Test(.disabled("broken"))', '@Test']
  ]) {
    const check = (name, text) => spawnSync(process.execPath, [path.join(cwd, '.codex/hooks/' + name + '.mjs')], {
      cwd, encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: {
        command: '*** Begin Patch\n*** Add File: ' + file + '\n+' + text + '\n*** End Patch'
      } })
    });
    assert.equal(check('guard-patch', line).status, 2, file);
    assert.equal(check('guard-patch', clean).status, 0, file);
    write(file, line);
    assert.equal(check('post-edit-sensor', line).status, 2, file);
    write(file, clean);
    assert.equal(check('post-edit-sensor', clean).status, 0, file);
  }
});

test('server-side Prisma and scoped packages are allowed while local client-only paths stay blocked', t => {
  const server = 'src/server/db.ts';
  const { cwd, write } = fixture(t, {
    'package.json': web({test: 'node --test'}),
    [server]: 'import { PrismaClient } from "@prisma/client"; import "@vendor/client/v2";'
  });
  const { discovered } = writeDiscoveredWalls(cwd);
  assert.ok(discovered.rules.some(r => r.id === 'no-web-server-importing-client'));
  write('src/client.ts', '"use client"; import "@prisma/client";');
  write(server, 'import { PrismaClient } from "@prisma/client"; import "@/client/widget";');
  assert.deepEqual(checkWalls(cwd).violations.map(v => v.dependency), ['@prisma/client', '@/client/widget']);
});

test('the garden reports native test shortcuts even when changes arrived outside Codex', async t => {
  const { runGarden } = await import('../lib/garden.mjs');
  const { cwd } = fixture(t, {
    'TravelTests/Fare.swift': '@Test(.disabled("broken"))',
    'app/src/androidTest/kotlin/dev/FeatureTest.kt': '@Ignore',
    '.gradle/src/test/java/Test.java': '@Disabled',
    'app/src/main/java/db/Row.java': '@Ignore'
  });
  assert.deepEqual(runGarden(cwd).skippedTests.map(t => t.file), ['TravelTests/Fare.swift', 'app/src/androidTest/kotlin/dev/FeatureTest.kt']);
});

test('Android test fixtures and helper classes alone do not establish a test suite', t => {
  const { cwd, write } = fixture(t, {
    'gradlew': '#!/bin/sh\nexit 0', 'gradlew.bat': '@exit /b 0\n',
    'app/src/main/AndroidManifest.xml': '<manifest/>',
    'app/src/testFixtures/java/CartTest.java': 'class CartTest {}',
    'app/src/test/kotlin/dev/Factory.kt': '// @Test fun example()\nclass Factory { val label = "@Test" }'
  });
  assert.equal(detectVerifyCommand(cwd).detected, false);
  write('app/src/test/kotlin/dev/Pricing.kt', 'class Pricing { @Test fun price() = check(true) }');
  assert.equal(detectVerifyCommand(cwd).detected, true);
});

test('mixed Android plus a web folder with a root script propagates the web test failure', t => {
  const { cwd, write } = fixture(t, {
    'android/gradlew': '#!/bin/sh\nexit 0\n', 'android/gradlew.bat': '@exit /b 0\n',
    'android/app/src/main/AndroidManifest.xml': '<manifest/>',
    'android/app/src/test/kotlin/AppTest.kt': 'class AppTest',
    'package.json': JSON.stringify({ scripts: { 'test:ci': 'node verify.cjs' } }),
    'web/src/Example.tsx': 'export default () => null',
    'web/index.html': '<main id="app"></main>',
    'verify.cjs': 'process.exit(7)'
  });
  execFileSync('git', ['init', '-q'], { cwd });
  const { detectedVerify } = runInit({ cwd, plugin: true, skipDoctor: true });
  assert.match(detectedVerify.command, /gradlew.*&& npm run test:ci/);
  assert.equal(runCheck({ cwd }).ok, false);
  write('verify.cjs', 'process.exit(0)');
  assert.equal(runCheck({ cwd }).ok, true);
});

test('Swift inline skips and multi-line disabled traits are caught at the changed lines', t => {
  const file = 'AppTests/Price.swift';
  const { cwd, write } = fixture(t, {});
  runInit({ cwd, copyHooks: true, skipDoctor: true });
  for (const [source, expected] of [
    ['func testPlan() throws { throw XCTSkip("later") }', 2],
    ['@Test(\n  .disabled("later")\n)\nfunc price() {}', 2],
    ['@Test(\n  .tags(.slow),\n  .disabled("later")\n)\nfunc slowPrice() {}', 2],
    ['@Test(.tags(.slow)) func testClick() { let view = button.disabled(true) }', 0],
    ['// throw XCTSkip("example")\nlet copy = "XCTSkip()"\n@Test func price() {}', 0]
  ]) {
    const command = ['*** Begin Patch', '*** Add File: ' + file, ...source.split('\n').map(l => '+' + l), '*** End Patch'].join('\n');
    for (const handler of ['guard-patch', 'post-edit-sensor']) {
      if (handler === 'post-edit-sensor') write(file, source);
      const result = spawnSync(process.execPath, [path.join(cwd, '.codex/hooks/' + handler + '.mjs')], {
        cwd, encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: { command } })
      });
      assert.equal(result.status, expected, source + result.stderr);
    }
  }
});

test('standalone browser apps detect React and cover components without a Next.js client directive', t => {
  const { cwd, write } = fixture(t, {
    'package.json': JSON.stringify({ dependencies: { react: '19' }, scripts: {test: 'vitest --coverage'} }),
    'src/components/Status.tsx': 'export default 1'
  });
  assert.equal(detectVerifyCommand(cwd).command, 'npm test -- --run');
  const { discovered } = writeDiscoveredWalls(cwd);
  assert.equal(discovered.platforms[0].id, 'web');
  write('src/components/Status.tsx', 'import "node:fs"');
  assert.deepEqual(checkWalls(cwd).violations.map(v => v.ruleId), ['no-web-client-importing-server']);
  const next = fixture(t, { 'package.json': web({test:'jest'}), 'src/components/Status.tsx': 'export default 1' });
  writeDiscoveredWalls(next.cwd);
  next.write('src/components/Status.tsx', 'import "node:fs"');
  assert.equal(checkWalls(next.cwd).ok, true);
});

test('platform preview distinguishes the selected runner and warns about preserved settings', t => {
  const { cwd, cli, read } = fixture(t, {
    'package.json': web({test:'node --test'}),
    'ios/Package.swift': 'let package = Package(name: "App", targets: [.testTarget(name: "AppTests")])'
  });
  const plan = cli('platform', '--platform', 'web', '--json');
  assert.equal(plan.status, 0, plan.stderr);
  assert.deepEqual(JSON.parse(plan.stdout).platforms.map(p=>[p.id,p.selected]), [['ios',false],['web',true]]);
  runInit({ cwd, plugin:true, verifyCommand:'node --version', skipDoctor:true });
  const preview = cli('platform');
  assert.match(preview.stdout, /preserve/i);
  assert.equal(read('.wallstack/config.json').verifyCommand, 'node --version');
});

test('legacy suggestions include a precise first location and no source text', t => {
  const { cwd } = fixture(t, {
    'package.json':web({test:'node --test'}),
    'src/client/read.ts':'// no data here\nimport "node:fs" // private detail'
  });
  const { discovered } = writeDiscoveredWalls(cwd);
  const [rule] = discovered.legacyOpportunities;
  assert.deepEqual(rule.first, {file:'src/client/read.ts',line:2});
  assert.doesNotMatch(JSON.stringify(discovered), /private detail/);
  assert.equal(checkWalls(cwd).ok, true);
});
