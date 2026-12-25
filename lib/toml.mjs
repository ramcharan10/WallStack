// Minimal zero-dependency TOML parser covering Codex agent & config schemas:
// supports tables ([a.b]), basic strings, multiline """...""", booleans, numbers, arrays, comments.

function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
    } else if (!inDouble && ch === "'") {
      inSingle = !inSingle;
    } else if (!inSingle && !inDouble && ch === '#') {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function parseScalar(rawValue) {
  const val = stripInlineComment(rawValue);
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (/^-?\d+$/.test(val)) return Number.parseInt(val, 10);
  if (/^-?\d+\.\d+$/.test(val)) return Number.parseFloat(val);
  if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
    return JSON.parse(val);
  }
  if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
    return val.slice(1, -1);
  }
  if (val.startsWith('[') && val.endsWith(']')) {
    const inner = val.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let current = '';
    let inQuote = null;
    let escaped = false;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (escaped) {
        current += ch;
        escaped = false;
        continue;
      }
      if (inQuote === '"' && ch === '\\') {
        current += ch;
        escaped = true;
        continue;
      }
      if (!inQuote && (ch === '"' || ch === "'")) {
        inQuote = ch;
        current += ch;
      } else if (inQuote === ch) {
        inQuote = null;
        current += ch;
      } else if (!inQuote && ch === ',') {
        if (current.trim()) items.push(parseScalar(current.trim()));
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) items.push(parseScalar(current.trim()));
    return items;
  }
  throw new Error(`Unsupported TOML value syntax: ${val}`);
}

export function parseToml(text) {
  const root = {};
  let target = root;
  const lines = text.replace(/\r\n/g, '\n').split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;

    if (line.startsWith('[[') && line.endsWith(']]')) {
      const pathParts = line.slice(2, -2).trim().split('.');
      let cursor = root;
      for (let p = 0; p < pathParts.length - 1; p++) {
        cursor[pathParts[p]] = cursor[pathParts[p]] || {};
        cursor = cursor[pathParts[p]];
      }
      const leaf = pathParts[pathParts.length - 1];
      cursor[leaf] = cursor[leaf] || [];
      const nextObj = {};
      cursor[leaf].push(nextObj);
      target = nextObj;
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      const pathParts = line.slice(1, -1).trim().split('.');
      let cursor = root;
      for (const part of pathParts) {
        cursor[part] = cursor[part] || {};
        cursor = cursor[part];
      }
      target = cursor;
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) {
      throw new Error(`Invalid TOML line ${i + 1}: ${line}`);
    }

    const key = line.slice(0, eqIdx).trim();
    const rhs = line.slice(eqIdx + 1).trim();

    if (rhs.startsWith('"""')) {
      const afterOpen = rhs.slice(3);
      if (afterOpen.includes('"""')) {
        target[key] = afterOpen.slice(0, afterOpen.indexOf('"""'));
        continue;
      }
      const chunks = [];
      if (afterOpen.length > 0) chunks.push(afterOpen);
      let closed = false;
      while (++i < lines.length) {
        const nextLine = lines[i];
        const closeIdx = nextLine.indexOf('"""');
        if (closeIdx !== -1) {
          chunks.push(nextLine.slice(0, closeIdx));
          closed = true;
          break;
        }
        chunks.push(nextLine);
      }
      if (!closed) {
        throw new Error(`Unterminated multiline string for key "${key}"`);
      }
      target[key] = chunks.join('\n');
      continue;
    }

    target[key] = parseScalar(rhs);
  }

  return root;
}
