import path from 'node:path';
import { jsImports, componentImports, isWebClient } from './js-imports.mjs';
import { nativeImports } from './native-imports.mjs';

export const SKIP_DIRS = new Set([
  '.git', 'node_modules', '.wallstack', 'dist', 'build', 'coverage',
  '.next', '.nuxt', '.svelte-kit', '.build', 'DerivedData', 'Pods', '.gradle', '.cxx', '.kotlin'
]);
export const CODE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx',
  '.py', '.go', '.rs', '.kt', '.java', '.swift', '.vue', '.svelte'
]);

export function normalizePosix(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function globToRegExp(glob, ignoreCase = false) {
  const norm = normalizePosix(String(glob || '').trim());
  let re = '^';
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === '*') {
      if (norm[i + 1] === '*') {
        if (norm[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re, ignoreCase ? 'i' : '');
}

export function matchesAnyGlob(relPath, patterns, ignoreCase = false) {
  const norm = normalizePosix(relPath);
  const list = Array.isArray(patterns) ? patterns : patterns ? [patterns] : [];
  return list.some((p) => globToRegExp(p, ignoreCase).test(norm));
}

export function extractImports(content, filePath = '') {
  const ext = path.extname(filePath).toLowerCase();
  const imports = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');

  const isJsTs = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx', ''].includes(ext);
  if (isJsTs) return jsImports(lines);
  if (ext === '.vue' || ext === '.svelte') return componentImports(lines.join('\n'));
  if (['.kt', '.java', '.swift'].includes(ext)) return nativeImports(lines, ext);
  const isPy = ext === '.py';
  const isGo = ext === '.go';
  const isRs = ext === '.rs';

  let inGoImportBlock = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineNum = idx + 1;

    if (isPy) {
      const fromMatch = line.match(/^\s*from\s+([A-Za-z0-9_.]+)\s+import\b/);
      if (fromMatch) {
        imports.push({ specifier: fromMatch[1], line: lineNum, raw: line.trim() });
        continue;
      }
      const impMatch = line.match(/^\s*import\s+([A-Za-z0-9_.]+)/);
      if (impMatch) {
        imports.push({ specifier: impMatch[1], line: lineNum, raw: line.trim() });
      }
    } else if (isGo) {
      if (/^\s*import\s*\(\s*$/.test(line)) {
        inGoImportBlock = true;
        continue;
      }
      if (inGoImportBlock && /^\s*\)/.test(line)) {
        inGoImportBlock = false;
        continue;
      }
      if (inGoImportBlock || /^\s*import\s+/.test(line)) {
        const m = line.match(/"([^"]+)"/);
        if (m) imports.push({ specifier: m[1], line: lineNum, raw: line.trim() });
      }
    } else if (isRs) {
      const m = line.match(/^\s*(?:pub\s+)?use\s+(crate::[A-Za-z0-9_:{}*,\s]+)/);
      if (m) imports.push({ specifier: m[1].trim(), line: lineNum, raw: line.trim() });
    }
  }

  return imports;
}

function countLines(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

export function scanFile(rel, content, rules, ignoreCase = false) {
  const violations = [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const lineCount = countLines(content);
  const ext = path.extname(rel).toLowerCase();
  const imports = CODE_EXTENSIONS.has(ext) ? extractImports(content, rel) : [];

  for (const rule of rules) {
    if (!rule || !rule.id || !rule.type) continue;

    if (rule.type === 'forbidden-import') {
      if (!CODE_EXTENSIONS.has(ext) || !matchesAnyGlob(rel, rule.from, ignoreCase)) continue;
      if (rule.clientOnly && !isWebClient(rel, content) && !matchesAnyGlob(rel, rule.clientFolders, ignoreCase)) continue;
      for (const imp of imports) {
        const local = /^(?:\.{1,2}\/|\/|[@~]\/|#|src\/)/.test(imp.specifier);
        const deny = rule.localDeny && local ? [rule.deny, rule.localDeny].flat() : rule.deny;
        const candidates = [imp.specifier];
        if (imp.specifier.startsWith('.')) {
          const resolved = normalizePosix(path.posix.normalize(path.posix.join(path.posix.dirname(rel), imp.specifier)));
          candidates.push(resolved);
        }
        const hit = candidates.some(cand => {
          if (matchesAnyGlob(cand, deny, ignoreCase)) return true;
          if (!/\.(?:[mc]?[jt]sx?|vue|svelte)$/i.test(rel)) return false;
          const bare = cand.replace(/(?!^)[?#].*$/, '');
          return Boolean(bare) && (matchesAnyGlob(bare, deny, ignoreCase) ||
            matchesAnyGlob(bare + '/', deny, ignoreCase));
        });
        if (hit) {
          violations.push({
            ruleId: rule.id,
            type: rule.type,
            file: rel,
            dependency: candidates.at(-1),
            line: imp.line,
            message: rule.message || `Forbidden import "${imp.specifier}"`,
            remediation: rule.remediation || 'Move shared contract to a lower-level module.',
            snippet: imp.raw.slice(0, 140)
          });
        }
      }
    } else if (rule.type === 'forbidden-pattern') {
      if (!matchesAnyGlob(rel, rule.files, ignoreCase)) continue;
      let regex;
      try {
        regex = new RegExp(rule.pattern, rule.flags || '');
      } catch (err) {
        throw new Error(`Invalid regex in wall rule "${rule.id}": ${err.message}`);
      }
      for (let i = 0; i < lines.length; i++) {
        regex.lastIndex = 0;
        if (regex.test(lines[i])) {
          violations.push({
            ruleId: rule.id,
            type: rule.type,
            file: rel,
            line: i + 1,
            message: rule.message || `Matched forbidden pattern /${rule.pattern}/`,
            remediation: rule.remediation || 'Replace with the approved repository helper or API.',
            snippet: lines[i].trim().slice(0, 140)
          });
        }
      }
    } else if (rule.type === 'max-lines') {
      if (!matchesAnyGlob(rel, rule.files, ignoreCase)) continue;
      const max = Number(rule.max);
      if (Number.isInteger(max) && max > 0 && lineCount > max) {
        violations.push({
          ruleId: rule.id,
          type: rule.type,
          file: rel,
          line: lineCount,
          message: rule.message || `${rel} is ${lineCount} lines (wall limit: <= ${max})`,
          remediation: rule.remediation || `Split ${rel} by cohesive responsibility to stay <= ${max} lines.`,
          snippet: `${lineCount} lines (max ${max})`
        });
      }
    }
  }
  return violations;
}
