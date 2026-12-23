# Task Review Protocol Decisions (PR-04, #289)

## Context and goal

Starting from `origin/main` at `c198d4bf`, issue `#289` requests two task-specific review skills and a machine-verifiable contract for a single immutable candidate snapshot, preserving the existing repository-wide audits (`sg-code-audit`, `sg-logic-audit`, `sg-process-check`, `sg-test-audit`, `sg-change-report`).

## Decisions recorded

### 1. Standalone module and CLI (`plugins/shipguard/task-review/`)

- **Before:** No task-scoped dual-review contract or standalone bundle/seal/leak CLI existed; `plugins/shipguard/cli/shipguard.mjs` owned deterministic visual/audit CLI behavior and `plugins/shipguard/hooks/` owned hooks.
- **Options considered:**
  1. Add subcommands directly into `plugins/shipguard/cli/shipguard.mjs`.
  2. Create a separate zero-dependency module and CLI under `plugins/shipguard/task-review/` (`contract.mjs`, `cli.mjs`, `task-review-smoke-test.mjs`).
- **Chosen:** Option 2.
- **Reasons:** Avoids merge conflicts with parallel work on the main CLI/hooks (`#288`) and release evidence (`#290`), keeps the contract independently consumable, and adds zero external dependencies.
- **Rejected:** Option 1 risks direct conflicts on `shipguard.mjs` while providing no functional advantage for a self-contained protocol.

### 2. Separate assiette digest from verdicts (non-loop guarantee)

- **Before:** Verdicts and review commentary had no formal separation from the reviewed content digest.
- **Options considered:**
  1. Hash the whole review dossier including verdicts and comments.
  2. Hash only the substantive `assiette` (base SHA, tree state including staged/unstaged/untracked/deleted/renamed/mode/generated/committed delta, files, decisions, loaded rules, substantive issue/PR fields, dependencies, contracts, tests, manifest, consumer proofs, and tool binding).
- **Chosen:** Option 2.
- **Reasons:** Publishing a verdict, acknowledgement, or non-substantive comment never alters `assiette_digest`, preventing circular digests and infinite re-review loops, while any substantive change invalidates both verdicts.
- **Rejected:** Option 1 creates circular hashes and infinite re-review loops.

### 3. Material launcher-enforced blinding before exposure

- **Before:** Blinding relied on prompt wording alone.
- **Options considered:**
  1. Prompt instructions telling Agent B not to read rationale before analyzing.
  2. `buildAgentInputBundle()` emitting structurally restricted bundles plus `detectLeak()` blocking sentinels, forbidden keys, URL-encoded/JSON-nested leaks, and issue/PR links/references, gating `agent-b-reconcile` on a verified immutable `sealAnalysis()` digest.
- **Chosen:** Option 2.
- **Reasons:** Prompt instructions cannot prevent accidental exposure through decision logs, author inventories, issue/PR bodies/comments/links, or specialist outputs.
- **Rejected:** Option 1 provides no verifiable blind guarantee.

### 4. Verdict origin separation (`live` vs non-live)

- **Before:** Trial, fixture, and live verdicts shared no explicit certification gate.
- **Chosen:** Any verdict or blind seal whose `verdict_origin` is not `"live"` produces status `"trial_only"` with `approved: false` and `real_approval: false`, exiting `1`.
- **Reasons:** Prevents rehearsal or pilot verdicts from being promoted into real approvals.

### 5. Three canonical skills matching ShipGuard conventions

- **Added:** `sg-task-code-review` (Agent A), `sg-task-algo-review` (Agent B), and `sg-task-specialists` (4 optional non-voting advisory specialists), each with `SKILL.md` and `agents/openai.yaml`.
- **Updated:** Skill counts in `AGENTS.md` and `docs/architecture.md` updated from `23` to `26` canonical skills + `1` deprecated alias to satisfy `scripts/check-consistency.mjs`.
- **Preserved untouched:** `sg-code-audit`, `sg-logic-audit`, `sg-process-check`, `sg-test-audit`, `sg-change-report`, `plugins/shipguard/cli/*`, `plugins/shipguard/hooks/*`, and release scripts.

### 6. Consumer integration refinements (PR #291 follow-up)

- **`write_tracking` defaults to `unknown`:** Missing `write_tracking` in `createSnapshot` or `snapshotFromWorktree` is never assumed `complete`; it blocks with `write_sequence_unknown` and `retroactive_certification_forbidden: true`.
- **Full content binding in `assiette`:** `problem_statement`, `old_code_entries`, `new_code_entries`, `parameters`, and `resources` each have their own SHA-256 digest inside `assiette`. Any mutation fails `verifySnapshotDigest` (if unhashed) or invalidates prior verdicts (`stale_snapshot`).
- **Staging/commit-invariant Git tree capture:** `snapshotFromWorktree` computes `git_tree_oid` and `effective_changes` against `base_sha` using a temporary index and temporary object directory (`GIT_OBJECT_DIRECTORY` + `GIT_ALTERNATE_OBJECT_DIRECTORIES`), keeping the target repository read-only. The same working-tree content produces the exact same `tree_digest` and `assiette_digest` whether unstaged, staged with `git add`, or committed, while remaining sensitive to `base_sha`, untracked files, deletions, renames, and file modes (`core.filemode=true`).
- **Revision-bound proofs:** Replay proofs (`write_tracking`), consumer proofs (`consumer_proofs`), verdicts, and seals carrying `base_sha`, `tree_digest`, `git_tree_oid`, `snapshot_digest`, or `revision` from another revision are rejected.
- **`cycle` semantics:** `cycle` counts corrections performed (`0` initial, `1` after first correction, `2` after second correction). The third refusal (`cycle >= 2`, default `max_cycles: 2`) escalates to `arbitration_required` while keeping the block active.

### 7. Hardening from independent review B

- **Current write-tracking checked independently of content:** `evaluateReviewState` validates `current_snapshot.write_tracking` even when `assiette` is unchanged; `cli.mjs verify` preserves explicit `write_tracking` values in `--live-meta` (including `null` or `lost_unproven`). `complete` and `replayed_proven` reject non-empty `missing_versions` and non-positive `sequence_count`.
- **Substantive seal, explicit origin, chronology, cycle, and revision binding:** `sealAnalysis` and `verifySeal` reject empty `{}` content, require non-empty `decision_points` for Agent B blind analysis, require explicit `verdict_origin` (never defaulting to `live`), validate strict ISO-8601 `sealed_at` and `rationale_exposed_at` with `sealed_at <= rationale_exposed_at`, bind `base_sha`, `git_tree_oid`, `revision`, and `cycle`, and block `trial` seals from opening `agent-b-reconcile` unless `allow_trial: true`.
- **Merged sentinel policy and pre-delivery specialist gating:** `cli.mjs verify` merges `state.sentinels` with `--sentinels` instead of overriding the state policy with an empty list. Both `agent-a` and `agent-b-reconcile` run `verifySpecialistOutput` and block `trial` specialists inside `live` reviews before bundle emission.
- **Evidence sufficiency and `author_egm_inventory` binding:** `evaluateReviewState` requires a valid SHA-256 `rule_sha256`, non-empty `analyzer_versions`, code/file evidence, and non-empty `consumer_proofs`. `author_egm_inventory_digest` is included in `assiette` so edits invalidate prior verdicts (`stale_snapshot`).
- **Structured machine diagnostics:** Error and warning records use structured `{ code, field }` entries with zero prose sentences inside the `.mjs` source.
- **Non-override test accuracy:** The deterministic omitted-5th-decision fixture verifies only that four approving specialists cannot override an injected Agent B rejection; automated model detection of omitted decisions remains unmeasured.

### 8. Hardening from independent review A

- **Sealed `write_tracking` digest (V2):** `write_tracking_digest` is bound into `assiette`, so flipping `write_tracking` from `lost_unproven` to `complete` after snapshot creation fails `verifySnapshotDigest` or invalidates verdicts (`stale_snapshot`).
- **Required `agent_b_blind_bundle` (V3):** `evaluateReviewState` requires a present `agent_b_blind_bundle` matching `target: "agent-b-blind"` and `snapshot_digest`, scanned against sentinels and envelope forbidden keys/links.
- **Code entries bound to actual Git content (V4):** `snapshotFromWorktree` verifies every `new_code_entries` item against the actual working-tree file and every `old_code_entries` item against `base_sha`. Mismatches are bound in `code_entry_mismatches_digest` and block approval; malformed/empty entries are rejected.
- **Mandatory `current_snapshot` for live verification (V5):** `evaluateReviewState` rejects states missing `current_snapshot` (`missing_current_snapshot`), so `cli.mjs verify` without `--repo` cannot silently approve a stale verdict.
- **Strict consumer-proof classification and sensitivity (V6):** `validateTextProofs` restricts `classification` to known classes, requires a non-empty `consumer`, and rejects `operational_resource` proofs whose `with_text_result` and `without_text_result` are identical (`insensitive_consumer_proof`).
- **Specialist independence from author and reviewers (V7):** `evaluateReviewState` and pre-delivery bundle checks reject any specialist sharing `identity_id` or `session_id` with `author`, `agent-a`, or `agent-b`.
- **CLI preserves state policy (V8):** `cli.mjs verify` passes `requireDistinctModelFamilies: true` only when the flag is set and `undefined` otherwise, preserving `state.require_distinct_model_families: true`.
- **Envelope-only forbidden-key/URL checks on blind bundles (V9) and tolerant percent-decoding:** Source file contents (`old_code_entries[].content`, `new_code_entries[].content`, `parameters[].content`, `resources[].content`, `code_excerpt[].content`) remain opaque to forbidden-key and issue/PR-URL checks so legitimate code containing API URLs or JSON keys named `why`/`decisions` is not falsely blocked, while sentinels are always scanned everywhere (including after a stray `%` via `decodePercentSequences`).

### 9. Hardening from second round of independent reviews (A and B)

- **Mandatory live `--repo` in `cli.mjs verify` (B1):** Removed reliance on caller-supplied `current_snapshot` in CLI mode; `verify` requires `--repo` and recomputes freshness directly from the Git working tree (`missing_live_repo` if omitted).
- **Exact blind-bundle projection matching (B2):** `evaluateReviewState` recomputes `makeBlindProjection(snapshot)` and rejects any missing field, extra key (such as an injected author note), or altered code/parameter/resource payload (`blind_bundle_projection_mismatch`).
- **Complete changed-file coverage (B3):** `validateChangedCoverage` requires every non-deleted changed path to appear in `new_code_entries`, `parameters`, or `resources`, and every modified/deleted/renamed old path to appear in `old_code_entries`. `snapshotFromWorktree` checks `parameters` and `resources` against disk just like `new_code_entries`.
- **Consumer-proof provenance and `pure_explanation` sensitivity (B4):** `validateTextProofs` rejects `simulated: true`, requires explicit `verdict_origin: "live"` and `evidence_kind: "measured"`, requires revision binding, and rejects `pure_explanation` entries whose removal alters output (`pure_explanation_changes_output`).
- **Strict `write_tracking` binding and replay artifact (B5):** `complete` and `replayed_proven` both require matching `base_sha`, `tree_digest`, and `git_tree_oid` (when present) and preserve non-array `missing_versions` so invalid types fail with `invalid_missing_versions_type`. `replayed_proven` rejects all-zero `replay_proof_digest` and requires a matching `replay_proof` object with at least two version entries.
- **Cycle, specialist independence, and CLI parity:** Verdicts require explicit non-negative `cycle`; specialists must match the active `cycle` and be distinct from `author`, `agent-a`, and `agent-b` before delivery; `check-leak` unwraps `bundle` envelopes and shares `BLIND_CODE_CONTENT_PATHS` (now including `$.tests[]`); boolean flags (`--require-distinct-families`, `--allow-trial`) parse strictly; optional `--expected-rule-sha256` detects mismatched rule digests and all-zero `rule_sha256` is rejected.

#### Interface changes for orchestrators

- `cli.mjs verify` now strictly requires `--repo <path>` (fails with exit `1`, `missing_live_repo` if omitted).
- `cli.mjs bundle` accepts `--author <file>` (and checks `snapshot.author` automatically when embedded) to reject author-as-specialist before delivery.
- `cli.mjs snapshot` and `cli.mjs verify` accept optional `--expected-rule-sha256 <hex>`.
- `write_tracking` (`complete` / `replayed_proven`) requires `base_sha`, `tree_digest`, and `git_tree_oid` (when present); `replayed_proven` additionally requires `replay_proof` matching `replay_proof_digest`.
- `consumer_proofs[]` entries require `verdict_origin: "live"`, `evidence_kind: "measured"`, `simulated !== true`, and at least one revision binding field (`base_sha`, `tree_digest`, `git_tree_oid`, `snapshot_digest`, or `revision`).
- Verdicts require an explicit non-negative integer `cycle`.
- `--require-distinct-families` and `--allow-trial` accept only `true` or `false` (exit `3` otherwise).

### 10. Hardening prepared for round-3 review B (author binding, replay proof, consumer proofs, decisions, and gate receipt)

- **Author bound in `assiette` and compared across all three sources:** `author_digest` is hashed into `assiette`; `evaluateReviewState` requires `snapshot.author` and rejects disagreements between `state.author`, `snapshot.author`, and `current_snapshot.author` (`author_snapshot_mismatch`, `author_live_mismatch`). `cli.mjs verify` preserves `snapshot.author` unless `--live-meta` supplies a different `author`, which invalidates the snapshot.
- **Strict `replay_proof` and anti-simulation checks:** `replayed_proven` rejects `simulated: true`, requires explicit `verdict_origin: "live"`, checks optional `evidence_kind === "measured"`, enforces unique version IDs (`duplicate_replay_proof_versions`), and requires `sequence_count === versions.length` (`replay_proof_count_mismatch`). `complete` also rejects `simulated: true` and non-live `verdict_origin`. Verdicts and seals reject `simulated: true` even when `verdict_origin === "live"`.
- **Measured consumer proofs, required decisions, and deterministic gate receipt:** Every consumer proof requires non-empty `fragment` and `consumer`, plus measured evidence (`with_text_result` + `without_text_result` for `operational_resource` / `pure_explanation`, or `with_text_result` + `without_text_result` / `validation_result` with `status: "ok"` for `parameter` / `executable_code` / `structural_contract`). `snapshot.decisions` must be non-empty. `gate_result` (bound into `assiette` as `gate_result_digest` and accepted via `--gate-result` in `cli.mjs verify`) must be `live`, non-simulated, `exit_code: 0`, `status: "clean"`/`"pass"`, zero violations, zero uncovered, and bound to exact `base_sha`, `tree_digest`, `git_tree_oid`, `rule_sha256`, and `analyzer_versions`.

#### Additional interface requirements for orchestrators

- `snapshot.author` (`{ identity_id, session_id }`) is required and bound into `assiette.author_digest`.
- `replay_proof` requires `verdict_origin: "live"`, `simulated !== true`, unique `versions[].version`, and `sequence_count === versions.length`.
- `consumer_proofs[]` entries require non-empty `fragment`, `consumer`, and measurement evidence (`with_text_result` + `without_text_result`, or `validation_result` with `status: "ok"` for non-text classes).
- `snapshot.decisions` must be non-empty.
- `gate_result` is required on `snapshot` or `state` (or via `cli.mjs verify --gate-result <file>`) with `status: "clean"`, `exit_code: 0`, `verdict_origin: "live"`, `simulated !== true`, `violations: []`, matching `base_sha`, `tree_digest`, `git_tree_oid`, `rule_sha256`, and `analyzer_versions`.

### 11. Hardening from round-3 review A (R1–R3 and reserves)

- **Candidate-level proof binding (R1):** `validateTextProofs` no longer accepts `base_sha` alone or `revision === base_sha`; every proof must carry `tree_digest`, `git_tree_oid`, `snapshot_digest`, or a `revision` matching one of those three candidate digests (`consumer_proof_missing_candidate_binding`).
- **Decision-log files withheld from blind view without content exposure (R2):** Added `withheld_from_blind` (`[{ path, sha256, reason }]`, hashed in `assiette.withheld_from_blind_digest`), verified against disk bytes by `snapshotFromWorktree` and restricted to non-code files with enum `reason` (`decision_log`, `author_rationale`, `issue_pr_record`, `egm_inventory`). Entries cannot embed `content`, cannot overlap exposed entries, and satisfy coverage while keeping rationale hidden from `agent-b-blind`.
- **Restored and expanded regression coverage (R3):** Restored tests for `seal_after_exposure`, mismatched `new_code_entries` / `old_code_entries` / `parameters`, missing old/new coverage, and tampered `replay_proof_digest`.
- **Reserves closed:** `isSimulatedFlag` rejects non-false `simulated` values including string `"true"` on proofs, verdicts, seals, `write_tracking`, `replay_proof`, and `gate_result`; `GIT_MAX_BUFFER` raised to 64 MiB so files > 1 MiB in `base_sha` compare cleanly; specialists must have distinct `identity_id` and `session_id` from each other (`duplicate_specialist_identity`, `duplicate_specialist_session`).

#### Additional interface notes for orchestrators

- `consumer_proofs[]` must include at least one candidate-level binding (`tree_digest`, `git_tree_oid`, or `snapshot_digest`, or `revision` matching one of those).
- Changed non-code decision/rationale files may be declared in `withheld_from_blind: [{ path, sha256, reason }]` (no `content` field; non-code extensions only; `reason` in `decision_log | author_rationale | issue_pr_record | egm_inventory`).
- `simulated` must be absent or strictly boolean `false` everywhere.
- Multiple specialists must each use a unique `identity_id` and `session_id`.

### 12. Hardening from round-4 reviews A and B (real gate report, allowlist, raw field preservation)

- **Consume real `shipguard/zero-comment-gate/1` reports (review A D1, review B):**
  - **Before:** `validateGateResult` validated a custom self-declared receipt (`status`, `exit_code`, `verdict_origin`, `tree_digest`), which could approve a file containing `// note` while rejecting a real `zero-comment-gate` report.
  - **Options considered:** (1) Keep both custom and gate schemas, or (2) require the real `shipguard/zero-comment-gate/1` schema exclusively, checking `exit === 0`, pinned `rule.sha256` (and `rule.status === "verified"` when pinned), `analyzers.name === "pdd-analyzers"` with `status === "ran"`, zero violations/uncovered/stale counts in `summary`, and every changed non-deleted file present in `files` with a `sha256` equal to current bytes on disk.
  - **Chosen:** Option 2. Option 1 would preserve a hand-crafted receipt bypass. `cli.mjs verify` accepts `--gate-result <file>`, optional `--run-gate` / `--gate-cli <path>`, and `--rule-sha256` as an alias for `--expected-rule-sha256` (rejecting conflicting values).
- **Allowlist for `withheld_from_blind` (review A D2):**
  - **Before:** Extension blacklist allowed withholding `src/limits.json`, extensionless executable `bin/tool`, `.yaml`, workflows, and `SKILL.md`.
  - **Chosen:** Strict allowlist (`docs/decisions/`, `docs/pdd/`, `.pdd/` with `.md`/`.markdown`/`.json`, or root `docs-decision.{json,md}` / `*.decision.{json,md}`, always excluding `SKILL.md`). Rejects any executable mode (`0o111` on disk or in Git tree) and any `#!` shebang header.
- **Preserve raw provenance fields before validation (review B):**
  - `normalizeWriteTracking` now preserves `simulated`, `verdict_origin`, and raw `replay_proof` entries instead of stripping them, preventing `--live-meta` with `simulated: true` / `verdict_origin: "trial"` from passing.
  - `validateWriteTracking` checks every entry of `replay_proof.versions[]` for `simulated` (`simulated_replay_proof_version`) and non-`live` `verdict_origin` (`non_live_replay_proof_version`).
  - `validateGateResult` rejects `stale` flags at top level, summary, and file level (`stale_gate_result`).
  - `evaluateReviewState` rejects empty or non-substantive `snapshot.decisions[]` entries (`invalid_decision_entry`).
- **Non-blocking items from review A:**
  - All read-only `git` commands in `snapshotFromWorktree` (`rev-parse`, `status`, `show`) now run with `GIT_OPTIONAL_LOCKS=0`.
  - Added dedicated negative tests for `duplicate_specialist_session` and `replay_proof_revision_mismatch`.
  - Added `--rule-sha256` alias on `snapshot` and `verify`.

### 13. Limits and remaining checks

- `plugins/shipguard/task-review/` validates the deterministic contract and inputs supplied by a caller/orchestrator; it does not by itself launch isolated model sessions or enforce OS-level filesystem sandboxing across external agents.
- Real multi-model pilot measurements (latency, cost, detection rate, false alarms) for the four optional specialists remain unmeasured and are documented as a separate evaluation step.
- Zero comments, headers, and shebangs are enforced on the three `.mjs` files under `plugins/shipguard/task-review/`; `cli.mjs` is invoked explicitly via `node plugins/shipguard/task-review/cli.mjs`.

### 14. Corrections from the reviews A and B of `2d44bb39`

The `2d44bb39` column records the reviews' observations, confirmed by the mutation checks below and by the junction replay recorded on the PR. The smoke test carries every case of the "Now" column, with fictional content.

| Case | `2d44bb39` | Now |
|---|---|---|
| `src/guard.mjs` renamed to `docs/decisions/guard.md`, only the new path withheld (A1) | approved; B never sees `src/guard.mjs` | `missing_old_code_entry_coverage` for `src/guard.mjs` |
| Rename inside `docs/decisions/`, new path withheld | approved | unchanged: approved |
| `docs/pdd/AGENTS.md`, `docs/decisions/CLAUDE.md` withheld (A2) | approved | `withheld_path_not_allowlisted` |
| `docs/pdd/limites.json`, `docs-decision.json`, `*.decision.json` withheld (A2, B1) | approved | `withheld_path_not_allowlisted` |
| Withheld Markdown holding a fenced (```` ``` ````, `~~~`) or indented code block (B1) | approved; the block is absent from the blind bundle | `withheld_file_contains_code` |
| Withheld Markdown with lists, nested lists and inline code | approved | unchanged: approved |
| `--run-gate=true` with `--gate-result`, or with `gate_result` in `--live-meta` (A3, B2) | the supplied report wins, the gate does not run | exit 3, `conflicting_gate_inputs` |
| Report supplied by the caller, gate not run by `verify` (B2) | `approved`, `real_approval: true` | `gate_not_run_by_verify`, not approved |
| `--run-gate=true`, the gate run reports a violation while the state holds a clean report | not tested | refused with the gate's violation |
| Change that only deletes files, old code shown (A4) | refused: no report possible | approved without a gate run; refused if the old code is missing |
| Report from an older analyzer version than the one bound | not tested | `gate_analyzer_versions_mismatch` |

- **Renames.** Choice: the old path of a rename must be in `old_code_entries` unless the old path itself passes the withheld allowlist. Rejected: keeping the exemption on the new path, which hid deleted code.
- **What may be withheld.** Choice: Markdown only, under `docs/decisions/`, `docs/pdd/`, `.pdd/`, or `docs-decision.md` and `*.decision.md` at the root; never an agent instruction file (`SKILL.md`, `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md`, `GEMINI.md`, `copilot-instructions.md`). JSON is no longer withheld: no decision-record JSON format exists in ShipGuard, PDD or Skills, and a JSON file can be read at run time. Rejected: a JSON schema of "recognised decision records", which does not exist yet and would be invented here.
- **Code inside a withheld Markdown.** Choice: block withholding when the file has a fence (```` ``` ```` or `~~~`, also inside quotes and list items) or a line indented by four spaces or a tab that is not a list item. The author then shows the file to B or moves the code out. Rejected: projecting the code fragments into the blind bundle, which needs a CommonMark parser in a module that has no dependency, and still leaves the prose lines; reusing the gate report, whose schema does not list Markdown code regions. The check is deliberately wider than CommonMark: a deeply nested list item continued by an indented paragraph is also refused for withholding, never for review.
- **Gate provenance.** Choice: `verify` runs the gate itself on every remaining changed file before a real approval, and reports `gate_run` (`ran_by_verify`, file count, `gate_cli` path and its SHA-256). A supplied report alone yields `gate_not_run_by_verify`. Supplying a report and asking for a run is contradictory and exits 3. Rejected: preferring the supplied report (the bypass both reviews found); silently ignoring it, which hides a caller error. `--gate-cli` stays: the path and the SHA-256 of the program used are in the output, but this binds bytes and does not authenticate the gate.
- **Deletions.** Choice: with no remaining changed file, the gate has nothing to read, so no report is required; old-code coverage still applies.
- **Tests and mutation checks.** In a throwaway copy, reverting each rule made `task-review-smoke-test.mjs` fail: rename exemption, JSON allowed, `SKILL.md`-only exclusion, fence check, indented-code check, deletion exemption, contradiction check, run requirement, run replaced by the supplied report, analyzer version check (10 of 10). The unmodified copy passes.
- **Not changed, decision for the requester.** Review A asked for an explicit, recorded examination when the gate returns 3 (`uncovered`, `indeterminate`, `invalid`), never for `violations`. Today that is a final refusal, and the only way through is to change the content. The PDD rule says an unanalysable format is never green by default and forbids any exemption or emergency path. A recorded human examination would be a new exception path; it is left for the requester to decide. Options: keep the refusal (current); a recorded examination that never yields `real_approval` but lets a human finish; extend analyzer coverage (`.toml`, `Dockerfile`, multi-line YAML) in `pdd-analyzers`.
- **Command examples in `SKILL.md` (requested by the owner after `f74b3260`).** Before: the shell blocks of `sg-task-algo-review` (3 commands) and `sg-task-specialists` (1 command) wrote placeholders as `--snapshot=<snapshot.json>`; `bash -n` read `<` as a redirection and failed, so the gate reported both files `invalid` (exit 3). Choice: quote each placeholder, `--snapshot="<snapshot.json>"`. The names, the order and the `--key=value` form are unchanged, and the shell passes the same argument as before: the four commands give identical argument lists once the shell removes the quotes. Rejected: shell variables such as `"$SNAPSHOT"`, which would rename the placeholders; changing the fence language to `text`, which would hide commands that agents run. After: `bash -n` passes on the four commands, the three task-review `SKILL.md` files are `clean` with the rule pinned, and `check-leak` run from the specialists example with real files exits 0.
### 15. Corrections from the reviews A and B of `a8be023d`

The `a8be023d` column was replayed on a throwaway merge of `a8be023d` and #293 `f5067b06` (real gate, rule pinned `5b8b5a7a…64d0`, Node 22.14.0); the "Now" column on the same merge with this commit. Content is fictional, except the PDD journal, copied from progressive-disclosure-documentation `32346892` as the review did.

| Case | `a8be023d` | Now |
|---|---|---|
| `forced.js` ignored by `.gitignore`, added with `git add -f`, holds `// visible` (B1) | `effective_changes` holds only `app.js`; approved, `real_approval: true` | `A forced.js` listed, gate run on it, refused (`gate_violations_present`) |
| Same index committed, base unchanged | tree after commit differs from the snapshot tree | snapshot tree equals the committed tree |
| Withheld `docs/decisions/demo.md` with `>     console.log(42)`, run by `app.js` (B2) | approved | `withheld_file_contains_code` |
| Withheld quote and nested list without code | approved | unchanged: approved |
| PDD journal `pdd.decision.v1` in `resources` (B3) | blind bundle built with the options and reasons; approved | bundle refused and verdict blocked: `decision_log_in_blind_input` |
| Same journal withheld at `docs/decisions/<id>/0001.json` | `withheld_path_not_allowlisted` | approved; the journal is not in the blind bundle |
| Other JSON (`{"max": 9}`) withheld at that path | `withheld_path_not_allowlisted` | `withheld_file_contains_code` |
| `--require-distinct-families=true`, A without `model_family` (B, other reservation) | approved, warning | `model_family_missing`, not approved |
| `--gate-cli` printing a clean report for `echo ok # note` (A, blocking) | approved, `real_approval: true` | approved, `real_approval: false`, `gate_not_bundled` |
| `SHIPGUARD_ANALYZERS` pointing to a copy of the package, clean file (A) | `real_approval: true` | `real_approval: false`, `gate_not_bundled` |
| Shipped gate, clean file / file with a comment | approved, `real_approval: true` / blocked | unchanged |

- **Index.** Choice: the temporary index still starts from `HEAD` and the real index is never written; every path present in the real index and on disk is then added with `git add -f`, before `git add -A`. A forced addition is therefore reviewed, and the snapshot tree equals the tree of a commit of the same index. Rejected: copying the real index file, which carries split-index and extension state the temporary object store does not have.
- **Containers.** Choice: an indented code block is also recognised after blockquote markers (`>`, nested) and after a list marker followed by five or more spaces, the CommonMark positions of an indented block inside those containers. Lists and quoted prose stay allowed. Rejected again: a CommonMark parser in this dependency-free module.
- **PDD journal.** Decision 14 stated that no decision-record JSON format existed; that was wrong: PDD writes `pdd.decision.v1` under `docs/decisions/<id>/<n>.json`. Choice: content whose top-level `schema` is `pdd.decision.v<n>` is a decision journal. It may be withheld only at that path layout and only if its content is such a journal; shown in a code, parameter or resource entry it blocks the blind bundle and the verdict. Other JSON stays non-withholdable. Rejected: allowing JSON under `docs/decisions/` by path, which would let any data be hidden.
- **Families.** Choice: when distinct families are required, a missing family is an error, not a warning. Without the option, the warning is unchanged.
- **Gate provenance.** Choice: `real_approval` requires that the program run has the SHA-256 of the gate shipped next to `task-review` and that its report names the shipped analyzer directory. Other programs still run and can give `approved`, never `real_approval`; `gate_run.bundled_gate` says which. The rule program (`SHIPGUARD_PDD`) is not bound: the gate hashes the rule text itself and compares it to the pinned digest. Rejected: refusing `--gate-cli`, which would stop trials with another gate.
- **Proof of two reviews, decision for the requester (review A).** Option (a) is applied: the documentation now states that `real_approval` checks the consistency of declared records (author, A, B, seals, gate run) with each other and with the tree, and does not authenticate who wrote them. Option (b), binding each verdict to evidence a third party can check (a PR review comment, a host session id), changes the contract and needs the requester's decision; it is not applied. The field name is unchanged, because consumers read it.
- **Tests and mutation checks.** In a throwaway copy, disabling each rule made `task-review-smoke-test.mjs` fail: forced index entries, container indentation, journal in a snapshot entry, journal in the blind bundle, journal path, journal content, missing family, shipped gate (8 of 8). The unmodified copy passes. With #291 alone the shipped gate is absent, so the CLI test checks the refusal of `real_approval` with a fixture gate; the replay above runs the real gate on the merge.
### 16. Corrections from review B of `4cd0380d`

Goal set by the requester: B does not receive the author's justification before its analysis, and reconciliation checks the right decision. Replayed on throwaway merges with #293 `675809a0` (real gate 0.8.0, rule pinned, Node 22.14.0): `b2fc760f` for `4cd0380d`, `8c4ca9f8` for this commit; the PR-04 record is the real file, the journal is #10's `0001.json`, other content is fictional. The same cases are in `task-review-smoke-test.mjs`.

| Case | `4cd0380d` | Now |
|---|---|---|
| `docs/decisions/task-review-pr04.md` or `docs/decisions/demo.md` (reason, PR link) given as a resource | delivered whole in the blind bundle; approved | bundle refused and verdict blocked: `decision_log_in_blind_input` |
| JSON without schema holding `rationale` and `pr_ref`, given as a resource | delivered; approved | `decision_log_in_blind_input` |
| JSON data with `max`, `label`, `why`, `decisions`; Markdown resource outside decision paths | delivered | unchanged: delivered |
| PDD journal withheld, `decisions` = `[{"id":"D1","title":"Greeting"}]` | reconciliation carries only D1; approved | `withheld_decision_log_unbound` |
| Journal withheld, its exact JSON in `decisions` | `invalid_decision_entry` | accepted; the options and reasons reach reconciliation |
| Journal withheld, `decisions` entry with its `id`, `version`, file `sha256` and the same `options` | approved, no binding checked | approved, bound |
| Same id with a changed reason, or another id | approved, no binding checked | `withheld_decision_log_unbound` |

- **Before the seal.** Choice: an entry delivered to B is refused when it is a decision document: its path may be withheld (decision folders, `docs-decision.md`, `*.decision.md`), it is a PDD journal, or it is JSON with an author key at any depth (`rationale`, `justification(s)`, `author_rationale`, `rejected_reasons`, `alternatives_narrative`, `author_intent`, `decision_ref(s)`, `decision_records`, `issue_ref`, `issue_body`, `issue_comments`, `pr_ref`, `pr_body`, `pr_comments`). Effect on an author: such a file must be withheld if allowed, or shown after the seal; a data file that really needs one of these keys cannot be reviewed blind and must be renamed or reviewed openly. The generic keys `why` and `decisions` stay allowed in data, as decision V9 requires. Rejected: scanning every content for all forbidden keys, which refuses ordinary code and data (V9); scanning prose, which has no reliable marker.
- **After the seal.** Choice: each withheld PDD journal must be bound to a `decisions` entry by `id`, `version` and either the file `sha256` or identical content, with the same `options` (titles, choices, reasons). The raw journal is now a valid `decisions` entry. Rejected: copying the journal into the reconcile bundle automatically, which would bypass the author's declared decisions; binding Markdown decision logs, which have no identity or version field.
- **Limits.** A Markdown decision log is not bound to `decisions`; the check is for PDD journals only. `real_approval` still checks declared records, not who wrote them (decision 15).
- **Tests and mutation checks.** In a throwaway copy, disabling the decision-document check (path, then author keys), the journal binding, or the raw-journal acceptance makes `task-review-smoke-test.mjs` fail. The unmodified copy passes.
- **Limits.** A withheld Markdown prose line can still be read by code at run time; only B's reading of the exposed code can find such a reader. The gate's `inventory` entries are not yet carried into the verdict. One Mac, Node 22.22.0, no real model session; verdicts, seals and proofs are fixtures.

### 17. Corrections from reviews A of `4cd0380d` and `26ec45fc`, and review B of `26ec45fc`

Goal set by the requester: B does not receive the author's justification before its analysis, and reconciliation checks the right decision. Each case was replayed on two throwaway merges with #293 `5d17daa2`, using the real gate 0.9.0, the pinned rule and Node 22.14.0: `b8150366` for `26ec45fc`, and `627b50ad` for this commit. The journal is #10's `0001.json`; the other content is fictional. The same cases are in `task-review-smoke-test.mjs`.

| Case | `26ec45fc` | Now |
|---|---|---|
| `echo ok # note`, every step run under `NODE_OPTIONS=--import evil.mjs`, where `evil.mjs` rewrites the shipped gate's report to clean (A) | approved, `real_approval: true`, `bundled_gate: true` | blocked: the gate runs without `NODE_*`, so its real report is not clean |
| Journal withheld; its summary in `decisions[0]`; the same summary as `docs/decisions/choice.json` in `resources` (B) | blind bundle built with options and reasons; approved | bundle refused and verdict blocked: `decision_copy_in_blind_input`; reconcile bundle refused |
| JSON resource holding the declared options, one option or one option reason | delivered | `decision_copy_in_blind_input` |
| `docs/decisions/limits/0001.json` = `{schema, id, version, content: {options: []}, max: 9}` withheld; bound in `decisions`; `run.sh` prints 9 (A) | approved, `real_approval: true` | `withheld_file_contains_code` |
| `{"schema": "pdd.decision.v1", "max": 9}` withheld | `withheld_decision_log_unbound` | `withheld_file_contains_code` |
| Journal withheld, `decisions` = `[{"id":"D1","title":"Greeting"}]`, reconcile bundle requested with a valid seal | reconcile bundle emitted | `reconcile_blocked_decision_log_unbound` |
| Real journal withheld with its summary or raw form in `decisions`; JSON data resource `{"max": 9, …}`; clean change | approved | unchanged: approved |

- **Gate environment.** Choice: `verify` removes every `NODE_*` variable before it starts the gate. A preload can no longer run inside the gate whose SHA-256 is checked. Rejected alternative: refusing `real_approval` whenever `NODE_OPTIONS` is set. That would block people who set it for unrelated reasons, and it would not cover other loader variables.
- **Journal shape.** A withheld JSON file counts as a PDD journal only when it has exactly the top-level keys `schema`, `id`, `version`, `recorded_at`, `base_commit`, `author`, `reason` and `content`. The types must match: `version` is a positive integer, `content.options` is an array. `content` may hold only journal fields; these are the keys of `revision` in PDD's `decisions.json` at `32346892`. Any other JSON is data and cannot be withheld. Rejected alternative: validating against the full PDD schema, which would require a schema validator or the pinned PDD resource at review time.
- **Structured copy.** A JSON entry shown to B is refused when, at any depth, it contains a declared decision, its options array, one option or one option reason. The check runs when the blind bundle is built and again at the verdict. Rejected alternatives: withholding every JSON file, or reading prose for paraphrases. The first refuses data; the second has no reliable marker.
- **Reconciliation.** The reconcile bundle is refused while a withheld journal is unbound, a decision document or copy is exposed, or a withheld file is code or has changed. A seal therefore never leads to a reconcile bundle that carries the wrong decision.
- **Tests and mutations.** In a throwaway copy, each of these 9 changes makes `task-review-smoke-test.mjs` fail:
  - removing the `NODE_*` filter;
  - removing the key-set check, the content-key check or the version-type check;
  - removing the copy check at the bundle or at the snapshot;
  - removing nested search or reason matching;
  - removing the reconcile refusal.

  The unmodified copy passes.
- **Limits.**
  - A paraphrase of a reason, a copy in Markdown or code, or a reason split across values is not detected. Only B's reading can find it.
  - A program can still read a withheld journal at run time.
  - A data file that must contain a declared option reason verbatim cannot be reviewed blind.
  - `real_approval` still checks declared records, not who wrote them.

### 18. Corrections from review B of `a83c106f`

Goal set by the requester: B does not receive the author's choice before its analysis. Data stays whole, and any mix of data and decision is refused before delivery. Replayed on two throwaway merges with #293 `5d17daa2` (real gate 0.9.0, rule pinned, Node 22.14.0): `34b39b3f` for `a83c106f`, and `131330fd` for this commit. The journal is #10's `0001.json`; the other content is fictional. The same cases are in `task-review-smoke-test.mjs`.

| Case | `a83c106f` | Now |
|---|---|---|
| Journal withheld; summary in `decisions[0]`; resource `{id, options: [{title, chosen}]}` (B) | blind bundle built; approved, `real_approval: true` | bundle refused and verdict blocked: `decision_copy_in_blind_input`; reconcile bundle refused |
| Same with `{"Keep": true, "Drop": false}` | delivered | refused |
| An option's exact reason in `problem_statement` (B) | delivered; approved | refused; field `problem_statement` |
| Prose resource that joins the chosen title and its reason | delivered | refused |
| Real journal with `max: 9` added inside `content.options[0]`, declared whole; `run.sh` prints 9 (B) | approved, `real_approval: true` | `withheld_file_contains_code` |
| Journal missing `author`, or `content.state` | accepted as a journal | `withheld_file_contains_code` |
| Real journal, raw or summarized in `decisions`; JSON data `{"max": 9, …}`; `{"buttons": [{"label": "Save", "enabled": true}]}`; clean change | approved | unchanged: approved |

- **PDD schema.** Choice: a withheld JSON file is a journal only when it conforms, at every level, to the `revision` schema of PDD and its `$defs`. The schema is copied unchanged into `plugins/shipguard/task-review/pdd-decision-schema.json`, with its source (`progressive-disclosure-documentation` `32346892`, `src/pdd/resources/decisions.json`, SHA-256 `e17a9cab…534a`). A small validator in `contract.mjs` checks the keywords that schema uses: `type`, `enum`, `required`, `properties`, `additionalProperties: false`, `items`, `minItems`, `maxItems`, `maxLength`, `pattern`, `minimum` and `$ref`. An extra field at any depth, a missing field or a wrong type makes the file data, which cannot be withheld. Rejected alternatives: the key lists of decision 17, which did not look inside options; adding a schema-validator dependency, since the repository has no package and the review contract must stay dependency-free.
- **Delivery to B.** Choice: before the blind bundle is built, at the verdict, and before reconciliation, every field B would receive is checked: `problem_statement` and the content of each code, parameter and resource entry.
  - Refused when it contains an option reason of a declared decision verbatim. Whitespace is collapsed, and only reasons of 12 characters or more count.
  - Refused when, being JSON, it contains a declared decision, its options, one option or one reason.
  - Refused when it contains a projection that pairs a declared option title with a boolean: an object with that title as a value and a boolean field, or with that title as a key and a boolean value.

  Nothing is removed. The original files stay as they are, and the author must withhold or rename before delivery. Rejected alternatives: withholding every JSON file, which would refuse data; detecting paraphrases, which has no reliable marker.
- **Tests and mutations.** In a throwaway copy, each of these 8 changes makes `task-review-smoke-test.mjs` fail:
  - removing nested `additionalProperties`, array-item recursion or `required` from the validator;
  - removing projection detection, reason matching, or the `problem_statement` check at the snapshot or at the bundle;
  - removing title-key detection.
- **Limits.**
  - A paraphrased reason is not detected, nor a reason shorter than 12 characters outside JSON, nor a choice expressed in prose without the reason.
  - A data object that happens to name a declared option title next to a boolean is refused; it must be renamed or reviewed openly.
  - A program can still read a withheld journal at run time.
  - `real_approval` checks declared records, not who wrote them.

### 19. Corrections from review B of `36129350`

Goal set by the requester: B does not receive the author's choice before its analysis. Reason about the structured data that is delivered and consumed, not only about its serialized text. Keep originals whole, and refuse any mix before delivery. Replayed on two throwaway merges with #293 `5d17daa2` (real gate 0.9.0, rule pinned, Node 22.14.0): `9d47ed9d` for `36129350`, and `e2988a6e` for this commit. The journal is #10's `0001.json`; the other content is fictional. The same cases are in `task-review-smoke-test.mjs`.

| Case | `36129350` | Now |
|---|---|---|
| Journal withheld and declared whole; resource `{id, chosen: "<chosen title>"}` (B) | blind bundle exit 0; approved, `real_approval: true` | blind bundle refused, verdict blocked: `decision_copy_in_blind_input` |
| Reason `Avoid the "delayed" state in the queue.`; JSON resource whose message joins "Chosen", the title, "because" and that reason (B) | blind bundle exit 0; approved | refused |
| Same reason with single quotes, as `\"` in JavaScript, or as `&quot;` in HTML | delivered | refused |
| `{"choice": "Keep"}`, `{"Keep": "yes", "Drop": "no"}`, `{"<decision id>": "<title>"}`, `selected_option: Keep` | delivered | refused |
| Conforming journal with `constraints[0] = "9"`, read by `app.js` through its path; `app.js` prints 9 (B, limit of decision 18) | blind bundle exit 0; approved | blind bundle refused (`blind_blocked_withheld_file_consumed`); verdict blocked (`withheld_file_read_by_code`) |
| `max` inside an option, also read by `run.sh` | blind bundle exit 0; verdict blocked | blind bundle refused; verdict blocked |
| Real journal, raw or summarized; JSON data; clean change; `{"buttons": [{"label": "Save", "enabled": true}]}` | approved | unchanged |

- **Decoded comparison.** Choice: every text B would receive is compared in several views:
  - the raw text;
  - the text with escapes resolved (backslash, `\u`, `\x`, and HTML entities);
  - when it is JSON, every decoded string and key.

  In each view, every kind of quotation mark becomes `"` and whitespace is collapsed, then reasons are searched as substrings. Rejected alternative: comparing whole decoded values only, which missed a reason inside a sentence.
- **Explicit choice.** Choice: a delivered entry states a choice when it contains any of these:
  - a declared option title under a key that names a choice (`chosen`, `choice`, `selected`, `decision`, `option`, `picked`, `retained`, `adopted`, `winner`, `preferred`);
  - a title beside the decision id, either as a key or as a value;
  - a title next to a boolean;
  - a title used as a key whose value is a boolean, `0`/`1`, or a yes/no word;
  - in text, `<choice word>: <title>` on one line.

  Rejected alternative: refusing every mention of a title, which would refuse data whose labels coincide with option titles.
- **Consumed journal.** Choice: when delivered code or parameters name a withheld file's path, or its decision folder, the file is consumed by the program and cannot be hidden from B. The blind bundle, the verdict and reconciliation are refused. The originals stay unchanged: the author must stop reading the journal from code, or show the file.
- **Tests and mutations.** In a throwaway copy, each of these 9 changes makes `task-review-smoke-test.mjs` fail:
  - removing decoding;
  - removing quote folding;
  - removing entity decoding;
  - removing choice statements in text;
  - removing the decision-id reference;
  - removing choice keys;
  - removing yes/no markers;
  - removing the consumption check;
  - removing the blind-bundle refusal for withheld files.
- **Limits.**
  - A paraphrase, a translated reason, or a choice stated in prose without a choice word is not detected.
  - A program that builds the journal path at run time is not seen as reading it.
  - A label that equals an option title under a choice key is refused.
  - `real_approval` checks declared records, not who wrote them.

### 20. Whole product to B, decisions apart; structured reading of what B receives

Requester's decision, after reviews B `7960147688` and A `7960110495` of `8b71fa4f`:
- Never deliver the journal to B before its verdict.
- Never run product code in the review tool to obtain a proof. Two identical outputs do not prove universal non-use.
- Documentation passed outside the product is distinct from files that are present in the tree and may be consumed.
- Any omission of a product file without sufficient proof is indeterminate and blocking. The original is kept, and no approval is simulated.
- The normal path gives B the whole product and the decisions strictly apart.

**Model**
- **Separate channel.** A decision journal reaches the review only through `decisions`. It is outside the reviewed tree, or in no delta delivered to B. B receives every changed product file.
- **Omitted tree file.** Every `withheld_from_blind` entry names a file that is in the reviewed tree. The absence of its path in code proves nothing: the path can be composed, globbed, or read by unchanged code that B does not receive. The file therefore makes the review indeterminate:
  - `withheld_product_file_indeterminate` blocks the verdict;
  - `blind_blocked_withheld_file_in_product` blocks the blind bundle;
  - `reconcile_blocked_withheld_file_in_product` blocks reconciliation.

  When delivered code or parameters name its path, its decision folder or its id, the read is established instead (`withheld_file_read_by_code`). The diagnostic in both cases: separate the journal from the product at the source. The file is never removed or changed.
- **What B receives is read as structure, not as flattened text.**
  - JSON is walked with the full chain of parent keys.
  - Other text is read line by line as `key: value` or `key=value`, with indentation as nesting.
  - A choice is an option title whose key path contains a choice key (`chosen`, `selected`, `decision`, `option` and similar) or the decision id. A title used as a key with a yes/no value also counts, and so does a title beside a boolean under a choice key.
  - Reasons of any length are matched as whole phrases, bounded by non-alphanumeric characters, in the raw, unescaped and decoded views.
  - Code is checked for reasons and copies only. A value in code is part of what B must review (A, remark 1).
  - A numeric character reference outside Unicode, such as `&#1114112;`, is kept as text.

**Replay on copies.** Both runs merge #293 `bd057023` (gate 0.11.0) and use the pinned rule, Node 22.14.0 and the real journal `0001.json` of #10:
- `0f72844f` merges `8b71fa4f`;
- `e979d502` merges this code.

| Case | `8b71fa4f` | Now |
|---|---|---|
| Journal outside the tree, passed through `decisions`; app change and `{"max": 9, "label": "Order accepted", "enabled": true}` | approved | approved |
| Same, resource `{"message": "Ready &#1114112;"}` (B) | snapshot fails: `Invalid code point 1114112` | approved |
| `selected_option: <chosen title>` followed by `mode: active` (B) | approved | blocked before delivery, `decision_copy_in_blind_input` |
| `{"id": "<id>", "chosen": {"title": "<chosen title>"}}` (B) | approved | blocked before delivery |
| `{"message": "Chosen Batch because Less I/O"}`, reason `Less I/O` (B) | approved | blocked before delivery |
| Journal in the tree, withheld, read through `path.join(__dirname, "docs", "decisions", "<id>", "0001.json")`; the program prints the journal title (B) | approved | blocked, `withheld_file_read_by_code` |
| Journal in the tree, withheld, raw or summarized in `decisions`, app change with no path | approved | blocked as indeterminate, `withheld_product_file_indeterminate` |
| Journal in the tree read by its literal path; prints 9 | blocked | blocked |

**Tests.** The smoke test adds these cases:
- choices in both key orders;
- YAML nesting and env lines;
- nested JSON keys;
- short reasons;
- `&#1114112;` and `\u{110000}`;
- labels that equal a title outside a choice key, and code that assigns a title, both admitted;
- a composed path (established read) and a `readdir` path built from fragments (indeterminate);
- the separate channel with three resources, approved.

In a throwaway copy, each of these 10 changes makes it fail:
- the code-point guard;
- line splitting;
- parent keys;
- short reasons;
- phrase bounds;
- the code exemption;
- the indeterminate state for a withheld file;
- the choice key on a boolean;
- the folder-name read;
- YAML nesting.

**Scope and limits**
- The guarantees cover what B receives: the changed files and the declared entries. Unchanged files of the tree are not delivered and not inspected.
- A choice written in prose without a choice key, a paraphrased or translated reason, and a reason split across two values are not detected.
- A choice in code is not refused: B reviews it as code.
- No delivery inventory is read yet. A journal kept in the tree therefore always blocks a blind review, even if the shipped package excludes it.
- A's remark on `NODE_*` still stands: the filter covers the gate process only.

### 21. Complete and concordant product before any delivery; every declared explanation

Requester's request, after review B `7960961499` of `f4a6409b`: before any delivery to B, require full coverage of the delta and agreement with the nature that is actually established, never the declared section alone. Recover every explanation declared by the PDD schema. Handle YAML lists. A missing file must not reach B and then be caught only at `verify`. Keep the forgotten in-tree journal as a separate refusal test.

Replayed through the CLI on throwaway merges with #293 `66418563` (gate 0.12.1, pinned rule, Node 22.14.0): `f67f7bfc` for `f4a6409b`, `6424dfad` for this code. The same cases are in `task-review-smoke-test.mjs`.

| Case (B) | `f4a6409b` | Now |
|---|---|---|
| Resource or problem statement with the journal's `content.sole_constraint` | blind bundle delivered | refused, `decision_copy_in_blind_input` |
| Resource or problem statement with the root `reason` of a revision 2 | delivered | refused |
| `choice.json` `{"id": …, "chosen": {"title": "Hold"}}` declared in `new_code_entries` | delivered; `verify` approved with `real_approval=false` | refused: `entry_nature_mismatch` and `decision_copy_in_blind_input` |
| `selected_option: [Hold]`, or `selected_option:` followed by `- Hold` | delivered | refused |
| A changed product file left out of every entry, not withheld | delivered; refused only at `verify` (`missing_new_code_entry_coverage`) | blind bundle refused, `blind_blocked_missing_new_code_entry_coverage` |
| A declared entry whose content differs from the tree | delivered | refused, `blind_blocked_new_code_entry_mismatch` |
| Journal forgotten in the tree, not declared (separate refusal test) | delivered | refused before delivery; file unchanged |
| `{"label": "Hold", "enabled": true}`, `modes: [- Hold, - Go]`, journal outside the tree | delivered | delivered |

In a throwaway copy, each of these 7 changes makes the smoke test fail:
- explanations limited to options;
- the code exemption back on the declared section;
- the nature check removed from the bundle;
- the coverage check removed from the bundle;
- YAML flow lists not read;
- YAML list items not read;
- the tree comparison removed from the bundle.

**Choices**
- **Explanations.** The explanations of a declared decision are its options' `reason`, `content.sole_constraint` and the revision's root `reason`.

  Rejected alternative: adding `problem`, `before`, `after_expected` and `consequences`. These describe the task, and the neutral problem statement may legitimately restate them.
- **Nature.** The nature of an entry comes from its path:
  - a code extension or a `#!` first line means code;
  - `.json`, `.yaml`, `.md`, `.env` and other data extensions mean data;
  - any other path is unknown.

  The code exemption applies only to established code. A data file declared as code, or code declared as a parameter or resource, refuses the bundle and the verdict with `entry_nature_mismatch`.
- **Delivery.** Before delivery, the blind bundle runs these checks:
  - the coverage check that `verify` runs;
  - the tree comparison of every declared entry.

**CLI contract change.** These are new error codes from `bundle --role agent-b-blind`, and LaFamille #524/#525 must accept them:
- `blind_blocked_missing_new_code_entry_coverage`, `blind_blocked_missing_old_code_entry_coverage`;
- `blind_blocked_new_code_entry_mismatch`, `blind_blocked_old_code_entry_mismatch`;
- `entry_nature_mismatch`.

`entry_nature_mismatch` is also a new verdict error. The command, its arguments and its output schema are unchanged.

**Limits**
- An unknown extension declared as code keeps the full choice check and is not refused.
- A choice stated in prose without a choice key, and a paraphrased explanation, are not detected.

**Correction after reviews A and B of `d00705cd`.** As relayed by the requester, both reviews found the same regression, also on `main` `260564b0`.
- The case: a consumed JSON parameter changed from 7 to 9. Coverage required its previous bytes in `old_code_entries`, and the nature check then refused that entry as data in a code section.
- The effect: no section could hold the previous version, so modifying or deleting a parameter or a resource was impossible.
- The fix: `old_code_entries` holds the previous bytes of every modified or deleted file, whatever its nature. The nature check covers only `new_code_entries`, `parameters` and `resources`.

The smoke test runs a real repository:
- `limits.json` changes from 7 to 9 and is read by `app.js`;
- `res/old.yaml` is deleted;
- the blind bundle is built, and both previous versions reach B byte for byte;
- without the previous versions, the bundle is refused for each file (`blind_blocked_missing_old_code_entry_coverage`).

Putting the nature check back on `old_code_entries` makes the smoke test fail. The CLI contract is the same as at `f4a6409b` for `old_code_entries`: clients that already sent data files there keep working.

**Limit reported by review A `7960800988`.** A reason of any length is matched as a whole phrase, in code as well. A one-word reason such as `Simpler` therefore refuses unrelated product text such as `"Simpler setup for new users"`. The refusal names the file, and nothing is removed; the author can reword the journal reason. This follows the requester's instruction to include short reasons.

### 22. YAML read as structure; indeterminate when the reading is uncertain

**Request.** Review B `7961763395` of `d00705cd` reported two problems. The first, previous bytes of a data file, is fixed in decision 21. The second: `{selected_option: Hold}` reached B, while `selected_option: Hold` was refused. PyYAML 6.0.1 loads the same object from both. The requester asked to read YAML structures reliably, or else to return indeterminate when in doubt. Nothing may be handed over early, and no data may be masked.

**Cause.** The reader split each line at its first `:`. For `{selected_option: Hold}` it read the key `{selected_option` and the value `Hold}`, so no choice was found. Comments, tags, anchors, aliases, block scalars and values on the next line were missed the same way.

**Decision.** Each text shown to B is now read as YAML structure as well as line by line.
- Flow mappings and sequences are parsed as nested data, over one or several lines. Their keys and values can be plain, single-quoted or double-quoted (escapes decoded).
- Comments are removed outside quotes.
- Tags (`!!str`) and anchors (`&a`) are skipped. An alias (`*a`) is replaced by its anchored value.
- Block scalars (`|`, `>`) and a value on the next, deeper line belong to their key.
- `true` and `false` are booleans.
- Every parsed collection goes through the same choice checks as JSON: a title under a choice key, the decision id in the key path, a title key with a yes/no value, or a title beside a boolean under a choice key.

A construct outside this reading makes the review indeterminate, but only when the text names an option title or the decision id:
- a `?` complex key or a `:` line start;
- a `%` directive;
- an alias without an anchored value;
- an unclosed flow collection or quote;
- a value starting with `@`.

In that case the blind bundle and the verdict are refused with the new code `decision_structure_indeterminate`; reconciliation is refused with `reconcile_blocked_decision_structure_indeterminate`. The file is never changed or removed. The author writes the selection another way, or moves it to the decisions.

**Replay through the bundle.** 41 texts were loaded with PyYAML 6.0.3 and passed as a resource and then as a parameter, with decision `queue-mode` (Hold chosen, Go rejected). Both sections gave the same result for every text, and no file changed.

| Texts | `9b3622d7` | This head |
|---|---|---|
| 7 already refused (`selected_option: Hold`, `{"selected_option": "Hold"}`, `queue-mode: Hold`, `selected_option: [Hold]`, …) | refused | refused |
| 26 that PyYAML loads as a choice (`{selected_option: Hold}`, one written over two lines, `H\x6fld`, `# note`, value on the next line, `\|`, `>-`, `!!str`, `&h`, `*h`, `[selected_option: Hold]`, `--- {…}`, `{Hold: true}`, `{chosen: true, label: Hold}`, …) | **delivered** | `decision_copy_in_blind_input` |
| `? selected_option` / `: Hold` | **delivered** | `decision_structure_indeterminate` |
| 7 ordinary texts (`{label: Hold, enabled: true}`, `buttons: [{label: Hold}, {label: Go}]`, `modes: [Hold, Go]`, `help: "Press Hold to pause"`, two comments, `* Hold the line`) | delivered | delivered |

The smoke test adds 10 of these choice forms, the indeterminate case (bundle, verdict, file unchanged) and three ordinary witnesses. Ten mutations were each caught by the test:
- flow parsing off;
- indeterminate off;
- comments kept;
- next-line value ignored;
- aliases unresolved;
- tags not skipped;
- block scalars ignored;
- flow trees left out of the boolean check;
- flow kept to one line;
- the nature check back on `old_code_entries`.

**Normal path kept.** A consumed parameter changed from 7 to 9 and a deleted resource still reach B with their previous bytes (decision 21).

**CLI contract change for LaFamille #524/#525.** The command, its arguments and its output schema are unchanged. Clients that list error codes must add:
- `decision_structure_indeterminate`, for the blind bundle and the verdict;
- `reconcile_blocked_decision_structure_indeterminate`, for reconciliation.

A text that was delivered before can now be refused with `decision_copy_in_blind_input` or this new code.

**Limits.**
- This is not a full YAML parser. Multi-document streams are read as one text. Merge keys (`<<`) and multi-line plain scalars are read approximately.
- An approximate reading may refuse more than it should, but it does not deliver a choice that was found.
- A Markdown or text file that names an option title on a line starting with `?` is indeterminate, because it is valid YAML.

**Correction after review B of `22ae6fb8`.** As relayed by the requester, B showed that `&row {selected_option: Hold}` and `!!map {selected_option: Hold}` still reached B, although PyYAML loads the same object. The line was split at its first `: `, inside the flow mapping, so the key `&row {selected_option` was accepted. The requester asked not to handle these forms one at a time: either use a real safe YAML reader, or block constructs that are not established as indeterminate.

The repository has no dependency, so it has no YAML library. This head therefore keeps the reading strict, and it treats everything outside the strict reading as not established.
- A key is established only if it is quoted or starts like a YAML plain scalar.
- A value is established only if it is plain, quoted (including a quote continued on the next line, folded as YAML does), a flow collection that parses fully, or a block-scalar header.
- Anything else is not established:
  - a tag `!` or an anchor `&`, anywhere;
  - an alias `*`;
  - a `?` complex key or a `%` directive;
  - a start with an indicator (`,`, `]`, `}`, `|`, `>`, `@`, a backtick);
  - a plain value containing `: `;
  - an unclosed or unparsable flow or quote.
- Tags are not resolved, aliases are not followed, and no code runs. Hand resolution of tags, anchors and aliases, added in the first version of this decision, is removed.
- A text that holds a construct that is not established, and names an option title or the decision id, is `decision_structure_indeterminate`. The match ignores whitespace, backslashes, quotes and case, so a title written across an escaped line break is still found.
- A merge key `<<: {selected_option: Hold}` is read as an ordinary key, so the choice under it is refused as a copy.

**Combinatorial grid compared with PyYAML 6.0.3.**
- 13 node prefixes: none, `&a`, `!!map`, `---`, `--- &a`, `-`, `- &a`, `- !!map`, `x:`, `x: &a`, `x: !!map`, `[ ]`, and a next-line value.
- 5 key styles: plain, two quotes, `!!str`, `&k`.
- 12 value styles: plain, two quotes, `\x6f`, `!!str`, `&v`, a quote continued after `\`, a comment, `|-`, `>-`, and a value on the next line.
- Each combination is written in block form, flow form, or both, where YAML allows it.

This gives 575 distinct texts, and PyYAML loads every one of them as the choice of Hold. Each text went through the real bundle as a resource and as a parameter:

| Head | Delivered to B | `decision_copy_in_blind_input` | `decision_structure_indeterminate` | File changed |
|---|---|---|---|---|
| `22ae6fb8` | **300** | 412 | 438 | 0 |
| this head | **0** | 300 | 850 | 0 |

In a second corpus of 74 texts, 60 are choices for PyYAML: none is delivered. The ordinary texts are still delivered:
- `{label: Hold, enabled: true}`;
- `buttons: [{label: Hold}, {label: Go}]`;
- `modes: [Hold, Go]`;
- help text and comments;
- `- Hold the line` with a heading;
- an anchored map `base: &defaults {retries: 3}` that names no option.

`* Hold the line` is now indeterminate. It is not valid YAML, but the reader cannot establish that.

**Smoke test and mutations.** The smoke test checks:
- B's two forms, `!!str`, `&h`/`*h`, `{selected_option: !!str Hold}`, `* Hold the line` and an escaped title under an anchor, which give indeterminate, with the bundle and the verdict refused and the file unchanged;
- `<<: {…}` and a quoted value continued on the next line, which are refused as copies;
- two ordinary witnesses.

Twelve mutations were each caught by the test:
- flow parsing off;
- indeterminate off;
- comments kept;
- key start not checked;
- value start not checked;
- next-line value ignored;
- block scalars ignored;
- flow trees left out of the boolean check;
- flow kept to one line;
- open quote not joined;
- the doubt check reduced to a literal word;
- the nature check back on `old_code_entries`.

**Limits.**
- This is not a full YAML parser. When it cannot establish a construct, it says so; it does not guess.
- A text with a node property or an alias that also names an option title is indeterminate, even when the YAML is legitimate.
- Markdown with `* item` or `> quote` lines that name an option title is indeterminate.
- The CLI contract is the same as in the first version of this decision.

### 23. Gate file paths relative to the reviewed root

**Request.** As relayed by the requester, the author of LaFamille #525 measured this on `main` `c50f847b` with #291 `22ae6fb8`.
- The gate reports each file by its absolute path (`files[].path`).
- The snapshot keeps the gate report as it is, and its digest includes it.
- `verify --run-gate=true` runs the gate again on `--repo`.

So a snapshot frozen in the author's folder became `stale_snapshot` when it was verified in a witness copy placed elsewhere, even with identical bytes and relative paths. The refusal was safe, but it left no positive path. The requester asked for an end-to-end test with two different roots and `verify --run-gate=true`. Every refusal had to be kept: a file outside the root or ambiguous, a change of content, a change of relative path. File identity and checks could not be weakened.

**Decision.** `snapshotFromWorktree` now records each gate file path relative to `--repo`, both when the snapshot is frozen and when `verify` rebuilds it. The relative path is computed by the existing `resolveReportPath`, which follows symbolic links. A path that is outside the root, or that cannot be resolved inside it, stays exactly as the gate reported it, and validation still refuses it with `invalid_gate_files`. Nothing else in the report changes:
- the `sha256` of each file;
- its status and findings;
- `analyzers.path`;
- the rule.

The gate itself (#293, on `main`) is unchanged.

**What still refuses, through the CLI with a gate that reports absolute paths and real digests:**

| Case | Result |
|---|---|
| Frozen in root A, verified in A | approved |
| Frozen in A, verified in a copy B elsewhere | approved (previously `stale_snapshot`) |
| B with a gate entry outside the root | `invalid_gate_files` |
| B with one changed file's content altered | `stale_snapshot` |
| B with one changed file moved to another relative path | `stale_snapshot` |
| B with one changed file replaced by a symbolic link to the same bytes outside the root | refused |
| B restored | approved |

Removing the normalization makes the smoke test fail. Keeping the raw path of an outside entry is not the only guard: `verify` also validates the live gate report, which carries the absolute outside path.

**Format change for LaFamille #524/#525.** The command, its arguments, the error codes and the output schema are unchanged, but `snapshot.gate_result.files[].path` is now relative to `--repo`. A snapshot frozen with an earlier head of #291 stored absolute paths. Verified with this head, its gate digest differs, and it is reported `stale_snapshot`, even in the same folder. Such snapshots must be frozen again with this head. Gate reports supplied through `--gate-result` or `gate_result` in the meta are normalized the same way.

**Activation point: the tool location stays part of the proof.** As relayed by the requester, an independent run by t13c used the real LaFamille #524, #291 `cea36575` and `main` `c50f847b`, on the same Mac with the same PDD. Results:
- the reviewed repository moved alone with identical bytes was accepted;
- a changed or added file was refused;
- the restored repository was accepted;
- a copy of ShipGuard in another folder gave `stale_snapshot`, and no wrong approval.

The cause is in the gate report, which this decision leaves unchanged.
- `analyzers.path` holds the absolute directory of the analyzers used, which defaults to the folder of the ShipGuard checkout.
- `rule.command` holds the `pdd` command that was run.

Both are in the frozen report and its digest. Moving or reinstalling ShipGuard, the analyzers or `pdd` therefore changes the digest, and `verify` reports `stale_snapshot`. This is deliberate: it binds the proof to the tools that produced it, and this head does not weaken it. Before activation, the limit is:
- a proof is valid only with the same tool installation;
- after moving, copying or reinstalling these tools, every snapshot must be frozen again and the proofs regenerated.

### 24. A full tree reader for a defined YAML subset

**Request.** Review B `7963051314` of `93b34761` showed four forms that PyYAML 6.0.3 loads as the choice of Hold, but that reached B:
- `chosen: true` and `label: Hold` on two lines of one block mapping;
- `selected_option: "\U00000048old"`;
- `why: "Less I/\U0000004F"`, a declared reason hidden by the same escape;
- the title `Hold queue` split over two lines, as a plain scalar or `>-`.

B also showed that the legitimate `&row {label: Hold, enabled: true}` was refused. The requester asked to treat the common cause of equivalent forms, rather than adding fixes for each example. That means a safe analyzer, or a subset whose interpretation is established. Uncertain forms must be refused before delivery, without altering the original. Plain parameters, their changes and deletions must still reach B in full, notably the change from 7 to 9.

**Cause.** The reader split text into lines and lines into facts. Each form that spans lines, or that a scalar rule changes, was a separate gap: fields of one mapping, an escape, a folded scalar. Node properties that were legitimate had to be refused, because they were not resolved.

**Decision.** The repository has no dependency and no YAML library. `parseYaml` in `contract.mjs` is a reader for a defined subset of YAML 1.1. Each document becomes a full tree with the values that PyYAML `safe_load` gives. The choice checks then run on the trees (decision 22), so fields of the same mapping are seen together. The subset covers:
- block mappings and sequences, including compact `- key:` items and sequences at the indentation of their key;
- flow mappings and sequences over several lines;
- plain scalars folded over several lines;
- single and double-quoted scalars with line folding, every YAML escape (`\0 \a \b \t \n \v \f \r \e \  \" \/ \\ \N \_ \L \P \xXX \uXXXX \UXXXXXXXX`) and escaped line breaks;
- `|` and `>` block scalars, with chomping and indentation indicators;
- comments;
- anchors and aliases, resolved to the anchored value;
- the standard tags `!!str`, `!!map`, `!!seq`, `!!bool`, `!!int`, `!!float`, `!!null`;
- YAML 1.1 scalars: `yes`/`no`/`on`/`off`/`true`/`false`, null, and binary, octal, hexadecimal, sexagesimal and decimal numbers;
- several documents separated by `---`.

Everything else is uncertain:
- another tag;
- a merge key `<<`;
- a `?` complex key;
- a `%` directive;
- a duplicate key;
- an alias without an anchor;
- more than 100000 nodes after alias expansion;
- any text that is not valid in the subset.

No tag is executed and no code runs. When a text is uncertain and names an option title or the decision id, it is `decision_structure_indeterminate`, as in decision 22. That covers the problem statement, a parameter or a resource. `unescaped()` also decodes `\UXXXXXXXX`, so the reason views see the decoded text. Files are never changed.

**Comparison with PyYAML 6.0.3.** The corpus has 4664 texts:
- 4000 values generated at random (strings with YAML indicators, quotes, tabs, Unicode, numbers, booleans and null, nested up to four levels) and written by PyYAML in 12 styles: block, flow, the four quote and block styles, narrow widths, explicit start and indentation 4;
- the 575 grid texts and 74 corpus texts of decision 22;
- 15 number forms.

| Result | Texts |
|---|---|
| Read with the same value as PyYAML | 3380 |
| Read with a different value | **0** |
| Uncertain | 1283 |
| Read where PyYAML fails | 1 (`selected_option:<tab>Hold`, read as the choice and refused) |

Of the 1221 generated texts that are uncertain, at least 1213 contain a `?` complex key, which PyYAML writes for multi-line or long keys. The 70 other uncertain texts are 8 generated texts and 62 handwritten grid and corpus texts, which hold constructs outside the subset on purpose.

**Replay through the bundle.** Each text went through `buildAgentInputBundle` as a resource and as a parameter, with the decisions `queue-mode` (Hold), `io-mode` (reason `Less I/O`) and `queue-pick` (`Hold queue`).

| Texts | `93b34761` | This head |
|---|---|---|
| 16 runs of B's forms and their variants (`chosen: true↵label: Hold`, `\U00000048old`, `Less I/\U0000004F`, `chosen: yes`, `- chosen: on`, `Hold: 0x1`, `Hold: 0b1`, …) | **delivered** | `decision_copy_in_blind_input` |
| `&row {label: Hold, enabled: true}`, `x: &a {label: Hold}↵y: *a` | indeterminate | delivered |
| Grid, 1150 runs | 0 delivered | 0 delivered (1048 copies, 102 indeterminate) |
| Corpus of decision 22, 148 runs | 0 choices delivered | 0 choices delivered; 18 ordinary texts delivered |

No file was changed in any run.

**Normal path kept.** The smoke test still delivers a consumed parameter changed from 7 to 9 and a deleted resource with their previous bytes. It also delivers `row: &row {label: Hold, enabled: true}` with `retries: 0x10`, and a tip containing `it's` and the title.

**Smoke test.** It adds:
- B's four forms;
- `chosen: yes` nested, `- chosen: on`, `Hold: 0x1` and `Hold: !!bool "true"`, all refused as copies;
- as indeterminate: an unknown tag, a `%YAML` directive, an unknown alias, a duplicate key, invalid YAML, prose naming a title, and an alias expansion beyond the node limit;
- a problem statement as a block mapping (copy), as invalid YAML with a choice (indeterminate), and as ordinary prose (delivered);
- `note = "Less I/\U0000004F"` in a text file and `{label: &h Hold, selected_option: *h}`, refused as copies;
- `tip: it's fine # note: Hold`, delivered, because the apostrophe does not open a quote and the comment is removed.

**Mutations.** 16 mutations of the reader were tried.
- The smoke test catches 14: duplicate keys allowed; `\U` dropped in quoted scalars; `\U` dropped in `unescaped()`; `yes` and `on` no longer booleans; plain scalars no longer continued; hexadecimal read as text; no node limit (the test process aborts, exit -6); other tags accepted; every quote opening; aliases resolved to null; anchors inside flow collections dropped; merge keys allowed; YAML trees left out of the checks; a failed reading treated as certain.
- Two do not change any detection, because titles and reasons are compared with whitespace folded: `>` read as `|`, and quoted line breaks kept. The comparison with PyYAML catches them, with 37 and 203 different values instead of 0.

**Format change for LaFamille #524/#525.** The command, its arguments, the error codes and the output schema are unchanged. Two results change:
- texts that were refused as indeterminate because of a legitimate anchor, alias or standard tag are now delivered;
- texts that are not valid YAML, and that name an option title or the decision id, are now indeterminate in the problem statement, a parameter or a resource. This includes Markdown or prose such as `- Hold the line` followed by a plain line.

**Limits.**
- The reader covers a subset. A valid YAML text outside it is indeterminate when it names a title; it is never delivered with a guessed reading.
- Prose that names an option title and is not valid YAML is indeterminate. The author can write it as valid YAML text, or leave the title out.

**Correction after Astra's reproduction on `4b885267`.** As relayed by the requester, Astra reproduced two blocking cases before publishing review B.
- `{<<: {chosen: true}, label: Hold}` reached B, and `verify` returned 0, although the equivalent block form was refused as indeterminate. An anchor and an alias (`{<<: *a, label: Hold}`) leaked the same way.
- Under a complex key, `"Hold\_queue"` reached B, although the same value under a plain key was refused. A reason written `"Less\_I/O"` under a complex key leaked the same way.

The requester asked to fix the common causes, so that an uncertain reading never lets an escaped or split decision through. When a YAML document is uncertain, its delivery to B must stop, without changing the file. The nominal witnesses must stay.

**Causes.**
- The merge key was refused only on the block-key path. In a flow mapping, `<<` became an ordinary key, so the reading was wrongly certain, and the merged fields stayed apart from `label`.
- For an uncertain text, the reason and title checks only saw the raw text and its JavaScript-style decoding. In YAML, `\_` is a non-breaking space, but that decoding turned it into `_`, so `Less_I/O` and `hold_queue` matched nothing.

**Decision.**
- `<<` is refused where every key is defined (`yamlDefine`), so flow mappings, block mappings and flow pairs follow one rule.
- An uncertain text is also decoded with the YAML escape table (`yamlUnescaped`). The reason check and the title check use this view too.
- The title and decision id are matched with every character that is not a letter or a digit removed, so separators written with escapes, underscores or punctuation cannot split them. A mark made only of such characters is matched as it is.
- A parameter, resource or previous version whose path ends in `.yaml` or `.yml` is a YAML document. When its reading is uncertain, it is `decision_structure_indeterminate`, whether or not it names a title. Other texts keep the rule based on names. The file is never changed.

**Replay through the bundle** of 14 texts, as `res/x.yaml` and `res/x.txt`, with the decisions `queue-mode`, `io-mode` and `queue-pick`:

| Texts | `4b885267` | This head |
|---|---|---|
| `{<<: {chosen: true}, label: Hold}`, `item: {<<: *a, label: Hold}` | **delivered** | indeterminate |
| `? why` / `: "Less\_I/O"` | **delivered** | `decision_copy_in_blind_input` |
| block forms with `<<`, `Hold\_queue` or `Ho\x6cd` under a complex key | indeterminate | indeterminate |
| the same values under a plain key | copy | copy |
| `{label: Hold, enabled: true}`, `row: &row {…}` with `retries: 0x10`, `max: 9`, help text | delivered | delivered |
| `? x` / `: y`, which names nothing | delivered | indeterminate as `.yaml`, delivered as `.txt` |

**Smoke test.**
- Every indeterminate witness now runs both as `res/complex.yaml` and as `res/complex.txt`. They include `{<<: {chosen: true}, label: Hold}`, the alias form, and `Hold\_queue` under a complex key with only the decision `Hold queue` relevant.
- `? why` / `: "Less\_I/O"` is refused as a copy.
- `? x` / `: y` is indeterminate as `.yaml`, for the bundle and the verdict, and delivered as `.txt`.
- `Hold_queue` and `"Hold\_queue"` under a complex key in a `.txt` file, with only the decision `Hold queue`, are indeterminate.

**Checks.**
- The smoke test catches each of six mutations:
  - `<<` allowed in `yamlDefine`;
  - the YAML-decoded view removed;
  - the YAML-document rule removed;
  - the former title comparison;
  - the path not passed to the bundle check;
  - the path not passed to the verdict check.
- Against PyYAML 6.0.3, on the same 4664 texts: 3380 read with the same value, 0 different, 1283 uncertain.
- Through the bundle:
  - grid, 1150 runs: 0 delivered;
  - corpus, 148 runs: 0 choices delivered, and the same 18 ordinary texts delivered;
  - B's cases, 42 runs: 0 choices delivered, and 10 ordinary runs delivered.
- No file was changed.

**Format for LaFamille #524/#525.** There is no new code. A `.yaml` or `.yml` file outside the subset is now indeterminate, even when it names no option. Before, it was indeterminate only when it named one. The author can rewrite it inside the subset; otherwise the review stops before B.

### 25. The analyzers of an extracted release bundle are the shipped ones

- **Observed.** On a bundle built from `main` `2e18b061` with `release_evidence.py build`, an otherwise complete review never reached `real_approval`. The bundle keeps the analyzers in `analyzers/` at its root. `verify` and the default of the gate only knew `analyzers/pdd-analyzers` inside the plugin, a directory that a bundle does not hold.

| Bundle | `SHIPGUARD_ANALYZERS` | Before | Now |
|---|---|---|---|
| as built | unset | blocked, analyzers not found | real approval |
| as built | its own `analyzers/` | `approved`, `gate_not_bundled` | real approval |
| as built | a directory outside the bundle | `gate_not_bundled` | unchanged |
| analyzers also copied into the plugin | unset | real approval | unchanged |
| analyzers also copied into the plugin | `analyzers/` at the root | `gate_not_bundled` | unchanged |

- **Choice.** One function of the gate, `shippedAnalyzers()`, names the shipped directory. The gate uses it as its default and `verify` compares the report with it, so the two cannot diverge. It returns `analyzers/` two levels above the plugin only when the plugin is at `plugins/shipguard` of that same tree and holds no analyzers of its own. Otherwise it returns the directory inside the plugin, as before.
- **What stays refused.** Another gate program, analyzers from outside the bundle, and a plugin copied to a host cache with an `analyzers` directory two levels above it. The first review of this change showed that a link inside the extracted tree made outside analyzers pass: both sides of the comparison followed it. The shipped directory, its `package.json` and its `analyze.mjs` must now be at their physical place in the tree that holds the plugin, in a bundle and in a source tree. The gate still runs through such a link, which gives `approved` at most. The gate resolves the analyzers directory before it runs it, and reports that physical path: a link moved to the shipped directory during the run, found by a CodeRabbit review, no longer gives a real approval. For the same reason `verify` takes the fingerprint of the gate before it runs it: a gate that replaced itself with the shipped one while it ran, found by the logic review, was taken for the shipped one. A review state frozen through a link by an earlier gate holds the path of the link and must be frozen again. A link to the whole bundle, used to switch versions, is accepted. The check binds a location in the shipped tree, and does not look for links deeper in the analyzers. Another process that swaps files between the check and the start of a program is not covered. The bytes of the bundle are verified by the manifest and its attestation, before this check.
- **Rejected.** Moving the analyzers inside the plugin in the bundle: the manifest names `analyzers` as a component and installers read that path. Shipping them twice: two copies can differ. Accepting whatever `SHIPGUARD_ANALYZERS` names: that is the bypass closed in decision 15. A separate module for the path: the gate imports only Node built-ins, which its test requires.
- **Limit.** A plugin installed in a host cache does not hold installed analyzers. A review run from there with `SHIPGUARD_ANALYZERS` still gives `approved` with `real_approval: false`. Run `task-review` from the extracted bundle for a real approval.
