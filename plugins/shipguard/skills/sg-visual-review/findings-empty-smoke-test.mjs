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

// Every projected evaluated lane marked ran legitimately reports no findings when empty (legacy JSON without lane_loaded).
for (const lane of ['audit', 'logic', 'process', 'visual', 'crawl']) {
  assert.equal(runEmptyState({ lanes: { [lane]: { status: 'ran' } } }).title, 'No findings in the supplied results.');
  assert.equal(runEmptyState({ lanes: { [lane]: { status: 'ran' } } }, [], { lane_loaded: { [lane]: false } }).title, 'No findings data.');
  assert.equal(runEmptyState({ lanes: { [lane]: { status: 'ran' } } }, [], { lane_loaded: { [lane]: true } }).title, 'No findings in the supplied results.');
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

  // Missing boundary.scope.head_sha when run.json specifies head_sha must also be historical.
  writeFileSync(join(work, '_results/boundary-results.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { mode: 'diff' },
    findings: [],
  }));
  const missingShaRes = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
  assert.equal(missingShaRes.status, 0, missingShaRes.stderr + missingShaRes.stdout);
  const missingSha = JSON.parse(readFileSync(join(work, '_results/findings.json'), 'utf8'));
  assert.equal(missingSha.boundary_loaded, false);
  assert.equal(missingSha.lane_loaded.boundary, false);

  // Skipped audit lane with mismatched base_sha must be marked audit-historical.
  writeFileSync(join(work, '_results/run.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { type: 'diff', value: 'main', head_sha: shaB },
    lanes: { audit: { status: 'skipped', reason: 'not run' }, logic: { status: 'ran' } },
  }));
  writeFileSync(join(work, '_results/audit-results.json'), JSON.stringify({
    base_sha: shaA,
    bugs: [{ id: 'A-1', title: 'Old bug', severity: 'high', file: 'a.js', line: 1, lifecycle: 'persistent', worsened: true, worsening_reason: 'severity increased' }],
    summary: { lifecycle: { new: 0, persistent: 1, fixed: 0, worsened: 1, not_rechecked: 0, baseline_status: 'compared' } },
  }));
  writeFileSync(join(work, '_results/logic-results.json'), JSON.stringify({
    scope: { head_sha: shaA },
    candidates: [{ id: 'C-1', name: 'Cand', findings: [{ id: 'L-1', kind: 'invariant', severity: 'medium', evidence: 'reasoned' }] }],
  }));
  const histMultiRes = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
  assert.equal(histMultiRes.status, 0, histMultiRes.stderr + histMultiRes.stdout);
  const histMulti = JSON.parse(readFileSync(join(work, '_results/findings.json'), 'utf8'));
  const auditF = histMulti.findings.find(x => x.origin.lane === 'audit');
  const logicF = histMulti.findings.find(x => x.origin.lane === 'logic');
  assert.equal(auditF.source, 'audit-historical');
  assert.equal(auditF.origin.historical, true);
  assert.equal(logicF.source, 'logic-historical');
  assert.equal(logicF.origin.historical, true);
  assert.equal(histMulti.lane_loaded.audit, false);
  assert.equal(histMulti.lane_loaded.logic, false);
  assert.equal(histMulti.audit_lifecycle.historical, true);
  assert.equal(histMulti.audit_lifecycle.head_sha, shaA);

  // #255: audit:ran but the artifact carries no SHA while run.json has one → provenance unknown, kept as historical.
  const auditCase = (scope, artifact) => {
    writeFileSync(join(work, '_results/run.json'), JSON.stringify({
      schema_version: '1.0', ...(scope ? { scope } : {}),
      lanes: { audit: { status: 'ran', results: '_results/audit-results.json' } },
    }));
    writeFileSync(join(work, '_results/audit-results.json'), JSON.stringify(artifact));
    rmSync(join(work, '_results/logic-results.json'), { force: true });
    const r = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    return JSON.parse(readFileSync(join(work, '_results/findings.json'), 'utf8'));
  };
  const oneBug = [{ id: 'A-9', title: 'Unattributed bug', severity: 'high', file: 'a.js', line: 1 }];
  const runScope = { type: 'diff', value: 'main', head_sha: shaA };
  const noShaEmpty = auditCase(runScope, { bugs: [] });
  assert.equal(noShaEmpty.lane_loaded.audit, false);
  assert.equal(runEmptyState({ lanes: { audit: { status: 'ran' } } }, noShaEmpty.findings, noShaEmpty).title, 'No findings data.');
  const noShaBug = auditCase(runScope, { bugs: oneBug });
  assert.equal(noShaBug.lane_loaded.audit, false);
  assert.equal(noShaBug.findings[0].source, 'audit-historical');
  assert.equal(noShaBug.findings[0].origin.historical, true);
  const matching = auditCase(runScope, { base_sha: shaA, bugs: oneBug });
  assert.equal(matching.lane_loaded.audit, true);
  assert.equal(matching.findings[0].source, 'audit');
  const legacy = auditCase(null, { bugs: oneBug });
  assert.equal(legacy.lane_loaded.audit, true);
  assert.equal(legacy.findings[0].source, 'audit');

  // visual:error during the current run (declares results, same SHA) must NOT be mislabeled as historical.
  writeFileSync(join(work, '_results/run.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { type: 'diff', value: 'main', head_sha: shaB },
    lanes: { visual: { status: 'error', reason: 'tooling failure', results: '_results/visual-results.json' } },
  }));
  writeFileSync(join(work, '_results/visual-results.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { head_sha: shaB },
    tests: [
      { id: 't1', name: 'Login', url: '/login', status: 'FAIL', duration_ms: 50, failure_reason: 'mismatch' },
      { id: 't2', name: 'Upload', url: '/upload', status: 'ERROR', duration_ms: 20, failure_reason: 'crash' },
    ],
  }));
  const errVisRes = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
  assert.equal(errVisRes.status, 0, errVisRes.stderr + errVisRes.stdout);
  const errVis = JSON.parse(readFileSync(join(work, '_results/findings.json'), 'utf8'));
  assert.equal(errVis.findings.find(x => x.origin.id === 't1').source, 'browser');
  assert.equal(errVis.findings.find(x => x.origin.id === 't1').origin.historical, false);
  assert.equal(errVis.findings.find(x => x.origin.id === 't2').source, 'tooling');
  assert.equal(errVis.findings.find(x => x.origin.id === 't2').origin.historical, false);

  // Early visual:error BEFORE any execution (no results field) with an old visual-results.json must stay historical.
  writeFileSync(join(work, '_results/run.json'), JSON.stringify({
    schema_version: '1.0',
    scope: { type: 'diff', value: 'main', head_sha: shaB },
    lanes: { visual: { status: 'error', reason: 'agent-browser missing' } },
  }));
  writeFileSync(join(work, '_results/visual-results.json'), JSON.stringify({
    schema_version: '1.0',
    tests: [{ id: 'old1', name: 'Previous Login', url: '/login', status: 'FAIL', duration_ms: 50, failure_reason: 'old' }],
  }));
  const earlyVisRes = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
  assert.equal(earlyVisRes.status, 0, earlyVisRes.stderr + earlyVisRes.stdout);
  const earlyVis = JSON.parse(readFileSync(join(work, '_results/findings.json'), 'utf8'));
  assert.equal(earlyVis.findings.find(x => x.origin.id === 'old1').source, 'browser-historical');
  assert.equal(earlyVis.findings.find(x => x.origin.id === 'old1').origin.historical, true);
  assert.equal(earlyVis.lane_loaded.visual, false);

  // Lifecycle HTML banner + row badge rendered cleanly via renderFindingsTab() (both current and historical).
  const created = [];
  const rowNodes = [];
  const fakeParent = {
    insertBefore(el) { created.push(el); },
    removeChild() {},
  };
  const tbody = {
    textContent: '',
    appendChild(tr) { rowNodes.push(tr); },
  };
  const tableNode = { style: {}, parentNode: fakeParent };
  const makeNode = (tag) => {
    const kids = [];
    return { tag, className: '', textContent: '', title: '', id: '', style: {}, appendChild(c) { kids.push(c); }, kids };
  };
  const htmlNodes = {
    'findings-tab-badge': makeNode('span'),
    'findings-table': tableNode,
    'findings-tbody': tbody,
    'findings-empty': makeNode('div'),
    'findings-empty-title': makeNode('div'),
    'findings-empty-detail': makeNode('div'),
  };
  const lcCtx = vm.createContext({
    __RUN_DATA__: { lanes: { audit: { status: 'ran' } } },
    __FINDINGS_DATA__: {
      findings: [{ id: 'SG-001', severity: 'high', evidence: 'reasoned', source: 'audit', title: 'PII', file: 'a.js', line: 2, lifecycle: 'persistent', worsened: true, worsening_reason: 'added token', first_seen: { run_id: 'r0' } }],
      audit_lifecycle: { summary: { baseline_status: 'compared', new: 0, persistent: 1, worsened: 1, fixed: 0, not_rechecked: 2 } },
    },
    auditVerificationInfo: () => ({ label: 'unverified', detail: 'not checked' }),
    document: { getElementById: id => htmlNodes[id] || null, createElement: makeNode },
  });
  vm.runInContext(`${fnSource}\nrenderFindingsTab();`, lcCtx);
  assert.equal(created.length, 1);
  assert.match(created[0].textContent, /baseline: compared/);
  assert.match(created[0].textContent, /1 worsened/);
  assert.match(created[0].textContent, /2 not re-checked/);
  assert.match(rowNodes[0].kids[2].kids[0].textContent, /persistent \(worsened\)/);
  assert.match(rowNodes[0].kids[2].title, /added token/);
  const histCreated = [];
  const histParent = { insertBefore(el) { histCreated.push(el); }, removeChild() {} };
  const histTable = { style: {}, parentNode: histParent };
  const histNodes = {
    'findings-tab-badge': makeNode('span'),
    'findings-table': histTable,
    'findings-tbody': { textContent: '', appendChild() {} },
    'findings-empty': makeNode('div'),
    'findings-empty-title': makeNode('div'),
    'findings-empty-detail': makeNode('div'),
  };
  const histCtx = vm.createContext({
    __RUN_DATA__: { lanes: { audit: { status: 'skipped' } } },
    __FINDINGS_DATA__: {
      findings: [],
      lane_loaded: { audit: false },
      audit_lifecycle: { historical: true, head_sha: shaA, summary: { baseline_status: 'compared', fixed: 3 } },
    },
    document: { getElementById: id => histNodes[id] || null, createElement: makeNode },
  });
  vm.runInContext(`${fnSource}\nrenderFindingsTab();`, histCtx);
  assert.match(histCreated[0].textContent, new RegExp(`Historical audit lifecycle \\(${shaA}\\)`));
  assert.equal(histNodes['findings-empty-title'].textContent, 'No findings data.');
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log('findings empty state smoke: ok');
