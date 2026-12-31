import fs from 'node:fs';
import path from 'node:path';

export const configPath = '.wallstack/config.json';
const isString = value => typeof value === 'string' && !value.includes('\0');
const hasText = value => isString(value) && value.trim().length > 0;
const isBoolean = value => typeof value === 'boolean';
const isList = value => Array.isArray(value) && value.every(hasText);

const fields = {
  version: [hasText, 'a nonempty string'],
  verifyCommand: [hasText, 'a nonempty command string'],
  postEditCommand: [isString, 'a string'],
  crossModelReviewCommand: [isString, 'a string'],
  strictEvidenceGate: [isBoolean, 'a boolean'],
  ignoreDocOnlyChanges: [isBoolean, 'a boolean'],
  strictPostEdit: [isBoolean, 'a boolean'],
  strictAntiSkip: [isBoolean, 'a boolean'],
  agentsMdMaxLines: [value => Number.isInteger(value) && value > 0, 'a positive integer'],
  protectedBranches: [isList, 'an array of nonempty strings'],
  frozenPaths: [isList, 'an array of nonempty strings'],
  trustedBase: [value => hasText(value) && !value.startsWith('-'), 'a Git revision']
};

function readSettingsFile(cwd, name, fallback) {
  const file = path.join(cwd, name);
  try {
    if (fs.lstatSync(path.dirname(file), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error();
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return fallback;
    if (!stat.isFile()) throw new Error();
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    const reason = err instanceof SyntaxError ? 'invalid JSON' : 'cannot read file';
    throw new Error(`${name}: ${reason}`);
  }
}

export function readFreeze(cwd) {
  const freeze = readSettingsFile(cwd, '.wallstack/freeze.json', undefined);
  if (freeze === undefined) return null;
  if (!isList(freeze?.allowedPaths) || !freeze.allowedPaths.length) {
    throw new Error('.wallstack/freeze.json: expected nonempty allowedPaths');
  }
  return freeze;
}

export function readWallstackConfig(cwd) {
  return validateConfig(readSettingsFile(cwd, configPath, {}));
}

export function validateConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`${configPath}: expected a JSON object`);
  }
  for (const [key, [valid, expected]] of Object.entries(fields)) {
    if (Object.hasOwn(config, key) && !valid(config[key])) {
      throw new Error(`${configPath}: ${key} must be ${expected}`);
    }
  }
  return { verifyCommand: 'npm test', ...config };
}
