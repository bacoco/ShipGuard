import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const plugin = join(dirname(fileURLToPath(import.meta.url)), '..');
const temp = mkdtempSync(join(tmpdir(), 'sg-copies-'));
const source = join(temp, "plugin's files");
const cli = join(source, 'cli', 'shipguard.mjs');
const groups = {
  'sg-visual-review': ['build-review.mjs', '_review-template.html', 'review-smoke-test.mjs', 'monitor-smoke-test.mjs'],
  'sg-record': ['sg-record.mjs', 'lib/actions-to-yaml.mjs', 'lib/recorder-toolbar.js', 'lib/recorder-toolbar.css', 'lib/actions-to-yaml.test.mjs', 'lib/integration-test.mjs'],
};
const put = (path, bytes) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); };
const read = path => readFileSync(path, 'utf8');
const permissionFailures = [];
const checkMode = (path, label) => {
  const actual = statSync(path).mode & 0o777;
  if (actual !== 0o664) permissionFailures.push(`${label}: expected 0664, got ${actual.toString(8)}`);
};
const backupsOf = root => readdirSync(join(root, 'visual-tests')).filter(name => name.startsWith('.copies-backup-')).sort().map(name => join(root, 'visual-tests', name));
const run = (root, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
const fixture = name => {
  const root = join(temp, name);
  put(join(root, 'visual-tests', '_config.yaml'), 'base_url: "http://127.0.0.1:4711"\n');
  return root;
};

try {
  put(cli, readFileSync(join(plugin, 'cli', 'shipguard.mjs')));
  for (const [skill, files] of Object.entries(groups)) {
    for (const file of files) put(join(source, 'skills', skill, file), readFileSync(join(plugin, 'skills', skill, file)));
  }
  put(join(source, '.claude-plugin', 'plugin.json'), '{"version":"2.16.1"}\n');

  const root = fixture('pinned project');
  const vt = join(root, 'visual-tests');
  const pinned = '// Deliberate project customization.\nprocess.exit(0);\n';
  put(join(vt, 'build-review.mjs'), pinned);
  put(join(vt, '_review-template.html'), 'custom template');
  for (const file of ['build-review.mjs', '_review-template.html']) chmodSync(join(vt, file), 0o664);
  const review = run(root, 'review');
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stderr, /copy differs.*build-review\.mjs/i, 'an existing old/custom copy must warn before review');
  assert.match(review.stderr, /init --refresh-copies/, 'warning must give a usable refresh command');
  assert.equal(read(join(vt, 'build-review.mjs')), pinned, 'review must preserve a pinned copy');
  console.log('PASS pinned copy warns without replacement or changed exit code');

  const empty = join(temp, 'empty');
  mkdirSync(empty);
  assert.equal(run(empty, 'init', '--check-copies').status, 0);
  assert.deepEqual(readdirSync(empty), []);
  put(join(vt, 'manifests', 'recorded-user.yaml'), 'user scenario');
  const logic = JSON.stringify({ schema_version: '1.0', candidates: [{
    id: 'upgrade', name: 'upgrade sentinel', findings: [{ id: 'logic-1', kind: 'invariant-violation', severity: 'high', evidence: 'reasoned' }],
  }] });
  put(join(vt, '_results', 'logic-results.json'), logic);
  const remedy = review.stderr.match(/To refresh with backup: (.+)/)?.[1];
  assert.ok(remedy, review.stderr);
  const refreshed = spawnSync('/bin/sh', ['-c', `umask 0022; ${remedy}`], { cwd: root, encoding: 'utf8' });
  assert.equal(refreshed.status, 0, refreshed.stderr);
  const backup = refreshed.stdout.match(/^copies backup: (.+)$/m)?.[1];
  assert.ok(backup, refreshed.stdout);
  assert.equal(read(join(backup, 'build-review.mjs')), pinned);
  assert.equal(read(join(backup, '_review-template.html')), 'custom template');
  for (const file of ['build-review.mjs', '_review-template.html']) {
    checkMode(join(vt, file), `successful refresh ${file}`);
    checkMode(join(backup, file), `successful refresh backup ${file}`);
  }
  assert.equal(read(join(vt, 'build-review.mjs')), read(join(source, 'skills', 'sg-visual-review', 'build-review.mjs')));
  assert.equal(read(join(vt, '_review-template.html')), read(join(source, 'skills', 'sg-visual-review', '_review-template.html')));
  assert.ok(!existsSync(join(vt, 'sg-record.mjs')), 'refresh must not install an unused recorder');
  assert.ok(!existsSync(join(root, '.gitignore')), 'copy-only refresh must not alter gitignore');
  assert.equal(read(join(vt, 'manifests', 'recorded-user.yaml')), 'user scenario');
  assert.equal(read(join(vt, '_results', 'logic-results.json')), logic);
  assert.equal(run(root, 'review').status, 0);
  const findings = JSON.parse(read(join(vt, '_results', 'findings.json')));
  assert.ok(findings.findings.some(f => f.source === 'logic' && f.title.includes('upgrade sentinel')), 'refreshed review must include the logic finding');
  const repeated = run(root, 'init', '--refresh-copies');
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.doesNotMatch(repeated.stdout, /copies backup:/, 'an unchanged refresh creates no new backup');
  assert.equal(run(root, 'init', '--check-copies').stderr, '', 'current copies must not warn');
  assert.equal(read(join(backup, 'build-review.mjs')), pinned, 'later calls preserve the original backup');
  console.log('PASS explicit refresh backs up exact copies and preserves project data');

  put(join(vt, '_review-template.html'), 'only the template changed');
  assert.match(run(root, 'init', '--check-copies').stderr, /copy differs.*_review-template\.html/);
  assert.equal(read(join(vt, '_review-template.html')), 'only the template changed');
  for (const file of groups['sg-record']) put(join(vt, file), readFileSync(join(source, 'skills', 'sg-record', file)));
  put(join(vt, 'lib', 'recorder-toolbar.js'), 'custom toolbar');
  rmSync(join(vt, 'lib', 'recorder-toolbar.css'));
  const recordCheck = run(root, 'init', '--check-copies');
  assert.match(recordCheck.stderr, /copy differs.*lib\/recorder-toolbar\.js/);
  assert.match(recordCheck.stderr, /copy missing.*lib\/recorder-toolbar\.css/);
  assert.equal(run(root, 'init', '--refresh-copies').status, 0);
  assert.equal(run(root, 'init', '--check-copies').stderr, '');
  console.log('PASS template and recorder companions are checked together');

  const standalone = join(temp, 'standalone.mjs');
  copyFileSync(cli, standalone);
  const bareRun = (...args) => spawnSync(process.execPath, [standalone, ...args], { cwd: root, encoding: 'utf8' });
  const unavailable = bareRun('init', '--check-copies');
  assert.equal(unavailable.status, 0);
  assert.match(unavailable.stderr, /cannot compare project copies/);
  assert.match(unavailable.stderr, /--plugin-root=/);
  assert.equal(bareRun('init', '--refresh-copies').status, 2, 'unknown source cannot refresh');
  assert.equal(bareRun('init', '--check-copies', `--plugin-root=${source}`).stderr, '');
  assert.equal(bareRun('init', '--refresh-copies', '--plugin-root').status, 3, 'valueless source is a configuration error');
  put(join(vt, '_review-template.html'), 'standalone customization');
  const standaloneCheck = bareRun('init', '--check-copies', `--plugin-root=${source}`);
  const standaloneRemedy = standaloneCheck.stderr.match(/To refresh with backup: (.+)/)?.[1];
  assert.ok(standaloneRemedy?.includes(standalone), standaloneCheck.stderr);
  assert.equal(spawnSync('/bin/sh', ['-c', standaloneRemedy], { cwd: root, encoding: 'utf8' }).status, 0);
  console.log('PASS standalone CLI distinguishes an unknown source from current copies');

  const partial = fixture('template without builder');
  put(join(partial, 'visual-tests', '_review-template.html'), 'pinned partial template');
  assert.equal(run(partial, 'review').status, 0);
  assert.equal(read(join(partial, 'visual-tests', '_review-template.html')), 'pinned partial template', 'bootstrap cannot overwrite an existing companion');

  const unsafe = fixture('symlink');
  const outside = join(temp, 'outside-template.html');
  put(outside, 'keep outside');
  put(join(unsafe, 'visual-tests', 'build-review.mjs'), pinned);
  symlinkSync(outside, join(unsafe, 'visual-tests', '_review-template.html'));
  assert.equal(run(unsafe, 'init', '--refresh-copies').status, 2);
  assert.equal(read(outside), 'keep outside');
  assert.equal(read(join(unsafe, 'visual-tests', 'build-review.mjs')), pinned, 'unsafe destinations fail before any replacement');
  console.log('PASS unsafe destination cannot partially refresh or alter an external file');

  const rollbackRoot = fixture('rollback');
  const rollbackVt = join(rollbackRoot, 'visual-tests');
  put(join(rollbackVt, 'build-review.mjs'), pinned);
  put(join(rollbackVt, '_review-template.html'), 'old rollback template');
  for (const file of ['build-review.mjs', '_review-template.html']) chmodSync(join(rollbackVt, file), 0o664);
  const preload = join(temp, 'fail-rename.mjs');
  put(preload, `import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\n`
    + `process.umask(0o022);\nconst original = fs.renameSync; let failed = false;\n`
    + `fs.renameSync = (from, to) => { if (!failed && to === ${JSON.stringify(realpathSync(join(rollbackVt, '_review-template.html')))}) { failed = true; throw new Error('injected rename failure'); } return original(from, to); };\nsyncBuiltinESMExports();\n`);
  const rollback = spawnSync(process.execPath, ['--import', preload, cli, 'init', '--refresh-copies'], { cwd: rollbackRoot, encoding: 'utf8' });
  assert.equal(rollback.status, 2, rollback.stderr);
  assert.match(rollback.stderr, /previous copies restored/);
  assert.equal(read(join(rollbackVt, 'build-review.mjs')), pinned);
  assert.equal(read(join(rollbackVt, '_review-template.html')), 'old rollback template');
  assert.deepEqual(backupsOf(rollbackRoot), [], 'nothing changed, so the failed attempt leaves no backup');
  for (const file of ['build-review.mjs', '_review-template.html']) {
    checkMode(join(rollbackVt, file), `rollback ${file}`);
  }
  console.log('PASS a mid-refresh filesystem failure restores the old set and leaves no extra backup');

  const kept = fixture('retention');
  const keptVt = join(kept, 'visual-tests');
  const builder = join(keptVt, 'build-review.mjs');
  const template = join(keptVt, '_review-template.html');
  const refresh = (...preloads) => spawnSync(process.execPath, [...preloads.flatMap(file => ['--import', file]), cli, 'init', '--refresh-copies'], { cwd: kept, encoding: 'utf8' });
  const versions = file => backupsOf(kept).map(folder => join(folder, file)).filter(existsSync).map(read);
  const snapshot = folder => readdirSync(folder, { recursive: true }).sort().map(name => [name, statSync(join(folder, name)).isFile() ? read(join(folder, name)) : null]);
  put(builder, 'builder 1');
  put(template, 'template 1');
  assert.equal(refresh().status, 0);
  put(builder, 'builder 2');
  assert.equal(refresh().status, 0);
  assert.deepEqual([versions('build-review.mjs'), versions('_review-template.html')], [['builder 2'], ['template 1']], 'a file that did not change keeps its only saved version');
  for (const folder of backupsOf(kept)) {
    const { files } = JSON.parse(read(join(folder, 'copies.json')));
    assert.deepEqual(files.map(entry => entry.file).sort(), readdirSync(folder).filter(name => name !== 'copies.json').sort(), 'each manifest lists what its folder still holds');
  }
  for (const number of [3, 4, 5]) {
    put(builder, `builder ${number}`);
    put(template, `template ${number}`);
    assert.equal(refresh().status, 0);
    assert.equal(backupsOf(kept).length, 1);
    assert.deepEqual([versions('build-review.mjs'), versions('_review-template.html')], [[`builder ${number}`], [`template ${number}`]]);
  }
  const [last] = backupsOf(kept);
  const before = snapshot(last);
  assert.equal(refresh().status, 0);
  assert.deepEqual([backupsOf(kept), snapshot(last)], [[last], before], 'an unchanged refresh touches no backup');
  copyFileSync(join(last, 'build-review.mjs'), builder);
  assert.equal(read(builder), 'builder 5');
  assert.equal(refresh().status, 0);
  assert.deepEqual([versions('build-review.mjs'), versions('_review-template.html')], [['builder 5'], ['template 5']], 'a restored copy is saved again by the next refresh');
  rmSync(builder);
  assert.equal(refresh().status, 0);
  assert.deepEqual(versions('build-review.mjs'), ['builder 5'], 'a missing file does not replace the last saved version');
  rmSync(builder);
  assert.equal(refresh().status, 0);
  assert.equal(backupsOf(kept).length, 3, 'a record of a missing file replaces the previous one');
  console.log('PASS successive refreshes keep one restorable version per file');

  const inject = (name, body) => {
    const file = join(temp, name);
    put(file, `import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst rename = fs.renameSync, write = fs.writeFileSync, template = ${JSON.stringify(realpathSync(template))}, builder = ${JSON.stringify(realpathSync(builder))};\nlet count = 0;\n${body}\nsyncBuiltinESMExports();\n`);
    return file;
  };
  const state = () => backupsOf(kept).map(folder => [folder, snapshot(folder)]);
  put(builder, 'builder 6');
  put(template, 'template 6');
  const steady = state();
  for (const [name, body] of [
    ['fail-second.mjs', `fs.renameSync = (from, to) => { if (to === template) throw new Error('injected'); return rename(from, to); };`],
    ['fail-staging.mjs', `fs.writeFileSync = (path, ...rest) => { if (String(path).includes('.new')) throw new Error('injected'); return write(path, ...rest); };`],
  ]) {
    const failed = refresh(inject(name, body));
    assert.equal(failed.status, 2, failed.stderr);
    assert.match(failed.stderr, /previous copies restored/);
    assert.deepEqual([read(builder), read(template), state()], ['builder 6', 'template 6', steady], name);
  }
  console.log('PASS a failed refresh keeps the earlier backups and adds none');

  const stuck = refresh(inject('fail-restore.mjs', `fs.renameSync = (from, to) => { if (to === template || (to === builder && count++)) throw new Error('injected'); return rename(from, to); };`));
  assert.equal(stuck.status, 2);
  const named = stuck.stderr.match(/restore from (.+?): /)?.[1];
  assert.equal(read(join(named, 'build-review.mjs')), 'builder 6', 'the only copy of the old file stays when it cannot be put back');
  assert.equal(state().length, steady.length + 1);
  copyFileSync(join(named, 'build-review.mjs'), builder);
  const altered = refresh(inject('alter.mjs', `fs.renameSync = (from, to) => { rename(from, to); if (to === template) write(to, 'changed meanwhile'); };`));
  assert.equal(altered.status, 2);
  assert.match(altered.stderr, /not verified: _review-template\.html/);
  assert.equal(read(template), 'changed meanwhile');
  assert.equal(state().length, steady.length + 2, 'nothing is removed before the result is verified');
  console.log('PASS an unfinished or unverified refresh keeps every backup');

  const manifest = (file, bytes) => JSON.stringify({ files: [{ file, mode: 0o644, previous_sha256: createHash('sha256').update(bytes).digest('hex'), source_sha256: null }] });
  const place = (folder, files) => { for (const [name, bytes] of Object.entries(files)) put(join(folder, name), bytes); return folder; };
  const old = { 'copies.json': manifest('build-review.mjs', 'old'), 'build-review.mjs': 'old' };
  const elsewhere = place(join(temp, 'elsewhere'), old);
  const foreign = [
    place(join(keptVt, '.copies-backup-note'), { ...old, 'note.txt': 'mine' }),
    place(join(keptVt, '.copies-backup-edited'), { ...old, 'build-review.mjs': 'edited by hand' }),
    place(join(keptVt, '.copies-backup-running'), { ...old, '.new/build-review.mjs': 'staged' }),
    place(join(keptVt, '.copies-backup-nothing'), { 'build-review.mjs': 'old' }),
    place(join(keptVt, '.copies-backup-outside'), { 'copies.json': manifest('../../outside', 'old') }),
    place(join(keptVt, '.copies-backup-linked'), { 'copies.json': old['copies.json'] }),
    place(join(keptVt, 'copies-backup'), old),
  ];
  symlinkSync(join(elsewhere, 'build-review.mjs'), join(keptVt, '.copies-backup-linked', 'build-review.mjs'));
  symlinkSync(elsewhere, join(keptVt, '.copies-backup-link'));
  const finished = ['a', 'b', 'c'].map(name => place(join(keptVt, `.copies-backup-${name}`), old));
  const untouched = [...foreign, elsewhere, named].map(folder => [folder, snapshot(folder)]);
  put(builder, 'builder 7');
  put(template, 'template 7');
  const marked = inject('marked.mjs', `fs.writeFileSync = (path, ...rest) => { if (!count++ && !fs.existsSync(String(path).replace('copies.json', '.new'))) throw new Error('not marked as in progress'); return write(path, ...rest); };`);
  const cleaned = refresh(marked);
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.deepEqual(finished.filter(existsSync), [], 'finished backups of an older ShipGuard are released by the next successful refresh');
  assert.deepEqual([...foreign, elsewhere, named].map(folder => [folder, snapshot(folder)]), untouched);
  assert.ok(existsSync(join(keptVt, '.copies-backup-link')));
  assert.match(cleaned.stdout, /left untouched.*copies-backup-note/);
  const own = cleaned.stdout.match(/^copies backup: (.+)$/m)[1];
  assert.deepEqual([read(join(own, 'build-review.mjs')), read(join(own, '_review-template.html')), readdirSync(own).sort()], ['builder 7', 'template 7', ['_review-template.html', 'build-review.mjs', 'copies.json']]);
  console.log('PASS links, foreign files, edited backups and refreshes in progress stay untouched');

  assert.deepEqual(permissionFailures, [], 'refresh, backup and rollback must preserve permissions despite umask 0022');
  console.log('PASS refresh, backups and rollback preserve mode 0664 under umask 0022');
  console.log('copies-smoke-test: ALL PASS');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
