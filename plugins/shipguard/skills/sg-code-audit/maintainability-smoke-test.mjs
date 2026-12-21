import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const plugin = resolve(import.meta.dirname, '../..');
const cli = join(plugin, 'cli/shipguard.mjs');
const fixtures = join(import.meta.dirname, 'fixtures/metrics');
const head = join(fixtures, 'head');
const base = join(fixtures, 'base');
const temp = mkdtempSync(join(tmpdir(), 'sg-metrics-'));
const env = { ...process.env };
delete env.SHIPGUARD_PLUGIN_ROOT;

function run(args, expected = 0, script = cli) {
  const cmd = spawnSync(process.execPath, [script, 'maintainability', ...args], { cwd: temp, env, encoding: 'utf8' });
  assert.ifError(cmd.error);
  assert.equal(cmd.status, expected, cmd.stderr + cmd.stdout);
  return cmd.stdout;
}
const json = (...args) => JSON.parse(run([...args, '--json']));
const entry = (name, cc) => `{:namespace "demo" :name "${name}" :complexity ${cc} :coverage 100 :crap ${cc}}`;
const snapshot = (...rows) => '{:entries [' + rows.join(' ') + ']}';

try {
  const args = [head, '--base=' + base];
  assert.match(run(args), /price  CC 93  coverage 97.2%  CRAP 93.1899  delta \+88.1868/);
  const report = json(...args);
  assert.equal(report.reportOnly, true);
  assert.equal(report.revision, 'unverified');
  assert.deepEqual(report.gaps, []);
  assert.equal(report.sources.length, 4);
  assert.ok(report.sources.every(s => /^[a-f0-9]{64}$/.test(s.sha256)));
  const { rows, summary } = report.crapper;
  assert.deepEqual(summary, { functions: 4, scored: 2, unknown: 2, mean: 47.595, median: 47.595, below10: 1, atLeast30: 1 });
  assert.equal(rows[0].comparison, 'increased');
  assert.equal(rows[1].comparison, 'stable');
  assert.equal(rows[1].score, 2);
  assert.deepEqual(rows.slice(2).map(r => [r.reason, r.score]), [['no_coverage', null], ['ambiguous_zero', null]]);
  assert.equal(rows[3].reportedCrap, 30);
  assert.equal(report.dryer[0].score, 0.89);
  assert.deepEqual(report.dryer[0].right, { file: 'receipt.py', start: 21, end: 29 });
  assert.equal(report.mutator[0].score, 0.5);
  assert.equal(report.mutator[0].reportedKilled, 1);
  assert.equal(report.mutator[0].survived, 1);
  assert.match(run(args), /timeouts and compile errors/);
  assert.equal(report.mutator[0].uncovered, 1);
  assert.deepEqual(readdirSync(temp), []); // No project scaffolding or audit report.
  assert.deepEqual(json(...args), report);
  const copy = join(temp, 'shipguard.mjs');
  copyFileSync(cli, copy);
  assert.deepEqual(JSON.parse(run([...args, '--json', '--plugin-root=' + plugin], 0, copy)), report);

  writeFileSync(join(temp, 'crap.edn'), snapshot(entry('a', 30), entry('b', 10), entry('a', 11)));
  const partial = json('.', '--base=.');
  assert.equal(partial.gaps.length, 2);
  assert.equal(partial.sources[1].role, 'base');
  assert.equal(partial.crapper.summary.below10, 0);
  assert.equal(partial.crapper.summary.atLeast30, 1);
  assert.equal(partial.crapper.summary.median, 11);
  assert.equal(partial.crapper.rows[0].comparison, 'ambiguous');
  assert.equal(partial.crapper.rows[0].delta, undefined);
  const changedScope = json('.', '--base=' + base).crapper;
  assert.equal(changedScope.comparison.baseOnly, 2);
  assert.equal(changedScope.rows[2].comparison, 'unmatched');
  assert.equal(json(base, '--base=' + head).crapper.rows[0].comparison, 'decreased');

  const file = join(temp, 'crap.edn');
  writeFileSync(file, '{:entries [{:namespace "demo" :name "a" :complexity 38 :coverage nil :crap nil}]}');
  const unknown = json('.', '--base=.').crapper;
  assert.equal(unknown.summary.mean, null);
  assert.equal(unknown.summary.median, null);
  assert.equal(unknown.rows[0].complexity, 38);
  assert.equal(unknown.rows[0].comparison, 'unscored');
  assert.match(run(['.']), /CC 38  coverage n\/a  CRAP no_coverage/);
  assert.equal(json(head, '--base=missing').crapper.comparison, null);
  assert.match(run([base]), /CRAP 5.0031/);

  writeFileSync(file, '{:entries []}\n'); // Crapper output when no function was found.
  assert.match(run(['.']), /CRAP \| 0\/0 scored \| mean - \| median -/);
  const none = json('.', '--base=' + base);
  assert.equal(none.gaps.some(g => g.file === 'crap.edn'), false);
  assert.deepEqual(none.crapper.summary, { functions: 0, scored: 0, unknown: 0, mean: null, median: null, below10: 0, atLeast30: 0 });
  assert.deepEqual(none.crapper.comparison, { functions: 2, baseOnly: 2 });
  assert.equal(json(base, '--base=.').crapper.rows[0].comparison, 'unmatched');
  for (const bad of ['{}', '{:entries nil}', '{:entries {}}']) {
    writeFileSync(file, bad);
    assert.equal(JSON.parse(run(['.', '--json'], 3)).crapper, null);
  }

  for (const bad of [snapshot(entry('x', 3).replace(':crap 3', ':crap 30')),
    snapshot(entry('x', 3).replace('100', '101')), '{:entries [#=(exec)]}', '{:entries []} extra']) {
    writeFileSync(file, bad);
    const invalid = JSON.parse(run(['.', '--json'], 3));
    assert.equal(invalid.crapper, null);
    assert.equal(invalid.sources.length, 0);
    assert.equal(readFileSync(file, 'utf8'), bad);
  }
  mkdirSync(join(temp, 'mutate'));
  const mutant = join(temp, 'mutate/z.edn');
  writeFileSync(mutant, '{:version 1 :namespace "demo" :forms []}');
  run(['.'], 3);
  const original = readFileSync(join(head, 'mutate/demo/invoice.edn'), 'utf8');
  writeFileSync(mutant, original.replace(':sites 3', ':sites 2'));
  run(['.'], 3);
  writeFileSync(mutant, original.replace(':killed 1 :survived 1', ':killed 0 :survived 0'));
  if (process.platform !== 'win32') {
    symlinkSync(head, join(temp, 'mutate/aaa'));
    symlinkSync(join(head, 'dry.edn'), join(temp, 'dry.edn'));
  }
  const sparse = json('.');
  assert.equal(sparse.dryer, null);
  assert.equal(sparse.mutator[0].pending, 2);
  assert.equal(sparse.mutator[0].score, null);
  assert.equal(sparse.mutator.length, 1);
  assert.match(run(['--help']), /--base/);
  run(['--bogus'], 3);
  run([head, '--plugin-root='], 3);
  run([head, '--plugin-root=missing'], 2);
  run(['missing', '--base=' + base], 3);
  const empty = join(temp, 'empty');
  mkdirSync(empty);
  writeFileSync(join(empty, 'dry.edn'), '{:candidates []}');
  assert.deepEqual(json(empty).dryer, []);
  writeFileSync(join(empty, 'dry.edn'), '{:candidates [{:score 1.5}]}');
  run([empty], 3);
  run([head, '--base='], 3);

  // Keyword statuses in Mutator outcomes must never masquerade as Crapper function names.
  const kwBase = join(temp, 'kw-base');
  const kwHead = join(temp, 'kw-head');
  mkdirSync(kwBase);
  mkdirSync(kwHead);
  writeFileSync(join(kwBase, 'crap.edn'), snapshot(entry('killed', 1)));
  writeFileSync(join(kwHead, 'crap.edn'), '{:entries [{:namespace "demo" :name :killed :complexity 2 :coverage 100 :crap 2}]}');
  writeFileSync(join(kwHead, 'dry.edn'), '{:candidates []}');
  const kwReport = json(kwHead, '--base=' + kwBase);
  assert.equal(kwReport.crapper, null);
  assert.deepEqual(kwReport.dryer, []);
  assert.ok(kwReport.gaps.some(g => g.role === 'current' && g.file === 'crap.edn'));
  writeFileSync(join(kwHead, 'crap.edn'), snapshot(entry('killed', 2)));
  const strReport = json(kwHead, '--base=' + kwBase);
  assert.equal(strReport.crapper.rows[0].name, 'killed');
  assert.equal(strReport.crapper.rows[0].delta, 1);

  // Directories starting with "--" passed after "--" must be treated as data paths, not CLI options.
  for (const dashName of ['--plugin-root=missing', '--help']) {
    const dashDir = join(temp, dashName);
    mkdirSync(dashDir);
    writeFileSync(join(dashDir, 'crap.edn'), snapshot(entry('ok', 2)));
    const dashReport = JSON.parse(run(['--json', '--', dashName]));
    assert.equal(dashReport.crapper.rows[0].name, 'ok');
    assert.equal(dashReport.crapper.rows[0].score, 2);
  }
  console.log('Maintainability CLI passed: real entry point, deltas, uncertain coverage, duplicates, mutations and incomplete inputs.');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
