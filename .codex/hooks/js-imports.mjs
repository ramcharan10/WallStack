// A lexical scan shared by the installed hook, walls and blast-radius. Never
// execute source. Only literal specifiers can form a known dependency edge.
const identifier = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy;
const regexPrefix = /^(?:[([{:;,=!?&|+*%^~<>-]|return|case|throw|yield|await|=>)$/;
const regexLiteral = /\/(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/iy;

function tokens(source) {
  const out = [];
  const templates = [];
  let i = 0, line = 1;
  function quoted(quote, continuation = false) {
    const start = i++;
    while (i < source.length) {
      const ch = source[i++];
      if (ch === quote) return continuation ? null : source.slice(start + 1, i - 1);
      if (ch === '\\') {
        if (source[i++] === '\n') line++;
      } else if (ch === '\n') {
        line++;
        if (quote !== '`') break;
      } else if (quote === '`' && ch === '$' && source[i] === '{') {
        templates.push(0);
        i++;
        break;
      }
    }
    return null;
  }

  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      if (ch === '\n') line++;
      i++;
      continue;
    }
    if (source.startsWith('//', i) || (i === 0 && source.startsWith('#!'))) {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (source.startsWith('/*', i)) {
      i += 2;
      while (i < source.length && !source.startsWith('*/', i)) {
        if (source[i++] === '\n') line++;
      }
      i += 2;
      continue;
    }
    const token = { value: ch, line };
    if (source.startsWith('...', i)) {
      token.value = '...';
      i += 3;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      token.literal = quoted(ch);
    } else if (ch === '}' && templates.length && !templates.at(-1)) {
      templates.pop();
      quoted('`', true);
    } else {
      if (templates.length && ch === '{') templates[templates.length - 1]++;
      if (templates.length && ch === '}') templates[templates.length - 1]--;
      identifier.lastIndex = regexLiteral.lastIndex = i;
      if (ch === '/' && (!out.length || regexPrefix.test(out.at(-1).value)) && regexLiteral.test(source)) {
        i = regexLiteral.lastIndex;
      } else if (identifier.test(source)) {
        token.value = source.slice(i, identifier.lastIndex);
        token.word = true;
        i = identifier.lastIndex;
      } else {
        i++;
      }
    }
    out.push(token);
  }
  return out;
}

function specifierAt(list, index) {
  const kind = list[index].value;
  const at = i => list[i]?.value;
  let i = index + 1;
  if (at(i) === '(') {
    if (kind === 'export' || ![')', ','].includes(at(i + 2))) return;
    return list[i + 1]?.literal;
  }
  if (kind === 'require') return;
  if (kind === 'import' && list[i]?.literal != null) return list[i].literal;
  // Walk only the import/export clause. A local export has no 'from' clause.
  if (at(i) === 'type' && !['from', ','].includes(at(i + 1))) i++;
  if (kind === 'import' && list[i]?.word) {
    i++;
    if (at(i) === ',') i++;
  }
  if (at(i) === '{') {
    while (i < list.length && !['}', ';'].includes(at(i))) i++;
    if (at(i++) !== '}') return;
  } else if (at(i) === '*') {
    i++;
    if (at(i) === 'as') i += 2;
  }
  if (at(i) === 'from') return list[i + 1]?.literal;
}

export function jsImports(lines) {
  const list = tokens(lines.join('\n'));
  const edges = [];
  for (let i = 0; i < list.length; i++) {
    const { value, line } = list[i];
    if (!['import', 'export', 'require'].includes(value) || list[i - 1]?.value === '.') continue;
    const specifier = specifierAt(list, i);
    if (specifier != null) edges.push({ specifier, line, raw: lines[line - 1].trim() });
  }
  return edges;
}

export function componentImports(content) {
  const imports = [];
  const source = content.replace(/<!--[\s\S]*?-->/g, s => s.replace(/[^\n]/g, ' '));
  for (const script of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const start = script.index + script[0].indexOf('>') + 1;
    const offset = source.slice(0, start).split('\n').length - 1;
    for (const edge of jsImports(script[1].split('\n'))) {
      imports.push({ ...edge, line: edge.line + offset });
    }
  }
  return imports;
}

export function isWebClient(file, content) {
  if (/(?:^|\/)(?:client|browser)\/|\.client\.[^/]+$/i.test(file)) return true;
  if (!content.includes('use client')) return false;
  const list = tokens(content);
  for (let i = 0; i < list.length && ['"', "'"].includes(list[i].value); i++) {
    const next = list[i + 1];
    if (next && next.value !== ';' && next.line === list[i].line) return false;
    if (list[i].literal === 'use client') return true;
    if (next?.value === ';') i++;
  }
  return false;
}
