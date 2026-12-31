import { appleProjects, validateAppleOptions } from './apple-platform.mjs';
import { packageTests, webProjects } from './web-platform.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { CODE_EXTENSIONS, normalizePosix, SKIP_DIRS } from '../.codex/hooks/wall-rules.mjs';
import { maskExamples } from '../.codex/hooks/native-imports.mjs';
import { isIgnoredFsEntry, PACKAGE_ROOT, readJsonSafe } from './paths.mjs';

// One read-only inventory for both runner selection and rule calibration.
// Never follow directory links or execute a project's build to discover it.
function inventory(root) {
  const files = [], markers = new Set();
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isIgnoredFsEntry(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = normalizePosix(path.relative(root, abs));
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (/\.(?:xcodeproj|xcworkspace)$/.test(entry.name)) markers.add(rel);
        walk(abs);
      } else if (entry.isFile()) {
        if (/^(?:index\.html|project\.pbxproj|contents\.xcworkspacedata|AndroidManifest\.xml|(?:build|settings)\.gradle(?:\.kts)?|gradlew(?:\.bat)?|Package\.swift|package\.json|.+\.xcscheme)$/.test(entry.name)) {
          markers.add(rel);
        }
        if (entry.name === 'Package.swift' || !CODE_EXTENSIONS.has(path.extname(rel).toLowerCase())) continue;
        if (root !== PACKAGE_ROOT && rel.startsWith('.codex/hooks/') && entry.name.endsWith('.mjs')) {
          const bundled = path.join(PACKAGE_ROOT, rel);
          if (fs.existsSync(bundled) && fs.readFileSync(bundled).equals(fs.readFileSync(abs))) continue;
        }
        files.push(rel);
      }
    }
  }
  if (fs.existsSync(root)) walk(root);
  return { files: files.sort(), markers: new Set([...markers].sort()) };
}

function projectDir(dir) {
  return dir === '.' || /^(?:(?:apps|packages|clients)\/[^/]+|mobile|frontend|ios|android|web)(?:\/(?:android|ios|web))?$/i.test(dir);
}

function androidProjects(root, files, markers) {
  const roots = new Map();
  for (const marker of markers) {
    const manifest = /(?:^|\/)src\/main\/AndroidManifest\.xml$/.test(marker);
    if (!manifest) {
      if (!/(^|\/)build\.gradle(\.kts)?$/.test(marker)) continue;
      const build = fs.readFileSync(path.join(root, marker), 'utf8').replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, '');
      if (!/\b(?:com\.android\.(?:application|library|dynamic-feature|test)|plugins\.android\.(?:application|library))\b/.test(build)) continue;
    }
    let dir = path.posix.dirname(marker);
    if (manifest) dir = path.posix.dirname(path.posix.dirname(dir));
    while (dir !== '.' && !['settings.gradle', 'settings.gradle.kts', 'gradlew', 'gradlew.bat'].some(f => markers.has(dir + '/' + f))) {
      dir = path.posix.dirname(dir);
    }
    if (projectDir(dir) && !roots.has(dir)) roots.set(dir, marker);
  }
  return [...roots].map(([dir, marker]) => {
    const win = process.platform === 'win32';
    const wrapper = win ? 'gradlew.bat' : 'gradlew';
    const prefix = dir === '.' ? '' : dir + '/';
    const local = files.some(f => {
      if (!f.startsWith(prefix) || !/(?:^|\/)src\/test(?!Fixtures)(?:[A-Z]\w*)?\/.*\.(?:java|kt)$/.test(f)) return false;
      return /(?:Tests?|Spec)\.(?:java|kt)$/.test(f) ||
        /@(?:[\w.]+\.)?(?:Test|ParameterizedTest|RepeatedTest)\b/.test(
          maskExamples(fs.readFileSync(path.join(root, f), 'utf8'), path.extname(f)));
    });
    const present = markers.has(prefix + wrapper);
    const bin = win ? 'gradlew.bat' : './gradlew';
    return {
      id: 'android', directory: dir, source: 'Android Gradle', evidence: marker,
      command: present && local ? bin + ' test' : '',
      guidance: (!present ? 'Restore the Gradle wrapper. ' : '') +
        (!local ? 'Add a local test in src/test or configure your own command. ' : '') +
        'For device tests, start an emulator or connect a device and run ' + bin + ' connectedAndroidTest.'
    };
  });
}

function fallback(root) {
  const pkg = readJsonSafe(path.join(root, 'package.json'));
  const tests = pkg && packageTests(root, '.', pkg);
  if (tests) return tests;
  if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'pytest.ini'))) {
    return { command: 'pytest', detected: true, source: 'Python project' };
  }
  if (fs.existsSync(path.join(root, 'go.mod'))) return { command: 'go test ./...', detected: true, source: 'go.mod' };
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) return { command: 'cargo test', detected: true, source: 'Cargo.toml' };
  return { command: 'npm test', detected: false, source: 'default' };
}

function commandAt({ directory, command }) {
  if (!command || directory === '.') return command;
  if (!/^[\w./ -]+$/.test(directory)) return '';
  return '(cd "./' + directory + '" && ' + command + ')';
}

export function inspectProject(cwd = process.cwd(), options = {}) {
  validateAppleOptions(options);
  const root = path.resolve(cwd);
  const { files, markers } = inventory(root);
  const platforms = [
    ...androidProjects(root, files, markers),
    ...appleProjects(root, markers, options, projectDir),
    ...webProjects(root, files, markers, projectDir)
  ];
  for (const p of platforms) {
    p.selected = !options.platform || p.id === options.platform;
    if (p.command && !commandAt(p)) p.guidance = 'Use a trusted --verify-cmd for this directory name.';
  }
  const selected = platforms.filter(p => p.selected);
  if (options.platform && !selected.length) {
    throw new Error('No matching --platform. Choose android, ios or web in a detected project.');
  }
  const commands = selected.map(commandAt);
  const verification = selected.length ? {
    command: commands.every(Boolean) ? commands.join(' && ') : '',
    detected: commands.every(Boolean),
    source: selected.map(p => p.source).join(' + ')
  } : fallback(root);
  const existingConfig = fs.existsSync(path.join(root, '.wallstack/config.json'));
  return { root, files, platforms, verification, existingConfig };
}

export function detectVerifyCommand(cwd, options) {
  return inspectProject(cwd, options).verification;
}

export function formatPlatformReport({ root, platforms, verification, rules, legacyOpportunities, existingConfig }) {
  const lines = ['WallStack setup preview — ' + root, 'No files changed. No project commands run.'];
  for (const p of platforms) {
    lines.push('', p.source + ' · ' + p.directory + ' · $wallstack ' + p.id,
      '  Found ' + p.evidence, '  ' + (p.selected ? p.command || 'Needs a test command' : 'Outside the selected test scope'), '  ' + p.guidance);
  }
  if (!platforms.length) lines.push('', 'General project · ' + verification.source);
  lines.push('', 'Suggested checks');
  for (const rule of rules) lines.push('  ' + rule.id + ' — ' + rule.remediation);
  for (const rule of legacyOpportunities) lines.push('  Review ' + rule.id + ' at ' + rule.first.file + ':' + rule.first.line +
    ' (' + rule.existingEdges + ' existing). ' + rule.remediation);
  if (existingConfig) lines.push('', 'Setup will preserve your existing .wallstack/config.json. Use --verify-cmd to change its test command.');
  lines.push('', verification.detected ? 'Test command · ' + verification.command : 'Test command needs setup.',
    verification.detected ? 'Next, review the command and run wallstack init with the same options.' :
      'Choose a test command with wallstack init --verify-cmd "<command>" or start with wallstack check --walls-only after setup.');
  return lines.join('\n') + '\n';
}
