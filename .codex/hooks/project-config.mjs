import fs from 'node:fs';
import path from 'node:path';

const configPath = '.wallstack/config.json';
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
  frozenPaths: [isList, 'an array of nonempty strings']
};

export function readWallstackConfig(cwd) {
  const file = path.join(cwd, configPath);
  let config = {};
  try {
    if (fs.lstatSync(file, { throwIfNoEntry: false })) {
      config = JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (err) {
    const reason = err instanceof SyntaxError ? 'invalid JSON' : 'cannot read file';
    throw new Error(`${configPath}: ${reason}`);
  }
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
