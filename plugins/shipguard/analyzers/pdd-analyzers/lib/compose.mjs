import { keywords, language, extensionOf, others, base, resolve, locateProgram } from './shell.mjs';
import * as json from './json.mjs';
import { clients, commandAt, isSql, signs, unread as missed } from './embedded.mjs';
import { say } from './position.mjs';

class Stop extends Error {
  constructor(status, key, values) {
    super(say(key, values));
    this.status = status;
  }
}

const unclear = (key, values) => { throw new Stop('indeterminate', key, values); };
const invalid = (key, values) => { throw new Stop('invalid', key, values); };
const spaces = new Set([' ', '\t', '\r', '\n']);
const operators = new Set([';', '&', '|', '<', '>', '(', ')', '`']);
const reference = /^([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-+?])([\s\S]*))?$/;
const plainInsert = /^(?:[^\s#"'`\\;&|<>(){}$]|\$\{[A-Za-z_][A-Za-z0-9_]*\})*$/;
const marker = /^(#|\/\/|\/\*|\*\/|<!--)/;
const address = /^[\p{L}\p{N}_./:@%+=,~?&-]+(#[\p{L}\p{N}_./:@%+=,~?&-]*)?$/u;
const color = /^#[0-9A-Fa-f]{3,8}$/;
const expression = /(\$\{\{(?:(?!\$\{\{)[^'}]|'[^']*'|\}(?!\}))*\}\})/u;
const plainLiteral = /^[\w./:@%+=,~*{}()-]*$/;
const template = /^(\S+)((?: (?:-[abd-z]+|--noprofile|--norc|--login|pipefail))*) \{0\}$/;
const inlineOption = /^(-[A-Za-z0-9]*[cepEr][A-Za-z0-9]*|--(eval|print|command|execute))$/;
const inlineText = /^(-[A-Za-z0-9]*[cepEr]|--(eval|print|command|execute)=)/;
const noted = /\s|#|(?<!:)\/\/|\/\*.*\*\/|[^\s-]--/s;
const defaulted = /^[A-Za-z_]\w*(\[[^\]]*\])?(:?[-+=]|\/.+\/).*(#|(?<!:)\/\/|\/\*)|\s#/s;
const switching = new Set(['ash', 'busybox', 'su', 'runuser', 'shell']);
const launching = new Set(['env', 'exec', 'command', 'builtin', 'nohup', 'sudo', 'doas', 'nice', 'ionice', 'time', 'timeout', 'stdbuf', 'setsid', 'xargs']);

function cells({ text, marks, line, column }) {
  const characters = [...text];
  const out = [];
  const add = (index, inserted, character = characters[index]) => out.push({ character, inserted, at: marks ? marks[index] : [line, column] });
  let i = 0;
  while (i < characters.length) {
    if (characters[i] !== '$') { add(i++, false); continue; }
    if (characters[i + 1] === '$') { add(i, false); i += 2; continue; }
    const where = { line: marks ? marks[i][0] : line };
    let end = i + 1, name = '';
    if (characters[end] === '{') {
      let depth = 0;
      do {
        if (characters[end] === '{') depth++;
        if (characters[end] === '}') depth--;
        end++;
      } while (depth && end < characters.length);
      const parts = depth ? null : reference.exec(characters.slice(i + 2, end - 1).join(''));
      if (!parts) invalid('compose-interpolation', where);
      if (parts[2] && !parts[2].endsWith('?') && !plainInsert.test(parts[3])) unclear('compose-insert', where);
      [, name] = parts;
    } else {
      while (/[A-Za-z0-9_]/.test(characters[end] ?? '')) end++;
      if (!/[A-Za-z_]/.test(characters[i + 1] ?? '')) invalid('compose-interpolation', where);
      name = characters.slice(i + 1, end).join('');
    }
    add(i++, true);
    while (i < end) add(i++, true, 'x');
  }
  return out;
}

function expanded({ text, marks }) {
  const out = [];
  for (const [index, piece] of text.split(expression).entries()) {
    const inserted = index % 2 === 1;
    const [line] = marks[out.length] ?? marks.at(-1) ?? [];
    if (!inserted && piece.includes('${{')) invalid('workflow-expression', { line });
    if (inserted && piece.match(/'(?:[^']|'')*'/g)?.some(item => !plainLiteral.test(item.slice(1, -1)))) unclear('workflow-insert', { line });
    for (const [offset, character] of [...piece].entries()) {
      out.push({ character: !inserted ? character : offset ? 'x' : '$', inserted, at: marks[out.length] });
    }
  }
  return out;
}

function runner(shell) {
  if (['bash', 'sh', 'python'].includes(shell)) return language(shell);
  const [, name, options] = template.exec(shell) ?? [];
  const kind = name && language(base(name));
  return kind === 'javascript' && options ? null : kind;
}

function word(list, marked, line) {
  const dynamic = list.some(cell => cell.inserted);
  return {
    cells: list, marked, dynamic, line: list[0]?.at[0] ?? line,
    own: list.filter(cell => !cell.inserted).map(cell => cell.character).join(''),
    value: list.map(cell => cell.character).join(''), literal: !dynamic,
    operand: !dynamic || (list[0].inserted ? /\/[\w.@-]+$/.test(list.slice(list.findLastIndex(cell => cell.inserted) + 1).map(cell => cell.character).join('')) : !/[-+]/.test(list[0].character)),
  };
}

function split(list, marked, line) {
  const words = [];
  let current = null, quote = null;
  const close = () => { if (current) words.push(word(current, marked, line)); current = null; };
  for (let i = 0; i < list.length; i++) {
    const cell = list[i], { character } = cell;
    const here = { line: cell.at[0] };
    if (cell.inserted) (current ??= []).push(cell);
    else if (character === '\\' && quote !== "'") {
      if (!list[++i]) invalid('compose-quote', here);
      (current ??= []).push(list[i]);
    } else if (quote) {
      if (character === quote) quote = null; else current.push(cell);
    } else if (spaces.has(character)) close();
    else if (character === '"' || character === "'") {
      quote = character;
      current ??= [];
    } else if (operators.has(character)) unclear('compose-operator', { operator: character, ...here });
    else (current ??= []).push(cell);
  }
  if (quote) invalid('compose-quote', { line });
  close();
  return words;
}

function shellCommands(list, line, lenient = false) {
  const commands = [], heredocs = [], unread = new Error();
  let i = 0;
  const at = (offset = 0) => (list[i + offset]?.inserted === false ? list[i + offset].character : undefined);
  const stop = () => { throw unread; };
  const hole = (index, opaque = false) => ['$', 'x'].map(character => ({ character, inserted: true, opaque, at: list[index].at }));
  const blanks = () => { while (at() === ' ' || at() === '\t') i++; };

  const arithmetic = () => {
    let depth = 0, end = i;
    do {
      const character = list[end]?.character;
      if (!character || /["'`\\\n#]/.test(character) || (character === '$' && list[end + 1]?.character === '(')) return false;
      depth += character === '(' ? 1 : character === ')' ? -1 : 0;
      end++;
    } while (depth);
    if (list[end - 2].character !== ')') return false;
    i = end;
    return true;
  };
  const backquoted = () => {
    for (let end = ++i; list[end] && list[end].character !== '`'; end++) {
      if (list[end].character === '\\' && /[$`"\\]/.test(list[end + 1]?.character ?? '')) stop();
    }
    scope('`');
  };
  const substitution = into => {
    into.push(...hole(i));
    i++;
    if (at() === '(' && at(1) === '(' && arithmetic()) return;
    if (at() === '(') { i++; scope(')'); }
    else if (at() === '{') {
      i++;
      const inner = [];
      while (at() !== '}') piece(inner);
      i++;
      if (inner.some(cell => cell.opaque) || defaulted.test(inner.map(cell => cell.character).join(''))) into.at(-1).opaque = true;
    } else if (/[A-Za-z_]/.test(at() ?? '')) while (/\w/.test(at() ?? '')) i++;
    else if (/[@*#?$!0-9-]/.test(at() ?? '')) i++;
  };
  const piece = (into, quoted = false) => {
    if (!list[i]) stop();
    const character = at();
    if (character === '\\' && at(1) === '\n') i += 2;
    else if (character === '\\' && (!quoted || /[$`"\\]/.test(at(1) ?? ''))) {
      if (!list[i + 1]) stop();
      into.push(list[i + 1]);
      i += 2;
    } else if (character === '$' && at(1) === "'" && !quoted) {
      into.push(...hole(i, true));
      for (i += 2; at() !== "'"; i++) {
        if (at() === '\\') i++;
        if (!list[i]) stop();
      }
      i++;
    } else if (character === '$' && at(1) === '"' && !quoted) i++;
    else if (character === '$') substitution(into);
    else if (character === '`') {
      into.push(...hole(i));
      backquoted();
    } else if (character === "'" && !quoted) {
      for (i++; at() !== "'"; i++) {
        if (!list[i]) stop();
        into.push(list[i]);
      }
      i++;
    } else if (character === '"' && !quoted) {
      i++;
      while (at() !== '"') piece(into, true);
      i++;
    } else into.push(list[i++]);
  };
  const token = end => {
    const from = i, into = [];
    while (list[i] && !spaces.has(at()) && !(operators.has(at()) && at() !== '`') && !(end === '`' && at() === '`')) piece(into);
    return { from, item: word(into, true, list[from]?.at[0] ?? line) };
  };
  const redirection = (words, end) => {
    if (at(1) === '(') {
      const from = i;
      i += 2;
      scope(')');
      words.push(word(hole(from), true, line));
      return;
    }
    const here = at() === '<' && at(1) === '<' && at(2) !== '<';
    if (here) i += 2;
    else if (at() === '<' && at(1) === '<') i += 3;
    else i += ['>', '&', '|'].includes(at(1)) ? 2 : 1;
    const strip = here && at() === '-';
    if (strip) i++;
    blanks();
    const { from, item } = token(end);
    if (here) heredocs.push({ delimiter: item.value, strip, expand: !list.slice(from, i).some(cell => /["'\\]/.test(cell.character)) });
  };
  const bodies = () => {
    for (const { delimiter, strip, expand } of heredocs.splice(0)) {
      for (let text; text !== delimiter;) {
        if (!list[i]) stop();
        const from = i;
        while (list[i] && at() !== '\n') i++;
        text = list.slice(from, i++).map(cell => cell.character).join('');
        if (strip) text = text.replace(/^\t+/, '');
        if (expand && !lenient && /\$\(|`/.test(text)) stop();
      }
    }
  };
  function scope(end) {
    let words = [];
    const finish = () => { if (words.length) commands.push(words); words = []; };
    while (list[i]) {
      const character = at();
      if (end && character === end) { finish(); i++; return; }
      if (character === '\n') { finish(); i++; bodies(); }
      else if (spaces.has(character)) i++;
      else if (character === '\\' && at(1) === '\n') i += 2;
      else if (character === '#') while (list[i] && at() !== '\n' && !(end === '`' && at() === '`')) i++;
      else if (character === '(') { finish(); i++; scope(')'); }
      else if (character === '&' && at(1) === '>') i++;
      else if (character === '<' || character === '>') redirection(words, end);
      else if ([';', '&', '|', ')'].includes(character)) { finish(); i++; }
      else {
        const { from, item } = token(end);
        const descriptor = (at() === '<' || at() === '>') && /^(\d+|\{\w+\})$/.test(list.slice(from, i).map(cell => cell.character).join(''));
        if (end && !words.length && item.value === 'case') stop();
        if (!descriptor) words.push(item);
      }
    }
    if (end) stop();
    finish();
  }

  try {
    scope(null);
    if (heredocs.length) stop();
    return commands;
  } catch (error) {
    if (error !== unread && !(error instanceof RangeError)) throw error;
    return null;
  }
}

function region(kind, used, out) {
  const starts = [0];
  used.forEach((cell, index) => { if (cell.character === '\n') starts.push(index + 1); });
  const at = (line, column) => {
    const [l, c] = (used[starts[line - 1] + column - 1] ?? used.at(-1)).at;
    return { line: l, column: c };
  };
  out.regions.push({ language: kind, extension: extensionOf[kind], text: used.map(cell => cell.character).join(''), line: used[0].at[0], at });
}

const interprets = name => language(base(name)) || others.has(base(name)) || switching.has(base(name));

function program(kind, used, out) {
  if (!used.length) return;
  const [line] = used[0].at;
  if (kind !== 'shell' && used.some(cell => cell.inserted)) unclear('compose-insert', { line });
  const glued = used.find((cell, index) => cell.inserted === false && cell.character === '#' && used[index - 1]?.inserted);
  if (glued) unclear('compose-insert', { line: glued.at[0] });
  region(kind, used, out);
  if (kind !== 'shell') return;
  const commands = shellCommands(used, line);
  if (commands) {
    for (const words of commands) inspect(words, out);
    return;
  }
  const names = used.map(cell => cell.character).join('').match(/[^\s;&|()<>"'`$=\\{}]+/g) ?? [];
  if (names.some(name => interprets(name) || inlineOption.test(name))) unclear('compose-nested', { line });
}

const text = item => item.marked && (noted.test(item.own) || item.cells.some(cell => cell.opaque));
const inline = words => words.some((item, index) => (inlineText.test(item.value) && text(item)) || (inlineOption.test(item.value) && words[index + 1] && text(words[index + 1])));

function hides(words, k, found) {
  const item = words[k], name = base(item.value), kind = language(name);
  const parts = item.value.startsWith('{') ? item.value.split(/[,{}]/) : [];
  const expanded = parts.some(part => interprets(part) || inlineOption.test(part));
  if (item.literal && !expanded && !others.has(name) && !switching.has(name) && !kind) return false;
  const rest = words.slice(k + 1);
  if (!item.literal) return k && !((launching.has(base(words[0].value)) || /^-(exec|ok)(dir)?$/.test(words[k - 1].value)) && rest[0]?.value.startsWith('-')) ? /^-[A-Za-z0-9]*[ce]$/.test(rest[0]?.value) && Boolean(rest[1]) && text(rest[1]) : inline(rest);
  if (expanded) return text(item) || (parts.some(part => others.has(base(part)) || inlineOption.test(part)) ? rest.some(text) : inline(rest));
  if (others.has(name)) return rest.some(text);
  if (switching.has(name)) return inline(rest);
  if (!kind) return false;
  const { role, index } = locateProgram(kind, name, rest.map(part => ({ value: part.value, literal: part.operand })));
  if (role === 'program') return Boolean(rest[index]) && rest[index] !== found?.item && text(rest[index]);
  if (role !== 'unknown') return false;
  const module = kind === 'python' ? rest.findIndex(part => /^-[A-Za-z]*m$/.test(part.value)) + 1 : 0;
  if (module && rest[module]?.value === 'pip') return false;
  return module && rest[module]?.value !== 'timeit' ? inline(rest.slice(module + 1)) : rest.some(text);
}

function inspect(all, out) {
  const first = all.findIndex(item => !(item.literal && keywords.has(item.value)) && !/^[A-Za-z_]\w*\+?=/.test(item.value));
  const words = first < 0 ? [] : all.slice(first);
  const found = find(words);
  if (found?.item.marked) {
    if (found.item.cells.some(cell => cell.opaque)) unclear('compose-nested', { line: found.item.line });
    program(found.kind, found.item.cells.slice(found.from), out);
  }
  if (out.lenient) return found;
  const hidden = words.findIndex((item, k) => item !== found?.item && hides(words, k, found));
  if (hidden >= 0) unclear('compose-nested', { line: words[hidden].line });
  return found;
}

function find(words) {
  const head = resolve(words);
  const kind = head.name && language(head.name);
  if (!kind) return null;
  const { role, index, from } = locateProgram(kind, head.name, head.args.map(item => ({ value: item.value, literal: item.operand })));
  const item = role === 'program' ? head.args[index] : null;
  return item ? { kind, item, from } : null;
}

function data({ own }) {
  if (color.test(own)) return true;
  if (!/\s/.test(own) && !marker.test(own)) return !own.includes('#') || address.test(own);
  return /^\s*[[{]/.test(own) && json.analyze(own).status === 'clean';
}

function command(parts, out) {
  const words = parts.flatMap(part => {
    const marked = Boolean(part.marks);
    return part.split ? split(cells(part), marked, part.line) : [word(cells(part), marked, part.line)];
  });
  const found = inspect(words, out);
  for (const item of words) {
    if (item !== found?.item && item.marked && !data(item)) unclear(marker.test(item.own) ? 'compose-note' : 'compose-text', { line: item.line });
  }
}

export function read(commands) {
  const out = { status: 'clean', regions: [] };
  for (const { form, parts, shell } of commands) {
    try {
      if (form === 'shell') program('shell', cells(parts[0]), out);
      else if (form === 'workflow') program(runner(shell) ?? unclear('workflow-shell', { line: parts[0].line }), expanded(parts[0]), out);
      else command(parts, out);
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      if (out.status === 'clean') Object.assign(out, { status: error.status, reason: error.message });
    }
  }
  return out;
}

export function programs(text) {
  if (!signs.shell.test(text)) return [];
  let line = 1, column = 0;
  const all = [...text].map(character => {
    column++;
    const cell = { character, inserted: false, at: [line, column] };
    if (character === '\n') { line++; column = 0; }
    return cell;
  });
  const out = { regions: [], lenient: true };
  const commands = shellCommands(all, 1, true);
  if (!commands && /\b(python[\d.]*|node|bash|sh)\s[^\n]*-[A-Za-z]*[ce]\b/.test(text)) return [missed(1, 1)];
  for (const words of commands ?? []) {
    const first = words.findIndex(item => !(item.literal && keywords.has(item.value)) && !/^[A-Za-z_]\w*\+?=/.test(item.value));
    if (first < 0) continue;
    const own = words.slice(first);
    const command = own.slice(commandAt(own.map(item => [base(item.value)]), own.map(item => item.value)));
    try { inspect(own, out) ?? inspect(command, out); } catch (error) {
      if (!(error instanceof Stop)) throw error;
      if (words.some(item => signs.shell.test(item.own))) out.regions.push(missed(...own[0].cells[0].at)[0]);
    }
    if (!command.length || !clients.has(base(command[0].value))) continue;
    for (const item of command.slice(1)) if (/--|\/\*/.test(item.own) && isSql(item.value)) region('sql', item.cells, out);
  }
  return out.regions.map(item => [item]);
}
