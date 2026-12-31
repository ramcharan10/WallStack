import path from 'node:path';
import { maskExamples } from './native-imports.mjs';

// Shared by pre-write projection and post-edit inspection of the final file.
const standardTest = /(^|\/)(__tests__\/|tests?\/|spec\/|.*(\.test|\.spec|_test)\.[a-z0-9]+$|test_[^/]+\.py$)/i;
const standardSkip = /\b(it|test|describe)\.(skip|only)\s*\(|\b(xit|xtest|xdescribe)\s*\(|@pytest\.mark\.skip\b|\bt\.Skip\s*\(/;

export function isTestPath(file) {
  if (standardTest.test(file)) return true;
  if (file.endsWith('.swift')) return /(?:^|\/)[^/]*Tests?(?:\/|\.swift$)/.test(file);
  return /\.(kt|java)$/.test(file) && (/(?:^|\/)src\/(?:androidTest|test)(?:[A-Z]\w*)?\//.test(file) ||
    /Tests?\.(kt|java)$/.test(file));
}

export function shortcutLines(file, text, anchored = false) {
  if (!isTestPath(file)) return [];
  const ext = path.extname(file);
  if (!['.swift', '.kt', '.java'].includes(ext)) {
    const pattern = anchored ? /^\s*(?:(?:it|test|describe)\.(?:skip|only)\s*\(|(?:xit|xtest|xdescribe)\s*\(|@pytest\.mark\.skip\b|t\.Skip\s*\()/ : standardSkip;
    return text.split('\n').flatMap((line, index) => pattern.test(line) ? [index] : []);
  }
  const code = maskExamples(text, ext);
  const pattern = ext === '.swift'
    ? /\bXCTSkip(?:If|Unless)?(?=\s*\()|@(?:Test|Suite)\s*\(|\.disabled\b|[()]/g
    : /@(?:org\.junit\.(?:jupiter\.api\.)?|kotlin\.test\.)?(?:Ignore|Disabled)\b/g;
  const indices = [];
  let pos = 0, line = 0, traitDepth = 0;
  for (const hit of code.matchAll(pattern)) {
    if (ext === '.swift') {
      // A disabled trait can follow another trait with its own arguments.
      const token = hit[0];
      if (token.startsWith('@')) { traitDepth = 1; continue; }
      if (token === '(') { if (traitDepth) traitDepth++; continue; }
      if (token === ')') { if (traitDepth) traitDepth--; continue; }
      if (token === '.disabled' && traitDepth !== 1) continue;
    }
    while (pos < hit.index) if (code[pos++] === '\n') line++;
    indices.push(line);
  }
  return indices;
}
