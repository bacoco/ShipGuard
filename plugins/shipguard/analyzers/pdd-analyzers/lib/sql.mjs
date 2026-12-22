import { locator, finding, literal, hasSpace } from './position.mjs';

const identifier = /[A-Za-z0-9_]/;

export function analyze(text) {
  const at = locator(text);
  const findings = [], inventory = [], unclear = [];
  const n = text.length;
  const fail = (reason, index) => ({ status: 'invalid', reason: `sql lexer: ${reason} at line ${at(index).line}` });
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === '-' && text[i + 1] === '-') {
      const end = text.indexOf('\n', i) < 0 ? n : text.indexOf('\n', i);
      findings.push(finding(at, 'comment', i, end));
      i = end;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      let j = i + 2, depth = 1;
      while (j < n && depth) {
        if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; unclear.push(['nested block comment depends on the SQL dialect', i]); }
        else if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; }
        else j++;
      }
      if (depth) return fail('unterminated block comment', i);
      findings.push(finding(at, 'comment', i, j));
      i = j;
      continue;
    }
    if (c === "'") {
      const escaped = /[Ee]/.test(text[i - 1] ?? '') && !identifier.test(text[i - 2] ?? '');
      let j = i + 1, backslash = false;
      while (j < n) {
        if (escaped && text[j] === '\\') { j += 2; continue; }
        if (text[j] === '\\') backslash = true;
        if (text[j] === "'" && text[j + 1] === "'") { j += 2; continue; }
        if (text[j] === "'") break;
        j++;
      }
      if (j >= n) return fail('unterminated string', i);
      if (backslash) unclear.push(['backslash in a standard string depends on the SQL dialect', i]);
      if (hasSpace(text.slice(i + 1, j))) inventory.push(literal(at, i, j + 1));
      i = j + 1;
      continue;
    }
    if (c === '"' || c === '`') {
      let j = i + 1;
      while (j < n && !(text[j] === c && text[j + 1] !== c)) j += text[j] === c ? 2 : 1;
      if (j >= n) return fail('unterminated quoted identifier', i);
      i = j + 1;
      continue;
    }
    if (c === '$' && !identifier.test(text[i - 1] ?? '')) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 66));
      if (tag) {
        const end = text.indexOf(tag[0], i + tag[0].length);
        if (end < 0) return fail('unterminated dollar-quoted string', i);
        if (hasSpace(text.slice(i + tag[0].length, end))) inventory.push(literal(at, i, end + tag[0].length));
        i = end + tag[0].length;
        continue;
      }
    }
    if (c === '#') unclear.push(['# is a comment in some SQL dialects and an operator in others', i]);
    i++;
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  if (unclear.length) return { status: 'indeterminate', reason: `sql: ${unclear[0][0]} at line ${at(unclear[0][1]).line}`, findings, inventory };
  return { status: findings.length ? 'violations' : 'clean', findings, inventory };
}
