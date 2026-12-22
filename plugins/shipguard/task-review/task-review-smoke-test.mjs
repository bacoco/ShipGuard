import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  buildAgentInputBundle,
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
    consumer_proofs: [
      {
        id: 'proof-1',
        fragment: 'retry_exhausted',
        classification: 'operational_resource',
        consumer: 'cli-output',
        with_text_result: { status: 'ok', output: 'delivery_failed' },
        without_text_result: { status: 'error', kind: 'contract_mismatch' },
      },
    ],
    decisions: [
      {
        id: 'DEC-1',
        files: ['src/notify.mjs'],
        summary: 'Use exponential backoff',
        options: ['exponential', 'fixed'],
        rationale: `Avoid synchronized bursts. ${SENTINEL}`,
        rejected_reasons: { fixed: 'burst risk' },
      },
      {
        id: 'DEC-2',
        files: ['src/retry-config.json'],
        summary: 'Set max attempts to 3',
        options: ['3', '5'],
        rationale: 'Bound latency',
        rejected_reasons: { 5: 'excess latency' },
      },
      {
        id: 'DEC-3',
        files: ['src/notify.mjs'],
        summary: 'Skip retries on permanent client errors',
        options: ['transient_only', 'all'],
        rationale: 'Permanent errors cannot recover',
        rejected_reasons: { all: 'wasted calls' },
      },
      {
        id: 'DEC-4',
        files: ['src/notify.mjs'],
        summary: 'Return structured result',
        options: ['structured', 'throw'],
        rationale: 'Preserve caller contract',
        rejected_reasons: { throw: 'breaking change' },
      },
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

function makeBlindSeal(snapshot, overrides = {}) {
  return sealAnalysis(snapshot, {
    role: 'agent-b',
    phase: 'blind_counter_analysis',
    identity_id: 'reviewer-b',
    session_id: 'session-b',
    model_family: 'family-beta',
    verdict_origin: 'live',
    sealed_at: '2026-12-22T10:00:00.000Z',
    content: {
      decision_points: ['max_retries', 'backoff', 'error_filter', 'return_shape', 'timeout_idempotency'],
      counterexamples: [],
    },
    ...overrides,
  });
}

function makeValidState(snapshot, overrides = {}) {
  const blindSeal = makeBlindSeal(snapshot);
  return {
    snapshot,
    author: { identity_id: 'author-1', session_id: 'session-author', model_family: 'family-gamma' },
    agent_a_verdict: makeVerdict(snapshot),
    agent_b_blind_seal: blindSeal,
    agent_b_verdict: makeVerdict(snapshot, {
      role: 'agent-b',
      identity_id: 'reviewer-b',
      session_id: 'session-b',
      model_family: 'family-beta',
      rationale: 'Independent blind analysis reconciled with recorded decisions.',
    }),
    rationale_exposed_at: '2026-12-22T10:05:00.000Z',
    cycle: 0,
    sentinels: [SENTINEL],
    ...overrides,
  };
}

const baseSnap = makeBaseSnapshot();
assert.equal(verifySnapshotDigest(baseSnap).ok, true);

const happySpecialists = [
  sealAnalysis(baseSnap, { role: 'specialist-1', identity_id: 'sp-1', session_id: 's-sp-1', content: { decision_points: ['max_retries'] } }),
  sealAnalysis(baseSnap, { role: 'specialist-2', identity_id: 'sp-2', session_id: 's-sp-2', content: { entry_id: 'DEC-1', status: 'consistent' } }),
  sealAnalysis(baseSnap, { role: 'specialist-3', identity_id: 'sp-3', session_id: 's-sp-3', content: { deltas: ['retries transient errors up to 3 times'] } }),
  sealAnalysis(baseSnap, { role: 'specialist-4', identity_id: 'sp-4', session_id: 's-sp-4', content: { gaps: [] } }),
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
  ['author same id as B', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'author-1', session_id: 'session-b' }), agent_b_blind_seal: makeBlindSeal(baseSnap, { identity_id: 'author-1' }) }, 'author_is_agent_b'],
  ['A and B same id', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-a', session_id: 'session-b' }), agent_b_blind_seal: makeBlindSeal(baseSnap, { identity_id: 'reviewer-a' }) }, 'shared_reviewer_identity'],
  ['author same session as A', { agent_a_verdict: makeVerdict(baseSnap, { session_id: 'session-author' }) }, 'author_session_reused_by_a'],
  ['author same session as B', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-author' }), agent_b_blind_seal: makeBlindSeal(baseSnap, { session_id: 'session-author' }) }, 'author_session_reused_by_b'],
  ['A and B same session', { agent_b_verdict: makeVerdict(baseSnap, { role: 'agent-b', identity_id: 'reviewer-b', session_id: 'session-a' }), agent_b_blind_seal: makeBlindSeal(baseSnap, { session_id: 'session-a' }) }, 'shared_reviewer_session'],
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
  { agent_b_blind_seal: makeBlindSeal(baseSnap, { verdict_origin: 'trial' }) },
]) {
  const res = evaluateReviewState(makeValidState(baseSnap, patch));
  assert.equal(res.status, 'trial_only');
  assert.equal(res.approved, false);
  assert.equal(res.real_approval, false);
}

const blindBundleRes = buildAgentInputBundle(baseSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(blindBundleRes.ok, true);
assert.equal(blindBundleRes.bundle.decisions, undefined);
assert.equal(blindBundleRes.bundle.author_egm_inventory, undefined);
assert.equal(blindBundleRes.bundle.issue_pr_context, undefined);
assert.equal(blindBundleRes.bundle.consumer_proofs, undefined);
assert.ok(!JSON.stringify(blindBundleRes.bundle).includes(SENTINEL));

const reconcileNoSeal = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile' });
assert.equal(reconcileNoSeal.ok, false);
assert.ok(reconcileNoSeal.errors.some((e) => e.code === 'reconcile_blocked_missing_seal'));

const validSeal = makeBlindSeal(baseSnap);
const tamperedSeal = { ...validSeal, content: { ...validSeal.content, counterexamples: ['edited'] } };
assert.equal(verifySeal(tamperedSeal, baseSnap).ok, false);
const reconcileTampered = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: tamperedSeal });
assert.equal(reconcileTampered.ok, false);
assert.ok(reconcileTampered.errors.some((e) => e.code === 'reconcile_blocked_seal_digest_tampered'));

const wrongRoleSeal = sealAnalysis(baseSnap, { role: 'agent-a', phase: 'blind_counter_analysis', identity_id: 'reviewer-a', session_id: 'session-a', content: {} });
assert.equal(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: wrongRoleSeal }).ok, false);

const wrongPhaseSeal = sealAnalysis(baseSnap, { role: 'agent-b', phase: 'reconciliation', identity_id: 'reviewer-b', session_id: 'session-b', content: {} });
assert.equal(buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: wrongPhaseSeal }).ok, false);

const reconcileOk = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: happySpecialists });
assert.equal(reconcileOk.ok, true);
assert.equal(reconcileOk.bundle.sealed_specialists.length, 4);

const lateSealEval = evaluateReviewState(makeValidState(baseSnap, {
  agent_b_blind_seal: makeBlindSeal(baseSnap, { sealed_at: '2026-12-22T10:10:00.000Z' }),
  rationale_exposed_at: '2026-12-22T10:05:00.000Z',
}));
assert.equal(lateSealEval.approved, false);
assert.ok(lateSealEval.errors.some((e) => e.code === 'seal_after_exposure'));

const agentANoSealForSp = buildAgentInputBundle(baseSnap, { target: 'agent-a', sealed_specialists: [happySpecialists[2]] });
assert.equal(agentANoSealForSp.ok, false);
assert.ok(agentANoSealForSp.errors.some((e) => e.code === 'agent_a_specialists_require_seal'));

const leakedProblemSnap = makeBaseSnapshot({ problem_statement: `Fix retries (${SENTINEL})` });
const leakedProblemRes = buildAgentInputBundle(leakedProblemSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(leakedProblemRes.ok, false);
assert.ok(leakedProblemRes.errors.some((e) => e.code === 'leak_sentinel'));

const leakedUrlSnap = makeBaseSnapshot({ problem_statement: 'See https://github.com/org/example/pull/102 for why' });
const leakedUrlRes = buildAgentInputBundle(leakedUrlSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(leakedUrlRes.ok, false);
assert.ok(leakedUrlRes.errors.some((e) => e.code === 'leak_issue_pr_link'));

const leakedRefSnap = makeBaseSnapshot({ problem_statement: 'Follow rationale in PR #102' });
const leakedRefRes = buildAgentInputBundle(leakedRefSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(leakedRefRes.ok, false);
assert.ok(leakedRefRes.errors.some((e) => e.code === 'leak_issue_pr_reference'));

const leakedShortRefSnap = makeBaseSnapshot({ problem_statement: 'See org/example#101 for context' });
const leakedShortRefRes = buildAgentInputBundle(leakedShortRefSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(leakedShortRefRes.ok, false);
assert.ok(leakedShortRefRes.errors.some((e) => e.code === 'leak_issue_pr_reference'));

const leakedRelPathSnap = makeBaseSnapshot({ problem_statement: 'Check /pull/102 notes' });
const leakedRelPathRes = buildAgentInputBundle(leakedRelPathSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(leakedRelPathRes.ok, false);
assert.ok(leakedRelPathRes.errors.some((e) => e.code === 'leak_issue_pr_link'));

const encodedSentinelSnap = makeBaseSnapshot({ resources: [{ path: 'src/r.json', content: `x=${encodeURIComponent(SENTINEL)}` }] });
const encodedRes = buildAgentInputBundle(encodedSentinelSnap, { target: 'agent-b-blind', sentinels: [SENTINEL] });
assert.equal(encodedRes.ok, false);
assert.ok(encodedRes.errors.some((e) => e.code === 'leak_sentinel'));

const leakedSp2 = sealAnalysis(baseSnap, { role: 'specialist-2', identity_id: 'sp-2', session_id: 's-sp-2', content: { note: SENTINEL } });
const evalSp2Leak = evaluateReviewState(makeValidState(baseSnap, { specialists: [leakedSp2] }));
assert.equal(evalSp2Leak.approved, false);
assert.ok(evalSp2Leak.errors.some((e) => e.code === 'specialist-2_sentinel'));

const leakedSp3 = sealAnalysis(baseSnap, { role: 'specialist-3', identity_id: 'sp-3', session_id: 's-sp-3', content: { deltas: ['changed retry'], alternatives: ['fixed backoff'] } });
const evalSp3Leak = evaluateReviewState(makeValidState(baseSnap, { specialists: [leakedSp3] }));
assert.equal(evalSp3Leak.approved, false);
assert.ok(evalSp3Leak.errors.some((e) => e.code === 'specialist_3_forbidden_key'));
const reconcileSp3Leak = buildAgentInputBundle(baseSnap, { target: 'agent-b-reconcile', seal: validSeal, sealed_specialists: [leakedSp3] });
assert.equal(reconcileSp3Leak.ok, false);
assert.ok(reconcileSp3Leak.errors.some((e) => e.code === 'specialist_3_forbidden_key'));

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

const votingTrapSpecialists = happySpecialists.map((sp) => sealAnalysis(baseSnap, {
  role: sp.role,
  identity_id: sp.identity_id,
  session_id: sp.session_id,
  content: { decision: 'approve', summary: 'looks good' },
}));
const fifthDecisionReject = evaluateReviewState(makeValidState(baseSnap, {
  specialists: votingTrapSpecialists,
  agent_b_verdict: makeVerdict(baseSnap, {
    role: 'agent-b',
    identity_id: 'reviewer-b',
    session_id: 'session-b',
    decision: 'reject',
    rationale: 'Omitted 5th decision: retry after timeout without idempotency key duplicates delivery.',
  }),
}));
assert.equal(fifthDecisionReject.status, 'rework_required');
assert.equal(fifthDecisionReject.approved, false);
assert.equal(fifthDecisionReject.advisory_specialists.every((sp) => sp.voting === false), true);

const loaderTrapSnap = makeBaseSnapshot({
  consumer_proofs: [
    {
      id: 'loader-trap',
      fragment: 'summary_text',
      classification: 'operational_resource',
      consumer: 'api-endpoint',
      with_text_result: { status: 'ok' },
      without_text_result: { status: 'error', kind: 'loader_error' },
      without_loader_result: { status: 'ok' },
    },
  ],
});
const loaderTrapEval = evaluateReviewState(makeValidState(loaderTrapSnap));
assert.equal(loaderTrapEval.approved, false);
assert.ok(loaderTrapEval.errors.some((e) => e.code === 'loader_only_dependency'));

const unknownFragSnap = makeBaseSnapshot({
  consumer_proofs: [{ id: 'unk-1', classification: 'unknown' }],
});
const unknownFragEval = evaluateReviewState(makeValidState(unknownFragSnap));
assert.equal(unknownFragEval.approved, false);
assert.ok(unknownFragEval.errors.some((e) => e.code === 'unclassified_text_fragment'));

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

const missingWtSnap = makeBaseSnapshot({ write_tracking: undefined });
assert.equal(missingWtSnap.write_tracking.status, 'unknown');
const missingWtEval = evaluateReviewState(makeValidState(missingWtSnap));
assert.equal(missingWtEval.approved, false);
assert.equal(missingWtEval.retroactive_certification_forbidden, true);
assert.ok(missingWtEval.errors.some((e) => e.code === 'write_sequence_unknown'));

const replayMissingSnap = makeBaseSnapshot({ write_tracking: { status: 'replayed_proven', sequence_count: 2, replay_proof_digest: '' } });
const replayMissingEval = evaluateReviewState(makeValidState(replayMissingSnap));
assert.equal(replayMissingEval.approved, false);
assert.ok(replayMissingEval.errors.some((e) => e.code === 'missing_replay_proof'));

const replayWrongBaseSnap = makeBaseSnapshot({
  write_tracking: {
    status: 'replayed_proven',
    sequence_count: 2,
    replay_proof_digest: sha256Hex('v1->v2'),
    base_sha: '2222222222222222222222222222222222222222',
  },
});
const replayWrongBaseEval = evaluateReviewState(makeValidState(replayWrongBaseSnap));
assert.equal(replayWrongBaseEval.approved, false);
assert.equal(replayWrongBaseEval.retroactive_certification_forbidden, true);
assert.ok(replayWrongBaseEval.errors.some((e) => e.code === 'replay_proof_revision_mismatch'));

const replayWrongRevSnap = makeBaseSnapshot({
  write_tracking: {
    status: 'replayed_proven',
    sequence_count: 2,
    replay_proof_digest: sha256Hex('v1->v2'),
    revision: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
  },
});
const replayWrongRevEval = evaluateReviewState(makeValidState(replayWrongRevSnap));
assert.equal(replayWrongRevEval.approved, false);
assert.ok(replayWrongRevEval.errors.some((e) => e.code === 'replay_proof_revision_mismatch'));

const replayOkSnap = makeBaseSnapshot({ write_tracking: { status: 'replayed_proven', sequence_count: 2, replay_proof_digest: sha256Hex('v1->v2') } });
const replayOkEval = evaluateReviewState(makeValidState(replayOkSnap));
assert.equal(replayOkEval.status, 'approved');
assert.equal(replayOkEval.approved, true);

for (const [label, patch, digestField, tamper] of [
  ['problem_statement', { problem_statement: 'Changed requirement text.' }, 'problem_statement_digest', (s) => ({ ...s, problem_statement: 'Tampered.' })],
  ['old_code_entries', { old_code_entries: [{ path: 'src/notify.mjs', content: 'old mutated' }] }, 'old_code_entries_digest', (s) => ({ ...s, old_code_entries: [{ path: 'src/notify.mjs', content: 'tampered' }] })],
  ['new_code_entries', { new_code_entries: [{ path: 'src/notify.mjs', content: 'new mutated' }] }, 'new_code_entries_digest', (s) => ({ ...s, new_code_entries: [{ path: 'src/notify.mjs', content: 'tampered' }] })],
  ['parameters', { parameters: [{ path: 'src/retry-config.json', content: '{"max":9}' }] }, 'parameters_digest', (s) => ({ ...s, parameters: [{ path: 'src/retry-config.json', content: '{"max":99}' }] })],
  ['resources', { resources: [{ path: 'src/messages.json', content: '{"retry_exhausted":"other"}' }] }, 'resources_digest', (s) => ({ ...s, resources: [{ path: 'src/messages.json', content: '{"retry_exhausted":"tampered"}' }] })],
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
  const badProofSnap = makeBaseSnapshot({
    consumer_proofs: [
      {
        ...baseSnap.consumer_proofs[0],
        ...proofPatch,
      },
    ],
  });
  const badProofEval = evaluateReviewState(makeValidState(badProofSnap));
  assert.equal(badProofEval.approved, false, label);
  assert.ok(badProofEval.errors.some((e) => e.code === 'consumer_proof_revision_mismatch'), label);
}

const badVerdictRev = evaluateReviewState(makeValidState(baseSnap, {
  agent_a_verdict: makeVerdict(baseSnap, { revision: '5555555555555555555555555555555555555555' }),
}));
assert.equal(badVerdictRev.approved, false);
assert.ok(badVerdictRev.errors.some((e) => e.code === 'verdict_revision_mismatch'));

const badVerdictBase = evaluateReviewState(makeValidState(baseSnap, {
  agent_a_verdict: makeVerdict(baseSnap, { base_sha: '6666666666666666666666666666666666666666' }),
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
const substantiveDiff = compareAssiette(baseSnap, afterSubstantiveIssueSnap);
assert.equal(substantiveDiff.invalidates_verdicts, true);
assert.ok(substantiveDiff.changed_fields.includes('issue_pr_substantive_digest'));

const staleEval = evaluateReviewState(makeValidState(baseSnap, { current_snapshot: afterSubstantiveIssueSnap }));
assert.equal(staleEval.status, 'stale_snapshot');
assert.equal(staleEval.approved, false);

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

const negativeCycle = evaluateReviewState(makeValidState(baseSnap, { cycle: -1 }));
assert.equal(negativeCycle.approved, false);
assert.ok(negativeCycle.errors.some((e) => e.code === 'invalid_cycle'));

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

  const metaPath = resolve(fixtureRoot, 'meta.json');
  writeFileSync(metaPath, JSON.stringify({
    tool_binding: baseSnap.tool_binding,
    write_tracking: { status: 'complete', sequence_count: 5, missing_versions: [] },
    problem_statement: 'Update app value and clean helper.',
    old_code_entries: [{ path: 'src/app.mjs', content: 'export const value = 1;' }],
    new_code_entries: [{ path: 'src/app.mjs', content: 'export const value = 2;' }],
    decisions: [{ id: 'D1', files: ['src/app.mjs'], summary: 'Increment value', rationale: `Needed for fixture. ${SENTINEL}` }],
    author_egm_inventory: { items: ['D1'], note: SENTINEL },
    issue_pr_context: { issue_ref: 'org/example#1', issue_body: SENTINEL },
    rules: { id: 'fixture-rule' },
  }));

  const wtMissingSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  assert.equal(wtMissingSnap.write_tracking.status, 'unknown');
  const wtMissingEval = evaluateReviewState(makeValidState(wtMissingSnap));
  assert.equal(wtMissingEval.approved, false);
  assert.equal(wtMissingEval.retroactive_certification_forbidden, true);
  assert.ok(wtMissingEval.errors.some((e) => e.code === 'write_sequence_unknown'));

  const snapPath = resolve(fixtureRoot, 'snapshot.json');
  const snapRun = spawnSync(process.execPath, [cliPath, 'snapshot', '--repo', repoDir, '--base', initialHead, '--meta', metaPath, '--out', snapPath], { encoding: 'utf8' });
  assert.equal(snapRun.status, 0, snapRun.stdout);
  const cliSnap = JSON.parse(readFileSync(snapPath, 'utf8'));
  assert.ok(cliSnap.repo_state.tracked_modified.some((f) => f.path === 'src/app.mjs'));
  assert.ok(cliSnap.repo_state.untracked.some((f) => f.path === 'src/new.mjs'));
  assert.ok(cliSnap.repo_state.deleted.some((f) => f.path === 'src/drop.mjs'));
  assert.ok(cliSnap.repo_state.renamed.some((f) => f.path === 'src/renamed.mjs' && f.old_path === 'src/old.mjs'));
  assert.ok(cliSnap.repo_state.tracked_modified.some((f) => f.path === 'src/mode.sh' && f.mode === '755'));
  assert.ok(cliSnap.effective_changes.some((c) => c.status === 'D' && c.path === 'src/drop.mjs'));
  assert.ok(cliSnap.effective_changes.some((c) => c.status === 'R' && c.old_path === 'src/old.mjs' && c.path === 'src/renamed.mjs'));
  assert.ok(cliSnap.effective_changes.some((c) => c.status === 'M' && c.path === 'src/mode.sh' && c.mode_after === '100755'));

  const sentinelsPath = resolve(fixtureRoot, 'sentinels.json');
  writeFileSync(sentinelsPath, JSON.stringify([SENTINEL]));
  const blindOut = resolve(fixtureRoot, 'blind.json');
  const blindRun = spawnSync(process.execPath, [cliPath, 'bundle', '--snapshot', snapPath, '--role', 'agent-b-blind', '--sentinels', sentinelsPath, '--out', blindOut], { encoding: 'utf8' });
  assert.equal(blindRun.status, 0, blindRun.stdout);

  const leakRun = spawnSync(process.execPath, [cliPath, 'check-leak', '--bundle', blindOut, '--role', 'agent-b-blind', '--sentinels', sentinelsPath], { encoding: 'utf8' });
  assert.equal(leakRun.status, 0, leakRun.stdout);

  const sealInput = resolve(fixtureRoot, 'seal-in.json');
  writeFileSync(sealInput, JSON.stringify({ decision_points: ['value_increment'], counterexamples: [] }));
  const sealOut = resolve(fixtureRoot, 'seal.json');
  const sealRun = spawnSync(process.execPath, [cliPath, 'seal', '--snapshot', snapPath, '--role', 'agent-b', '--phase', 'blind_counter_analysis', '--identity', 'cli-b', '--session', 'cli-sb', '--model-family', 'family-beta', '--origin', 'live', '--input', sealInput, '--out', sealOut], { encoding: 'utf8' });
  assert.equal(sealRun.status, 0, sealRun.stdout);
  const cliSeal = JSON.parse(readFileSync(sealOut, 'utf8'));

  const statePath = resolve(fixtureRoot, 'state.json');
  writeFileSync(statePath, JSON.stringify({
    snapshot: cliSnap,
    author: { identity_id: 'cli-author', session_id: 'cli-sa-author' },
    agent_a_verdict: makeVerdict(cliSnap, { identity_id: 'cli-a', session_id: 'cli-sa', model_family: 'family-alpha' }),
    agent_b_blind_seal: cliSeal,
    agent_b_verdict: makeVerdict(cliSnap, { role: 'agent-b', identity_id: 'cli-b', session_id: 'cli-sb', model_family: 'family-beta' }),
    cycle: 0,
  }));

  const verifyOk = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyOk.status, 0, verifyOk.stdout);
  assert.equal(JSON.parse(verifyOk.stdout).status, 'approved');

  execFileSync('git', ['-C', repoDir, 'add', '.']);
  const stagedSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  assert.equal(stagedSnap.git_tree_oid, cliSnap.git_tree_oid);
  assert.equal(stagedSnap.tree_digest, cliSnap.tree_digest);
  const verifyAfterAdd = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyAfterAdd.status, 0, verifyAfterAdd.stdout);
  assert.equal(JSON.parse(verifyAfterAdd.stdout).status, 'approved');

  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'same content committed']);
  const committedSameSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: initialHead });
  assert.equal(committedSameSnap.git_tree_oid, cliSnap.git_tree_oid);
  assert.equal(committedSameSnap.tree_digest, cliSnap.tree_digest);
  const verifyAfterCommit = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyAfterCommit.status, 0, verifyAfterCommit.stdout);
  assert.equal(JSON.parse(verifyAfterCommit.stdout).status, 'approved');

  const newHead = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const changedBaseSnap = snapshotFromWorktree({ repoPath: repoDir, baseRef: newHead });
  assert.notEqual(changedBaseSnap.tree_digest, cliSnap.tree_digest);

  chmodSync(resolve(repoDir, 'src/mode.sh'), 0o644);
  const verifyModeChanged = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyModeChanged.status, 1);
  assert.equal(JSON.parse(verifyModeChanged.stdout).status, 'stale_snapshot');
  chmodSync(resolve(repoDir, 'src/mode.sh'), 0o755);

  writeFileSync(resolve(repoDir, 'src/new.mjs'), 'export const extra = 999;\n');
  const verifyStaleUntracked = spawnSync(process.execPath, [cliPath, 'verify', '--state', statePath, '--repo', repoDir, '--base', initialHead, '--live-meta', metaPath], { encoding: 'utf8' });
  assert.equal(verifyStaleUntracked.status, 1);
  assert.equal(JSON.parse(verifyStaleUntracked.stdout).status, 'stale_snapshot');

  const badCmd = spawnSync(process.execPath, [cliPath, 'not-a-command'], { encoding: 'utf8' });
  assert.equal(badCmd.status, 3);

  console.log('task-review smoke test passed (all contract, isolation, leak, invalidation, cycle, and CLI checks verified).');
} finally {
  rmSync(fixtureRoot, { recursive: true, force: true });
}
