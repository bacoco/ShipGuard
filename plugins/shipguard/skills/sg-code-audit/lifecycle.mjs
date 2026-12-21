// Pure finding lifecycle helper preserving continuity across scoped runs (#269).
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

/**
 * Compare current audited bugs against a previous completed audit-results object.
 * Backward compatible with legacy reports that have no not_rechecked_items or cause_id.
 */
export function computeLifecycle({ currentBugs, previousRun = null, scope = { mode: 'full' } } = {}) {
  if (!Array.isArray(currentBugs)) {
    throw new TypeError('currentBugs must be an array');
  }
  const safeCurrent = currentBugs;
  if (!previousRun || typeof previousRun !== 'object' || !Array.isArray(previousRun.bugs)) {
    return {
      bugs: safeCurrent.map(b => ({ ...b, lifecycle: 'new', worsened: false })),
      fixed_since_last_run: [],
      not_rechecked_items: [],
      summary: { new: safeCurrent.length, persistent: 0, fixed: 0, worsened: 0, not_rechecked: 0, compared_to: null, baseline_status: 'missing' },
    };
  }
  const prevRepo = previousRun.repo_id ?? previousRun.repo ?? null;
  const currRepo = scope?.repo_id ?? scope?.repo ?? null;
  if (prevRepo && currRepo && prevRepo !== currRepo) {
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

  // Use unique internal slot keys when identical keys occur twice so unreviewed entries are not dropped.
  const prevSlots = priorItems.map((item, idx) => ({ key: findingKey(item), item, idx }));
  const matchedSlots = new Set();
  let newCount = 0;
  let persistentCount = 0;
  let worsenedCount = 0;

  const tagged = safeCurrent.map(bug => {
    const k = findingKey(bug);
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
      fixed.push({
        file: prev.file,
        title: prev.title,
        severity: prev.severity,
        ...(prev.cause_id ? { cause_id: prev.cause_id } : {}),
      });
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
