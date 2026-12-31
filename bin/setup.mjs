import { formatInitSummary, runInit } from '../lib/installer.mjs';
import { inspectProject, formatPlatformReport } from '../lib/platforms.mjs';
import { platformDemo, formatPlatformDemo } from '../lib/platform-rules.mjs';
import { discoverWalls } from '../lib/walls-discover.mjs';

export function setupCommand(command, positional, flags, booleanFlags) {
  const preview = command === 'platform';
  const valid = new Set(['platform', 'scheme', 'simulator', ...(preview ? ['json', 'demo'] :
    ['scope', 'force', 'plugin', 'copy-hooks', 'pre-push', 'with-workflow', 'configure-codex', 'no-codex', 'no-walls', 'verify-cmd'])]);
  for (const [key, value] of Object.entries(flags)) {
    if (!valid.has(key)) throw new Error(`Unknown ${command} option --${key}. See wallstack ${command} --help.`);
    if (booleanFlags.has(key) ? value !== true : typeof value !== 'string' || !value.trim()) {
      throw new Error(`Invalid value for --${key}. See wallstack ${command} --help.`);
    }
  }
  if (positional.length > 1 || positional[0]?.startsWith('-')) throw new Error(`Usage: wallstack ${command} [dir] [options]`);
  const options = { platform: flags.platform, scheme: flags.scheme, simulator: flags.simulator };
  if (flags.demo) {
    if (options.scheme || options.simulator || positional.length) throw new Error('--demo uses built-in examples only.');
    const examples = platformDemo(options.platform);
    process.stdout.write(flags.json ? JSON.stringify(examples, null, 2) + '\n' : formatPlatformDemo(examples));
    return;
  }
  if (preview) {
    const project = inspectProject(positional[0] || process.cwd(), options);
    const report = discoverWalls(project.root, project);
    process.stdout.write(flags.json ? JSON.stringify(report, null, 2) + '\n' : formatPlatformReport(report));
    return;
  }
  const res = runInit({
    ...options,
    scope: typeof flags.scope === 'string' ? flags.scope : 'project',
    force: Boolean(flags.force),
    plugin: Boolean(flags.plugin),
    // npm exec temporarily places the CLI on PATH. Codex starts after that PATH is gone.
    copyHooks: Boolean(flags['copy-hooks']) || (!flags.plugin && process.env.npm_command === 'exec'),
    prePush: Boolean(flags['pre-push']),
    verifyCommand: flags['verify-cmd'],
    withWorkflow: Boolean(flags['with-workflow']),
    configureCodex: flags['no-codex'] ? false : true,
    noWalls: Boolean(flags['no-walls']),
    cwd: positional[0] || undefined
  });
  process.stdout.write(formatInitSummary(res));
}
