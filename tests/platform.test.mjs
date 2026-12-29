import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PACKAGE_ROOT } from '../lib/paths.mjs';
import { detectVerifyCommand, writeDiscoveredWalls } from '../lib/walls-discover.mjs';
import { checkWalls } from '../lib/walls.mjs';

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-platform-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  return root;
}

test('SwiftPM detects tests and limits source files without scanning build products', t => {
  const root = fixture(t, {
    'Package.swift': 'import PackageDescription\nlet package = Package(name: "Kit", targets: [.testTarget(name: "KitTests")])',
    'Sources/Kit/Model.swift': 'struct Model {}',
    'Tests/KitTests/ModelTests.swift': '@testable import Kit',
    '.build/checkouts/Dependency/Sources/Other.swift': 'import Other',
    'Sources/Kit/Data.json': '[]\n'.repeat(500)
  });
  assert.deepEqual(detectVerifyCommand(root), { command: 'swift test', detected: true, source: 'Package.swift' });
  const { discovered } = writeDiscoveredWalls(root);
  assert.equal(discovered.filesScanned, 1);
  assert.equal(checkWalls(root).ok, true);
  fs.writeFileSync(path.join(root, 'Sources/Kit/New.swift'), 'struct A {}\n'.repeat(451));
  assert.deepEqual(checkWalls(root).violations.map(v => v.file), ['Sources/Kit/New.swift']);
});

test('SwiftPM with no tests leaves the runner unconfigured', t => {
  const root = fixture(t, { 'Package.swift': 'import PackageDescription', 'Sources/Kit/Kit.swift': '' });
  assert.deepEqual(detectVerifyCommand(root), { command: '', detected: false, source: 'Package.swift' });
});

test('Xcode needs an explicit scheme and destination and covers real Swift source folders', t => {
  const root = fixture(t, {
    'Demo.xcodeproj/project.pbxproj': '',
    'Demo/ContentView.swift': 'import SwiftUI',
    'DemoTests/ViewTests.swift': '@testable import Demo',
    'DemoUITests/Flow.swift': 'import XCTest',
    'DerivedData/Demo/Generated.swift': '',
    'Pods/SDK/Generated.swift': ''
  });
  assert.deepEqual(detectVerifyCommand(root), { command: '', detected: false, source: 'Xcode' });
  assert.equal(writeDiscoveredWalls(root).discovered.filesScanned, 1);
  fs.writeFileSync(path.join(root, 'Demo/ContentView.swift'), 'import SwiftUI\n'.repeat(451));
  assert.deepEqual(checkWalls(root).violations.map(v => v.file), ['Demo/ContentView.swift']);
  fs.rmSync(path.join(root, 'Demo.xcodeproj'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Demo.xcworkspace'));
  assert.equal(detectVerifyCommand(root).source, 'Xcode');
});

test('Swift domain rules catch UI imports before and after edits and leave app views alone', t => {
  const root = fixture(t, {
    'Sources/Domain/Model.swift': 'import Foundation',
    'Sources/App/Main.swift': 'import SwiftUI',
    '.build/checkouts/Dependency/Sources/Domain/UI.swift': 'import UIKit'
  });
  writeDiscoveredWalls(root);
  assert.equal(checkWalls(root).ok, true);
  const file = 'Sources/Domain/Feature.swift';
  const command = ['*** Begin Patch', '*** Add File: ' + file, '+import SwiftUI', '*** End Patch'].join('\n');
  const hook = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, '.codex/hooks/guard-patch.mjs')], {
    cwd: root, encoding: 'utf8', input: JSON.stringify({ cwd: root, tool_name: 'apply_patch', tool_input: { command } })
  });
  assert.equal(hook.status, 2, hook.stderr);
  assert.match(hook.stderr, /no-swift-domain-importing-ui/);
  assert.equal(fs.existsSync(path.join(root, file)), false);
  fs.writeFileSync(path.join(root, file), [
    '// import UIKit', 'import Foundation', '  import UIKit', '@testable import Kit',
    'public import SwiftUI', 'import class AppKit.NSView'
  ].join('\n'));
  assert.deepEqual(checkWalls(root).violations.map(v => [v.file, v.line]), [[file, 3], [file, 5], [file, 6]]);
});

test('Swift discovery leaves existing crossings out of the proposed policy', t => {
  const root = fixture(t, { 'App/Core/Model.swift': 'import UIKit', 'App/Core/More.swift': 'import Foundation' });
  const { discovered } = writeDiscoveredWalls(root);
  assert.equal(discovered.rules.some(rule => rule.type === 'forbidden-pattern'), false);
  assert.equal(checkWalls(root).ok, true);
});

test('TSX discovery ignores generated chunks and large assets and enforces new UI imports', t => {
  const root = fixture(t, {
    'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }),
    'pnpm-lock.yaml': '',
    'src/components/Card.tsx': 'export const Card = () => <p>OK</p>',
    'src/db/store.ts': 'export const data = 1',
    'src/assets/styles.css': 'a {}\n'.repeat(600),
    '.next/static/chunks/generated.js': ''
  });
  assert.equal(detectVerifyCommand(root).command, 'pnpm test');
  assert.equal(writeDiscoveredWalls(root).discovered.filesScanned, 2);
  assert.equal(checkWalls(root).ok, true);
  fs.writeFileSync(path.join(root, 'src/components/Card.tsx'), "import { data } from '@/db/store'");
  assert.deepEqual(checkWalls(root).violations.map(v => v.ruleId), ['no-ui-importing-db']);
});

test('web workspaces infer rules for nested sources without budgeting generated files', t => {
  const root = fixture(t, {
    'apps/web/src/components/Card.tsx': 'export const Card = () => null',
    'apps/web/src/db/store.ts': 'export const data = 1',
    'apps/web/.next/types/routes.ts': 'type Route = string\n'.repeat(600)
  });
  const { discovered } = writeDiscoveredWalls(root);
  assert.equal(discovered.filesScanned, 2);
  assert.equal(checkWalls(root).ok, true);
  fs.writeFileSync(path.join(root, 'apps/web/src/components/Card.tsx'), "import { data } from '../db/store'");
  assert.deepEqual(checkWalls(root).violations.map(v => v.ruleId), ['no-ui-importing-db']);
});
