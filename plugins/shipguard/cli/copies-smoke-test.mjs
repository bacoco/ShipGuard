import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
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
const run = (root, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' });
const fixture = name => {
  const root = join(temp, name);
  put(join(root, 'visual-tests', '_config.yaml'), 'base_url: "http://127.0.0.1:4711"\n');
  return root;
};
const git = (root, ...args) => {
  const done = spawnSync('git', ['-C', root, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  return done.stdout.trim();
};
const commit = (root, remote = 'https://github.com/example/project.git') => {
  if (!existsSync(join(root, '.git'))) {
    git(root, 'init', '-q');
    git(root, 'remote', 'add', 'origin', remote);
  }
  git(root, 'add', '-A', '-f');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'state');
  return git(root, 'rev-parse', 'HEAD');
};
const publish = (root, remote) => {
  const sha = commit(root, remote);
  git(root, 'update-ref', 'refs/remotes/origin/main', sha);
  return sha;
};
const leftovers = root => readdirSync(join(root, 'visual-tests')).filter(name => name.startsWith('.copies-'));

try {
  put(cli, readFileSync(join(plugin, 'cli', 'shipguard.mjs')));
  for (const [skill, files] of Object.entries(groups)) {
    for (const file of files) put(join(source, 'skills', skill, file), readFileSync(join(plugin, 'skills', skill, file)));
  }
  put(join(source, 'cli', 'published-copies.json'), readFileSync(join(plugin, 'cli', 'published-copies.json')));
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
  const remedy = review.stderr.match(/To refresh: (.+)/)?.[1];
  assert.ok(remedy, review.stderr);
  const published = publish(root);
  const refreshed = spawnSync('/bin/sh', ['-c', `umask 0022; ${remedy}`], { cwd: root, encoding: 'utf8' });
  assert.equal(refreshed.status, 0, refreshed.stderr);
  assert.deepEqual(leftovers(root), [], 'a refresh leaves no local backup');
  for (const [file, bytes] of [['build-review.mjs', pinned], ['_review-template.html', 'custom template']]) {
    checkMode(join(vt, file), `successful refresh ${file}`);
    const recovery = refreshed.stdout.match(new RegExp(`replacing ${file.replace('.', '\\.')}; previous version: (.+)`))?.[1];
    assert.ok(recovery?.includes(published), refreshed.stdout);
    assert.equal(spawnSync('/bin/sh', ['-c', recovery], { encoding: 'utf8' }).stdout, bytes, 'the printed command returns the replaced version');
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
  assert.match(repeated.stdout, /already match/);
  assert.equal(run(root, 'init', '--check-copies').stderr, '', 'current copies must not warn');
  console.log('PASS explicit refresh names the GitHub commit of each replaced copy and preserves project data');

  put(join(vt, '_review-template.html'), 'only the template changed');
  assert.match(run(root, 'init', '--check-copies').stderr, /copy differs.*_review-template\.html/);
  assert.equal(read(join(vt, '_review-template.html')), 'only the template changed');
  for (const file of groups['sg-record']) put(join(vt, file), readFileSync(join(source, 'skills', 'sg-record', file)));
  put(join(vt, 'lib', 'recorder-toolbar.js'), 'custom toolbar');
  rmSync(join(vt, 'lib', 'recorder-toolbar.css'));
  const recordCheck = run(root, 'init', '--check-copies');
  assert.match(recordCheck.stderr, /copy differs.*lib\/recorder-toolbar\.js/);
  assert.match(recordCheck.stderr, /copy missing.*lib\/recorder-toolbar\.css/);
  publish(root);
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
  const standaloneRemedy = standaloneCheck.stderr.match(/To refresh: (.+)/)?.[1];
  assert.ok(standaloneRemedy?.includes(standalone), standaloneCheck.stderr);
  publish(root);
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
  publish(rollbackRoot);
  const rollback = spawnSync(process.execPath, ['--import', preload, cli, 'init', '--refresh-copies'], { cwd: rollbackRoot, encoding: 'utf8' });
  assert.equal(rollback.status, 2, rollback.stderr);
  assert.match(rollback.stderr, /previous copies restored/);
  assert.equal(read(join(rollbackVt, 'build-review.mjs')), pinned);
  assert.equal(read(join(rollbackVt, '_review-template.html')), 'old rollback template');
  assert.deepEqual(leftovers(rollbackRoot), []);
  for (const file of ['build-review.mjs', '_review-template.html']) checkMode(join(rollbackVt, file), `rollback ${file}`);
  console.log('PASS a mid-refresh filesystem failure restores the old set and leaves nothing behind');

  const project = fixture('recovery');
  const projectVt = join(project, 'visual-tests');
  const builder = join(projectVt, 'build-review.mjs');
  const template = join(projectVt, '_review-template.html');
  const toolbar = join(projectVt, 'lib', 'recorder-toolbar.js');
  const reference = (skill, file) => read(join(source, 'skills', skill, file));
  const refresh = (...preloads) => spawnSync(process.execPath, [...preloads.flatMap(file => ['--import', file]), cli, 'init', '--refresh-copies'], { cwd: project, encoding: 'utf8' });
  for (const [skill, files] of Object.entries(groups)) for (const file of files) put(join(projectVt, file), reference(skill, file));
  put(builder, 'local builder');
  put(toolbar, 'published toolbar');
  commit(project);
  const unpublished = refresh();
  assert.equal(unpublished.status, 3, 'a commit that was not pushed is not on GitHub');
  assert.deepEqual([read(builder), read(toolbar)], ['local builder', 'published toolbar']);
  publish(project);
  put(builder, 'edited after the push');
  put(template, 'edited too');
  const partly = refresh();
  assert.equal(partly.status, 3);
  assert.match(partly.stderr, /kept in place.*visual-tests\/build-review\.mjs/);
  assert.deepEqual([read(builder), read(template)], ['edited after the push', 'edited too'], 'an unpublished edit stays in place');
  assert.equal(read(toolbar), reference('sg-record', 'lib/recorder-toolbar.js'), 'another tool is still refreshed');
  put(template, reference('sg-visual-review', '_review-template.html') + 'published');
  publish(project);
  put(builder, 'edited again');
  assert.equal(refresh().status, 3);
  assert.equal(read(template), reference('sg-visual-review', '_review-template.html') + 'published', 'files of one tool are not mixed');
  assert.deepEqual(leftovers(project), []);
  console.log('PASS an edit that is not on GitHub stays in place with its tool');

  for (const [remote, status] of [['git@github.com:example/project.git', 0], ['ssh://git@github.com/example/project.git', 0], ['https://github.example.org/example/project.git', 0], ['github-work:example/project.git', 0], ['https://user:key@github.com/example/project.git', 0],
    ['/backup/github/project.git', 3], ['https://example.org/github/project.git', 3], ['github-backup/project.git', 3], ['file://github/project.git', 3], ['github@example.org:project.git', 3], ['https://github-ci@example.org/project.git', 3], ['https://notgithub.example.org/project.git', 3],
    ['https://github-ci:key@example.org/project.git', 3], ['ssh://github:key@example.org/project.git', 3], ['git@example.org:a@github.com:b', 3]]) {
    const elsewhere = fixture(`remote ${status} ${groups['sg-record'].length} ${remote.replace(/\W/g, '-')}`);
    put(join(elsewhere, 'visual-tests', '_review-template.html'), 'customized');
    publish(elsewhere, remote);
    assert.equal(run(elsewhere, 'init', '--refresh-copies').status, status, remote);
  }
  const rewritten = fixture('older published commit');
  put(join(rewritten, 'visual-tests', '_review-template.html'), 'first');
  const first = publish(rewritten);
  put(join(rewritten, 'visual-tests', '_review-template.html'), 'second');
  publish(rewritten);
  put(join(rewritten, 'visual-tests', '_review-template.html'), 'first');
  assert.match(run(rewritten, 'init', '--refresh-copies').stdout, new RegExp(`show ${first}:`), 'the commit that holds the bytes is named, not the one that removed them');
  put(join(rewritten, 'visual-tests', '_review-template.html'), 'first');
  const fromHook = spawnSync(process.execPath, [cli, 'init', '--refresh-copies'], { cwd: rewritten, encoding: 'utf8', env: { ...process.env, GIT_DIR: join(root, '.git') } });
  assert.equal(fromHook.status, 0, 'the repository of the project is read, also from a git hook of another one');
  console.log('PASS only a commit pushed to GitHub that holds the same bytes allows a replacement');

  const customized = (name, change) => {
    const elsewhere = fixture(name);
    const copy = join(elsewhere, 'visual-tests', '_review-template.html');
    put(copy, 'customized\nline\n');
    change(elsewhere, copy);
    const done = run(elsewhere, 'init', '--refresh-copies');
    return [done.status, done.stdout, copy];
  };
  assert.equal(customized('another push address', folder => { publish(folder); git(folder, 'remote', 'set-url', '--push', 'origin', '/backup/project.git'); })[0], 3);
  assert.equal(customized('push disabled', folder => { publish(folder); git(folder, 'remote', 'set-url', '--push', 'origin', 'no_push'); })[0], 0);
  assert.equal(customized('empty inner repository', folder => { publish(folder); git(join(folder, 'visual-tests'), 'init', '-q'); })[0], 0);
  assert.equal(customized('nested remote name', folder => {
    const sha = commit(folder);
    git(folder, 'remote', 'add', 'origin/nas', '/backup/project.git');
    git(folder, 'update-ref', 'refs/remotes/origin/nas/main', sha);
  })[0], 3, 'a branch of another remote is not on GitHub');
  const [merged, mergedOutput] = customized('merge resolution', (folder, copy) => {
    publish(folder);
    git(folder, 'checkout', '-q', '-b', 'side');
    put(copy, 'side');
    commit(folder);
    git(folder, 'checkout', '-q', '-');
    put(copy, 'main');
    commit(folder);
    git(folder, 'merge', '-q', '-s', 'ours', '--no-commit', 'side');
    put(copy, 'resolved');
    publish(folder);
  });
  assert.equal(merged, 0, 'a version written while merging is on GitHub too');
  assert.match(mergedOutput, /show [0-9a-f]{40}:/);
  const replacement = (folder, published, local) => git(folder, 'replace', published, local);
  const graft = (folder, published, local) => put(join(folder, '.git', 'info', 'grafts'), `${published} ${local}\n`);
  for (const attach of [replacement, graft]) {
    const [status, , copy] = customized(`substituted by ${attach.name}`, (folder, path) => {
      put(path, 'published');
      const published = publish(folder);
      put(path, 'only here');
      attach(folder, published, git(folder, 'commit-tree', '-m', 'local', `${commit(folder)}^{tree}`));
    });
    assert.deepEqual([status, read(copy)], [3, 'only here'], `a local ${attach.name} does not publish anything`);
  }
  const [marked, markedOutput] = customized('replacement of the recovered commit', (folder, copy) => {
    const published = publish(folder);
    put(copy, 'other');
    replacement(folder, published, git(folder, 'commit-tree', '-m', 'local', `${commit(folder)}^{tree}`));
    put(copy, 'customized\nline\n');
  });
  assert.equal(marked, 0);
  assert.equal(spawnSync('/bin/sh', ['-c', markedOutput.match(/previous version: (.+)/)[1]], { encoding: 'utf8' }).stdout, 'customized\nline\n', 'the printed command reads the published commit');
  const [converted, convertedOutput] = customized('line ends', (folder, copy) => { publish(folder); put(copy, 'customized\r\nline\r\n'); });
  assert.equal(converted, 0, 'line ends converted by git are the published version');
  const convertedBack = convertedOutput.match(/previous version with LF line ends: (.+)/)?.[1];
  assert.equal(spawnSync('/bin/sh', ['-c', convertedBack], { encoding: 'utf8' }).stdout, 'customized\nline\n');
  assert.equal(customized('mixed line ends', (folder, copy) => { publish(folder); put(copy, 'customized\r\nline\n'); })[0], 3);
  assert.equal(customized('own repository', folder => publish(join(folder, 'visual-tests')))[0], 0);
  console.log('PASS other addresses are refused; merges, converted line ends and a separate repository are recognized');

  const versions = JSON.parse(read(join(source, 'cli', 'published-copies.json')));
  assert.deepEqual(Object.keys(versions).sort(), Object.entries(groups).flatMap(([skill, files]) => files.map(file => `${skill}/${file}`)).sort());
  assert.ok(Object.values(versions).flatMap(Object.entries).every(pair => pair.every(name => /^[0-9a-f]{40}$/.test(name))));
  const released = fixture('older ShipGuard copy');
  const older = 'copy of an older ShipGuard';
  const blob = createHash('sha1').update(`blob ${older.length}\0${older}`).digest('hex');
  put(join(released, 'visual-tests', '_review-template.html'), older);
  assert.equal(run(released, 'init', '--refresh-copies').status, 3);
  versions['sg-visual-review/_review-template.html'][blob] = 'a'.repeat(40);
  put(join(source, 'cli', 'published-copies.json'), JSON.stringify(versions));
  const known = run(released, 'init', '--refresh-copies');
  assert.equal(known.status, 0, known.stderr);
  assert.ok(known.stdout.includes(`https://raw.githubusercontent.com/bacoco/ShipGuard/${'a'.repeat(40)}/plugins/shipguard/skills/sg-visual-review/_review-template.html`));
  console.log('PASS an unmodified copy of an older ShipGuard is refreshed without a project repository');

  const inject = (name, body) => {
    const file = join(temp, name);
    put(file, `import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst rename = fs.renameSync, write = fs.writeFileSync, template = ${JSON.stringify(realpathSync(template))}, builder = ${JSON.stringify(realpathSync(builder))};\nlet count = 0;\n${body}\nsyncBuiltinESMExports();\n`);
    return file;
  };
  put(builder, 'builder');
  put(template, 'template');
  const restored = publish(project);
  const cases = [
    ['second replacement fails', `fs.renameSync = (from, to) => { if (to === template) throw new Error('injected'); return rename(from, to); };`, ['builder', 'template'], /previous copies restored/],
    ['preparation fails', `fs.writeFileSync = (path, ...rest) => { if (String(path).includes('.copies-refresh') && count++) throw new Error('injected'); return write(path, ...rest); };`, ['builder', 'template'], /previous copies restored/],
    ['edited before its replacement', `fs.renameSync = (from, to) => { rename(from, to); if (to === builder && !count++) write(template, 'edited meanwhile'); };`, ['builder', 'edited meanwhile'], /was changed during the refresh; previous copies restored/],
    ['edited after its replacement', `fs.renameSync = (from, to) => { rename(from, to); if (to === template) write(builder, 'edited meanwhile'); };`, ['edited meanwhile', 'template'], /not restored: build-review\.mjs: changed during the refresh/],
  ];
  for (const [name, body, expected, message] of cases) {
    put(builder, 'builder');
    put(template, 'template');
    const failed = refresh(inject('inject.mjs', body));
    assert.equal(failed.status, 2, `${name}: ${failed.stderr}`);
    assert.match(failed.stderr, message, name);
    assert.deepEqual([[read(builder), read(template)], leftovers(project)], [expected, []], name);
  }
  put(builder, 'builder');
  put(template, 'template');
  const stuck = refresh(inject('inject.mjs', `fs.renameSync = (from, to) => { if (to === template || (to === builder && count++)) throw new Error('injected'); return rename(from, to); };`));
  assert.equal(stuck.status, 2);
  assert.ok(stuck.stderr.includes(`show ${restored}:./build-review.mjs`), 'a file that cannot be put back is named with its commit');
  console.log('PASS a failed refresh restores the old set, keeps concurrent edits and leaves nothing behind');

  put(builder, 'builder');
  put(template, 'template');
  const killed = refresh(inject('inject.mjs', `fs.renameSync = (from, to) => { rename(from, to); process.kill(process.pid, 'SIGKILL'); };`));
  assert.equal(killed.signal, 'SIGKILL');
  assert.deepEqual([read(builder), read(template), leftovers(project).length], [reference('sg-visual-review', 'build-review.mjs'), 'template', 1], 'each file is whole after an interruption');
  const running = join(projectVt, `.copies-refresh-${process.pid}-aaaaaa`);
  const expired = join(projectVt, `.copies-refresh-${process.pid}-bbbbbb`);
  put(join(expired, 'build-review.mjs'), reference('sg-visual-review', 'build-review.mjs').slice(0, 100));
  put(join(expired, '_review-template.html'), 'template');
  utimesSync(expired, new Date(0), new Date(0));
  const outsider = join(temp, 'outsider');
  const kept = [
    [join(projectVt, '.copies-backup-old', 'build-review.mjs'), 'backup of an older ShipGuard'],
    [join(running, 'build-review.mjs'), 'refresh in progress'],
    [join(projectVt, '.copies-refresh-999999999-aaaaaa', 'note.txt'), 'foreign file'],
    [join(projectVt, '.copies-refresh-999999995-aaaaaa', 'build-review.mjs'), 'only copy of a customization'],
    [join(outsider, 'build-review.mjs'), 'behind a link'],
    [join(outsider, 'lib', 'recorder-toolbar.js'), 'behind a link'],
    [join(outsider, 'recorder-toolbar.js'), 'behind a link'],
  ];
  for (const [path, bytes] of kept) put(path, bytes);
  symlinkSync(outsider, join(projectVt, '.copies-refresh-999999998-aaaaaa'));
  mkdirSync(join(projectVt, '.copies-refresh-999999997-aaaaaa'));
  symlinkSync(outsider, join(projectVt, '.copies-refresh-999999997-aaaaaa', 'lib'));
  mkdirSync(join(projectVt, '.copies-refresh-999999996-aaaaaa'));
  symlinkSync(join(outsider, 'build-review.mjs'), join(projectVt, '.copies-refresh-999999996-aaaaaa', 'build-review.mjs'));
  const resumed = refresh();
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stderr, /not released: .*999999995-aaaaaa: it holds files that ShipGuard cannot rebuild/);
  assert.deepEqual([read(builder), read(template)], [reference('sg-visual-review', 'build-review.mjs'), reference('sg-visual-review', '_review-template.html')]);
  assert.deepEqual(kept.map(([path]) => read(path)), kept.map(([, bytes]) => bytes));
  assert.deepEqual(leftovers(project).sort(), ['.copies-backup-old', `.copies-refresh-${process.pid}-aaaaaa`, '.copies-refresh-999999995-aaaaaa', '.copies-refresh-999999996-aaaaaa', '.copies-refresh-999999997-aaaaaa', '.copies-refresh-999999998-aaaaaa', '.copies-refresh-999999999-aaaaaa'].sort());
  assert.equal(read(join(projectVt, '.copies-refresh-999999996-aaaaaa', 'build-review.mjs')), 'behind a link', 'a link named like a tool file stays');
  console.log('PASS the next refresh completes an interrupted one and touches nothing foreign');

  assert.deepEqual(permissionFailures, [], 'refresh and rollback must preserve permissions despite umask 0022');
  console.log('PASS refresh and rollback preserve mode 0664 under umask 0022');
  console.log('copies-smoke-test: ALL PASS');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
