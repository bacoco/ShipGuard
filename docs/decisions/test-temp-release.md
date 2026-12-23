# Smoke tests release their own temporary folders

Scope: `plugins/shipguard/cli/test-temp.mjs`, the seven smoke tests that import it, and six other smoke tests that kept their fixture. Base: `main` `c754b638`.

## Problem

Seven smoke tests created folders with `mkdtempSync` in the shared temporary folder and never removed them, even after a success. One complete run of these tests left 61 folders, 40 of them from `cli-smoke-test.mjs`, so thousands accumulated.

| Test | Folders left by one successful run, before | After |
|---|---|---|
| `cli-smoke-test.mjs` | 40 | 0 |
| `appserver-smoke-test.mjs` | 6 | 0 |
| `crawl-smoke-test.mjs` | 10 | 0 |
| `review-serve-smoke-test.mjs` | 2 | 0 |
| `recorder-click-smoke-test.mjs` | 1 | 0 |
| `recorder-host-smoke-test.mjs` | 1 | 0 |
| `recorder-navigation-smoke-test.mjs` | 1 | 0 |

Six other tests removed their fixture only after a success, although their options `--keep-tmp` and `--debug` already exist to keep it. `review-smoke-test.mjs` also left one folder after each success.

| Test | Left after a success, before | Left after a failure, before | After, both cases |
|---|---|---|---|
| `review-smoke-test.mjs` | 1 | 2 | 0 |
| `monitor-smoke-test.mjs` | 0 | 1 | 0 |
| `offline-dry-run-smoke-test.mjs` (`sg-scout`) | 0 | 1 | 0 |
| `improve-dry-run-smoke-test.mjs` | 0 | 1 | 0 |
| `improve-rollback-smoke-test.mjs` | 0 | 2 | 0 |
| `visual-fix-dry-run-smoke-test.mjs` | 0 | 1 | 0 |

The failure was produced by an added `throw` in a throwaway copy of each test. A write that fails while the fixture is prepared was then tried at 15 places of the six tests: nothing remains either.

## Decision

The six tests above release their fixture after a success and after a failure, also while it is being prepared. It is kept only when `--keep-tmp` or `--debug` is given. They do not import the module below, because `review-smoke-test.mjs` and `monitor-smoke-test.mjs` are copied alone into projects; a signal can therefore still leave their folder. After a failure, `monitor-smoke-test.mjs` and `review-smoke-test.mjs` print a command to start their server again only when the fixture is kept.

For the seven tests of the first table:


They import `tmpdir` from `test-temp.mjs` instead of `os`. The module creates one private folder for the current run and returns it, so every fixture is inside it. A small shell process, started at the same time, waits on a pipe that only the test holds. The system closes that pipe when the test ends for any reason, and the shell process then removes this single folder. It removes it again each second for ten seconds, because a program started by a killed test can still write there.

- Released: only the folder that the current run created.
- Kept: folders of other runs, folders that already exist, and reports, which are written elsewhere (`visual-tests/_results/smoke-summary.json` for the suite).
- Exit codes and signals of the tests do not change.

## Alternatives rejected

| Alternative | Reason |
|---|---|
| `try`/`finally` around each fixture | It does not run after `process.exit`, which these tests use, nor after a signal. |
| A handler on the `exit` event | It does not run after a signal. A signal handler would delay Ctrl-C during synchronous work, which is most of `cli-smoke-test.mjs`. |
| Removing old `sg-*` folders at start | It could remove folders of a run in progress or of someone else. |
| Changing `TMPDIR` for the test | It would also move the temporary files of the programs it starts. |

## Effects and limits

- The fixtures of a failed run are no longer available afterwards, unless a test has `--keep-tmp` and it is given; the output of the test is unchanged. `recorder-host-smoke-test.mjs` no longer prints the path of its fixture, which would not exist any more.
- Folders already accumulated are not removed by this change.
- The module needs `/bin/sh`, `/bin/cat`, `/bin/rm` and `/bin/sleep`.
- A program that still writes more than ten seconds after a forced kill, or a read-only folder inside the fixture, can leave the folder.
- The commit check refuses the line `#!` at the top of a file. The six tests lost it, so they also lose their execution permission; start them with `node <file>`, as the documentation and the suite already do.
- A shutdown of the machine during a test can leave its folder.

## Evidence

`test-temp-smoke-test.mjs` runs a program that ends by success, failure, early exit, Ctrl-C, Ctrl-C during synchronous work, a forced kill, and a forced kill while a child still writes. Each time its folder disappears, its exit status is unchanged, and the folder of another run and a report stay. The test fails when the removal is taken out.

| Before (`main` `c754b638`) | After |
|---|---|
| ![before](../screenshots/test-temp-before.png) | ![after](../screenshots/test-temp-after.png) |
| ![before, six tests](../screenshots/test-temp-kept-before.png) | ![after, six tests](../screenshots/test-temp-kept-after.png) |
