// Remove comments and quoted examples without moving the import's source line.
// Kotlin and Swift allow nested comments. Java uses the first closing delimiter.
export function maskExamples(source, ext) {
  let result = '';
  for (let i = 0; i < source.length;) {
    if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i);
      if (end < 0) break;
      i = end;
    } else if (source.startsWith('/*', i)) {
      result += ' ';
      let depth = 1;
      i += 2;
      while (depth && i < source.length) {
        if (source.startsWith('*/', i)) { depth--; i += 2; }
        else if (ext !== '.java' && source.startsWith('/*', i)) { depth++; i += 2; }
        else if (source[i++] === '\n') result += '\n';
      }
    } else if (source[i] === '"' || (source[i] === "'" && ext !== '.swift')) {
      const delimiter = source.startsWith('"""', i) ? '"""' : source[i];
      i += delimiter.length;
      result += ' ';
      while (i < source.length && !source.startsWith(delimiter, i)) {
        if (source[i] === '\\' && i + 1 < source.length) i++;
        if (source[i++] === '\n') result += '\n';
      }
      i += delimiter.length;
    } else result += source[i++];
  }
  return result;
}

export function nativeImports(lines, ext) {
  const code = maskExamples(lines.join('\n'), ext);
  const statement = ext === '.swift'
    ? /\bimport\s+(?:(?:typealias|struct|class|enum|protocol|let|var|func|actor|operator)\s+)?([\p{L}_][\p{L}\p{N}_]*)/gu
    : /(?:^|;)[ \t]*import\s+(?:static\s+)?([\p{L}_$\x60][\p{L}\p{N}_$\x60]*(?:\s*\.\s*(?:[\p{L}\p{N}_$\x60]+|\*))*)/gmu;
  const result = [];
  let position = 0;
  let line = 1;
  for (const match of code.matchAll(statement)) {
    while (position < match.index) if (code[position++] === '\n') line++;
    const specifier = match[1].replace(/[\s\x60]/g, '');
    result.push({ specifier, line, raw: lines[line - 1].trim() });
  }
  return result;
}
