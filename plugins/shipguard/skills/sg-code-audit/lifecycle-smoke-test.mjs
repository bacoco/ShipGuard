#!/usr/bin/env node
import assert from 'node:assert/strict';
import { computeLifecycle } from './lifecycle.mjs';

// 1. Lines move, same cause -> single persistent finding (no false new/fixed).
const r1 = computeLifecycle({
  currentBugs: [{ file: 'app.js', line: 42, title: 'Missing   Auth Check', severity: 'high' }],
  previousRun: {
    run_id: 'r0',
    timestamp: '2026-12-01T00:00:00Z',
    bugs: [{ file: 'app.js', line: 12, title: 'missing auth check', severity: 'high' }],
  },
  scope: { mode: 'diff', files: ['app.js'] },
});
assert.equal(r1.summary.new, 0);
assert.equal(r1.summary.persistent, 1);
assert.equal(r1.summary.fixed, 0);
assert.equal(r1.summary.worsened, 0);
assert.equal(r1.bugs[0].lifecycle, 'persistent');

// 2. Same finding adds a sensitive field (same severity) -> visible worsening.
const r2 = computeLifecycle({
  currentBugs: [{ file: 'log.js', title: 'PII logged', severity: 'medium', sensitive_fields: ['email', 'ssn'] }],
  previousRun: {
    run_id: 'r1',
    timestamp: '2026-12-02T00:00:00Z',
    bugs: [{ file: 'log.js', title: 'PII logged', severity: 'medium', sensitive_fields: ['email'] }],
  },
  scope: { mode: 'diff', files: ['log.js'] },
});
assert.equal(r2.summary.persistent, 1);
assert.equal(r2.summary.worsened, 1);
assert.equal(r2.bugs[0].worsened, true);
assert.match(r2.bugs[0].worsening_reason, /ssn/);

// 3. A has finding -> completed diff on B -> completed diff on C -> re-review A.
// The finding in A must survive B and C and stay persistent (never new or fixed).
const runA = {
  run_id: 'run-a',
  base_sha: 'a'.repeat(40),
  timestamp: '2026-12-01T00:00:00Z',
  bugs: [{ file: 'a.js', title: 'Leak', severity: 'high' }],
};
const runB = computeLifecycle({
  currentBugs: [{ file: 'b.js', title: 'Timeout', severity: 'low' }],
  previousRun: runA,
  scope: { mode: 'diff', files: ['b.js'] },
});
assert.equal(runB.summary.fixed, 0);
assert.equal(runB.summary.not_rechecked, 1);
assert.equal(runB.not_rechecked_items[0].file, 'a.js');
assert.equal(runB.not_rechecked_items[0].origin.run_id, 'run-a');

const runC = computeLifecycle({
  currentBugs: [],
  previousRun: { run_id: 'run-b', timestamp: '2026-12-02T00:00:00Z', bugs: runB.bugs, not_rechecked_items: runB.not_rechecked_items },
  scope: { mode: 'diff', files: ['c.js'] },
});
assert.equal(runC.summary.fixed, 0);
assert.equal(runC.summary.not_rechecked, 2); // a.js and b.js preserved

const runA2 = computeLifecycle({
  currentBugs: [{ file: 'a.js', title: 'Leak', severity: 'high' }],
  previousRun: { run_id: 'run-c', timestamp: '2026-12-03T00:00:00Z', bugs: runC.bugs, not_rechecked_items: runC.not_rechecked_items },
  scope: { mode: 'diff', files: ['a.js'] },
});
assert.equal(runA2.summary.new, 0);
assert.equal(runA2.summary.persistent, 1);
assert.equal(runA2.summary.fixed, 0);
assert.equal(runA2.bugs[0].origin.run_id, 'run-a');
assert.equal(runA2.summary.not_rechecked, 1); // b.js still unreviewed

// 4. Two distinct causes share a title in one file; fixing one marks only that one fixed.
const r4 = computeLifecycle({
  currentBugs: [{ file: 'db.js', title: 'Unbounded query', severity: 'medium', cause_id: 'list-users' }],
  previousRun: {
    run_id: 'r3',
    timestamp: '2026-12-04T00:00:00Z',
    bugs: [
      { file: 'db.js', title: 'Unbounded query', severity: 'medium', cause_id: 'list-users' },
      { file: 'db.js', title: 'Unbounded query', severity: 'medium', cause_id: 'list-logs' },
    ],
  },
  scope: { mode: 'diff', files: ['db.js'] },
});
assert.equal(r4.summary.persistent, 1);
assert.equal(r4.summary.fixed, 1);
assert.equal(r4.fixed_since_last_run[0].cause_id, 'list-logs');

// 5. Missing, foreign-history, or partial baseline still succeeds and reports its limitation.
const rMissing = computeLifecycle({ currentBugs: [{ file: 'x.js', title: 'Bug', severity: 'low' }], previousRun: null });
assert.equal(rMissing.summary.baseline_status, 'missing');
assert.equal(rMissing.bugs[0].lifecycle, 'new');

const rForeign = computeLifecycle({
  currentBugs: [{ file: 'x.js', title: 'Bug', severity: 'low' }],
  previousRun: { repo_id: 'other', bugs: [{ file: 'x.js', title: 'Bug', severity: 'low' }] },
  scope: { mode: 'full', repo_id: 'shipguard' },
});
assert.equal(rForeign.summary.baseline_status, 'foreign_history');
assert.equal(rForeign.bugs[0].lifecycle, 'new');

const rPartial = computeLifecycle({
  currentBugs: [{ file: 'x.js', title: 'Bug', severity: 'low' }],
  previousRun: { incomplete: true, bugs: [{ file: 'y.js', title: 'Old', severity: 'high' }] },
  scope: { mode: 'full' },
});
assert.equal(rPartial.summary.baseline_status, 'partial');
assert.equal(rPartial.summary.fixed, 0);

// 6. Legacy report without not_rechecked_items or cause_id stays readable.
const rLegacy = computeLifecycle({
  currentBugs: [{ file: 'z.js', title: 'Legacy bug', severity: 'critical' }],
  previousRun: { timestamp: '2026-10-01T00:00:00Z', bugs: [{ file: 'z.js', title: 'Legacy bug', severity: 'high' }] },
  scope: { mode: 'diff', files: ['z.js'] },
});
assert.equal(rLegacy.summary.persistent, 1);
assert.equal(rLegacy.summary.worsened, 1);
assert.match(rLegacy.bugs[0].worsening_reason, /high -> critical/);

console.log('lifecycle smoke: ok');
