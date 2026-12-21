#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, 'lifecycle.mjs');
const reviewDir = join(here, '..', 'sg-visual-review');
const root = mkdtempSync(join(tmpdir(), 'sg-lifecycle-e2e-'));
const repo = join(root, 'repo');
const foreign = join(root, 'foreign');
mkdirSync(repo);
mkdirSync(foreign);

const gitEnv = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']) {
  delete gitEnv[k];
}
Object.assign(gitEnv, {
  GIT_OPTIONAL_LOCKS: '0',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
});
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: gitEnv }).trim();

function runCli(args, expected = 0) {
  const res = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.equal(res.status, expected, res.stderr + res.stdout);
  return expected === 0 ? JSON.parse(res.stdout) : res;
}

function writeJson(path, obj) {
  writeFileSync(path, JSON.stringify(obj, null, 2));
  return path;
}

try {
  // Init isolated repo and unrelated foreign repo.
  git(repo, 'init');
  assert.equal(realpathSync(git(repo, 'rev-parse', '--show-toplevel')), realpathSync(repo));
  git(repo, 'commit', '--allow-empty', '-m', 'commit-a');
  const shaA = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'commit', '--allow-empty', '-m', 'commit-b');
  const shaB = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'commit', '--allow-empty', '-m', 'commit-c');
  const shaC = git(repo, 'rev-parse', 'HEAD');

  git(foreign, 'init');
  git(foreign, 'commit', '--allow-empty', '-m', 'other-root');
  const shaForeign = git(foreign, 'rev-parse', 'HEAD');

  // Case 1 & 2: lines move, sensitive_fields grows -> persistent + worsened.
  const prev1 = writeJson(join(root, 'prev1.json'), {
    run_id: 'r0', base_sha: shaA, timestamp: '2026-12-01T00:00:00Z',
    bugs: [{ file: 'log.js', line: 10, title: 'PII logged', severity: 'medium', sensitive_fields: ['email'] }],
  });
  const curr1 = writeJson(join(root, 'curr1.json'), {
    bugs: [{ file: 'log.js', line: 34, title: 'pii   logged', severity: 'medium', sensitive_fields: ['email', 'token'] }],
  });
  const scope1 = writeJson(join(root, 'scope1.json'), { mode: 'diff', files: ['log.js'] });
  const out1 = runCli(['--current', curr1, '--previous', prev1, '--scope', scope1, '--repo-root', repo]);
  assert.equal(out1.summary.baseline_status, 'compared');
  assert.equal(out1.summary.persistent, 1);
  assert.equal(out1.summary.worsened, 1);
  assert.match(out1.bugs[0].worsening_reason, /token/);

  // Case 3: A -> B -> C -> A preserves A's finding across completed scoped runs.
  const runA = { run_id: 'run-a', base_sha: shaA, timestamp: '2026-12-01T00:00:00Z', bugs: [{ id: 'A-1', file: 'a.js', title: 'Leak', severity: 'high' }] };
  const outB = runCli([
    '--current', writeJson(join(root, 'cB.json'), { bugs: [{ id: 'B-1', file: 'b.js', title: 'Retry bug', severity: 'low' }] }),
    '--previous', writeJson(join(root, 'pA.json'), runA),
    '--scope', writeJson(join(root, 'sB.json'), { mode: 'diff', files: ['b.js'] }),
    '--repo-root', repo,
  ]);
  assert.equal(outB.summary.fixed, 0);
  assert.equal(outB.summary.not_rechecked, 1);

  const outC = runCli([
    '--current', writeJson(join(root, 'cC.json'), { bugs: [] }),
    '--previous', writeJson(join(root, 'pB.json'), { run_id: 'run-b', base_sha: shaB, timestamp: '2026-12-02T00:00:00Z', bugs: outB.bugs, not_rechecked_items: outB.not_rechecked_items }),
    '--scope', writeJson(join(root, 'sC.json'), { mode: 'diff', files: ['c.js'] }),
    '--repo-root', repo,
  ]);
  assert.equal(outC.summary.fixed, 0);
  assert.equal(outC.summary.not_rechecked, 2);

  const outA2 = runCli([
    '--current', writeJson(join(root, 'cA2.json'), { bugs: [{ id: 'A-1', file: 'a.js', title: 'Leak', severity: 'high' }] }),
    '--previous', writeJson(join(root, 'pC.json'), { run_id: 'run-c', base_sha: shaC, timestamp: '2026-12-03T00:00:00Z', bugs: outC.bugs, not_rechecked_items: outC.not_rechecked_items }),
    '--scope', writeJson(join(root, 'sA2.json'), { mode: 'diff', files: ['a.js'] }),
    '--repo-root', repo,
  ]);
  assert.equal(outA2.summary.new, 0);
  assert.equal(outA2.summary.persistent, 1);
  assert.equal(outA2.bugs[0].origin.run_id, 'run-a');

  // Case 4: Same title without discriminant flags ambiguous_match instead of guessing silently.
  const outAmb = runCli([
    '--current', writeJson(join(root, 'cAmb.json'), { bugs: [{ file: 'db.js', title: 'Unbounded query', severity: 'medium' }] }),
    '--previous', writeJson(join(root, 'pAmb.json'), {
      run_id: 'r-amb', base_sha: shaA, timestamp: '2026-12-01T00:00:00Z',
      bugs: [
        { file: 'db.js', title: 'Unbounded query', severity: 'medium' },
        { file: 'db.js', title: 'Unbounded query', severity: 'high' },
      ],
    }),
    '--scope', writeJson(join(root, 'sAmb.json'), { mode: 'diff', files: ['db.js'] }),
  ]);
  assert.equal(outAmb.summary.persistent, 1);
  assert.equal(outAmb.summary.fixed, 1);
  assert.equal(outAmb.bugs[0].ambiguous_match, true);
  assert.equal(outAmb.fixed_since_last_run[0].ambiguous_match, true);

  // Case 5: Foreign Git history detected via git merge-base --is-ancestor.
  const outForeign = runCli([
    '--current', writeJson(join(root, 'cF.json'), { bugs: [{ file: 'x.js', title: 'Bug', severity: 'low' }] }),
    '--previous', writeJson(join(root, 'pF.json'), { run_id: 'rf', base_sha: shaForeign, bugs: [{ file: 'x.js', title: 'Bug', severity: 'low' }] }),
    '--repo-root', repo,
  ]);
  assert.equal(outForeign.summary.baseline_status, 'foreign_history');
  assert.equal(outForeign.bugs[0].lifecycle, 'new');

  // Case 6: Partial current run preserves prior items without claiming fixes; full run attaches proof_ref.
  const outPartialCurr = runCli([
    '--current', curr1,
    '--previous', prev1,
    '--scope', writeJson(join(root, 'sPart.json'), { mode: 'diff', files: ['log.js'], incomplete: true }),
  ]);
  assert.equal(outPartialCurr.incomplete, true);
  assert.equal(outPartialCurr.summary.baseline_status, 'partial_current');
  assert.equal(outPartialCurr.summary.fixed, 0);
  assert.equal(outPartialCurr.not_rechecked_items.length, 1);

  const outFullFixed = runCli([
    '--current', writeJson(join(root, 'cEmpty.json'), { bugs: [] }),
    '--previous', prev1,
    '--scope', writeJson(join(root, 'sFull.json'), { mode: 'full', proof_ref: { run_id: 'r-fix', fix_commit: shaC } }),
    '--repo-root', repo,
  ]);
  assert.equal(outFullFixed.summary.fixed, 1);
  assert.deepEqual(outFullFixed.fixed_since_last_run[0].proof_ref, { run_id: 'r-fix', fix_commit: shaC });

  // End-to-end projection into build-review.mjs preserves finding.origin alongside first_seen and audit_lifecycle.
  const viewWork = join(root, 'review');
  mkdirSync(join(viewWork, '_results'), { recursive: true });
  copyFileSync(join(reviewDir, 'build-review.mjs'), join(viewWork, 'build-review.mjs'));
  copyFileSync(join(reviewDir, '_review-template.html'), join(viewWork, '_review-template.html'));
  writeFileSync(join(viewWork, '_config.yaml'), 'version: 1\napp:\n  base_url: http://127.0.0.1:3000\n');
  writeJson(join(viewWork, '_results/audit-results.json'), {
    bugs: out1.bugs,
    fixed_since_last_run: outFullFixed.fixed_since_last_run,
    not_rechecked_items: outB.not_rechecked_items,
    summary: { lifecycle: out1.summary },
  });
  const rev = spawnSync(process.execPath, [join(viewWork, 'build-review.mjs')], { cwd: viewWork, encoding: 'utf8' });
  assert.equal(rev.status, 0, rev.stderr + rev.stdout);
  const findings = JSON.parse(readFileSync(join(viewWork, '_results/findings.json'), 'utf8'));
  assert.equal(findings.findings[0].origin.lane, 'audit');
  assert.equal(findings.findings[0].lifecycle, 'persistent');
  assert.equal(findings.findings[0].worsened, true);
  assert.equal(findings.findings[0].first_seen.run_id, 'r0');
  assert.equal(findings.audit_lifecycle.summary.worsened, 1);
  assert.equal(findings.audit_lifecycle.not_rechecked_items.length, 1);
  assert.equal(findings.audit_lifecycle.fixed_since_last_run[0].proof_ref.fix_commit, shaC);

  // Invalid CLI JSON exits 2.
  const badPath = join(root, 'bad.json');
  writeFileSync(badPath, '{not json');
  runCli(['--current', badPath], 2);

  console.log('lifecycle e2e smoke: ok');
} finally {
  rmSync(root, { recursive: true, force: true });
}
