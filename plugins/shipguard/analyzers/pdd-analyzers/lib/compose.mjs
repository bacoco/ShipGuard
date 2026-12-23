import { language, extensionOf, others, base, resolve, locateProgram } from './shell.mjs';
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
const reference = /^[A-Za-z_][A-Za-z0-9_]*(?:(:?[-+?])([\s\S]*))?$/;
const plainInsert = /^(?:[^\s#"'`\\;&|<>(){}$]|\$\{[A-Za-z_][A-Za-z0-9_]*\})*$/;

function cells({ text, marks, line, column }) {
  const characters = [...text];
  const out = [];
  const add = (index, inserted) => out.push({ character: characters[index], inserted, at: marks ? marks[index] : [line, column] });
  let i = 0;
  while (i < characters.length) {
    if (characters[i] !== '$') { add(i++, false); continue; }
    if (characters[i + 1] === '$') { add(i, false); i += 2; continue; }
    const where = { line: marks ? marks[i][0] : line };
    let end = i + 1;
    if (characters[end] === '{') {
      let depth = 0;
      do {
        if (characters[end] === '{') depth++;
        if (characters[end] === '}') depth--;
        end++;
      } while (depth && end < characters.length);
      const parts = depth ? null : reference.exec(characters.slice(i + 2, end - 1).join(''));
      if (!parts) invalid('compose-interpolation', where);
      if (parts[1] && !parts[1].endsWith('?') && !plainInsert.test(parts[2])) unclear('compose-insert', where);
    } else {
      while (/[A-Za-z0-9_]/.test(characters[end] ?? '')) end++;
      if (!/[A-Za-z_]/.test(characters[i + 1] ?? '')) invalid('compose-interpolation', where);
    }
    while (i < end) add(i++, true);
  }
  return out;
}

function word(list, marked) {
  const dynamic = list.some(cell => cell.inserted);
  const own = list.filter(cell => !cell.inserted).map(cell => cell.character).join('');
  return {
    cells: list, marked, dynamic, own, value: list.map(cell => cell.character).join(''), literal: !dynamic,
    operand: !dynamic || (list[0] && !list[0].inserted && !/[-+]/.test(list[0].character)),
  };
}

function split(part) {
  const list = cells(part), words = [];
  let current = null, quote = null;
  for (let i = 0; i < list.length; i++) {
    const cell = list[i], { character } = cell;
    const line = cell.at[0];
    if (cell.inserted) { (current ??= []).push(cell); continue; }
    if (character === '\\' && quote !== "'") {
      if (!list[++i]) invalid('compose-quote', { line });
      (current ??= []).push(list[i]);
    } else if (quote) {
      if (character === quote) quote = null; else current.push(cell);
    } else if (spaces.has(character)) {
      if (current) words.push(word(current, Boolean(part.marks)));
      current = null;
    } else if (character === '"' || character === "'") {
      quote = character;
      current ??= [];
    } else if (operators.has(character)) unclear('compose-operator', { operator: character, line });
    else if (character === '#' && !current) unclear('compose-note', { line });
    else (current ??= []).push(cell);
  }
  if (quote) invalid('compose-quote', { line: part.line });
  if (current) words.push(word(current, Boolean(part.marks)));
  return words;
}

function region(kind, { cells: list }, from = 0) {
  const used = list.slice(from);
  const starts = [0];
  used.forEach((cell, index) => { if (cell.character === '\n') starts.push(index + 1); });
  const at = (line, column) => {
    const [l, c] = (used[starts[line - 1] + column - 1] ?? used.at(-1)).at;
    return { line: l, column: c };
  };
  return { language: kind, extension: extensionOf[kind], text: used.map(cell => cell.character).join(''), line: used[0].at[0], at };
}

function program(found, kind, item, out) {
  if (!item.marked || !item.cells.length) return;
  if (item.dynamic && kind !== 'shell') unclear('compose-insert', { line: item.cells[0].at[0] });
  out.regions.push(region(kind, item, found.from));
}

function command(parts, out) {
  const words = parts.flatMap(part => (part.split ? split(part) : [word(cells(part), Boolean(part.marks))]));
  if (!words.length) return;
  const { line } = parts.find(part => part.marks);
  const head = resolve(words);
  if (head.unresolved) unclear('compose-runner', { line, command: head.unresolved });
  const kind = head.name && language(head.name);
  let code = null;
  if (kind) {
    const found = locateProgram(kind, head.name, head.args.map(item => ({ value: item.value, literal: item.operand })));
    if (found.role === 'unknown') unclear('compose-runner', { line, command: head.name });
    if (found.role === 'program') {
      code = head.args[found.index];
      if (code) program(found, kind, code, out);
    }
  } else {
    const runner = [head.name, ...head.args.map(item => base(item.value))].find(name => name && (language(name) || others.has(name) || name === 'eval'));
    if (runner) unclear('compose-runner', { line, command: runner });
  }
  for (const item of words) {
    if (item === code || !item.marked || !item.cells.length) continue;
    if (/[\r\n]/.test(item.own)) unclear('multi-line', { line: item.cells[0].at[0] });
    if (/\s/.test(item.own)) out.blocks.push({ ...region('shell', item), label: 'compose-word' });
  }
}

export function read(commands) {
  const out = { status: 'clean', regions: [], blocks: [] };
  for (const { form, parts } of commands) {
    try {
      if (form === 'shell') program({ from: 0 }, 'shell', word(cells(parts[0]), true), out);
      else command(parts, out);
    } catch (error) {
      if (!(error instanceof Stop)) throw error;
      if (out.status === 'clean') Object.assign(out, { status: error.status, reason: error.message });
    }
  }
  return out;
}
