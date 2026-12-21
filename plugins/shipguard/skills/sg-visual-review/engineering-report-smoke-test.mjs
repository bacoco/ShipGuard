#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'sg-eng-report-'));

try {
  copyFileSync(join(here, 'build-review.mjs'), join(work, 'build-review.mjs'));
  copyFileSync(join(here, '_review-template.html'), join(work, '_review-template.html'));
  writeFileSync(join(work, '_config.yaml'), 'version: 1\napp:\n  base_url: http://127.0.0.1:3000\n');

  const legacyDir = join(work, '_results/change-reports/legacy');
  const engDir = join(work, '_results/change-reports/eng');
  mkdirSync(legacyDir, { recursive: true });
  mkdirSync(engDir, { recursive: true });

  writeFileSync(join(legacyDir, 'report.json'), JSON.stringify({
    id: 'legacy',
    title: 'Legacy Change Report',
    summary: 'Minimal historical report.',
    audiences: ['client', 'engineering'],
    changes: [{ id: 'c1', title: 'Old change', decision: 'Kept existing API', files: ['a.js'] }],
  }, null, 2));

  const engSource = {
    id: 'eng',
    title: 'Engineering Report',
    summary: 'Extended engineering evidence report.',
    audiences: [
      { id: 'client', sections: ['decision', 'rationale', 'tradeoff', 'reading_order', 'evidence'] },
      'engineering',
    ],
    revisions: { base: 'a'.repeat(40), head: 'b'.repeat(40) },
    reading_order: [
      { label: 'Start here', target: 'c1', reason: 'Core logic change', href: 'https://example.test/commit/b' },
      { label: 'Unsafe link', href: 'javascript:alert(1)' },
    ],
    changes: [{
      id: 'c1',
      title: 'Guard blank targets',
      decision: 'Reject blank targets before snapshot',
      rationale: 'Empty strings match the first unrelated button.',
      tradeoff: 'Strict validation rejects malformed legacy steps.',
      reading_order: ['shipguard.mjs', 'cli-smoke-test.mjs'],
      evidence: [
        { claim: 'Blank target returns declaration error', kind: 'test_run', status: 'verified', revision: 'b'.repeat(40), ref: 'cli-smoke-test.mjs:600', href: 'https://example.test/run/1', detail: 'ALL PASS' },
        { claim: 'Code change with revision', kind: 'code', status: 'verified', revision: 'b'.repeat(40), ref: 'shipguard.mjs:1221' },
        { claim: 'Code change without revision', kind: 'code', status: 'verified', ref: 'shipguard.mjs:1221' },
        { claim: 'Deployment with environment', kind: 'deployment', status: 'verified', environment: 'staging', ref: 'deploy-42' },
        { claim: 'Deployment without environment', kind: 'deployment', status: 'verified', ref: 'deploy-43' },
        { claim: 'Link-only proof stays clickable', kind: 'test_run', status: 'verified', href: 'https://example.test/link-only' },
        { claim: 'Unsubstantiated test run', kind: 'test_run', status: 'verified' },
        { claim: 'Deployment with filtered link only', kind: 'deployment', status: 'verified', href: 'file:///invalid' },
        { claim: 'Author says deployed', kind: 'statement ', status: 'verified', detail: 'No deployment log' },
        { claim: 'Missing kind claim', status: 'verified' },
        { claim: 'Flag defined', kind: 'flag', status: 'verified', ref: 'Flag ref', href: '//evil.test/x' },
        { claim: 'Test exists only', kind: 'definition', status: 'verified', ref: 'Def ref', href: 'file:///etc/passwd' },
      ],
      files: ['plugins/shipguard/cli/shipguard.mjs'],
      before: { src: 'before.png', caption: 'Before fix' },
      after: { src: 'after.png', caption: 'After fix' },
    }],
  };
  const engRaw = JSON.stringify(engSource, null, 2);
  writeFileSync(join(engDir, 'report.json'), engRaw);

  const res = spawnSync(process.execPath, [join(work, 'build-review.mjs')], { cwd: work, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr + res.stdout);

  // Legacy report still renders cleanly without empty engineering sections.
  const legacyEng = readFileSync(join(work, '_results/persona-reports/legacy/engineering.html'), 'utf8');
  assert.match(legacyEng, /Legacy Change Report/);
  assert.match(legacyEng, /Kept existing API/);
  assert.doesNotMatch(legacyEng, /<strong>Rationale<\/strong>/);
  assert.doesNotMatch(legacyEng, /<strong>Evidence<\/strong>/);
  assert.doesNotMatch(legacyEng, /<strong>Revisions:<\/strong>/);

  // Enriched engineering report renders all additive fields and downgrades non-verifying kinds.
  const engHtml = readFileSync(join(work, '_results/persona-reports/eng/engineering.html'), 'utf8');
  assert.match(engHtml, /Revisions:<\/strong> a{40} &rarr; b{40}/);
  assert.match(engHtml, /Suggested reading order/);
  assert.match(engHtml, /https:\/\/example\.test\/commit\/b/);
  assert.match(engHtml, /Empty strings match the first unrelated button\./);
  assert.match(engHtml, /Strict validation rejects malformed legacy steps\./);
  assert.match(engHtml, /\[verified\]<\/strong> Blank target returns declaration error/);
  assert.match(engHtml, /\[verified\]<\/strong> Code change with revision/);
  assert.match(engHtml, /\[unknown\]<\/strong> Code change without revision/);
  assert.match(engHtml, /\[verified\]<\/strong> Deployment with environment/);
  assert.match(engHtml, /\[unknown\]<\/strong> Deployment without environment/);
  assert.match(engHtml, /before\.png/);
  assert.match(engHtml, /after\.png/);
  assert.match(engHtml, /https:\/\/example\.test\/run\/1/);
  assert.match(engHtml, /<a href="https:\/\/example\.test\/link-only">https:\/\/example\.test\/link-only<\/a>/);
  assert.match(engHtml, /\[unknown\]<\/strong> Unsubstantiated test run/);
  assert.match(engHtml, /\[unknown\]<\/strong> Deployment with filtered link only/);
  assert.match(engHtml, /\[unknown\]<\/strong> Author says deployed/);
  assert.match(engHtml, /\[unknown\]<\/strong> Missing kind claim/);
  assert.match(engHtml, /\[unknown\]<\/strong> Flag defined/);
  assert.match(engHtml, /\[unknown\]<\/strong> Test exists only/);
  assert.doesNotMatch(engHtml, /javascript:alert/);
  assert.doesNotMatch(engHtml, /evil\.test/);
  assert.doesNotMatch(engHtml, /file:\/\/\/etc\/passwd/);

  // Even a custom client audience requesting engineering section names stays clean.
  const clientHtml = readFileSync(join(work, '_results/persona-reports/eng/client.html'), 'utf8');
  assert.doesNotMatch(clientHtml, /<strong>Rationale<\/strong>/);
  assert.doesNotMatch(clientHtml, /<strong>Trade-off<\/strong>/);
  assert.doesNotMatch(clientHtml, /<strong>Reading order<\/strong>/);
  assert.doesNotMatch(clientHtml, /<strong>Evidence<\/strong>/);
  assert.doesNotMatch(clientHtml, /Revisions:<\/strong>/);
  assert.equal(readFileSync(join(engDir, 'report.json'), 'utf8'), engRaw);

  console.log('engineering report smoke: ok');
} finally {
  rmSync(work, { recursive: true, force: true });
}
