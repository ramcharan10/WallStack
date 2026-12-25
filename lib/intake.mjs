import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { initDelta } from './delta.mjs';
import { copyFileSafe, isIgnoredFsEntry, PACKAGE_ROOT, readJsonSafe, writeJson } from './paths.mjs';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'when', 'into', 'your',
  'have', 'does', 'not', 'but', 'are', 'was', 'were', 'has', 'had', 'will',
  'can', 'should', 'could', 'would', 'about', 'after', 'before', 'page', 'user',
  'issue', 'bug', 'fix', 'add', 'update', 'error', 'fails', 'broken'
]);

function tokenize(text) {
  return [...new Set(
    String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t))
  )];
}

export function initFeatureMaps(cwdInput = process.cwd(), { force = false } = {}) {
  const root = path.resolve(cwdInput);
  const featuresDir = path.join(root, '.wallstack', 'features');
  fs.mkdirSync(featuresDir, { recursive: true });

  const readmePath = path.join(featuresDir, 'README.md');
  const readmeContent = `# Feature Maps

Maintain one concise markdown file per user-facing feature so \`wallstack intake\` and \`$qa\` can map bug reports directly to live verification flows and code surfaces.

- [core-flow.md](./core-flow.md) — Core User Flow
`;
  const created = [];
  if (!fs.existsSync(readmePath) || force) {
    fs.writeFileSync(readmePath, readmeContent, 'utf8');
    created.push(readmePath);
  }

  const coreDest = path.join(featuresDir, 'core-flow.md');
  const status = copyFileSafe(path.join(PACKAGE_ROOT, 'templates', 'feature-map.template.md'), coreDest, { force });
  if (status !== 'skipped') created.push(coreDest);
  return { featuresDir, created };
}

function extractCodeSurfaces(markdown) {
  const surfaces = new Set();
  const sectionMatch = markdown.match(/##\s+Code surfaces\s*\n([\s\S]*?)(?:\n##\s+|$)/i);
  const source = sectionMatch ? sectionMatch[1] : markdown;
  const re = /`([^`\n]+\.[a-z0-9]{1,8})`/gi;
  let m;
  while ((m = re.exec(source)) !== null) {
    const clean = m[1].trim().replace(/^\.\//, '');
    if (!/\s/.test(clean) && !clean.startsWith('http')) surfaces.add(clean);
  }
  return [...surfaces];
}

export function matchFeatureMaps(cwdInput = process.cwd(), text = '') {
  const root = path.resolve(cwdInput);
  const featuresDir = path.join(root, '.wallstack', 'features');
  if (!fs.existsSync(featuresDir)) return [];

  const queryTerms = tokenize(text);
  const matches = [];
  for (const entry of fs.readdirSync(featuresDir)) {
    if (isIgnoredFsEntry(entry) || !entry.endsWith('.md') || entry === 'README.md') continue;
    const full = path.join(featuresDir, entry);
    const md = fs.readFileSync(full, 'utf8');
    const heading = (md.match(/^#\s+(.+)$/m)?.[1] || entry.replace(/\.md$/, '')).trim();
    const docTerms = new Set(tokenize(`${entry} ${md}`));
    const matchedTerms = queryTerms.filter((t) => docTerms.has(t));
    if (matchedTerms.length === 0) continue;
    matches.push({
      feature: heading,
      file: path.posix.join('.wallstack', 'features', entry),
      score: matchedTerms.length,
      matchedTerms,
      codeSurfaces: extractCodeSurfaces(md)
    });
  }
  return matches.sort((a, b) => b.score - a.score);
}

export function classifyIssue(issue) {
  const labels = (Array.isArray(issue.labels) ? issue.labels : [])
    .map((l) => (typeof l === 'string' ? l : l?.name || '').toLowerCase());
  const text = `${issue.title || ''} ${issue.body || ''}`.toLowerCase();

  if (labels.some((l) => l.includes('perf')) || /\b(slow|latency|memory leak|cpu|timeout|regression)\b/.test(text)) {
    return { category: 'PERF', playbook: 'playbooks/perf-optimization.md', skills: ['$perf', '$qa'] };
  }
  if (labels.some((l) => l.includes('doc')) || /\b(typo|readme|documentation)\b/.test(text)) {
    return { category: 'DOCS', playbook: 'playbooks/feature.md', skills: ['$deslop'] };
  }
  if (labels.some((l) => l.includes('bug') || l.includes('fix')) || /\b(bug|crash|error|exception|broken|fail|500|404)\b/.test(text)) {
    return { category: 'BUG', playbook: 'playbooks/bug-fix.md', skills: ['$debug', '$tdd', '$qa'] };
  }
  return { category: 'FEATURE', playbook: 'playbooks/feature.md', skills: ['$grill', '$delta', '$tdd', '$review'] };
}

function loadIssue({ issueNumber, issueFile, cwd }) {
  if (issueFile) {
    const data = readJsonSafe(path.resolve(cwd, issueFile));
    if (!data || !data.title) throw new Error(`Invalid issue JSON at ${issueFile}`);
    return {
      number: data.number || 1,
      title: data.title,
      body: data.body || '',
      labels: Array.isArray(data.labels) ? data.labels : [],
      url: data.url || ''
    };
  }
  if (!issueNumber) throw new Error('Pass an issue number or `--issue-file <issue.json>`.');
  const raw = execFileSync(
    'gh',
    ['issue', 'view', String(issueNumber), '--json', 'number,title,body,labels,url'],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  return JSON.parse(raw);
}

export function triageIssue(options = {}) {
  const cwd = path.resolve(options.cwd || process.cwd());
  const issue = loadIssue({ issueNumber: options.issueNumber, issueFile: options.issueFile, cwd });
  const classification = classifyIssue(issue);
  const featureMatches = matchFeatureMaps(cwd, `${issue.title}\n${issue.body}`);
  const topScore = featureMatches[0]?.score || 0;
  const strongMatches = topScore > 0
    ? featureMatches.filter((m) => m.score >= Math.max(1, topScore - 1) && m.score >= topScore * 0.5)
    : [];
  const codeSurfaces = [...new Set(strongMatches.flatMap((m) => m.codeSurfaces))];

  let delta = null;
  if (options.createDelta) {
    const slug = `issue-${issue.number}`.toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    const created = initDelta(slug, { cwd, force: Boolean(options.force) });
    const tasksPath = path.join(created.changeDir, 'tasks.json');
    const tasksData = readJsonSafe(tasksPath);
    if (tasksData?.tasks?.[0]) {
      tasksData.tasks[0].title = `${classification.category}: ${issue.title.slice(0, 80)}`;
      tasksData.tasks[0].files = codeSurfaces;
      writeJson(tasksPath, tasksData);
    }
    delta = { slug, changeDir: created.changeDir, tasksPath };
  }

  const commentLines = [
    `### WallStack Intake Triage — Issue #${issue.number}`,
    `- **Category:** \`${classification.category}\``,
    `- **Recommended Playbook:** \`${classification.playbook}\``,
    `- **Skills:** ${classification.skills.map((s) => `\`${s}\``).join(', ')}`,
    `- **Matched Feature Maps:** ${featureMatches.length > 0 ? featureMatches.map((m) => `\`${m.file}\` (${m.matchedTerms.join(', ')})`).join('; ') : 'none (run `wallstack intake init-features`)'}`,
    `- **Candidate Code Surfaces:** ${codeSurfaces.length > 0 ? codeSurfaces.map((f) => `\`${f}\``).join(', ') : 'to be mapped via `explorer` (`fork_turns: "none"`)'}`
  ];
  if (delta) commentLines.push(`- **Delta Scaffolded:** \`${path.relative(cwd, delta.tasksPath)}\``);

  return {
    issue: { number: issue.number, title: issue.title, url: issue.url },
    classification,
    featureMatches,
    codeSurfaces,
    delta,
    commentMarkdown: `${commentLines.join('\n')}\n`
  };
}

export function formatIntakeReport(report) {
  return report.commentMarkdown;
}
