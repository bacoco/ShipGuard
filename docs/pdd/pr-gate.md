# Informational comment report for ShipGuard pull requests

[Decision #319](https://github.com/bacoco/ShipGuard/issues/319) keeps adoption gradual under [#299](https://github.com/bacoco/ShipGuard/issues/299). Existing comments can appear anywhere in a changed file. Findings, invalid input, indeterminate results, per-file parser failures and uncovered formats are advisory. A successful job means the checker ran. Read the counts, coverage warnings and findings in its summary. Preserve functional data, directives and notices. No automatic edits or instructions to remove text are produced.

**Hosted evidence is incomplete.** On 23 December 2026 the repository Actions API returned `enabled=false`. This workflow has never run on GitHub in this trial. An absent report gives no assurance. Enabling Actions, changing repository settings and publishing packages are outside this change.

## Reading the summary

- **Complete** covers the displayed comparisons under the pinned analyzer. Findings can still exist.
- **Incomplete** means some coverage or displayed details are missing. Retain the findings from examined regions. Unread content provides no evidence either way.
- **Check unavailable** means the gate could not produce a trustworthy run, for example because the project rule was missing. A skipped or disabled workflow produces no report at all.

## Scope

[The workflow](../../.github/workflows/pr-gate.yml) uses [pull_request_target](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request_target). It must first exist on the trusted default branch. For opening, reopening, editing or synchronizing a PR it compares the unique merge base with the event head, then the actual first parent with GitHub’s proposed merge. It fetches `refs/pull/N/merge` together with the target branch. The first parent must match that branch tip at fetch time and equal or descend from the event base. The second parent must match the event head. Without a unique merge base, the head comparison remains incomplete and the merge is still checked. Both comparisons show their exact endpoints. A conflict, missing ref or stale pair leaves the merge visibly unchecked. An update to the base alone need not trigger another run. Check the displayed revisions.

On a merged close it checks the [recorded result](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request) against its first parent if the second parent is the event head. Squashes, rebases and other shapes without that proof remain unverified. Direct pushes and local operations without PR events are outside this report.

The unit is the whole surviving file, including mode changes and rename destinations. A deletion-only scope is empty. Paths are percent-encoded. Symlinks, submodules, unsupported names, files over 8 MiB and files beyond a 256 MiB budget per scope are marked partial. Findings remain visible even with incomplete parsing. Inventory counts are separate. When available, `execution` and `license` flag needed text, and unread or unproven embedded programs contribute to partial coverage. Counts precede each detail section, capped at 350,000 bytes with an explicit truncation notice.

## Trust and failure

The job has empty token permissions and uses anonymous public fetches. Only the workflow revision supplies the checker, [project rule and analyzer pins](../../release/inputs.json) and installation code. The policy binding is explicit there, independent of any rule in a contributor’s files. The release helpers validate the analyzer source digest, version and rule binding, install locked dependencies without npm lifecycle scripts and check the Python archive digest. The rule is fetched as data at its pinned revision and checked by SHA-256. A probe exercises the gate even for empty scopes.

PR objects stay in a separate bare Git repository. The checker reads raw blobs into isolated directories, preserving the basename and executable mode. It never checks out the PR, follows its links, runs its programs or uses its dependencies. The report emits positions and classifications without source text. Missing rule or analyzer, inconsistent results, unreadable required Git inputs or an interrupted run mean the check failed to complete. An unavailable analyzer fails the job after the comparisons. A parser failure on one file is partial coverage. A timeout or unusable gate response for a batch of up to 64 files can prevent completion of the report. Local write and commit checks retain their behavior. No local pre-merge hook is added. Such a hook would cover only some local merges and would introduce another enforcement point.

[Protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) are available for public repositories on GitHub Free and for private repositories on eligible Pro, Team or Enterprise plans. Making a check mandatory needs a separate owner decision and a check attached to the candidate commit. This target-context report is advisory.

## Replay

Run `node scripts/pr-gate-smoke-test.mjs` with the repository’s analyzer dependencies installed. For [trial #323](https://github.com/bacoco/ShipGuard/pull/323), use a clean trusted checkout, Bash, Node 22, Python 3, Git and gh. On Dev, Python uses `SSL_CERT_FILE=/etc/ssl/cert.pem`.

```bash
export TRUSTED="$(git rev-parse HEAD)"
GITHUB_EVENT_PATH=<(gh api repos/bacoco/ShipGuard/pulls/323 --jq '{number,pull_request:{base:{sha:.base.sha,ref:.base.ref},head:{sha:.head.sha},merged,merge_commit_sha}}') python3 -B -E -s scripts/pr_gate.py
```

The trial base adds text inside a multiline Python string. The head replaces the string delimiters on separate lines. Each side alone has zero findings. Only the proposed merge makes the text a comment at line 3, column 8. Both branches are isolated from main. The PR and issue link the terminal captures and exact revisions. The replay needs the live merge ref.
