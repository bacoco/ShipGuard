import { language, extensionOf, others, base, resolve, locateProgram } from './shell.mjs';
import * as json from './json.mjs';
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
const expression = /(\$\{\{(?:[^'}]|'[^']*'|\}(?!\}))*\}\})/u;
const plainLiteral = /^[\w./:@%+=,~*{}()-]*$/;
const template = /^(\S+)((?: (?:-[abd-z]+|--noprofile|--norc|--login|pipefail))*) \{0\}$/;
const inlineOption = /^(-[A-Za-z]*[cepEr][A-Za-z]*|--(eval|print|command|execute)(=.*)?)$/s;

function cells({ text, marks, line, column }) {
  const characters = [...text];
  const out = [];
  const add = (index, inserted) => out.push({ character: characters[index], inserted, at: marks ? marks[index] : [line, column] });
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
    if (name === '_') unclear('compose-insert', where);
    while (i < end) add(i++, true);
  }
  return out;
}

function expanded({ text, marks }) {
  const out = [];
  const pieces = text.split(expression);
  for (const [index, piece] of pieces.entries()) {
    const inserted = index % 2 === 1;
    const line = (marks[out.length] ?? marks.at(-1))[0];
    if (!inserted && piece.includes('${{')) invalid('workflow-expression', { line });
    if (inserted && (pieces[index + 1].startsWith('#') || piece.match(/'[^']*'/g)?.some(item => !plainLiteral.test(item.slice(1, -1))))) unclear('workflow-insert', { line });
    for (const [offset, character] of [...piece].entries()) {
      out.push({ character: !inserted ? character : offset ? '_' : '$', inserted, at: marks[out.length] });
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
    operand: !dynamic || (!list[0].inserted && !/[-+]/.test(list[0].character)),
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

function shellCommands(list, line) {
  const commands = [[]];
  let current = null, quote = null;
  const close = () => { if (current) commands.at(-1).push(word(current, true, line)); current = null; };
  const continues = index => !list[index]?.inserted && list[index]?.character === '\\' && list[index + 1]?.character === '\n';
  for (const [index, cell] of list.entries()) {
    const { character } = cell;
    if (cell.inserted) (current ??= []).push(cell);
    else if (quote !== "'" && (continues(index) || continues(index - 1))) continue;
    else if (character === '$' && quote !== "'") (current ??= []).push({ ...cell, inserted: true });
    else if (quote && character === quote) quote = null;
    else if (quote === "'") current.push(cell);
    else if (character === '\\' || character === '`' || (character === '<' && list[index + 1]?.character === '<')) return null;
    else if (quote && character === '(' && list[index - 1]?.character === '$') return null;
    else if (quote) current.push(cell);
    else if (character === '"' || character === "'") {
      if (list[index - 1]?.character === '$') return null;
      quote = character;
      current ??= [];
    } else if (operators.has(character) || character === '\n') {
      close();
      commands.push([]);
    } else if (spaces.has(character)) close();
    else if (character === '#' && !current) return null;
    else (current ??= []).push(cell);
  }
  if (quote) return null;
  close();
  return commands;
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

const interprets = item => language(base(item)) || others.has(base(item)) || ['ash', 'busybox', 'su', 'runuser'].includes(base(item));

function program(kind, used, out) {
  if (!used.length) return;
  const [line] = used[0].at;
  if (kind !== 'shell' && used.some(cell => cell.inserted)) unclear('compose-insert', { line });
  region(kind, used, out);
  if (kind !== 'shell') return;
  const names = used.map(cell => cell.character).join('').match(/[^\s;&|()<>"'`$=\\{}]+/g) ?? [];
  const first = names.findIndex(interprets);
  if (first < 0 || !names.slice(first + 1).some(name => inlineOption.test(name))) return;
  const commands = shellCommands(used, line);
  if (!commands) unclear('compose-nested', { line });
  for (const words of commands) {
    const found = find(words);
    if (found) program(found.kind, found.item.cells.slice(found.from), out);
    const rest = words.filter(item => item !== found?.item);
    const runner = rest.findIndex(item => interprets(item.value));
    if (runner >= 0 && rest.slice(runner + 1).some(item => /\s/.test(item.own))) unclear('compose-nested', { line });
  }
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
  const found = find(words);
  if (found?.item.marked) program(found.kind, found.item.cells.slice(found.from), out);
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
