import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, writeJson } from './paths.mjs';

export function getFreezePath(cwd = process.cwd()) {
  return path.join(path.resolve(cwd), '.wallstack', 'freeze.json');
}

export function setFreeze(pathsList, cwd = process.cwd()) {
  if (!Array.isArray(pathsList) || pathsList.length === 0) {
    throw new Error('Provide at least one allowed directory or file path: `wallstack freeze <path...>`');
  }
  const resolvedCwd = path.resolve(cwd);
  const normalized = pathsList.map((p) => {
    const rel = path.relative(resolvedCwd, path.resolve(resolvedCwd, p));
    return rel || '.';
  });
  const payload = {
    allowedPaths: [...new Set(normalized)],
    createdAt: new Date().toISOString()
  };
  writeJson(getFreezePath(resolvedCwd), payload);
  return payload;
}

export function clearFreeze(cwd = process.cwd()) {
  const freezePath = getFreezePath(cwd);
  if (!fs.existsSync(freezePath)) {
    return false;
  }
  fs.unlinkSync(freezePath);
  return true;
}

export function getFreezeStatus(cwd = process.cwd()) {
  return readJsonSafe(getFreezePath(cwd));
}
