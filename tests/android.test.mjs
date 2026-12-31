import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { runInit, formatInitSummary } from '../lib/installer.mjs';
import { detectVerifyCommand, writeDiscoveredWalls } from '../lib/walls-discover.mjs';
import { checkWalls, extractImports } from '../lib/walls.mjs';
import { runCheck } from '../lib/check.mjs';

const ui = 'app/src/main/kotlin/dev/demo/ui/Feed.kt';
const domain = 'app/src/main/java/dev/demo/domain/Account.java';
const unit = 'app/src/test/kotlin/dev/demo/FeedTest.kt';
const wrapper = process.platform === 'win32' ? 'gradlew.bat' : 'gradlew';
const command = process.platform === 'win32' ? 'gradlew.bat test' : './gradlew test';

function android(t, files = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wallstack-android-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = path.join(cwd, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { mode: name === wrapper ? 0o755 : 0o644 });
  };
  for (const [name, data] of Object.entries(files)) write(name, data);
  return { cwd, write };
}

const project = {
  'settings.gradle.kts': 'include(":app")',
  'app/build.gradle.kts': 'plugins { alias(libs.plugins.android.application) }',
  'app/src/main/AndroidManifest.xml': '<manifest />',
  [ui]: 'import androidx.compose.runtime.Composable\nimport dev.demo.data.Repository',
  [domain]: 'package dev.demo.domain;\nimport java.util.Date;',
  [unit]: 'class FeedTest',
  'app/src/androidTest/java/dev/demo/LaunchTest.java': 'class LaunchTest {}',
  'app/build/generated/File.kt': 'ignored\n'.repeat(800),
  '.gradle/cache/File.java': 'ignored\n'.repeat(800)
};

test('Android setup identifies a wrapper with local tests and actually gates the wrapper exit', t => {
  const { cwd, write } = android(t, project);
  // A disposable executable exercises the command wiring without Gradle or a device.
  write(wrapper, process.platform === 'win32' ? '@if "%1"=="test" exit /b 7\n@exit /b 1\n'
    : '#!/bin/sh\n[ "$1" = test ] && exit 7\nexit 1\n');
  execFileSync('git', ['init', '-q'], { cwd });
  const result = runInit({ cwd, plugin: true, skipDoctor: true });
  assert.equal(result.detectedVerify.command, command);
  assert.equal(result.detectedVerify.detected, true);
  assert.match(formatInitSummary(result), /Android/);
  const config = JSON.parse(fs.readFileSync(path.join(cwd, '.wallstack/config.json')));
  assert.equal(config.strictEvidenceGate, true);
  assert.equal(result.discoveredWalls.filesScanned, 2);
  assert.equal(runCheck({ cwd }).verify.exitCode, 7);
  write(wrapper, process.platform === 'win32' ? '@exit /b 0\n' : '#!/bin/sh\nexit 0\n');
  assert.equal(runCheck({ cwd }).ok, true);
});

test('Gradle alone, missing wrappers and instrumentation-only apps never arm a local unit test gate', t => {
  const { cwd, write } = android(t, { 'build.gradle': 'plugins { id "java" }', [wrapper]: '', [unit]: '' });
  assert.doesNotMatch(detectVerifyCommand(cwd).source, /android/i);
  write('build.gradle', "plugins { id 'com.android.library' }");
  assert.equal(detectVerifyCommand(cwd).command, command);
  fs.unlinkSync(path.join(cwd, wrapper));
  assert.equal(detectVerifyCommand(cwd).detected, false);
  const app = android(t, { ...project, [wrapper]: '' });
  fs.unlinkSync(path.join(app.cwd, unit));
  const result = runInit({ cwd: app.cwd, plugin: true, skipDoctor: true });
  assert.equal(result.detectedVerify.detected, false);
  assert.match(formatInitSummary(result), /connectedAndroidTest/);
  assert.doesNotMatch(result.detectedVerify.command, /swift|npm/);
});

test('Java and Kotlin lexical imports handle comments, aliases, wildcard imports and static members', () => {
  const java = '/* import android.app.Activity; */\npackage p; import static android.view.View.\nVISIBLE;\nimport java.util.*;';
  assert.deepEqual(extractImports(java, 'Account.java').map(i => [i.specifier, i.line]),
    [['android.view.View.VISIBLE', 2], ['java.util.*', 4]]);
  const kotlin = '// import fake.Type\nimport androidx.room.Room as DB\nval example = """\nimport fake.String\n"""\nimport dev.demo.' + '\x60class\x60' + '.Real';
  assert.deepEqual(extractImports(kotlin, 'App.kt').map(i => [i.specifier, i.line]),
    [['androidx.room.Room', 2], ['dev.demo.class.Real', 6]]);
});

test('Android rules agree across copied pre-write hooks and full scans, with fixes for each crossing', t => {
  const { cwd, write } = android(t, project);
  runInit({ cwd, copyHooks: true, skipDoctor: true });
  const guard = path.join(cwd, '.codex/hooks/guard-patch.mjs');
  const patch = (file, line) => spawnSync(process.execPath, [guard], {
    cwd, encoding: 'utf8', input: JSON.stringify({ cwd, tool_name: 'apply_patch', tool_input: {
      command: ['*** Begin Patch', '*** Add File: ' + file, '+' + line, '*** End Patch'].join('\n')
    } })
  });
  assert.equal(checkWalls(cwd).ok, true);
  assert.equal(patch(ui, 'import dev.demo.data.UserRepository').status, 0);
  for (const [file, line, id] of [
    [ui, 'import androidx.room.Room as Sql', 'no-android-ui-importing-data-source'],
    [ui, 'import dev.demo.data.remote.UsersApi', 'no-android-ui-importing-data-source'],
    [domain, 'import android.view.View;', 'no-android-domain-importing-ui']
  ]) {
    const result = patch(file, line);
    assert.equal(result.status, 2, result.stderr);
    assert.ok(result.stderr.includes(id));
    write(file, line);
    const [hit] = checkWalls(cwd).violations;
    assert.equal(hit.ruleId, id);
    assert.ok(hit.remediation.length > 15);
    write(file, project[file]);
  }
  write(unit, 'import androidx.room.Room');
  assert.equal(checkWalls(cwd).ok, true);
});

test('discovery reports existing Android crossings without enabling a failing rule', t => {
  const { cwd } = android(t, { ...project, [ui]: 'import retrofit2.Retrofit' });
  const { discovered } = writeDiscoveredWalls(cwd);
  assert.ok(discovered.legacyOpportunities.some(r => r.id === 'no-android-ui-importing-data-source' && r.existingEdges === 1));
  assert.equal(checkWalls(cwd).ok, true);
  assert.ok(discovered.rules.some(r => r.id === 'no-android-domain-importing-ui'));
});
