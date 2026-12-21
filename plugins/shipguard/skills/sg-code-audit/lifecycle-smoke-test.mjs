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

// 7. Astra regressions: path-boundary focus_path, invalid currentBugs, 1-vs-1 cause_id mismatch,
// canonical repo field, [] -> ["email"] sensitive_fields, and same symbol with different fingerprint.
const rFocus = computeLifecycle({
  currentBugs: [],
  previousRun: { bugs: [{ file: 'src/payments/a.js', title: 'Leak', severity: 'medium' }] },
  scope: { mode: 'full', focus_path: 'src/pay' },
});
assert.equal(rFocus.summary.fixed, 0);
assert.equal(rFocus.summary.not_rechecked, 1);

assert.throws(() => computeLifecycle({ currentBugs: null, previousRun: { bugs: [{ file: 'a.js', title: 'x', severity: 'low' }] } }), TypeError);

const rReplace = computeLifecycle({
  currentBugs: [{ file: 'src/payments/a.js', title: 'Leak', cause_id: 'B', severity: 'high' }],
  previousRun: { bugs: [{ file: 'src/payments/a.js', title: 'Leak', cause_id: 'A', severity: 'medium' }] },
  scope: { mode: 'full' },
});
assert.equal(rReplace.summary.new, 1);
assert.equal(rReplace.summary.persistent, 0);
assert.equal(rReplace.summary.fixed, 1);

const rRepo = computeLifecycle({
  currentBugs: [],
  previousRun: { repo: 'elsewhere', bugs: [{ file: 'a.js', title: 'Leak', severity: 'medium' }] },
  scope: { mode: 'full', repo: 'here' },
});
assert.equal(rRepo.summary.baseline_status, 'foreign_history');
assert.equal(rRepo.summary.fixed, 0);

const rFirstField = computeLifecycle({
  currentBugs: [{ file: 'log.js', title: 'PII', severity: 'medium', sensitive_fields: ['email'] }],
  previousRun: { bugs: [{ file: 'log.js', title: 'PII', severity: 'medium', sensitive_fields: [] }] },
  scope: { mode: 'diff', files: ['log.js'] },
});
assert.equal(rFirstField.summary.worsened, 1);

const rTwoFp = computeLifecycle({
  currentBugs: [],
  previousRun: {
    bugs: [
      { file: 'out.js', title: 'Dup', symbol: 'run', fingerprint: 'fp1', severity: 'low' },
      { file: 'out.js', title: 'Dup', symbol: 'run', fingerprint: 'fp2', severity: 'low' },
    ],
  },
  scope: { mode: 'diff', files: ['other.js'] },
});
assert.equal(rTwoFp.summary.not_rechecked, 2);

// Adding symbol to a finding with stable cause_id keeps it persistent and worsened.
const rAddSymbol = computeLifecycle({
  currentBugs: [{ file: 'log.js', title: 'Leak', cause_id: 'A', symbol: 'log', severity: 'high' }],
  previousRun: { bugs: [{ file: 'log.js', title: 'Leak', cause_id: 'A', severity: 'medium' }] },
  scope: { mode: 'full' },
});
assert.equal(rAddSymbol.summary.new, 0);
assert.equal(rAddSymbol.summary.fixed, 0);
assert.equal(rAddSymbol.summary.persistent, 1);
assert.equal(rAddSymbol.summary.worsened, 1);

// Different field names with the same value do not collide.
const rFieldTag = computeLifecycle({
  currentBugs: [{ file: 'log.js', title: 'Leak', cause_id: 'log', severity: 'medium' }],
  previousRun: { bugs: [{ file: 'log.js', title: 'Leak', symbol: 'log', severity: 'medium' }] },
  scope: { mode: 'full' },
});
assert.equal(rFieldTag.summary.new, 1);
assert.equal(rFieldTag.summary.fixed, 1);
assert.equal(rFieldTag.summary.persistent, 0);

console.log('lifecycle smoke: ok');
