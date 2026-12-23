import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import * as javascript from './lib/javascript.mjs';
import * as rust from './lib/rust.mjs';
import * as shell from './lib/shell.mjs';
import * as compose from './lib/compose.mjs';
import * as embedded from './lib/embedded.mjs';
import * as searched from './lib/searched.mjs';
import * as sql from './lib/sql.mjs';
import * as json from './lib/json.mjs';
import * as markdown from './lib/markdown.mjs';
import { feed } from './lib/feed.mjs';
import { needed } from './lib/needed.mjs';
import { say } from './lib/position.mjs';

const here = import.meta.dirname;
const manifest = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const MAX_BYTES = 8 * 1024 * 1024;
const languages = {
  '.py': 'python', '.pyi': 'python', '.yaml': 'yaml', '.yml': 'yaml', '.sh': 'shell', '.bash': 'shell',
  '.rs': 'rust', '.sql': 'sql', '.json': 'json', '.md': 'markdown', '.markdown': 'markdown',
  '.css': 'css', '.toml': 'toml', '.swift': 'swift', '.html': 'html', '.htm': 'html', '.svg': 'svg',
  ...Object.fromEntries(javascript.extensions.map(extension => [extension, 'javascript'])),
};
const named = /^(docker|container)file(\.[^/]+)?$|\.dockerfile$/i;
const dockerfile = /^(?:[ \t\r]*(?:#[^\n]*)?\n)*[ \t]*(?:FROM|ARG)\s/i;
const categories = { python: 'code', javascript: 'code', shell: 'code', rust: 'code', sql: 'code', yaml: 'parameters', json: 'parameters', markdown: 'documentation' };
const interpreters = { python: 'python', python3: 'python', node: 'javascript', sh: 'shell', bash: 'shell', dash: 'shell' };
const precedence = { failed: 5, unavailable: 5, missing: 4, invalid: 4, indeterminate: 4, uncovered: 4, violations: 2, clean: 1 };
const rank = status => precedence[status] ?? 5;

function interpreter(text) {
  if (!text.startsWith('#!')) return null;
  const words = text.slice(2, text.indexOf('\n') < 0 ? undefined : text.indexOf('\n')).trim().split(/\s+/);
  const program = basename(words[0] ?? '');
  const name = program === 'env' ? words.slice(1).find(word => !word.startsWith('-')) : program;
  return interpreters[(name ?? '').replace(/[0-9.]+$/, '') === 'python' ? 'python' : name] ?? null;
}

function inspect(path) {
  let bytes, mode;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return { path, category: null, status: 'uncovered', reason: say('not-regular') };
    if (stat.size > MAX_BYTES) return { path, category: null, status: 'uncovered', reason: say('too-large', { bytes: MAX_BYTES }) };
    mode = stat.mode;
    bytes = readFileSync(path);
  } catch (error) {
    return { path, category: null, status: error.code === 'ENOENT' ? 'missing' : 'failed', reason: error.code ?? error.message };
  }
  const entry = { path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {
    return { ...entry, language: null, category: null, status: 'uncovered', reason: say('not-utf8') };
  }
  const extension = extname(path).toLowerCase();
  const language = languages[extension] ?? (named.test(basename(path)) && (extension === '' || extension === '.dockerfile' || dockerfile.test(text)) ? 'dockerfile' : extension === '' ? interpreter(text) : null);
  if (!language) return { ...entry, language: null, category: null, status: 'uncovered', reason: say('no-analyzer', { extension: extension || say('no-extension') }) };
  if (searched.formats.includes(language)) return { ...entry, language, category: null, text };
  const category = categories[language];
  if (category !== 'code' && text.startsWith('#!')) return { ...entry, language, category, status: 'indeterminate', reason: say('interpreter-line', { category }) };
  if (category !== 'code' && mode & 0o111) return { ...entry, language, category, status: 'indeterminate', reason: say('executable', { category }) };
  const composed = language === 'yaml' && /(^|[._-])compose([._-]|$)/i.test(basename(path, extname(path)));
  return { ...entry, language, category, composed, extension: languages[extension] ? extension : '.js', text };
}

function python(units) {
  if (!units.length) return [];
  const input = JSON.stringify(units.map(({ language, text, composed = false }) => ({ language, text, composed })));
  const run = feed('python3', ['-I', '-B', join(here, 'python', 'analyze.py')], input, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 120000 });
  if (run.error?.code === 'ENOENT') return units.map(() => ({ status: 'unavailable', reason: say('python-missing') }));
  if (run.error || run.status !== 0) return units.map(() => ({ status: 'failed', reason: say('python-failed', { error: (run.error?.message ?? run.stderr).trim().split('\n').pop() }) }));
  return JSON.parse(run.stdout).map(({ commands, programs, ...result }) => {
    if (programs) return { ...result, programs: embedded.read(programs) };
    if (!commands?.length) return result;
    const { status, reason, regions } = compose.read(commands);
    return { ...result, regions, ...(rank(status) > rank(result.status) ? { status, reason } : {}) };
  });
}

async function single(unit) {
  try {
    if (unit.language === 'javascript') return await javascript.analyze(unit.text, unit.extension);
    if (unit.language === 'javascript-program') return (await javascript.program(unit.text)) ?? { status: 'unavailable', reason: say('typescript-missing') };
    if (unit.language === 'markdown') return await markdown.analyze(unit.text);
    if (unit.language === 'rust') return rust.analyze(unit.text);
    if (unit.language === 'shell') return { ...shell.analyze(unit.text, Boolean(unit.program)), programs: compose.programs(unit.text) };
    if (unit.language === 'sql') return sql.analyze(unit.text);
    if (unit.language === 'json') return json.analyze(unit.text);
    if (searched.formats.includes(unit.language)) return searched.analyze(unit.language, unit.text);
    if (unit.language === 'none') return { status: 'uncovered' };
  } catch (error) {
    return { status: 'failed', reason: say('analyzer-failed', { language: unit.language, error: error.message }) };
  }
  return { status: 'failed', reason: say('no-analyzer', { extension: unit.language }) };
}

async function analyzeUnits(units) {
  const native = units.filter(unit => ['python', 'yaml', 'python-program'].includes(unit.language));
  const results = new Map(python(native).map((result, index) => [native[index], result]));
  for (const unit of units) if (!results.has(unit)) results.set(unit, await single(unit));
  return units.map(unit => results.get(unit));
}

function merge(entry, part, label, region = null, language = entry.language) {
  const shift = item => (region ? { ...item, ...region.at(item.line, item.column) } : item);
  const found = (part.findings ?? []).map(item => ({ ...item, language })).sort((a, b) => a.line - b.line || a.column - b.column);
  for (const item of region ? needed(region.text, found, !region.program) : found) entry.findings.push({ ...shift(item), language });
  for (const item of part.inventory ?? []) entry.inventory.push(shift(item));
  if (rank(part.status) > rank(entry.status)) {
    entry.status = part.status;
    entry.reason = part.reason ? `${label}${part.reason}` : undefined;
  }
}

const blockLanguages = [['python', '.py', false], ['javascript', '.js', false], ['shell', '.sh', false], ['sql', '.sql', true], ['rust', '.rs', true]];
const executed = new Set(['comment', 'shebang', 'docstring']);
const written = /^(--|\/\/|\/\*)(\s|$)/u;

function place(region, parent) {
  const own = region.at ?? ((line, column) => ({ line: region.line + line - 1, column: column + (region.offsets[line - 1] ?? 0) }));
  if (!parent) return { ...region, at: own };
  const at = (line, column) => {
    const inner = own(line, column);
    return parent.at(inner.line, inner.column);
  };
  return { ...region, line: parent.at(region.line, 1).line, at };
}

function descend(entry, { regions = [], blocks = [], programs = [] }, parent) {
  return [
    ...programs.flatMap(variants => {
      const program = { read: false, entry, place: place(variants[0], parent).at(1, 1) };
      return variants.map(variant => ({ entry, ...variant, ...place(variant, parent), region: { ...place(variant, parent), program: true }, program }));
    }),
    ...regions.map(region => ({ entry, ...place(region, parent), region: place(region, parent) })),
    ...blocks.flatMap(block => blockLanguages.map(([language, extension, spaced]) => ({ entry, language, extension, spaced, text: block.text, block: place(block, parent) }))),
  ];
}

async function run(args) {
  const identity = { name: manifest.name, version: manifest.version };
  if (!args.length || args.some(arg => arg.startsWith('-'))) return { code: 3, report: { schema: 'pdd-analyzers/1', analyzer: identity, error: say('usage') } };
  const entries = args.map(inspect).map(entry => ({ findings: [], inventory: [], ...entry }));
  const pending = entries.filter(entry => entry.text !== undefined);
  const results = await analyzeUnits(pending);
  let work = [];
  pending.forEach((entry, index) => {
    const { regions, blocks, programs, ...result } = results[index];
    entry.status = 'clean';
    merge(entry, result, '');
    work = work.concat(descend(entry, { regions, blocks, programs }, null));
    if (entry.language === 'markdown') work.push(...['python-program', 'javascript-program'].map(language => ({ entry, language, text: entry.text, probe: true })));
  });
  const read = [];
  for (let depth = 0; work.length && depth < 4; depth++) {
    const outcomes = await analyzeUnits(work);
    const next = [];
    work.forEach((unit, index) => {
      const { regions, blocks, programs, ...outcome } = outcomes[index];
      if (unit.program) {
        if (!read.includes(unit.program)) read.push(unit.program);
        if (unit.program.read || !['clean', 'violations'].includes(outcome.status)) return;
        unit.program.read = !unit.piece;
        const found = outcome.findings.filter(item => item.rule === 'comment' || (executed.has(item.rule) && !unit.value));
        merge(unit.entry, { status: 'clean', ...(unit.unproven ? { inventory: found.map(item => ({ ...item, rule: undefined, kind: 'unproven-program' })) } : { findings: found }) }, '', unit.region, unit.language);
        if (unit.unproven) return;
        for (const item of descend(unit.entry, { programs: [...(programs ?? []), ...(regions ?? []).map(item => [item])] }, unit.region)) next.push(item);
      } else if (unit.probe) {
        const kind = unit.language === 'python-program' ? 'Python' : 'JavaScript';
        if (outcome.program) merge(unit.entry, { status: 'indeterminate', reason: say('program', { kind, line: outcome.line }) }, '');
        else if (outcome.status) merge(unit.entry, outcome, '');
      } else if (unit.block) {
        const lines = unit.text.split('\n');
        if ((outcome.findings ?? []).some(item => (item.rule === 'comment' || item.rule === 'shebang') && (!unit.spaced || written.test([...lines[item.line - 1] ?? ''].slice(item.column - 1).join(''))))) {
          merge(unit.entry, { status: 'indeterminate', reason: say('unlabeled', { line: unit.block.line, language: unit.language }) }, '');
        } else if (['unavailable', 'failed'].includes(outcome.status)) merge(unit.entry, outcome, '');
      } else {
        merge(unit.entry, outcome, say('embedded', { language: unit.language, line: unit.region.line }), unit.region, unit.language);
        for (const item of descend(unit.entry, { regions, blocks, programs }, unit.region)) next.push(item);
      }
    });
    work = next;
  }
  for (const unit of work) if (unit.program) read.push(unit.program);
  for (const { entry, place: { line, column } } of new Set(read.filter(program => !program.read))) entry.inventory.push({ kind: 'unread-program', line, column, length: 1 });
  for (const unit of work) if (!unit.program) merge(unit.entry, { status: 'indeterminate', reason: say('too-deep', { line: unit.line }) }, '');
  for (const entry of entries) {
    const known = new Map();
    for (const item of entry.findings) {
      const key = `${item.rule}:${item.line}:${item.column}`;
      known.set(key, { ...known.get(key), ...item });
    }
    entry.findings = [...known.values()];
    entry.findings.sort((a, b) => a.line - b.line || a.column - b.column);
    if (entry.text !== undefined) entry.findings = needed(entry.text, entry.findings);
    const told = new Set(entry.findings.map(item => `unproven-program:${item.line}:${item.column}`));
    entry.inventory = entry.inventory.filter(item => {
      const key = `${item.kind}:${item.line}:${item.column}`;
      return !/^un(proven|read)-program$/.test(item.kind) || (!told.has(key) && told.add(key));
    });
    if (entry.status === 'clean' && entry.findings.length) entry.status = 'violations';
  }
  const files = entries.map(({ text, extension, composed, ...entry }) => entry);
  const worst = Math.max(...files.map(file => rank(file.status)));
  return { code: worst === 5 ? 2 : worst === 4 ? 3 : worst === 2 ? 1 : 0, report: { schema: 'pdd-analyzers/1', analyzer: identity, files } };
}

const { code, report } = await run(process.argv.slice(2));
process.stdout.write(`${JSON.stringify(report)}\n`);
process.exitCode = code;
