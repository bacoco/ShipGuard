// Pure finding lifecycle helper preserving continuity across scoped runs (#269).
const SEV_RANK = { low: 1, medium: 2, high: 3, critical: 4 };

export function normalizeTitle(title) {
  return String(title || '').toLowerCase().trim().replace(/\s+/g, ' ');
}

export function findingBaseKey(bug) {
  return `${String(bug?.file || '').trim()}::${normalizeTitle(bug?.title)}`;
}

// Use a secondary discriminant only when present so distinct causes with the same title
// in one file stay separate without breaking legacy (file::title) keys.
export function findingKey(bug, disambiguate = false) {
  const base = findingBaseKey(bug);
  if (!disambiguate) return base;
  const extra = bug?.cause_id || bug?.symbol || bug?.subcategory || bug?.fingerprint || '';
  return extra ? `${base}::${String(extra).toLowerCase().trim()}` : base;
}

function isComparable(bug, scope) {
  if (!scope || scope.mode === 'full') {
    if (!scope?.focus_path) return true;
    return String(bug?.file || '').startsWith(String(scope.focus_path));
  }
  if (scope.mode === 'diff') {
    const files = new Set(Array.isArray(scope.files) ? scope.files : []);
    return files.has(bug?.file);
  }
  if (scope.focus_path) return String(bug?.file || '').startsWith(String(scope.focus_path));
  return false;
}

function hasDuplicateBaseKeys(list) {
  const counts = new Map();
  for (const b of list) {
    const k = findingBaseKey(b);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k));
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
  const prevFields = normalizeFields(prev?.sensitive_fields);
  const currFields = normalizeFields(curr?.sensitive_fields);
  const added = [...currFields].filter(f => !prevFields.has(f));
  if (added.length > 0 && prevFields.size > 0) {
    return { worsened: true, reason: `added sensitive field(s): ${added.join(', ')}` };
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

/**
 * Compare current audited bugs against a previous completed audit-results object.
 * Backward compatible with legacy reports that have no not_rechecked_items or cause_id.
 */
export function computeLifecycle({ currentBugs = [], previousRun = null, scope = { mode: 'full' } } = {}) {
  const safeCurrent = Array.isArray(currentBugs) ? currentBugs : [];
  if (!previousRun || typeof previousRun !== 'object' || !Array.isArray(previousRun.bugs)) {
    return {
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: [],
      summary: { new: safeCurrent.length, persistent: 0, fixed: 0, worsened: 0, not_rechecked: 0, compared_to: null, baseline_status: 'missing' },
    };
  }
  if (previousRun.repo_id && scope?.repo_id && previousRun.repo_id !== scope.repo_id) {
    return {
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: [],
      summary: { new: safeCurrent.length, persistent: 0, fixed: 0, worsened: 0, not_rechecked: 0, compared_to: null, baseline_status: 'foreign_history' },
    };
  }
  if (previousRun.incomplete === true) {
    return {
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: [],
      summary: { new: safeCurrent.length, persistent: 0, fixed: 0, worsened: 0, not_rechecked: 0, compared_to: null, baseline_status: 'partial' },
    };
  }

  // Carry forward previously tracked not_rechecked_items alongside previous active bugs
  // so an unreviewed finding in A survives completed runs on B and C.
  const priorItems = [
    ...previousRun.bugs.map(b => ({ ...b, origin: provenanceOf(b, previousRun) })),
    ...(Array.isArray(previousRun.not_rechecked_items) ? previousRun.not_rechecked_items : []),
  ];

  const dupBases = new Set([
    ...hasDuplicateBaseKeys(safeCurrent),
    ...hasDuplicateBaseKeys(priorItems),
  ]);
  const keyOf = b => findingKey(b, dupBases.has(findingBaseKey(b)));

  const prevByKey = new Map();
  for (const p of priorItems) {
    const k = keyOf(p);
    if (!prevByKey.has(k)) prevByKey.set(k, p);
  }

  const matchedKeys = new Set();
  let newCount = 0;
  let persistentCount = 0;
  let worsenedCount = 0;

  const tagged = safeCurrent.map(bug => {
    const k = keyOf(bug);
    const prev = prevByKey.get(k);
    if (prev && !matchedKeys.has(k)) {
      matchedKeys.add(k);
      persistentCount++;
      const w = detectWorsening(bug, prev);
      if (w.worsened) worsenedCount++;
      return {
        ...bug,
        lifecycle: 'persistent',
        origin: prev.origin,
        worsened: w.worsened,
        ...(w.reason ? { worsening_reason: w.reason } : {}),
      };
    }
    newCount++;
    return { ...bug, lifecycle: 'new', worsened: false };
  });

  const fixed = [];
  const notRecheckedItems = [];
  for (const [k, prev] of prevByKey.entries()) {
    if (matchedKeys.has(k)) continue;
    if (isComparable(prev, scope)) {
      fixed.push({ file: prev.file, title: prev.title, severity: prev.severity, ...(prev.cause_id ? { cause_id: prev.cause_id } : {}) });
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
