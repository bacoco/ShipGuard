#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '_review-template.html'), 'utf8');
const start = html.indexOf('function renderFindingsTab()');
const end = html.indexOf('\nfunction ', start + 1);
assert.ok(start !== -1 && end > start, 'renderFindingsTab not found in _review-template.html');
const fnSource = html.slice(start, end);

function runEmptyState(runData, findings = []) {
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
    __FINDINGS_DATA__: { findings },
    document: { getElementById: id => nodes[id] || null },
  });
  vm.runInContext(`${fnSource}\nrenderFindingsTab();`, ctx);
  return {
    title: nodes['findings-empty-title'].textContent,
    detail: nodes['findings-empty-detail'].textContent,
  };
}

// review:ran or unprojected boundary:ran alone must never claim no findings were found.
assert.equal(runEmptyState({ lanes: { review: { status: 'ran' } } }).title, 'No findings data.');
assert.equal(runEmptyState({ lanes: { boundary: { status: 'ran' } } }).title, 'No findings data.');
assert.equal(runEmptyState({ lanes: { review: { status: 'ran' }, audit: { status: 'skipped', reason: 'not run' } } }).title, 'No findings data.');
assert.equal(runEmptyState({ lanes: { review: { status: 'ran' }, audit: null } }).title, 'No findings data.');
assert.equal(runEmptyState(null).title, 'No findings data.');

// A projected evaluated lane marked ran legitimately reports no findings in the supplied results.
for (const lane of ['audit', 'logic', 'process', 'visual', 'crawl']) {
  assert.equal(runEmptyState({ lanes: { [lane]: { status: 'ran' } } }).title, 'No findings in the supplied results.');
}

console.log('findings empty state smoke: ok');
