# Maintainability command evidence

The request was to assess the [ub-mode approach](https://github.com/unclebob/ub-mode/tree/3da62bf3fcfd2034de41f30d920d2739e566171f)
for ShipGuard and supply code in a PR. The comparison uses Linux, Node 24.24.0 and
a Bash pseudoterminal captured with an ANSI terminal emulator. All times are UTC.
[Code changes](https://github.com/bacoco/ShipGuard/compare/9227ccee5a081e2f119be64959a84af9542e9aa7...bb4fd53a0562977c565b81fdaa0757c665249b6b).

## Same input before and after

Run the command below at each revision with the candidate's
[metrics fixture](../../../../plugins/shipguard/skills/sg-code-audit/fixtures/metrics)
copied to `../metrics`. The inputs are synthetic and use the three upstream EDN writers.
The case with CC 93 and coverage 97.2% reproduces the numbers in the referenced example.
The ordinary function stays at 2. No project files or audit results should change.


[Terminal before](screenshots/before.png)

```text
[2026-12-13 09:36:41 UTC | exit 0] $ node plugins/shipguard/cli/shipguard.mjs maintainability ../metrics/head --base=../metrics/base
Unknown subcommand "maintainability". Run with --help.
[2026-12-13 09:36:41 UTC | exit 3] $
```

[Terminal after](screenshots/after.png)

```text
[2026-12-13 09:45:30 UTC | exit 0] $ node plugins/shipguard/cli/shipguard.mjs maintainability ../metrics/head --base=../metrics/base
Maintainability | advisory only | snapshot revisions unverified
CRAP | 2/4 scored | mean 47.595 | median 47.595 | <10: 1 | >=30: 1
CRAP base | 2 functions | 0 absent from current snapshot
  demo.invoice/price  CC 93  coverage 97.2%  CRAP 93.1899  delta +88.1868
  demo.invoice/round  CC 2  coverage 100%  CRAP 2  delta 0
  demo.invoice/importRows  CC 6  coverage n/a  CRAP no_coverage  unmatched
  demo.invoice/exportRows  CC 5  coverage 0%  CRAP ambiguous_zero  unmatched
Dryer | 1 candidate pair(s)
  0.89  invoice.py:124-132 <> receipt.py:21-29
Mutator | upstream kills can include timeouts and compile errors | score excludes uncovered and pending
  invoice.py:1-118 defn/price  reported killed 1  survived 1  uncovered 1  pending 0  score 0.5
[2026-12-13 09:45:30 UTC | exit 0] $
```

## ShipGuard CLI at 9227cce

[Terminal capture](screenshots/sample.png) · [Real Crapper input](crap.edn)

A targeted Node run passed the three scripts below. It does not measure the whole project.
For the CLI-only snapshot, the input was the LCOV record for `plugins/shipguard/cli/shipguard.mjs`
from this run. The file's SHA-256 was `943c14596b20e494e47800ff5944229e82085f57c91ba665f4e621c933c64888`.
Crapper used branches when present. In lines 627–724, 68 of 72 BRDA records had nonzero counts.
At full coverage the minimum CRAP for `validJpeg` is 94. A parser can require numerous checks.
Review its invariants before changing its structure.

```sh
mkdir -p coverage
node --test --experimental-test-coverage --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=lcov --test-reporter-destination=coverage/lcov.info \
  plugins/shipguard/cli/cli-smoke-test.mjs \
  plugins/shipguard/skills/sg-code-audit/verification-result{,-cli}-smoke-test.mjs
crapper --use-existing-coverage plugins/shipguard/cli/shipguard.mjs
```

Replaying the included EDN takes only the new command with this report directory as the argument.
Dryer and Mutator data are unavailable for this run.

```text
[2026-12-13 09:45:30 UTC | exit 0] $ node plugins/shipguard/cli/shipguard.mjs maintainability ../empirical/cli-only/.metrics | grep -E '^CRAP|validJpeg|runStep'
CRAP | 49/58 scored | mean 63.7781 | median 9.2362 | <10: 25 | >=30: 17
  plugins.shipguard.cli.shipguard/validJpeg  CC 94  coverage 94.4444%  CRAP 95.5151
  plugins.shipguard.cli.shipguard/runStep  CC 67  coverage 96%  CRAP 67.2873
[2026-12-13 09:45:31 UTC | exit 0] $
```

## Boundary test in disposable Python projects

[Initial run](screenshots/fees-before.png) · [With one extra assertion](screenshots/fees-after.png)

Two isolated copies of the following example ran the tools. No ShipGuard source was mutated.
The first unittest asserted `fees(1) == 3` and `fees(20) == 21`. Adding
`self.assertEqual(fees(10), 12)` catches the change from `>` to `>=` on line 2.
Both runs report CRAP 2 at 100% coverage on `fees`. Dryer reports a pair at 1.0,
even though thresholds and constants differ. Mutator reports three then four kills
on `fees`. Four uncovered sites on `costs` remain in both cases.

```python
def fees(units):
    if units > 10:
        return units + 1
    return units + 2


def costs(count):
    if count > 15:
        return count + 1
    return count + 3
```

The example used `src/fees.py` and `test_fees.py` in each project. Commands below
assume the named tools are already installed in the isolated environment.

```sh
mkdir -p target/coverage/python
python -m coverage run --source=src -m unittest
python -m coverage lcov -o target/coverage/python/lcov.info
crapper --use-existing-coverage src/fees.py
dryer --threshold 0.8 src/fees.py
mutator --use-existing-coverage --test-command "python -m unittest" --max-workers 1 --mutate-all src/fees.py
```

For both external measurements the pinned source versions are in the
[guide](../../../../plugins/shipguard/skills/sg-code-audit/references/maintainability.md).
Python 3.12.16 used the already bundled parsers in tree-sitter-language-pack 0.9.0.
A local launcher provided the otherwise missing download function in memory
(`pack.download = lambda languages: [pack.get_parser(lang) for lang in languages]`)
before executing each tool module. No source patches were applied upstream.
These runs exercise the tools with local grammars. They do not validate a default installation.


```text
CRAP Report
===========
Languages: python

Function                       Namespace                             CC    Cov%     CRAP
----------------------------------------------------------------------------------------
costs                          fees                                   2  25.0%      3.7
fees                           fees                                   2 100.0%      2.0
DUPLICATE score=1.00
  src/fees.py:1-4
  src/fees.py:7-10
SURVIVED  src/fees.py:2 > -> >=
KILLED    src/fees.py:3 + -> -
KILLED    src/fees.py:3 1 -> 0
KILLED    src/fees.py:4 + -> -
UNCOVERED src/fees.py:8 > -> >=
UNCOVERED src/fees.py:9 + -> -
UNCOVERED src/fees.py:9 1 -> 0
UNCOVERED src/fees.py:10 + -> -
Function Namespace  Killed  Survived  Uncovered  Sites   Score
--------------------------------------------------------------
costs    fees            0         0          4      4    n/a
fees     fees            3         1          0      4  75.0%
--------------------------------------------------------------
Total                    3         1          4      8   75.0%
Mutator exit 3
```

```text
CRAP Report
===========
Languages: python

Function                       Namespace                             CC    Cov%     CRAP
----------------------------------------------------------------------------------------
costs                          fees                                   2  25.0%      3.7
fees                           fees                                   2 100.0%      2.0
DUPLICATE score=1.00
  src/fees.py:1-4
  src/fees.py:7-10
KILLED    src/fees.py:2 > -> >=
KILLED    src/fees.py:3 + -> -
KILLED    src/fees.py:3 1 -> 0
KILLED    src/fees.py:4 + -> -
UNCOVERED src/fees.py:8 > -> >=
UNCOVERED src/fees.py:9 + -> -
UNCOVERED src/fees.py:9 1 -> 0
UNCOVERED src/fees.py:10 + -> -
Function Namespace  Killed  Survived  Uncovered  Sites   Score
--------------------------------------------------------------
costs    fees            0         0          4      4    n/a
fees     fees            4         0          0      4 100.0%
--------------------------------------------------------------
Total                    4         0          4      8  100.0%
Mutator exit 0
```

## Verification

`node scripts/run-smoke-suite.mjs` ran on both revisions. Consistency passed twice.
The scripts below failed before starting the browser on both revisions. The additional
live format check inside the CLI test also skipped on both runs. The runner denied
the Unix socket required by agent-browser 0.39.1. Rerun the same command with
local Unix sockets available and a working Chromium installation. Native agent
interpretation of the optional instructions was not exercised.

| Revision | Passed | Failed | Total |
| --- | ---: | ---: | ---: |
| 9227cce | 41 | 3 | 44 |
| bb4fd53 | 43 | 3 | 46 |

```text
plugins/shipguard/skills/sg-record/lib/recorder-audit-browser-smoke-test.mjs
plugins/shipguard/skills/sg-record/lib/recorder-click-smoke-test.mjs
plugins/shipguard/skills/sg-record/lib/recorder-navigation-smoke-test.mjs
Daemon error: Failed to bind socket: Operation not permitted (os error 1)

[9/46] PASS plugins/shipguard/cli/rules-smoke-test.mjs (2.18s)
[15/46] PASS plugins/shipguard/skills/sg-code-audit/code-audit-contract-smoke-test.mjs (1.39s)
Maintainability CLI passed: real entry point, deltas, uncertain coverage, duplicates, mutations and incomplete inputs.
[16/46] PASS plugins/shipguard/skills/sg-code-audit/maintainability-smoke-test.mjs (4.62s)
Metrics EDN reader passed
[17/46] PASS plugins/shipguard/skills/sg-code-audit/metrics-edn-smoke-test.mjs (0.08s)
[18/46] PASS plugins/shipguard/skills/sg-code-audit/verification-result-cli-smoke-test.mjs (0.98s)
[19/46] PASS plugins/shipguard/skills/sg-code-audit/verification-result-smoke-test.mjs (0.08s)
Summary: 43 passed, 3 failed, 46 total (121.34s)
```
