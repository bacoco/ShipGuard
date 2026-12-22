import { locator, finding, literal, hasSpace, say } from './position.mjs';

const identifier = /[A-Za-z0-9_]/;
const bodies = { SQL: ['sql', '.sql'], PLPGSQL: ['sql', '.sql'], PLPYTHON3U: ['python', '.py'], PLPYTHONU: ['python', '.py'], PLV8: ['javascript', '.js'] };

export function analyze(text) {
  const at = locator(text);
  const findings = [], inventory = [], unclear = [], regions = [], words = [], pending = [];
  const n = text.length;
  let statement = 0, last = null;
  const opened = [];
  const opens = () => {
    if (last === 'AS' || last === 'DO') return last;
    const current = words.filter(item => item.statement === statement);
    return current.length === 3 && !current[0].quoted && current[0].word === 'DO' && !current[1].quoted && current[1].word === 'LANGUAGE' ? 'DO' : null;
  };
  const fail = (reason, index) => ({ status: 'invalid', reason: say('sql-reason', { reason, line: at(index).line }) });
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
        if (text[j] === '/' && text[j + 1] === '*') { depth++; j += 2; unclear.push([say('sql-nested'), i]); }
        else if (text[j] === '*' && text[j + 1] === '/') { depth--; j += 2; }
        else j++;
      }
      if (depth) return fail(say('unterminated-block-comment'), i);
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
      if (j >= n) return fail(say('unterminated-string'), i);
      if (backslash) unclear.push([say('sql-backslash'), i]);
      if (opens()) pending.push({ start: i, statement, kind: opens(), quoted: true });
      if (hasSpace(text.slice(i + 1, j))) inventory.push(literal(at, i, j + 1));
      last = null;
      i = j + 1;
      continue;
    }
    if (c === '"' || c === '`') {
      let j = i + 1;
      while (j < n && !(text[j] === c && text[j + 1] !== c)) j += text[j] === c ? 2 : 1;
      if (j >= n) return fail(say('sql-unterminated-quoted'), i);
      const name = text.slice(i + 1, j);
      words.push({ word: name === name.toLowerCase() ? name.toUpperCase() : name, statement, quoted: true });
      last = null;
      i = j + 1;
      continue;
    }
    if (c === '$' && !identifier.test(text[i - 1] ?? '')) {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 66));
      if (tag) {
        const end = text.indexOf(tag[0], i + tag[0].length);
        if (end < 0) return fail(say('sql-unterminated-dollar'), i);
        if (opens()) pending.push({ start: i + tag[0].length, end, statement, kind: opens() });
        else if (hasSpace(text.slice(i + tag[0].length, end))) inventory.push(literal(at, i, end + tag[0].length));
        last = null;
        i = end + tag[0].length;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && identifier.test(text[j])) j++;
      last = text.slice(i, j).toUpperCase();
      words.push({ word: last, statement });
      i = j;
      continue;
    }
    if (c === '#') unclear.push([say('sql-hash'), i]);
    if (c === '(') opened.push(i);
    if (c === ')' && opened.pop() === undefined) return fail(say('unbalanced-parentheses'), i);
    if (c === ';') statement++;
    if (!/\s/.test(c)) last = null;
    i++;
  }
  if (opened.length) return fail(say('unbalanced-parentheses'), opened[0]);
  for (const body of pending) {
    const routine = body.kind === 'DO' || words.some(item => item.statement === body.statement && !item.quoted && (item.word === 'FUNCTION' || item.word === 'PROCEDURE'));
    if (body.quoted) {
      if (routine) unclear.push([say('sql-quoted-body'), body.start]);
      continue;
    }
    const index = words.findIndex(item => item.statement === body.statement && item.word === 'LANGUAGE' && !item.quoted);
    const declared = index >= 0 && words[index + 1]?.statement === body.statement ? words[index + 1].word : body.kind === 'DO' ? 'PLPGSQL' : null;
    if (!declared) unclear.push([say('sql-no-language'), body.start]);
    else if (!bodies[declared]) unclear.push([say('sql-language', { language: declared.toLowerCase() }), body.start]);
    else {
      const head = at(body.start);
      const piece = text.slice(body.start, body.end);
      regions.push({ language: bodies[declared][0], extension: bodies[declared][1], text: piece, line: head.line, offsets: piece.split('\n').map((_, k) => (k ? 0 : head.column - 1)) });
    }
  }
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  if (unclear.length) return { status: 'indeterminate', reason: say('sql-unclear', { reason: unclear[0][0], line: at(unclear[0][1]).line }), findings, inventory };
  return { status: findings.length ? 'violations' : 'clean', findings, inventory, regions };
}
