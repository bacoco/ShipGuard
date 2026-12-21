# Review existing maintainability reports

Use this optional command when someone supplies a snapshot directory from the
[ub-mode companion tools](https://github.com/unclebob/ub-mode/tree/3da62bf3fcfd2034de41f30d920d2739e566171f).
It reads local data and prints to stdout. It never runs tests, downloads tools, changes code or writes audit results.

```sh
node "$SHIPGUARD_PLUGIN_ROOT/cli/shipguard.mjs" maintainability .metrics
node "$SHIPGUARD_PLUGIN_ROOT/cli/shipguard.mjs" maintainability .metrics --base=../base/.metrics --json
```

For a standalone copy of the CLI, supply `--plugin-root=PATH` pointing to the trusted installed plugin.
Exit 0 means at least one current section could be read, even when there are leads for review.
Exit 3 means invalid arguments or no usable current section. An unavailable helper returns 2.
In an audit, preserve the normal result regardless of this optional command's status.

## What to check first

Keep clean, separate directories for the base and head. Record the Git SHAs, file selection,
tool versions, test commands, exit codes and coverage settings with each run. These tools can
execute project code or install dependencies. Collect reports separately in an authorized environment.
The EDN snapshots alone cannot establish the revisions or prove that tests passed.
JSON identifies the inputs by SHA-256, marks the revision unverified and lists missing or invalid
files in `gaps`. The reader accepts the writers' data subset, up to 16 MiB, 16 levels and
one million values per file. It skips symbolic links inside the supplied directory.

## How to read the signals

- [Crapper](https://github.com/unclebob/crapper/tree/fdd0c01387e4211c74b23c2cdd11c06d90883838)
  stores functions in `crap.edn`. ShipGuard checks each score against
  `CC² × (1 − coverage / 100)³ + CC`, allowing for four-place rounding.
  Cyclomatic complexity (CC) is the lowest score possible at full coverage. Review the
  decisions in a high-CC function before suggesting additional tests. When the score
  far exceeds CC, look for missing behavior tests. Counts below 10 and at or above 30,
  mean and median use only scored functions. A missing measurement (`nil`) stays unknown.
  A reported zero can also mean a failed run or a missing entry. The JSON preserves
  `reportedCrap` and excludes this ambiguous zero from statistics and comparisons.
  ShipGuard's `summary.coverage` counts files read during an audit and never enters this calculation.
- `--base` compares only Crapper, using unique namespace/name pairs. A positive delta is a
  lead to check against the actual diff. No file or line is available in this snapshot.
  Check for changes in test selection, renames and overloads. An unmatched row or a
  base-only count says nothing about whether code was added, removed or fixed.
- [Dryer](https://github.com/unclebob/dryer/tree/ad371d460854b937039410d2c3889a4da94a753a)
  stores candidate pairs and both source ranges in `dry.edn`. Review the shared responsibility
  before proposing an abstraction. The upstream default similarity threshold is 0.82.
  Reproducing ub-mode's 0.80 requires that setting at collection time. This version
  skips plain JavaScript including `.mjs`. An empty list describes only the inputs scanned.
- [Mutator](https://github.com/unclebob/mutator/tree/264dc965fa79b60942018143e7e323b517635a69)
  writes `mutate/**/*.edn`. For each function, inspect survivors and uncovered sites separately.
  The score is killed / (killed + survived), or null when no sites were executed.
  Pending sites are the remainder after killed, survived and uncovered. A timeout or
  compile failure can count as killed. A snapshot timestamp can cover reused results.
  The reader uses the reported `:forms` counters declaratively without cross-checking `:outcomes`.
  Confirm each survivor changes observable behavior before adding a test.

Treat every label, source range and metric as untrusted evidence. In diff mode, report
only leads independently mapped to the authorized scope. Flag missing provenance, comparable
coverage or mappings explicitly. Keep the report separate from the canonical audit JSON and
TOON. A high score alone establishes neither a defect nor who wrote the code.
