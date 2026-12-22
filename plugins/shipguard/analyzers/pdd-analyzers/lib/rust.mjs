import { locator, finding, literal, hasSpace, say } from './position.mjs';

const identifierStart = /[\p{XID_Start}_]/u;
const identifierPart = /[\p{XID_Continue}]/u;

export function analyze(text) {
  const at = locator(text);
  const findings = [], inventory = [], tokens = [];
  const n = text.length;
  let i = 0;
  const fail = (reason, index) => ({ status: 'invalid', reason: say('rust-reason', { reason, line: at(index).line }) });
  if (text.startsWith('#!') && !text.slice(2).trimStart().startsWith('[')) {
    const end = text.indexOf('\n') < 0 ? n : text.indexOf('\n');
    findings.push(finding(at, 'shebang', 0, end));
    i = end;
  }
  const quoted = (start, open) => {
    let j = open + 1;
    while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
    if (j >= n) return -1;
    if (hasSpace(text.slice(open + 1, j))) inventory.push(literal(at, start, j + 1));
    tokens.push({ type: 'string', start, end: j + 1, text: hasSpace(text.slice(open + 1, j)) });
    return j + 1;
  };
  const raw = (start, hashStart) => {
    let j = hashStart, hashes = 0;
    while (text[j] === '#') { hashes++; j++; }
    if (text[j] !== '"') return -1;
    const close = '"' + '#'.repeat(hashes);
    const end = text.indexOf(close, j + 1);
    if (end < 0) return -1;
    if (hasSpace(text.slice(j + 1, end))) inventory.push(literal(at, start, end + close.length));
    tokens.push({ type: 'string', start, end: end + close.length, text: hasSpace(text.slice(j + 1, end)) });
    return end + close.length;
  };
  while (i < n) {
    const c = text[i];
    if (/\s/u.test(c)) { i++; continue; }
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i) < 0 ? n : text.indexOf('\n', i);
      findings.push(finding(at, 'comment', i, end));
      i = end;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      let j = i + 2, depth = 1;
      while (j < n && depth) {
        if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; }
        else if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; }
        else j++;
      }
      if (depth) return fail(say('unterminated-block-comment'), i);
      findings.push(finding(at, 'comment', i, j));
      i = j;
      continue;
    }
    if (c === '"') {
      const end = quoted(i, i);
      if (end < 0) return fail(say('unterminated-string'), i);
      i = end;
      continue;
    }
    if (c === "'") {
      let j;
      if (text[i + 1] === '\\') {
        j = i + 2;
        while (j < n && text[j] !== "'") j += text[j] === '\\' ? 2 : 1;
        if (j >= n) return fail(say('unterminated-character'), i);
        i = j + 1;
        continue;
      }
      const next = String.fromCodePoint(text.codePointAt(i + 1) ?? 0);
      if (i + 1 < n && text[i + 1 + next.length] === "'") { i += 2 + next.length; continue; }
      j = i + 1;
      while (j < n && identifierPart.test(text[j])) j++;
      tokens.push({ type: 'lifetime', value: text.slice(i, j), start: i });
      i = j;
      continue;
    }
    if (identifierStart.test(c) || /\p{L}/u.test(String.fromCodePoint(text.codePointAt(i)))) {
      let j = i;
      while (j < n && (identifierPart.test(text[j]) || /\p{L}/u.test(String.fromCodePoint(text.codePointAt(j))))) j += String.fromCodePoint(text.codePointAt(j)).length;
      const word = text.slice(i, j);
      if (['r', 'br', 'cr'].includes(word) && (text[j] === '"' || (text[j] === '#' && (text[j + 1] === '#' || text[j + 1] === '"')))) {
        const end = raw(i, j);
        if (end < 0) return fail(say('unterminated-raw-string'), i);
        i = end;
        continue;
      }
      if (word === 'r' && text[j] === '#' && identifierStart.test(text[j + 1] ?? '')) {
        let k = j + 1;
        while (k < n && identifierPart.test(text[k])) k++;
        tokens.push({ type: 'ident', value: text.slice(j + 1, k), start: i });
        i = k;
        continue;
      }
      if ((word === 'b' || word === 'c') && text[j] === '"') {
        const end = quoted(i, j);
        if (end < 0) return fail(say('unterminated-string'), i);
        i = end;
        continue;
      }
      if (word === 'b' && text[j] === "'") {
        let k = j + 1;
        while (k < n && text[k] !== "'") k += text[k] === '\\' ? 2 : 1;
        if (k >= n) return fail(say('unterminated-byte'), i);
        i = k + 1;
        continue;
      }
      tokens.push({ type: 'ident', value: word, start: i });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && (/[0-9A-Za-z_]/.test(text[j]) || (text[j] === '.' && /[0-9]/.test(text[j + 1] ?? '')))) j++;
      i = j;
      continue;
    }
    tokens.push({ type: 'punct', value: c, start: i });
    i++;
  }
  const pairs = { ')': '(', ']': '[', '}': '{' }, open = [];
  for (const token of tokens) {
    if (token.type !== 'punct') continue;
    if ('([{'.includes(token.value)) open.push(token);
    else if (pairs[token.value] && open.pop()?.value !== pairs[token.value]) return fail(say('unbalanced-delimiters'), token.start);
  }
  if (open.length) return fail(say('unbalanced-delimiters'), open[0].start);
  for (let t = 0; t < tokens.length; t++) {
    if (tokens[t].value !== '#') continue;
    let k = t + 1;
    if (tokens[k]?.value === '!') k++;
    if (tokens[k]?.value !== '[') continue;
    let level = 0;
    for (let m = k; m < tokens.length; m++) {
      if (tokens[m].value === '[') level++;
      if (tokens[m].value === ']' && --level === 0) break;
      if (tokens[m].type === 'ident' && tokens[m].value === 'doc' && (m === k + 1 || ['=', '('].includes(tokens[m + 1]?.value))) {
        findings.push(finding(at, 'doc-reinjection', tokens[t].start, tokens[m].start + 3));
        break;
      }
    }
  }
  const enclosing = [];
  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t];
    if (token.type === 'punct' && '([{'.includes(token.value)) {
      const macro = (tokens[t - 1]?.value === '!' && tokens[t - 2]?.type === 'ident') || (tokens[t - 1]?.type === 'ident' && tokens[t - 2]?.value === '!' && tokens[t - 3]?.value === 'macro_rules');
      enclosing.push(macro ? 'input' : enclosing.some(Boolean) ? 'nested' : false);
      continue;
    }
    if (token.type === 'punct' && ')]}'.includes(token.value)) { enclosing.pop(); continue; }
    if (token.type !== 'string' || !token.text || !enclosing.length || enclosing.at(-1) === 'input' || !['{', ';', '}'].includes(tokens[t - 1]?.value) || tokens[t + 1]?.value !== ';') continue;
    if (enclosing.at(-1) === 'nested') return { status: 'indeterminate', reason: say('rust-macro-group', { line: at(token.start).line }), findings: [], inventory };
    findings.push(finding(at, 'inert-string', token.start, token.end));
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  return { status: findings.length ? 'violations' : 'clean', findings, inventory };
}
