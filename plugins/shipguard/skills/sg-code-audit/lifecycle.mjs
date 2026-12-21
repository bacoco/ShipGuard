#!/usr/bin/env node
// Pure finding lifecycle helper + optional read-only CLI preserving continuity across scoped runs (#269).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const SEV_RANK = { low: 1, medium: 2, high: 3, critical: 4 };

export function normalizeTitle(title) {
  return String(title || '').toLowerCase().trim().replace(/\s+/g, ' ');
}

function normalizePath(path) {
  return String(path || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').trim();
}

export function findingBaseKey(bug) {
  return `${normalizePath(bug?.file)}::${normalizeTitle(bug?.title)}`;
}

// Prefer a stable cause_id when present; otherwise tag each fallback field with its name
// so adding a symbol to an existing cause_id never splits it, and cause_id="log" != symbol="log".
export function findingKey(bug) {
  const base = findingBaseKey(bug);
  if (bug?.cause_id != null && String(bug.cause_id).trim() !== '') {
    return `${base}::cause_id=${String(bug.cause_id).toLowerCase().trim()}`;
  }
  const parts = [];
  for (const field of ['symbol', 'subcategory', 'fingerprint']) {
    if (bug?.[field] != null && String(bug[field]).trim() !== '') {
      parts.push(`${field}=${String(bug[field]).toLowerCase().trim()}`);
    }
  }
  return parts.length ? `${base}::${parts.join('|')}` : base;
}

function isUnderFocus(file, focusPath) {
  const normFile = normalizePath(file);
  const normFocus = normalizePath(focusPath);
  if (!normFocus) return true;
  return normFile === normFocus || normFile.startsWith(normFocus + '/');
}

function isComparable(bug, scope) {
  if (!scope || scope.mode === 'full') {
    return scope?.focus_path ? isUnderFocus(bug?.file, scope.focus_path) : true;
  }
  if (scope.mode === 'diff') {
    const files = new Set((Array.isArray(scope.files) ? scope.files : []).map(normalizePath));
    return files.has(normalizePath(bug?.file));
  }
  if (scope.focus_path) return isUnderFocus(bug?.file, scope.focus_path);
  return false;
}

function normalizeFields(list) {
  return new Set((Array.isArray(list) ? list : []).map(v => String(v).trim()).filter(Boolean));
}

function detectWorsening(curr, prev) {
  const prevRank = SEV_RANK[String(prev?.severity || '').toLowerCase()] || 0;
  const currRank = SEV_RANK[String(curr?.severity || '').toLowerCase()] || 0;
  if (currRank > prevRank && prevRank > 0) {
    return { worsened: true, reason: `severity increased (${prev.severity} -> ${curr.severity})` };
  }
  if (Array.isArray(prev?.sensitive_fields) && Array.isArray(curr?.sensitive_fields)) {
    const prevFields = normalizeFields(prev.sensitive_fields);
    const currFields = normalizeFields(curr.sensitive_fields);
    const added = [...currFields].filter(f => !prevFields.has(f));
    if (added.length > 0) {
      return { worsened: true, reason: `added sensitive field(s): ${added.join(', ')}` };
    }
  }
  return { worsened: false, reason: null };
}

function provenanceOf(bug, previousRun) {
  return bug?.origin || {
    run_id: previousRun?.run_id || null,
    base_sha: previousRun?.base_sha || null,
    timestamp: previousRun?.timestamp || null,
  };
}

function hasDiscriminant(bug) {
  return ['cause_id', 'symbol', 'subcategory', 'fingerprint']
    .some(field => bug?.[field] != null && String(bug[field]).trim() !== '');
}

function fixedEntry(prev, extra = {}) {
  const entry = {
    file: prev.file,
    title: prev.title,
    severity: prev.severity,
    origin: prev.origin || null,
  };
  for (const field of ['cause_id', 'symbol', 'subcategory', 'fingerprint', 'proof_ref']) {
    if (prev[field] != null && prev[field] !== '') entry[field] = prev[field];
  }
  return { ...entry, ...extra };
}

/**
 * Compare current audited bugs against a previous completed audit-results object.
 * Backward compatible with legacy reports that have no not_rechecked_items or cause_id.
 */
export function computeLifecycle({ currentBugs, previousRun = null, scope = { mode: 'full' } } = {}) {
  if (!Array.isArray(currentBugs)) {
    throw new TypeError('currentBugs must be an array');
  }
  const safeCurrent = currentBugs;
  const currentIncomplete = scope?.incomplete === true ? { incomplete: true } : {};
  if (!previousRun || typeof previousRun !== 'object' || !Array.isArray(previousRun.bugs)) {
    return {
      ...currentIncomplete,
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: [],
      summary: { new: safeCurrent.length, persistent: 0, fixed: 0, worsened: 0, not_rechecked: 0, compared_to: null, baseline_status: 'missing' },
    };
  }
  if (scope?.ancestor_ok === 'unavailable') {
    return {
      ...currentIncomplete,
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: [],
      summary: { new: safeCurrent.length, persistent: 0, fixed: 0, worsened: 0, not_rechecked: 0, compared_to: null, baseline_status: 'git_unavailable' },
    };
  }
  const prevRepo = previousRun.repo_id ?? previousRun.repo ?? null;
  const currRepo = scope?.repo_id ?? scope?.repo ?? null;
  if ((prevRepo && currRepo && prevRepo !== currRepo) || scope?.ancestor_ok === false) {
    return {
      ...currentIncomplete,
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: [],
      summary: { new: safeCurrent.length, persistent: 0, fixed: 0, worsened: 0, not_rechecked: 0, compared_to: null, baseline_status: 'foreign_history' },
    };
  }
  if (previousRun.incomplete === true) {
    return {
      ...currentIncomplete,
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: [],
      summary: { new: safeCurrent.length, persistent: 0, fixed: 0, worsened: 0, not_rechecked: 0, compared_to: null, baseline_status: 'partial' },
    };
  }

  const priorItems = [
    ...previousRun.bugs.map(b => ({ ...b, origin: provenanceOf(b, previousRun) })),
    ...(Array.isArray(previousRun.not_rechecked_items) ? previousRun.not_rechecked_items : []),
  ];

  // If the current run itself is partial, preserve prior items without claiming fixes.
  if (scope?.incomplete === true) {
    return {
      incomplete: true,
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: priorItems,
      summary: {
        new: safeCurrent.length,
        persistent: 0,
        fixed: 0,
        worsened: 0,
        not_rechecked: priorItems.length,
        compared_to: previousRun.timestamp || null,
        baseline_status: 'partial_current',
      },
    };
  }

  // Flag ambiguous matches when multiple prior items share a bare (file, title) key.
  const prevSlots = priorItems.map((item, idx) => ({ key: findingKey(item), item, idx }));
  const matchedSlots = new Set();
  let newCount = 0;
  let persistentCount = 0;
  let worsenedCount = 0;

  const isAmbiguous = (bug, key) => {
    const matches = prevSlots.filter(s => s.key === key).length;
    return !hasDiscriminant(bug) && matches > 1;
  };

  const tagged = safeCurrent.map(bug => {
    const k = findingKey(bug);
    const ambiguous = isAmbiguous(bug, k);
    const slot = prevSlots.find(s => !matchedSlots.has(s.idx) && s.key === k);
    if (slot) {
      matchedSlots.add(slot.idx);
      persistentCount++;
      const w = detectWorsening(bug, slot.item);
      if (w.worsened) worsenedCount++;
      return {
        ...bug,
        lifecycle: 'persistent',
        origin: slot.item.origin,
        worsened: w.worsened,
        ...(ambiguous ? { ambiguous_match: true } : {}),
        ...(w.reason ? { worsening_reason: w.reason } : {}),
      };
    }
    newCount++;
    return { ...bug, lifecycle: 'new', worsened: false };
  });

  const fixed = [];
  const notRecheckedItems = [];
  for (const slot of prevSlots) {
    if (matchedSlots.has(slot.idx)) continue;
    const prev = slot.item;
    if (isComparable(prev, scope)) {
      const ambiguous = isAmbiguous(prev, slot.key);
      const proof = scope?.proof_ref ? { proof_ref: scope.proof_ref } : {};
      fixed.push(fixedEntry(prev, { ...(ambiguous ? { ambiguous_match: true } : {}), ...proof }));
    } else {
      notRecheckedItems.push({ ...prev });
    }
  }

  return {
    bugs: tagged,
    fixed_since_last_run: fixed,
    not_rechecked_items: notRecheckedItems,
    summary: {
      new: newCount,
      persistent: persistentCount,
      fixed: fixed.length,
      worsened: worsenedCount,
      not_rechecked: notRecheckedItems.length,
      compared_to: previousRun.timestamp || null,
      baseline_status: 'compared',
    },
  };
}

function checkAncestor(repoRoot, baseSha) {
  if (!repoRoot || !baseSha || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(String(baseSha))) return undefined;
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']) {
    delete env[k];
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  const head = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', 'HEAD^{commit}'], { env, encoding: 'utf8' });
  if (head.error || head.status !== 0) return undefined;
  const obj = spawnSync('git', ['-C', repoRoot, 'cat-file', '-e', `${baseSha}^{commit}`], { env, encoding: 'utf8' });
  if (obj.error || obj.status === null) return undefined;
  if (obj.status !== 0) return false;
  const r = spawnSync('git', ['-C', repoRoot, 'merge-base', '--is-ancestor', baseSha, 'HEAD'], { env, encoding: 'utf8' });
  if (r.error || r.status === null) return undefined;
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  return undefined;
}

function readJsonArg(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid ${label} JSON (${path}): ${error.message}`);
  }
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      current: { type: 'string' },
      previous: { type: 'string' },
      scope: { type: 'string' },
      'repo-root': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help || !values.current) {
    console.log('Usage: node lifecycle.mjs --current FILE [--previous FILE] [--scope FILE] [--repo-root DIR]');
    return values.help ? 0 : 2;
  }
  const currentDoc = readJsonArg(values.current, 'current');
  const currentBugs = Array.isArray(currentDoc) ? currentDoc : currentDoc?.bugs;
  const previousRun = values.previous ? readJsonArg(values.previous, 'previous') : null;
  const scope = values.scope ? readJsonArg(values.scope, 'scope') : { mode: 'full' };
  if (values['repo-root'] && previousRun && typeof previousRun === 'object') {
    const ancestorOk = previousRun.base_sha
      ? checkAncestor(values['repo-root'], previousRun.base_sha)
      : undefined;
    scope.ancestor_ok = ancestorOk === undefined ? 'unavailable' : ancestorOk;
  }
  const result = computeLifecycle({ currentBugs, previousRun, scope });
  console.log(JSON.stringify(result, null, 2));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`lifecycle: ${error.message}`);
    process.exitCode = 2;
  }
}
