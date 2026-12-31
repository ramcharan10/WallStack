import { scanFile } from '../.codex/hooks/wall-rules.mjs';

// Look for real layer directories and constrain only their production sources.
function androidRules(platforms, files) {
  const roots = platforms.filter(p => p.id === 'android').map(p => p.directory);
  if (!roots.length) return [];
  const folders = { ui: new Set(), domain: new Set(), data: new Set() };
  for (const file of files) {
    if (!roots.some(dir => dir === '.' || file.startsWith(dir + '/'))) continue;
    const match = file.match(/^((?:.*\/)?src\/(?:main|debug|release)\/(?:kotlin|java))\/(.+)\.(kt|java)$/);
    if (!match) continue;
    const [, source, name] = match;
    const layer = name.match(/^((?:.*?\/)?(ui|presentation|viewmodels?|domain|data))\//i);
    const module = source.match(/(?:^|\/)(ui|presentation|domain|data)\/src\//i);
    const label = (layer?.[2] ?? module?.[1])?.toLowerCase();
    if (!label) continue;
    const folder = layer ? source + '/' + layer[1] : source;
    if (/[*?]/.test(folder)) continue;
    const target = folders[label] ?? folders.ui;
    for (const ext of ['kt', 'java']) target.add(folder + '/**/*.' + ext);
  }
  return [
    {
      id: 'no-android-domain-importing-ui', from: [...folders.domain],
      deny: ['android.view.*', 'android.widget.*', 'android.app.Activity', 'androidx.compose.*', 'androidx.fragment.*', '*.ui.*', '*.presentation.*'],
      message: 'An Android domain class imports a UI type.',
      remediation: 'Return plain values from the use case. Convert them to screen state in a ViewModel.'
    },
    {
      id: 'no-android-ui-importing-data-source', from: [...folders.ui],
      deny: ['androidx.room.*', 'androidx.datastore.*', 'android.database.*', 'android.content.SharedPreferences',
        'retrofit2.*', 'okhttp3.*', '*.data.local.*', '*.data.remote.*', '*.data.db.*'],
      message: 'The screen reaches a database or network client directly.',
      remediation: 'Ask a repository for the data through the ViewModel and keep the client in the data layer.'
    },
    {
      id: 'no-android-data-importing-ui', from: [...folders.data],
      deny: ['android.view.*', 'android.widget.*', 'androidx.compose.*', '*.ui.*', '*.presentation.*'],
      message: 'The Android data layer depends on presentation code.',
      remediation: 'Return data from the repository and format it in the presentation layer.'
    }
  ].filter(r => r.from.length).map(r => ({ type: 'forbidden-import', ...r }));
}

function swiftRules(files) {
  const domain = new Set(), data = new Set();
  for (const file of files) {
    const folder = file.match(/^((?:[^/]+\/)*(Domain|Core|Data|Persistence|Repositories))\/.*\.swift$/i);
    if (!folder || /[*?]/.test(folder[1])) continue;
    const paths = /^(domain|core)$/i.test(folder[2]) ? domain : data;
    paths.add(folder[1] + '/**/*.swift');
  }
  const ui = ['SwiftUI', 'UIKit', 'AppKit'];
  return [
    {
      id: 'no-swift-domain-importing-ui', from: [...domain], deny: ui,
      message: 'A domain model imports a UI framework.',
      remediation: 'Map values to views or colors in the presentation layer.'
    },
    {
      id: 'no-ios-domain-importing-persistence', from: [...domain], deny: ['SwiftData', 'CoreData', 'RealmSwift'],
      message: 'A domain model depends on the storage framework.',
      remediation: 'Keep persistence models in the data layer and map them to plain Swift values.'
    },
    {
      id: 'no-ios-data-importing-ui', from: [...data], deny: ui,
      message: 'A persistence class imports a UI framework.',
      remediation: 'Return data to a view model and render it in the app layer.'
    }
  ].filter(r => r.from.length).map(r => ({ type: 'forbidden-import', ...r }));
}

function webRules(platforms) {
  const roots = platforms.filter(p => p.id === 'web' && !/[*?]/.test(p.directory))
    .map(p => p.directory === '.' ? '' : p.directory + '/');
  if (!roots.length) return [];
  const patterns = items => roots.flatMap(root => items.map(pattern => root + pattern));
  const clientFolders = platforms.filter(p => p.id === 'web' && p.browserUI && !/[*?]/.test(p.directory))
    .flatMap(p => ['src/components/**', 'src/ui/**', 'src/views/**', 'components/**']
      .map(pattern => p.directory === '.' ? pattern : p.directory + '/' + pattern));
  return [
    {
      id: 'no-web-client-importing-server', type: 'forbidden-import', clientOnly: true, clientFolders,
      from: patterns(['**/*.js', '**/*.jsx', '**/*.ts', '**/*.tsx', '**/*.mjs', '**/*.mts', '**/*.cjs', '**/*.cts', '**/*.vue', '**/*.svelte']),
      deny: ['server-only', 'next/headers', 'fs', 'fs/**', 'node:fs', 'node:fs/**', 'node:child_process',
        '@prisma/client', '@prisma/client/**'],
      localDeny: ['**/server/**', 'server/**', '**/*.server', '**/*.server.*'],
      message: 'Browser code imports a server dependency.',
      remediation: 'Read data on the server and pass the UI only the values it needs.'
    },
    {
      id: 'no-web-server-importing-client', type: 'forbidden-import',
      from: patterns(['server/**', '**/server/**', 'app/api/**', 'src/app/api/**', 'pages/api/**']),
      deny: ['client-only'],
      localDeny: ['**/client/**', 'client/**', '**/*.client', '**/*.client.*'],
      message: 'Server code imports a browser-only module.',
      remediation: 'Move shared logic into a module that runs without browser APIs.'
    }
  ];
}

export function platformRules(platforms, files) {
  return [...androidRules(platforms, files), ...swiftRules(files), ...webRules(platforms)];
}

export function platformDemo(selected) {
  const cases = [
    ['android', 'app/src/main/kotlin/demo/ui/Feed.kt', 'import androidx.room.Room', 'import demo.data.FeedRepository'],
    ['ios', 'Travel/Domain/Fare.swift', 'import SwiftUI', 'import Foundation'],
    ['web', 'src/client/Feed.tsx', 'import { readFile } from "node:fs"', 'import { loadFeed } from "../api/feed"']
  ].filter(([id]) => !selected || selected === id);
  if (!cases.length) throw new Error('Choose android, ios or web for --platform.');
  return cases.map(([platform, file, before, after]) => {
    const rules = platformRules([{ id: platform, directory: '.' }], [file]);
    const blocked = scanFile(file, before, rules);
    const allowed = scanFile(file, after, rules);
    if (!blocked.length || allowed.length) throw new Error('Unexpected demo result for ' + platform);
    return { platform, file, before, after, blocked, allowed };
  });
}

export function formatPlatformDemo(examples) {
  return examples.map(e => [
    e.platform + ' · ' + e.file,
    '  Blocked   ' + e.before,
    '  Reason    ' + e.blocked[0].message,
    '  Fix       ' + e.blocked[0].remediation,
    '  Allowed   ' + e.after
  ].join('\n')).join('\n\n') + '\n\nRun wallstack platform to preview checks for your own project.\n';
}
