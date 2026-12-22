import { spawnSync } from 'node:child_process';
import { locator, finding, literal, hasSpace, say } from './position.mjs';

class Unclear extends Error {}
class Broken extends Error {}

const breaks = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>']);
const separators = new Set([';', '&', '|', '(', ')', '\n']);
const prefixes = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', 'time', 'env', 'exec', 'command', 'builtin', 'sudo', 'doas', 'nice', 'nohup']);
const others = new Set(['ruby', 'perl', 'php', 'lua', 'luajit', 'Rscript', 'R', 'osascript', 'psql', 'sqlite3', 'mysql', 'deno', 'bun', 'tsx', 'ts-node', 'zsh', 'ksh', 'mksh', 'fish', 'pwsh', 'tclsh', 'expect']);
const extensionOf = { python: '.py', javascript: '.js', shell: '.sh' };
const readers = new Set(['cat', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'tr', 'cut', 'sort', 'uniq', 'head', 'tail', 'wc', 'tee', 'printf', 'echo', 'diff', 'cmp']);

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
  const redefined = /(^|[\s;&|(])(function[ \t]+:|:[ \t]*\(\s*\)|alias[ \t]+:=)/m.test(text) || /\$\{?_(?![A-Za-z0-9_])/.test(text);
  const unclear = (reason, index) => { throw new Unclear(say('at-line', { reason, line: at(index).line })); };
  const broken = (reason, index) => { throw new Broken(say('at-line', { reason, line: at(index).line })); };

  const settle = ({ content, lines, offsets, body, stop, expand, opened, consumer }) => {
    if (expand && /\$\(|`/.test(content) && content.includes('#')) unclear(say('heredoc-substitution'), opened);
    if (consumer.unknown) unclear(say('heredoc-unknown'), opened);
    const languages = [...new Set(consumer.commands.map(runner).filter(Boolean))];
    const passed = consumer.args.find(item => runner(item.word) && !readers.has(item.stage.slice(item.stage.lastIndexOf('/') + 1)));
    if (passed) unclear(say('heredoc-argument', { command: passed.stage, interpreter: passed.word }), opened);
    if (languages.length > 1 || languages.some(language => !extensionOf[language])) unclear(say('heredoc-other', { interpreters: languages.join(', ') }), opened);
    if (languages.length && expand && /[$`\\]/.test(content)) unclear(say('heredoc-expanded', { interpreter: languages[0] }), opened);
    if (languages.length) regions.push({ language: languages[0], extension: extensionOf[languages[0]], text: lines.length ? `${lines.join('\n')}\n` : '', line: at(body).line, offsets });
    else if (!redefined && !consumer.redirect && consumer.words.length === 1 && consumer.words[0] === ':' && hasSpace(content) && !(expand && /[$`]/.test(content))) findings.push(finding(at, 'inert-string', opened, stop));
    else if (hasSpace(content)) inventory.push(literal(at, body, stop));
  };

  const heredocs = (start, waiting) => {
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
      waiting.push({ content: text.slice(body, stop), lines, offsets, body, stop, expand, opened, consumer });
      if (!found && i >= n) break;
    }
    return i;
  };

  const single = (i, escapes) => {
    let j = i;
    while (j < n && text[j] !== "'") j += escapes && text[j] === '\\' ? 2 : 1;
    if (j >= n) broken(say('unterminated-single'), i);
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
    if (j >= n) broken(say('unterminated-double'), i);
    if (words) inventory.push(literal(at, start, j + 1));
    return j + 1;
  };

  const parameter = (i, quoted) => {
    let j = i, depth = 1;
    while (j < n) {
      const c = text[j];
      if (c === '\\') { j += 2; continue; }
      if (c === "'" && quoted) unclear(say('parameter-quote'), j);
      if (c === "'") { j = single(j + 1, false); continue; }
      if (c === '"') { j = double(j + 1); continue; }
      if (c === '`') { j = command(j + 1, '`'); continue; }
      if (c === '$') { j = dollar(j, quoted); continue; }
      if (c === '{') depth++;
      if (c === '}' && --depth === 0) return j + 1;
      j++;
    }
    broken(say('unterminated-parameter'), i);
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
      if (c === '#' && breaks.has(text[j - 1])) unclear(say('arithmetic-hash'), j);
      if (c === '(') depth++;
      if (c === ')' && --depth === 0) return j + 1;
      j++;
    }
    broken(say('unterminated-arithmetic'), i);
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
    let wordStart = true, depth = 0, word = '', fresh = true, target = false, piped = false;
    let consumer = { words: [], commands: [], args: [], unknown: false, redirect: false };
    let stage = '';
    let colon = null, dynamic = false, begin = -1;
    const waiting = [];
    const nested = terminator !== null;
    const finish = () => {
      if (colon && colon.literal && colon.text >= 0 && !redefined) {
        inventory.splice(colon.mark);
        findings.push(finding(at, 'inert-string', colon.text, colon.end));
      }
      colon = null;
    };
    const close = () => {
      if (!word) return;
      if (target) {
        target = false;
        if (colon) colon.literal = false;
      } else {
        if (!word.includes('\0')) consumer.words.push(word);
        if (!fresh && !word.includes('\0')) consumer.args.push({ word, stage });
        if (fresh && !prefixes.has(word) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
          fresh = false;
          stage = word;
          if (!word.includes('\0')) consumer.commands.push(word);
          if (word.includes('\0')) consumer.unknown = true;
          if (word === ':') colon = { literal: true, text: -1, end: i, mark: inventory.length };
        } else if (colon) {
          if (dynamic) colon.literal = false;
          if (colon.text < 0) colon.text = begin;
          colon.end = i;
        }
      }
      piped = false;
      word = '';
      dynamic = false;
    };
    while (i < n) {
      const c = text[i];
      if ((c === terminator && terminator === '`') || (c === ')' && terminator === ')' && depth === 0)) {
        close();
        finish();
        waiting.splice(0).forEach(settle);
        return i + 1;
      }
      if (wordStart && c === '#') {
        const end = [text.indexOf('\n', i), terminator === '`' ? text.indexOf('`', i) : -1].filter(x => x >= 0);
        const stop = end.length ? Math.min(...end) : n;
        findings.push(finding(at, i === 0 && text.startsWith('#!') ? 'shebang' : 'comment', i, stop));
        i = stop;
        continue;
      }
      if (breaks.has(c)) {
        if (nested && word === 'case') unclear(say('nested-case'), i);
        close();
        wordStart = true;
        if (separators.has(c)) { fresh = true; finish(); }
        if (c === '|') piped = text[i + 1] !== '|' && text[i - 1] !== '|';
        if (c === ';' || (c === '&' && text[i - 1] !== '|')) piped = false;
        if ((c === '<' || c === '>') && !(c === '<' && text[i + 1] === '<' && text[i + 2] !== '<')) { target = true; consumer.redirect = true; }
        if (c === '\n') {
          for (const item of pending) item.consumer ??= consumer;
          i = heredocs(i + 1, waiting);
          if (!piped) {
            waiting.splice(0).forEach(settle);
            consumer = { words: [], commands: [], args: [], unknown: false, redirect: false };
          }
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
      if (wordStart && !(c === '\\' && text[i + 1] === '\n')) begin = i;
      if (c === '\\') {
        if (text[i + 1] !== '\n') { wordStart = false; word += text[i + 1] ?? ''; }
        i += 2;
        continue;
      }
      wordStart = false;
      if (c === "'") { i = single(i + 1, false); word += '\0'; continue; }
      if (c === '"') {
        const start = i;
        i = double(i + 1);
        if (/[$`\\]/.test(text.slice(start + 1, i - 1))) dynamic = true;
        word += '\0';
        continue;
      }
      if (c === '`') { i = command(i + 1, '`'); word += '\0'; dynamic = true; continue; }
      if (c === '$') { i = dollar(i); word += '\0'; dynamic = true; continue; }
      word += c;
      i++;
    }
    if (terminator) broken(say(terminator === '`' ? 'unterminated-backquote' : 'unterminated-substitution'), i);
    close();
    finish();
    for (const item of pending) item.consumer ??= consumer;
    if (pending.length) heredocs(n, waiting);
    waiting.splice(0).forEach(settle);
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
        if (end < 0) broken(say('unterminated-delimiter'), i);
        delimiter += text.slice(i + 1, end);
        expand = false;
        i = end + 1;
      } else if (c === '\\') { delimiter += text[i + 1] ?? ''; expand = false; i += 2; }
      else { delimiter += c; i++; }
    }
    if (!delimiter) broken(say('missing-delimiter'), opened);
    pending.push({ delimiter, strip, expand, opened });
    return i;
  }

  try {
    command(0, null);
  } catch (error) {
    if (error instanceof Unclear) return { status: 'indeterminate', reason: say('shell-reason', { reason: error.message }), findings, inventory };
    if (error instanceof Broken) return { status: 'invalid', reason: say('shell-reason', { reason: error.message }) };
    throw error;
  }
  const check = spawnSync('bash', ['-n'], { input: text, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 10000 });
  if (check.error?.code === 'ENOENT') return { status: 'unavailable', reason: say('bash-missing'), findings, inventory };
  if (check.error) return { status: 'failed', reason: say('bash-reason', { error: check.error.message }), findings, inventory };
  if (check.status !== 0) return { status: 'invalid', reason: say('bash-reason', { error: check.stderr.trim().split('\n')[0] }) };
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  return { status: findings.length ? 'violations' : 'clean', findings, inventory, regions };
}
