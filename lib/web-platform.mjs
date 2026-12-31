import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe } from './paths.mjs';

const frameworks = {
  next: 'Next.js', nuxt: 'Nuxt', '@sveltejs/kit': 'SvelteKit', '@angular/core': 'Angular',
  astro: 'Astro', '@remix-run/react': 'Remix', vue: 'Vue', svelte: 'Svelte', 'react-dom': 'React',
  'react-scripts': 'React', preact: 'Preact', vite: 'Vite', react: 'React'
};

function packageManager(root, directory, pkg) {
  const declared = value => /^(npm|pnpm|yarn|bun)(?:@|$)/.exec(value)?.[1];
  for (let dir = directory; ; dir = path.posix.dirname(dir)) {
    const folder = path.join(root, dir);
    const meta = dir === directory ? pkg : readJsonSafe(path.join(folder, 'package.json'));
    const selected = declared(meta?.packageManager);
    if (selected) return selected;
    for (const [lock, manager] of [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'],
      ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']]) {
      if (fs.existsSync(path.join(folder, lock))) return manager;
    }
    if (dir === '.') return 'npm';
  }
}

// Never interpolate the contents of package scripts into a shell command.
export function packageTests(root, directory, pkg) {
  const manager = packageManager(root, directory, pkg);
  const scripts = pkg?.scripts ?? {};
  const run = key => manager + (key === 'test' && manager !== 'bun' ? ' test' : ' run ' + key);
  for (const key of ['test:ci', 'test', 'test:unit', 'test:run']) {
    const script = typeof scripts[key] === 'string' ? scripts[key].trim() : '';
    if (!script || /no test specified|(?:^|\s)--(?:watch(?:All)?|ui)(?![=\s]false)(?=$|[=\s])|^vitest\s+(?:dev|watch)\b/i.test(script)) continue;
    const single = !/[;&|]/.test(script);
    const flag = single && /^vitest(?:\s+-|$)/.test(script) && !/\s--run\b/.test(script) ? '--run' :
      single && /^react-scripts\s+test\b/.test(script) && !/--watch/.test(script) ? '--watchAll=false' : '';
    const command = run(key) + (flag ? (manager === 'npm' ? ' -- ' : ' ') + flag : '');
    return { command, detected: true, source: manager === 'npm' ? 'package.json' : 'package.json (' + manager + ')' };
  }
  return null;
}

export function webProjects(root, files, markers, projectDir) {
  const projects = [];
  const directories = new Set();
  const components = new Map(), pages = new Map();
  // Entry pages and components share the same nearest package manifest.
  function register(file, group) {
    let dir = path.posix.dirname(file);
    let fallback;
    while (dir !== '.' && !markers.has(dir + '/package.json')) {
      if (projectDir(dir)) fallback ??= dir;
      dir = path.posix.dirname(dir);
    }
    if (!projectDir(dir)) return;
    if (dir === '.' && !markers.has('package.json')) dir = fallback ?? '.';
    directories.add(dir);
    if (group && !group.has(dir)) group.set(dir, file);
  }
  for (const marker of markers) {
    if (!projectDir(path.posix.dirname(marker))) continue;
    if (path.posix.basename(marker) === 'package.json') register(marker);
    if (path.posix.basename(marker) === 'index.html') register(marker, pages);
  }
  for (const file of files) {
    if (/\.(?:jsx|tsx|vue|svelte)$/.test(file)) register(file, components);
  }
  for (const directory of [...directories].sort()) {
    const prefix = directory === '.' ? '' : directory + '/';
    const manifest = prefix + 'package.json';
    const pkg = markers.has(manifest) ? readJsonSafe(path.join(root, manifest)) : null;
    const deps = { ...pkg?.devDependencies, ...pkg?.dependencies };
    const framework = Object.keys(frameworks).find(key => Object.hasOwn(deps, key) &&
      !(key === 'react' && deps['react-native']));
    const component = components.get(directory);
    const index = pages.get(directory);
    if (!framework && !index && !component) continue;
    const tests = pkg && packageTests(root, directory, pkg);
    const evidence = framework ? manifest + ' (' + framework + ')' : index ?? component;
    projects.push({
      id: 'web', directory, source: framework ? 'Web · ' + frameworks[framework] : 'Web', evidence,
      browserUI: Boolean(index || framework) && !['next', 'nuxt', '@sveltejs/kit', 'astro', '@remix-run/react'].includes(framework),
      command: tests?.command ?? '',
      guidance: (tests ? 'Run the affected browser journey after the tests.' :
        'Add a noninteractive test:ci script or supply --verify-cmd.') +
        (typeof pkg?.scripts?.['test:e2e'] === 'string' ? ' Browser command · ' + packageManager(root, directory, pkg) + ' run test:e2e.' : '')
    });
  }
  return projects;
}
