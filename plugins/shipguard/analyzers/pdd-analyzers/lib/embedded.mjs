import { follow } from './follow.mjs';
import { base, extensionOf, language, locateProgram } from './shell.mjs';

const extensions = { ...extensionOf, sql: '.sql' };
export const clients = new Set(['psql', 'sqlite3', 'mysql', 'mariadb', 'duckdb']);
const launchers = new Set(['env', 'exec', 'command', 'nohup', 'sudo', 'doas', 'nice', 'ionice', 'time', 'timeout', 'stdbuf', 'setsid']);
export const signs = { sql: /--|\/\*/, javascript: /\/\/|\/\*|^#!/, python: /#|["']/, shell: /#|<<|\/\/|\/\*|--/ };
const fillers = { sql: ['$x'], shell: ['$x'], python: ['x', '', ';'], javascript: [' $x ', '', ';'] };
const guessable = { test: text => text.includes('\n') && /[=(]/.test(text) };
const typed = /^(\s|\(|--[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*[A-Z]{3,}\b/;
const verb = /^[\s;(]*(SELECT|VALUES|WITH|INSERT|UPDATE|DELETE|REPLACE|MERGE|CREATE|ALTER|DROP|TRUNCATE|PRAGMA|EXPLAIN|ANALYZE|VACUUM|REINDEX|ATTACH|DETACH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|SET|SHOW|GRANT|REVOKE|LOCK|COPY|CALL|REFRESH|COMMENT)\b/i;
const words = /[A-Za-z_][\w$]*|'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\s+|[\s\S]/g;
const reserved = new Set(`ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND ANY ARRAY AS ASC AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT CONCURRENTLY CONFLICT CONSTRAINT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER
CURSOR DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FETCH FILTER FIRST FOLLOWING FOR FOREIGN FROM FULL FUNCTION GENERATED GROUP HAVING IF IGNORE IMMEDIATE IMMUTABLE IN INDEX
INHERITS INITIALLY INNER INSERT INSTEAD INTERSECT INTERVAL INTO IS ISNULL JOIN KEY LANGUAGE LAST LATERAL LEFT LIKE ILIKE LIMIT LOCK MATCH MATERIALIZED MERGE NATURAL NO NOT NOTHING NOTNULL NOWAIT NULL NULLS OF OFFSET ON ONLY OR ORDER OUTER OVER PARTITION PERSISTENT PLAN
PRAGMA PRECEDING PRECISION PRIMARY PROCEDURE QUERY RECURSIVE REFERENCES REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RETURNS RIGHT ROLLBACK ROW ROWS SAVEPOINT SCHEMA SELECT SEQUENCE SET SHARE SKIP LOCKED STORED STRICT TABLE TEMP TEMPORARY THEN TIES TIME TIMESTAMP TO TRANSACTION TRIGGER
TRUNCATE TYPE UNBOUNDED UNION UNIQUE UNLOGGED UPDATE USING VACUUM VALUES VIEW VIRTUAL VOLATILE WHEN WHERE WINDOW WITH WITHOUT ZONE`.split(/\s+/));
const name = '["`\\[]?[\\w$]+["`\\]]?(\\s*\\.\\s*["`\\[]?[\\w$]+["`\\]]?)*';
const structure = new RegExp([
  `^[\\s;(]*(SELECT\\s[\\s\\S]*\\sFROM\\s+[("\`\\[\\w$%{:@]`, `SELECT\\s+(DISTINCT\\s+)?(\\d[\\w.]*|''|\\*|\\$\\w+|\\w+\\s*\\([^;]*\\))\\s*(AS\\s+\\w+\\s*)?($|[,;)+*/<>=|-]|WHERE\\s|UNION\\s|LIMIT\\s)`,
  `INSERT\\s+(OR\\s+\\w+\\s+)?INTO\\s+${name}\\s*(\\(|AS\\s|VALUES\\s*\\(|SELECT\\s|DEFAULT\\s+VALUES)`, `REPLACE\\s+INTO\\s+${name}\\s*(\\(|VALUES|SELECT)`,
  `UPDATE\\s+(OR\\s+\\w+\\s+|ONLY\\s+)?${name}\\s+((AS\\s+)?\\w+\\s+)?SET\\s(?=\\s*[(]?["\`\\[]?[\\w$])[^=]*=`, `DELETE\\s+FROM\\s+(ONLY\\s+)?${name}\\s*((AS\\s+)?\\w+\\s*)?(;|$|WHERE\\s|USING\\s|RETURNING\\s)`,
  'MERGE\\s+INTO\\s', 'VALUES\\s*\\(', `WITH\\s+(RECURSIVE\\s+)?${name}\\s*(\\([^)]*\\)\\s*)?AS\\s+((NOT\\s+)?MATERIALIZED\\s*)?\\(`, `TRUNCATE\\s+TABLE\\s+${name}\\s*(;|$|CASCADE)`,
  `PRAGMA\\s+${name}\\s*(;|$|=|\\()`, 'EXPLAIN\\s+(QUERY\\s+PLAN\\s+|ANALYZE\\s+)?SELECT\\s', '(BEGIN|COMMIT|ROLLBACK)(\\s+(TRANSACTION|IMMEDIATE|EXCLUSIVE|DEFERRED))?\\s*;',
  `CREATE\\s+((OR\\s+REPLACE|TEMP|TEMPORARY|UNLOGGED|VIRTUAL)\\s+)*TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${name}\\s*(\\(|AS\\s|USING\\s|PARTITION\\s)`,
  `CREATE\\s+(UNIQUE\\s+)?INDEX\\s[\\s\\S]*\\sON\\s+${name}\\s*(\\(|USING\\s)`, `CREATE\\s+((OR\\s+REPLACE|TEMP|TEMPORARY|MATERIALIZED)\\s+)*VIEW\\s[\\s\\S]*\\sAS\\s`,
  'CREATE\\s+((OR\\s+REPLACE|TEMP|TEMPORARY|CONSTRAINT)\\s+)*TRIGGER\\s[\\s\\S]*\\sON\\s', 'CREATE\\s+(OR\\s+REPLACE\\s+)?(FUNCTION|PROCEDURE)\\s[^(]*\\(',
  `CREATE\\s+(SCHEMA|TYPE|SEQUENCE|EXTENSION|DOMAIN)\\s+(IF\\s+NOT\\s+EXISTS\\s+)?${name}\\s*(;|$|AS\\s|WITH\\s|START\\s)`,
  `ALTER\\s+TABLE\\s+(IF\\s+EXISTS\\s+|ONLY\\s+)*${name}\\s+(ADD|DROP|RENAME|ALTER|SET|OWNER|ENABLE|DISABLE|ATTACH|DETACH)\\s`,
  `DROP\\s+(TABLE|INDEX|VIEW|TRIGGER|FUNCTION|SCHEMA|TYPE|SEQUENCE)\\s+(IF\\s+EXISTS\\s+)?${name}\\s*(;|$|,|\\(|CASCADE))`,
].join('|'), 'i');

export function isSql(text, certain = false) {
  const bare = text.replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, all => (all[0] === "'" ? "''" : ' '));
  if (!structure.test(bare) && !(certain && verb.test(bare))) return false;
  let row = 0;
  for (const [word] of bare.matchAll(words)) {
    if (/^\s/.test(word)) continue;
    row = /^[A-Za-z_]/.test(word) && !reserved.has(word.toUpperCase()) ? row + 1 : 0;
    if (row > 2) return false;
  }
  return true;
}

function region(kind, chunks, from, filler) {
  const own = [];
  let text = '';
  for (const chunk of chunks) {
    if (chunk) own.push({ start: text.length, chunk });
    text += chunk ? chunk.text : filler;
  }
  let map = null;
  const at = (line, column) => {
    if (!map) {
      map = { starts: [from], places: [] };
      for (let i = from; i < text.length; i++) if (text[i] === '\n') map.starts.push(i + 1);
      for (const { start, chunk } of own) {
        let index = start, points = 0, run = 0;
        for (const character of chunk.text) {
          while (run + 1 < chunk.runs.length && chunk.runs[run + 1][0] <= points) run++;
          const [first, row, col, exact] = chunk.runs[run];
          map.places[index] = [row, col + (exact ? points - first : 0)];
          index += character.length;
          points++;
        }
      }
    }
    const begin = map.starts[line - 1];
    const index = begin + [...text.slice(begin, begin + (column - 1) * 2)].slice(0, column - 1).join('').length;
    const [row, col] = map.places[index] ?? own.findLast(item => item.start <= index)?.chunk.runs.at(-1).slice(1) ?? own[0].chunk.runs[0].slice(1);
    return { line: row, column: col };
  };
  return { language: kind, extension: extensions[kind], text: text.slice(from), line: own[0].chunk.runs[0][1], at };
}

export const program = (kind, chunks) => region(kind, chunks, 0, '');

export function commandAt(names, literals) {
  let start = 0;
  while (names[start]?.some(word => launchers.has(word))) {
    for (start++; /^(-|\w+=|[\d.]+[smhd]?$)/.test(literals[start] ?? ''); start++) {
      if (/^-(u|g|n|s|k|C|U)$/.test(literals[start]) && !/^-/.test(literals[start + 1] ?? '-') && !language(base(literals[start + 1]))) start++;
    }
  }
  return start;
}

const plain = ({ chunks }) => (chunks.every(Boolean) ? chunks.map(chunk => chunk.text).join('') : null);

export const unread = (line, column) => [{ language: 'none', text: '', line, at: () => ({ line, column }) }];

export function read(tables) {
  if (tables.lost) return [unread(1, 1)];
  const { texts, lists, local, restart, isCut } = follow(tables);
  const programs = [], known = new Map();
  const add = (kind, { chunks, doubt }, from = 0, mark = {}, certain = false) => {
    const text = chunks.map(chunk => chunk?.text ?? 'x').join('');
    if (!signs[kind].test(text) || (kind === 'sql' && !isSql(text, certain && !doubt)) || (mark.guessed && !guessable.test(text))) return;
    if (kind === 'javascript' && (doubt || !certain) && !/\S/.test(text.replace(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, ''))) return;
    const marks = { ...mark, ...(doubt && { unproven: true }) };
    const key = JSON.stringify([kind, from, mark, chunks.map(chunk => chunk && [chunk.runs[0], chunk.text.length])]);
    if (known.has(key) && (doubt || !known.get(key))) return;
    known.set(key, Boolean(doubt));
    const whole = chunks.every(Boolean);
    const pieces = kind === 'javascript' && !whole ? chunks.filter(chunk => chunk && signs[kind].test(chunk.text) && guessable.test(chunk.text)) : [];
    programs.push([
      ...(whole ? [''] : fillers[kind]).map(filler => ({ ...region(kind, chunks, from, filler), ...marks })),
      ...pieces.map(chunk => ({ ...region(kind, [chunk], 0, ''), ...marks, piece: true })),
    ]);
  };
  const each = (kind, node, mark, doubt = false) => { for (const item of texts(node)) add(kind, doubt ? { ...item, doubt } : item, 0, mark, kind !== 'sql'); };
  const examine = ({ language: kind, of: node, argv, input, unproven, value, strict, certain, on, method }) => {
    if (kind) {
      const own = on ? local(on, method) : false;
      for (const item of texts(node)) add(kind, { ...item, doubt: item.doubt || unproven || own || (strict && !typed.test(item.chunks.map(chunk => chunk?.text ?? 'x').join(''))) }, 0, value ? { value } : {}, certain);
      return;
    }
    let unsure = Boolean(unproven);
    const parts = argv.flatMap(item => {
      if (item?.spread === undefined) return [item];
      const [list] = lists(item.spread, 0);
      unsure ||= Boolean(list?.doubt);
      return list?.items ?? [item.spread];
    });
    const values = parts.map(item => texts(item));
    const names = values.map(list => [...new Set(list.map(plain).filter(word => word !== null && !/\s/.test(word)).map(base))]);
    parts.forEach((item, index) => {
      const [, hint] = /^(node|python|bash|sh)3?(?:js)?(?:_?(?:bin|path|exe|executable))?$/i.exec(item?.name ?? item?.attr ?? '') ?? [];
      if (hint && !names[index].length && !unproven) names[index].push(hint.toLowerCase());
    });
    const literals = values.map(list => (list.length === 1 ? plain(list[0]) : null));
    const k = names.findIndex(list => list.some(word => language(word) || clients.has(word)));
    if (k < 0) {
      const flag = literals.findIndex(word => /^(-[ce]|--eval)$/.test(word));
      if (flag > 0 && names[flag - 1].length === 0) for (const item of values[flag + 1] ?? []) add(literals[flag] === '-c' ? 'python' : 'javascript', { ...item, doubt: true }, 0, { guessed: true });
      return;
    }
    const start = commandAt(names, literals);
    const relayed = literals[k - 1] === '--' && literals.slice(0, k).some(word => word === 'exec' || word === 'run');
    unsure ||= start !== k && !relayed;
    for (const word of names[k].filter(item => language(item) || clients.has(item))) {
      if (clients.has(word)) {
        for (const item of [...parts.slice(k + 1), input]) if (item) each('sql', item, {}, unsure);
        continue;
      }
      const args = literals.slice(k + 1).map(item => ({ value: item ?? '$', literal: item !== null }));
      const { role, index, from } = locateProgram(language(word), word, args);
      if (role === 'program') for (const item of values[k + 1 + index] ?? []) add(language(word), unsure ? { ...item, doubt: true } : item, from, {}, true);
      if (role === 'code' && input) each(language(word), input, {}, unsure);
    }
  };
  for (const sink of [...tables.sinks].sort((a, b) => Boolean(a.unproven) - Boolean(b.unproven))) {
    restart();
    let lost = false;
    try { examine(sink); } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      lost = true;
    }
    if ((lost || isCut()) && !sink.unproven) programs.push(unread(...sink.at));
  }
  return programs;
}
