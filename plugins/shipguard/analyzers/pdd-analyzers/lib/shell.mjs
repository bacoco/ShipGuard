import { spawnSync } from 'node:child_process';
import { locator, finding, literal, hasSpace } from './position.mjs';

class Unclear extends Error {}
class Broken extends Error {}

const breaks = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>']);
const separators = new Set([';', '&', '|', '(', ')', '\n']);
const prefixes = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', 'time', 'env', 'exec', 'command', 'builtin', 'sudo', 'doas', 'nice', 'nohup']);
const others = new Set(['ruby', 'perl', 'php', 'lua', 'luajit', 'Rscript', 'R', 'osascript', 'psql', 'sqlite3', 'mysql', 'deno', 'bun', 'tsx', 'ts-node', 'zsh', 'ksh', 'mksh', 'fish', 'pwsh', 'tclsh', 'expect']);
const extensionOf = { python: '.py', javascript: '.js', shell: '.sh' };

function runner(word) {
  const name = word.slice(word.lastIndexOf('/') + 1);
  if (/^(python|pypy)[0-9.]*$/.test(name)) return 'python';
  if (name === 'node' || name === 'nodejs') return 'javascript';
  if (['bash', 'sh', 'dash', 'source', '.', 'eval'].includes(name)) return 'shell';
  return others.has(name) ? name : null;
}

export function analyze(text) {
  const at = locator(text);
  const findings = [], inventory = [], pending = [], regions = [];
  const n = text.length;
  const unclear = (reason, index) => { throw new Unclear(`${reason} at line ${at(index).line}`); };
  const broken = (reason, index) => { throw new Broken(`${reason} at line ${at(index).line}`); };

  const heredocs = start => {
    let i = start;
    while (pending.length) {
      const { delimiter, strip, expand, opened, consumer } = pending.shift();
      let found = false, stop = n;
      const body = i, lines = [], offsets = [];
      while (i < n) {
        const end = text.indexOf('\n', i) < 0 ? n : text.indexOf('\n', i);
        const raw = text.slice(i, end);
        const line = strip ? raw.replace(/^\t+/, '') : raw;
        if (line === delimiter) { found = true; stop = i; i = Math.min(end + 1, n); break; }
        lines.push(line);
        offsets.push(raw.length - line.length);
        i = Math.min(end + 1, n);
      }
      const content = text.slice(body, stop);
      if (expand && /\$\(|`/.test(content) && content.includes('#')) unclear('command substitution with # inside an expanding here-document', opened);
      if (consumer.unknown) unclear('here-document whose command is not a literal word', opened);
      const languages = [...new Set(consumer.words.map(runner).filter(Boolean))];
      if (languages.length > 1 || languages.some(language => !extensionOf[language])) unclear(`here-document passed to ${languages.join(', ')}, whose code is not covered`, opened);
      if (languages.length && expand && /[$`\\]/.test(content)) unclear(`here-document expanded before reaching ${languages[0]}`, opened);
      if (languages.length) regions.push({ language: languages[0], extension: extensionOf[languages[0]], text: lines.length ? `${lines.join('\n')}\n` : '', line: at(body).line, offsets });
      else if (hasSpace(content)) inventory.push(literal(at, body, stop));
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
      if (text[j] === '$') { j = dollar(j, true); continue; }
      if (/\s/.test(text[j])) words = true;
      j++;
    }
    if (j >= n) broken('unterminated double quote', i);
    if (words) inventory.push(literal(at, start, j + 1));
    return j + 1;
  };

  const parameter = (i, quoted) => {
    let j = i, depth = 1;
    while (j < n) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === "'" && quoted) unclear("single quote inside a double-quoted parameter expansion depends on the bash version", j);
      if (c === "'") { j = single(j + 1, false); continue; }
      if (c === '"') { j = double(j + 1); continue; }
      if (c === '`') { j = command(j + 1, '`'); continue; }
      if (c === '$') { j = dollar(j, quoted); continue; }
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

  const dollar = (i, quoted = false) => {
    const next = text[i + 1];
    if (next === '(' && text[i + 2] === '(') return arithmetic(i + 3);
    if (next === '(') return command(i + 2, ')');
    if (next === '{') return parameter(i + 2, quoted);
    if (next === "'" && !quoted) return single(i + 2, true);
    if (next === '"' && !quoted) return double(i + 2);
    return i + 1;
  };

  function command(i, terminator) {
    let wordStart = true, depth = 0, word = '', fresh = true, target = false;
    let consumer = { words: [], unknown: false };
    const nested = terminator !== null;
    const close = () => {
      if (!word) return;
      if (target) target = false;
      else {
        if (!word.includes('\0')) consumer.words.push(word);
        if (fresh && !prefixes.has(word) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
          fresh = false;
          if (word.includes('\0')) consumer.unknown = true;
        }
      }
      word = '';
    };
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
        close();
        wordStart = true;
        if (separators.has(c)) fresh = true;
        if (c === '<' || c === '>') target = true;
        if (c === '\n') {
          for (const item of pending) item.consumer ??= consumer;
          consumer = { words: [], unknown: false };
          i = heredocs(i + 1);
          continue;
        }
        if (c === '(' && text[i + 1] === '(') { i = arithmetic(i + 2); wordStart = false; continue; }
        if (c === '(') { depth++; i++; continue; }
        if (c === ')') { depth--; i++; continue; }
        if ((c === '<' || c === '>') && text[i + 1] === '(') { i = command(i + 2, ')'); wordStart = false; continue; }
        if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<') { target = false; i = heredoc(i + 2); continue; }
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
    close();
    for (const item of pending) item.consumer ??= consumer;
    if (pending.length) heredocs(n);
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
  return { status: findings.length ? 'violations' : 'clean', findings, inventory, regions };
}
