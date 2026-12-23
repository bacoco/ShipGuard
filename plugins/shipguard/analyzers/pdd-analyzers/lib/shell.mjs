import { spawnSync } from 'node:child_process';
import { locator, finding, literal, hasSpace, say } from './position.mjs';
import { lastArgument } from './last.mjs';

class Unclear extends Error {}
class Broken extends Error {}

const breaks = new Set([' ', '\t', '\n', ';', '&', '|', '(', ')', '<', '>']);
const separators = new Set([';', '&', '|', '(', ')', '\n']);
export const keywords = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', '!', '{', 'time']);
const blocks = new Set(['if', 'while', 'until', 'for', 'select', 'case', '{']);
const branches = new Set(['then', 'elif', 'else', 'do']);
const closers = { fi: ['if'], done: ['while', 'until', 'for', 'select'], esac: ['case'], '}': ['{'] };
export const others = new Set(['ruby', 'perl', 'php', 'lua', 'luajit', 'Rscript', 'R', 'osascript', 'psql', 'sqlite3', 'mysql', 'deno', 'bun', 'tsx', 'ts-node', 'zsh', 'ksh', 'mksh', 'fish', 'pwsh', 'tclsh', 'expect']);
export const extensionOf = { python: '.py', javascript: '.js', shell: '.sh' };
const passing = new Set(['tee']);
const transforming = new Set(['grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'tr', 'cut', 'sort', 'uniq', 'head', 'tail', 'wc', 'base64', 'rev', 'fold', 'nl', 'expand', 'unexpand', 'iconv']);
const ignoring = new Set([':', 'true', 'false', 'echo', 'printf']);
const wrappers = new Set(['env', 'exec', 'command', 'builtin', 'nohup', 'sudo', 'doas', 'nice']);
const integerNames = new Set(['OPTIND', 'HISTCMD', 'RANDOM', 'SRANDOM', 'SECONDS', 'LINENO', 'BASHPID']);
const readChanges = [
  /\0/,
  /(^|[\s;&|({])(function\s+(read|command|builtin)\b|(read|command|builtin)\s*\(\s*\))/m,
  /(^|[;&|({])[ \t]*((if|then|elif|else|do|while|until|!|time|command|builtin|\w+=\S*)[ \t]+)*enable\s|BASH_ALIASES/m,
  /(?<![\w./-])enable([ \t]+-\w*[nfd$`{]|[,}])/,
  /(?<![\w./-])alias\s+[^=\s]*[$`{]/,
  /(?<![\w./-])(declare|typeset|local)[ \t]+([-+]\w*[ \t]+)*([$`{]|-\w*([in]|[$`{]))/,
  /(?<![\w./-])(declare|typeset)(?![\w./-]|[ \t]+[-+\w])/,
  /\{local,/,
];
const redirection = /(?:(?<=\s)\d+|&)?[<>]+[&|]?[ \t]*[^\s;&|<>()]*/g;
const readAlias = [/(?<![\w./-])alias\s/, /(^|\s)((read|command|builtin)=|[^=\s$`{]*[$`{][^=\s]*=)/m];
const escape = /\\(?:x([0-9A-Fa-f]{1,2})|u([0-9A-Fa-f]{1,4})|U([0-9A-Fa-f]{1,8})|([0-7]{1,3}))/g;
const unescape = (all, x, u, long, octal) => {
  const code = octal ? parseInt(octal, 8) : parseInt(x ?? u ?? long, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
};
const standardInput = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0']);

export const base = value => value.slice(value.lastIndexOf('/') + 1);

function inputPath(word) {
  if (word === '-') return 'input';
  const parts = [];
  for (const part of word.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' && parts.length > 0 && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  const path = `${word.startsWith('/') ? '/' : ''}${parts.join('/')}`;
  if (path !== '-' && standardInput.has(path)) return 'input';
  if (path === '/dev/null') return 'file';
  if (parts.some(part => ['dev', 'proc', 'fd', 'stdin', '..'].includes(part))) return 'unknown';
  return 'file';
}

export function language(name) {
  if (/^(python|pypy)[0-9.]*$/.test(name)) return 'python';
  if (name === 'node' || name === 'nodejs') return 'javascript';
  if (['bash', 'sh', 'dash'].includes(name)) return 'shell';
  return null;
}

const loaders = /^(BASH_ENV|PS4|NODE_OPTIONS|PYTHONSTARTUP|PYTHONINSPECT|PYTHONBREAKPOINT)\+?=/;

export function resolve(words) {
  let k = 0, external = false;
  while (k < words.length && (words[k].assignment || (words[k].literal && (keywords.has(words[k].value) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[k].value))))) k++;
  while (k < words.length && words[k].literal && wrappers.has(words[k].value)) {
    const wrapper = words[k].value;
    external ||= wrapper !== 'command' && wrapper !== 'builtin';
    k++;
    while (k < words.length && wrapper === 'env' && ((words[k].assignment && !words[k].splits) || (words[k].literal && (['-i', '-', '--', '--ignore-environment'].includes(words[k].value) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[k].value))))) k++;
    if (k < words.length && (!words[k].literal || /^[-+]/.test(words[k].value))) return { unresolved: wrapper };
  }
  if (k >= words.length) return { name: null, args: [] };
  if (!words[k].literal) return { unresolved: 'dynamic' };
  return { name: base(words[k].value), args: words.slice(k + 1), builtin: !external && !words[k].value.includes('/') };
}

const pythonFlags = new Set([...'bBdEhiIOPqsSuvVxR']);
const shellFlags = new Set([...'abefhkmnptuvxBCEHPTilrD']);
const nodeValued = /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--input-type|--env-file|--title|--test-name-pattern|--test-skip-pattern|--test-reporter|--test-reporter-destination)$/;
const nodeFlags = /^(-i|--interactive|--no-warnings|--no-deprecation|--trace-warnings|--trace-deprecation|--enable-source-maps|--preserve-symlinks|--abort-on-uncaught-exception|--expose-gc|--test|--watch|--experimental-[a-z-]+|--no-experimental-[a-z-]+)$/;

const nodeProgram = /^--?(e|p|pe|ep|eval|print)(=|$)/;
const runsInput = /\b(exec\w*|eval|compile|runpy|source|Function|vm|system|popen|Popen|subprocess|spawn\w*|child_process|pty|interact)\b|\$\(\s*cat\b|(^|[;&|(\s])\.\s|\bimport\s*\(|\brequire\s*\(/;
const simpleProgram = /^[ \t]*[\w./=+:@%,-]+([ \t]+[\w./=+:@%,-]+)*[ \t]*$/;

function shellProgram(text, name) {
  if (text === null || text === undefined) return { role: 'unknown', reason: name };
  if (simpleProgram.test(text)) {
    const command = resolve(text.trim().split(/\s+/).map(value => ({ value, literal: true })));
    if (command.unresolved) return { role: 'unknown', reason: `${name} -c ${command.unresolved}` };
    return command.name ? stdin(command.name, command.args) : { role: 'data' };
  }
  const runners = (text.match(/[\w./-]+/g) ?? []).map(base).filter(word => language(word) || others.has(word) || ['eval', 'source', 'exec', '.'].includes(word));
  return runners.length || runsInput.test(text) ? { role: 'unknown', reason: `${name} with a program that may run its input` } : { role: 'data' };
}

function interpreter(kind, name, args, locating = false) {
  const words = args.map(item => (item.literal ? item.value : null));
  const unknown = { role: 'unknown', reason: name };
  const program = text => (text === null || text === undefined || runsInput.test(text) ? { role: 'unknown', reason: `${name} with a program that may run its input` } : { role: 'data' });
  const code = { role: 'code', language: kind };
  let k = 0, fromArgument = false, fromInput = false;
  while (k < words.length) {
    const word = words[k];
    if (word === null) return unknown;
    if (locating && fromArgument && word !== '-' && !/^[-+]./.test(word)) break;
    if (word === '--') { k++; break; }
    if (word === '-' && kind === 'shell') { k++; break; }
    if (word === '-' || !/^[-+]./.test(word)) break;
    if (kind === 'shell') {
      if (word.startsWith('--')) {
        if (/^--(rcfile|init-file)$/.test(word)) { k += 2; continue; }
        if (/^--(norc|noprofile|posix|login|restricted|verbose|noediting)$/.test(word)) { k++; continue; }
        return unknown;
      }
      const letters = [...word.slice(1)];
      for (const [index, letter] of letters.entries()) {
        if (letter === 'c' && word[0] === '-') fromArgument = true;
        else if (letter === 's' && word[0] === '-') fromInput = true;
        else if ((letter === 'o' || letter === 'O') && index === letters.length - 1) k++;
        else if (!shellFlags.has(letter)) return unknown;
      }
      k++;
      continue;
    }
    if (kind === 'python') {
      if (word === '--check-hash-based-pycs') { k += 2; continue; }
      if (word.startsWith('--') || word[0] === '+') return unknown;
      const letters = [...word.slice(1)];
      for (const [index, letter] of letters.entries()) {
        if (letter === 'm') return unknown;
        if (letter === 'c' && locating) return index + 1 < letters.length ? { role: 'program', index: k, from: index + 2 } : { role: 'program', index: k + 1, from: 0 };
        if (letter === 'c') return program(index + 1 < letters.length ? letters.slice(index + 1).join('') : words[k + 1]);
        if (letter === 'W' || letter === 'X') { if (index === letters.length - 1) k++; break; }
        if (!pythonFlags.has(letter)) return unknown;
      }
      k++;
      continue;
    }
    if (/^(-p|--print)$/.test(word) && words[k + 1]?.startsWith('-')) { k++; continue; }
    if (nodeProgram.test(word)) {
      const end = words.indexOf('--', k + 1);
      if (words.slice(k + 1, end < 0 ? words.length : end).some(item => item !== null && nodeProgram.test(item))) return unknown;
    }
    if (/^(-e|-p|-pe|-ep|--eval|--print)$/.test(word)) return locating ? { role: 'program', index: k + 1, from: 0 } : program(words[k + 1]);
    if (/^--(eval|print)=/.test(word) && locating) return { role: 'program', index: k, from: word.indexOf('=') + 1 };
    if (/^--(eval|print)=/.test(word)) return program(word.slice(word.indexOf('=') + 1));
    if (nodeValued.test(word)) { k += 2; continue; }
    if (/^--[a-z0-9-]+=/.test(word) || nodeFlags.test(word)) { k++; continue; }
    return unknown;
  }
  if (fromArgument && locating) return { role: 'program', index: k, from: 0 };
  if (fromArgument) return shellProgram(words[k], name);
  if (fromInput || k >= words.length) return code;
  if (words[k] === null) return unknown;
  const operand = kind === 'shell' && words[k] === '-' ? 'file' : inputPath(words[k]);
  return operand === 'input' ? code : operand === 'unknown' ? unknown : { role: 'data' };
}

export const locateProgram = (kind, name, args) => interpreter(kind, name, args, true);

function relay(name, args) {
  const words = args.map(item => (item.literal ? item.value : null));
  if (words.includes(null)) return { role: 'unknown', reason: name };
  let k = 0, exact = true;
  while (k < words.length && /^-./.test(words[k])) {
    if (words[k] === '--') { k++; break; }
    if (name === 'cat' ? words[k] !== '-u' : !/^-[aip]+$/.test(words[k])) exact = false;
    k++;
  }
  const operands = words.slice(k);
  if (name === 'tee') return operands.some(word => inputPath(word) !== 'file') ? { role: 'pass', exact: false } : { role: 'pass', exact };
  if (operands.length === 0) return { role: 'pass', exact };
  const kinds = operands.map(inputPath);
  if (kinds.includes('unknown')) return { role: 'unknown', reason: `${name} ${operands.join(' ')}`, unresolved: true };
  const reading = kinds.filter(kind => kind === 'input').length;
  if (reading === 0) return { role: 'data' };
  return { role: 'pass', exact: exact && reading === operands.length };
}

function stdin(name, args) {
  const kind = language(name);
  if (kind) return interpreter(kind, name, args);
  const valueAt = index => args[index]?.literal ? args[index].value : null;
  if (name === 'source' || name === '.') {
    if (args[0] && !args[0].literal) return { role: 'unknown', reason: name, unresolved: true };
    const operand = valueAt(0) === null || valueAt(0) === '-' ? 'file' : inputPath(valueAt(0));
    return operand === 'input' ? { role: 'code', language: 'shell' } : operand === 'unknown' ? { role: 'unknown', reason: name, unresolved: true } : { role: 'data' };
  }
  if (name === 'eval' || ignoring.has(name)) return { role: 'data' };
  if (others.has(name)) return { role: 'other', interpreter: name };
  if (name === 'cat' || passing.has(name)) return relay(name, args);
  if (transforming.has(name)) return { role: 'pass', exact: false };
  return { role: 'unknown', reason: name };
}

function assigns({ name, args, builtin }) {
  if (name !== 'read' || !builtin || !args.every(item => item.literal)) return false;
  const words = args.map(item => item.value);
  const targets = [];
  let k = 0;
  while (/^-./.test(words[k] ?? '')) {
    if (words[k] === '--') { k++; break; }
    const [, valued, attached] = /^-[ers]*(?:([adinNptu])([^]*))?$/.exec(words[k++]) ?? [null, 'unknown'];
    if (valued === 'unknown') return false;
    if (!valued) continue;
    const value = attached || words[k++];
    if (valued === 'a') targets.push(value ?? '');
  }
  return targets.concat(words.slice(k)).every(target => /^[A-Za-z_][A-Za-z0-9_]*$/.test(target) && !integerNames.has(target));
}

const runners = new Set(['eval', 'source', '.', 'trap', 'alias']);

function shown(text, pipelines) {
  const stages = pipelines.flatMap(pipeline => pipeline.stages);
  if (stages.some(({ words }) => { const { name, unresolved } = resolve(words); return unresolved || runners.has(name); })) return text;
  let rest = '', from = 0;
  const quoted = pipelines.filter(({ stages: [{ words, redirect }], inner, stages: { length } }) => !inner && length === 1 && !redirect && ignoring.has(resolve(words).name))
    .flatMap(({ stages: [{ words }] }) => words.filter(item => item.literal)).sort((a, b) => a.from - b.from);
  for (const { from: start, to } of quoted) {
    rest += `${text.slice(from, start)}x`;
    from = to;
  }
  return rest + text.slice(from);
}

function changes({ words, redirect }) {
  if (!redirect) return false;
  return words.some(({ value, literal }, index) => {
    if (!literal || !/^(declare|typeset|local)$/.test(value)) return false;
    let k = index + 1;
    while (words[k]?.literal && /^[-+]/.test(words[k].value) && !/[in]/.test(words[k].value)) k++;
    return k < words.length && !/^\w+=/.test(words[k].value) && (!words[k].literal || /^[-+]/.test(words[k].value));
  });
}

function follow(pipeline, index, via = null, entry = index) {
  const stage = pipeline.stages[index];
  if (stage.inputs > (index === entry ? 1 : 0)) return { role: 'unknown', reason: 'several standard inputs', unresolved: true };
  const command = resolve(stage.words);
  if (command.unresolved) return { role: 'unknown', reason: command.unresolved, unresolved: true };
  if (!command.name) return { role: 'unknown', reason: 'a stage without a command word', unresolved: true };
  const use = stdin(command.name, command.args);
  if (use.role === 'unknown' && assigns(command)) return { ...use, assigns: true };
  if (use.role === 'code' && via) return { role: 'unknown', reason: `${via} | ${command.name}` };
  if (use.role !== 'pass') return use;
  if (!stage.stdout) return { role: 'data' };
  if (index + 1 >= pipeline.stages.length) return { role: 'end', exact: via === null && use.exact };
  return follow(pipeline, index + 1, via ?? (use.exact ? null : command.name), entry);
}

export function analyze(text, embedded = false) {
  const at = locator(text);
  const findings = [], inventory = [], pending = [], regions = [];
  const n = text.length;
  const redefined = /(^|[\s;&|(])(function[ \t]+:|:[ \t]*\(\s*\)|alias[ \t]+:=)/m.test(text);
  const readKept = () => {
    const bare = shown(text, pipelines).replaceAll('\\\n', '').replace(escape, unescape).replace(/\$?["']|\\/g, '');
    return [bare, bare.replace(redirection, ' ')].every(form => !readChanges.some(change => change.test(form))) && !readAlias.every(part => part.test(bare));
  };
  const flow = lastArgument();
  const notes = [], frames = [], pipelines = [], assigned = [];
  let sequence = 0, nesting = 0, untied = false;
  const readLast = () => { if (nesting) untied = true; else flow.look(); };
  const unclear = (reason, index) => { throw new Unclear(say('at-line', { reason, line: at(index).line })); };
  const broken = (reason, index) => { throw new Broken(say('at-line', { reason, line: at(index).line })); };

  const outlet = (frame, parent, end) => {
    if (!frame || frame.kind === null) return { role: 'data' };
    if (frame.kind !== 'command') return { role: 'unknown', reason: frame.kind === 'input' ? '<(…)' : '>(…)' };
    const state = parent.peek();
    const command = resolve(state.words);
    if (command.unresolved) return { role: 'unknown', reason: command.unresolved, unresolved: true };
    if (!command.name) return /^[A-Za-z_][A-Za-z0-9_]*=/.test(state.partial) ? { role: 'data' } : { role: 'unknown', reason: '$(…)' };
    if (command.name === 'eval') {
      const whole = end.exact && !command.args.length && /(^|[\s;&|(])eval[ \t]+"\$\($/.test(text.slice(0, frame.opened));
      return whole ? { role: 'code', language: 'shell' } : { role: 'unknown', reason: 'eval' };
    }
    if (['source', '.', 'echo', 'printf'].includes(command.name) || language(command.name) || others.has(command.name)) return { role: 'unknown', reason: `${command.name} $(…)` };
    return { role: 'data' };
  };

  const settle = ({ content, lines, offsets, body, stop, expand, opened, pipeline, stage, step, frame, parent, descriptor, hereString }) => {
    if (descriptor) unclear(say('heredoc-unknown', { command: `${descriptor}<<` }), opened);
    if (hereString) {
      let use = follow(pipeline, stage);
      if (use.role === 'end') use = outlet(frame, parent, use);
      if (use.role === 'code') unclear(say('herestring-reader', { command: use.language }), opened);
      if (use.role === 'other') unclear(say('heredoc-other', { interpreters: use.interpreter }), opened);
      if (use.assigns) assigned.push({ opened, reason: use.reason });
      if (use.role === 'unknown' && !use.assigns) unclear(say(use.unresolved ? 'heredoc-unknown' : 'heredoc-reader', { command: use.reason }), opened);
      return;
    }
    if (expand && /\$\(|`/.test(content) && content.includes('#')) unclear(say('heredoc-substitution'), opened);
    if (expand && /\$\{?_(?![A-Za-z0-9_])/.test(content)) untied = true;
    let use = follow(pipeline, stage);
    if (use.role === 'end') use = outlet(frame, parent, use);
    if (use.role === 'other') unclear(say('heredoc-other', { interpreters: use.interpreter }), opened);
    if (use.role === 'unknown' && use.unresolved) unclear(say('heredoc-unknown', { command: use.reason }), opened);
    if (use.role === 'unknown') unclear(say('heredoc-reader', { command: use.reason }), opened);
    if (use.role === 'code' && expand && /[$`\\]/.test(content)) unclear(say('heredoc-expanded', { interpreter: use.language }), opened);
    if (use.role === 'code') { regions.push({ language: use.language, extension: extensionOf[use.language], text: lines.length ? `${lines.join('\n')}\n` : '', line: at(body).line, offsets }); return; }
    const command = resolve(pipeline.stages[stage].words);
    const quiet = pipeline.stages.length === 1 && !pipeline.stages[stage].redirect && command.name === ':' && command.args.length === 0;
    const item = hasSpace(content) ? literal(at, body, stop) : null;
    if (item) inventory.push(item);
    if (quiet && !redefined && item && !(expand && /[$`]/.test(content))) notes.push({ start: opened, end: stop, items: [item], step });
  };

  const heredocs = (start, waiting) => {
    let i = start;
    while (pending.length) {
      const { delimiter, strip, expand, opened, pipeline, stage, step, frame, parent, descriptor } = pending.shift();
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
      waiting.push({ content: text.slice(body, stop), lines, offsets, body, stop, expand, opened, pipeline, stage, step, frame, parent, descriptor });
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
      if (text[j] === '`') { j = command(j + 1, '`', 'command'); continue; }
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
      if (c === '`') { j = command(j + 1, '`', 'command'); continue; }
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
      if (c === '`') { j = command(j + 1, '`', 'command'); continue; }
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
    if (next === '(') return command(i + 2, ')', 'command');
    if (next === '_' && !/[A-Za-z0-9_]/.test(text[i + 2] ?? '')) readLast();
    if (next === '{' && text[i + 2] === '_' && /[}:#%/^,@[-]/.test(text[i + 3] ?? '')) readLast();
    if (next === '{') return parameter(i + 2, quoted);
    if (next === "'" && !quoted) return single(i + 2, true);
    if (next === '"' && !quoted) return double(i + 2);
    return i + 1;
  };

  function command(i, terminator, kind = null) {
    if (terminator !== null) nesting++;
    const frame = { kind, peek: null, opened: i };
    frames.push(frame);
    try {
      return scope(i, terminator, frame);
    } finally {
      frames.pop();
      if (terminator !== null) nesting--;
    }
  }

  function scope(i, terminator, frame) {
    let wordStart = true, depth = 0, word = '', value = '', literalWord = true, splits = false, fresh = true, target = false, piped = false;
    const newStage = () => ({ words: [], stdout: true, redirect: false, inputs: 0 });
    const newPipeline = () => {
      pipelines.push({ stages: [newStage()], inner: nesting > 0 });
      return pipelines.at(-1);
    };
    let pipeline = newPipeline();
    let colon = null, begin = -1, ran = null, body = null, naming = false, testing = false, pattern = false, awaiting = false;
    const structure = () => {
      if (nested) return false;
      const plain = literalWord && word === value;
      if (testing) {
        if (plain && value === ']]') testing = false;
        return true;
      }
      if (flow.kind() === 'quiet') return true;
      if (pattern) {
        if (plain && value === 'esac') {
          pattern = fresh = false;
          flow.close('case');
        }
        return true;
      }
      if (naming) {
        body = `${value}()`;
        naming = false;
        return true;
      }
      if (!fresh || !plain) return false;
      if (value === 'function') naming = true;
      else if (value === '[[') {
        testing = true;
        fresh = awaiting = false;
      } else if (blocks.has(value)) {
        flow.open(value, body);
        body = null;
        awaiting = false;
        pattern = value === 'case';
        if (value === 'for' || value === 'select') fresh = false;
      } else if (branches.has(value)) flow.branch();
      else if (Object.hasOwn(closers, value)) {
        flow.close(...closers[value]);
        fresh = false;
      } else {
        if (value === '!') flow.negate();
        return false;
      }
      return true;
    };
    const flush = () => {
      if (ran) flow.run(ran);
      ran = null;
    };
    const joint = (c, at) => {
      if (nested || testing) return;
      const next = text[at + 1], previous = text[at - 1];
      if (c === '(' && next === '(') {
        awaiting = false;
        return;
      }
      if (c === '(') {
        const definition = /^\(\s*\)/.exec(text.slice(at, at + 200));
        if (definition && ran?.name && !ran.arguments) {
          body = ran.name;
          ran = null;
        } else if (definition && body !== null) return;
        else if (pattern || flow.kind() === 'quiet' || previous === '=' || ran) { if (!pattern) flow.open('quiet'); }
        else {
          flow.open('(', body);
          body = null;
          awaiting = false;
        }
        return;
      }
      if (c === ')') {
        if (body !== null) return;
        if (pattern) {
          pattern = false;
          flow.branch();
          return;
        }
        if (flow.kind() !== 'quiet') flush();
        flow.close('quiet', '(');
        return;
      }
      if (pattern || flow.kind() === 'quiet') return;
      if (c === '\n') {
        if (awaiting) return;
        flush();
        flow.end();
        return;
      }
      if (c === ';') {
        flush();
        flow.end();
        if (flow.kind() === 'case' && (next === ';' || next === '&')) pattern = true;
        return;
      }
      if (previous === c || (c === '&' && previous === '|')) return;
      flush();
      awaiting = next === c || c === '|';
      if (next === c) flow.join(c + c);
      else if (c === '|') flow.pipe();
      else flow.end(true);
    };
    const waiting = [];
    const nested = terminator !== null;
    const current = () => pipeline.stages[pipeline.stages.length - 1];
    frame.peek = () => ({ words: current().words, partial: value });
    const finish = () => {
      if (colon && colon.literal && colon.text >= 0 && !redefined) notes.push({ start: colon.text, end: colon.end, items: inventory.slice(colon.mark), step: colon.step });
      colon = null;
    };
    const close = () => {
      if (!word) return;
      if (target) {
        target = false;
        if (colon) colon.literal = false;
      } else {
        const assignment = /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word) && (literalWord || !loaders.test(word));
        current().words.push({ value, literal: literalWord, assignment, splits, from: begin, to: i });
        const structural = structure();
        if (!structural && fresh && !nested) {
          awaiting = false;
          if (!assignment && !(literalWord && (keywords.has(value) || wrappers.has(value)))) ran = { step: null, certain: literalWord && /^(:|true)$/.test(value), name: literalWord ? `${value}()` : null };
          else if (assignment) ran ??= { step: null, certain: literalWord, name: null };
        } else if (!structural && ran) ran.arguments = true;
        if (structural) colon = null;
        else if (fresh && !assignment && !(literalWord && (keywords.has(value) || wrappers.has(value) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(value)))) {
          fresh = false;
          sequence++;
          if (ran && value === ':' && literalWord) ran.step = sequence;
          if (literalWord && value === ':') colon = { literal: true, text: -1, end: i, mark: inventory.length, step: sequence };
        } else if (colon) {
          if (!literalWord) colon.literal = false;
          if (colon.text < 0) colon.text = begin;
          colon.end = i;
        }
      }
      piped = false;
      word = '';
      value = '';
      literalWord = true;
      splits = false;
    };
    const settleAll = () => waiting.splice(0).forEach(settle);
    while (i < n) {
      const c = text[i];
      if ((c === terminator && terminator === '`') || (c === ')' && terminator === ')' && depth === 0)) {
        close();
        finish();
        settleAll();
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
        let descriptor = null;
        if ((c === '<' || c === '>') && word && literalWord && word === value && /^\d+$/.test(value)) {
          descriptor = value;
          word = '';
          value = '';
        }
        close();
        wordStart = true;
        if (c === '<' || c === '>') awaiting = false;
        const joined = c === '&' && (text[i - 1] === '>' || text[i - 1] === '<' || text[i + 1] === '>');
        if (separators.has(c) && !joined) {
          joint(c, i);
          fresh = true;
          finish();
        }
        if (c === '|' && text[i + 1] !== '|' && text[i - 1] !== '|') { piped = true; pipeline.stages.push(newStage()); }
        else if (c === '|' && text[i - 1] === '|') { piped = false; pipeline = newPipeline(); }
        else if (c === '&' && !['|', '>', '&', '<'].includes(text[i - 1]) && text[i + 1] !== '>' && text[i + 1] !== '&') { piped = false; pipeline = newPipeline(); }
        else if (c === '&' && text[i - 1] === '&') { piped = false; pipeline = newPipeline(); }
        else if (c === ';' || c === '(' || c === ')') { piped = false; pipeline = newPipeline(); }
        if (c === '>' && text[i + 1] !== '(') {
          current().redirect = true;
          target = true;
          if (!/[02-9]/.test(text[i - 1] ?? '')) current().stdout = false;
        }
        if (c === '<' && text[i + 1] !== '(' && !(text[i + 1] === '<' && text[i + 2] !== '<')) { current().redirect = true; if (descriptor === null || descriptor === '0') current().inputs++; target = true; }
        if (c === '\n') {
          i = heredocs(i + 1, waiting);
          if (!piped) {
            settleAll();
            pipeline = newPipeline();
          }
          continue;
        }
        if (c === '(' && text[i + 1] === '(') { i = arithmetic(i + 2); wordStart = false; continue; }
        if (c === '(') { depth++; i++; continue; }
        if (c === ')') { depth--; i++; continue; }
        if ((c === '<' || c === '>') && text[i + 1] === '(') { i = command(i + 2, ')', c === '<' ? 'input' : 'output'); wordStart = false; literalWord = false; word += '\0'; continue; }
        if (c === '<' && text[i + 1] === '<' && text[i + 2] !== '<') { target = false; i = heredoc(i + 2, pipeline, pipeline.stages.length - 1, descriptor); continue; }
        if (c === '<' && text[i + 1] === '<') {
          if (descriptor !== null && descriptor !== '0') unclear(say('heredoc-unknown', { command: `${descriptor}<<<` }), i);
          waiting.push({ hereString: true, opened: i, pipeline, stage: pipeline.stages.length - 1, frame: frames.at(-1), parent: frames.at(-2) });
          i += 3;
          continue;
        }
        i++;
        continue;
      }
      if (wordStart && !(c === '\\' && text[i + 1] === '\n')) begin = i;
      if (c === '\\') {
        if (text[i + 1] !== '\n') { wordStart = false; word += `\0${text[i + 1] ?? ''}`; value += text[i + 1] ?? ''; }
        i += 2;
        continue;
      }
      wordStart = false;
      if (c === "'") {
        const start = i;
        i = single(i + 1, false);
        value += text.slice(start + 1, i - 1);
        word += '\0';
        continue;
      }
      if (c === '"') {
        const start = i;
        i = double(i + 1);
        const inside = text.slice(start + 1, i - 1);
        if (/[$`\\]/.test(inside)) literalWord = false;
        if (/\$@|\$\{[@!]|\[@/.test(inside.replaceAll('\\\n', ''))) splits = true;
        value += inside;
        word += '\0';
        continue;
      }
      if (c === '`') { i = command(i + 1, '`', 'command'); word += '\0'; literalWord = false; splits = true; continue; }
      if (c === '$') { i = dollar(i); word += '\0'; literalWord = false; splits = true; continue; }
      word += c;
      value += c;
      i++;
    }
    if (terminator) broken(say(terminator === '`' ? 'unterminated-backquote' : 'unterminated-substitution'), i);
    close();
    finish();
    if (pending.length) heredocs(n, waiting);
    settleAll();
    return i;
  }

  function heredoc(i, pipeline, stage, descriptor = null) {
    const opened = i - 2;
    const other = descriptor !== null && descriptor !== '0' ? descriptor : null;
    if (!other) pipeline.stages[stage].inputs++;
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
    pending.push({ delimiter, strip, expand, opened, pipeline, stage, step: sequence, frame: frames.at(-1), parent: frames.at(-2), descriptor: other });
    return i;
  }

  try {
    command(0, null);
    if (assigned.length && (!readKept() || pipelines.some(({ stages }) => stages.some(changes)))) unclear(say('heredoc-reader', { command: assigned[0].reason }), assigned[0].opened);
    const reads = flow.reads();
    for (const note of notes) {
      if (reads.has(note.step)) continue;
      if (untied) unclear(say('colon-last-argument'), note.start);
      for (const item of note.items) inventory.splice(inventory.indexOf(item), 1);
      findings.push(finding(at, 'inert-string', note.start, note.end));
    }
  } catch (error) {
    if (error instanceof Unclear) return { status: 'indeterminate', reason: say('shell-reason', { reason: error.message }), findings, inventory };
    if (error instanceof Broken) return { status: 'invalid', reason: say('shell-reason', { reason: error.message }) };
    throw error;
  }
  if (embedded && !regions.length && !findings.some(item => item.rule === 'comment' || item.rule === 'shebang')) return { status: 'clean', findings, inventory };
  const check = spawnSync('bash', ['-n'], { input: text, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 10000 });
  if (check.error?.code === 'ENOENT') return { status: 'unavailable', reason: say('bash-missing'), findings, inventory };
  if (check.error) return { status: 'failed', reason: say('bash-reason', { error: check.error.message }), findings, inventory };
  if (check.status !== 0) return { status: 'invalid', reason: say('bash-reason', { error: check.stderr.trim().split('\n')[0] }) };
  findings.sort((a, b) => a.line - b.line || a.column - b.column);
  return { status: findings.length ? 'violations' : 'clean', findings, inventory, regions };
}
