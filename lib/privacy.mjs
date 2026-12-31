import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, safeGit } from './paths.mjs';

const OWNER = 'ramcharan10';
const PROJECT_URL = `https://github.com/${OWNER}/WallStack`;
const REQUIRED_GITIGNORE_ENTRIES = [
  'research/',
  'references/',
  '.env',
  '.npmrc',
  '.codex/auth.json',
  '.codex/config.toml',
  '.codex/log/',
  '.codex/sessions/',
  '.claude/',
  '.cursor/',
  '.gemini/',
  '*.local'
];

const PRIVACY_PATTERNS = [
  { label: 'email address', regex: /[\w.%+-]@(?!(?:example\.(?:org|net|com|invalid)|wallstack\.local|users\.noreply\.github\.com)(?![\w-]|\.[\w-]))(?:[\w-]+\.)+[a-z]{2,}\b/i },
  { label: 'phone number', regex: /(?:\+\d{1,3}[- .]?\(?\d{1,4}\)?(?:[- .]?\d){7,11}|\b04\d{2}[- .]?\d{3}[- .]?\d{3})\b/ },
  { label: 'external project reference', regex: /(?:^|[^a-z0-9])[gp][._ -]?stack(?![a-z0-9])/i },
  { label: 'external creator reference', regex: new RegExp(
    String.raw`\b(?:by|adapted from|credits? to|(?:author|creator|credit)s?\s*:)\s*[\[*_]*@(?!${OWNER}(?![\w-]))[\w-]+`, 'i'
  ) },
  { label: 'external creator reference', regex: /\b(?:(?:[Cc]reated|[Bb]uilt|[Ii]nspired|[Ww]ritten|[Dd]eveloped|[Aa]uthored|[Mm]aintained) by|[Aa]dapted from|[Cc]redits? to|(?:[Aa]uthor|[Cc]reator|[Cc]redit)s?\s*:)\s*[\[*_]*(?!WallStack\b)\p{Lu}[\p{L}'’-]+[ \t]+\p{Lu}[\p{L}'’-]+/u },
  { label: 'absolute volume path', regex: /\/Volumes\/[^/\s]+/i },
  { label: 'hardcoded macOS/Linux home path', regex: /\/(?:Users|home)\/[\w.-]+/ },
  { label: 'hardcoded Windows home path', regex: /[A-Z]:[\\/]+Users[\\/]+[\w.-]+/i },
  { label: 'OpenAI/API key pattern', regex: new RegExp('\\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}\\b') },
  { label: 'GitHub PAT', regex: new RegExp('\\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\\b') },
  { label: 'npm token', regex: new RegExp('\\bnpm_[A-Za-z0-9]{20,}\\b') },
  { label: 'AWS access key ID', regex: new RegExp('\\bAKIA[0-9A-Z]{16}\\b') },
  { label: 'private key block', regex: new RegExp('-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----') }
];

export function containsPrivateValue(text) {
  return PRIVACY_PATTERNS.some(({ regex }) => regex.test(text));
}

export function checkPrivacyHygiene(root, pkg, errors) {
  const gitignorePath = path.join(root, '.gitignore');
  const ignoreFile = fs.lstatSync(gitignorePath, { throwIfNoEntry: false });
  if (ignoreFile && !ignoreFile.isFile()) {
    errors.push('.gitignore must be a regular file');
  } else if (ignoreFile) {
    const ignoredLines = new Set(
      fs.readFileSync(gitignorePath, 'utf8').replace(/\r\n/g, '\n').split('\n').map((l) => l.trim())
    );
    for (const req of REQUIRED_GITIGNORE_ENTRIES) {
      if (!ignoredLines.has(req)) {
        errors.push(`.gitignore missing public-repo hygiene entry: ${req}`);
      }
    }
  }

  const catalog = readJsonSafe(path.join(root, '.agents/plugins/marketplace.json'));
  if (pkg?.author !== OWNER || pkg?.contributors?.length || pkg?.maintainers?.length) {
    errors.push('Unexpected author or contributor in package.json');
  }
  if (pkg?.homepage !== PROJECT_URL || pkg?.repository?.url !== PROJECT_URL + '.git' ||
      pkg?.bugs?.url !== PROJECT_URL + '/issues') {
    errors.push('Unexpected project link in package.json');
  }
  if (catalog?.owner?.name !== OWNER || catalog?.owner?.url !== PROJECT_URL) {
    errors.push('Unexpected marketplace owner or link');
  }
  for (const file of ['plugin.json', '.codex-plugin/plugin.json']) {
    const plugin = readJsonSafe(path.join(root, file));
    if (plugin?.author?.name !== OWNER || plugin?.interface?.developerName !== OWNER) {
      errors.push('Unexpected plugin owner in ' + file);
    }
    if (plugin?.author?.url !== PROJECT_URL || plugin?.homepage !== PROJECT_URL ||
        plugin?.repository !== PROJECT_URL || plugin?.interface?.websiteURL !== PROJECT_URL ||
        plugin?.interface?.supportURL !== PROJECT_URL + '/issues') {
      errors.push('Unexpected project link in ' + file);
    }
  }

  // npm always includes the manifest. Git may expose files outside the npm allowlist.
  const scanRoots = new Set();
  if (fs.existsSync(path.join(root, '.git'))) {
    if (!fs.existsSync(gitignorePath)) errors.push('Missing .gitignore for repository privacy');
    for (const rel of Array.isArray(pkg?.files) ? pkg.files : []) scanRoots.add(rel);
    for (const rel of ['package.json', 'README.md', 'LICENSE', '.gitignore', '.github', 'CONTRIBUTING.md']) scanRoots.add(rel);
    const files = safeGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
    if (files === null) errors.push('Unable to enumerate public repository files');
    else for (const rel of files.split('\0')) if (rel) scanRoots.add(rel);
  } else if (fs.existsSync(root)) {
    // Inspect every extracted file, including files that npm adds implicitly.
    for (const rel of fs.readdirSync(root)) if (rel !== 'node_modules') scanRoots.add(rel);
  }
  const visited = new Set();
  const canonicalRoot = fs.existsSync(root) ? fs.realpathSync(root) + path.sep : null;
  function walk(abs) {
    if (visited.has(abs) || !fs.existsSync(abs)) return;
    visited.add(abs);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    if (/[\x00-\x1f\x7f]/.test(rel) || containsPrivateValue(rel)) {
      errors.push('Privacy hygiene check failed in a filename (redacted)');
      return;
    }
    if (/(^|\/)(?:\.npmrc|\.env(?!\.example$)(?:\..*)?|\.codex\/(?:auth\.json|config\.toml|(?:log|sessions)(?:\/.*)?)|[^/]+\.(?:pem|key|p12|pfx))$/i.test(rel)) {
      errors.push('Private file in public repository or package: ' + rel);
      return;
    }
    if (!fs.realpathSync(abs).startsWith(canonicalRoot)) {
      errors.push('Privacy scan rejected a path outside the project');
      return;
    }
    if (path.basename(abs) === '.DS_Store' || path.basename(abs).startsWith('._')) {
      errors.push('Packaged directory contains OS metadata (filename redacted)');
      return;
    }
    const st = fs.lstatSync(abs);
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        walk(path.join(abs, entry.name));
      }
      return;
    }
    if (!st.isFile()) return;
    const buf = fs.readFileSync(abs);
    const text = buf.toString('utf8').replaceAll('\0', '');
    for (const { label, regex } of PRIVACY_PATTERNS) {
      if (regex.test(text)) {
        errors.push(`Privacy hygiene check failed (${label}) in ${rel}`);
      }
    }
  }
  for (const rel of scanRoots) {
    if (typeof rel !== 'string' || path.isAbsolute(rel) || /(^|[\\/])(?:\.\.|\.git)([\\/]|$)/.test(rel)) {
      errors.push('Privacy scan rejected an invalid path');
    } else walk(path.join(root, rel));
  }
}
