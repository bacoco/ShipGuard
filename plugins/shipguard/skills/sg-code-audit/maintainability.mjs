#!/usr/bin/env node
// Read only explicitly supplied snapshots. Nothing in an EDN file is a command or a path to open.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { MAX_METRICS_BYTES, parseMetrics } from './metrics-edn.mjs';

const round = n => Math.round(n * 10_000) / 10_000;
const count = n => Number.isSafeInteger(n) && n >= 0;
const label = s => typeof s === 'string' && s.trim() && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(s);

function requireData(ok, reason) {
  if (!ok) throw new Error(reason);
}

function functionRow({ namespace, name, complexity, coverage, crap }) {
  requireData(label(namespace) && label(name) && count(complexity) && complexity > 0, 'Invalid function');
  requireData(coverage === null || (Number.isFinite(coverage) && coverage >= 0 && coverage <= 100), 'Invalid coverage');
  // Crapper serializes both the coverage percentage and the computed score to four decimals.
  const raw = coverage === null ? null : complexity ** 2 * (1 - coverage / 100) ** 3 + complexity;
  requireData(raw === null ? crap === null : Number.isFinite(crap) && Math.abs(raw - crap) <= 0.000051,
    'Inconsistent CRAP score');
  // Upstream also emits 0 when a coverage run fails or the report omits a function.
  const reason = coverage === null ? 'no_coverage' : coverage === 0 ? 'ambiguous_zero' : null;
  const score = reason ? null : crap;
  return { namespace, name, complexity, coverage, reportedCrap: crap, score, reason };
}

function functions({ entries }) {
  // Crapper writes {:entries []} when the scanned files contain no functions.
  requireData(Array.isArray(entries), 'Expected Crapper entries');
  return entries.map(functionRow);
}

const identity = row => JSON.stringify([row.namespace, row.name]);
function index(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = identity(row);
    map.set(key, map.has(key) ? null : row);
  }
  return map;
}

function compare(rows, base) {
  const previous = index(base);
  const current = index(rows);
  for (const row of rows) {
    const key = identity(row);
    const old = previous.get(key);
    if (!current.get(key) || old === null) row.comparison = 'ambiguous';
    else if (!old) row.comparison = 'unmatched';
    else if (old.score === null || row.score === null) row.comparison = 'unscored';
    else {
      row.delta = round(row.score - old.score);
      row.comparison = row.delta > 0 ? 'increased' : row.delta < 0 ? 'decreased' : 'stable';
    }
  }
  return { functions: base.length, baseOnly: base.filter(r => !current.has(identity(r))).length };
}

function summarize(rows) {
  const scores = rows.map(r => r.score).filter(n => n !== null).sort((a, b) => a - b);
  const n = scores.length;
  const middle = Math.floor(n / 2);
  return {
    functions: rows.length, scored: n, unknown: rows.length - n,
    mean: n ? round(scores.reduce((sum, s) => sum + s, 0) / n) : null,
    median: n ? round((scores[middle] + scores[Math.floor((n - 1) / 2)]) / 2) : null,
    below10: scores.filter(s => s < 10).length, atLeast30: scores.filter(s => s >= 30).length,
  };
}

function span({ file, 'start-line': start, 'end-line': end }) {
  requireData(label(file) && count(start) && start >= 1 && count(end) && end >= start, 'Invalid source span');
  return { file, start, end };
}

function duplicates({ candidates }) {
  requireData(Array.isArray(candidates), 'Expected Dryer candidates');
  return candidates.map(({ score, left, right }) => {
    requireData(Number.isFinite(score) && score >= 0 && score <= 1, 'Invalid similarity');
    return { score, left: span(left), right: span(right) };
  });
}

function mutations({ version, namespace, forms, 'tested-at': testedAt }) {
  requireData(version === 1 && label(namespace) && Array.isArray(forms), 'Expected Mutator v1 forms');
  return forms.map(({ id, file, line, 'end-line': end, killed, survived, uncovered, sites }) => {
    const executed = killed + survived;
    requireData(label(id) && [killed, survived, uncovered, sites].every(count)
      && executed + uncovered <= sites, 'Invalid mutation counts or identity');
    return {
      namespace, id, ...span({ file, 'start-line': line, 'end-line': end }),
      snapshotTestedAt: label(testedAt) ? testedAt : null, reportedKilled: killed, survived, uncovered, sites,
      pending: sites - executed - uncovered, score: executed ? round(killed / executed) : null,
    };
  });
}

function* mutationFiles(root, gaps, folder = 'mutate') {
  const dir = join(root, folder);
  try {
    requireData(lstatSync(root).isDirectory() && lstatSync(dir).isDirectory(), 'Expected a mutation directory');
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const path = folder + '/' + entry.name;
      if (!label(entry.name) || entry.isSymbolicLink()) {
        gaps.push({ role: 'current', file: folder, reason: 'Skipped link or invalid name' });
      } else if (entry.isDirectory()) yield* mutationFiles(root, gaps, path);
      else if (entry.name.endsWith('.edn')) yield path;
    }
  } catch (error) {
    gaps.push({ role: 'current', file: folder, reason: error.code ?? error.message });
  }
}

function analyze(dir, base) {
  const sources = [], gaps = [];
  function read(file, decode, role = 'current') {
    const root = role === 'current' ? dir : base;
    const path = join(root, file);
    try {
      requireData(lstatSync(root).isDirectory(), 'Expected a snapshot directory');
      const stat = lstatSync(path);
      requireData(stat.isFile() && stat.size <= MAX_METRICS_BYTES, 'Expected a regular file up to 16 MiB');
      const bytes = readFileSync(path);
      const data = decode(parseMetrics(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      sources.push({ role, file, sha256: createHash('sha256').update(bytes).digest('hex') });
      return data;
    } catch (error) {
      gaps.push({ role, file, reason: error.code ?? error.message });
      return null;
    }
  }

  const rows = read('crap.edn', functions);
  const previous = base && read('crap.edn', functions, 'base');
  const comparison = rows && previous ? compare(rows, previous) : null;
  rows?.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const pairs = read('dry.edn', duplicates);
  const forms = [];
  const priorGaps = gaps.length;
  for (const file of mutationFiles(dir, gaps)) {
    for (const form of read(file, mutations) ?? []) forms.push(form);
  }
  if (!forms.length && priorGaps === gaps.length) {
    gaps.push({ role: 'current', file: 'mutate', reason: 'No mutation forms' });
  }
  return {
    reportOnly: true, revision: 'unverified', sources, gaps,
    crapper: rows && { summary: summarize(rows), comparison, rows }, dryer: pairs, mutator: forms.length ? forms : null,
  };
}

function printScores(crapper) {
  const s = crapper.summary;
  console.log(`CRAP | ${s.scored}/${s.functions} scored | mean ${s.mean ?? '-'} | median ${s.median ?? '-'} | <10: ${s.below10} | >=30: ${s.atLeast30}`);
  if (crapper.comparison) {
    const { functions, baseOnly } = crapper.comparison;
    console.log(`CRAP base | ${functions} functions | ${baseOnly} absent from current snapshot`);
  }
  for (const r of crapper.rows) {
    const change = r.delta == null ? r.comparison : `delta ${r.delta > 0 ? '+' : ''}${r.delta}`;
    const coverage = r.coverage === null ? 'n/a' : r.coverage + '%';
    console.log(`  ${r.namespace}/${r.name}  CC ${r.complexity}  coverage ${coverage}  CRAP ${r.score ?? r.reason}  ${change ?? ''}`.trimEnd());
  }
}

const location = s => `${s.file}:${s.start}-${s.end}`;
function printReport({ crapper, dryer, mutator, gaps }) {
  console.log('Maintainability | advisory only | snapshot revisions unverified');
  if (crapper) printScores(crapper);
  if (dryer) {
    console.log(`Dryer | ${dryer.length} candidate pair(s)`);
    for (const p of dryer) console.log(`  ${p.score}  ${location(p.left)} <> ${location(p.right)}`);
  }
  if (mutator) {
    console.log('Mutator | upstream kills can include timeouts and compile errors | score excludes uncovered and pending');
    for (const m of mutator) {
      console.log(`  ${location(m)} ${m.id}  reported killed ${m.reportedKilled}  survived ${m.survived}  uncovered ${m.uncovered}  pending ${m.pending}  score ${m.score ?? 'n/a'}`);
    }
  }
  for (const gap of gaps) console.log(`Unavailable | ${gap.role} ${gap.file} | ${gap.reason}`);
}

const usage = 'Usage: shipguard.mjs maintainability DIR [--base=DIR] [--json]';
try {
  const { positionals, values } = parseArgs({
    options: { base: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' } },
    allowPositionals: true,
  });
  if (values.help) console.log(usage + '\nDIR contains .metrics files. --base compares only CRAP by namespace and name.');
  else {
    requireData(positionals.length === 1 && positionals[0] && values.base !== '', usage);
    const report = analyze(resolve(positionals[0]), values.base && resolve(values.base));
    if (values.json) console.log(JSON.stringify(report, null, 2));
    else printReport(report);
    if (!report.crapper && !report.dryer && !report.mutator) process.exitCode = 3;
  }
} catch (error) {
  console.error('maintainability: ' + error.message);
  process.exitCode = 3;
}
