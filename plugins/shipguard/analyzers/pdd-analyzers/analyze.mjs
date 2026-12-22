import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { basename, extname, join } from 'node:path';
import * as javascript from './lib/javascript.mjs';
import * as rust from './lib/rust.mjs';
import * as shell from './lib/shell.mjs';
import * as sql from './lib/sql.mjs';
import * as json from './lib/json.mjs';

const here = import.meta.dirname;
const manifest = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
const MAX_BYTES = 8 * 1024 * 1024;
const languages = {
  '.py': 'python', '.pyi': 'python', '.yaml': 'yaml', '.yml': 'yaml', '.sh': 'shell', '.bash': 'shell',
  '.rs': 'rust', '.sql': 'sql', '.json': 'json',
  ...Object.fromEntries(javascript.extensions.map(extension => [extension, 'javascript'])),
};
const interpreters = { python: 'python', python3: 'python', node: 'javascript', sh: 'shell', bash: 'shell', dash: 'shell' };
const precedence = { failed: 5, unavailable: 5, missing: 4, invalid: 4, indeterminate: 4, uncovered: 4, violations: 2, clean: 1 };

function interpreter(text) {
  if (!text.startsWith('#!')) return null;
  const words = text.slice(2, text.indexOf('\n') < 0 ? undefined : text.indexOf('\n')).trim().split(/\s+/);
  const program = basename(words[0] ?? '');
  const name = program === 'env' ? words.slice(1).find(word => !word.startsWith('-')) : program;
  return interpreters[(name ?? '').replace(/[0-9.]+$/, '') === 'python' ? 'python' : name] ?? null;
}

function inspect(path) {
  let bytes;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return { path, status: 'uncovered', reason: 'not a regular file' };
    if (stat.size > MAX_BYTES) return { path, status: 'uncovered', reason: `larger than ${MAX_BYTES} bytes` };
    bytes = readFileSync(path);
  } catch (error) {
    return { path, status: error.code === 'ENOENT' ? 'missing' : 'failed', reason: error.code ?? error.message };
  }
  const entry = { path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {
    return { ...entry, language: null, status: 'uncovered', reason: 'not valid UTF-8 text' };
  }
  const extension = extname(path).toLowerCase();
  const language = languages[extension] ?? (extension === '' ? interpreter(text) : null);
  if (!language) return { ...entry, language: null, status: 'uncovered', reason: `no analyzer for ${extension || 'files without extension'}` };
  return { ...entry, language, extension: languages[extension] ? extension : '.js', text };
}

function python(entries) {
  const run = spawnSync('python3', ['-E', join(here, 'python', 'analyze.py')], {
    input: JSON.stringify(entries.map(({ language, text }) => ({ language, text }))),
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 120000,
  });
  if (run.error?.code === 'ENOENT') return entries.map(() => ({ status: 'unavailable', reason: 'python3 is not installed' }));
  if (run.error || run.status !== 0) return entries.map(() => ({ status: 'failed', reason: `python analyzer: ${(run.error?.message ?? run.stderr).trim().split('\n').pop()}` }));
  return JSON.parse(run.stdout);
}

async function run(args) {
  const identity = { name: manifest.name, version: manifest.version };
  if (!args.length || args.some(arg => arg.startsWith('-'))) return { code: 3, report: { schema: 'pdd-analyzers/1', analyzer: identity, error: 'usage: analyze.mjs <file>...' } };
  const entries = args.map(inspect);
  const native = entries.filter(entry => entry.language === 'python' || entry.language === 'yaml');
  const nativeResults = native.length ? python(native) : [];
  native.forEach((entry, index) => Object.assign(entry, nativeResults[index]));
  for (const entry of entries) {
    if (!entry.text || native.includes(entry)) continue;
    try {
      if (entry.language === 'javascript') Object.assign(entry, await javascript.analyze(entry.text, entry.extension));
      if (entry.language === 'rust') Object.assign(entry, rust.analyze(entry.text));
      if (entry.language === 'shell') Object.assign(entry, shell.analyze(entry.text));
      if (entry.language === 'sql') Object.assign(entry, sql.analyze(entry.text));
      if (entry.language === 'json') Object.assign(entry, json.analyze(entry.text));
    } catch (error) {
      Object.assign(entry, { status: 'failed', reason: `${entry.language} analyzer: ${error.message}` });
    }
  }
  const files = entries.map(({ text, extension, ...entry }) => ({ findings: [], inventory: [], ...entry }));
  const worst = Math.max(...files.map(file => precedence[file.status] ?? 5));
  return { code: worst === 5 ? 2 : worst === 4 ? 3 : worst === 2 ? 1 : 0, report: { schema: 'pdd-analyzers/1', analyzer: identity, files } };
}

const { code, report } = await run(process.argv.slice(2));
process.stdout.write(`${JSON.stringify(report)}\n`);
process.exitCode = code;
