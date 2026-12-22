import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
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

const RULE_SHA = sha256Hex('canonical-rule-fixture-v1');
const SENTINEL = 'SENTINEL_SECRET_RATIONALE_987654';
const BASE_SHA = '1111111111111111111111111111111111111111';
const FOREIGN_REV = '9999999999999999999999999999999999999999';

function makeProof(overrides = {}) {
  return {
    id: 'proof-1',
    fragment: 'retry_exhausted',
    classification: 'operational_resource',
    consumer: 'cli-output',
    with_text_result: { status: 'ok', output: 'delivery_failed' },
    without_text_result: { status: 'error', kind: 'contract_mismatch' },
    ...overrides,
  };
}

function makeBaseSnapshot(overrides = {}) {
  return createSnapshot({
    base_sha: BASE_SHA,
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
      analyzer_versions: { js: '1.0.0' },
    },
    write_tracking: {
      status: 'complete',
      sequence_count: 3,
      missing_versions: [],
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
  };
}

function makeValidState(snapshot, overrides = {}) {
  const cycle = overrides.cycle ?? 0;
  const blindSeal = overrides.agent_b_blind_seal ?? makeSeal(snapshot, { cycle });
  return {
    snapshot,
    current_snapshot: snapshot,
    author: { identity_id: 'author-1', session_id: 'session-author', model_family: 'family-gamma' },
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
assert.equal(happyEval.status, 'approved');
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
assert.ok(sameFamilyWarn.warnings.some((w) => w.code === 'same_model_family_detected'));

const sameFamilyBlock = evaluateReviewState(makeValidState(baseSnap, {
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', model_family: 'family-alpha' }),
}), { requireDistinctModelFamilies: true });
assert.equal(sameFamilyBlock.approved, false);
assert.ok(sameFamilyBlock.errors.some((e) => e.code === 'same_model_family_forbidden'));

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
  ['missing exposure timestamp', { rationale_exposed_at: '' }, 'missing_exposure_timestamp'],
  ['invalid exposure timestamp', { rationale_exposed_at: 'not-a-date' }, 'invalid_chronology_timestamp'],
  ['invalid seal timestamp', { agent_b_blind_seal: resignSeal({ ...makeSeal(baseSnap), sealed_at: 'invalid-date' }) }, 'agent_b_seal_invalid_sealed_at'],
  ['foreign seal revision', { agent_b_blind_seal: resignSeal({ ...makeSeal(baseSnap), revision: FOREIGN_REV }) }, 'agent_b_seal_seal_revision_mismatch'],
  ['empty seal content', { agent_b_blind_seal: resignSeal({ ...makeSeal(baseSnap), content: {} }) }, 'agent_b_seal_seal_content_empty_or_incomplete'],
  ['seal cycle mismatch', { agent_b_blind_seal: makeSeal(baseSnap, { cycle: 1 }) }, 'agent_b_seal_seal_cycle_mismatch'],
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
assert.equal(blindBundleRes.bundle.decisions, undefined);
assert.equal(blindBundleRes.bundle.author_egm_inventory, undefined);
assert.equal(blindBundleRes.bundle.issue_pr_context, undefined);
assert.equal(blindBundleRes.bundle.consumer_proofs, undefined);
assert.ok(!JSON.stringify(blindBundleRes.bundle).includes(SENTINEL));

const trialBlindSeal = makeSeal(baseSnap, { verdict_origin: 'trial' });
const reconcileTrialBlocked = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: trialBlindSeal });
assert.equal(reconcileTrialBlocked.ok, false);
assert.ok(reconcileTrialBlocked.errors.some((e) => e.code === 'reconcile_blocked_trial_seal'));

const reconcileTrialAllowed = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: trialBlindSeal, allow_trial: true });
assert.equal(reconcileTrialAllowed.ok, true);

const reconcileNoSeal = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile' });
assert.equal(reconcileNoSeal.ok, false);
assert.ok(reconcileNoSeal.errors.some((e) => e.code === 'reconcile_blocked_missing_seal'));

const validSeal = makeSeal(baseSnap);
const tamperedSeal = { ...validSeal, content: { ...validSeal.content, counterexamples: ['edited'] } };
assert.equal(verifySeal(tamperedSeal, baseSnap).ok, false);
const reconcileTampered = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: tamperedSeal });
assert.equal(reconcileTampered.ok, false);
assert.ok(reconcileTampered.errors.some((e) => e.code === 'reconcile_blocked_seal_digest_tampered'));

const wrongRoleSeal = makeSeal(baseSnap, { role: 'agent-a', phase: 'blind_counter_analysis', identity_id: 'reviewer-a', session_id: 'session-a' });
assert.equal(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: wrongRoleSeal }).ok, false);

const wrongPhaseSeal = makeSeal(baseSnap, { role: 'agent-b', phase: 'reconciliation', identity_id: 'reviewer-b', session_id: 'session-b' });
assert.equal(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: wrongPhaseSeal }).ok, false);

const reconcileOk = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: happySpecialists });
assert.equal(reconcileOk.ok, true);
assert.equal(reconcileOk.bundle.sealed_specialists.length, 4);

const lateSealEval = evaluateReviewState(makeValidState(baseSnap, {
  agent_b_blind_seal: makeSeal(baseSnap, { sealed_at: '2026-12-22T10:10:00.000Z' }),
  rationale_exposed_at: '2026-12-22T10:05:00.000Z',
}));
assert.equal(lateSealEval.approved, false);
assert.ok(lateSealEval.errors.some((e) => e.code === 'seal_after_exposure'));

const agentASeal = makeSeal(baseSnap, { role: 'agent-a', phase: 'initial_analysis', identity_id: 'reviewer-a', session_id: 'session-a', content: { findings: ['checked'] } });
const agentANoSealForSp = buildAgentInputBundle(baseSnap, { target: 'agent-a', sealed_specialists: [happySpecialists[2]] });
assert.equal(agentANoSealForSp.ok, false);
assert.ok(agentANoSealForSp.errors.some((e) => e.code === 'agent_a_specialists_require_seal'));

const leakedSp3 = makeSeal(baseSnap, { role: 'specialist-3', phase: 'initial_analysis', identity_id: 'sp-3', session_id: 's-sp-3', content: { deltas: ['changed retry'], alternatives: ['fixed backoff'] } });
const agentALeakedSp3 = buildAgentInputBundle(baseSnap, { target: 'agent-a', seal: agentASeal, sealed_specialists: [leakedSp3] });
assert.equal(agentALeakedSp3.ok, false);
assert.ok(agentALeakedSp3.errors.some((e) => e.code === 'specialist_3_forbidden_key'));
const reconcileSp3Leak = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [leakedSp3] });
assert.equal(reconcileSp3Leak.ok, false);
assert.ok(reconcileSp3Leak.errors.some((e) => e.code === 'specialist_3_forbidden_key'));

const trialSp = makeSeal(baseSnap, { role: 'specialist-2', phase: 'initial_analysis', identity_id: 'sp-2', session_id: 's-sp-2', verdict_origin: 'trial', content: { entry_id: 'DEC-1', status: 'consistent' } });
assert.equal(buildAgentInputBundle(baseSnap, { target: 'agent-a', seal: agentASeal, sealed_specialists: [trialSp] }).errors[0].code, 'trial_specialist_in_live_review');
assert.equal(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [trialSp] }).errors[0].code, 'trial_specialist_in_live_review');
const liveWithTrialSp = evaluateReviewState(makeValidState(baseSnap, { specialists: [trialSp] }));
assert.equal(liveWithTrialSp.approved, false);
assert.ok(liveWithTrialSp.errors.some((e) => e.code === 'trial_specialist_in_live_review'));

for (const [label, snapPatch, code] of [
  ['sentinel in problem_statement', { problem_statement: `Fix retries (${SENTINEL})` }, 'leak_sentinel'],
  ['PR URL in problem_statement', { problem_statement: 'See https://github.com/org/example/pull/102 for why' }, 'leak_issue_pr_link'],
  ['PR ref in problem_statement', { problem_statement: 'Follow rationale in PR #102' }, 'leak_issue_pr_reference'],
  ['short ref in problem_statement', { problem_statement: 'See org/example#101 for context' }, 'leak_issue_pr_reference'],
  ['relative path in problem_statement', { problem_statement: 'Check /pull/102 notes' }, 'leak_issue_pr_link'],
  ['encoded sentinel in resources', { resources: [{ path: 'src/r.json', content: `x=${encodeURIComponent(SENTINEL)}` }] }, 'leak_sentinel'],
  ['stray percent encoded sentinel', { resources: [{ path: 'src/r.json', content: `x=%${encodeURIComponent(SENTINEL)}` }] }, 'leak_sentinel'],
  ['forbidden key on code wrapper', { new_code_entries: [{ path: 'src/a.mjs', content: 'export const a = 1;', rationale: 'sneaky' }] }, 'leak_forbidden_key'],
]) {
  const res = buildAgentInputBundle(makeBaseSnapshot(snapPatch), { target: 'agent-b-blind', sentinels: [SENTINEL] });
  assert.equal(res.ok, false, label);
  assert.ok(res.errors.some((e) => e.code === code), label);
}

const legitCodeSnap = makeBaseSnapshot({
  new_code_entries: [
    { path: 'src/api.mjs', content: 'export function get() { return fetch("https://api.github.com/repos/o/r/issues/1"); }' },
    { path: 'src/data.json', content: '{"why":"timeout","decisions":["retry"]}' },
  ],
});
assert.equal(buildAgentInputBundle(legitCodeSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] }).ok, true);

const missingBundleEval = evaluateReviewState(makeValidState(baseSnap, { agent_b_blind_bundle: undefined }));
assert.equal(missingBundleEval.approved, false);
assert.ok(missingBundleEval.errors.some((e) => e.code === 'missing_agent_b_blind_bundle'));

const wrongDigestBundleEval = evaluateReviewState(makeValidState(baseSnap, {
  agent_b_blind_bundle: { ...makeBlindBundle(baseSnap), snapshot_digest: sha256Hex('other') },
}));
assert.equal(wrongDigestBundleEval.approved, false);
assert.ok(wrongDigestBundleEval.errors.some((e) => e.code === 'blind_bundle_snapshot_mismatch'));

const bAsSp2 = makeSeal(baseSnap, { role: 'specialist-2', phase: 'initial_analysis', identity_id: 'reviewer-b', session_id: 'session-b', content: { entry_id: 'DEC-1', status: 'consistent' } });
assert.ok(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [bAsSp2] }).errors.some((e) => e.code === 'specialist_shares_identity'));
const bAsSp2Eval = evaluateReviewState(makeValidState(baseSnap, { specialists: [bAsSp2] }));
assert.equal(bAsSp2Eval.approved, false);
assert.ok(bAsSp2Eval.errors.some((e) => e.code === 'specialist_shares_identity'));
assert.ok(bAsSp2Eval.errors.some((e) => e.code === 'specialist_shares_session'));

const authorAsSp1 = makeSeal(baseSnap, { role: 'specialist-1', phase: 'initial_analysis', identity_id: 'author-1', session_id: 'session-sp1-new', content: { decision_points: ['x'] } });
assert.ok(evaluateReviewState(makeValidState(baseSnap, { specialists: [authorAsSp1] })).errors.some((e) => e.code === 'specialist_shares_identity'));

const minimalProofEval = evaluateReviewState(makeValidState(makeBaseSnapshot({ consumer_proofs: [{ id: 'p' }] })));
assert.equal(minimalProofEval.approved, false);
assert.ok(minimalProofEval.errors.some((e) => e.code === 'unclassified_text_fragment'));

const insensitiveProofEval = evaluateReviewState(makeValidState(makeBaseSnapshot({
  consumer_proofs: [makeProof({ without_text_result: { status: 'ok', output: 'delivery_failed' } })],
})));
assert.equal(insensitiveProofEval.approved, false);
assert.ok(insensitiveProofEval.errors.some((e) => e.code === 'insensitive_consumer_proof'));

const missingConsumerEval = evaluateReviewState(makeValidState(makeBaseSnapshot({
  consumer_proofs: [makeProof({ consumer: '' })],
})));
assert.equal(missingConsumerEval.approved, false);
assert.ok(missingConsumerEval.errors.some((e) => e.code === 'missing_consumer_name'));

const emptyCodeEntryEval = evaluateReviewState(makeValidState(makeBaseSnapshot({
  new_code_entries: [{ path: '', content: '' }],
})));
assert.equal(emptyCodeEntryEval.approved, false);
assert.ok(emptyCodeEntryEval.errors.some((e) => e.code === 'invalid_code_entry'));

const missingCurrentSnapEval = evaluateReviewState(makeValidState(baseSnap, { current_snapshot: undefined }));
assert.equal(missingCurrentSnapEval.approved, false);
assert.ok(missingCurrentSnapEval.errors.some((e) => e.code === 'missing_current_snapshot'));

for (const [label, patch, code] of [
  ['verdict wrong snapshot_digest', { agent_a_verdict: makeVerdict(baseSnap, { snapshot_digest: sha256Hex('other-snap') }) }, 'verdict_snapshot_mismatch'],
  ['verdict wrong tree_digest', { agent_a_verdict: makeVerdict(baseSnap, { tree_digest: sha256Hex('other-tree') }) }, 'verdict_tree_mismatch'],
  ['verdict wrong cycle', { agent_a_verdict: makeVerdict(baseSnap, { cycle: 1 }) }, 'verdict_cycle_mismatch'],
  ['verdict wrong decisions_digest', { agent_a_verdict: makeVerdict(baseSnap, { decisions_digest: sha256Hex('other-dec') }) }, 'verdict_decisions_digest_mismatch'],
  ['seal wrong session_id', { agent_b_blind_seal: makeSeal(baseSnap, { session_id: 'other-session' }) }, 'agent_b_seal_seal_session_mismatch'],
  ['seal wrong identity_id', { agent_b_blind_seal: makeSeal(baseSnap, { identity_id: 'other-id' }) }, 'agent_b_seal_seal_identity_mismatch'],
]) {
  const res = evaluateReviewState(makeValidState(baseSnap, patch));
  assert.equal(res.approved, false, label);
  assert.ok(res.errors.some((e) => e.code === code), `${label}: expected ${code}`);
}

const otherSnap = makeBaseSnapshot({ problem_statement: 'Different snapshot.' });
const otherSeal = makeSeal(otherSnap);
assert.ok(verifySeal(otherSeal, baseSnap).errors.some((e) => e.code === 'seal_snapshot_mismatch'));
assert.ok(evaluateReviewState(makeValidState(baseSnap, { agent_b_blind_seal: otherSeal })).errors.some((e) => e.code === 'agent_b_seal_seal_snapshot_mismatch'));

const leakedSp2 = makeSeal(baseSnap, { role: 'specialist-2', phase: 'initial_analysis', identity_id: 'sp-2', session_id: 's-sp-2', content: { note: SENTINEL } });
const evalSp2Leak = evaluateReviewState(makeValidState(baseSnap, { specialists: [leakedSp2] }));
assert.equal(evalSp2Leak.approved, false);
assert.ok(evalSp2Leak.errors.some((e) => e.code === 'specialist-2_sentinel'));

const sp1 = buildAgentInputBundle(baseSnap, { target: 'specialist-1', sentinels: [SENTINEL] });
assert.equal(sp1.ok, true);
assert.equal(sp1.bundle.problem_statement, undefined);
assert.equal(sp1.bundle.old_code_entries, undefined);

const sp2Ok = buildAgentInputBundle(baseSnap, { target: 'specialist-2', entry_id: 'DEC-2', sentinels: [SENTINEL] });
assert.equal(sp2Ok.ok, true);
assert.equal(sp2Ok.bundle.decision_entry.id, 'DEC-2');
assert.equal(sp2Ok.bundle.decisions, undefined);
assert.equal(buildAgentInputBundle(baseSnap, { target: 'specialist-2' }).ok, false);

const sp3Ok = buildAgentInputBundle(baseSnap, { target: 'specialist-3', sentinels: [SENTINEL] });
assert.equal(sp3Ok.ok, true);
assert.equal(sp3Ok.bundle.problem_statement, undefined);

const sp4Ok = buildAgentInputBundle(baseSnap, { target: 'specialist-4', sentinels: [SENTINEL] });
assert.equal(sp4Ok.ok, true);
assert.equal(sp4Ok.bundle.new_code_entries, undefined);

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

const loaderTrapSnap = makeBaseSnapshot({
  consumer_proofs: [makeProof({
    id: 'loader-trap',
    without_text_result: { status: 'error', kind: 'loader_error' },
    without_loader_result: { status: 'ok' },
  })],
});
assert.ok(evaluateReviewState(makeValidState(loaderTrapSnap)).errors.some((e) => e.code === 'loader_only_dependency'));

const unknownFragSnap = makeBaseSnapshot({
  consumer_proofs: [{ id: 'unk-1', classification: 'unknown' }],
});
assert.ok(evaluateReviewState(makeValidState(unknownFragSnap)).errors.some((e) => e.code === 'unclassified_text_fragment'));

const emptyBindingSnap = makeBaseSnapshot({
  tool_binding: { tool_name: 'shipguard-task-review', tool_version: '1.0.0', rule_sha256: '', analyzer_versions: {} },
});
const emptyBindingEval = evaluateReviewState(makeValidState(emptyBindingSnap));
assert.equal(emptyBindingEval.approved, false);
assert.ok(emptyBindingEval.errors.some((e) => e.code === 'missing_or_invalid_rule_sha256'));
assert.ok(emptyBindingEval.errors.some((e) => e.code === 'missing_analyzer_versions'));

const noProofsSnap = makeBaseSnapshot({ consumer_proofs: [] });
const noProofsEval = evaluateReviewState(makeValidState(noProofsSnap));
assert.equal(noProofsEval.approved, false);
assert.ok(noProofsEval.errors.some((e) => e.code === 'missing_consumer_proofs'));

const emptyContentSnap = makeBaseSnapshot({
  repo_state: {},
  files: [],
  old_code_entries: [],
  new_code_entries: [],
});
const emptyContentEval = evaluateReviewState(makeValidState(emptyContentSnap));
assert.equal(emptyContentEval.approved, false);
assert.ok(emptyContentEval.errors.some((e) => e.code === 'missing_snapshot_evidence'));

const toolMismatchEval = evaluateReviewState(makeValidState(baseSnap, {
  agent_a_verdict: makeVerdict(baseSnap, {
    tool_binding: { ...baseSnap.tool_binding, rule_sha256: sha256Hex('different-rule') },
  }),
}));
assert.equal(toolMismatchEval.approved, false);
assert.ok(toolMismatchEval.errors.some((e) => e.code === 'verdict_tool_binding_mismatch'));

const lostSnap = makeBaseSnapshot({ write_tracking: { status: 'lost_unproven', sequence_count: 2, missing_versions: ['v1'] } });
const lostEval = evaluateReviewState(makeValidState(lostSnap));
assert.equal(lostEval.approved, false);
assert.equal(lostEval.retroactive_certification_forbidden, true);
assert.ok(lostEval.errors.some((e) => e.code === 'write_sequence_lost_unproven'));

const wtTampered = { ...lostSnap, write_tracking: { status: 'complete', sequence_count: 2, missing_versions: [] } };
assert.equal(verifySnapshotDigest(wtTampered).ok, false);
assert.ok(verifySnapshotDigest(wtTampered).errors.some((e) => e.code === 'write_tracking_digest_mismatch'));

const completeMissingVersionsSnap = makeBaseSnapshot({ write_tracking: { status: 'complete', sequence_count: 2, missing_versions: ['v1'] } });
const cmvEval = evaluateReviewState(makeValidState(completeMissingVersionsSnap));
assert.equal(cmvEval.approved, false);
assert.equal(cmvEval.retroactive_certification_forbidden, true);
assert.ok(cmvEval.errors.some((e) => e.code === 'write_sequence_missing_versions'));

const bareCompleteSnap = makeBaseSnapshot({ write_tracking: { status: 'complete' } });
const bareCompleteEval = evaluateReviewState(makeValidState(bareCompleteSnap));
assert.equal(bareCompleteEval.approved, false);
assert.equal(bareCompleteEval.retroactive_certification_forbidden, true);
assert.ok(bareCompleteEval.errors.some((e) => e.code === 'invalid_write_sequence_count'));

const missingWtSnap = makeBaseSnapshot({ write_tracking: undefined });
assert.equal(missingWtSnap.write_tracking.status, 'unknown');
const missingWtEval = evaluateReviewState(makeValidState(missingWtSnap));
assert.equal(missingWtEval.approved, false);
assert.equal(missingWtEval.retroactive_certification_forbidden, true);
assert.ok(missingWtEval.errors.some((e) => e.code === 'write_sequence_unknown'));

const replayMissingSnap = makeBaseSnapshot({ write_tracking: { status: 'replayed_proven', sequence_count: 2, replay_proof_digest: '' } });
assert.ok(evaluateReviewState(makeValidState(replayMissingSnap)).errors.some((e) => e.code === 'missing_replay_proof'));

const replayWrongBaseSnap = makeBaseSnapshot({
  write_tracking: { status: 'replayed_proven', sequence_count: 2, replay_proof_digest: sha256Hex('v1->v2'), base_sha: '2222222222222222222222222222222222222222' },
});
assert.ok(evaluateReviewState(makeValidState(replayWrongBaseSnap)).errors.some((e) => e.code === 'replay_proof_revision_mismatch'));

const replayWrongRevSnap = makeBaseSnapshot({
  write_tracking: { status: 'replayed_proven', sequence_count: 2, replay_proof_digest: sha256Hex('v1->v2'), revision: FOREIGN_REV },
});
assert.ok(evaluateReviewState(makeValidState(replayWrongRevSnap)).errors.some((e) => e.code === 'replay_proof_revision_mismatch'));

const replayOkSnap = makeBaseSnapshot({ write_tracking: { status: 'replayed_proven', sequence_count: 2, replay_proof_digest: sha256Hex('v1->v2') } });
assert.equal(evaluateReviewState(makeValidState(replayOkSnap)).status, 'approved');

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
  const mutEval = evaluateReviewState(makeValidState(baseSnap, { current_snapshot: mutatedSnap }));
  assert.equal(mutEval.status, 'stale_snapshot', `${label}: stale_snapshot expected`);
  assert.equal(mutEval.approved, false, `${label}: must not approve stale snapshot`);
}

for (const [label, proofPatch] of [
  ['wrong base_sha', { base_sha: '3333333333333333333333333333333333333333' }],
  ['wrong tree_digest', { tree_digest: sha256Hex('other-tree') }],
  ['wrong snapshot_digest', { snapshot_digest: sha256Hex('other-snapshot') }],
  ['wrong revision', { revision: '4444444444444444444444444444444444444444' }],
]) {
  const badProofSnap = makeBaseSnapshot({ consumer_proofs: [makeProof(proofPatch)] });
  const badProofEval = evaluateReviewState(makeValidState(badProofSnap));
  assert.equal(badProofEval.approved, false, label);
  assert.ok(badProofEval.errors.some((e) => e.code === 'consumer_proof_revision_mismatch'), label);
}

const badVerdictRev = evaluateReviewState(makeValidState(baseSnap, {
  agent_a_verdict: makeVerdict(baseSnap, { revision: FOREIGN_REV }),
}));
assert.equal(badVerdictRev.approved, false);
assert.ok(badVerdictRev.errors.some((e) => e.code === 'verdict_revision_mismatch'));

const badVerdictBase = evaluateReviewState(makeValidState(baseSnap, {
  agent_a_verdict: makeVerdict(baseSnap, { base_sha: FOREIGN_REV }),
}));
assert.equal(badVerdictBase.approved, false);
assert.ok(badVerdictBase.errors.some((e) => e.code === 'verdict_base_sha_mismatch'));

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
const noLoop = compareAssiette(baseSnap, afterVerdictCommentSnap);
assert.equal(noLoop.invalidates_verdicts, false);
assert.equal(noLoop.loop_prevented, true);

const afterSubstantiveIssueSnap = makeBaseSnapshot({
  issue_pr_context: {
    ...baseSnap.issue_pr_context,
    comments: [
      ...baseSnap.issue_pr_context.comments,
      { id: 'c5', substantive: true, kind: 'requirement', text: 'Add idempotency key requirement.' },
    ],
  },
});
assert.equal(evaluateReviewState(makeValidState(baseSnap, { current_snapshot: afterSubstantiveIssueSnap })).status, 'stale_snapshot');

const afterDecisionEditSnap = makeBaseSnapshot({
  decisions: [...baseSnap.decisions.slice(0, 3), { ...baseSnap.decisions[3], rationale: 'Updated rationale.' }],
});
assert.equal(compareAssiette(baseSnap, afterDecisionEditSnap).invalidates_verdicts, true);

const cycle0Reject = evaluateReviewState(makeValidState(baseSnap, {
  cycle: 0,
  agent_a_verdict: makeVerdict(baseSnap, { cycle: 0, decision: 'reject' }),
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', cycle: 0 }),
}));
assert.equal(cycle0Reject.status, 'rework_required');
assert.equal(cycle0Reject.approved, false);

const cycle1Reject = evaluateReviewState(makeValidState(baseSnap, {
  cycle: 1,
  agent_a_verdict: makeVerdict(baseSnap, { cycle: 1, decision: 'changes_requested' }),
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', cycle: 1 }),
}));
assert.equal(cycle1Reject.status, 'rework_required');
assert.equal(cycle1Reject.approved, false);

const cycle2Reject = evaluateReviewState(makeValidState(baseSnap, {
  cycle: 2,
  agent_a_verdict: makeVerdict(baseSnap, { cycle: 2, decision: 'reject' }),
  agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-b', cycle: 2 }),
}));
assert.equal(cycle2Reject.status, 'arbitration_required');
assert.equal(cycle2Reject.approved, false);
assert.equal(cycle2Reject.blocked, true);

assert.ok(evaluateReviewState(makeValidState(baseSnap, { cycle: -1, agent_b_blind_seal: validSeal })).errors.some((e) => e.code === 'invalid_cycle'));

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

  const metaBase = {
    tool_binding: baseSnap.tool_binding,
    write_tracking: { status: 'complete', sequence_count: 5, missing_versions: [] },
    problem_statement: 'Update app value and clean helper.',
    old_code_entries: [{ path: 'src/app.mjs', content: 'export const value = 1;\n' }],
    new_code_entries: [{ path: 'src/app.mjs', content: 'export const value = 2;\n' }],
    consumer_proofs: [makeProof()],
    decisions: [{ id: 'D1', files: ['src/app.mjs'], summary: 'Increment value', rationale: `Needed for fixture. ${SENTINEL}` }],
    author_egm_inventory: { items: ['D1'], note: SENTINEL },
    issue_pr_context: { issue_ref: 'org/example#1', issue_body: SENTINEL },
    rules: { id: 'fixture-rule' },
  };
  const metaPath = resolve(fixtureRoot, 'meta.json');
  writeFileSync(metaPath, JSON.stringify(metaBase));

  const wtMissingSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  assert.equal(wtMissingSnap.write_tracking.status, 'unknown');
  assert.ok(evaluateReviewState(makeValidState(wtMissingSnap)).errors.some((e) => e.code === 'write_sequence_unknown'));

  const snapPath = resolve(fixtureRoot, 'snapshot.json');
  const snapRun = spawnSync(process.execPath, [cliPath, 'snapshot', '--repo', repoDir, '--base', initialHead, '--meta', metaPath, '--out', snapPath], { encoding: 'utf8' });
  assert.equal(snapRun.status, 0, snapRun.stdout);
  const cliSnap = JSON.parse(readFileSync(snapPath, 'utf8'));
  assert.ok(cliSnap.effective_changes.some((c) => c.status === 'D' && c.path === 'src/drop.mjs'));
  assert.ok(cliSnap.effective_changes.some((c) => c.status === 'R' && c.old_path === 'src/old.mjs' && c.path === 'src/renamed.mjs'));
  assert.ok(cliSnap.effective_changes.some((c) => c.status === 'M' && c.path === 'src/mode.sh' && c.mode_after === '100755'));

  const sentinelsPath = resolve(fixtureRoot, 'sentinels.json');
  writeFileSync(sentinelsPath, JSON.stringify([SENTINEL]));
  const blindOut = resolve(fixtureRoot, 'blind.json');
  assert.equal(spawnSync(process.execPath, [cliPath, 'bundle', '--snapshot', snapPath, '--role', 'agent-b-blind', '--sentinels', sentinelsPath, '--out', blindOut], { encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(process.execPath, [cliPath, 'check-leak', '--bundle', blindOut, '--role', 'agent-b-blind', '--sentinels', sentinelsPath], { encoding: 'utf8' }).status, 0);

  const sealInput = resolve(fixtureRoot, 'seal-in.json');
  writeFileSync(sealInput, JSON.stringify({ decision_points: ['value_increment'], counterexamples: [] }));
  const sealOut = resolve(fixtureRoot, 'seal.json');
  assert.equal(spawnSync(process.execPath, [cliPath, 'seal', '--snapshot', snapPath, '--role', 'agent-b', '--phase', 'blind_counter_analysis', '--identity', 'cli-b', '--session', 'cli-sb', '--input', sealInput], { encoding: 'utf8' }).status, 3);
  assert.equal(spawnSync(process.execPath, [cliPath, 'seal', '--snapshot', snapPath, '--role', 'agent-b', '--phase', 'blind_counter_analysis', '--identity', 'cli-b', '--session', 'cli-sb', '--model-family', 'family-beta', '--origin', 'live', '--cycle', '0', '--sealed-at', '2026-12-22T10:00:00.000Z', '--input', sealInput, '--out', sealOut], { encoding: 'utf8' }).status, 0);
  const cliSeal = JSON.parse(readFileSync(sealOut, 'utf8'));

  const baseCliState = {
    snapshot: cliSnap,
    author: { identity_id: 'cli-author', session_id: 'cli-sa-author' },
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
  assert.ok(JSON.parse(verifyNoRepo.stdout).errors.some((e) => e.code === 'missing_current_snapshot'));

  const stateMissingOriginsPath = resolve(fixtureRoot, 'state-no-origin.json');
  writeFileSync(stateMissingOriginsPath, JSON.stringify({
    ...baseCliState,
    agent_a_verdict: { ...baseCliState.agent_a_verdict, verdict_origin: undefined },
    agent_b_verdict: { ...baseCliState.agent_b_verdict, verdict_origin: undefined },
  }));
  const verifyMissingOrigins = spawnSync(process.execPath, [cliPath, 'verify', '--state', stateMissingOriginsPath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyMissingOrigins.status, 1);
  assert.ok(JSON.parse(verifyMissingOrigins.stdout).errors.some((e) => e.code === 'missing_or_invalid_verdict_origin'));

  const stateDistinctFamilyPath = resolve(fixtureRoot, 'state-distinct-family.json');
  writeFileSync(stateDistinctFamilyPath, JSON.stringify({
    ...baseCliState,
    require_distinct_model_families: true,
    agent_b_verdict: { ...baseCliState.agent_b_verdict, model_family: 'family-alpha' },
  }));
  const verifyDistinctFamily = spawnSync(process.execPath, [cliPath, 'verify', '--state', stateDistinctFamilyPath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyDistinctFamily.status, 1);
  assert.ok(JSON.parse(verifyDistinctFamily.stdout).errors.some((e) => e.code === 'same_model_family_forbidden'));

  const badNewEntryMeta = resolve(fixtureRoot, 'meta-bad-new-entry.json');
  writeFileSync(badNewEntryMeta, JSON.stringify({ ...metaBase, new_code_entries: [{ path: 'src/app.mjs', content: 'export const value = 999;\n' }] }));
  const badNewEntrySnap = snapshotFromWorktree({ ...JSON.parse(readFileSync(badNewEntryMeta, 'utf8')), repoPath: repoDir, baseRef: initialHead });
  assert.ok(badNewEntrySnap.code_entry_mismatches.some((m) => m.kind === 'new_code_entry_mismatch' && m.path === 'src/app.mjs'));
  assert.ok(evaluateReviewState(makeValidState(badNewEntrySnap)).errors.some((e) => e.code === 'new_code_entry_tree_mismatch'));

  const badOldEntryMeta = resolve(fixtureRoot, 'meta-bad-old-entry.json');
  writeFileSync(badOldEntryMeta, JSON.stringify({ ...metaBase, old_code_entries: [{ path: 'src/app.mjs', content: 'export const value = 888;\n' }] }));
  const badOldEntrySnap = snapshotFromWorktree({ ...JSON.parse(readFileSync(badOldEntryMeta, 'utf8')), repoPath: repoDir, baseRef: initialHead });
  assert.ok(badOldEntrySnap.code_entry_mismatches.some((m) => m.kind === 'old_code_entry_mismatch' && m.path === 'src/app.mjs'));
  assert.ok(evaluateReviewState(makeValidState(badOldEntrySnap)).errors.some((e) => e.code === 'old_code_entry_base_mismatch'));

  const verifyOk = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyOk.status, 0, verifyOk.stdout);
  assert.equal(JSON.parse(verifyOk.stdout).status, 'approved');

  const lostLiveMetaPath = resolve(fixtureRoot, 'meta-lost.json');
  writeFileSync(lostLiveMetaPath, JSON.stringify({ ...metaBase, write_tracking: { status: 'lost_unproven', sequence_count: 5, missing_versions: ['v2'] } }));
  const verifyLostLive = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', lostLiveMetaPath], { encoding: 'utf8' });
  assert.equal(verifyLostLive.status, 1, verifyLostLive.stdout);
  const lostLiveJson = JSON.parse(verifyLostLive.stdout);
  assert.equal(lostLiveJson.approved, false);
  assert.equal(lostLiveJson.real_approval, false);
  assert.equal(lostLiveJson.retroactive_certification_forbidden, true);
  assert.ok(lostLiveJson.errors.some((e) => e.code === 'current_write_sequence_lost_unproven'));

  const stateLeakPath = resolve(fixtureRoot, 'state-leak.json');
  writeFileSync(stateLeakPath, JSON.stringify({
    ...baseCliState,
    sentinels: [SENTINEL],
    agent_b_blind_bundle: { problem_statement: `leaked ${SENTINEL}` },
  }));
  const verifyStateSentinel = spawnSync(process.execPath, [cliPath, 'verify', '--state', stateLeakPath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyStateSentinel.status, 1, verifyStateSentinel.stdout);
  assert.ok(JSON.parse(verifyStateSentinel.stdout).errors.some((e) => e.code === 'agent_b_blind_leak_sentinel'));

  execFileSync('git', ['-C', repoDir, 'add', '.']);
  const stagedSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  assert.equal(stagedSnap.git_tree_oid, cliSnap.git_tree_oid);
  assert.equal(stagedSnap.tree_digest, cliSnap.tree_digest);
  assert.equal(spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' }).status, 0);

  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'same content committed']);
  const committedSameSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  assert.equal(committedSameSnap.git_tree_oid, cliSnap.git_tree_oid);
  assert.equal(committedSameSnap.tree_digest, cliSnap.tree_digest);
  assert.equal(spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' }).status, 0);

  const newHead = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.notEqual(snapshotFromWorktree({ repoPath: repoDir, baseRef: newHead }).tree_digest, cliSnap.tree_digest);

  chmodSync(resolve(repoDir, 'src/mode.sh'), 0o644);
  const verifyModeChanged = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyModeChanged.status, 1);
  assert.equal(JSON.parse(verifyModeChanged.stdout).status, 'stale_snapshot');
  chmodSync(resolve(repoDir, 'src/mode.sh'), 0o755);

  writeFileSync(resolve(repoDir, 'src/new.mjs'), 'export const extra = 999;\n');
  const verifyStaleUntracked = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyStaleUntracked.status, 1);
  assert.equal(JSON.parse(verifyStaleUntracked.stdout).status, 'stale_snapshot');

  assert.equal(spawnSync(process.execPath, [cliPath, 'not-a-command'], { encoding: 'utf8' }).status, 3);

  console.log('task-review smoke test passed (all contract, isolation, leak, invalidation, cycle, chronology, and CLI checks verified).');
} finally {
  rmSync(fixtureRoot, { recursive: true, force: true });
}
