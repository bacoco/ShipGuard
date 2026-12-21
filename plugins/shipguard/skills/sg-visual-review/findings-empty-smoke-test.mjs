#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '_review-template.html'), 'utf8');
const start = html.indexOf('function renderFindingsTab()');
const end = html.indexOf('\nfunction ', start + 1);
assert.ok(start !== -1 && end > start, 'renderFindingsTab not found in _review-template.html');
const fnSource = html.slice(start, end);

function runEmptyState(runData, findings = [], extra = {}) {
  const nodes = {
    'findings-tab-badge': { textContent: '' },
    'findings-table': { style: {} },
    'findings-tbody': { textContent: '' },
    'findings-empty': { style: {} },
    'findings-empty-title': { textContent: '' },
    'findings-empty-detail': { textContent: '' },
  };
  const ctx = vm.createContext({
    __RUN_DATA__: runData,
    __FINDINGS_DATA__: { findings, ...extra },
    document: { getElementById: id => nodes[id] || null },
  });
  vm.runInContext(`${fnSource}\nrenderFindingsTab();`, ctx);
  return {
    title: nodes['findings-empty-title'].textContent,
    detail: nodes['findings-empty-detail'].textContent,
  };
}

// review:ran alone or boundary:ran without a loaded boundary file must never claim no findings were found.
assert.equal(runEmptyState({ lanes: { review: { status: 'ran' } } }).title, 'No findings data.');
assert.equal(runEmptyState({ lanes: { boundary: { status: 'ran' } } }, [], { boundary_loaded: false }).title, 'No findings data.');
assert.equal(runEmptyState({ lanes: { boundary: { status: 'ran' } } }, [], { boundary_loaded: true }).title, 'No findings in the supplied results.');
assert.equal(runEmptyState({ lanes: { review: { status: 'ran' }, audit: { status: 'skipped', reason: 'not run' } } }).title, 'No findings data.');
assert.equal(runEmptyState({ lanes: { review: { status: 'ran' }, audit: null } }).title, 'No findings data.');
assert.equal(runEmptyState(null).title, 'No findings data.');

// Every projected evaluated lane marked ran legitimately reports no findings when empty.
for (const lane of ['audit', 'logic', 'process', 'visual', 'crawl']) {
  assert.equal(runEmptyState({ lanes: { [lane]: { status: 'ran' } } }).title, 'No findings in the supplied results.');
}

// build-review.mjs must project boundary-results.json findings into findings.json.
const work = mkdtempSync(join(tmpdir(), 'sg-boundary-proj-'));
try {
  copyFileSync(join(here, 'build-review.mjs'), join(work, 'build-review.mjs'));
  copyFileSync(join(here, '_review-template.html'), join(work, '_review-template.html'));
  writeFileSync(join(work, '_config.yaml'), 'version: 1\napp:\n  base_url: http://127.0.0.1:3000\n');
  mkdirSync(join(work, '_results'), { recursive: true });
  writeFileSync(join(work, '_results/run.json'), JSON.stringify({
    schema_version: '1.0',
    lanes: { boundary: { status: 'ran' } },
  }));
  writeFileSync(join(work, '_results/boundary-results.json'), JSON.stringify({
    schema_version: '1.0',
    findings: [{
      id: 'B-001',
      boundary: 'egress',
      severity: 'high',
      file: 'src/client.js',
      line: 14,
      title: 'Unapproved external upload',
      trace: 'submit -> fetch -> external host',
      evidence: 'reasoned',
    }],
  }));
  const res = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const findings = JSON.parse(readFileSync(join(work, '_results/findings.json'), 'utf8'));
  assert.equal(findings.boundary_loaded, true);
  assert.equal(findings.summary.total, 1);
  assert.equal(findings.summary.by_source.boundary, 1);
  assert.equal(findings.findings[0].source, 'boundary');
  assert.equal(findings.findings[0].severity, 'high');
  assert.equal(findings.findings[0].title, 'Unapproved external upload');
  assert.equal(findings.findings[0].origin.id, 'B-001');
  assert.equal(findings.findings[0].origin.historical, false);
  assert.match(findings.findings[0].detail, /Boundary: egress/);

  // Skipped boundary lane with an older SHA result must be marked historical and excluded from current boundary count.
  const shaA = 'a'.repeat(40);
  const shaB = 'b'.repeat(40);
  writeFileSync(join(work, '_results/run.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { type: 'diff', value: 'main', head_sha: shaB },
    lanes: { boundary: { status: 'skipped', reason: 'user exclusion' } },
  }));
  writeFileSync(join(work, '_results/boundary-results.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { mode: 'diff', head_sha: shaA },
    findings: [{ id: 'B-001', boundary: 'egress', severity: 'high', file: 'src/client.js', line: 14, title: 'Old upload', evidence: 'reasoned' }],
  }));
  const histRes = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
  assert.equal(histRes.status, 0, histRes.stderr + histRes.stdout);
  const hist = JSON.parse(readFileSync(join(work, '_results/findings.json'), 'utf8'));
  assert.equal(hist.summary.by_source.boundary, undefined);
  assert.equal(hist.summary.by_source['boundary-historical'], 1);
  assert.equal(hist.findings[0].source, 'boundary-historical');
  assert.equal(hist.findings[0].origin.historical, true);
  assert.equal(hist.findings[0].origin.head_sha, shaA);
  assert.match(hist.findings[0].title, new RegExp(`Historical boundary \\(${shaA}\\): Old upload`));
  assert.equal(hist.boundary_loaded, false);

  // Even with boundary:ran and empty findings:[], a mismatched head_sha must keep boundary_loaded false.
  writeFileSync(join(work, '_results/run.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { type: 'diff', value: 'main', head_sha: shaB },
    lanes: { boundary: { status: 'ran' } },
  }));
  writeFileSync(join(work, '_results/boundary-results.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { mode: 'diff', head_sha: shaA },
    findings: [],
  }));
  const staleEmptyRes = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
  assert.equal(staleEmptyRes.status, 0, staleEmptyRes.stderr + staleEmptyRes.stdout);
  const staleEmpty = JSON.parse(readFileSync(join(work, '_results/findings.json'), 'utf8'));
  assert.equal(staleEmpty.boundary_loaded, false);
  assert.equal(runEmptyState({ lanes: { boundary: { status: 'ran' } } }, [], staleEmpty).title, 'No findings data.');
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('findings empty state smoke: ok');
