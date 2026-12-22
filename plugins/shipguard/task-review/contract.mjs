import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export const SCHEMA_VERSION = '1.0.0';
export const TOOL_NAME = 'shipguard-task-review';
export const DEFAULT_TOOL_VERSION = '1.0.0';
export const DEFAULT_MAX_CYCLES = 2;

export const VALID_ROLES = new Set([
  'agent-a',
  'agent-b',
  'specialist-1',
  'specialist-2',
  'specialist-3',
  'specialist-4',
]);

export const VALID_VERDICT_DECISIONS = new Set([
  'approve',
  'reject',
  'changes_requested',
  'abstain',
  'unavailable',
]);

export const VALID_WRITE_TRACKING_STATUSES = new Set([
  'complete',
  'replayed_proven',
  'lost_unproven',
  'unknown',
]);

export const FORBIDDEN_BLIND_KEYS = new Set([
  'decisions',
  'decision_records',
  'rationale',
  'justifications',
  'justification',
  'author_rationale',
  'author_egm_inventory',
  'egm_inventory',
  'egm_list',
  'issue_pr_context',
  'issue_body',
  'issue_ref',
  'issue_comments',
  'pr_body',
  'pr_ref',
  'pr_comments',
  'agent_a_verdict',
  'agent_b_verdict',
  'specialist_outputs',
  'sealed_specialists',
  'specialists',
  'rejected_reasons',
  'alternatives_narrative',
  'why',
  'author_intent',
  'decision_ref',
  'decision_refs',
  'consumer_proofs',
]);

export const FORBIDDEN_SPECIALIST_3_KEYS = new Set([
  'rationale',
  'justification',
  'justifications',
  'author_rationale',
  'alternatives',
  'alternatives_narrative',
  'why',
  'author_intent',
  'decision_ref',
  'decision_refs',
  'decisions',
  'decision_records',
  'rejected_reasons',
  'egm_inventory',
  'author_egm_inventory',
  'issue_pr_context',
  'issue_body',
  'pr_body',
]);

const ISSUE_PR_URL_PATTERN = new RegExp('(?:(?:github\\.com|gitlab\\.com|bitbucket\\.org)\\/[^\\s"<>]+)?\\/(?:issues|pull|merge_requests|pull-requests)\\/\\d+', 'i');
const GENERIC_PR_ISSUE_REF_PATTERN = new RegExp('(?:^|[\\s(\\[])(?:(?:PR|MR|issue)\\s*#\\d+|[a-z0-9_.-]+\\/[a-z0-9_.-]+#\\d+)(?:[\\s.,;:!?\\])]|$)', 'i');

export function canonicalize(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('non_finite_number_in_canonical_json');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (typeof value === 'object') {
    const out = {};
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of keys) {
      if (value[key] !== undefined) {
        out[key] = canonicalize(value[key]);
      }
    }
    return out;
  }
  throw new TypeError(`unsupported_canonical_type:${typeof value}`);
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

function normalizeString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeForLeak(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ').trim();
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isHexSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function sortByPath(items) {
  return [...items].sort((a, b) => {
    const pa = String(a?.path ?? a?.old_path ?? '');
    const pb = String(b?.path ?? b?.old_path ?? '');
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  });
}

function extractSubstantiveIssuePr(issuePrContext) {
  if (!issuePrContext || typeof issuePrContext !== 'object') {
    return {
      issue_ref: '',
      issue_body: '',
      pr_ref: '',
      pr_body: '',
      substantive_comments: [],
    };
  }
  const comments = Array.isArray(issuePrContext.comments) ? issuePrContext.comments : [];
  const substantiveComments = comments
    .filter((comment) => {
      if (!comment || typeof comment !== 'object') return false;
      const kind = normalizeString(comment.kind).toLowerCase();
      if (kind === 'verdict' || kind === 'ack' || kind === 'acknowledgement' || kind === 'non_substantive') {
        return false;
      }
      return comment.substantive === true || kind === 'requirement' || kind === 'decision' || kind === 'substantive';
    })
    .map((comment) => ({
      id: normalizeString(comment.id),
      kind: normalizeString(comment.kind),
      text: typeof comment.text === 'string' ? comment.text : '',
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    issue_ref: normalizeString(issuePrContext.issue_ref),
    issue_body: typeof issuePrContext.issue_body === 'string' ? issuePrContext.issue_body : '',
    pr_ref: normalizeString(issuePrContext.pr_ref),
    pr_body: typeof issuePrContext.pr_body === 'string' ? issuePrContext.pr_body : '',
    substantive_comments: substantiveComments,
  };
}

function normalizeRepoState(repoState) {
  const src = repoState && typeof repoState === 'object' ? repoState : {};
  return {
    tracked_modified: sortByPath(Array.isArray(src.tracked_modified) ? src.tracked_modified : []),
    staged: sortByPath(Array.isArray(src.staged) ? src.staged : []),
    untracked: sortByPath(Array.isArray(src.untracked) ? src.untracked : []),
    deleted: sortByPath(Array.isArray(src.deleted) ? src.deleted : []),
    renamed: sortByPath(Array.isArray(src.renamed) ? src.renamed : []),
    generated: sortByPath(Array.isArray(src.generated) ? src.generated : []),
  };
}

function normalizeToolBinding(binding) {
  const src = binding && typeof binding === 'object' ? binding : {};
  return {
    tool_name: normalizeString(src.tool_name) || TOOL_NAME,
    tool_version: normalizeString(src.tool_version) || DEFAULT_TOOL_VERSION,
    rule_sha256: normalizeString(src.rule_sha256),
    analyzer_versions: src.analyzer_versions && typeof src.analyzer_versions === 'object'
      ? canonicalize(src.analyzer_versions)
      : {},
  };
}

function normalizeWriteTracking(writeTracking) {
  if (!writeTracking || typeof writeTracking !== 'object') {
    return {
      status: 'complete',
      sequence_count: 0,
      missing_versions: [],
      replay_proof_digest: '',
    };
  }
  const status = normalizeString(writeTracking.status) || 'unknown';
  return {
    status: VALID_WRITE_TRACKING_STATUSES.has(status) ? status : 'unknown',
    sequence_count: Number.isInteger(writeTracking.sequence_count) && writeTracking.sequence_count >= 0
      ? writeTracking.sequence_count
      : 0,
    missing_versions: Array.isArray(writeTracking.missing_versions) ? writeTracking.missing_versions : [],
    replay_proof_digest: normalizeString(writeTracking.replay_proof_digest),
  };
}

export function createSnapshot(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('snapshot_input_must_be_object');
  }
  const baseSha = normalizeString(input.base_sha);
  if (!baseSha) {
    throw new TypeError('snapshot_missing_base_sha');
  }

  const repoState = normalizeRepoState(input.repo_state);
  const files = sortByPath(Array.isArray(input.files) ? input.files : []);
  const decisions = Array.isArray(input.decisions) ? input.decisions : [];
  const rules = input.rules && typeof input.rules === 'object' ? input.rules : {};
  const toolBinding = normalizeToolBinding(input.tool_binding);
  const issuePrSubstantive = extractSubstantiveIssuePr(input.issue_pr_context);
  const dependencies = input.dependencies ?? [];
  const tests = Array.isArray(input.tests) ? input.tests : [];
  const contracts = Array.isArray(input.contracts) ? input.contracts : [];
  const manifest = input.manifest && typeof input.manifest === 'object' ? input.manifest : {};
  const consumerProofs = Array.isArray(input.consumer_proofs) ? input.consumer_proofs : [];
  const writeTracking = normalizeWriteTracking(input.write_tracking);

  const treeDigest = sha256Hex(canonicalJson({
    base_sha: baseSha,
    repo_state: repoState,
    files,
  }));

  const decisionsDigest = sha256Hex(canonicalJson(decisions));
  const rulesDigest = sha256Hex(canonicalJson({
    rules,
    rule_sha256: toolBinding.rule_sha256,
  }));
  const issuePrSubstantiveDigest = sha256Hex(canonicalJson(issuePrSubstantive));
  const dependenciesDigest = sha256Hex(canonicalJson(dependencies));
  const contractsDigest = sha256Hex(canonicalJson(contracts));
  const testsDigest = sha256Hex(canonicalJson(tests));
  const manifestDigest = sha256Hex(canonicalJson(manifest));
  const consumerProofsDigest = sha256Hex(canonicalJson(consumerProofs));
  const toolBindingDigest = sha256Hex(canonicalJson(toolBinding));

  const assiette = {
    schema_version: SCHEMA_VERSION,
    base_sha: baseSha,
    tree_digest: treeDigest,
    decisions_digest: decisionsDigest,
    rules_digest: rulesDigest,
    issue_pr_substantive_digest: issuePrSubstantiveDigest,
    dependencies_digest: dependenciesDigest,
    contracts_digest: contractsDigest,
    tests_digest: testsDigest,
    manifest_digest: manifestDigest,
    consumer_proofs_digest: consumerProofsDigest,
    tool_binding_digest: toolBindingDigest,
  };

  const assietteDigest = sha256Hex(canonicalJson(assiette));

  return {
    schema_version: SCHEMA_VERSION,
    base_sha: baseSha,
    tree_digest: treeDigest,
    assiette_digest: assietteDigest,
    snapshot_digest: assietteDigest,
    assiette,
    repo_state: repoState,
    files,
    tool_binding: toolBinding,
    write_tracking: writeTracking,
    problem_statement: typeof input.problem_statement === 'string' ? input.problem_statement : '',
    old_code_entries: Array.isArray(input.old_code_entries) ? input.old_code_entries : [],
    new_code_entries: Array.isArray(input.new_code_entries) ? input.new_code_entries : [],
    parameters: Array.isArray(input.parameters) ? input.parameters : [],
    resources: Array.isArray(input.resources) ? input.resources : [],
    tests,
    contracts,
    dependencies,
    manifest,
    consumer_proofs: consumerProofs,
    rules,
    decisions,
    author_egm_inventory: input.author_egm_inventory ?? null,
    issue_pr_context: input.issue_pr_context && typeof input.issue_pr_context === 'object'
      ? input.issue_pr_context
      : null,
  };
}

export function verifySnapshotDigest(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object') {
    return { ok: false, errors: [{ code: 'invalid_snapshot', message: 'snapshot must be an object' }] };
  }
  if (!snapshot.base_sha || !snapshot.assiette || typeof snapshot.assiette !== 'object') {
    return { ok: false, errors: [{ code: 'invalid_snapshot_structure', message: 'missing base_sha or assiette' }] };
  }

  const expectedTreeDigest = sha256Hex(canonicalJson({
    base_sha: snapshot.base_sha,
    repo_state: normalizeRepoState(snapshot.repo_state),
    files: sortByPath(Array.isArray(snapshot.files) ? snapshot.files : []),
  }));
  if (snapshot.tree_digest !== expectedTreeDigest || snapshot.assiette.tree_digest !== expectedTreeDigest) {
    errors.push({ code: 'tree_digest_mismatch', message: 'tree_digest does not match repo_state and files' });
  }

  const expectedDecisionsDigest = sha256Hex(canonicalJson(Array.isArray(snapshot.decisions) ? snapshot.decisions : []));
  if (snapshot.assiette.decisions_digest !== expectedDecisionsDigest) {
    errors.push({ code: 'decisions_digest_mismatch', message: 'decisions_digest does not match decisions payload' });
  }

  const toolBinding = normalizeToolBinding(snapshot.tool_binding);
  const expectedRulesDigest = sha256Hex(canonicalJson({
    rules: snapshot.rules && typeof snapshot.rules === 'object' ? snapshot.rules : {},
    rule_sha256: toolBinding.rule_sha256,
  }));
  if (snapshot.assiette.rules_digest !== expectedRulesDigest) {
    errors.push({ code: 'rules_digest_mismatch', message: 'rules_digest does not match rules payload' });
  }

  const expectedIssueDigest = sha256Hex(canonicalJson(extractSubstantiveIssuePr(snapshot.issue_pr_context)));
  if (snapshot.assiette.issue_pr_substantive_digest !== expectedIssueDigest) {
    errors.push({ code: 'issue_pr_digest_mismatch', message: 'issue_pr_substantive_digest does not match substantive issue/PR content' });
  }

  const expectedToolBindingDigest = sha256Hex(canonicalJson(toolBinding));
  if (snapshot.assiette.tool_binding_digest !== expectedToolBindingDigest) {
    errors.push({ code: 'tool_binding_digest_mismatch', message: 'tool_binding_digest does not match tool_binding' });
  }

  const expectedDependenciesDigest = sha256Hex(canonicalJson(snapshot.dependencies ?? []));
  if (snapshot.assiette.dependencies_digest !== expectedDependenciesDigest) {
    errors.push({ code: 'dependencies_digest_mismatch', message: 'dependencies_digest mismatch' });
  }

  const expectedContractsDigest = sha256Hex(canonicalJson(Array.isArray(snapshot.contracts) ? snapshot.contracts : []));
  if (snapshot.assiette.contracts_digest !== expectedContractsDigest) {
    errors.push({ code: 'contracts_digest_mismatch', message: 'contracts_digest mismatch' });
  }

  const expectedTestsDigest = sha256Hex(canonicalJson(Array.isArray(snapshot.tests) ? snapshot.tests : []));
  if (snapshot.assiette.tests_digest !== expectedTestsDigest) {
    errors.push({ code: 'tests_digest_mismatch', message: 'tests_digest mismatch' });
  }

  const expectedManifestDigest = sha256Hex(canonicalJson(
    snapshot.manifest && typeof snapshot.manifest === 'object' ? snapshot.manifest : {},
  ));
  if (snapshot.assiette.manifest_digest !== expectedManifestDigest) {
    errors.push({ code: 'manifest_digest_mismatch', message: 'manifest_digest mismatch' });
  }

  const expectedConsumerDigest = sha256Hex(canonicalJson(
    Array.isArray(snapshot.consumer_proofs) ? snapshot.consumer_proofs : [],
  ));
  if (snapshot.assiette.consumer_proofs_digest !== expectedConsumerDigest) {
    errors.push({ code: 'consumer_proofs_digest_mismatch', message: 'consumer_proofs_digest mismatch' });
  }

  const expectedAssietteDigest = sha256Hex(canonicalJson(snapshot.assiette));
  if (snapshot.assiette_digest !== expectedAssietteDigest || snapshot.snapshot_digest !== expectedAssietteDigest) {
    errors.push({ code: 'assiette_digest_mismatch', message: 'assiette_digest does not match recomputed assiette' });
  }

  return { ok: errors.length === 0, errors };
}

export function compareAssiette(beforeSnapshot, afterSnapshot) {
  const before = beforeSnapshot?.assiette ?? {};
  const after = afterSnapshot?.assiette ?? {};
  const trackedKeys = [
    'base_sha',
    'tree_digest',
    'decisions_digest',
    'rules_digest',
    'issue_pr_substantive_digest',
    'dependencies_digest',
    'contracts_digest',
    'tests_digest',
    'manifest_digest',
    'consumer_proofs_digest',
    'tool_binding_digest',
  ];
  const changedFields = [];
  for (const key of trackedKeys) {
    if (before[key] !== after[key]) {
      changedFields.push(key);
    }
  }
  const invalidates = changedFields.length > 0 || beforeSnapshot?.assiette_digest !== afterSnapshot?.assiette_digest;
  return {
    invalidates_verdicts: invalidates,
    loop_prevented: !invalidates,
    changed_fields: changedFields,
    before_digest: beforeSnapshot?.assiette_digest ?? '',
    after_digest: afterSnapshot?.assiette_digest ?? '',
  };
}

export function verifyIndependence(author, agentA, agentB, options = {}) {
  const errors = [];
  const warnings = [];
  const requireDistinctModelFamilies = Boolean(options.requireDistinctModelFamilies);

  const checkActor = (actor, label) => {
    if (!actor || typeof actor !== 'object') {
      errors.push({ code: 'missing_actor', message: `${label} identity metadata is required` });
      return { identity_id: '', session_id: '', model_family: '' };
    }
    const identityId = normalizeString(actor.identity_id);
    const sessionId = normalizeString(actor.session_id);
    const modelFamily = normalizeString(actor.model_family).toLowerCase();
    if (!identityId) {
      errors.push({ code: 'missing_identity_id', message: `${label} missing identity_id` });
    }
    if (!sessionId) {
      errors.push({ code: 'missing_session_id', message: `${label} missing session_id` });
    }
    return { identity_id: identityId, session_id: sessionId, model_family: modelFamily };
  };

  const normAuthor = checkActor(author, 'author');
  const normA = checkActor(agentA, 'agent-a');
  const normB = checkActor(agentB, 'agent-b');

  if (normAuthor.identity_id && normA.identity_id && normAuthor.identity_id === normA.identity_id) {
    errors.push({ code: 'author_is_agent_a', message: 'agent-a cannot share identity_id with author' });
  }
  if (normAuthor.identity_id && normB.identity_id && normAuthor.identity_id === normB.identity_id) {
    errors.push({ code: 'author_is_agent_b', message: 'agent-b cannot share identity_id with author' });
  }
  if (normA.identity_id && normB.identity_id && normA.identity_id === normB.identity_id) {
    errors.push({ code: 'shared_reviewer_identity', message: 'agent-a and agent-b cannot share identity_id' });
  }

  if (normAuthor.session_id && normA.session_id && normAuthor.session_id === normA.session_id) {
    errors.push({ code: 'author_session_reused_by_a', message: 'agent-a cannot share session_id with author' });
  }
  if (normAuthor.session_id && normB.session_id && normAuthor.session_id === normB.session_id) {
    errors.push({ code: 'author_session_reused_by_b', message: 'agent-b cannot share session_id with author' });
  }
  if (normA.session_id && normB.session_id && normA.session_id === normB.session_id) {
    errors.push({ code: 'shared_reviewer_session', message: 'agent-a and agent-b cannot share session_id' });
  }

  let modelFamilyCheck = 'incomplete';
  let sameModelFamily = null;
  if (normA.model_family && normB.model_family) {
    sameModelFamily = normA.model_family === normB.model_family;
    modelFamilyCheck = sameModelFamily ? 'same_family' : 'distinct';
    if (sameModelFamily) {
      if (requireDistinctModelFamilies) {
        errors.push({ code: 'same_model_family_forbidden', message: 'agent-a and agent-b share the same model_family' });
      } else {
        warnings.push({ code: 'same_model_family_detected', message: 'agent-a and agent-b share the same model_family' });
      }
    }
  } else {
    warnings.push({ code: 'model_family_incomplete', message: 'model_family missing for one or both reviewers' });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    same_model_family: sameModelFamily,
    model_family_check: modelFamilyCheck,
  };
}

export function sealAnalysis(snapshot, params) {
  const integrity = verifySnapshotDigest(snapshot);
  if (!integrity.ok) {
    throw new Error(`cannot_seal_invalid_snapshot:${integrity.errors.map((e) => e.code).join(',')}`);
  }
  if (!params || typeof params !== 'object') {
    throw new TypeError('seal_params_must_be_object');
  }
  const role = normalizeString(params.role);
  if (!VALID_ROLES.has(role)) {
    throw new TypeError(`invalid_seal_role:${role}`);
  }
  const phase = normalizeString(params.phase) || (role === 'agent-b' ? 'blind_counter_analysis' : 'initial_analysis');
  const identityId = normalizeString(params.identity_id);
  const sessionId = normalizeString(params.session_id);
  if (!identityId || !sessionId) {
    throw new TypeError('seal_requires_identity_and_session');
  }
  const verdictOrigin = normalizeString(params.verdict_origin) || 'live';
  const sealedAt = normalizeString(params.sealed_at) || new Date().toISOString();
  const modelFamily = normalizeString(params.model_family).toLowerCase();
  const content = canonicalize(params.content ?? {});

  const body = {
    schema_version: SCHEMA_VERSION,
    seal_type: 'task-review-seal',
    snapshot_digest: snapshot.snapshot_digest,
    tree_digest: snapshot.tree_digest,
    tool_binding: normalizeToolBinding(snapshot.tool_binding),
    role,
    phase,
    identity_id: identityId,
    session_id: sessionId,
    model_family: modelFamily,
    verdict_origin: verdictOrigin,
    sealed_at: sealedAt,
    content,
  };

  return {
    ...body,
    seal_digest: sha256Hex(canonicalJson(body)),
  };
}

export function verifySeal(seal, snapshot, constraints = {}) {
  const errors = [];
  if (!seal || typeof seal !== 'object') {
    return { ok: false, errors: [{ code: 'missing_seal', message: 'seal object is required' }] };
  }
  if (seal.seal_type !== 'task-review-seal') {
    errors.push({ code: 'invalid_seal_type', message: 'unexpected seal_type' });
  }
  if (!normalizeString(seal.identity_id) || !normalizeString(seal.session_id)) {
    errors.push({ code: 'seal_missing_identity', message: 'seal missing identity_id or session_id' });
  }

  const body = {
    schema_version: seal.schema_version,
    seal_type: seal.seal_type,
    snapshot_digest: seal.snapshot_digest,
    tree_digest: seal.tree_digest,
    tool_binding: normalizeToolBinding(seal.tool_binding),
    role: seal.role,
    phase: seal.phase,
    identity_id: seal.identity_id,
    session_id: seal.session_id,
    model_family: seal.model_family,
    verdict_origin: seal.verdict_origin,
    sealed_at: seal.sealed_at,
    content: canonicalize(seal.content ?? {}),
  };

  const expectedDigest = sha256Hex(canonicalJson(body));
  if (seal.seal_digest !== expectedDigest) {
    errors.push({ code: 'seal_digest_tampered', message: 'seal_digest does not match sealed content' });
  }

  if (snapshot && typeof snapshot === 'object') {
    if (seal.snapshot_digest !== snapshot.snapshot_digest) {
      errors.push({ code: 'seal_snapshot_mismatch', message: 'seal belongs to a different snapshot_digest' });
    }
    if (seal.tree_digest !== snapshot.tree_digest) {
      errors.push({ code: 'seal_tree_mismatch', message: 'seal belongs to a different tree_digest' });
    }
    const expectedBinding = canonicalJson(normalizeToolBinding(snapshot.tool_binding));
    const sealBinding = canonicalJson(normalizeToolBinding(seal.tool_binding));
    if (sealBinding !== expectedBinding) {
      errors.push({ code: 'seal_tool_binding_mismatch', message: 'seal tool_binding differs from snapshot' });
    }
  }

  if (constraints.expectedRole && seal.role !== constraints.expectedRole) {
    errors.push({ code: 'seal_role_mismatch', message: `expected role ${constraints.expectedRole}, got ${seal.role}` });
  }
  if (constraints.expectedPhase && seal.phase !== constraints.expectedPhase) {
    errors.push({ code: 'seal_phase_mismatch', message: `expected phase ${constraints.expectedPhase}, got ${seal.phase}` });
  }
  if (constraints.expectedIdentity && seal.identity_id !== constraints.expectedIdentity) {
    errors.push({ code: 'seal_identity_mismatch', message: 'seal identity_id does not match expected reviewer' });
  }
  if (constraints.expectedSession && seal.session_id !== constraints.expectedSession) {
    errors.push({ code: 'seal_session_mismatch', message: 'seal session_id does not match expected session' });
  }

  return { ok: errors.length === 0, errors };
}

export function detectLeak(payload, options = {}) {
  const leaks = [];
  const rawSentinels = Array.isArray(options.sentinels) ? options.sentinels : [];
  const sentinels = rawSentinels
    .map((s) => (typeof s === 'string' ? s : ''))
    .filter((s) => s.length > 0)
    .map((s) => ({ raw: s, norm: normalizeForLeak(s) }));
  const forbiddenKeys = options.forbiddenKeys instanceof Set
    ? options.forbiddenKeys
    : new Set(Array.isArray(options.forbiddenKeys) ? options.forbiddenKeys : []);
  const forbidIssuePrLinks = Boolean(options.forbidIssuePrLinks);
  const visited = new WeakSet();

  const scanString = (text, path) => {
    const candidates = [text];
    const decoded = safeDecodeURIComponent(text);
    if (decoded !== text) {
      candidates.push(decoded);
    }

    for (const candidate of candidates) {
      const norm = normalizeForLeak(candidate);
      for (const sentinel of sentinels) {
        if (candidate.includes(sentinel.raw) || (sentinel.norm.length > 0 && norm.includes(sentinel.norm))) {
          leaks.push({
            kind: 'sentinel',
            path,
            detail: `matched sentinel value`,
          });
        }
      }
      if (forbidIssuePrLinks) {
        if (ISSUE_PR_URL_PATTERN.test(candidate)) {
          leaks.push({
            kind: 'issue_pr_link',
            path,
            detail: 'issue or pull request URL exposed before seal',
          });
        } else if (GENERIC_PR_ISSUE_REF_PATTERN.test(candidate)) {
          leaks.push({
            kind: 'issue_pr_reference',
            path,
            detail: 'issue or pull request reference exposed before seal',
          });
        }
      }
    }

    const trimmed = text.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmed);
        walk(parsed, `${path}<json>`);
      } catch {
      }
    }
  };

  const walk = (node, path) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      scanString(node, path);
      return;
    }
    if (typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${path}[${i}]`);
      }
      return;
    }

    for (const [key, value] of Object.entries(node)) {
      const nextPath = path ? `${path}.${key}` : key;
      const lowerKey = key.toLowerCase();
      if (forbiddenKeys.has(lowerKey)) {
        leaks.push({
          kind: 'forbidden_key',
          path: nextPath,
          detail: `forbidden key ${key}`,
        });
      }
      scanString(key, `${nextPath}<key>`);
      walk(value, nextPath);
    }
  };

  walk(payload, '$');

  return {
    ok: leaks.length === 0,
    leaks,
  };
}

export function verifySpecialistOutput(specialistRole, output, options = {}) {
  if (specialistRole === 'specialist-3') {
    const check = detectLeak(output, {
      sentinels: options.sentinels ?? [],
      forbiddenKeys: FORBIDDEN_SPECIALIST_3_KEYS,
      forbidIssuePrLinks: true,
    });
    return {
      ok: check.ok,
      role: specialistRole,
      errors: check.leaks.map((leak) => ({
        code: `specialist_3_${leak.kind}`,
        message: `${leak.path}: ${leak.detail}`,
      })),
    };
  }
  const check = detectLeak(output, {
    sentinels: options.sentinels ?? [],
    forbiddenKeys: new Set(),
    forbidIssuePrLinks: false,
  });
  return {
    ok: check.ok,
    role: specialistRole,
    errors: check.leaks.map((leak) => ({
      code: `${specialistRole}_${leak.kind}`,
      message: `${leak.path}: ${leak.detail}`,
    })),
  };
}

export function buildAgentInputBundle(snapshot, options = {}) {
  const integrity = verifySnapshotDigest(snapshot);
  if (!integrity.ok) {
    return { ok: false, bundle: null, errors: integrity.errors };
  }
  const target = normalizeString(options.target);
  const sentinels = Array.isArray(options.sentinels) ? options.sentinels : [];
  const errors = [];
  let bundle = null;
  let leakOptions = { sentinels, forbiddenKeys: new Set(), forbidIssuePrLinks: false };

  if (target === 'agent-b-blind') {
    bundle = {
      schema_version: SCHEMA_VERSION,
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
    leakOptions = {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
    };
  } else if (target === 'agent-b-reconcile') {
    const sealCheck = verifySeal(options.seal, snapshot, {
      expectedRole: 'agent-b',
      expectedPhase: 'blind_counter_analysis',
    });
    if (!sealCheck.ok) {
      return {
        ok: false,
        bundle: null,
        errors: sealCheck.errors.map((err) => ({
          code: `reconcile_blocked_${err.code}`,
          message: err.message,
        })),
      };
    }
    const specialists = Array.isArray(options.sealed_specialists) ? options.sealed_specialists : [];
    const verifiedSpecialists = [];
    for (const sp of specialists) {
      const spCheck = verifySeal(sp, snapshot);
      if (!spCheck.ok || !String(sp?.role ?? '').startsWith('specialist-')) {
        errors.push({
          code: 'invalid_specialist_seal',
          message: `specialist seal rejected for role ${sp?.role ?? 'unknown'}`,
        });
      } else {
        const spOutCheck = verifySpecialistOutput(sp.role, sp.content, { sentinels: [] });
        if (!spOutCheck.ok && sp.role === 'specialist-3') {
          errors.push(...spOutCheck.errors);
        } else {
          verifiedSpecialists.push(sp);
        }
      }
    }
    if (errors.length > 0) {
      return { ok: false, bundle: null, errors };
    }
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'agent-b-reconcile',
      snapshot_digest: snapshot.snapshot_digest,
      tree_digest: snapshot.tree_digest,
      base_sha: snapshot.base_sha,
      tool_binding: snapshot.tool_binding,
      sealed_analysis_digest: options.seal.seal_digest,
      sealed_analysis: options.seal.content,
      decisions: snapshot.decisions,
      author_egm_inventory: snapshot.author_egm_inventory,
      issue_pr_context: snapshot.issue_pr_context,
      consumer_proofs: snapshot.consumer_proofs,
      sealed_specialists: verifiedSpecialists,
    };
  } else if (target === 'agent-a') {
    const specialists = Array.isArray(options.sealed_specialists) ? options.sealed_specialists : [];
    let verifiedSpecialists = [];
    if (specialists.length > 0) {
      const sealCheck = verifySeal(options.seal, snapshot, {
        expectedRole: 'agent-a',
      });
      if (!sealCheck.ok) {
        return {
          ok: false,
          bundle: null,
          errors: [{
            code: 'agent_a_specialists_require_seal',
            message: 'agent-a must seal initial analysis before receiving specialist outputs',
          }],
        };
      }
      for (const sp of specialists) {
        const spCheck = verifySeal(sp, snapshot);
        const allowed = sp?.role === 'specialist-2' || sp?.role === 'specialist-3' || sp?.role === 'specialist-4';
        if (!spCheck.ok || !allowed) {
          errors.push({
            code: 'invalid_specialist_for_agent_a',
            message: `specialist ${sp?.role ?? 'unknown'} is not valid for agent-a`,
          });
        } else {
          verifiedSpecialists.push(sp);
        }
      }
      if (errors.length > 0) {
        return { ok: false, bundle: null, errors };
      }
    }
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'agent-a',
      snapshot_digest: snapshot.snapshot_digest,
      tree_digest: snapshot.tree_digest,
      base_sha: snapshot.base_sha,
      tool_binding: snapshot.tool_binding,
      files: snapshot.files,
      repo_state: snapshot.repo_state,
      rules: snapshot.rules,
      old_code_entries: snapshot.old_code_entries,
      new_code_entries: snapshot.new_code_entries,
      parameters: snapshot.parameters,
      resources: snapshot.resources,
      tests: snapshot.tests,
      contracts: snapshot.contracts,
      manifest: snapshot.manifest,
      consumer_proofs: snapshot.consumer_proofs,
      sealed_specialists: verifiedSpecialists,
    };
  } else if (target === 'specialist-1') {
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'specialist-1',
      snapshot_digest: snapshot.snapshot_digest,
      new_code_entries: snapshot.new_code_entries,
    };
    leakOptions = {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
    };
  } else if (target === 'specialist-2') {
    const entryId = normalizeString(options.entry_id);
    if (!entryId) {
      return {
        ok: false,
        bundle: null,
        errors: [{ code: 'missing_entry_id', message: 'specialist-2 requires exactly one entry_id' }],
      };
    }
    const matching = snapshot.decisions.filter((d) => normalizeString(d?.id) === entryId);
    if (matching.length !== 1) {
      return {
        ok: false,
        bundle: null,
        errors: [{ code: 'entry_not_unique_or_missing', message: `expected exactly 1 decision for id ${entryId}, found ${matching.length}` }],
      };
    }
    const entry = matching[0];
    const codeExcerpt = options.code_excerpt ?? snapshot.new_code_entries.filter((c) => {
      const targetFiles = Array.isArray(entry.files) ? entry.files : [];
      return targetFiles.includes(c.path);
    });
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'specialist-2',
      snapshot_digest: snapshot.snapshot_digest,
      entry_id: entryId,
      decision_entry: entry,
      code_excerpt: codeExcerpt,
    };
    leakOptions = {
      sentinels,
      forbiddenKeys: new Set(['agent_a_verdict', 'agent_b_verdict', 'author_egm_inventory', 'issue_pr_context', 'sealed_specialists']),
      forbidIssuePrLinks: false,
    };
  } else if (target === 'specialist-3') {
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'specialist-3',
      snapshot_digest: snapshot.snapshot_digest,
      old_code_entries: snapshot.old_code_entries,
      new_code_entries: snapshot.new_code_entries,
    };
    leakOptions = {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
    };
  } else if (target === 'specialist-4') {
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'specialist-4',
      snapshot_digest: snapshot.snapshot_digest,
      problem_statement: snapshot.problem_statement,
      tests: snapshot.tests,
    };
    leakOptions = {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
    };
  } else {
    return {
      ok: false,
      bundle: null,
      errors: [{ code: 'unknown_bundle_target', message: `unknown bundle target ${target}` }],
    };
  }

  const leakCheck = detectLeak(bundle, leakOptions);
  if (!leakCheck.ok) {
    return {
      ok: false,
      bundle: null,
      errors: leakCheck.leaks.map((leak) => ({
        code: `leak_${leak.kind}`,
        message: `${leak.path}: ${leak.detail}`,
      })),
    };
  }

  return { ok: true, bundle, errors: [] };
}

export function validateTextProofs(consumerProofs) {
  const errors = [];
  const list = Array.isArray(consumerProofs) ? consumerProofs : [];
  for (const proof of list) {
    const id = normalizeString(proof?.id) || 'unnamed_proof';
    const classification = normalizeString(proof?.classification).toLowerCase();
    if (classification === 'unknown' || classification === 'mixed_unresolved') {
      errors.push({
        code: 'unclassified_text_fragment',
        message: `${id}: classification ${classification} blocks conformity`,
      });
      continue;
    }
    if (proof?.loader_only_dependency === true) {
      errors.push({
        code: 'loader_only_dependency',
        message: `${id}: dependency exists only because of an added loader`,
      });
      continue;
    }
    if (
      proof?.without_text_result?.status === 'error'
      && proof?.without_text_result?.kind === 'loader_error'
      && proof?.without_loader_result?.status === 'ok'
    ) {
      errors.push({
        code: 'loader_only_dependency',
        message: `${id}: consumer succeeds without both the text and the added loader`,
      });
      continue;
    }
    if (classification === 'operational_resource' || classification === 'pure_explanation') {
      if (!proof?.with_text_result || !proof?.without_text_result) {
        errors.push({
          code: 'missing_consumer_comparison',
          message: `${id}: missing with_text_result or without_text_result comparison`,
        });
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export function verifyVerdictBinding(verdict, snapshot, expectedRole, expectedCycle) {
  const errors = [];
  if (!verdict || typeof verdict !== 'object') {
    return { ok: false, errors: [{ code: 'missing_verdict', message: `${expectedRole} verdict is missing` }] };
  }
  if (verdict.role !== expectedRole) {
    errors.push({ code: 'verdict_role_mismatch', message: `expected ${expectedRole}, got ${verdict.role}` });
  }
  if (!VALID_VERDICT_DECISIONS.has(verdict.decision)) {
    errors.push({ code: 'invalid_verdict_decision', message: `${expectedRole} invalid decision ${verdict.decision}` });
  }
  if (verdict.snapshot_digest !== snapshot.snapshot_digest) {
    errors.push({ code: 'verdict_snapshot_mismatch', message: `${expectedRole} verdict targets a different snapshot` });
  }
  if (verdict.tree_digest !== snapshot.tree_digest) {
    errors.push({ code: 'verdict_tree_mismatch', message: `${expectedRole} verdict targets a different tree` });
  }
  const expectedBinding = canonicalJson(normalizeToolBinding(snapshot.tool_binding));
  const actualBinding = canonicalJson(normalizeToolBinding(verdict.tool_binding));
  if (actualBinding !== expectedBinding) {
    errors.push({ code: 'verdict_tool_binding_mismatch', message: `${expectedRole} tool/rule/analyzer binding mismatch` });
  }
  if (verdict.decisions_digest !== undefined && verdict.decisions_digest !== snapshot.assiette.decisions_digest) {
    errors.push({ code: 'verdict_decisions_digest_mismatch', message: `${expectedRole} decisions_digest mismatch` });
  }
  if (!normalizeString(verdict.rationale)) {
    errors.push({ code: 'verdict_missing_rationale', message: `${expectedRole} verdict must include a rationale` });
  }
  if (Number.isInteger(expectedCycle) && verdict.cycle !== undefined && verdict.cycle !== expectedCycle) {
    errors.push({ code: 'verdict_cycle_mismatch', message: `${expectedRole} verdict cycle mismatch` });
  }
  return { ok: errors.length === 0, errors };
}

export function evaluateReviewState(state, options = {}) {
  const errors = [];
  const warnings = [];
  const snapshot = state?.snapshot;
  const maxCycles = Number.isInteger(options.maxCycles ?? state?.max_cycles)
    ? (options.maxCycles ?? state.max_cycles)
    : DEFAULT_MAX_CYCLES;
  const cycle = Number.isInteger(state?.cycle) ? state.cycle : 1;

  const snapshotCheck = verifySnapshotDigest(snapshot);
  if (!snapshotCheck.ok) {
    return {
      schema_version: SCHEMA_VERSION,
      status: 'blocked',
      approved: false,
      real_approval: false,
      blocked: true,
      retroactive_certification_forbidden: false,
      cycle,
      max_cycles: maxCycles,
      errors: snapshotCheck.errors,
      warnings,
      advisory_specialists: [],
    };
  }

  let retroactiveForbidden = false;
  const wt = snapshot.write_tracking ?? { status: 'complete' };
  if (wt.status === 'lost_unproven' || wt.status === 'unknown') {
    retroactiveForbidden = true;
    errors.push({
      code: wt.status === 'lost_unproven' ? 'write_sequence_lost_unproven' : 'write_sequence_unknown',
      message: 'missing or unproven intermediate write version blocks review with no retroactive certification',
    });
  } else if (wt.status === 'replayed_proven' && !isHexSha256(wt.replay_proof_digest)) {
    retroactiveForbidden = true;
    errors.push({
      code: 'missing_replay_proof',
      message: 'replayed_proven sequence requires a valid SHA-256 replay_proof_digest',
    });
  }

  let staleSnapshot = false;
  if (state.current_snapshot) {
    const currentCheck = verifySnapshotDigest(state.current_snapshot);
    if (!currentCheck.ok) {
      errors.push(...currentCheck.errors);
    }
    const diff = compareAssiette(snapshot, state.current_snapshot);
    if (diff.invalidates_verdicts) {
      staleSnapshot = true;
      errors.push({
        code: 'stale_snapshot',
        message: `assiette changed (${diff.changed_fields.join(', ')}); both verdicts are invalidated`,
      });
    }
  }

  const independence = verifyIndependence(
    state.author,
    state.agent_a_verdict,
    state.agent_b_verdict,
    { requireDistinctModelFamilies: Boolean(options.requireDistinctModelFamilies ?? state.require_distinct_model_families) },
  );
  warnings.push(...independence.warnings);
  if (!independence.ok) {
    errors.push(...independence.errors);
  }

  const verdictACheck = verifyVerdictBinding(state.agent_a_verdict, snapshot, 'agent-a', cycle);
  const verdictBCheck = verifyVerdictBinding(state.agent_b_verdict, snapshot, 'agent-b', cycle);
  errors.push(...verdictACheck.errors, ...verdictBCheck.errors);

  const sealCheck = verifySeal(state.agent_b_blind_seal, snapshot, {
    expectedRole: 'agent-b',
    expectedPhase: 'blind_counter_analysis',
    expectedIdentity: normalizeString(state.agent_b_verdict?.identity_id),
    expectedSession: normalizeString(state.agent_b_verdict?.session_id),
  });
  if (!sealCheck.ok) {
    errors.push(...sealCheck.errors.map((err) => ({
      code: `agent_b_seal_${err.code}`,
      message: err.message,
    })));
  } else if (
    state.rationale_exposed_at
    && state.agent_b_blind_seal?.sealed_at
    && Date.parse(state.agent_b_blind_seal.sealed_at) > Date.parse(state.rationale_exposed_at)
  ) {
    errors.push({
      code: 'seal_after_exposure',
      message: 'agent-b blind analysis was sealed after rationale exposure',
    });
  }

  const sentinels = Array.isArray(options.sentinels ?? state.sentinels)
    ? (options.sentinels ?? state.sentinels)
    : [];
  if (state.agent_b_blind_bundle) {
    const blindLeak = detectLeak(state.agent_b_blind_bundle, {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
    });
    if (!blindLeak.ok) {
      errors.push(...blindLeak.leaks.map((leak) => ({
        code: `agent_b_blind_leak_${leak.kind}`,
        message: `${leak.path}: ${leak.detail}`,
      })));
    }
  }

  const advisorySpecialists = [];
  const rawSpecialists = Array.isArray(state.specialists) ? state.specialists : [];
  for (const sp of rawSpecialists) {
    const spRole = normalizeString(sp?.role);
    const spSealCheck = verifySeal(sp, snapshot);
    const spOutputCheck = verifySpecialistOutput(spRole, sp?.content, { sentinels });
    if (!spSealCheck.ok) {
      errors.push(...spSealCheck.errors.map((err) => ({
        code: `specialist_seal_${err.code}`,
        message: `${spRole || 'unknown'}: ${err.message}`,
      })));
    }
    if (!spOutputCheck.ok) {
      errors.push(...spOutputCheck.errors);
    }
    advisorySpecialists.push({
      role: spRole,
      voting: false,
      seal_ok: spSealCheck.ok,
      output_ok: spOutputCheck.ok,
      seal_digest: sp?.seal_digest ?? '',
    });
  }

  const proofCheck = validateTextProofs(snapshot.consumer_proofs);
  if (!proofCheck.ok) {
    errors.push(...proofCheck.errors);
  }

  const originA = normalizeString(state.agent_a_verdict?.verdict_origin) || 'live';
  const originB = normalizeString(state.agent_b_verdict?.verdict_origin) || 'live';
  const originSeal = normalizeString(state.agent_b_blind_seal?.verdict_origin) || 'live';
  const isTrial = originA !== 'live' || originB !== 'live' || originSeal !== 'live';
  if (isTrial) {
    warnings.push({
      code: 'trial_verdict_not_real_approval',
      message: 'trial or non-live verdict origin cannot produce a real approval',
    });
  }

  const decA = state.agent_a_verdict?.decision;
  const decB = state.agent_b_verdict?.decision;
  const rejected = decA === 'reject' || decA === 'changes_requested' || decB === 'reject' || decB === 'changes_requested';
  const incomplete = !decA || !decB || decA === 'abstain' || decA === 'unavailable' || decB === 'abstain' || decB === 'unavailable';
  const bothApprove = decA === 'approve' && decB === 'approve';

  let status = 'blocked';
  let approved = false;
  let realApproval = false;

  if (staleSnapshot) {
    status = 'stale_snapshot';
  } else if (errors.length > 0) {
    status = 'blocked';
  } else if (rejected) {
    status = cycle > maxCycles ? 'arbitration_required' : 'rework_required';
  } else if (incomplete) {
    status = 'incomplete';
  } else if (bothApprove && isTrial) {
    status = 'trial_only';
    approved = false;
    realApproval = false;
  } else if (bothApprove) {
    status = 'approved';
    approved = true;
    realApproval = true;
  }

  return {
    schema_version: SCHEMA_VERSION,
    snapshot_digest: snapshot.snapshot_digest,
    tree_digest: snapshot.tree_digest,
    status,
    approved,
    real_approval: realApproval,
    blocked: !approved,
    retroactive_certification_forbidden: retroactiveForbidden,
    cycle,
    max_cycles: maxCycles,
    independence: {
      ok: independence.ok,
      same_model_family: independence.same_model_family,
      model_family_check: independence.model_family_check,
    },
    verdicts: {
      agent_a: decA ?? 'missing',
      agent_b: decB ?? 'missing',
      origin_a: originA,
      origin_b: originB,
    },
    advisory_specialists: advisorySpecialists,
    errors,
    warnings,
  };
}

function hashFileContent(absPath) {
  const st = lstatSync(absPath);
  if (st.isSymbolicLink()) {
    return sha256Hex(`symlink:${execFileSync('readlink', [absPath], { encoding: 'utf8' })}`);
  }
  if (!st.isFile()) {
    return '';
  }
  return sha256Hex(readFileSync(absPath));
}

function fileModeOctal(absPath) {
  const st = statSync(absPath);
  return (st.mode & 0o777).toString(8);
}

export function snapshotFromWorktree(options) {
  const repoPath = resolve(options.repoPath);
  const baseRef = normalizeString(options.baseRef) || 'HEAD';
  const baseSha = execFileSync('git', ['-C', repoPath, 'rev-parse', baseRef], { encoding: 'utf8' }).trim();
  const headSha = execFileSync('git', ['-C', repoPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  const statusOutput = execFileSync(
    'git',
    ['-C', repoPath, 'status', '--porcelain=v1', '-z', '-uall'],
    { encoding: 'utf8' },
  );

  const tokens = statusOutput.split('\0').filter((t) => t.length > 0);
  const trackedModified = [];
  const staged = [];
  const untracked = [];
  const deleted = [];
  const renamed = [];
  const files = [];
  const seenFileKeys = new Set();

  const recordFile = (relPath, changeKind, oldPath) => {
    const absPath = resolve(repoPath, relPath);
    const exists = existsSync(absPath);
    const blobSha = exists ? hashFileContent(absPath) : '';
    const mode = exists ? fileModeOctal(absPath) : '0';
    const key = `${relPath}:${changeKind}:${oldPath ?? ''}`;
    if (!seenFileKeys.has(key)) {
      seenFileKeys.add(key);
      const entry = { path: relPath, change_kind: changeKind, mode, sha256: blobSha };
      if (oldPath) entry.old_path = oldPath;
      files.push(entry);
    }
    return { blobSha, mode, exists };
  };

  if (headSha !== baseSha) {
    const diffOutput = execFileSync(
      'git',
      ['-C', repoPath, 'diff', '--name-status', '-M', '-z', baseSha, headSha],
      { encoding: 'utf8' },
    );
    const diffTokens = diffOutput.split('\0').filter((t) => t.length > 0);
    let d = 0;
    while (d < diffTokens.length) {
      const code = diffTokens[d];
      d += 1;
      if (code.startsWith('R') || code.startsWith('C')) {
        const oldPath = diffTokens[d] ?? '';
        const newPath = diffTokens[d + 1] ?? '';
        d += 2;
        const info = recordFile(newPath, 'committed_renamed', oldPath);
        renamed.push({ old_path: oldPath, path: newPath, status: code, mode: info.mode, blob_sha256: info.blobSha });
      } else if (code === 'D') {
        const delPath = diffTokens[d] ?? '';
        d += 1;
        recordFile(delPath, 'committed_deleted');
        deleted.push({ path: delPath, status: 'CD' });
      } else {
        const modPath = diffTokens[d] ?? '';
        d += 1;
        const info = recordFile(modPath, code === 'A' ? 'committed_added' : 'committed_modified');
        trackedModified.push({ path: modPath, status: `C${code}`, mode: info.mode, blob_sha256: info.blobSha });
      }
    }
  }

  let i = 0;
  while (i < tokens.length) {
    const entry = tokens[i];
    i += 1;
    const x = entry[0];
    const y = entry[1];
    const relPath = entry.slice(3);

    if (x === '?' && y === '?') {
      const info = recordFile(relPath, 'untracked');
      untracked.push({ path: relPath, mode: info.mode, blob_sha256: info.blobSha });
      continue;
    }

    if (x === 'R' || y === 'R') {
      const oldPath = tokens[i] ?? '';
      i += 1;
      const info = recordFile(relPath, 'renamed', oldPath);
      renamed.push({ old_path: oldPath, path: relPath, status: `${x}${y}`, mode: info.mode, blob_sha256: info.blobSha });
      if (x === 'R') {
        staged.push({ old_path: oldPath, path: relPath, status: x, mode: info.mode, blob_sha256: info.blobSha });
      }
      continue;
    }

    if (x === 'D' || y === 'D') {
      recordFile(relPath, 'deleted');
      deleted.push({ path: relPath, status: `${x}${y}` });
      if (x === 'D') {
        staged.push({ path: relPath, status: x, mode: '0', blob_sha256: '' });
      }
      continue;
    }

    if (x !== ' ') {
      const info = recordFile(relPath, x === 'A' ? 'added' : 'modified');
      staged.push({ path: relPath, status: x, mode: info.mode, blob_sha256: info.blobSha });
    }
    if (y !== ' ') {
      const info = recordFile(relPath, 'modified');
      trackedModified.push({ path: relPath, status: y, mode: info.mode, blob_sha256: info.blobSha });
    }
  }

  return createSnapshot({
    base_sha: baseSha,
    repo_state: {
      tracked_modified: trackedModified,
      staged,
      untracked,
      deleted,
      renamed,
      generated: Array.isArray(options.generated) ? options.generated : [],
    },
    files,
    decisions: options.decisions ?? [],
    rules: options.rules ?? {},
    tool_binding: options.tool_binding ?? {},
    write_tracking: options.write_tracking ?? { status: 'complete', sequence_count: files.length },
    problem_statement: options.problem_statement ?? '',
    old_code_entries: options.old_code_entries ?? [],
    new_code_entries: options.new_code_entries ?? [],
    parameters: options.parameters ?? [],
    resources: options.resources ?? [],
    tests: options.tests ?? [],
    contracts: options.contracts ?? [],
    dependencies: options.dependencies ?? [],
    manifest: options.manifest ?? {},
    consumer_proofs: options.consumer_proofs ?? [],
    author_egm_inventory: options.author_egm_inventory ?? null,
    issue_pr_context: options.issue_pr_context ?? null,
  });
}
