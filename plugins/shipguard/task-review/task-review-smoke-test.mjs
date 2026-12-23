import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  GATE_SCHEMA,
  buildAgentInputBundle,
  canonicalJson,
  compareAssiette,
  createSnapshot,
  evaluateReviewState,
  sealAnalysis,
  sha256Hex,
  snapshotFromWorktree,
  verifySeal,
  verifySnapshotDigest,
} from './contract.mjs';

const taskReviewDir = resolve(import.meta.dirname);
const cliPath = resolve(taskReviewDir, 'cli.mjs');

function stripJsStringsAndCheckComments(source, fileLabel) {
  assert.ok(!source.startsWith('#!'), `${fileLabel}: shebang forbidden`);
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (inSingle) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '\'') inSingle = false;
      i += 1;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`') inTemplate = false;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      assert.fail(`${fileLabel}: line comment forbidden at index ${i}`);
    }
    if (ch === '/' && next === '*') {
      assert.fail(`${fileLabel}: block comment forbidden at index ${i}`);
    }
    if (ch === '\'') { inSingle = true; i += 1; continue; }
    if (ch === '"') { inDouble = true; i += 1; continue; }
    if (ch === '`') { inTemplate = true; i += 1; continue; }
    i += 1;
  }
}

for (const name of ['contract.mjs', 'cli.mjs', 'task-review-smoke-test.mjs']) {
  const content = readFileSync(resolve(taskReviewDir, name), 'utf8');
  stripJsStringsAndCheckComments(content, name);
}

const RULE_TEXT = 'canonical-rule-fixture-v1\n';
const RULE_SHA = sha256Hex(RULE_TEXT);
const SENTINEL = 'SENTINEL_SECRET_RATIONALE_987654';
const BASE_SHA = '1111111111111111111111111111111111111111';
const FOREIGN_REV = '9999999999999999999999999999999999999999';
const ZERO_SHA = '0'.repeat(64);
const AUTHOR = { identity_id: 'author-1', session_id: 'session-author', model_family: 'family-gamma' };

function makeProof(overrides = {}) {
  return {
    id: 'proof-1',
    fragment: 'retry_exhausted',
    classification: 'operational_resource',
    consumer: 'cli-output',
    verdict_origin: 'live',
    evidence_kind: 'measured',
    base_sha: BASE_SHA,
    with_text_result: { status: 'ok', output: 'delivery_failed' },
    without_text_result: { status: 'error', kind: 'contract_mismatch' },
    ...overrides,
  };
}

function makeCompleteWriteTracking(snapshotLike, overrides = {}) {
  return {
    status: 'complete',
    sequence_count: 3,
    missing_versions: [],
    base_sha: snapshotLike.base_sha,
    tree_digest: snapshotLike.tree_digest,
    git_tree_oid: snapshotLike.git_tree_oid ?? '',
    ...overrides,
  };
}

function makeGateResult(snapshotLike, overrides = {}) {
  const ruleSha = snapshotLike.tool_binding?.rule_sha256 ?? RULE_SHA;
  const analyzerVersion = snapshotLike.tool_binding?.analyzer_versions?.['pdd-analyzers'] ?? '0.4.0';
  const fileEntries = [];
  const seenPaths = new Set();
  const contentEntries = []
    .concat(Array.isArray(snapshotLike.new_code_entries) ? snapshotLike.new_code_entries : [])
    .concat(Array.isArray(snapshotLike.parameters) ? snapshotLike.parameters : [])
    .concat(Array.isArray(snapshotLike.resources) ? snapshotLike.resources : []);
  for (const item of contentEntries) {
    if (!item?.path || typeof item.content !== 'string' || seenPaths.has(item.path)) continue;
    seenPaths.add(item.path);
    fileEntries.push({
      path: item.path,
      status: 'clean',
      sha256: sha256Hex(Buffer.from(item.content, 'utf8')),
      stale: false,
      exit: 0,
      findings: [],
      inventory: [],
    });
  }
  for (const item of (Array.isArray(snapshotLike.withheld_from_blind) ? snapshotLike.withheld_from_blind : [])) {
    if (!item?.path || seenPaths.has(item.path) || !item.sha256) continue;
    seenPaths.add(item.path);
    fileEntries.push({
      path: item.path,
      status: 'clean',
      sha256: item.sha256,
      stale: false,
      exit: 0,
      findings: [],
      inventory: [],
    });
  }
  const files = overrides.files ?? fileEntries;
  return {
    schema: GATE_SCHEMA,
    exit: 0,
    rule: {
      status: 'verified',
      command: 'pdd',
      sha256: ruleSha,
      expected: ruleSha,
      exit: 0,
    },
    analyzers: {
      name: 'pdd-analyzers',
      version: analyzerVersion,
      path: 'analyzers/pdd-analyzers',
      status: 'ran',
      exit: 0,
    },
    summary: {
      files: files.length,
      stale: 0,
      clean: files.length,
      violations: 0,
      uncovered: 0,
      indeterminate: 0,
      invalid: 0,
      missing: 0,
      unavailable: 0,
      failed: 0,
      findings: 0,
      inventory: 0,
    },
    files,
    ...overrides,
  };
}

function makeReplayedWriteTracking(snapshotLike, overrides = {}) {
  const rp = {
    base_sha: snapshotLike.base_sha,
    tree_digest: snapshotLike.tree_digest,
    git_tree_oid: snapshotLike.git_tree_oid ?? '',
    verdict_origin: 'live',
    evidence_kind: 'measured',
    versions: [
      { version: 'v1', sha256: sha256Hex('v1-content') },
      { version: 'v2', sha256: sha256Hex('v2-content') },
    ],
  };
  return {
    status: 'replayed_proven',
    sequence_count: 2,
    missing_versions: [],
    base_sha: snapshotLike.base_sha,
    tree_digest: snapshotLike.tree_digest,
    git_tree_oid: snapshotLike.git_tree_oid ?? '',
    replay_proof: rp,
    replay_proof_digest: sha256Hex(canonicalJson(rp)),
    ...overrides,
  };
}

function makeBaseInput(overrides = {}) {
  return {
    base_sha: BASE_SHA,
    author: AUTHOR,
    repo_state: {
      tracked_modified: [{ path: 'src/notify.mjs', status: 'M', mode: '644', blob_sha256: sha256Hex('new-notify') }],
      staged: [],
      untracked: [{ path: 'src/retry-config.json', mode: '644', blob_sha256: sha256Hex('cfg') }],
      deleted: [{ path: 'src/legacy.mjs', status: 'D' }],
      renamed: [{ old_path: 'src/old-helper.mjs', path: 'src/helper.mjs', mode: '644', blob_sha256: sha256Hex('helper') }],
      generated: [],
    },
    files: [
      { path: 'src/notify.mjs', role: 'code', mode: '644', sha256: sha256Hex('new-notify'), change_kind: 'modified' },
      { path: 'src/retry-config.json', role: 'param', mode: '644', sha256: sha256Hex('cfg'), change_kind: 'untracked' },
    ],
    tool_binding: {
      tool_name: 'shipguard-task-review',
      tool_version: '1.0.0',
      rule_sha256: RULE_SHA,
      analyzer_versions: { 'pdd-analyzers': '0.4.0' },
    },
    rules: { id: 'three-families', sha256: RULE_SHA },
    problem_statement: 'Ensure brief network failures retry with bounded attempts without sending duplicates.',
    old_code_entries: [{ path: 'src/notify.mjs', content: 'export async function send(client, msg) { return client.post(msg); }' }],
    new_code_entries: [{ path: 'src/notify.mjs', content: 'export async function send(client, msg, opts) { let n = 0; while (n < opts.max) { n += 1; try { return await client.post(msg); } catch (e) { if (e.permanent) throw e; } } }' }],
    parameters: [{ path: 'src/retry-config.json', content: '{"max":3,"backoff":"exponential"}' }],
    resources: [{ path: 'src/messages.json', content: '{"retry_exhausted":"delivery_failed"}' }],
    tests: [{ path: 'test/notify.test.mjs', content: 'assert.equal(calls, 3);' }],
    contracts: [{ path: 'contracts/notify.json', content: '{"returns":"receipt"}' }],
    dependencies: ['node:crypto'],
    manifest: { code: ['src/notify.mjs'], params: ['src/retry-config.json'], resources: ['src/messages.json'] },
    consumer_proofs: [makeProof()],
    decisions: [
      { id: 'DEC-1', files: ['src/notify.mjs'], summary: 'Use exponential backoff', options: ['exponential', 'fixed'], rationale: `Avoid bursts. ${SENTINEL}`, rejected_reasons: { fixed: 'burst risk' } },
      { id: 'DEC-2', files: ['src/retry-config.json'], summary: 'Set max attempts to 3', options: ['3', '5'], rationale: 'Bound latency', rejected_reasons: { 5: 'excess latency' } },
      { id: 'DEC-3', files: ['src/notify.mjs'], summary: 'Skip retries on permanent client errors', options: ['transient_only', 'all'], rationale: 'Permanent errors cannot recover', rejected_reasons: { all: 'wasted calls' } },
      { id: 'DEC-4', files: ['src/notify.mjs'], summary: 'Return structured result', options: ['structured', 'throw'], rationale: 'Preserve caller contract', rejected_reasons: { throw: 'breaking change' } },
    ],
    author_egm_inventory: {
      note: `Author inventory includes ${SENTINEL}`,
      items: ['DEC-1', 'DEC-2', 'DEC-3', 'DEC-4'],
    },
    issue_pr_context: {
      issue_ref: 'org/example#101',
      issue_body: `Issue context with ${SENTINEL}`,
      pr_ref: 'org/example#102',
      pr_body: `PR rationale with ${SENTINEL}`,
      comments: [
        { id: 'c1', substantive: true, kind: 'requirement', text: 'Do not duplicate messages.' },
        { id: 'c2', substantive: false, kind: 'verdict', text: 'Initial notice posted.' },
      ],
      links: ['https://github.com/org/example/issues/101', 'https://github.com/org/example/pull/102'],
    },
    ...overrides,
  };
}

function makeBaseSnapshot(overrides = {}) {
  const input = makeBaseInput(overrides);
  const preliminary = createSnapshot({ ...input, write_tracking: undefined, gate_result: null });
  const consumerProofs = Object.prototype.hasOwnProperty.call(overrides, 'consumer_proofs')
    ? overrides.consumer_proofs
    : [makeProof({ tree_digest: preliminary.tree_digest, git_tree_oid: preliminary.git_tree_oid ?? '' })];
  const withProofs = createSnapshot({ ...input, consumer_proofs: consumerProofs, write_tracking: undefined, gate_result: null });
  const writeTracking = Object.prototype.hasOwnProperty.call(overrides, 'write_tracking')
    ? overrides.write_tracking
    : makeCompleteWriteTracking(withProofs);
  const gateResult = Object.prototype.hasOwnProperty.call(overrides, 'gate_result')
    ? overrides.gate_result
    : makeGateResult(withProofs);
  return createSnapshot({
    ...input,
    consumer_proofs: consumerProofs,
    write_tracking: writeTracking,
    gate_result: gateResult,
  });
}

function makeVerdict(snapshot, overrides = {}) {
  return {
    role: 'agent-a',
    identity_id: 'reviewer-a',
    session_id: 'session-a',
    model_family: 'family-alpha',
    verdict_origin: 'live',
    cycle: 0,
    snapshot_digest: snapshot.snapshot_digest,
    tree_digest: snapshot.tree_digest,
    decisions_digest: snapshot.assiette.decisions_digest,
    tool_binding: snapshot.tool_binding,
    decision: 'approve',
    rationale: 'Verified code, tests, contracts, and purity on frozen snapshot.',
    ...overrides,
  };
}

function makeSeal(snapshot, overrides = {}) {
  return sealAnalysis(snapshot, {
    role: 'agent-b',
    phase: 'blind_counter_analysis',
    identity_id: 'reviewer-b',
    session_id: 'session-b',
    model_family: 'family-beta',
    verdict_origin: 'live',
    cycle: 0,
    sealed_at: '2026-12-22T10:00:00.000Z',
    content: {
      decision_points: ['max_retries', 'backoff', 'error_filter', 'return_shape', 'timeout_idempotency'],
      counterexamples: [],
    },
    ...overrides,
  });
}

function resignSeal(seal) {
  const body = {
    schema_version: seal.schema_version,
    seal_type: seal.seal_type,
    snapshot_digest: seal.snapshot_digest,
    tree_digest: seal.tree_digest,
    base_sha: seal.base_sha,
    git_tree_oid: seal.git_tree_oid ?? '',
    revision: seal.revision ?? '',
    cycle: seal.cycle,
    tool_binding: seal.tool_binding,
    role: seal.role,
    phase: seal.phase,
    identity_id: seal.identity_id,
    session_id: seal.session_id,
    model_family: seal.model_family,
    verdict_origin: seal.verdict_origin,
    sealed_at: seal.sealed_at,
    content: seal.content,
  };
  return { ...body, seal_digest: sha256Hex(canonicalJson(body)) };
}

function makeBlindBundle(snapshot) {
  return {
    schema_version: '1.0.0',
    target: 'agent-b-blind',
    snapshot_digest: snapshot.snapshot_digest,
    tree_digest: snapshot.tree_digest,
    base_sha: snapshot.base_sha,
    tool_binding: snapshot.tool_binding,
    problem_statement: snapshot.problem_statement,
    old_code_entries: snapshot.old_code_entries,
    new_code_entries: snapshot.new_code_entries,
    parameters: snapshot.parameters,
    resources: snapshot.resources,
    withheld_from_blind: snapshot.withheld_from_blind ?? [],
  };
}

function makeValidState(snapshot, overrides = {}) {
  const cycle = overrides.cycle ?? 0;
  const blindSeal = overrides.agent_b_blind_seal ?? makeSeal(snapshot, { cycle });
  return {
    snapshot,
    current_snapshot: snapshot,
    gate_result: snapshot.gate_result ?? makeGateResult(snapshot),
    author: AUTHOR,
    agent_a_verdict: makeVerdict(snapshot, { cycle }),
    agent_b_blind_bundle: makeBlindBundle(snapshot),
    agent_b_blind_seal: blindSeal,
    agent_b_verdict: makeVerdict(snapshot, {
      role: 'agent-b',
      identity_id: 'reviewer-b',
      session_id: 'session-b',
      model_family: 'family-beta',
      cycle,
      rationale: 'Independent blind analysis reconciled with recorded decisions.',
    }),
    rationale_exposed_at: '2026-12-22T10:05:00.000Z',
    cycle,
    sentinels: [SENTINEL],
    ...overrides,
  };
}

const baseSnap = makeBaseSnapshot();
assert.equal(verifySnapshotDigest(baseSnap).ok, true);

const happySpecialists = [
  makeSeal(baseSnap, { role: 'specialist-1', phase: 'initial_analysis', identity_id: 'sp-1', session_id: 's-sp-1', content: { decision_points: ['max_retries'] } }),
  makeSeal(baseSnap, { role: 'specialist-2', phase: 'initial_analysis', identity_id: 'sp-2', session_id: 's-sp-2', content: { entry_id: 'DEC-1', status: 'consistent' } }),
  makeSeal(baseSnap, { role: 'specialist-3', phase: 'initial_analysis', identity_id: 'sp-3', session_id: 's-sp-3', content: { deltas: ['retries transient errors up to 3 times'] } }),
  makeSeal(baseSnap, { role: 'specialist-4', phase: 'initial_analysis', identity_id: 'sp-4', session_id: 's-sp-4', content: { requirements_checked: ['bounded_retry'], gaps: [] } }),
];

const happyEval = evaluateReviewState(makeValidState(baseSnap, { specialists: happySpecialists }));
assert.equal(happyEval.status, 'approved', JSON.stringify(happyEval.errors));
assert.equal(happyEval.approved, true);
assert.equal(happyEval.real_approval, true);
assert.equal(happyEval.blocked, false);
assert.equal(happyEval.advisory_specialists.length, 4);
assert.ok(happyEval.advisory_specialists.every((sp) => sp.voting === false));

for (const [label, patch, expectedCode] of [
  ['author same id as A', { agent_a_verdict: makeVerdict(baseSnap, { identity_id: 'author-1' }) }, 'author_is_agent_a'],
  ['author same id as B', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'author-1', session_id: 'session-b' }), agent_b_blind_seal: makeSeal(baseSnap, { identity_id: 'author-1' }) }, 'author_is_agent_b'],
  ['A and B same id', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-a', session_id: 'session-b' }), agent_b_blind_seal: makeSeal(baseSnap, { identity_id: 'reviewer-a' }) }, 'shared_reviewer_identity'],
  ['author same session as A', { agent_a_verdict: makeVerdict(baseSnap, { session_id: 'session-author' }) }, 'author_session_reused_by_a'],
  ['author same session as B', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-author' }), agent_b_blind_seal: makeSeal(baseSnap, { session_id: 'session-author' }) }, 'author_session_reused_by_b'],
  ['A and B same session', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-a' }), agent_b_blind_seal: makeSeal(baseSnap, { session_id: 'session-a' }) }, 'shared_reviewer_session'],
]) {
  const res = evaluateReviewState(makeValidState(baseSnap, patch));
  assert.equal(res.approved, false, label);
  assert.ok(res.errors.some((e) => e.code === expectedCode), `${label}: expected ${expectedCode}`);
}

const sameFamilyWarn = evaluateReviewState(makeValidState(baseSnap, {
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', model_family: 'family-alpha' }),
}));
assert.equal(sameFamilyWarn.approved, true);
assert.equal(sameFamilyWarn.independence.same_model_family, true);

const sameFamilyBlock = evaluateReviewState(makeValidState(baseSnap, {
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', model_family: 'family-alpha' }),
}), { requireDistinctModelFamilies: true });
assert.equal(sameFamilyBlock.approved, false);
assert.ok(sameFamilyBlock.errors.some((e) => e.code === 'same_model_family_forbidden'));
const missingFamilyState = makeValidState(baseSnap, {
  agent_a_verdict: makeVerdict(baseSnap, { model_family: '' }),
});
assert.equal(evaluateReviewState(missingFamilyState).approved, true);
const missingFamilyBlock = evaluateReviewState(missingFamilyState, { requireDistinctModelFamilies: true });
assert.equal(missingFamilyBlock.approved, false);
assert.ok(missingFamilyBlock.errors.some((e) => e.code === 'model_family_missing'));

for (const patch of [
  { agent_a_verdict: makeVerdict(baseSnap, { verdict_origin: 'trial' }) },
  { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', verdict_origin: 'trial' }) },
  { agent_b_blind_seal: makeSeal(baseSnap, { verdict_origin: 'trial' }) },
]) {
  const res = evaluateReviewState(makeValidState(baseSnap, patch));
  assert.equal(res.status, 'trial_only');
  assert.equal(res.approved, false);
  assert.equal(res.real_approval, false);
}

for (const [label, patch, code] of [
  ['missing origin A', { agent_a_verdict: makeVerdict(baseSnap, { verdict_origin: '' }) }, 'missing_or_invalid_verdict_origin'],
  ['missing origin B', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', verdict_origin: '' }) }, 'missing_or_invalid_verdict_origin'],
  ['missing origin seal', { agent_b_blind_seal: resignSeal({ ...makeSeal(baseSnap), verdict_origin: '' }) }, 'agent_b_seal_missing_or_invalid_verdict_origin'],
  ['missing cycle A', { agent_a_verdict: makeVerdict(baseSnap, { cycle: undefined }) }, 'verdict_missing_cycle'],
  ['missing cycle B', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', cycle: undefined }) }, 'verdict_missing_cycle'],
  ['missing exposure timestamp', { rationale_exposed_at: '' }, 'missing_exposure_timestamp'],
  ['invalid exposure timestamp', { rationale_exposed_at: 'not-a-date' }, 'invalid_chronology_timestamp'],
  ['invalid seal timestamp', { agent_b_blind_seal: resignSeal({ ...makeSeal(baseSnap), sealed_at: 'invalid-date' }) }, 'agent_b_seal_invalid_sealed_at'],
  ['foreign seal revision', { agent_b_blind_seal: resignSeal({ ...makeSeal(baseSnap), revision: FOREIGN_REV }) }, 'agent_b_seal_seal_revision_mismatch'],
  ['empty seal content', { agent_b_blind_seal: resignSeal({ ...makeSeal(baseSnap), content: {} }) }, 'agent_b_seal_seal_content_empty_or_incomplete'],
  ['seal cycle mismatch', { agent_b_blind_seal: makeSeal(baseSnap, { cycle: 1 }) }, 'agent_b_seal_seal_cycle_mismatch'],
  ['digest-only blind bundle', { agent_b_blind_bundle: { snapshot_digest: baseSnap.snapshot_digest } }, 'blind_bundle_projection_mismatch'],
  ['extra author note in blind bundle', { agent_b_blind_bundle: { ...makeBlindBundle(baseSnap), note_de_l_auteur: 'secret rationale' } }, 'blind_bundle_projection_mismatch'],
  ['altered code in blind bundle', { agent_b_blind_bundle: { ...makeBlindBundle(baseSnap), new_code_entries: [{ path: 'src/notify.mjs', content: 'other' }] } }, 'blind_bundle_projection_mismatch'],
  ['missing blind bundle', { agent_b_blind_bundle: undefined }, 'missing_agent_b_blind_bundle'],
  ['wrong digest blind bundle', { agent_b_blind_bundle: { ...makeBlindBundle(baseSnap), snapshot_digest: sha256Hex('other') } }, 'blind_bundle_snapshot_mismatch'],
  ['missing current_snapshot', { current_snapshot: undefined }, 'missing_current_snapshot'],
]) {
  const res = evaluateReviewState(makeValidState(baseSnap, patch));
  assert.equal(res.approved, false, label);
  assert.equal(res.real_approval, false, label);
  assert.ok(res.errors.some((e) => e.code === code), `${label}: expected ${code}, got ${JSON.stringify(res.errors)}`);
}

assert.throws(() => makeSeal(baseSnap, { content: {} }), /seal_content_empty_or_incomplete/);
assert.throws(() => makeSeal(baseSnap, { content: { decision_points: [] } }), /seal_content_empty_or_incomplete/);
assert.throws(() => makeSeal(baseSnap, { revision: FOREIGN_REV }), /seal_revision_mismatch/);
assert.throws(() => makeSeal(baseSnap, { verdict_origin: '' }), /invalid_verdict_origin/);
assert.throws(() => makeSeal(baseSnap, { sealed_at: 'bad-date' }), /invalid_sealed_at/);

const blindBundleRes = buildAgentInputBundle(baseSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(blindBundleRes.ok, true);
assert.equal(canonicalJson(blindBundleRes.bundle), canonicalJson(makeBlindBundle(baseSnap)));

const validSeal = makeSeal(baseSnap);
const trialBlindSeal = makeSeal(baseSnap, { verdict_origin: 'trial' });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: trialBlindSeal }).errors.some((e) => e.code === 'reconcile_blocked_trial_seal'));
assert.equal(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: trialBlindSeal, allow_trial: true }).ok, true);
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile' }).errors.some((e) => e.code === 'reconcile_blocked_missing_seal'));

const tamperedSeal = { ...validSeal, content: { ...validSeal.content, counterexamples: ['edited'] } };
assert.equal(verifySeal(tamperedSeal, baseSnap).ok, false);
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: tamperedSeal }).errors.some((e) => e.code === 'reconcile_blocked_seal_digest_tampered'));

const spCycle0 = makeSeal(baseSnap, { role: 'specialist-1', phase: 'initial_analysis', identity_id: 'sp-1', session_id: 's-sp-1', cycle: 0, content: { decision_points: ['a'] } });
const sealCycle1 = makeSeal(baseSnap, { cycle: 1 });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: sealCycle1, expected_cycle: 1, sealed_specialists: [spCycle0] }).errors.some((e) => e.code === 'specialist_cycle_mismatch'));
assert.ok(evaluateReviewState(makeValidState(baseSnap, { cycle: 1, specialists: [spCycle0] })).errors.some((e) => e.code === 'specialist_seal_seal_cycle_mismatch'));

const authorAsSp1 = makeSeal(baseSnap, { role: 'specialist-1', phase: 'initial_analysis', identity_id: 'author-1', session_id: 's-sp1-new', content: { decision_points: ['x'] } });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [authorAsSp1] }).errors.some((e) => e.code === 'specialist_shares_identity'));
assert.ok(evaluateReviewState(makeValidState(baseSnap, { specialists: [authorAsSp1] })).errors.some((e) => e.code === 'specialist_shares_identity'));

const bAsSp2 = makeSeal(baseSnap, { role: 'specialist-2', phase: 'initial_analysis', identity_id: 'reviewer-b', session_id: 'session-b', content: { entry_id: 'DEC-1', status: 'consistent' } });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [bAsSp2] }).errors.some((e) => e.code === 'specialist_shares_identity'));
assert.ok(evaluateReviewState(makeValidState(baseSnap, { specialists: [bAsSp2] })).errors.some((e) => e.code === 'specialist_shares_session'));

const agentASeal = makeSeal(baseSnap, { role: 'agent-a', phase: 'initial_analysis', identity_id: 'reviewer-a', session_id: 'session-a', content: { findings: ['checked'] } });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-a', sealed_specialists: [happySpecialists[2]] }).errors.some((e) => e.code === 'agent_a_specialists_require_seal'));

const leakedSp3 = makeSeal(baseSnap, { role: 'specialist-3', phase: 'initial_analysis', identity_id: 'sp-3', session_id: 's-sp-3', content: { deltas: ['changed retry'], alternatives: ['fixed backoff'] } });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-a', seal: agentASeal, sealed_specialists: [leakedSp3] }).errors.some((e) => e.code === 'specialist_3_forbidden_key'));
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [leakedSp3] }).errors.some((e) => e.code === 'specialist_3_forbidden_key'));

const trialSp = makeSeal(baseSnap, { role: 'specialist-2', phase: 'initial_analysis', identity_id: 'sp-2', session_id: 's-sp-2', verdict_origin: 'trial', content: { entry_id: 'DEC-1', status: 'consistent' } });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-a', seal: agentASeal, sealed_specialists: [trialSp] }).errors.some((e) => e.code === 'trial_specialist_in_live_review'));
assert.ok(evaluateReviewState(makeValidState(baseSnap, { specialists: [trialSp] })).errors.some((e) => e.code === 'trial_specialist_in_live_review'));

const legitCodeSnap = makeBaseSnapshot({
  new_code_entries: [
    { path: 'src/notify.mjs', content: 'export function get() { return fetch("https://api.github.com/repos/o/r/issues/1"); }' },
  ],
  parameters: [...makeBaseSnapshot().parameters, { path: 'src/data.json', content: '{"why":"timeout","decisions":["retry"]}' }],
  tests: [{ path: 'test/api.test.mjs', content: 'assert.equal(url, "/issues/1");' }],
});
const legitBlind = buildAgentInputBundle(legitCodeSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(legitBlind.ok, true, JSON.stringify(legitBlind.errors));
const dataAsCode = makeBaseSnapshot({ new_code_entries: [...legitCodeSnap.new_code_entries, legitCodeSnap.parameters.at(-1)], tests: legitCodeSnap.tests });
assert.ok(buildAgentInputBundle(dataAsCode, { target: 'agent-b-blind', sentinels: [SENTINEL] }).errors.some((e) => e.code === 'entry_nature_mismatch' && e.field === 'new_code_entries:src/data.json'));
assert.ok(evaluateReviewState(makeValidState(dataAsCode)).errors.some((e) => e.code === 'entry_nature_mismatch'));
assert.equal(buildAgentInputBundle(legitCodeSnap, { target: 'specialist-4', sentinels: [SENTINEL] }).ok, true);

for (const [label, snapPatch, code] of [
  ['sentinel in problem_statement', { problem_statement: `Fix retries (${SENTINEL})` }, 'leak_sentinel'],
  ['PR URL in problem_statement', { problem_statement: 'See https://github.com/org/example/pull/102 for why' }, 'leak_issue_pr_link'],
  ['PR ref in problem_statement', { problem_statement: 'Follow rationale in PR #102' }, 'leak_issue_pr_reference'],
  ['short ref in problem_statement', { problem_statement: 'See org/example#101 for context' }, 'leak_issue_pr_reference'],
  ['relative path in problem_statement', { problem_statement: 'Check /pull/102 notes' }, 'leak_issue_pr_link'],
  ['encoded sentinel in resources', { resources: [{ path: 'src/r.json', content: `x=${encodeURIComponent(SENTINEL)}` }] }, 'leak_sentinel'],
  ['stray percent encoded sentinel', { resources: [{ path: 'src/r.json', content: `x=%${encodeURIComponent(SENTINEL)}` }] }, 'leak_sentinel'],
  ['forbidden key on code wrapper', { new_code_entries: [{ path: 'src/notify.mjs', content: 'export const a = 1;', rationale: 'sneaky' }] }, 'leak_forbidden_key'],
]) {
  const res = buildAgentInputBundle(makeBaseSnapshot(snapPatch), { target: 'agent-b-blind', sentinels: [SENTINEL] });
  assert.equal(res.ok, false, label);
  assert.ok(res.errors.some((e) => e.code === code), label);
}

for (const [label, proofPatch, code] of [
  ['simulated flag', { simulated: true, tree_digest: baseSnap.tree_digest }, 'simulated_consumer_proof'],
  ['simulated string flag', { simulated: 'true', tree_digest: baseSnap.tree_digest }, 'simulated_consumer_proof'],
  ['simulation origin', { verdict_origin: 'simulation', tree_digest: baseSnap.tree_digest }, 'non_live_consumer_proof'],
  ['trial origin', { verdict_origin: 'trial', tree_digest: baseSnap.tree_digest }, 'non_live_consumer_proof'],
  ['missing origin', { verdict_origin: '', tree_digest: baseSnap.tree_digest }, 'consumer_proof_missing_origin'],
  ['not measured', { evidence_kind: 'reasoned', tree_digest: baseSnap.tree_digest }, 'consumer_proof_not_measured'],
  ['base_sha only binding', { base_sha: BASE_SHA, tree_digest: undefined, git_tree_oid: undefined, snapshot_digest: undefined }, 'consumer_proof_missing_candidate_binding'],
  ['revision base_sha only', { base_sha: BASE_SHA, revision: BASE_SHA, tree_digest: undefined, git_tree_oid: undefined, snapshot_digest: undefined }, 'consumer_proof_missing_candidate_binding'],
  ['missing candidate binding', { base_sha: undefined, tree_digest: undefined, git_tree_oid: undefined, snapshot_digest: undefined }, 'consumer_proof_missing_candidate_binding'],
  ['minimal proof', { classification: undefined, tree_digest: baseSnap.tree_digest }, 'unclassified_text_fragment'],
  ['insensitive operational resource', { tree_digest: baseSnap.tree_digest, without_text_result: { status: 'ok', output: 'delivery_failed' } }, 'insensitive_consumer_proof'],
  ['pure explanation changes output', { tree_digest: baseSnap.tree_digest, classification: 'pure_explanation', with_text_result: { status: 'ok', out: 'a' }, without_text_result: { status: 'ok', out: 'b' } }, 'pure_explanation_changes_output'],
  ['missing consumer name', { tree_digest: baseSnap.tree_digest, consumer: '' }, 'missing_consumer_name'],
  ['wrong base_sha', { tree_digest: baseSnap.tree_digest, base_sha: FOREIGN_REV }, 'consumer_proof_revision_mismatch'],
  ['wrong tree_digest', { tree_digest: sha256Hex('other-tree') }, 'consumer_proof_revision_mismatch'],
  ['loader only dependency', { tree_digest: baseSnap.tree_digest, without_text_result: { status: 'error', kind: 'loader_error' }, without_loader_result: { status: 'ok' } }, 'loader_only_dependency'],
]) {
  const pre = makeBaseSnapshot({ consumer_proofs: [makeProof(proofPatch)] });
  const proofResolved = proofPatch.tree_digest === baseSnap.tree_digest
    ? makeProof({ ...proofPatch, tree_digest: pre.tree_digest })
    : makeProof(proofPatch);
  const snap = makeBaseSnapshot({ consumer_proofs: [proofResolved] });
  const res = evaluateReviewState(makeValidState(snap));
  assert.equal(res.approved, false, label);
  assert.ok(res.errors.some((e) => e.code === code), `${label}: expected ${code}, got ${JSON.stringify(res.errors)}`);
}

const pureExplainPre = makeBaseSnapshot({ consumer_proofs: [makeProof({ classification: 'pure_explanation', tree_digest: baseSnap.tree_digest, with_text_result: { status: 'ok', out: 'same' }, without_text_result: { status: 'ok', out: 'same' } })] });
const pureExplainOk = makeBaseSnapshot({
  consumer_proofs: [makeProof({
    classification: 'pure_explanation',
    tree_digest: pureExplainPre.tree_digest,
    with_text_result: { status: 'ok', out: 'same' },
    without_text_result: { status: 'ok', out: 'same' },
  })],
});
assert.equal(evaluateReviewState(makeValidState(pureExplainOk)).status, 'approved');

const emptyBindingSnap = makeBaseSnapshot({
  tool_binding: { tool_name: 'shipguard-task-review', tool_version: '1.0.0', rule_sha256: ZERO_SHA, analyzer_versions: {} },
});
const emptyBindingEval = evaluateReviewState(makeValidState(emptyBindingSnap));
assert.ok(emptyBindingEval.errors.some((e) => e.code === 'missing_or_invalid_rule_sha256'));
assert.ok(emptyBindingEval.errors.some((e) => e.code === 'missing_analyzer_versions'));

assert.ok(evaluateReviewState(makeValidState(baseSnap), { expectedRuleSha256: sha256Hex('other-rule') }).errors.some((e) => e.code === 'unexpected_rule_sha256'));

const completeForeignTree = makeBaseSnapshot({
  write_tracking: makeCompleteWriteTracking(baseSnap, { tree_digest: sha256Hex('wrong-tree'), base_sha: FOREIGN_REV }),
});
const cftEval = evaluateReviewState(makeValidState(completeForeignTree));
assert.ok(cftEval.errors.some((e) => e.code === 'write_tracking_base_sha_mismatch'));
assert.ok(cftEval.errors.some((e) => e.code === 'write_tracking_tree_mismatch'));

const stringMissingVersions = makeBaseSnapshot({
  write_tracking: makeCompleteWriteTracking(baseSnap, { missing_versions: 'v2' }),
});
assert.ok(evaluateReviewState(makeValidState(stringMissingVersions)).errors.some((e) => e.code === 'invalid_missing_versions_type'));

const zeroReplaySnap = makeBaseSnapshot({
  write_tracking: {
    status: 'replayed_proven',
    sequence_count: 2,
    missing_versions: [],
    base_sha: BASE_SHA,
    tree_digest: baseSnap.tree_digest,
    replay_proof_digest: ZERO_SHA,
  },
});
const zeroReplayEval = evaluateReviewState(makeValidState(zeroReplaySnap));
assert.ok(zeroReplayEval.errors.some((e) => e.code === 'missing_or_invalid_replay_proof'));
assert.ok(zeroReplayEval.errors.some((e) => e.code === 'missing_replay_proof_artifact'));

const replayOkSnap = makeBaseSnapshot({ write_tracking: makeReplayedWriteTracking(baseSnap) });
assert.equal(evaluateReviewState(makeValidState(replayOkSnap)).status, 'approved');

const simReplayRp = {
  base_sha: BASE_SHA,
  tree_digest: baseSnap.tree_digest,
  git_tree_oid: '',
  simulated: true,
  verdict_origin: 'trial',
  versions: [
    { version: 'v1', sha256: sha256Hex('v1') },
    { version: 'v2', sha256: sha256Hex('v2') },
  ],
};
const simReplaySnap = makeBaseSnapshot({
  write_tracking: {
    status: 'replayed_proven',
    sequence_count: 2,
    missing_versions: [],
    base_sha: BASE_SHA,
    tree_digest: baseSnap.tree_digest,
    replay_proof: simReplayRp,
    replay_proof_digest: sha256Hex(canonicalJson(simReplayRp)),
  },
});
const simReplayEval = evaluateReviewState(makeValidState(simReplaySnap));
assert.ok(simReplayEval.errors.some((e) => e.code === 'simulated_replay_proof'));
assert.ok(simReplayEval.errors.some((e) => e.code === 'non_live_replay_proof'));

const dupReplayRp = {
  base_sha: BASE_SHA,
  tree_digest: baseSnap.tree_digest,
  git_tree_oid: '',
  verdict_origin: 'live',
  versions: [
    { version: 'v1', sha256: sha256Hex('v1') },
    { version: 'v1', sha256: sha256Hex('v1') },
  ],
};
const dupReplaySnap = makeBaseSnapshot({
  write_tracking: {
    status: 'replayed_proven',
    sequence_count: 2,
    missing_versions: [],
    base_sha: BASE_SHA,
    tree_digest: baseSnap.tree_digest,
    replay_proof: dupReplayRp,
    replay_proof_digest: sha256Hex(canonicalJson(dupReplayRp)),
  },
});
assert.ok(evaluateReviewState(makeValidState(dupReplaySnap)).errors.some((e) => e.code === 'duplicate_replay_proof_versions'));

const wrongCountReplay = makeReplayedWriteTracking(baseSnap, { sequence_count: 99 });
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ write_tracking: wrongCountReplay }))).errors.some((e) => e.code === 'replay_proof_count_mismatch'));

const tamperedReplayDigest = makeReplayedWriteTracking(baseSnap, { replay_proof_digest: sha256Hex('forged-replay') });
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ write_tracking: tamperedReplayDigest }))).errors.some((e) => e.code === 'replay_proof_digest_mismatch'));

const revMismatchRp = {
  base_sha: FOREIGN_REV,
  tree_digest: baseSnap.tree_digest,
  verdict_origin: 'live',
  evidence_kind: 'measured',
  versions: [
    { version: 'v1', sha256: sha256Hex('v1-content') },
    { version: 'v2', sha256: sha256Hex('v2-content') },
  ],
};
const revMismatchSnap = makeBaseSnapshot({
  write_tracking: {
    status: 'replayed_proven',
    sequence_count: 2,
    missing_versions: [],
    base_sha: BASE_SHA,
    tree_digest: baseSnap.tree_digest,
    replay_proof: revMismatchRp,
    replay_proof_digest: sha256Hex(canonicalJson(revMismatchRp)),
  },
});
assert.ok(evaluateReviewState(makeValidState(revMismatchSnap)).errors.some((e) => e.code === 'replay_proof_revision_mismatch'));

const simVersionRp = {
  base_sha: BASE_SHA,
  tree_digest: baseSnap.tree_digest,
  verdict_origin: 'live',
  evidence_kind: 'measured',
  versions: [
    { version: 'v1', sha256: sha256Hex('v1-content'), simulated: true },
    { version: 'v2', sha256: sha256Hex('v2-content') },
  ],
};
const simVersionSnap = makeBaseSnapshot({
  write_tracking: {
    status: 'replayed_proven',
    sequence_count: 2,
    missing_versions: [],
    base_sha: BASE_SHA,
    tree_digest: baseSnap.tree_digest,
    replay_proof: simVersionRp,
    replay_proof_digest: sha256Hex(canonicalJson(simVersionRp)),
  },
});
assert.ok(evaluateReviewState(makeValidState(simVersionSnap)).errors.some((e) => e.code === 'simulated_replay_proof_version'));

const trialVersionRp = {
  base_sha: BASE_SHA,
  tree_digest: baseSnap.tree_digest,
  verdict_origin: 'live',
  evidence_kind: 'measured',
  versions: [
    { version: 'v1', sha256: sha256Hex('v1-content'), verdict_origin: 'trial' },
    { version: 'v2', sha256: sha256Hex('v2-content') },
  ],
};
const trialVersionSnap = makeBaseSnapshot({
  write_tracking: {
    status: 'replayed_proven',
    sequence_count: 2,
    missing_versions: [],
    base_sha: BASE_SHA,
    tree_digest: baseSnap.tree_digest,
    replay_proof: trialVersionRp,
    replay_proof_digest: sha256Hex(canonicalJson(trialVersionRp)),
  },
});
assert.ok(evaluateReviewState(makeValidState(trialVersionSnap)).errors.some((e) => e.code === 'non_live_replay_proof_version'));

const lateSealEval = evaluateReviewState(makeValidState(baseSnap, {
  agent_b_blind_seal: makeSeal(baseSnap, { sealed_at: '2026-12-22T10:10:00.000Z' }),
  rationale_exposed_at: '2026-12-22T10:05:00.000Z',
}));
assert.equal(lateSealEval.approved, false);
assert.ok(lateSealEval.errors.some((e) => e.code === 'seal_after_exposure'));

const dupSp1 = makeSeal(baseSnap, { role: 'specialist-1', phase: 'initial_analysis', identity_id: 'sp-dup', session_id: 's-sp-dup1', content: { decision_points: ['a'] } });
const dupSp2 = makeSeal(baseSnap, { role: 'specialist-2', phase: 'initial_analysis', identity_id: 'sp-dup', session_id: 's-sp-dup2', content: { entry_id: 'DEC-1', status: 'consistent' } });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [dupSp1, dupSp2] }).errors.some((e) => e.code === 'duplicate_specialist_identity'));
assert.ok(evaluateReviewState(makeValidState(baseSnap, { specialists: [dupSp1, dupSp2] })).errors.some((e) => e.code === 'duplicate_specialist_identity'));

const dupSessSp1 = makeSeal(baseSnap, { role: 'specialist-1', phase: 'initial_analysis', identity_id: 'sp-u1', session_id: 's-sp-same', content: { decision_points: ['a'] } });
const dupSessSp2 = makeSeal(baseSnap, { role: 'specialist-2', phase: 'initial_analysis', identity_id: 'sp-u2', session_id: 's-sp-same', content: { entry_id: 'DEC-1', status: 'consistent' } });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [dupSessSp1, dupSessSp2] }).errors.some((e) => e.code === 'duplicate_specialist_session'));
assert.ok(evaluateReviewState(makeValidState(baseSnap, { specialists: [dupSessSp1, dupSessSp2] })).errors.some((e) => e.code === 'duplicate_specialist_session'));

const simVerdictEval = evaluateReviewState(makeValidState(baseSnap, {
  agent_a_verdict: makeVerdict(baseSnap, { verdict_origin: 'live', simulated: true }),
}));
assert.ok(simVerdictEval.errors.some((e) => e.code === 'simulated_verdict_forbidden'));

const simStrVerdictEval = evaluateReviewState(makeValidState(baseSnap, {
  agent_a_verdict: makeVerdict(baseSnap, { verdict_origin: 'live', simulated: 'true' }),
}));
assert.ok(simStrVerdictEval.errors.some((e) => e.code === 'simulated_verdict_forbidden'));

const simStrSealEval = evaluateReviewState(makeValidState(baseSnap, {
  agent_b_blind_seal: { ...makeSeal(baseSnap), simulated: 'true' },
}));
assert.ok(simStrSealEval.errors.some((e) => e.code === 'agent_b_seal_simulated_seal_forbidden'));

const simStrGate = makeGateResult(baseSnap, { simulated: 'true' });
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: simStrGate }))).errors.some((e) => e.code === 'simulated_gate_result'));

const bareParamProofSnap = makeBaseSnapshot({
  consumer_proofs: [{ id: 'p-bare', classification: 'parameter', base_sha: BASE_SHA, tree_digest: baseSnap.tree_digest, verdict_origin: 'live', evidence_kind: 'measured' }],
});
assert.ok(evaluateReviewState(makeValidState(bareParamProofSnap)).errors.some((e) => e.code === 'missing_proof_fragment'));

const paramNoMeasureSnap = makeBaseSnapshot({
  consumer_proofs: [{ id: 'p-nom', classification: 'parameter', fragment: 'max', consumer: 'retry', base_sha: BASE_SHA, tree_digest: baseSnap.tree_digest, verdict_origin: 'live', evidence_kind: 'measured' }],
});
assert.ok(evaluateReviewState(makeValidState(paramNoMeasureSnap)).errors.some((e) => e.code === 'missing_measurement_evidence'));

const noDecisionsSnap = makeBaseSnapshot({ decisions: [] });
assert.ok(evaluateReviewState(makeValidState(noDecisionsSnap)).errors.some((e) => e.code === 'missing_decisions'));

const emptyDecisionObjSnap = makeBaseSnapshot({ decisions: [{}] });
assert.ok(evaluateReviewState(makeValidState(emptyDecisionObjSnap)).errors.some((e) => e.code === 'invalid_decision_entry'));

const noGateEval = evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: null }), { gate_result: null }));
assert.ok(noGateEval.errors.some((e) => e.code === 'missing_gate_result'));

const selfDeclaredGate = { status: 'clean', exit_code: 0, verdict_origin: 'live', simulated: false, violations: [], base_sha: BASE_SHA, tree_digest: baseSnap.tree_digest, rule_sha256: RULE_SHA };
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: selfDeclaredGate }))).errors.some((e) => e.code === 'invalid_gate_schema'));

const staleGate = makeGateResult(baseSnap, { stale: true });
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: staleGate }))).errors.some((e) => e.code === 'stale_gate_result'));

const failGateBase = makeGateResult(baseSnap);
const failGate = {
  ...failGateBase,
  exit: 1,
  summary: { ...failGateBase.summary, clean: 0, violations: 1, findings: 1 },
  files: [{ ...failGateBase.files[0], status: 'violations', exit: 1, findings: [{ line: 1, kind: 'comment' }] }, ...failGateBase.files.slice(1)],
};
const failGateEval = evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: failGate })));
assert.ok(failGateEval.errors.some((e) => e.code === 'gate_not_clean'));
assert.ok(failGateEval.errors.some((e) => e.code === 'gate_violations_present'));

const badRuleGate = makeGateResult(baseSnap, { rule: { status: 'verified', command: 'pdd', sha256: sha256Hex('other-rule'), expected: sha256Hex('other-rule'), exit: 0 } });
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: badRuleGate }))).errors.some((e) => e.code === 'gate_rule_sha256_mismatch'));

const unverifiedRuleGate = makeGateResult(baseSnap, { rule: { status: 'consistent', command: 'pdd', sha256: RULE_SHA, expected: null, exit: 0 } });
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: unverifiedRuleGate })), { expectedRuleSha256: RULE_SHA }).errors.some((e) => e.code === 'gate_rule_unverified'));

const missingFileGate = makeGateResult(baseSnap, { files: [] });
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: missingFileGate }))).errors.some((e) => e.code === 'gate_missing_changed_file'));

const wrongHashFiles = makeGateResult(baseSnap).files.map((f, idx) => (idx === 0 ? { ...f, sha256: sha256Hex('wrong-bytes') } : f));
const wrongHashGate = makeGateResult(baseSnap, { files: wrongHashFiles });
assert.ok(evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: wrongHashGate }))).errors.some((e) => e.code === 'gate_file_sha256_mismatch'));

const simGate = makeGateResult(baseSnap, { simulated: true, verdict_origin: 'trial' });
const simGateEval = evaluateReviewState(makeValidState(makeBaseSnapshot({ gate_result: simGate })));
assert.ok(simGateEval.errors.some((e) => e.code === 'simulated_gate_result'));
assert.ok(simGateEval.errors.some((e) => e.code === 'non_live_gate_result'));

const authorMismatchEval = evaluateReviewState(makeValidState(baseSnap, {
  author: { identity_id: 'reviewer-a', session_id: 'session-a' },
}));
assert.ok(authorMismatchEval.errors.some((e) => e.code === 'author_snapshot_mismatch'));

const missingWtSnap = makeBaseSnapshot({ write_tracking: undefined });
assert.equal(missingWtSnap.write_tracking.status, 'unknown');
assert.ok(evaluateReviewState(makeValidState(missingWtSnap)).errors.some((e) => e.code === 'write_sequence_unknown'));

const lostSnap = makeBaseSnapshot({ write_tracking: { status: 'lost_unproven', sequence_count: 2, missing_versions: ['v1'] } });
const wtTampered = { ...lostSnap, write_tracking: makeCompleteWriteTracking(lostSnap) };
assert.ok(verifySnapshotDigest(wtTampered).errors.some((e) => e.code === 'write_tracking_digest_mismatch'));

const incompleteCodeCoverageSnap = makeBaseSnapshot({
  files: [
    { path: 'src/notify.mjs', role: 'code', mode: '644', sha256: sha256Hex('a'), change_kind: 'modified' },
    { path: 'src/second.mjs', role: 'code', mode: '644', sha256: sha256Hex('b'), change_kind: 'modified' },
  ],
});
assert.ok(evaluateReviewState(makeValidState(incompleteCodeCoverageSnap)).errors.some((e) => e.code === 'missing_new_code_entry_coverage'));

const missingOldCoverageSnap = makeBaseSnapshot({
  effective_changes: [
    { status: 'M', path: 'src/notify.mjs', mode_before: '100644', mode_after: '100644', oid_before: 'a', oid_after: 'b' },
  ],
  old_code_entries: [],
});
assert.ok(evaluateReviewState(makeValidState(missingOldCoverageSnap)).errors.some((e) => e.code === 'missing_old_code_entry_coverage'));

const renamedIntoWithheldSnap = makeBaseSnapshot({
  effective_changes: [
    { status: 'M', path: 'src/notify.mjs', mode_before: '100644', mode_after: '100644', oid_before: 'a', oid_after: 'b' },
    { status: 'R', path: 'docs/decisions/guard.md', old_path: 'src/guard.mjs', mode_before: '100644', mode_after: '100644', oid_before: 'c', oid_after: 'd' },
  ],
  withheld_from_blind: [{ path: 'docs/decisions/guard.md', sha256: sha256Hex('guard'), reason: 'decision_log' }],
});
assert.ok(evaluateReviewState(makeValidState(renamedIntoWithheldSnap)).errors.some((e) => e.code === 'missing_old_code_entry_coverage' && e.field === 'src/guard.mjs'));
const renamedWithinWithheldSnap = makeBaseSnapshot({
  effective_changes: [
    { status: 'M', path: 'src/notify.mjs', mode_before: '100644', mode_after: '100644', oid_before: 'a', oid_after: 'b' },
    { status: 'R', path: 'docs/decisions/guard.md', old_path: 'docs/decisions/old-guard.md', mode_before: '100644', mode_after: '100644', oid_before: 'c', oid_after: 'd' },
  ],
  withheld_from_blind: [{ path: 'docs/decisions/guard.md', sha256: sha256Hex('guard'), reason: 'decision_log' }],
});
assert.ok(!evaluateReviewState(makeValidState(renamedWithinWithheldSnap)).errors.some((e) => e.code === 'missing_old_code_entry_coverage'));

const deletionOnlySnap = makeBaseSnapshot({
  repo_state: { tracked_modified: [], staged: [], untracked: [], deleted: [{ path: 'src/legacy.mjs', status: 'D' }], renamed: [], generated: [] },
  files: [{ path: 'src/legacy.mjs', role: 'code', mode: '644', sha256: sha256Hex('legacy'), change_kind: 'deleted' }],
  effective_changes: [{ status: 'D', path: 'src/legacy.mjs', mode_before: '100644', mode_after: '000000', oid_before: 'a', oid_after: '' }],
  old_code_entries: [{ path: 'src/legacy.mjs', content: 'export const legacy = true;\n' }],
  new_code_entries: [],
  parameters: [],
  resources: [],
  gate_result: null,
});
const deletionOnlyEval = evaluateReviewState(makeValidState(deletionOnlySnap, { gate_result: null }));
assert.equal(deletionOnlyEval.status, 'approved', JSON.stringify(deletionOnlyEval.errors));
const deletionWithoutOldSnap = makeBaseSnapshot({
  repo_state: { tracked_modified: [], staged: [], untracked: [], deleted: [{ path: 'src/legacy.mjs', status: 'D' }], renamed: [], generated: [] },
  files: [{ path: 'src/legacy.mjs', role: 'code', mode: '644', sha256: sha256Hex('legacy'), change_kind: 'deleted' }],
  effective_changes: [{ status: 'D', path: 'src/legacy.mjs', mode_before: '100644', mode_after: '000000', oid_before: 'a', oid_after: '' }],
  old_code_entries: [],
  new_code_entries: [],
  parameters: [],
  resources: [],
  gate_result: null,
});
assert.ok(evaluateReviewState(makeValidState(deletionWithoutOldSnap, { gate_result: null })).errors.some((e) => e.code === 'missing_old_code_entry_coverage'));
const oldAnalyzerSnap = makeBaseSnapshot();
const oldAnalyzerReport = { ...oldAnalyzerSnap.gate_result, analyzers: { ...oldAnalyzerSnap.gate_result.analyzers, version: '0.3.0' } };
assert.ok(evaluateReviewState(makeValidState(oldAnalyzerSnap, { gate_result: oldAnalyzerReport })).errors.some((e) => e.code === 'gate_analyzer_versions_mismatch'));
const modifiedWithoutGateSnap = makeBaseSnapshot({ gate_result: null });
assert.ok(evaluateReviewState(makeValidState(modifiedWithoutGateSnap, { gate_result: null })).errors.some((e) => e.code === 'missing_gate_result'));

const withheldCodeSnap = makeBaseSnapshot({
  withheld_from_blind: [{ path: 'src/notify.mjs', sha256: sha256Hex('c'), reason: 'decision_log' }],
});
assert.ok(evaluateReviewState(makeValidState(withheldCodeSnap)).errors.some((e) => e.code === 'withheld_path_not_allowlisted'));

for (const badPath of ['src/limits.json', 'bin/tool', '.github/workflows/ci.yml', 'config.yaml', 'SKILL.md', 'docs/decisions/SKILL.md', 'docs/pdd/AGENTS.md', 'docs/decisions/CLAUDE.md', 'docs/pdd/limites.json', 'docs-decision.json', 'docs/decisions/adr.decision.json']) {
  const badSnap = makeBaseSnapshot({
    withheld_from_blind: [{ path: badPath, sha256: sha256Hex('c'), reason: 'decision_log' }],
  });
  assert.ok(evaluateReviewState(makeValidState(badSnap)).errors.some((e) => e.code === 'withheld_path_not_allowlisted'), badPath);
}

const withheldContentSnap = makeBaseSnapshot({
  withheld_from_blind: [{ path: 'docs-decision.md', sha256: sha256Hex('c'), reason: 'decision_log', content: '{"why":"leak"}' }],
});
assert.ok(evaluateReviewState(makeValidState(withheldContentSnap)).errors.some((e) => e.code === 'withheld_entry_must_not_embed_content'));

const withheldOverlapSnap = makeBaseSnapshot({
  withheld_from_blind: [{ path: 'src/retry-config.json', sha256: sha256Hex('c'), reason: 'decision_log' }],
});
assert.ok(evaluateReviewState(makeValidState(withheldOverlapSnap)).errors.some((e) => e.code === 'withheld_path_not_allowlisted'));

const withheldAllowedOverlapSnap = makeBaseSnapshot({
  resources: [{ path: 'docs/decisions/adr-1.md', content: 'decision' }],
  withheld_from_blind: [{ path: 'docs/decisions/adr-1.md', sha256: sha256Hex('decision'), reason: 'decision_log' }],
});
assert.ok(evaluateReviewState(makeValidState(withheldAllowedOverlapSnap)).errors.some((e) => e.code === 'withheld_path_also_exposed'));

const approvingSpecialists = happySpecialists.map((sp) => makeSeal(baseSnap, {
  role: sp.role,
  phase: 'initial_analysis',
  identity_id: sp.identity_id,
  session_id: sp.session_id,
  content: { decision: 'approve', summary: 'looks good' },
}));
const nonOverrideCheck = evaluateReviewState(makeValidState(baseSnap, {
  specialists: approvingSpecialists,
  agent_b_verdict: makeVerdict(baseSnap, {
    role: 'agent-b',
    identity_id: 'reviewer-b',
    session_id: 'session-b',
    decision: 'reject',
    rationale: 'Injected Agent B rejection verifies approving specialists cannot override it.',
  }),
}));
assert.equal(nonOverrideCheck.status, 'rework_required');
assert.equal(nonOverrideCheck.approved, false);
assert.equal(nonOverrideCheck.advisory_specialists.every((sp) => sp.voting === false), true);

for (const [label, patch, digestField, tamper] of [
  ['problem_statement', { problem_statement: 'Changed requirement text.' }, 'problem_statement_digest', (s) => ({ ...s, problem_statement: 'Tampered.' })],
  ['old_code_entries', { old_code_entries: [{ path: 'src/notify.mjs', content: 'old mutated' }] }, 'old_code_entries_digest', (s) => ({ ...s, old_code_entries: [{ path: 'src/notify.mjs', content: 'tampered' }] })],
  ['new_code_entries', { new_code_entries: [{ path: 'src/notify.mjs', content: 'new mutated' }] }, 'new_code_entries_digest', (s) => ({ ...s, new_code_entries: [{ path: 'src/notify.mjs', content: 'tampered' }] })],
  ['parameters', { parameters: [{ path: 'src/retry-config.json', content: '{"max":9}' }] }, 'parameters_digest', (s) => ({ ...s, parameters: [{ path: 'src/retry-config.json', content: '{"max":99}' }] })],
  ['resources', { resources: [{ path: 'src/messages.json', content: '{"retry_exhausted":"other"}' }] }, 'resources_digest', (s) => ({ ...s, resources: [{ path: 'src/messages.json', content: '{"retry_exhausted":"tampered"}' }] })],
  ['author_egm_inventory', { author_egm_inventory: { items: ['DEC-1'] } }, 'author_egm_inventory_digest', (s) => ({ ...s, author_egm_inventory: { items: ['TAMPERED'] } })],
]) {
  assert.equal(verifySnapshotDigest(tamper(baseSnap)).ok, false, `${label}: tampered digest must fail`);
  const mutatedSnap = makeBaseSnapshot(patch);
  const diff = compareAssiette(baseSnap, mutatedSnap);
  assert.equal(diff.invalidates_verdicts, true, `${label}: mutation must invalidate verdicts`);
  assert.ok(diff.changed_fields.includes(digestField), `${label}: expected ${digestField}`);
  assert.equal(evaluateReviewState(makeValidState(baseSnap, { current_snapshot: mutatedSnap })).status, 'stale_snapshot', label);
}

const afterVerdictCommentSnap = makeBaseSnapshot({
  issue_pr_context: {
    ...baseSnap.issue_pr_context,
    comments: [
      ...baseSnap.issue_pr_context.comments,
      { id: 'c3', substantive: false, kind: 'verdict', text: 'Agent A approved.' },
      { id: 'c4', substantive: false, kind: 'ack', text: 'Acknowledged.' },
    ],
  },
});
assert.equal(compareAssiette(baseSnap, afterVerdictCommentSnap).loop_prevented, true);

for (const [label, patch, code] of [
  ['verdict wrong snapshot_digest', { agent_a_verdict: makeVerdict(baseSnap, { snapshot_digest: sha256Hex('other-snap') }) }, 'verdict_snapshot_mismatch'],
  ['verdict wrong tree_digest', { agent_a_verdict: makeVerdict(baseSnap, { tree_digest: sha256Hex('other-tree') }) }, 'verdict_tree_mismatch'],
  ['verdict wrong cycle', { agent_a_verdict: makeVerdict(baseSnap, { cycle: 1 }) }, 'verdict_cycle_mismatch'],
  ['verdict wrong decisions_digest', { agent_a_verdict: makeVerdict(baseSnap, { decisions_digest: sha256Hex('other-dec') }) }, 'verdict_decisions_digest_mismatch'],
  ['seal wrong session_id', { agent_b_blind_seal: makeSeal(baseSnap, { session_id: 'other-session' }) }, 'agent_b_seal_seal_session_mismatch'],
  ['seal wrong identity_id', { agent_b_blind_seal: makeSeal(baseSnap, { identity_id: 'other-id' }) }, 'agent_b_seal_seal_identity_mismatch'],
]) {
  assert.ok(evaluateReviewState(makeValidState(baseSnap, patch)).errors.some((e) => e.code === code), label);
}

assert.equal(evaluateReviewState(makeValidState(baseSnap, {
  cycle: 0,
  agent_a_verdict: makeVerdict(baseSnap, { cycle: 0, decision: 'reject' }),
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', cycle: 0 }),
})).status, 'rework_required');
assert.equal(evaluateReviewState(makeValidState(baseSnap, {
  cycle: 1,
  agent_a_verdict: makeVerdict(baseSnap, { cycle: 1, decision: 'changes_requested' }),
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', cycle: 1 }),
})).status, 'rework_required');
assert.equal(evaluateReviewState(makeValidState(baseSnap, {
  cycle: 2,
  agent_a_verdict: makeVerdict(baseSnap, { cycle: 2, decision: 'reject' }),
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', cycle: 2 }),
})).status, 'arbitration_required');

const fixtureRoot = mkdtempSync(resolve(tmpdir(), 'shipguard-task-review-'));
try {
  const repoDir = resolve(fixtureRoot, 'repo');
  execFileSync('git', ['init', repoDir]);
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'fixture@example.invalid']);
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Fixture Author']);
  execFileSync('mkdir', ['-p', resolve(repoDir, 'src')]);
  writeFileSync(resolve(repoDir, 'src/app.mjs'), 'export const value = 1;\n');
  writeFileSync(resolve(repoDir, 'src/old.mjs'), 'export const old = true;\n');
  writeFileSync(resolve(repoDir, 'src/drop.mjs'), 'export const drop = true;\n');
  writeFileSync(resolve(repoDir, 'src/mode.sh'), 'echo ok\n');
  execFileSync('git', ['-C', repoDir, 'add', '.']);
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'base']);

  const initialHead = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  writeFileSync(resolve(repoDir, 'src/app.mjs'), 'export const value = 2;\n');
  execFileSync('git', ['-C', repoDir, 'mv', 'src/old.mjs', 'src/renamed.mjs']);
  unlinkSync(resolve(repoDir, 'src/drop.mjs'));
  writeFileSync(resolve(repoDir, 'src/new.mjs'), 'export const extra = 3;\n');
  chmodSync(resolve(repoDir, 'src/mode.sh'), 0o755);

  const rawCliSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  const cliAuthor = { identity_id: 'cli-author', session_id: 'cli-sa-author' };
  const metaBase = {
    tool_binding: baseSnap.tool_binding,
    author: cliAuthor,
    write_tracking: {
      status: 'complete',
      sequence_count: 5,
      missing_versions: [],
      base_sha: initialHead,
      tree_digest: rawCliSnap.tree_digest,
      git_tree_oid: rawCliSnap.git_tree_oid,
    },
    gate_result: makeGateResult({
      base_sha: initialHead,
      tool_binding: baseSnap.tool_binding,
      new_code_entries: [
        { path: 'src/app.mjs', content: 'export const value = 2;\n' },
        { path: 'src/renamed.mjs', content: 'export const old = true;\n' },
        { path: 'src/new.mjs', content: 'export const extra = 3;\n' },
        { path: 'src/mode.sh', content: 'echo ok\n' },
      ],
    }),
    problem_statement: 'Update app value and clean helper.',
    old_code_entries: [
      { path: 'src/app.mjs', content: 'export const value = 1;\n' },
      { path: 'src/old.mjs', content: 'export const old = true;\n' },
      { path: 'src/drop.mjs', content: 'export const drop = true;\n' },
      { path: 'src/mode.sh', content: 'echo ok\n' },
    ],
    new_code_entries: [
      { path: 'src/app.mjs', content: 'export const value = 2;\n' },
      { path: 'src/renamed.mjs', content: 'export const old = true;\n' },
      { path: 'src/new.mjs', content: 'export const extra = 3;\n' },
      { path: 'src/mode.sh', content: 'echo ok\n' },
    ],
    consumer_proofs: [makeProof({ base_sha: initialHead, tree_digest: rawCliSnap.tree_digest, git_tree_oid: rawCliSnap.git_tree_oid })],
    decisions: [{ id: 'D1', files: ['src/app.mjs'], summary: 'Increment value', rationale: `Needed for fixture. ${SENTINEL}` }],
    author_egm_inventory: { items: ['D1'], note: SENTINEL },
    issue_pr_context: { issue_ref: 'org/example#1', issue_body: SENTINEL },
    rules: { id: 'fixture-rule' },
  };
  const metaPath = resolve(fixtureRoot, 'meta.json');
  writeFileSync(metaPath, JSON.stringify(metaBase));
  const { gate_result: cliGateReport, ...metaNoGate } = metaBase;
  const metaNoGatePath = resolve(fixtureRoot, 'meta-no-gate.json');
  writeFileSync(metaNoGatePath, JSON.stringify(metaNoGate));
  const gateReportPath = resolve(fixtureRoot, 'gate-report.json');
  writeFileSync(gateReportPath, JSON.stringify(cliGateReport));
  const fakeGatePath = resolve(fixtureRoot, 'gate-fixture.mjs');
  writeFileSync(fakeGatePath, "import { readFileSync } from 'node:fs';\nprocess.stdout.write(readFileSync(new URL('./gate-report.json', import.meta.url)));\n");
  const runGateArgs = ['--live-meta', metaNoGatePath, '--run-gate=true', '--gate-cli', fakeGatePath];

  const snapPath = resolve(fixtureRoot, 'snapshot.json');
  const snapRun = spawnSync(process.execPath, [cliPath, 'snapshot', '--repo', repoDir, '--base', initialHead, '--meta', metaPath, '--expected-rule-sha256', RULE_SHA, '--out', snapPath], { encoding: 'utf8' });
  assert.equal(snapRun.status, 0, snapRun.stdout);
  const cliSnap = JSON.parse(readFileSync(snapPath, 'utf8'));

  const sentinelsPath = resolve(fixtureRoot, 'sentinels.json');
  writeFileSync(sentinelsPath, JSON.stringify([SENTINEL]));
  const blindOut = resolve(fixtureRoot, 'blind.json');
  assert.equal(spawnSync(process.execPath, [cliPath, 'bundle', '--snapshot', snapPath, '--role', 'agent-b-blind', '--sentinels', sentinelsPath, '--out', blindOut], { encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(process.execPath, [cliPath, 'check-leak', '--bundle', blindOut, '--sentinels', sentinelsPath], { encoding: 'utf8' }).status, 0);

  const sealInput = resolve(fixtureRoot, 'seal-in.json');
  writeFileSync(sealInput, JSON.stringify({ decision_points: ['value_increment'], counterexamples: [] }));
  const sealOut = resolve(fixtureRoot, 'seal.json');
  assert.equal(spawnSync(process.execPath, [cliPath, 'seal', '--snapshot', snapPath, '--role', 'agent-b', '--phase', 'blind_counter_analysis', '--identity', 'cli-b', '--session', 'cli-sb', '--model-family', 'family-beta', '--origin', 'live', '--cycle', '0', '--sealed-at', '2026-12-22T10:00:00.000Z', '--input', sealInput, '--out', sealOut], { encoding: 'utf8' }).status, 0);
  const cliSeal = JSON.parse(readFileSync(sealOut, 'utf8'));

  const baseCliState = {
    snapshot: cliSnap,
    author: cliAuthor,
    agent_a_verdict: makeVerdict(cliSnap, { identity_id: 'cli-a', session_id: 'cli-sa', model_family: 'family-alpha' }),
    agent_b_blind_bundle: JSON.parse(readFileSync(blindOut, 'utf8')).bundle,
    agent_b_blind_seal: cliSeal,
    agent_b_verdict: makeVerdict(cliSnap, { role: 'agent-b', identity_id: 'cli-b', session_id: 'cli-sb', model_family: 'family-beta' }),
    rationale_exposed_at: '2026-12-22T10:05:00.000Z',
    cycle: 0,
  };
  const statePath = resolve(fixtureRoot, 'state.json');
  writeFileSync(statePath, JSON.stringify(baseCliState));

  const verifyNoRepo = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath], { encoding: 'utf8' });
  assert.equal(verifyNoRepo.status, 1);
  assert.ok(JSON.parse(verifyNoRepo.stdout).errors.some((e) => e.code === 'missing_live_repo'));

  const verifyBadBool = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath, '--require-distinct-families=yes'], { encoding: 'utf8' });
  assert.equal(verifyBadBool.status, 3);

  const verifyOk = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, ...runGateArgs, '--expected-rule-sha256', RULE_SHA], { encoding: 'utf8' });
  assert.equal(verifyOk.status, 0, verifyOk.stdout);
  assert.equal(JSON.parse(verifyOk.stdout).status, 'approved');
  assert.equal(JSON.parse(verifyOk.stdout).gate_run.ran_by_verify, true);
  assert.equal(JSON.parse(verifyOk.stdout).gate_run.gate_cli_sha256, sha256Hex(readFileSync(fakeGatePath)));
  assert.equal(JSON.parse(verifyOk.stdout).approved, true);
  assert.equal(JSON.parse(verifyOk.stdout).real_approval, false);
  assert.equal(JSON.parse(verifyOk.stdout).gate_run.bundled_gate, false);
  assert.ok(JSON.parse(verifyOk.stdout).warnings.some((w) => w.code === 'gate_not_bundled'));
  const echoGatePath = resolve(fixtureRoot, 'gate-echo.mjs');
  writeFileSync(echoGatePath, [
    "import { createHash } from 'node:crypto';",
    "import { readFileSync } from 'node:fs';",
    "import { resolve } from 'node:path';",
    "const report = JSON.parse(readFileSync(new URL('./gate-report.json', import.meta.url), 'utf8'));",
    "const args = process.argv.slice(2).filter((arg, at, all) => !arg.startsWith('--') && !all[at - 1]?.startsWith('--'));",
    "const paths = args.map((arg) => resolve(arg)).concat(process.env.ECHO_GATE_EXTRA ? [process.env.ECHO_GATE_EXTRA] : []);",
    "report.files = paths.map((path) => ({ path, status: 'clean', sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), stale: false, exit: 0, findings: [], inventory: [] }));",
    "report.summary = { ...report.summary, files: report.files.length, clean: report.files.length };",
    "process.stdout.write(JSON.stringify(report));",
    '',
  ].join('\n'));
  const echoGate = (root, extra = {}) => {
    const live = rawCliSnap.effective_changes.filter((change) => change.status !== 'D').map((change) => resolve(root, change.path)).sort();
    return JSON.parse(execFileSync(process.execPath, [echoGatePath, '--rule-sha256', RULE_SHA, ...live], { cwd: root, encoding: 'utf8', env: { ...process.env, ...extra } }));
  };
  const frozenReport = echoGate(repoDir);
  assert.ok(frozenReport.files.every((file) => file.path.startsWith(resolve(repoDir))));
  const freeze = (name, report) => {
    const rootMetaPath = resolve(fixtureRoot, `meta-${name}.json`);
    writeFileSync(rootMetaPath, JSON.stringify({ ...metaNoGate, gate_result: report }));
    const rootSnapPath = resolve(fixtureRoot, `snapshot-${name}.json`);
    assert.equal(spawnSync(process.execPath, [cliPath, 'snapshot', '--repo', repoDir, '--base', initialHead, '--meta', rootMetaPath, '--expected-rule-sha256', RULE_SHA, '--out', rootSnapPath], { encoding: 'utf8' }).status, 0);
    const rootSnap = JSON.parse(readFileSync(rootSnapPath, 'utf8'));
    assert.deepEqual(rootSnap.gate_result.files.map((file) => file.path), rawCliSnap.effective_changes.filter((change) => change.status !== 'D').map((change) => change.path).sort());
    const rootBlind = resolve(fixtureRoot, `blind-${name}.json`);
    assert.equal(spawnSync(process.execPath, [cliPath, 'bundle', '--snapshot', rootSnapPath, '--role', 'agent-b-blind', '--sentinels', sentinelsPath, '--out', rootBlind], { encoding: 'utf8' }).status, 0);
    const rootSeal = resolve(fixtureRoot, `seal-${name}.json`);
    assert.equal(spawnSync(process.execPath, [cliPath, 'seal', '--snapshot', rootSnapPath, '--role', 'agent-b', '--phase', 'blind_counter_analysis', '--identity', 'cli-b', '--session', 'cli-sb', '--model-family', 'family-beta', '--origin', 'live', '--cycle', '0', '--sealed-at', '2026-12-22T10:00:00.000Z', '--input', sealInput, '--out', rootSeal], { encoding: 'utf8' }).status, 0);
    const rootStatePath = resolve(fixtureRoot, `state-${name}.json`);
    writeFileSync(rootStatePath, JSON.stringify({
      ...baseCliState,
      snapshot: rootSnap,
      agent_a_verdict: makeVerdict(rootSnap, { identity_id: 'cli-a', session_id: 'cli-sa', model_family: 'family-alpha' }),
      agent_b_blind_bundle: JSON.parse(readFileSync(rootBlind, 'utf8')).bundle,
      agent_b_blind_seal: JSON.parse(readFileSync(rootSeal, 'utf8')),
      agent_b_verdict: makeVerdict(rootSnap, { role: 'agent-b', identity_id: 'cli-b', session_id: 'cli-sb', model_family: 'family-beta' }),
    }));
    return rootStatePath;
  };
  const rootStatePath = freeze('root', frozenReport);
  const verifyAt = (root, env = {}) => {
    const run = spawnSync(process.execPath, [cliPath, 'verify', '--state', rootStatePath, '--repo', root, '--base', initialHead, '--live-meta', metaNoGatePath, '--run-gate=true', '--gate-cli', echoGatePath, '--expected-rule-sha256', RULE_SHA], { encoding: 'utf8', env: { ...process.env, ...env } });
    return { exit: run.status, ...JSON.parse(run.stdout) };
  };
  const sameRoot = verifyAt(repoDir);
  assert.equal(sameRoot.exit, 0, JSON.stringify(sameRoot.errors));
  assert.equal(sameRoot.status, 'approved');
  const otherParent = mkdtempSync(resolve(tmpdir(), 'shipguard-other-root-'));
  try {
    const otherRoot = resolve(otherParent, 'elsewhere', 'repo');
    cpSync(repoDir, otherRoot, { recursive: true });
    assert.notEqual(resolve(otherRoot), resolve(repoDir));
    assert.notDeepEqual(echoGate(otherRoot).files.map((file) => file.path), frozenReport.files.map((file) => file.path));
    const otherRootRun = verifyAt(otherRoot);
    assert.equal(otherRootRun.exit, 0, JSON.stringify(otherRootRun.errors));
    assert.equal(otherRootRun.status, 'approved');
    assert.equal(otherRootRun.gate_run.ran_by_verify, true);
    const outside = resolve(otherParent, 'outside.mjs');
    writeFileSync(outside, 'export const outside = 1;\n');
    const outsideRun = verifyAt(otherRoot, { ECHO_GATE_EXTRA: outside });
    assert.equal(outsideRun.exit, 1);
    assert.ok(outsideRun.errors.some((e) => e.code === 'invalid_gate_files'), JSON.stringify(outsideRun.errors));
    const changedPath = rawCliSnap.effective_changes.find((change) => change.status !== 'D').path;
    const original = readFileSync(resolve(otherRoot, changedPath));
    writeFileSync(resolve(otherRoot, changedPath), Buffer.concat([original, Buffer.from('export const drift = 1;\n')]));
    const driftRun = verifyAt(otherRoot);
    assert.equal(driftRun.exit, 1);
    assert.ok(driftRun.errors.some((e) => e.code === 'stale_snapshot'), JSON.stringify(driftRun.errors));
    writeFileSync(resolve(otherRoot, changedPath), original);
    renameSync(resolve(otherRoot, changedPath), resolve(otherRoot, `${changedPath}.moved`));
    const movedRun = verifyAt(otherRoot);
    assert.equal(movedRun.exit, 1);
    assert.ok(movedRun.errors.some((e) => e.code === 'stale_snapshot'), JSON.stringify(movedRun.errors));
    renameSync(resolve(otherRoot, `${changedPath}.moved`), resolve(otherRoot, changedPath));
    unlinkSync(resolve(otherRoot, changedPath));
    writeFileSync(outside, original);
    symlinkSync(outside, resolve(otherRoot, changedPath));
    const linkedRun = verifyAt(otherRoot);
    assert.equal(linkedRun.exit, 1);
    assert.equal(linkedRun.approved, false, JSON.stringify(linkedRun.errors));
    unlinkSync(resolve(otherRoot, changedPath));
    writeFileSync(resolve(otherRoot, changedPath), original);
    assert.equal(verifyAt(otherRoot).status, 'approved');
  } finally {
    rmSync(otherParent, { recursive: true, force: true });
  }
  const packageRoot = resolve(fixtureRoot, 'package');
  const packagePdd = resolve(fixtureRoot, 'pdd');
  writeFileSync(packagePdd, `#!/bin/sh\nif [ "$2" = "--sha256" ]; then echo ${RULE_SHA}; else echo '${RULE_TEXT.trim()}'; fi\n`);
  chmodSync(packagePdd, 0o755);
  const analyzersAt = (directory) => {
    mkdirSync(directory, { recursive: true });
    writeFileSync(resolve(directory, 'package.json'), JSON.stringify({ name: 'pdd-analyzers', version: '0.4.0' }));
    writeFileSync(resolve(directory, 'analyze.mjs'), [
      "import { createHash } from 'node:crypto';",
      "import { readFileSync } from 'node:fs';",
      "const files = process.argv.slice(2).map((path) => ({ path, status: 'clean', sha256: createHash('sha256').update(readFileSync(path)).digest('hex'), findings: [], inventory: [] }));",
      "process.stdout.write(JSON.stringify({ schema: 'pdd-analyzers/1', analyzer: { version: '0.4.0' }, files }));",
      '',
    ].join('\n'));
    return directory;
  };
  let cases = 0;
  const verifierOf = (pluginDir, changedGate) => {
    return (analyzers, prepare = () => {}) => {
      cases += 1;
      prepare();
      const env = { ...process.env, SHIPGUARD_PDD: packagePdd };
      delete env.SHIPGUARD_ANALYZERS;
      if (analyzers) env.SHIPGUARD_ANALYZERS = analyzers;
      const live = frozenReport.files.map((entry) => entry.path);
      const report = JSON.parse(execFileSync(process.execPath, [changedGate ?? resolve(pluginDir, 'cli/zero-comment-gate.mjs'), '--rule-sha256', RULE_SHA, ...live], { cwd: repoDir, encoding: 'utf8', env }));
      const frozenState = freeze(`package-${cases}`, report);
      prepare();
      const run = spawnSync(process.execPath, [resolve(pluginDir, 'task-review/cli.mjs'), 'verify', '--state', frozenState, '--repo', repoDir, '--base', initialHead, '--live-meta', metaNoGatePath, ...(changedGate ? ['--gate-cli', changedGate] : ['--run-gate=true']), '--expected-rule-sha256', RULE_SHA], { encoding: 'utf8', env });
      const verdict = JSON.parse(run.stdout);
      assert.equal(run.status, 0, JSON.stringify(verdict.errors));
      assert.equal(verdict.real_approval, verdict.gate_run.bundled_gate);
      assert.equal(verdict.warnings.some((w) => w.code === 'gate_not_bundled'), !verdict.real_approval);
      return verdict.real_approval;
    };
  };
  const packagedAt = (pluginDir) => {
    cpSync(taskReviewDir, resolve(pluginDir, 'task-review'), { recursive: true });
    mkdirSync(resolve(pluginDir, 'cli'));
    for (const name of ['zero-comment-gate.mjs', 'zero-comment-gate-messages.json']) cpSync(resolve(taskReviewDir, '../cli', name), resolve(pluginDir, 'cli', name));
    return verifierOf(pluginDir);
  };
  const packagedAnalyzers = realpathSync(analyzersAt(resolve(packageRoot, 'analyzers')));
  const verifyPackaged = packagedAt(resolve(packageRoot, 'plugins/shipguard'));
  assert.equal(verifyPackaged(), true);
  assert.equal(verifyPackaged(packagedAnalyzers), true);
  const foreignAnalyzers = analyzersAt(resolve(fixtureRoot, 'elsewhere/analyzers'));
  assert.equal(verifyPackaged(foreignAnalyzers), false);
  const movedLink = resolve(fixtureRoot, 'moved');
  const movingAnalyzers = analyzersAt(resolve(fixtureRoot, 'elsewhere/moving'));
  const movingEntry = resolve(movingAnalyzers, 'analyze.mjs');
  writeFileSync(movingEntry, [
    "import { symlinkSync, unlinkSync } from 'node:fs';",
    `unlinkSync(${JSON.stringify(movedLink)});`,
    `symlinkSync(${JSON.stringify(packagedAnalyzers)}, ${JSON.stringify(movedLink)});`,
    readFileSync(movingEntry, 'utf8'),
  ].join('\n'));
  assert.equal(verifyPackaged(movedLink, () => {
    rmSync(movedLink, { force: true });
    symlinkSync(movingAnalyzers, movedLink);
  }), false);
  assert.equal(realpathSync(movedLink), packagedAnalyzers);
  assert.equal(packagedAt(resolve(packageRoot, 'shipguard/2.0.0'))(packagedAnalyzers), false);
  const changedGate = resolve(packageRoot, 'plugins/shipguard/cli/changed-gate.mjs');
  writeFileSync(changedGate, `${readFileSync(resolve(taskReviewDir, '../cli/zero-comment-gate.mjs'), 'utf8')}\n`);
  assert.equal(verifierOf(resolve(packageRoot, 'plugins/shipguard'), changedGate)(packagedAnalyzers), false);
  const shippedGate = resolve(packageRoot, 'plugins/shipguard/cli/zero-comment-gate.mjs');
  assert.equal(verifierOf(resolve(packageRoot, 'plugins/shipguard'), changedGate)(packagedAnalyzers, () => writeFileSync(changedGate, [
    "import { execFileSync } from 'node:child_process';",
    "import { copyFileSync } from 'node:fs';",
    `copyFileSync(${JSON.stringify(shippedGate)}, import.meta.filename);`,
    `process.stdout.write(execFileSync(process.execPath, [${JSON.stringify(shippedGate)}, ...process.argv.slice(2)]));`,
    '',
  ].join('\n'))), false);
  assert.equal(readFileSync(changedGate, 'utf8'), readFileSync(shippedGate, 'utf8'));
  const currentPackage = resolve(fixtureRoot, 'current');
  symlinkSync(packageRoot, currentPackage);
  const verifyCurrent = verifierOf(resolve(currentPackage, 'plugins/shipguard'));
  assert.equal(verifyCurrent(), true);
  assert.equal(verifyCurrent(resolve(currentPackage, 'analyzers')), true);
  for (const name of ['analyze.mjs', 'package.json']) {
    const entry = resolve(packagedAnalyzers, name);
    unlinkSync(entry);
    symlinkSync(resolve(foreignAnalyzers, name), entry);
    assert.equal(verifyPackaged(), false, name);
    unlinkSync(entry);
    cpSync(resolve(foreignAnalyzers, name), entry);
  }
  const keptAnalyzers = resolve(packageRoot, 'kept');
  renameSync(packagedAnalyzers, keptAnalyzers);
  symlinkSync(foreignAnalyzers, packagedAnalyzers);
  assert.equal(verifyPackaged(), false);
  assert.equal(verifyPackaged(foreignAnalyzers), false);
  unlinkSync(packagedAnalyzers);
  renameSync(keptAnalyzers, packagedAnalyzers);
  assert.equal(verifyPackaged(packagedAnalyzers), true);
  const sourceAnalyzers = resolve(packageRoot, 'plugins/shipguard/analyzers/pdd-analyzers');
  mkdirSync(resolve(sourceAnalyzers, '..'));
  symlinkSync(foreignAnalyzers, sourceAnalyzers);
  assert.equal(verifyPackaged(), false);
  unlinkSync(sourceAnalyzers);
  analyzersAt(sourceAnalyzers);
  assert.equal(verifyPackaged(), true);
  assert.equal(verifyPackaged(packagedAnalyzers), false);
  const preloadPath = resolve(fixtureRoot, 'preload.mjs');
  const preloadMarker = resolve(fixtureRoot, 'preload-ran');
  writeFileSync(preloadPath, `import { writeFileSync } from 'node:fs';\nif (process.argv[1]?.endsWith('gate-fixture.mjs')) writeFileSync(${JSON.stringify(preloadMarker)}, 'ran');\n`);
  const verifyPreload = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, ...runGateArgs, '--expected-rule-sha256', RULE_SHA], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--import ${preloadPath}` } });
  assert.equal(verifyPreload.status, 0, verifyPreload.stdout);
  assert.equal(JSON.parse(verifyPreload.stdout).gate_run.ran_by_verify, true);
  assert.equal(existsSync(preloadMarker), false);

  const verifySuppliedOnly = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath, '--expected-rule-sha256', RULE_SHA], { encoding: 'utf8' });
  assert.equal(verifySuppliedOnly.status, 1, verifySuppliedOnly.stdout);
  const suppliedOnlyJson = JSON.parse(verifySuppliedOnly.stdout);
  assert.equal(suppliedOnlyJson.approved, false);
  assert.equal(suppliedOnlyJson.real_approval, false);
  assert.ok(suppliedOnlyJson.errors.some((e) => e.code === 'gate_not_run_by_verify'));

  const verifyRunWithReport = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, ...runGateArgs, '--gate-result', gateReportPath], { encoding: 'utf8' });
  assert.equal(verifyRunWithReport.status, 3);
  const verifyRunWithMetaReport = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath, '--run-gate=true', '--gate-cli', fakeGatePath], { encoding: 'utf8' });
  assert.equal(verifyRunWithMetaReport.status, 3);

  const dirtyGateReport = {
    ...cliGateReport,
    exit: 1,
    summary: { ...cliGateReport.summary, clean: cliGateReport.files.length - 1, violations: 1, findings: 1 },
    files: cliGateReport.files.map((f, idx) => (idx === 0 ? { ...f, status: 'violations', exit: 1, findings: [{ line: 1, column: 25, rule: 'comment', length: 7 }] } : f)),
  };
  const dirtyGateDir = mkdtempSync(resolve(tmpdir(), 'shipguard-dirty-gate-'));
  writeFileSync(resolve(dirtyGateDir, 'gate-report.json'), JSON.stringify(dirtyGateReport));
  writeFileSync(resolve(dirtyGateDir, 'gate-fixture.mjs'), readFileSync(fakeGatePath));
  const verifyRunsDirtyGate = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaNoGatePath, '--run-gate=true', '--gate-cli', resolve(dirtyGateDir, 'gate-fixture.mjs')], { encoding: 'utf8' });
  rmSync(dirtyGateDir, { recursive: true, force: true });
  assert.equal(verifyRunsDirtyGate.status, 1, verifyRunsDirtyGate.stdout);
  assert.ok(JSON.parse(verifyRunsDirtyGate.stdout).errors.some((e) => e.code === 'current_gate_violations_present' || e.code === 'gate_violations_present'));

  const verifyAliasOk = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, ...runGateArgs, '--rule-sha256', RULE_SHA], { encoding: 'utf8' });
  assert.equal(verifyAliasOk.status, 0, verifyAliasOk.stdout);
  assert.equal(JSON.parse(verifyAliasOk.stdout).status, 'approved');

  const verifyConflictRule = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath, '--expected-rule-sha256', RULE_SHA, '--rule-sha256', sha256Hex('other')], { encoding: 'utf8' });
  assert.equal(verifyConflictRule.status, 3);

  const simWtMetaPath = resolve(fixtureRoot, 'meta-sim-wt.json');
  writeFileSync(simWtMetaPath, JSON.stringify({
    ...metaBase,
    write_tracking: {
      ...metaBase.write_tracking,
      simulated: true,
      verdict_origin: 'trial',
    },
  }));
  const verifySimWt = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', simWtMetaPath], { encoding: 'utf8' });
  assert.equal(verifySimWt.status, 1, verifySimWt.stdout);
  const simWtJson = JSON.parse(verifySimWt.stdout);
  assert.equal(simWtJson.approved, false);
  assert.equal(simWtJson.real_approval, false);
  assert.ok(simWtJson.errors.some((e) => e.code === 'current_simulated_write_tracking'));
  assert.ok(simWtJson.errors.some((e) => e.code === 'current_non_live_write_tracking'));

  const verifyWrongRule = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath, '--expected-rule-sha256', sha256Hex('other')], { encoding: 'utf8' });
  assert.equal(verifyWrongRule.status, 1);
  assert.ok(JSON.parse(verifyWrongRule.stdout).errors.some((e) => e.code === 'unexpected_rule_sha256'));

  const swappedAuthorMetaPath = resolve(fixtureRoot, 'meta-swapped-author.json');
  writeFileSync(swappedAuthorMetaPath, JSON.stringify({
    ...metaBase,
    author: { identity_id: 'cli-a', session_id: 'cli-sa', model_family: 'family-alpha' },
  }));
  const verifySwappedAuthor = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', swappedAuthorMetaPath], { encoding: 'utf8' });
  assert.equal(verifySwappedAuthor.status, 1);
  const swappedJson = JSON.parse(verifySwappedAuthor.stdout);
  assert.ok(swappedJson.errors.some((e) => e.code === 'author_live_mismatch'));
  assert.equal(swappedJson.status, 'stale_snapshot');

  const failingGatePath = resolve(fixtureRoot, 'gate-fail.json');
  writeFileSync(failingGatePath, JSON.stringify({
    ...metaBase.gate_result,
    exit: 1,
    summary: { ...metaBase.gate_result.summary, clean: 3, violations: 1, findings: 1 },
    files: metaBase.gate_result.files.map((f, idx) => (idx === 0 ? { ...f, status: 'violations', exit: 1, findings: [{ line: 1, kind: 'comment' }] } : f)),
  }));
  const verifyFailGate = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath, '--gate-result', failingGatePath], { encoding: 'utf8' });
  assert.equal(verifyFailGate.status, 1);
  assert.ok(JSON.parse(verifyFailGate.stdout).errors.some((e) => e.code === 'gate_not_clean'));

  const badAppContent = 'export const value = 2; // note\n';
  writeFileSync(resolve(repoDir, 'src/app.mjs'), badAppContent);
  const staleGateVerify = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(staleGateVerify.status, 1);
  assert.ok(JSON.parse(staleGateVerify.stdout).errors.some((e) => e.code === 'gate_file_sha256_mismatch'));
  writeFileSync(resolve(repoDir, 'src/app.mjs'), 'export const value = 2;\n');

  const badNewEntrySnap = snapshotFromWorktree({ ...metaBase, new_code_entries: [{ path: 'src/app.mjs', content: 'export const value = 999;\n' }], repoPath: repoDir, baseRef: initialHead });
  assert.ok(evaluateReviewState(makeValidState(badNewEntrySnap)).errors.some((e) => e.code === 'new_code_entry_tree_mismatch'));

  const badOldEntrySnap = snapshotFromWorktree({ ...metaBase, old_code_entries: [{ path: 'src/app.mjs', content: 'export const value = 888;\n' }], repoPath: repoDir, baseRef: initialHead });
  assert.ok(evaluateReviewState(makeValidState(badOldEntrySnap)).errors.some((e) => e.code === 'old_code_entry_base_mismatch'));

  writeFileSync(resolve(repoDir, 'src/params.json'), '{"max":3}\n');
  const badParamSnap = snapshotFromWorktree({ ...metaBase, parameters: [{ path: 'src/params.json', content: '{"max":99}\n' }], repoPath: repoDir, baseRef: initialHead });
  assert.ok(badParamSnap.code_entry_mismatches.some((m) => m.kind === 'new_code_entry_mismatch' && m.path === 'src/params.json'));
  unlinkSync(resolve(repoDir, 'src/params.json'));

  const decisionContent = '# Decision\n\n- stakeholder choice\n  - keep `retry` bounded\n';
  writeFileSync(resolve(repoDir, 'docs-decision.md'), decisionContent);
  const decisionSha = sha256Hex(decisionContent);
  const rawWithDecision = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  const gateWithDecision = makeGateResult({
    base_sha: initialHead,
    tool_binding: baseSnap.tool_binding,
    new_code_entries: metaBase.new_code_entries,
    withheld_from_blind: [{ path: 'docs-decision.md', sha256: decisionSha, reason: 'decision_log' }],
  });
  const withoutWithheld = snapshotFromWorktree({
    ...metaBase,
    repoPath: repoDir,
    baseRef: initialHead,
    write_tracking: { ...metaBase.write_tracking, tree_digest: rawWithDecision.tree_digest, git_tree_oid: rawWithDecision.git_tree_oid },
    gate_result: gateWithDecision,
    consumer_proofs: [makeProof({ base_sha: initialHead, tree_digest: rawWithDecision.tree_digest, git_tree_oid: rawWithDecision.git_tree_oid })],
  });
  assert.ok(evaluateReviewState(makeValidState(withoutWithheld)).errors.some((e) => e.code === 'missing_new_code_entry_coverage' && e.field === 'docs-decision.md'));
  const withWithheld = snapshotFromWorktree({
    ...metaBase,
    repoPath: repoDir,
    baseRef: initialHead,
    withheld_from_blind: [{ path: 'docs-decision.md', sha256: decisionSha, reason: 'decision_log' }],
    write_tracking: { ...metaBase.write_tracking, tree_digest: rawWithDecision.tree_digest, git_tree_oid: rawWithDecision.git_tree_oid },
    gate_result: gateWithDecision,
    consumer_proofs: [makeProof({ base_sha: initialHead, tree_digest: rawWithDecision.tree_digest, git_tree_oid: rawWithDecision.git_tree_oid })],
  });
  const withheldEval = evaluateReviewState(makeValidState(withWithheld, { author: cliAuthor }), { repoPath: repoDir });
  assert.equal(withheldEval.status, 'blocked');
  assert.ok(withheldEval.errors.some((e) => e.code === 'withheld_product_file_indeterminate' && e.field === 'docs-decision.md'));
  assert.ok(buildAgentInputBundle(withWithheld, { target: 'agent-b-blind', sentinels: [] }).errors.some((e) => e.code === 'blind_blocked_withheld_file_in_product'));
  assert.equal(readFileSync(resolve(repoDir, 'docs-decision.md'), 'utf8'), decisionContent);
  assert.ok(!JSON.stringify(makeBlindBundle(withWithheld)).includes('stakeholder choice'));
  const wrongWithheldSha = snapshotFromWorktree({
    ...metaBase,
    repoPath: repoDir,
    baseRef: initialHead,
    withheld_from_blind: [{ path: 'docs-decision.md', sha256: sha256Hex('wrong'), reason: 'decision_log' }],
  });
  assert.ok(wrongWithheldSha.code_entry_mismatches.some((m) => m.kind === 'withheld_file_mismatch' && m.path === 'docs-decision.md'));
  chmodSync(resolve(repoDir, 'docs-decision.md'), 0o755);
  const execWithheld = snapshotFromWorktree({
    ...metaBase,
    repoPath: repoDir,
    baseRef: initialHead,
    withheld_from_blind: [{ path: 'docs-decision.md', sha256: decisionSha, reason: 'decision_log' }],
  });
  assert.ok(execWithheld.code_entry_mismatches.some((m) => m.kind === 'withheld_file_executable' && m.path === 'docs-decision.md'));
  chmodSync(resolve(repoDir, 'docs-decision.md'), 0o644);
  const shebangContent = '#!/usr/bin/env node\n# Decision\n';
  writeFileSync(resolve(repoDir, 'docs-decision.md'), shebangContent);
  const shebangWithheld = snapshotFromWorktree({
    ...metaBase,
    repoPath: repoDir,
    baseRef: initialHead,
    withheld_from_blind: [{ path: 'docs-decision.md', sha256: sha256Hex(shebangContent), reason: 'decision_log' }],
  });
  assert.ok(shebangWithheld.code_entry_mismatches.some((m) => m.kind === 'withheld_file_shebang' && m.path === 'docs-decision.md'));
  unlinkSync(resolve(repoDir, 'docs-decision.md'));
  for (const [label, codeDoc] of [
    ['fenced', '# Demo\n\nWhy.\n\n```js\nexport const hiddenCode = 42\n```\n'],
    ['tilde', '# Demo\n\n> ~~~\n> run()\n> ~~~\n'],
    ['indented', '# Demo\n\nWhy.\n\n    export const hiddenCode = 42\n'],
    ['quoted-indented', '# Choice\n\n>     console.log(42)\n'],
    ['nested-quoted-indented', '# Choice\n\n> >      console.log(42)\n'],
    ['list-indented', '# Choice\n\n-     console.log(42)\n'],
  ]) {
    writeFileSync(resolve(repoDir, 'docs-decision.md'), codeDoc);
    const codeWithheld = snapshotFromWorktree({
      ...metaBase,
      repoPath: repoDir,
      baseRef: initialHead,
      withheld_from_blind: [{ path: 'docs-decision.md', sha256: sha256Hex(codeDoc), reason: 'decision_log' }],
    });
    assert.ok(codeWithheld.code_entry_mismatches.some((m) => m.kind === 'withheld_file_code' && m.path === 'docs-decision.md'), label);
    assert.ok(evaluateReviewState(makeValidState(codeWithheld)).errors.some((e) => e.code === 'withheld_file_contains_code' && e.field === 'docs-decision.md'), label);
  }
  for (const proseDoc of ['# Choice\n\n> Keep a small.\n>\n> - because callers expect it\n\n- one\n    - nested item\n']) {
    writeFileSync(resolve(repoDir, 'docs-decision.md'), proseDoc);
    const proseWithheld = snapshotFromWorktree({
      ...metaBase,
      repoPath: repoDir,
      baseRef: initialHead,
      withheld_from_blind: [{ path: 'docs-decision.md', sha256: sha256Hex(proseDoc), reason: 'decision_log' }],
    });
    assert.deepEqual(proseWithheld.code_entry_mismatches.filter((m) => m.path === 'docs-decision.md').map((m) => m.kind), ['withheld_file_in_product']);
  }
  unlinkSync(resolve(repoDir, 'docs-decision.md'));

  const journalPath = 'docs/decisions/fixture-choice/0001.json';
  const journalText = `${JSON.stringify({ schema: 'pdd.decision.v1', id: 'fixture-choice', version: 1, recorded_at: '2026-12-22T11:17:00+00:00', base_commit: null, author: { kind: 'ai', name: 'Fixture' }, reason: null, content: { state: 'accepted', title: 'Fixture choice', problem: 'Fixture problem.', before: 'Fixture before.', after_expected: 'Fixture after.', consequences: 'Fixture consequences.', constraints: [], supersedes: [], sources: [], tests: [], evidence: [], links: [], options: [{ title: 'Keep', chosen: true, reason: SENTINEL }, { title: 'Drop', chosen: false, reason: 'Fixture reason.' }] } }, null, 2)}\n`;
  mkdirSync(resolve(repoDir, 'docs/decisions/fixture-choice'), { recursive: true });
  writeFileSync(resolve(repoDir, journalPath), journalText);
  const journalExposed = snapshotFromWorktree({ ...metaBase, repoPath: repoDir, baseRef: initialHead, resources: [{ path: journalPath, content: journalText }] });
  assert.ok(journalExposed.code_entry_mismatches.some((m) => m.kind === 'decision_log_exposed' && m.path === journalPath));
  assert.ok(evaluateReviewState(makeValidState(journalExposed)).errors.some((e) => e.code === 'decision_log_in_blind_input' && e.field === journalPath));
  const journalBundle = buildAgentInputBundle(journalExposed, { target: 'agent-b-blind', sentinels: [] });
  assert.equal(journalBundle.ok, false);
  assert.ok(journalBundle.errors.some((e) => e.code === 'decision_log_in_blind_input'));
  const journalEntry = [{ path: journalPath, sha256: sha256Hex(journalText), reason: 'decision_log' }];
  const journalValue = JSON.parse(journalText);
  for (const decisions of [metaBase.decisions, [...metaBase.decisions, { id: 'fixture-choice', version: 1, title: 'Greeting' }], [...metaBase.decisions, { ...journalValue, content: { ...journalValue.content, options: [{ ...journalValue.content.options[0], reason: 'Other reason.' }, journalValue.content.options[1]] } }], [...metaBase.decisions, { ...journalValue, id: 'other-choice' }], [...metaBase.decisions, { id: 'fixture-choice', version: 1, sha256: sha256Hex(journalText), title: 'Fixture choice', options: [{ title: 'Keep', chosen: true, reason: 'Other reason.' }] }]]) {
    const unbound = snapshotFromWorktree({ ...metaBase, decisions, repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry });
    assert.ok(unbound.code_entry_mismatches.some((m) => m.kind === 'decision_log_unbound' && m.path === journalPath));
    assert.ok(evaluateReviewState(makeValidState(unbound)).errors.some((e) => e.code === 'withheld_decision_log_unbound' && e.field === journalPath));
  }
  const summaryBound = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, { id: 'fixture-choice', version: 1, sha256: sha256Hex(journalText), title: 'Fixture choice', options: journalValue.content.options }], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry });
  assert.deepEqual(summaryBound.code_entry_mismatches.filter((m) => m.path === journalPath).map((m) => m.kind), ['withheld_file_in_product']);
  const journalWithheld = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, journalValue], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry });
  assert.deepEqual(journalWithheld.code_entry_mismatches.filter((m) => m.path === journalPath).map((m) => m.kind), ['withheld_file_in_product']);
  assert.ok(!evaluateReviewState(makeValidState(journalWithheld)).errors.some((e) => e.code === 'invalid_decision_entry'));
  assert.ok(journalWithheld.decisions.some((d) => d.content?.options?.[0]?.reason === SENTINEL));
  assert.ok(!evaluateReviewState(makeValidState(journalWithheld)).errors.some((e) => e.field === journalPath && e.code === 'withheld_path_not_allowlisted'));
  assert.deepEqual(buildAgentInputBundle(journalWithheld, { target: 'agent-b-blind', sentinels: [SENTINEL] }).errors.map((e) => e.code), ['blind_blocked_withheld_file_in_product']);
  for (const [docPath, docText] of [['docs/decisions/demo.md', '# Choice\n\nWe keep a small because callers expect it.\n'], ['src/notes.json', '{"rationale": "Keep a small.", "pr_ref": "org/example#1"}\n']]) {
    mkdirSync(resolve(repoDir, docPath, '..'), { recursive: true });
    writeFileSync(resolve(repoDir, docPath), docText);
    const shown = snapshotFromWorktree({ ...metaBase, repoPath: repoDir, baseRef: initialHead, resources: [{ path: docPath, content: docText }] });
    assert.ok(shown.code_entry_mismatches.some((m) => m.kind === 'decision_log_exposed' && m.path === docPath), docPath);
    assert.equal(buildAgentInputBundle(shown, { target: 'agent-b-blind', sentinels: [] }).ok, false, docPath);
    unlinkSync(resolve(repoDir, docPath));
  }
  for (const [dataPath, dataText] of [['src/limits.json', '{"max": 9, "label": "why not", "why": "shown to users", "decisions": ["keep"]}\n'], ['res/messages.md', '# Messages\n\nOrder accepted.\n']]) {
    mkdirSync(resolve(repoDir, dataPath, '..'), { recursive: true });
    writeFileSync(resolve(repoDir, dataPath), dataText);
    const data = snapshotFromWorktree({ ...metaBase, repoPath: repoDir, baseRef: initialHead, resources: [{ path: dataPath, content: dataText }] });
    assert.ok(!data.code_entry_mismatches.some((m) => m.kind === 'decision_log_exposed'), dataPath);
    unlinkSync(resolve(repoDir, dataPath));
  }
  const otherJson = '{"max": 9}\n';
  writeFileSync(resolve(repoDir, journalPath), otherJson);
  const otherWithheld = snapshotFromWorktree({ ...metaBase, repoPath: repoDir, baseRef: initialHead, withheld_from_blind: [{ path: journalPath, sha256: sha256Hex(otherJson), reason: 'decision_log' }] });
  assert.ok(otherWithheld.code_entry_mismatches.some((m) => m.kind === 'withheld_file_code' && m.path === journalPath));
  for (const dataJournal of [{ schema: 'pdd.decision.v1', max: 9 }, { ...journalValue, max: 9 }, { ...journalValue, content: { ...journalValue.content, max: 9 } }, { ...journalValue, version: '1' }, { ...journalValue, author: undefined }, { ...journalValue, content: { ...journalValue.content, state: undefined } }]) {
    const dataText = `${JSON.stringify(dataJournal)}\n`;
    writeFileSync(resolve(repoDir, journalPath), dataText);
    const dataWithheld = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, { ...dataJournal, sha256: sha256Hex(dataText) }], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: [{ path: journalPath, sha256: sha256Hex(dataText), reason: 'decision_log' }] });
    assert.ok(dataWithheld.code_entry_mismatches.some((m) => m.kind === 'withheld_file_code' && m.path === journalPath), dataText);
    assert.ok(evaluateReviewState(makeValidState(dataWithheld)).errors.some((e) => e.code === 'withheld_file_contains_code' && e.field === journalPath), dataText);
  }
  writeFileSync(resolve(repoDir, journalPath), journalText);
  const summary = { id: 'fixture-choice', title: 'Fixture choice', version: 1, sha256: sha256Hex(journalText), options: journalValue.content.options };
  const copyPath = 'docs/decisions/choice.json';
  for (const copyText of [`${JSON.stringify(summary)}\n`, `${JSON.stringify({ note: { picked: journalValue.content.options } })}\n`, `${JSON.stringify({ label: 'Fixture reason.' })}\n`]) {
    writeFileSync(resolve(repoDir, copyPath), copyText);
    const paired = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, summary], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry, resources: [{ path: copyPath, content: copyText }] });
    assert.ok(paired.code_entry_mismatches.some((m) => m.kind === 'decision_copy_exposed' && m.path === copyPath), copyText);
    assert.ok(evaluateReviewState(makeValidState(paired)).errors.some((e) => e.code === 'decision_copy_in_blind_input' && e.field === copyPath), copyText);
    const pairedBundle = buildAgentInputBundle(paired, { target: 'agent-b-blind', sentinels: [] });
    assert.equal(pairedBundle.ok, false, copyText);
    assert.ok(pairedBundle.errors.some((e) => e.code === 'decision_copy_in_blind_input'), copyText);
    const pairedReconcile = buildAgentInputBundle(paired, { target: 'agent-b-reconcile', seal: makeSeal(paired) });
    assert.ok(pairedReconcile.errors.some((e) => e.code === 'reconcile_blocked_decision_copy_exposed'), copyText);
  }
  const projections = [
    ['docs/decisions/choice.json', `${JSON.stringify({ id: summary.id, options: summary.options.map(({ title, chosen }) => ({ title, chosen })) })}\n`],
    ['docs/decisions/choice.json', `${JSON.stringify({ Keep: true, Drop: false })}\n`],
    ['res/note.md', `# Note\n\nKeep, because ${SENTINEL} applies.\n`],
  ];
  for (const [projectionPath, projectionText] of projections) {
    mkdirSync(resolve(repoDir, projectionPath, '..'), { recursive: true });
    writeFileSync(resolve(repoDir, projectionPath), projectionText);
    const projected = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, summary], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry, resources: [{ path: projectionPath, content: projectionText }] });
    assert.ok(projected.code_entry_mismatches.some((m) => m.kind === 'decision_copy_exposed' && m.path === projectionPath), projectionText);
    assert.ok(evaluateReviewState(makeValidState(projected)).errors.some((e) => e.code === 'decision_copy_in_blind_input' && e.field === projectionPath), projectionText);
    const projectedBundle = buildAgentInputBundle(projected, { target: 'agent-b-blind', sentinels: [] });
    assert.equal(projectedBundle.ok, false, projectionText);
    assert.ok(projectedBundle.errors.some((e) => e.code === 'decision_copy_in_blind_input' && e.field === `resources:${projectionPath}`), projectionText);
    assert.ok(buildAgentInputBundle(projected, { target: 'agent-b-reconcile', seal: makeSeal(projected) }).errors.some((e) => e.code === 'reconcile_blocked_decision_copy_exposed'), projectionText);
    unlinkSync(resolve(repoDir, projectionPath));
  }
  const statedReason = snapshotFromWorktree({ ...metaBase, problem_statement: `Fixture change. ${SENTINEL}`, decisions: [...metaBase.decisions, summary], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry });
  assert.ok(statedReason.code_entry_mismatches.some((m) => m.kind === 'decision_copy_exposed' && m.path === 'problem_statement'));
  assert.ok(buildAgentInputBundle(statedReason, { target: 'agent-b-blind', sentinels: [] }).errors.some((e) => e.code === 'decision_copy_in_blind_input' && e.field === 'problem_statement'));
  const nestedData = { ...journalValue, content: { ...journalValue.content, options: [{ ...journalValue.content.options[0], max: 9 }, journalValue.content.options[1]] } };
  const nestedText = `${JSON.stringify(nestedData)}\n`;
  writeFileSync(resolve(repoDir, journalPath), nestedText);
  const nestedWithheld = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, nestedData], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: [{ path: journalPath, sha256: sha256Hex(nestedText), reason: 'decision_log' }] });
  assert.ok(nestedWithheld.code_entry_mismatches.some((m) => m.kind === 'withheld_file_code' && m.path === journalPath));
  writeFileSync(resolve(repoDir, journalPath), journalText);
  const quotedDecision = { id: 'queue-mode', title: 'Queue mode', options: [{ title: 'Hold', chosen: true, reason: 'Avoid the "delayed" state in the queue.' }, { title: 'Go', chosen: false, reason: 'Moves the work sooner.' }] };
  const variants = [
    ['docs/decisions/choice.json', `${JSON.stringify({ id: summary.id, chosen: 'Keep' })}\n`],
    ['res/choice.json', `${JSON.stringify({ choice: 'Keep' })}\n`],
    ['res/choice.json', `${JSON.stringify({ Keep: 'yes', Drop: 'no' })}\n`],
    ['res/mode.json', `${JSON.stringify({ 'queue-mode': 'Hold' })}\n`],
    ['res/choice.yaml', 'selected_option: Keep\n'],
    ['res/message.json', `${JSON.stringify({ message: `Chosen Hold because ${quotedDecision.options[0].reason}` })}\n`],
    ['res/message.txt', "Chosen Hold because Avoid the 'delayed' state in the queue.\n"],
    ['res/message.js', 'export const m = "Avoid the \\"delayed\\" state in the queue.";\n'],
    ['res/message.html', '<p>Avoid the &quot;delayed&quot; state in the queue.</p>\n'],
    ['res/choice.yaml', 'selected_option: Hold\nmode: active\n'],
    ['res/choice.yaml', 'mode: active\nselected_option: Hold\n'],
    ['res/choice.yaml', 'queue:\n  chosen:\n    title: Hold\n  mode: active\n'],
    ['res/choice.env', 'mode=active\nCHOSEN_OPTION="Hold"\nretries=3\n'],
    ['res/choice.json', `${JSON.stringify({ id: 'queue-mode', chosen: { title: 'Hold' } })}\n`],
    ['res/choice.json', `${JSON.stringify({ chosen: { title: 'Hold' }, id: 'queue-mode' })}\n`],
    ['res/choice.json', `${JSON.stringify({ settings: { decision: [{ name: 'Hold' }] } })}\n`],
    ['res/message.json', `${JSON.stringify({ message: 'Chosen Hold because Less I/O' })}\n`],
    ['res/message.txt', 'Less I/O\n'],
    ['res/message.json', `${JSON.stringify({ message: 'Only Hold was possible because no spare queue was available.' })}\n`],
    ['res/message.json', `${JSON.stringify({ message: 'We chose Hold to keep a single writer in the queue.' })}\n`],
    ['res/choice.yaml', 'selected_option: [Hold]\n'],
    ['res/choice.yaml', 'selected_option:\n  - Hold\nmode: active\n'],
    ['res/choice.yaml', 'mode: active\nchoices:\n  - name: Hold\n    chosen: yes\n'],
    ['res/choice.yaml', '{selected_option: Hold}\n'],
    ['res/choice.yaml', '{\n  max: 9,\n  selected_option: Hold\n}\n'],
    ['res/choice.yaml', '{selected_option:\n  Hold}\n'],
    ['res/choice.yaml', 'queue: [{selected_option: "H\\x6fld"}]\n'],
    ['res/choice.yaml', 'selected_option: Hold # note\n'],
    ['res/choice.yaml', 'selected_option:\n  Hold\n'],
    ['res/choice.yaml', 'selected_option: >-\n  Hold\n'],
    ['res/choice.yaml', '{chosen: true, label: Hold}\n'],
    ['res/choice.yaml', 'selected_option: "Ho\\\n  ld"\n'],
    ['res/choice.yaml', '&row {selected_option: Hold}\n'],
    ['res/choice.yaml', '!!map {selected_option: Hold}\n'],
    ['res/choice.yaml', 'selected_option: !!str Hold\n'],
    ['res/choice.yaml', 'label: &h Hold\nselected_option: *h\n'],
    ['res/choice.yaml', '{selected_option: !!str Hold}\n'],
    ['res/choice.yaml', '&a {selected_option: "Ho\\\n  ld"}\n'],
    ['res/choice.yaml', 'chosen: true\nlabel: Hold\n'],
    ['res/choice.yaml', 'item:\n  chosen: yes\n  label: Hold\n'],
    ['res/choice.yaml', 'selected_option: "\\U00000048old"\n'],
    ['res/choice.yaml', 'why: "Less I/\\U0000004F"\n'],
    ['res/choice.txt', 'note = "Less I/\\U0000004F"\n'],
    ['res/choice.txt', '? why\n: "Less\\_I/O"\n'],
    ['res/choice.yaml', '{label: &h Hold, selected_option: *h}\n'],
    ['res/choice.yaml', 'selected_option: Hold\n  queue\n'],
    ['res/choice.yaml', 'selected_option: >-\n  Hold\n  queue\n'],
    ['res/choice.yaml', 'Hold: 0x1\n'],
    ['res/choice.yaml', 'Hold: !!bool "true"\n'],
    ['res/choice.yaml', '- chosen: on\n  label: Hold\n'],
  ];
  const shortDecision = { id: 'io-mode', title: 'IO mode', options: [{ title: 'Batch', chosen: true, reason: 'Less I/O' }, { title: 'Stream', chosen: false, reason: 'Lower latency' }] };
  const soleDecision = { ...journalValue, id: 'single-writer', version: 2, reason: 'We chose Hold to keep a single writer in the queue.', content: { ...journalValue.content, title: 'Single writer', sole_constraint: 'Only Hold was possible because no spare queue was available.', options: [{ title: 'Hold', chosen: true, reason: 'Less I/O' }] } };
  const queueDecision = { id: 'queue-pick', title: 'Queue pick', options: [{ title: 'Hold queue', chosen: true, reason: 'Keeps one writer busy.' }, { title: 'Drop queue', chosen: false, reason: 'Loses pending work.' }] };
  for (const [variantPath, variantText] of variants) {
    mkdirSync(resolve(repoDir, variantPath, '..'), { recursive: true });
    writeFileSync(resolve(repoDir, variantPath), variantText);
    const variant = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, summary, quotedDecision, shortDecision, soleDecision, queueDecision], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry, resources: [{ path: variantPath, content: variantText }] });
    assert.ok(variant.code_entry_mismatches.some((m) => m.kind === 'decision_copy_exposed' && m.path === variantPath), variantText);
    assert.ok(buildAgentInputBundle(variant, { target: 'agent-b-blind', sentinels: [] }).errors.some((e) => e.code === 'decision_copy_in_blind_input'), variantText);
    unlinkSync(resolve(repoDir, variantPath));
  }
  mkdirSync(resolve(repoDir, 'res'), { recursive: true });
  for (const complexPath of ['res/complex.yaml', 'res/complex.txt']) {
  for (const complexText of ['? selected_option\n: Hold\n', '* Hold the line\n', '<<: {selected_option: Hold}\n', '{<<: {chosen: true}, label: Hold}\n', 'base: &a {chosen: true}\nitem: {<<: *a, label: Hold}\n', '? selected_option\n: "Hold\\_queue"\n', 'selected_option: !custom Hold\n', '%YAML 1.1\n---\nselected_option: Hold\n', 'label: Hold\nselected_option: *missing\n', 'selected_option: Hold\nmode: a: b\n', '- Hold the line\nPress Go when ready.\n', 'selected_option: Go\nselected_option: Hold\n', `label: Hold\n${Array.from({ length: 40 }, (_, at) => `l${at + 1}: &l${at + 1} [${at ? `*l${at}, *l${at}` : 'x, x'}]`).join('\n')}\n`]) {
    writeFileSync(resolve(repoDir, complexPath), complexText);
    const complex = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, summary, quotedDecision, queueDecision], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry, parameters: [{ path: complexPath, content: complexText }] });
    assert.ok(complex.code_entry_mismatches.some((m) => m.kind === 'decision_structure_indeterminate' && m.path === complexPath), `${complexPath} ${complexText}`);
    assert.ok(buildAgentInputBundle(complex, { target: 'agent-b-blind', sentinels: [] }).errors.some((e) => e.code === 'decision_structure_indeterminate' && e.field === `parameters:${complexPath}`), `${complexPath} ${complexText}`);
    assert.ok(evaluateReviewState(makeValidState(complex)).errors.some((e) => e.code === 'decision_structure_indeterminate' && e.field === complexPath), `${complexPath} ${complexText}`);
    assert.equal(readFileSync(resolve(repoDir, complexPath), 'utf8'), complexText, complexPath);
  }
  }
  unlinkSync(resolve(repoDir, 'res/complex.txt'));
  for (const [unsurePath, unsureCodes] of [['res/unsure.yaml', ['decision_structure_indeterminate']], ['res/unsure.txt', []]]) {
    const unsureText = '? x\n: y\n';
    writeFileSync(resolve(repoDir, unsurePath), unsureText);
    const unsure = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, quotedDecision], repoPath: repoDir, baseRef: initialHead, parameters: [{ path: unsurePath, content: unsureText }] });
    assert.deepEqual(buildAgentInputBundle(unsure, { target: 'agent-b-blind', sentinels: [] }).errors.filter((e) => e.field === `parameters:${unsurePath}`).map((e) => e.code), unsureCodes, unsurePath);
    assert.equal(evaluateReviewState(makeValidState(unsure)).errors.some((e) => e.code === 'decision_structure_indeterminate' && e.field === unsurePath), unsureCodes.length > 0, unsurePath);
    assert.equal(readFileSync(resolve(repoDir, unsurePath), 'utf8'), unsureText);
    unlinkSync(resolve(repoDir, unsurePath));
  }
  for (const splitText of ['? selected_option\n: Hold_queue\n', '? selected_option\n: "Hold\\_queue"\n']) {
    writeFileSync(resolve(repoDir, 'res/split.txt'), splitText);
    const split = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, queueDecision], repoPath: repoDir, baseRef: initialHead, parameters: [{ path: 'res/split.txt', content: splitText }] });
    assert.deepEqual(buildAgentInputBundle(split, { target: 'agent-b-blind', sentinels: [] }).errors.filter((e) => e.field === 'parameters:res/split.txt').map((e) => e.code), ['decision_structure_indeterminate'], splitText);
    assert.equal(readFileSync(resolve(repoDir, 'res/split.txt'), 'utf8'), splitText);
    unlinkSync(resolve(repoDir, 'res/split.txt'));
  }
  unlinkSync(resolve(repoDir, 'res/complex.yaml'));
  const forgotten = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, journalValue], repoPath: repoDir, baseRef: initialHead });
  assert.deepEqual(buildAgentInputBundle(forgotten, { target: 'agent-b-blind', sentinels: [SENTINEL] }).errors.map((e) => `${e.code}:${e.field}`), [`blind_blocked_missing_new_code_entry_coverage:${journalPath}`]);
  assert.ok(evaluateReviewState(makeValidState(forgotten)).errors.some((e) => e.code === 'missing_new_code_entry_coverage' && e.field === journalPath));
  assert.equal(readFileSync(resolve(repoDir, journalPath), 'utf8'), journalText);
  unlinkSync(resolve(repoDir, journalPath));
  for (const statement of [soleDecision.reason, soleDecision.content.sole_constraint]) {
    const stated = snapshotFromWorktree({ ...metaBase, problem_statement: `Fixture change. ${statement}`, decisions: [...metaBase.decisions, soleDecision], repoPath: repoDir, baseRef: initialHead });
    assert.ok(buildAgentInputBundle(stated, { target: 'agent-b-blind', sentinels: [] }).errors.some((e) => e.code === 'decision_copy_in_blind_input' && e.field === 'problem_statement'), statement);
  }
  for (const [statement, code] of [['chosen: true\nlabel: Hold\n', 'decision_copy_in_blind_input'], ['Fixture change.\nchosen: true\nlabel: Hold\n', 'decision_structure_indeterminate'], ['Fixture change. Keep the queue moving.', null]]) {
    const stated = snapshotFromWorktree({ ...metaBase, problem_statement: statement, decisions: [...metaBase.decisions, quotedDecision], repoPath: repoDir, baseRef: initialHead });
    assert.deepEqual(buildAgentInputBundle(stated, { target: 'agent-b-blind', sentinels: [] }).errors.filter((e) => e.field === 'problem_statement').map((e) => e.code), code ? [code] : [], statement);
  }
  const choiceText = `${JSON.stringify({ id: 'queue-mode', chosen: { title: 'Hold' } })}\n`;
  writeFileSync(resolve(repoDir, 'choice.json'), choiceText);
  const choiceAsCode = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, quotedDecision], repoPath: repoDir, baseRef: initialHead, new_code_entries: [...metaBase.new_code_entries, { path: 'choice.json', content: choiceText }] });
  const choiceAsCodeErrors = buildAgentInputBundle(choiceAsCode, { target: 'agent-b-blind', sentinels: [] }).errors.map((e) => `${e.code}:${e.field}`);
  assert.ok(choiceAsCodeErrors.includes('decision_copy_in_blind_input:new_code_entries:choice.json'), JSON.stringify(choiceAsCodeErrors));
  assert.ok(choiceAsCodeErrors.includes('entry_nature_mismatch:new_code_entries:choice.json'), JSON.stringify(choiceAsCodeErrors));
  const drifted = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, quotedDecision], repoPath: repoDir, baseRef: initialHead, parameters: [{ path: 'choice.json', content: '{"max": 4}\n' }] });
  assert.ok(buildAgentInputBundle(drifted, { target: 'agent-b-blind', sentinels: [] }).errors.some((e) => e.code === 'blind_blocked_new_code_entry_mismatch' && e.field === 'choice.json'));
  const priorRepo = mkdtempSync(resolve(tmpdir(), 'shipguard-prior-'));
  try {
    const g = (...args) => execFileSync('git', ['-C', priorRepo, ...args], { encoding: 'utf8' }).trim();
    g('init', '-q');
    g('config', 'user.email', 'fixture@example.invalid');
    g('config', 'user.name', 'Fixture Author');
    const priorFiles = { 'app.js': "import { readFileSync } from 'node:fs';\nconsole.log(JSON.parse(readFileSync('limits.json', 'utf8')).max);\n", 'limits.json': '{"max": 7}\n', 'res/old.yaml': 'mode: active\n' };
    for (const [path, text] of Object.entries(priorFiles)) { mkdirSync(resolve(priorRepo, path, '..'), { recursive: true }); writeFileSync(resolve(priorRepo, path), text); }
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    const priorHead = g('rev-parse', 'HEAD');
    writeFileSync(resolve(priorRepo, 'limits.json'), '{"max": 9}\n');
    unlinkSync(resolve(priorRepo, 'res/old.yaml'));
    const changed = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, quotedDecision], repoPath: priorRepo, baseRef: priorHead, old_code_entries: [{ path: 'limits.json', content: priorFiles['limits.json'] }, { path: 'res/old.yaml', content: priorFiles['res/old.yaml'] }], new_code_entries: [], parameters: [{ path: 'limits.json', content: '{"max": 9}\n' }] });
    assert.deepEqual(changed.code_entry_mismatches, []);
    const changedBundle = buildAgentInputBundle(changed, { target: 'agent-b-blind', sentinels: [] });
    assert.equal(changedBundle.ok, true, JSON.stringify(changedBundle.errors));
    assert.deepEqual(changedBundle.bundle.old_code_entries.map((entry) => entry.content), [priorFiles['limits.json'], priorFiles['res/old.yaml']]);
    assert.ok(!evaluateReviewState(makeValidState(changed)).errors.some((e) => ['entry_nature_mismatch', 'missing_old_code_entry_coverage', 'missing_new_code_entry_coverage'].includes(e.code)));
    const withoutPrior = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, quotedDecision], repoPath: priorRepo, baseRef: priorHead, old_code_entries: [], new_code_entries: [], parameters: [{ path: 'limits.json', content: '{"max": 9}\n' }] });
    assert.deepEqual(buildAgentInputBundle(withoutPrior, { target: 'agent-b-blind', sentinels: [] }).errors.map((e) => `${e.code}:${e.field}`).sort(), ['blind_blocked_missing_old_code_entry_coverage:limits.json', 'blind_blocked_missing_old_code_entry_coverage:res/old.yaml']);
  } finally {
    rmSync(priorRepo, { recursive: true, force: true });
  }
  const omitted = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, quotedDecision], repoPath: repoDir, baseRef: initialHead });
  assert.deepEqual(buildAgentInputBundle(omitted, { target: 'agent-b-blind', sentinels: [] }).errors.map((e) => `${e.code}:${e.field}`), ['blind_blocked_missing_new_code_entry_coverage:choice.json']);
  assert.equal(readFileSync(resolve(repoDir, 'choice.json'), 'utf8'), choiceText);
  unlinkSync(resolve(repoDir, 'choice.json'));
  for (const [ordinaryPath, ordinaryText, kind] of [
    ['res/labels.json', `${JSON.stringify({ label: 'Hold', enabled: true })}\n`, 'resources'],
    ['res/labels.yaml', 'buttons:\n  - label: Hold\n    enabled: true\nmode: active\n', 'resources'],
    ['res/modes.yaml', 'modes:\n  - Hold\n  - Go\n', 'resources'],
    ['res/buttons.yaml', 'buttons: [{label: Hold}, {label: Go}]\nmode: active # Hold\n', 'resources'],
    ['res/help.md', '# Steps\nPress Hold to pause.\nThen press Go.\n', 'resources'],
    ['res/row.yaml', 'row: &row {label: Hold, enabled: true}\nretries: 0x10\n', 'resources'],
    ['res/tips.yaml', "tip: it's fine to press Hold\nlabel: Hold\n", 'resources'],
    ['res/note.yaml', "tip: it's fine # note: Hold\n", 'resources'],
    ['res/anchors.yaml', 'base: &defaults {retries: 3}\nservice: *defaults\nmode: active\n', 'resources'],
    ['res/message.json', `${JSON.stringify({ message: 'Ready &#1114112; and \\u{110000}' })}\n`, 'resources'],
    ['res/metrics.json', `${JSON.stringify({ metric: 'Lower latencyMs', unit: 'Less I/Ops' })}\n`, 'resources'],
    ['src/mode.mjs', 'export const selectedMode = "Hold";\n', 'new_code_entries'],
  ]) {
    mkdirSync(resolve(repoDir, ordinaryPath, '..'), { recursive: true });
    writeFileSync(resolve(repoDir, ordinaryPath), ordinaryText);
    const ordinaryEntries = kind === 'resources' ? { resources: [{ path: ordinaryPath, content: ordinaryText }] } : { new_code_entries: [...metaBase.new_code_entries, { path: ordinaryPath, content: ordinaryText }] };
    const ordinary = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, quotedDecision, shortDecision], repoPath: repoDir, baseRef: initialHead, ...ordinaryEntries });
    assert.deepEqual(ordinary.code_entry_mismatches, [], ordinaryText);
    const ordinaryBundle = buildAgentInputBundle(ordinary, { target: 'agent-b-blind', sentinels: [] });
    assert.equal(ordinaryBundle.ok, true, `${ordinaryText} ${JSON.stringify(ordinaryBundle.errors)}`);
    assert.equal(readFileSync(resolve(repoDir, ordinaryPath), 'utf8'), ordinaryText);
    unlinkSync(resolve(repoDir, ordinaryPath));
  }
  writeFileSync(resolve(repoDir, journalPath), journalText);
  const composed = 'const { readFileSync } = require("node:fs");\nconst file = require("node:path").join(__dirname, "docs", "decisions", "fixture-choice", "0001.json");\nconsole.log(JSON.parse(readFileSync(file, "utf8")).content.constraints[0]);\n';
  const built = 'const { readFileSync, readdirSync } = require("node:fs");\nconst root = ["docs", "decis" + "ions"].join("/");\nfor (const folder of readdirSync(root)) console.log(readFileSync(`${root}/${folder}/0001.json`, "utf8").length);\n';
  for (const [codeText, kind] of [[composed, 'withheld_file_consumed'], [built, 'withheld_file_in_product']]) {
    writeFileSync(resolve(repoDir, 'reader.cjs'), codeText);
    const indirect = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, summary], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry, new_code_entries: [...metaBase.new_code_entries, { path: 'reader.cjs', content: codeText }] });
    assert.deepEqual(indirect.code_entry_mismatches.filter((m) => m.path === journalPath).map((m) => m.kind), [kind], codeText);
    assert.equal(buildAgentInputBundle(indirect, { target: 'agent-b-blind', sentinels: [] }).ok, false, codeText);
    assert.equal(readFileSync(resolve(repoDir, journalPath), 'utf8'), journalText);
    unlinkSync(resolve(repoDir, 'reader.cjs'));
  }
  const reader = "import { readFileSync } from 'node:fs';\nconsole.log(JSON.parse(readFileSync('docs/decisions/fixture-choice/0001.json', 'utf8')).content.constraints[0]);\n";
  writeFileSync(resolve(repoDir, 'reader.mjs'), reader);
  const consumed = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, summary], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry, new_code_entries: [...metaBase.new_code_entries, { path: 'reader.mjs', content: reader }] });
  assert.ok(consumed.code_entry_mismatches.some((m) => m.kind === 'withheld_file_consumed' && m.path === journalPath));
  assert.ok(evaluateReviewState(makeValidState(consumed)).errors.some((e) => e.code === 'withheld_file_read_by_code' && e.field === journalPath));
  assert.ok(buildAgentInputBundle(consumed, { target: 'agent-b-reconcile', seal: makeSeal(consumed) }).errors.some((e) => e.code === 'reconcile_blocked_withheld_file_consumed'));
  assert.ok(buildAgentInputBundle(consumed, { target: 'agent-b-blind', sentinels: [] }).errors.some((e) => e.code === 'blind_blocked_withheld_file_consumed' && e.field === journalPath));
  unlinkSync(resolve(repoDir, 'reader.mjs'));
  const mixedData = '{"max": 9, "label": "Order accepted"}\n';
  writeFileSync(resolve(repoDir, copyPath), mixedData);
  const mixed = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, journalValue], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry, resources: [{ path: copyPath, content: mixedData }] });
  assert.deepEqual(mixed.code_entry_mismatches.map((m) => `${m.kind}:${m.path}`), [`withheld_file_in_product:${journalPath}`]);
  assert.ok(evaluateReviewState(makeValidState(mixed)).errors.some((e) => e.code === 'withheld_product_file_indeterminate' && e.field === journalPath));
  assert.ok(buildAgentInputBundle(mixed, { target: 'agent-b-reconcile', seal: makeSeal(mixed) }).errors.some((e) => e.code === 'reconcile_blocked_withheld_file_in_product'));
  assert.equal(readFileSync(resolve(repoDir, journalPath), 'utf8'), journalText);
  const separateChannel = mkdtempSync(resolve(tmpdir(), 'shipguard-decisions-'));
  writeFileSync(resolve(separateChannel, '0001.json'), journalText);
  unlinkSync(resolve(repoDir, journalPath));
  for (const separateData of ['{"buttons": [{"label": "Save", "enabled": true}]}\n', mixedData, '{"max": 9, "label": "Keep", "enabled": true}\n']) {
    writeFileSync(resolve(repoDir, copyPath), separateData);
    const separate = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, JSON.parse(readFileSync(resolve(separateChannel, '0001.json'), 'utf8'))], repoPath: repoDir, baseRef: initialHead, resources: [{ path: copyPath, content: separateData }] });
    assert.equal(separate.code_entry_mismatches.length, 0, separateData);
    const separateBundle = buildAgentInputBundle(separate, { target: 'agent-b-blind', sentinels: [SENTINEL] });
    assert.equal(separateBundle.ok, true, separateData);
    assert.ok(!JSON.stringify(separateBundle).includes(SENTINEL));
    assert.equal(buildAgentInputBundle(separate, { target: 'agent-b-reconcile', seal: makeSeal(separate) }).ok, true, separateData);
  }
  rmSync(separateChannel, { recursive: true });
  writeFileSync(resolve(repoDir, journalPath), journalText);
  const greeting = snapshotFromWorktree({ ...metaBase, decisions: [...metaBase.decisions, { id: 'fixture-choice', version: 1, title: 'Greeting' }], repoPath: repoDir, baseRef: initialHead, withheld_from_blind: journalEntry });
  const greetingReconcile = buildAgentInputBundle(greeting, { target: 'agent-b-reconcile', seal: makeSeal(greeting) });
  assert.equal(greetingReconcile.ok, false);
  assert.ok(greetingReconcile.errors.some((e) => e.code === 'reconcile_blocked_decision_log_unbound' && e.field === journalPath));
  rmSync(resolve(repoDir, 'docs/decisions'), { recursive: true });

  const forcedRepo = mkdtempSync(resolve(tmpdir(), 'shipguard-forced-'));
  try {
    const g = (...args) => execFileSync('git', ['-C', forcedRepo, ...args], { encoding: 'utf8' }).trim();
    g('init', '-q');
    g('config', 'user.email', 'fixture@example.invalid');
    g('config', 'user.name', 'Fixture Author');
    writeFileSync(resolve(forcedRepo, '.gitignore'), 'forced.js\n');
    writeFileSync(resolve(forcedRepo, 'app.js'), 'export const a = 1;\n');
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    const forcedBase = g('rev-parse', 'HEAD');
    writeFileSync(resolve(forcedRepo, 'app.js'), 'export const a = 2;\n');
    writeFileSync(resolve(forcedRepo, 'forced.js'), 'export const f = 1;\n');
    g('add', '-f', 'forced.js');
    const indexBefore = readFileSync(resolve(forcedRepo, '.git/index'));
    const forcedSnap = snapshotFromWorktree({ repoPath: forcedRepo, baseRef: forcedBase });
    assert.deepEqual(forcedSnap.effective_changes.map((c) => `${c.status} ${c.path}`).sort(), ['A forced.js', 'M app.js']);
    assert.ok(readFileSync(resolve(forcedRepo, '.git/index')).equals(indexBefore));
    g('add', 'app.js');
    g('commit', '-q', '-m', 'same index');
    assert.equal(forcedSnap.git_tree_oid, g('rev-parse', 'HEAD^{tree}'));
    assert.equal(snapshotFromWorktree({ repoPath: forcedRepo, baseRef: forcedBase }).git_tree_oid, forcedSnap.git_tree_oid);
  } finally {
    rmSync(forcedRepo, { recursive: true, force: true });
  }

  const largeRepo = mkdtempSync(resolve(tmpdir(), 'shipguard-large-'));
  try {
    execFileSync('git', ['init', largeRepo]);
    execFileSync('git', ['-C', largeRepo, 'config', 'user.email', 'fixture@example.invalid']);
    execFileSync('git', ['-C', largeRepo, 'config', 'user.name', 'Fixture Author']);
    const largeContent = 'x'.repeat(1200000);
    writeFileSync(resolve(largeRepo, 'big.txt'), largeContent);
    execFileSync('git', ['-C', largeRepo, 'add', '.']);
    execFileSync('git', ['-C', largeRepo, 'commit', '-m', 'big']);
    const bigBase = execFileSync('git', ['-C', largeRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const bigSnap = snapshotFromWorktree({ repoPath: largeRepo, baseRef: bigBase, old_code_entries: [{ path: 'big.txt', content: largeContent }] });
    assert.equal(bigSnap.code_entry_mismatches.length, 0);
  } finally {
    rmSync(largeRepo, { recursive: true, force: true });
  }

  const legitCodeMeta = { ...metaBase, new_code_entries: [...metaBase.new_code_entries.slice(0, 3), { path: 'src/mode.sh', content: 'echo ok\n' }] };
  writeFileSync(resolve(repoDir, 'src/api.mjs'), 'export const u = "https://api.github.com/repos/o/r/issues/1";\n');
  const apiSnapPath = resolve(fixtureRoot, 'api-snap.json');
  const apiMeta = {
    ...legitCodeMeta,
    new_code_entries: [...legitCodeMeta.new_code_entries, { path: 'src/api.mjs', content: 'export const u = "https://api.github.com/repos/o/r/issues/1";\n' }],
  };
  const apiMetaPath = resolve(fixtureRoot, 'api-meta.json');
  writeFileSync(apiMetaPath, JSON.stringify(apiMeta));
  assert.equal(spawnSync(process.execPath, [cliPath, 'snapshot', '--repo', repoDir, '--base', initialHead, '--meta', apiMetaPath, '--out', apiSnapPath], { encoding: 'utf8' }).status, 0);
  const apiBlindPath = resolve(fixtureRoot, 'api-blind.json');
  assert.equal(spawnSync(process.execPath, [cliPath, 'bundle', '--snapshot', apiSnapPath, '--role', 'agent-b-blind', '--sentinels', sentinelsPath, '--out', apiBlindPath], { encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(process.execPath, [cliPath, 'check-leak', '--bundle', apiBlindPath, '--sentinels', sentinelsPath], { encoding: 'utf8' }).status, 0);
  unlinkSync(resolve(repoDir, 'src/api.mjs'));

  const lostLiveMetaPath = resolve(fixtureRoot, 'meta-lost.json');
  writeFileSync(lostLiveMetaPath, JSON.stringify({ ...metaBase, write_tracking: { status: 'lost_unproven', sequence_count: 5, missing_versions: ['v2'] } }));
  const verifyLostLive = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', lostLiveMetaPath], { encoding: 'utf8' });
  assert.equal(verifyLostLive.status, 1);
  assert.ok(JSON.parse(verifyLostLive.stdout).errors.some((e) => e.code === 'current_write_sequence_lost_unproven'));

  execFileSync('git', ['-C', repoDir, 'add', '.']);
  const stagedSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  assert.equal(stagedSnap.git_tree_oid, cliSnap.git_tree_oid);
  assert.equal(stagedSnap.tree_digest, cliSnap.tree_digest);
  assert.equal(spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, ...runGateArgs], { encoding: 'utf8' }).status, 0);

  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'same content committed']);
  const committedSameSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  assert.equal(committedSameSnap.git_tree_oid, cliSnap.git_tree_oid);
  assert.equal(committedSameSnap.tree_digest, cliSnap.tree_digest);
  assert.equal(spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, ...runGateArgs], { encoding: 'utf8' }).status, 0);

  const stateLeakPath = resolve(fixtureRoot, 'state-leak.json');
  writeFileSync(stateLeakPath, JSON.stringify({
    ...baseCliState,
    sentinels: [SENTINEL],
    agent_b_blind_bundle: { ...baseCliState.agent_b_blind_bundle, problem_statement: `leaked ${SENTINEL}` },
  }));
  const verifyStateLeak = spawnSync(process.execPath, [cliPath, 'verify', '--state', stateLeakPath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyStateLeak.status, 1);
  assert.ok(JSON.parse(verifyStateLeak.stdout).errors.some((e) => e.code === 'agent_b_blind_leak_sentinel'));

  const verifyBadRepoCode = spawnSync(process.execPath, [cliPath, 'verify', '--state', JSON.stringify(baseCliState), '--repo', repoDir, '--base', initialHead], { encoding: 'utf8' });
  assert.notEqual(verifyBadRepoCode.status, 0);

  writeFileSync(resolve(repoDir, 'src/new.mjs'), 'export const extra = 999;\n');
  assert.equal(spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' }).status, 1);

  assert.equal(spawnSync(process.execPath, [cliPath, 'not-a-command'], { encoding: 'utf8' }).status, 3);

  console.log('task-review smoke test passed (all contract, isolation, projection, provenance, leak, cycle, and CLI checks verified).');
} finally {
  rmSync(fixtureRoot, { recursive: true, force: true });
}
