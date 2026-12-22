import { spawnSync } from 'node:child_process';
import { locator, finding, literal, hasSpace } from './position.mjs';

class Unclear extends Error {}
class Broken extends Error {}

const breaks = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>']);

export function analyze(text) {
  const at = locator(text);
  const findings = [], inventory = [], pending = [];
  const n = text.length;
  const unclear = (reason, index) => { throw new Unclear(`${reason} at line ${at(index).line}`); };
  const broken = (reason, index) => { throw new Broken(`${reason} at line ${at(index).line}`); };

  const heredocs = start => {
    let i = start;
    while (pending.length) {
      const { delimiter, strip, expand, opened } = pending.shift();
      let found = false;
      const body = i;
      while (i < n) {
        const end = text.indexOf('\n', i) < 0 ? n : text.indexOf('\n', i);
        const line = strip ? text.slice(i, end).replace(/^\t+/, '') : text.slice(i, end);
        i = Math.min(end + 1, n);
        if (line === delimiter) { found = true; break; }
      }
      const content = text.slice(body, i);
      if (expand && /\$\(|`/.test(content) && content.includes('#')) unclear('command substitution with # inside an expanding here-document', opened);
      if (!found && i >= n) break;
    }
    return i;
  };

  const single = (i, escapes) => {
    let j = i;
    while (j < n && text[j] !== "'") j += escapes && text[j] === '\\' ? 2 : 1;
    if (j >= n) broken('unterminated single quote', i);
    if (hasSpace(text.slice(i, j))) inventory.push(literal(at, i - 1, j + 1));
    return j + 1;
  };

  const double = i => {
    const start = i - 1;
    let j = i, words = false;
    while (j < n && text[j] !== '"') {
      if (text[j] === '\\') { j += 2; continue; }
      if (text[j] === '`') { j = command(j + 1, '`'); continue; }
      if (text[j] === '$') { j = dollar(j); continue; }
      if (/\s/.test(text[j])) words = true;
      j++;
    }
    if (j >= n) broken('unterminated double quote', i);
    if (words) inventory.push(literal(at, start, j + 1));
    return j + 1;
  };

  const parameter = i => {
    let j = i, depth = 1;
    while (j < n) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === "'") { j = single(j + 1, false); continue; }
      if (c === '"') { j = double(j + 1); continue; }
      if (c === '`') { j = command(j + 1, '`'); continue; }
      if (c === '$') { j = dollar(j); continue; }
      if (c === '{') depth++;
      if (c === '}' && --depth === 0) return j + 1;
      j++;
    }
    broken('unterminated parameter expansion', i);
  };

  const arithmetic = i => {
    let j = i, depth = 2;
    while (j < n) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '$') { j = dollar(j); continue; }
      if (c === '`') { j = command(j + 1, '`'); continue; }
      if (c === "'") { j = single(j + 1, false); continue; }
      if (c === '"') { j = double(j + 1); continue; }
      if (c === '#' && breaks.has(text[j - 1])) unclear('# at a word start inside (( ))', j);
      if (c === '(') depth++;
      if (c === ')' && --depth === 0) return j + 1;
      j++;
    }
    broken('unterminated arithmetic expansion', i);
  };

  const dollar = i => {
    const next = text[i + 1];
    if (next === '(' && text[i + 2] === '(') return arithmetic(i + 3);
    if (next === '(') return command(i + 2, ')');
    if (next === '{') return parameter(i + 2);
    if (next === "'") return single(i + 2, true);
    if (next === '"') return double(i + 2);
    return i + 1;
  };

  function command(i, terminator) {
    let wordStart = true, depth = 0, word = '';
    const nested = terminator !== null;
    while (i < n) {
      const c = text[i];
      if (c === terminator && terminator === '`') return i + 1;
      if (c === ')' && terminator === ')' && depth === 0) return i + 1;
      if (wordStart && c === '#') {
        const end = [text.indexOf('\n', i), terminator === '`' ? text.indexOf('`', i) : -1].filter(x => x >= 0);
        const stop = end.length ? Math.min(...end) : n;
        findings.push(finding(at, i === 0 && text.startsWith('#!') ? 'shebang' : 'comment', i, stop));
        i = stop;
        continue;
      }
      if (breaks.has(c)) {
        if (nested && word === 'case') unclear('case statement inside a nested command', i);
        word = '';
        wordStart = true;
        if (c === '\n') { i = heredocs(i + 1); continue; }
        if (c === '(' && text[i + 1] === '(') { i = arithmetic(i + 2); wordStart = false; continue; }
        if (c === '(') { depth++; i++; continue; }
        if (c === ')') { depth--; i++; continue; }
        if ((c === '<' || c === '>') && text[i + 1] === '(') { i = command(i + 2, ')'); wordStart = false; continue; }
        if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<') { i = heredoc(i + 2); continue; }
        if (c === '<' && text[i + 1] === '<') { i += 3; continue; }
        i++;
        continue;
      }
      if (c === '\\') { if (text[i + 1] !== '\n') wordStart = false; i += 2; continue; }
      wordStart = false;
      if (c === "'") { i = single(i + 1, false); word += '\0'; continue; }
      if (c === '"') { i = double(i + 1); word += '\0'; continue; }
      if (c === '`') { i = command(i + 1, '`'); word += '\0'; continue; }
      if (c === '$') { i = dollar(i); word += '\0'; continue; }
      word += c;
      i++;
    }
    if (terminator) broken(`unterminated ${terminator === '`' ? 'backquote' : 'command substitution'}`, i);
    return i;
  }

  function heredoc(i) {
    const opened = i - 2;
    let strip = false;
    if (text[i] === '-') { strip = true; i++; }
    while (text[i] === ' ' || text[i] === '\t') i++;
    let delimiter = '', expand = true;
    while (i < n && !breaks.has(text[i])) {
      const c = text[i];
      if (c === "'" || c === '"') {
        const end = text.indexOf(c, i + 1);
        if (end < 0) broken('unterminated here-document delimiter', i);
        delimiter += text.slice(i + 1, end);
        expand = false;
        i = end + 1;
      } else if (c === '\\') { delimiter += text[i + 1] ?? ''; expand = false; i += 2; }
      else { delimiter += c; i++; }
    }
    if (!delimiter) broken('missing here-document delimiter', opened);
    pending.push({ delimiter, strip, expand, opened });
    return i;
  }

  try {
    command(0, null);
  } catch (error) {
    if (error instanceof Unclear) return { status: 'indeterminate', reason: `shell: ${error.message}`, findings, inventory };
    if (error instanceof Broken) return { status: 'invalid', reason: `shell: ${error.message}` };
    throw error;
  }
  const check = spawnSync('bash', ['-n'], { input: text, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 10000 });
  if (check.error?.code === 'ENOENT') return { status: 'unavailable', reason: 'bash is not installed', findings, inventory };
  if (check.error) return { status: 'failed', reason: `bash -n: ${check.error.message}`, findings, inventory };
  if (check.status !== 0) return { status: 'invalid', reason: `bash -n: ${check.stderr.trim().split('\n')[0]}` };
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  return { status: findings.length ? 'violations' : 'clean', findings, inventory };
}
