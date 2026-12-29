import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readJsonSafe, writeJson } from '../lib/paths.mjs';

const registry = 'https://registry.npmjs.org/';
export const manifests = ['package.json', 'plugin.json', '.codex-plugin/plugin.json', '.agents/plugins/marketplace.json'];

// Build the release in a fresh directory. Do not copy ignored files, personal
// Codex settings, Git history or registry credentials into the candidate.
export function stageRelease(source, dest, version) {
  const pkg = readJsonSafe(path.join(source, 'package.json'));
  if (pkg?.name !== 'wallstack' || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a WallStack release version.');
  const [major, minor, patch] = pkg.version.split('.');
  if (![pkg.version, [major, minor, Number(patch) + 1].join('.')].includes(version)) {
    throw new Error('Specify the current version or its next patch.');
  }
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: source, encoding: 'utf8'
  }).split('\0').filter(Boolean);
  fs.mkdirSync(dest);
  for (const rel of files) {
    const original = path.join(source, rel);
    if (!fs.lstatSync(original).isFile()) throw new Error('Expected regular files in the release tree.');
    const copy = path.join(dest, rel);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(original, copy);
  }
  for (const name of manifests) {
    const file = path.join(dest, name);
    const doc = readJsonSafe(file);
    const entry = name.startsWith('.agents/') ? doc?.plugins?.find(item => item.name === pkg.name) : doc;
    if (entry?.name !== pkg.name || entry.version !== pkg.version) throw new Error('Source manifest versions differ.');
    entry.version = version;
    writeJson(file, doc);
  }
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dest });
}

export function checkPublisher(profile, maintainers, owner, priorContact) {
  // Only the authenticated profile establishes the new publishing address.
  if (profile?.name !== owner || profile.email_verified !== true ||
      !/^[a-z0-9._+-]+@(?:icloud\.com|privaterelay\.appleid\.com)$/i.test(profile.email || '')) {
    throw new Error('Registry identity or verified public alias is not approved. Account details withheld.');
  }
  const only = Array.isArray(maintainers) && maintainers.length === 1 ? maintainers[0] : null;
  const addresses = [profile.email, priorContact].filter(Boolean);
  if (!addresses.some(email => (only?.name === owner && only.email === email) || only === owner + ' <' + email + '>')) {
    throw new Error('Registry owner or public address does not match the verified account. Account details withheld.');
  }
}

// Read metadata in memory. Never forward profile data or npm authentication
// failures to the publisher's logs, including child-process error objects.
function metadata(args) {
  // The owner command reports current maintainers, one per line. npm view
  // can instead merge historical maintainer details from the latest release.
  const owners = args[0] === 'owner';
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args,
    '--registry=' + registry, owners ? '--no-json' : '--json', '--prefer-online', '--fetch-retries=0'], {
    encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024
  });
  if (result.status === 0) {
    if (owners) return result.stdout.trim().split(/\r?\n/);
    try { return JSON.parse(result.stdout); } catch { /* fail closed */ }
  }
  // Match only recognized error codes. npm diagnostics can contain account
  // details, local paths or credentials, none of which belong in the log.
  const diagnostic = [result.error?.code, result.stdout, result.stderr].join('\n');
  const code = diagnostic.match(/\bE(?:401|403|NEEDAUTH|AUTH|OTP|NOTFOUND|AI_AGAIN|CONNRESET|CONNREFUSED|TIMEDOUT|ACCES|PERM|USAGE|429|5\d\d)\b/)?.[0];
  const auth = ['E401', 'ENEEDAUTH', 'EAUTH'].includes(code);
  const hint = auth ? 'Sign in with npm login --auth-type=web.' :
    code === 'E403' ? 'Check account permissions for the npm registry.' : 'Check npm access and registry connectivity.';
  const error = new Error('Cannot confirm npm ' + args[0] + ' information (' + (code || 'unrecognized response') + '). ' + hint);
  error.requiresNpmLogin = auth;
  throw error;
}

export function integrity(archive) {
  return 'sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
}

// A profile update does not establish that existing public records were
// corrected. Read the full public document, including prereleases, anonymously.
export async function publicRecord() {
  try {
    const response = await fetch(registry + 'wallstack', {
      signal: AbortSignal.timeout(30_000), redirect: 'error', cache: 'no-store'
    });
    if (response.ok) return await response.json();
  } catch { /* Never log raw registry responses or exception payloads. */ }
  throw new Error('Could not verify public npm metadata. Check registry connectivity.');
}

// The registry can still report the previous release's contact after an
// account update. Match that exact record, never a different npm user.
function previousContact(doc, owner, historical) {
  const tag = doc?.['dist-tags']?.latest;
  const publisher = doc?.versions?.[tag]?._npmUser;
  if (historical.includes(tag) && publisher?.name === owner && typeof publisher.email === 'string') {
    return publisher.email;
  }
}

export function checkHistory(doc, profile, versions, historical = []) {
  if (doc?.name !== 'wallstack' || !doc.versions || !versions.length ||
      Object.keys(doc.versions).length !== versions.length ||
      !versions.every(v => doc.versions[v]?.version === v)) {
    throw new Error('Public npm version records are incomplete or inconsistent.');
  }
  checkPublisher(profile, doc.maintainers, profile.name, previousContact(doc, profile.name, historical));
  for (const record of Object.values(doc.versions)) {
    // The allowance covers old addresses only. Check every identity.
    const people = [record._npmUser, ...[record.maintainers, record.contributors].flat()].filter(Boolean);
    if (people.some(p => typeof p !== 'object' || p.name !== profile.name ||
        (p.email && p.email !== profile.email && !historical.includes(record.version)))) {
      throw new Error('An existing npm version still lists an unapproved identity. Contact npm Support. Details withheld.');
    }
  }
}

// Only retry the read-only preflight. Never repeat a publish or Git push.
export async function checkRegistry(version, owner, historical = [], signIn) {
  try {
    return await readRegistry(version, owner, historical);
  } catch (error) {
    if (!error.requiresNpmLogin || !signIn) throw error;
    await signIn();
    return readRegistry(version, owner, historical);
  }
}

async function readRegistry(version, owner, historical) {
  const name = 'wallstack';
  const versions = metadata(['view', name, 'versions']);
  if (!Array.isArray(versions) || !versions.length || versions.includes(version)) {
    throw new Error('Target version is already published or the registry state is unknown.');
  }
  if (!historical.every(v => versions.includes(v))) throw new Error('Unrecognized historical release.');
  const profile = metadata(['profile', 'get']);
  const doc = await publicRecord();
  checkPublisher(profile, metadata(['owner', 'ls', name]), owner, previousContact(doc, owner, historical));
  checkHistory(doc, profile, versions, historical);
  return { profile, versions };
}

export async function publishVerified(archive, version, expected, owner, historical = []) {
  const name = 'wallstack';
  const { profile, versions } = await checkRegistry(version, owner, historical);
  if (integrity(archive) !== expected) throw new Error('Archive changed after validation.');
  const result = spawnSync(process.execPath, [process.env.npm_execpath, 'publish', archive,
    '--access=public', '--tag=latest', '--registry=' + registry], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('npm publish did not confirm success. Check the registry before retrying.');
  const published = metadata(['view', name + '@' + version, 'dist.integrity']);
  if (published !== expected) throw new Error('Published archive could not be verified. Inspect npm before retrying.');
  const doc = await publicRecord();
  checkHistory(doc, profile, [...versions, version], historical);
  if (doc.versions[version]._npmUser?.email !== profile.email) {
    throw new Error('Inspect the npm publisher contact for the new version. Details withheld.');
  }
  if (doc.versions[version].dist?.integrity !== expected || doc['dist-tags']?.latest !== version) {
    throw new Error('Check the uploaded archive and latest tag on npm before retrying.');
  }
}
