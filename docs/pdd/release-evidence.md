# Release evidence for ShipGuard [#290](https://github.com/bacoco/ShipGuard/issues/290)

## Decision record, 2026-12-22

At c198d4bf the five-file version preparation and manual release identified a
tag. The v2.18.7 release had no assets. Plugin manifests alone cannot identify
the tested rule or analyzers. Keep preparation and publication separate. Add
an explicit staging operation after review. Local builds carry no assertion of
origin. No release, installer change, or session verification is implied.

* Authenticate a small manifest with GitHub build provenance from the tagged
  workflow. A checksum downloaded next to an archive can be replaced with it.
  The verifier needs an independently resolved tag and source commit and a
  trusted copy of the verifier. Restrict signing to a separate hosted job so
  packaging and compatibility tests receive no signing permissions.
* Package the tracked plugin and its two local marketplace descriptors from a
  clean commit. Preserve executable modes. Fingerprint installed trees by
  sorted relative path and content for comparison after transfer. Hash the
  entire compressed archive as well to bind paths, modes and metadata.
* Use the rule producer's JSON contract and compare its UTF-8 bytes with the
  Git source. Verify the separate analyzer tree and run a compatibility probe
  on the packaged inputs. An absent component or unreviewed digest must fail
  staging. Never use a fixture or the plugin version as a substitute.
* Keep test inputs in disposable repositories. A successful local comparison
  proves integrity relative to its reference only. Test missing inputs, drift,
  substitution, failed provenance and the ordinary release preparation.

## Provenance boundary

The manual workflow runs on a reviewed stable tag. A hosted build reads the
Git sources and runs the component checks. A second hosted job attests only
the staged manifest without checking out or running the candidate. Keep
the attestation in GitHub's attestation service independent of release assets.
There is no release creation step or repository write permission. Replacing
both downloads cannot mint the required workflow identity.

A consumer resolves the latest stable GitHub release once and peels its tag
to a commit in the official repository. Neither value comes from the
download. Verify with a separately trusted copy of this script and a GitHub
CLI supporting the [attestation policy flags](https://cli.github.com/manual/gh_attestation_verify).
Source ref and both source and signer commits must match. Old clients,
unreachable provenance, missing components and mismatches are errors.

## Component inputs

The candidate rule pin comes from the public
[rule producer](https://github.com/bacoco/progressive-disclosure-documentation/pull/9).
The JSON contract and the Git blob matched at 60c98271f4d14ac2830cb1d75bdf7ff429a24333
(3,320 bytes). Pin the rule source and digest in Git so a later upstream
change cannot silently change a staged release. This pin applies only at build time.
Recheck it against the accepted upstream commit before releasing.

Use the separately versioned analyzer package under the plugin. Resolve its
production dependencies from its own npm lock in a disposable directory with
lifecycle scripts disabled. Include those bytes in the analyzer fingerprint so the
tested JavaScript analyzer can run without fetching npm packages. An existing node_modules directory is
never an input. Run the package probe outside the checkout.

## Stage and verify

Keep the existing five-file preparation, consistency check, reviews and
merge procedure. After the reviewed stable tag exists, dispatch **Stage
release evidence** on that tag. The workflow never creates tags or releases.
For a rehearsal, use clean checkouts of the candidate and the pinned rule
producer, Python 3.11+, Node 22 and npm. Set `TAG` to the stable version
from both plugin manifests prefixed by `v`, `COMMIT` to the full candidate
SHA and `PDD` to the rule checkout. Choose a new output directory outside
both repositories.

```sh
node scripts/check-consistency.mjs
python3 scripts/test_release_evidence.py
python3 scripts/release_evidence.py build "$TAG" "$COMMIT" "$STAGE" --pdd "$PDD"
```

For official publication use only the two unchanged files from the same
successful workflow run's `release-evidence` artifact. Verify them before
attaching both to the normal manual release alongside the reviewed notes.
Consumers repeat the same check in private staging after downloading both
assets from that exact stable release, before extraction or execution.

```sh
python3 scripts/release_evidence.py verify "$TAG" "$COMMIT" "$STAGE"
```

Success prints the verified JSON. A local rehearsal without an attestation
must fail this step. Do not retry with weaker identity checks, select a
different version, or run the verifier from an unverified download.

### Installer contract

* `shipguard-manifest.json` has integer `schema` 1, `repository`, `tag`,
  `commit`, `bundle` and `components`. The bundle has `name`
  (`shipguard-bundle.tar.gz`), byte `size` and lowercase hex `sha256`.
* Each component has `path`, `version` and `sha256`. The plugin root is
  `plugins/shipguard`, the analyzer package is
  `analyzers` and the rule is `rule/rule.md`.
  The rule also identifies its upstream `commit`. Hash the raw rule bytes.
  For each tree, sort files by UTF-8 bytes of the relative path, then hash
  the concatenated lines `<lowercase SHA-256>  ./<relative path>\n`.
  The outer archive includes both local marketplaces. Pass the extracted analyzer root
  with `--analyzers` or `SHIPGUARD_ANALYZERS` to the controller. Preserve the verified staged bytes through
  transfer and compare them again at destination. Keep the attested
  archive bytes as they are: recompressing changes the gzip header (its
  operating-system byte differs between Python builds) and therefore the
  digest.
* The consumers do not read the packaged rule or analyzers by themselves.
  An installation is complete only when the consuming session also has:
  `SHIPGUARD_ANALYZERS` set to the extracted `analyzers` directory (the
  gate run from the extracted `plugins/shipguard` finds that directory by
  itself; a plugin copied elsewhere, such as a host cache, needs the variable);
  `SHIPGUARD_RULE_SHA256` set to the manifest's rule digest, so that the
  gate reports `rule: verified` and never `consistent` with another rule;
  and a `pdd` command whose `pdd rule` prints the packaged `rule/rule.md`
  and whose `pdd rule --sha256` prints its digest. The rule provider is
  not shipped in the bundle: it is a prerequisite of the consumer, the PDD
  installed at `$HOME/.local/share/pdd-pilote/current/bin/pdd` (decision of
  2026-12-22 below). The packaged `rule/rule.md` lets the consumer compare. Before switching, check in that session that the write hook is
  silent on a clean file and reports a written comment, and that
  `task-review verify --run-gate=true` approves a clean change and blocks
  one with a comment.
* On any failure stop publication or activation. Keep the prior verified set
  and live sessions intact. If already switched, restore the previous plugin,
  analyzers and rule together, verify their recorded identities, retest the
  consuming session, and report the rollback and actual active version.
  Package verification alone says nothing about hook activation.

## Interface reconciliation

The initial fixture assumed a file option for the rule. The controller
instead invokes an executable for both rule bytes and digest. Use Node as
the command in an isolated probe directory. Its `rule` entry reads the
packaged file and implements `rule` and `rule --sha256`. Compare both with
the expected digest from the pinned producer. Require a verified
rule, the packaged analyzer version, a clean result, a real comment finding
and a digest mismatch. A successful process exit alone would accept a no-op.
The analyzer directory is selectable. Move the tracked package to its own
archive root to keep the plugin independent. Add only the verified rule
version and digest to the packaged analyzer metadata. Reject a conflicting
declaration. This binds the tested pair without copying rule prose into code.

## Historical rehearsal at b26fd47

A disposable Git snapshot combining the candidate with the controller and
analyzers under development for #288 exercised the real installed rule CLI.
The JavaScript cases returned 0 for ordinary code, 1 for a trailing comment
and 3 for a mismatched fingerprint. The staged archive contained 341 files.
An independent consumer recomputed all component identities and rejected an
extra byte. The release branch alone refused a missing analyzer package.
Recheck on the actual integrated source before publication. No hosted
attestation was issued. The local GitHub CLI 2.62.0 refused the signer
digest option, leaving authenticated verification unproven.

## Review corrections, 2026-12-22

At b26fd47 a competing Python package took precedence over the fixture and
exited 73. Adding a fixture initializer alone would leave the production
command dependent on ambient imports. Isolate the JSON command from Python
environment and site packages. Exercise the gate against the rule **inside**
the staged archive through its command protocol. No installed PDD, local
helper checkout or global JavaScript module may supply a missing component.

Preparing analyzer metadata during packaging described a pairing after the
fact. Declare the expected rule and the analyzer version and source tree
fingerprint together in release/inputs.json before building. The source
fingerprint covers the original tracked files including the lock. The
delivered fingerprint also covers resolved dependencies and the explicit
rule binding. Require both the declaration and observed behavior. Keep the
standalone branch unable to stage without #293. Do not copy its files into
this branch.

Keep operator messages in a separate build-time resource. Keep the normal
five-file preparation and make the manual release command conditional on
successful provenance verification of both required assets. A valid local
comparison alone cannot authorize publication.


The candidate pair uses the rule at
`60c98271f4d14ac2830cb1d75bdf7ff429a24333` and the analyzer directory from
[PR #293](https://github.com/bacoco/ShipGuard/pull/293) at
`8defcff882baedf3a45eaaa99ed633c2e3a4ad2a`. Compute `source_sha256` with
the same sorted path algorithm over the tracked analyzer source, before
the rule binding and dependency installation. Reassess the pair whenever
that directory changes. No local branch name or external worktree enters
the manifest.

The isolated producer command uses Python with `-B -E -S` from its source
directory. The fixture has its own package initializer and a competing
module which exits 73. The package probe runs the actual controller with
the extracted analyzer directory, the packaged rule and no global Node
search paths. The verifier still requires hosted provenance. The local
`check_bundle` comparison exercises integrity only.

### Rehearsal of the corrected path

On the isolated branch at `5d58cf898a306477b123b4864bb2a0a6bec0959f`, the
missing analyzer package stopped staging before output creation. In a
disposable clone on that revision, applying the full #293 diff from
`c198d4bf` through `8defcff8` produced Git tree
`b0701f093a99f946d5e48e5040cfaddbcb343a8e`. The stage used the pinned
PDD source with an empty home directory. The repository verifier checked
346 archive entries. Wrong digests for each component and the bundle, and
an extra byte, each failed. See the [terminal output](../../visual-tests/_results/change-reports/release-evidence/integrated.txt).
These observations concern that temporary tree only.

With the same competing package the [original test](../../visual-tests/_results/change-reports/release-evidence/isolation-before.txt)
failed and the [corrected test](../../visual-tests/_results/change-reports/release-evidence/isolation-after.txt)
completed. The manual release example was exercised with both commands
replaced by shell functions. A verification failure skipped the second
command. On success it received both file paths including a directory with
spaces. No hosted signature, release or installation was produced.

### Review A follow-up, 2026-12-22

At `6deab601` the [manual procedure](../../AGENTS.md#release-preparation)
already runs verification before creating a release with both attachments.
Keep the existing production checks. In a disposable clone, four independent
changes each left the rehearsal green. To reproduce, start each run from
the same revision, make just one edit in `scripts/release_evidence.py` and
run `python3 scripts/test_release_evidence.py`.

| Edit in the disposable copy | What the rehearsal must detect |
| --- | --- |
| Set `check=False` on the gh invocation | A failed process must stop verification of otherwise valid assets. |
| Replace `path not in files` with `True` | A repeated archive name must fail before extraction. |
| Replace `not file.is_symlink()` with `True` | Installed dependency links must fail while ordinary files retain their bytes. |
| Replace the blob ID comparison with `True` | Changed bytes must stop staging even when Git reports a clean tree. |

An unconditional mock exception hid the first regression. Use a failing
local process for that case and retain the argument check for the policy.
Exercise archive parsing directly so the outer digest cannot mask a missing
member check. Supply a controlled npm output directory and change only a
fixture Git index to isolate the last two checks. Keep the ordinary repeat
build as the positive control. None of these fixtures can attest a release.

Each edit gave [exit 0 before](../../visual-tests/_results/change-reports/release-evidence/refusal-before.txt)
and [exit 1 after](../../visual-tests/_results/change-reports/release-evidence/refusal-after.txt)
at `b8198bcd04c9021bd965d5011a4162f2b230d6e5`. The unmodified rehearsal
also passed on Python 3.14.0 with PDD installed. It exercises missing,
truncated and altered bundles, an invalid tag, a missing marketplace,
unsafe archive modes, links and invalid paths.

The [new integrated rehearsal](../../visual-tests/_results/change-reports/release-evidence/integrated-a.txt)
used the same two input commits recorded above. The standalone build
stopped before creating output. Applying the #293 diff in a temporary
clone yielded tree `3582fc4b5bc302cd39d7bb4c6f81db609ed5839d`.
The rehearsal and package probes passed and all 346 archive entries
reproduced the previous bundle digest. The installed gh 2.62.0 rejected
`--signer-digest`. Keep publication blocked until the accepted integrated
revision has both reviews and the hosted attestation passes verification
with a compatible client.

### Prepare a pair for review, 2026-12-22

At `57885ed6` staging can reject stale inputs, but obtaining the candidate
fingerprint requires reimplementing its path and byte ordering by hand.
The combined rehearsal rejected the old package version, then rejected
the old fingerprint when only the version changed. Keep both checks.
Compute the proposed pair independently of the current declaration.
Never refresh the declaration automatically during staging.

Use trusted local Git repositories and full commit IDs independently
confirmed against the official repositories and the reviewed revisions.
Set `SHIPGUARD` and `PDD` to the repository roots. Use the reviewed
analyzer lot for `SHIPGUARD_COMMIT` and the approved rule producer for
`PDD_COMMIT`. Run from the trusted ShipGuard tooling checkout.

```sh
python3 -B scripts/prepare_release_inputs.py "$SHIPGUARD" "$SHIPGUARD_COMMIT" "$PDD" "$PDD_COMMIT"
```

The command reads committed objects only, without replacement refs,
checkout files, installed modules or execution of the candidates. It
prints the proposed JSON to stdout and the two source commits and
analyzer tree ID to stderr. Keep those IDs with the review. Repeat
against the integrated commit and compare the analyzer tree ID and
candidate JSON. A changed tree or rule source requires a new pairing
decision. The analyzer package may have no prior rule declaration.
In that case the output proposes compatibility for testing. A conflicting
declaration must fail. Review the diff against `release/inputs.json` only
after both sources are frozen. Never redirect output to the tracked file.

Preparation reads the version from the producer's rule metadata and
hashes the corresponding Markdown blob. The build still runs the producer
and compares the complete JSON contract with those bytes, installs locked
dependencies and probes the package. Only the tagged workflow and the
existing consumer checks can establish hosted provenance. A local Git
object ID does not authenticate a repository, reviewer or release.

#### Local comparison

At `9d080cbd`, the [preparation command](../../scripts/prepare_release_inputs.py)
used #293 at `1af2ce1d` and the [producer PR](https://github.com/bacoco/progressive-disclosure-documentation/pull/9)
at `2ba33766`. The pinned `60c98271` is an ancestor of that producer.
The two producer commits differ in code. Both returned the same rule
contract, version 1.0.0, 3,320 bytes and SHA-256 matching the tracked
rule. GitHub reported unsigned commits for the two producer revisions
and the analyzer candidate. These are source comparisons only.

In a temporary clone, apply the full #293 diff and the #291 diff through
`dd11d412` from `c198d4bf`. The standalone analyzer commit and the
combined source returned the same analyzer tree and byte-identical
proposal. Using this proposal only in that clone reproduced the
[previous installation rehearsal](https://github.com/bacoco/ShipGuard/pull/292#issuecomment-7951938329)
bundle exactly. The manifest changed to record the new source commits.
The tracked pins in this PR stayed unchanged. A local replacement ref
did not change the proposal. A command returning success without the
JSON failed the regression test.

Compare the [baseline](../../visual-tests/_results/change-reports/release-evidence/prepare-before.txt)
and [new output](../../visual-tests/_results/change-reports/release-evidence/prepare-after.txt).
The latter includes the integrated build and real verification attempt.
GitHub CLI 2.108.0 accepted the policy flags. GitHub returned HTTP 404 for
the local manifest and verification exited 1 with empty stdout. Before
release, freeze the inputs, review the final pair and integrated content,
and require hosted verification on the reviewed stable tag.

### Analyzer pin for the reviewed lots, 2026-12-22

Before this change `release/inputs.json` declared `pdd-analyzers` 0.1.0 with
source fingerprint `3d5c9769…`. #293 is now at `1e0ed895` with 0.6.0. In a
disposable clone, #291 `a8be023d`, #292 `281f4644`, #293 `1e0ed895` and #295
`fc522322` merged on `c198d4bf` without conflict (merge `2c3489b6`). Staging
that merge with the producer checkout at `60c98271`, Node 22.14.0 and npm
10.9.2 failed with `invalid or stale analyzer package` and wrote nothing.

The [preparation command](../../scripts/prepare_release_inputs.py) read #293
`1e0ed895` and producer `60c98271` from committed objects. It proposed
version 0.6.0 and fingerprint
`4bf2e3d5cb43b3307691776f28e093289e47963b5e60caf5c6b1a1e5409186a7`
for analyzer tree `7b01389eff9fb67474a7be468f2a54bde8280731`. The rule
binding is unchanged. The two analyzer values were copied by hand after
reviewing the difference; the edited declaration equals the proposal.
The analyzer fingerprint method was also checked against #293's own
record: the same computation on `ee9c3dd7` returns its published `3e1a284c…`.

With the new declaration the same four lots merged without conflict
(merge `282fe4d7`). Staging wrote the bundle and manifest and printed that
provenance has not been verified. The packaged probe ran the 0.6.0 gate
on clean code, a comment and a wrong rule digest. A second build produced
the same bundle digest `8f1bb13d8e97…` and an identical manifest. The
manifest records analyzer version 0.6.0 and packaged fingerprint
`4938ac59…`, which includes the locked dependencies. The local bundle
check accepted it.

Provenance remains unverified. The GitHub CLI on this machine is 2.62.0;
it refused the signer digest flag and `verify` exited 1. No tag, release,
workflow run or attestation was created, and no client was installed or
upgraded. The earlier HTTP 404 with 2.108.0 still describes the hosted
side. A later change to the analyzer tree makes this pin stale, and
staging refuses it until the pair is prepared and reviewed again. #291
and #293 must stay at the heads above while they are reviewed.

The full smoke suite on merge `282fe4d7` with Node 22.14.0 and npm 10.9.2
gave 55 passed and 1 failed. The release evidence test passed. The
failure is the recorder navigation test, "unedited emitted YAML replays
successfully" (exit 2 instead of 0). Run alone on the same tree it failed
once and passed once. No lot changes `plugins/shipguard/skills/sg-record/`.
The consistency check passed.

### Analyzer pin 0.8.0 and installer contract, 2026-12-22

Reviews A and B of `7b70edde` accepted the staging mechanism and kept
publication blocked. Review A found that the packaged rule and analyzers
are not used after installation unless the session is configured; the
installer contract above now lists the three required settings and the
session checks, and records that no rule provider is shipped. Review B
found that two builds differ only by the gzip operating-system byte; the
contract now says to keep the attested bytes.

#293 moved to `675809a0` with `pdd-analyzers` 0.8.0 after its own reviews.
The preparation command, run on #293 `675809a0` and producer `60c98271`,
proposed version 0.8.0 and fingerprint
`5e60ff2cbd5d93bf6b9cdfa1a4516207a0fa4ae2c239ae83e4ba7b04acb69700`
(analyzer tree `a3a95baf351fcf188eac9a63ac80313ff02e9a26`); the declaration
was replaced by that proposal, and the rule binding is unchanged. #291
`26ec45fc`, #292 `799e962d`, #293 `675809a0` and #295 `fc522322` merged on
`c198d4bf` without conflict (merge `50366188`). Staging with Node 22.14.0
and npm 10.9.2 printed that provenance has not been verified and wrote a
bundle of 5,907,760 bytes, `732a20da…`, with analyzers 0.8.0 (packaged
`932e6781…`) and rule 1.0.0 `5b8b5a7a…` at `60c98271`.

#293 is still under review. Any later change to its analyzer tree makes
this pin stale; staging refuses it until the pair is prepared again.

### Analyzer pin 0.12.1 after #293 merged, 2026-12-22

#293 `66418563` (`pdd-analyzers` 0.12.1) was merged into `main` as
`260564b0`, a preparatory merge with no tag, release or activation. The
0.8.0 pin above is therefore stale. This branch merged `main` `260564b0`
without conflict (`83e18ae6`).

The preparation command, run on `66418563` and producer `60c98271`, proposed
version 0.12.1 and fingerprint
`0268880164109e32d8a16244b7ba1680d4d781f205f5e2694d112db43620753b`
(analyzer tree `e582608ad65d1da339910d7ea0df13d455fb9875`). The declaration
was replaced by that proposal in `b196aa4f`; the rule binding is unchanged.
The analyzer tree of `b196aa4f` is the same `e582608a`.

Rehearsal on a clean detached checkout of `b196aa4f` and a clean checkout of
the producer at `60c98271`, Node 22.14.0, npm 10.9.2, Python 3:

| Step | Result |
| --- | --- |
| `node scripts/check-consistency.mjs` | passed, version 2.18.7 |
| `python3 scripts/test_release_evidence.py` | both checks passed |
| `release_evidence.py build v2.18.7 b196aa4f… --pdd …` | exit 0, printed that provenance has not been verified |
| Bundle | 5,866,804 bytes, `a539d5b23fd95ed3876ac3a54c3481ae17c123e2ba2e14af99898e6656cf3d66` |
| Components | plugin 2.18.7 `0610839c…`, analyzers 0.12.1 (packaged `e953f0e9…`), rule 1.0.0 `5b8b5a7a…` at `60c98271` |
| `release_evidence.py verify` | refused: `gh attestation verify` found no attestation, as required for a local rehearsal |

Both checkouts stayed clean. No tag, release or upload was made. Activation
stays blocked by the items listed in issue #288
(https://github.com/bacoco/ShipGuard/issues/288#issuecomment-7961723093).

### Indeterminate gate result for AGENTS.md, 2026-12-22

#291, #292 and #293 change `AGENTS.md`, so a review of the combined
change receives the gate's exit 3 for it. With #293 `1e0ed895` and the pinned
rule, the file is `indeterminate`. Its structure tree is a fence without
a language at line 55, annotated as `path   # description`. The gate
reads such a block as possible shell code with a comment and cannot
decide. This is not a pass. The dual review in #291 records it as an
indeterminate count and refuses approval until the file changes. The
report keeps the path and the reason, which makes the examination
traceable.

Observed on copies of the file:

| Copy | Gate result |
| --- | --- |
| Unchanged | `indeterminate`, block at line 56 |
| Fence labelled `text` | `indeterminate`, same reason |
| Annotation separator `# ` replaced by `— ` on the 45 tree lines | `clean` |
| `rm -rf build  # cleanup` in a `text` fence | `indeterminate` |
| `make build  # why` in an unlabelled fence | `indeterminate` |
| `make build  # why` in a `bash` fence | `violations`, comment at line 4 |

A label cannot make a comment valid: a `text` block is still probed. The
gate's hint "declare its language" does not resolve this block, because
`text` is probed too and `bash` would report the annotations as comments.
That hint belongs to #293 and is left unchanged during its review.

Recommendation, not applied here: in a separate lot after the reviews of
#291, #292 and #293, write the tree annotations with `— ` instead of `# `.
The tested copy changes only that separator on lines 56 to 101 and keeps
every path and description. It needs no exception, no label and no
change to the rule or the gate. Applying it now would touch a file that
the three lots under review also change.

## Activation for LaFamille, 2026-12-22 (#296)

### Decisions

* Rule provider: the PDD already installed for the consumer, at
  `$HOME/.local/share/pdd-pilote/current/bin/pdd`, is a required
  prerequisite. Its `pdd rule --sha256` must print the manifest's rule digest,
  and `SHIPGUARD_RULE_SHA256` is set to that digest, so the gate reports
  `rule: verified` or refuses. Alternative rejected: a provider script in the
  bundle. It would duplicate PDD, need an interpreter line (itself a
  finding under the rule), and the reference PDD 0.3.4 `c0315e82` already
  prints the same digest `5b8b5a7a…` as the pinned producer `60c98271`.
* PyYAML: the pure-Python source of PyYAML 6.0.3, pinned by the sha256 of
  its PyPI archive, is installed in `analyzers/python_modules/` with its
  `LICENSE`, by `install-python.mjs`. The release build runs it after
  `npm ci`. The Python analyzer runs `python3 -I -B`. Alternative rejected:
  reading PyYAML from the machine. A clean YAML file was `unavailable` in an
  empty `HOME`, and a module planted in `PYTHONPATH` or the user site ran
  inside the check (`failed` on `b93f594b`, `clean` now).
* Write hook: refuses before the write and fails explicitly after it, as
  recorded in D21 of the zero-comment gate specification.

### Method with an attestation

Run [Stage release evidence](release-evidence.md#stage-and-verify) on the
tag, then `release_evidence.py verify` as described above. It needs a `gh`
that accepts `gh attestation verify --signer-digest`: gh 2.62.0 on Dev
refuses it, gh 2.103.2 on Prod accepts it. A consumer verifying with
`--cert-identity`, which gh 2.62.0 accepts, binds the workflow identity
instead of the signer digest.

### Method without an attestation

When no attestation can be obtained, for example while Actions is disabled
on the repository, the provenance is only the reviewed commit fetched from
GitHub. The status is "candidate, not attested". Nothing is presented as
attested.

```bash
COMMIT="${COMMIT:?set the reviewed full sha}"
DEST="$HOME/.local/share/shipguard-pilote/$COMMIT"
git clone https://github.com/bacoco/ShipGuard.git "$DEST/source"
git -C "$DEST/source" checkout --detach "$COMMIT"
test "$(git -C "$DEST/source" rev-parse HEAD)" = "$COMMIT"
test -z "$(git -C "$DEST/source" status --porcelain)"
git clone https://github.com/bacoco/progressive-disclosure-documentation.git "$DEST/pdd"
git -C "$DEST/pdd" checkout --detach "$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["rule"]["commit"])' "$DEST/source/release/inputs.json")"
(cd "$DEST/source" && python3 scripts/release_evidence.py build "v$(python3 -c 'import json; print(json.load(open("plugins/shipguard/.claude-plugin/plugin.json"))["version"])')" "$COMMIT" "$DEST/out" --pdd "$DEST/pdd")
mkdir "$DEST/install" && tar -xzf "$DEST/out/shipguard-bundle.tar.gz" -C "$DEST/install"
"$HOME/.local/share/pdd-pilote/current/bin/pdd" rule --sha256
```

The build checks the source fingerprint of the analyzers, installs the
dependencies with the integrity of `package-lock.json` and the sha256 of
`python-dependencies.json`, and runs the bundle probe (JavaScript, YAML,
Markdown, wrong digest). The last command must print the manifest's rule
digest. Then, in the consuming session:

```bash
export SHIPGUARD_PDD="$HOME/.local/share/pdd-pilote/current/bin/pdd"
export SHIPGUARD_RULE_SHA256="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["components"]["rule"]["sha256"])' "$DEST/out/shipguard-manifest.json")"
export SHIPGUARD_ANALYZERS="$DEST/install/analyzers"
export SHIPGUARD_WRITE_GATE=1
```

The gate and the hook run from `$DEST/install/plugins/shipguard`. Session
hooks run from the installed plugin. Installing it from
`$DEST/install` (both marketplaces are in the bundle) follows the
coordinated window of `AGENTS.md`, then `/hooks` review in Codex.

### Rehearsal on `69096b4`, Dev, 2026-12-22

Clones fetched from GitHub, ShipGuard `69096b46` and producer `60c98271`,
Node 22.14.0, npm 10.9.2, Python 3.9.6, gh 2.62.0.

| Step | Result |
| --- | --- |
| `release_evidence.py build v2.18.7 69096b46…` | exit 0, "Provenance has not been verified", both clones clean |
| Bundle | 5,975,695 bytes, `0a0fc6ae6f28eab6d4c7c362e7f48d34db55e4668714923253baf5f8755dbc08` |
| Components | plugin 2.18.7 `be218234…`, analyzers 0.13.0 `844297d4…`, rule 1.0.0 `5b8b5a7a…` at `60c98271` |
| Licenses | each of the 8 npm packages keeps its license file; `python_modules/PyYAML-LICENSE` |
| Reference PDD, empty `HOME` | `rule --sha256` prints `5b8b5a7a…` |
| Gate from the extracted bundle, empty `HOME`, outside any repository | `.mjs`, `.py`, `.yaml`, `.md`, `.sh`: clean files exit 0, files with a comment exit 1, rule `verified`, analyzers 0.13.0 |
| Hook `PreToolUse` `Write` with a comment | `permissionDecision: "deny"`, file not created |
| Hook `PreToolUse` `Write` clean | silent |
| Hook `PostToolUse` on a file with a comment | `decision: "block"`, file unchanged |
| Hook with an absent `pdd` | `deny`, "the check could not run" |
| Method without an attestation, both blocks run as written, `DEST` in a temporary directory | exit 0; second build gives the same bundle `0a0fc6ae…` and components; `rule --sha256` prints `5b8b5a7a…`; the four variables set |

The rehearsal above built plugin 2.18.7. Review B rebuilt the 2.19.0 head
`ff53fc1f` twice: the components and the uncompressed tar were identical,
but the archives differed (`178c5ffa…` with Python 3.12, `596d2f48…` with
Python 3.9) by the gzip header byte that names the operating system. To
compare whole archives, build with the same Python. Otherwise compare the
components of the manifests, as `check_bundle` does.

### Publication prerequisites checked on Dev

| Item | State |
| --- | --- |
| GitHub Actions on the repository | disabled according to the global control's API check; `release-evidence.yml` has never run; settings unchanged |
| Workflow actions | pinned by full sha: checkout `11d5960a`, setup-node `49933ea5`, upload-artifact `ea165f8d`, download-artifact `634f93cb`, attest `1e69f48a` |
| Workflow scripts | `check-consistency.mjs`, `test_release_evidence.py`, `release_evidence.py`, `check-release-components.mjs`, `release-rule.cjs` present and passing locally |
| Lockfiles | `package-lock.json` (integrity per package); PyYAML archive sha256 in `python-dependencies.json` |
| Rule pin | `release/inputs.json` rule 1.0.0 `5b8b5a7a…` at `60c98271`, analyzers 0.13.0 `b2c3efaa…` |
| Tag | none; `prepare-release.mjs` then tag after merge, on the owner's signal |
| `gh` | `release_evidence.py verify` uses `--signer-digest`, refused by gh 2.62.0 on Dev and available on Prod (gh 2.103.2). The consumer's own check with `--cert-identity` works with gh 2.62.0 |
| Not verified | a live Claude Code or Codex session obeying the hook answers; the workflow on GitHub |
