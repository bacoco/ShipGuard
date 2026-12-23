import { base, extensionOf, language, locateProgram } from './shell.mjs';

const LIMIT = 32;
const WIDTH = 400;
const DEPTH = 24;
const STEPS = 20000;
const TOTAL = 400000;
const extensions = { ...extensionOf, sql: '.sql' };
const databases = new Set(['psql', 'sqlite3', 'mysql', 'mariadb', 'duckdb']);
const signs = { sql: /--|\/\*/, javascript: /\/\/|\/\*|^#!|["'`]/, python: /#|["']/, shell: /#|<<|["']/ };
const fillers = [' $x ', '', ';'];
const guessable = /\n[\s\S]*[=(]|[=(][\s\S]*\n/;
const structure = new RegExp([
  '^[\\s;(]*(SELECT\\s[^;]*\\sFROM\\s|SELECT\\s+(DISTINCT\\s+)?[^\\s,;]+(\\s*,\\s*[^\\s,;]+|\\s+AS\\s+\\w+)*\\s*(;|$)|INSERT\\s+(OR\\s+\\w+\\s+)?INTO\\s|REPLACE\\s+INTO\\s|UPDATE\\s[^;]*\\sSET\\s|DELETE\\s+FROM\\s|MERGE\\s+INTO\\s|VALUES\\s*\\(',
  'WITH\\s[^;]*\\sAS\\s|TRUNCATE\\s+TABLE\\s|PRAGMA\\s+\\w|EXPLAIN\\s+(QUERY|ANALYZE|SELECT)\\s|(BEGIN|COMMIT|ROLLBACK)(\\s+(TRANSACTION|IMMEDIATE|EXCLUSIVE|DEFERRED))?\\s*(;|$)',
  '(CREATE|ALTER|DROP)\\s+((OR\\s+REPLACE|TEMP|TEMPORARY|UNIQUE|VIRTUAL|MATERIALIZED|UNLOGGED)\\s+)*(TABLE|INDEX|VIEW|TRIGGER|FUNCTION|PROCEDURE|SCHEMA|TYPE|SEQUENCE|EXTENSION|DATABASE|ROLE|USER|POLICY|DOMAIN)\\s)',
].join('|'), 'i');

export const isSql = text => structure.test(`${text.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')} `);

function follow({ scopes, attributes, returns, calls }) {
  const active = new Set();
  let steps = 0, total = 0, cut = false;
  const within = list => { cut ||= list.length > WIDTH; return list.slice(0, WIDTH); };
  const spent = (size = 1) => {
    steps += size;
    total += size;
    const over = steps > STEPS || total > TOTAL;
    cut ||= over;
    return over;
  };
  const once = (key, depth, compute) => {
    if (active.has(key) || depth > DEPTH) return [];
    active.add(key);
    try { return compute(); } finally { active.delete(key); }
  };
  const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : []);
  const bound = (name, scope) => {
    for (let id = scope; id !== null; id = scopes[id].parent) if (Object.hasOwn(scopes[id].names, name)) return scopes[id].names[name];
    return [];
  };
  const targets = (node, depth) => {
    if (node.ref !== undefined) return once(`${node.scope}:${node.ref}`, depth, () => bound(node.ref, node.scope).flatMap(item => settle(item, depth + 1)));
    if (node.attr !== undefined) return once(`.${node.attr}`, depth, () => own(attributes, node.attr).flatMap(item => settle(item, depth + 1)));
    if (node.call !== undefined) return once(`${node.call}()`, depth, () => own(returns, node.call).flatMap(item => settle(item, depth + 1)));
    if (node.param !== undefined) {
      return once(`${node.param}(${node.name})`, depth, () => own(calls, node.param).flatMap(({ args, named }) => {
        const given = Object.hasOwn(named, node.name) ? named[node.name] : node.index >= 0 ? args[node.index] : undefined;
        return given === undefined ? [] : settle(given, depth + 1);
      }));
    }
    if (node.item !== undefined) return settle(node.item, depth + 1).flatMap(item => (item?.list ? elements(item, depth + 1).flatMap(entry => settle(entry, depth + 1)) : [null]));
    return node.any.flatMap(item => settle(item, depth + 1));
  };
  const settle = (node, depth) => {
    if (!node || node.text !== undefined || node.list || node.cat || node.join !== undefined) return [node];
    if (node.spread !== undefined || spent()) return [null];
    const found = within(targets(node, depth));
    return found.length ? found : [null];
  };
  const elements = (node, depth) => node.list.flatMap(item => (item?.spread === undefined ? [item] : lists(item.spread, depth + 1)[0] ?? [null]));
  const lists = (node, depth) => {
    if (depth > DEPTH) return [];
    return settle(node, depth).flatMap(item => {
      if (item?.list) return [elements(item, depth)];
      if (!item?.cat) return [];
      const parts = item.cat.map(part => lists(part, depth + 1)[0]);
      return parts.some(Boolean) ? [parts.flatMap(part => part ?? [null])] : [];
    });
  };
  const chain = (parts, depth) => parts.reduce((done, part) => {
    const next = texts(part, depth + 1);
    if (spent(Math.max(done.length, next.length) * (done[0].length + 1))) return [[...done[0], ...next[0]]];
    if (done.length * next.length <= LIMIT) return done.flatMap(left => next.map(right => [...left, ...right]));
    return Array.from({ length: Math.max(done.length, next.length) }, (_, k) => [...done[k % done.length], ...next[k % next.length]]);
  }, [[]]);
  const texts = (node, depth = 0) => {
    if (depth > DEPTH || spent()) return [[null]];
    return within(settle(node, depth).flatMap(item => {
      if (item?.text !== undefined) return [[item]];
      if (item?.cat) return chain(item.cat, depth);
      const joined = item?.join === undefined ? [] : lists(item.of, depth + 1).flatMap(list => chain(list.flatMap((entry, k) => (k ? [item.join, entry] : [entry])), depth));
      return joined.length ? joined : [[null]];
    }));
  };
  return { texts, lists, restart: () => { steps = 0; cut = false; }, isCut: () => cut };
}

const plain = chunks => (chunks.every(Boolean) ? chunks.map(chunk => chunk.text).join('') : null);

function region(kind, chunks, from, filler) {
  const own = [];
  let text = '';
  for (const chunk of chunks) {
    if (chunk) own.push({ start: text.length, chunk });
    text += chunk ? chunk.text : filler;
  }
  const starts = [0];
  for (let i = from; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1 - from);
  const at = (line, column) => {
    const begin = from + starts[line - 1];
    const index = begin + [...text.slice(begin, begin + (column - 1) * 2)].slice(0, column - 1).join('').length;
    const { start, chunk } = own.findLast(item => item.start <= index) ?? own[0];
    const offset = index - start;
    const points = [...chunk.text.slice(0, offset)].length;
    const [at, row, col, exact] = chunk.runs.findLast(run => run[0] <= points) ?? chunk.runs[0];
    return { line: row, column: col + (exact ? points - at : 0) };
  };
  return { language: kind, extension: extensions[kind], text: text.slice(from), line: own[0].chunk.runs[0][1], at };
}

export const program = (kind, chunks) => region(kind, chunks, 0, '');

export function read(tables) {
  const { texts, lists, restart, isCut } = follow(tables);
  const programs = [], known = new Set();
  const add = (kind, chunks, from = 0, mark = {}) => {
    const text = chunks.map(chunk => chunk?.text ?? ' x ').join('');
    if (!signs[kind].test(text) || (kind === 'sql' && !isSql(text)) || (mark.guessed && !guessable.test(text))) return;
    const key = JSON.stringify([kind, from, mark, chunks.map(chunk => chunk && [chunk.runs[0], chunk.text.length])]);
    if (known.has(key)) return;
    known.add(key);
    const pieces = kind === 'javascript' && !chunks.every(Boolean) ? chunks.filter(chunk => chunk && signs[kind].test(chunk.text) && guessable.test(chunk.text)) : [];
    programs.push([
      ...(chunks.every(Boolean) ? [''] : fillers).map(filler => ({ ...region(kind, chunks, from, filler), ...mark })),
      ...pieces.map(chunk => ({ ...region(kind, [chunk], 0, ''), ...mark, piece: true })),
    ]);
  };
  const each = (kind, node, mark) => { for (const chunks of texts(node)) add(kind, chunks, 0, mark); };
  const examine = ({ language: kind, of: node, argv, input, unproven, value }) => {
    if (kind) { each(kind, node, { ...(unproven && { unproven }), ...(value && { value }) }); return; }
    const words = argv.flatMap(item => (item?.spread !== undefined ? (item.spread && lists(item.spread, 0)[0]) ?? [item.spread] : [item]));
    const values = words.map(item => texts(item));
    const names = values.map(list => [...new Set(list.map(plain).filter(value => value !== null && !/\s/.test(value)).map(base))]);
    const literals = values.map(list => (list.length === 1 ? plain(list[0]) : null));
    const k = names.findIndex(list => list.some(name => language(name) || databases.has(name)));
    if (k < 0) {
      const flag = literals.findIndex(value => /^(-[ce]|--eval)$/.test(value));
      if (flag > 0 && names[flag - 1].length === 0) for (const chunks of values[flag + 1] ?? []) add(literals[flag] === '-c' ? 'python' : 'javascript', chunks, 0, { guessed: true });
      return;
    }
    for (const name of names[k].filter(item => language(item) || databases.has(item))) {
      if (databases.has(name)) {
        for (const word of [...words.slice(k + 1), input]) if (word) each('sql', word);
        continue;
      }
      const args = literals.slice(k + 1).map(value => ({ value: value ?? '$', literal: value !== null }));
      const { role, index, from } = locateProgram(language(name), name, args);
      if (role === 'program' && values[k + 1 + index]) for (const chunks of values[k + 1 + index]) add(language(name), chunks, from);
      if (role === 'code' && input) each(language(name), input);
    }
  };
  for (const sink of tables.sinks) {
    restart();
    const before = programs.length;
    examine(sink);
    if (isCut() && programs.length > before) programs.push(programs.at(-1).map(variant => ({ ...variant, language: 'none' })));
  }
  return programs;
}
