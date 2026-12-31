import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// A command is saved for later shell execution. Keep data from filenames,
// command line options and the simulator inventory out of shell syntax.
const safeName = /^[\p{L}\p{N}_][\p{L}\p{N} ._()+-]*$/u;
function simulatorName() {
  if (process.platform !== 'darwin') return null;
  const result = spawnSync('/usr/bin/xcrun', ['simctl', 'list', 'devices', 'available', '--json'], {
    cwd: '/', timeout: 5000, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024
  });
  if (result.status !== 0) return null;
  try {
    const { devices } = JSON.parse(result.stdout);
    const names = Object.entries(devices).filter(([key]) => /\.iOS-\d/.test(key))
      .sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true }))
      .flatMap(([, list]) => list.filter(d => d.isAvailable !== false).map(d => d.name))
      .filter(name => typeof name === 'string' && safeName.test(name));
    return names.find(n => /^iPhone /.test(n)) ?? names.find(n => /^iPad /.test(n));
  } catch {
    return null;
  }
}

function hasTests(xml) {
  const test = xml.replace(/<!--[^]*?-->/g, '').match(/<TestAction\b[^>]*>([^]*?)<\/TestAction>/)?.[1];
  return Boolean(test && (/<TestPlanReference\b/.test(test) ||
    /<TestableReference\b(?![^>]*\bskipped\s*=\s*["'](?:YES|true|1)["'])/.test(test)));
}

export function appleProjects(root, markers, options, projectDir) {
  const groups = new Map();
  const packages = [];
  const read = file => markers.has(file) ? fs.readFileSync(path.join(root, file), 'utf8') : '';
  for (const marker of markers) {
    const dir = path.posix.dirname(marker);
    if (!projectDir(dir)) continue;
    if (path.posix.basename(marker) === 'Package.swift') {
      packages.push({ dir, marker });
    } else if (/\.(xcodeproj|xcworkspace)$/.test(marker)) {
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(marker);
    }
  }

  const projects = [];
  for (const [dir, containers] of groups) {
    const choices = [];
    const workspaces = containers.filter(c => c.endsWith('.xcworkspace'));
    const ios = containers.some(c => /\b(?:iphoneos|iphonesimulator)\b/.test(read(c + '/project.pbxproj')));
    for (const container of containers) {
      const prefix = container + '/xcshareddata/xcschemes/';
      for (const file of markers) {
        if (!file.startsWith(prefix) || !file.endsWith('.xcscheme') || !hasTests(read(file))) continue;
        const name = path.posix.basename(file, '.xcscheme');
        const workspace = workspaces.find(c => read(c + '/contents.xcworkspacedata').includes(':' + path.posix.basename(container) + '"'));
        const target = path.posix.basename(workspace ?? container);
        if (!choices.some(c => c.name === name && c.target === target)) choices.push({ name, target });
      }
    }
    const explicit = options.scheme && choices.find(c => c.name === options.scheme);
    const choice = options.scheme ? explicit : choices.length === 1 ? choices[0] : null;
    const usable = choice && safeName.test(choice.name) && safeName.test(choice.target);
    const simulator = usable && (options.simulator || (ios && simulatorName()));
    let command = '';
    let guidance;
    if (!choices.length) guidance = 'Share an Xcode scheme with tests or a test plan, then preview again.';
    else if (!choice) guidance = 'Choose a shared test scheme with --scheme. Available schemes include ' + choices.map(c => c.name).join(', ') + '.';
    else if (!usable) guidance = 'Set a trusted --verify-cmd for this project or scheme name.';
    else if (!simulator) guidance = 'Run xcrun simctl list devices available, then add --simulator "iPhone model".';
    else {
      const kind = choice.target.endsWith('.xcworkspace') ? '-workspace' : '-project';
      command = 'xcodebuild test ' + kind + ' "' + choice.target + '" -scheme "' + choice.name +
        '" -destination "platform=iOS Simulator,name=' + simulator + '"';
      guidance = 'Confirm the simulator and scheme. Use --simulator or --scheme to change the selection.';
    }
    projects.push({ id: 'ios', source: 'Xcode', directory: dir, evidence: containers[0], choices, command, guidance });
  }
  if (options.scheme && projects.flatMap(p => p.choices).filter(c => c.name === options.scheme).length !== 1) {
    throw new Error('Select a unique shared test scheme with --scheme or target its directory.');
  }
  if (options.simulator && !projects.length) throw new Error('--simulator needs an Xcode project or workspace.');
  for (const { dir, marker } of packages) {
    if (groups.has(dir)) continue;
    const tests = /\.testTarget\s*\(/.test(read(marker).replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, '')) ||
      fs.lstatSync(path.join(root, dir, 'Tests'), { throwIfNoEntry: false })?.isDirectory();
    projects.push({
      id: 'ios', source: 'Package.swift', directory: dir, evidence: marker, command: tests ? 'swift test' : '',
      guidance: tests ? 'Use Xcode for tests that need an iOS host.' : 'Add a SwiftPM test target or set --verify-cmd.'
    });
  }
  return projects;
}

export function validateAppleOptions(options) {
  for (const key of ['scheme', 'simulator']) {
    const value = options[key];
    if (value !== undefined && (typeof value !== 'string' || !safeName.test(value))) {
      throw new Error('Invalid --' + key + ' name. For unusual names supply a trusted --verify-cmd.');
    }
  }
}
