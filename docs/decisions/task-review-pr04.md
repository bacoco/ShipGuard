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

### 8. Limits and remaining checks

- `plugins/shipguard/task-review/` validates the deterministic contract and inputs supplied by a caller/orchestrator; it does not by itself launch isolated model sessions or enforce OS-level filesystem sandboxing across external agents.
- Real multi-model pilot measurements (latency, cost, detection rate, false alarms) for the four optional specialists remain unmeasured and are documented as a separate evaluation step.
- Zero comments, headers, and shebangs are enforced on the three `.mjs` files under `plugins/shipguard/task-review/`; `cli.mjs` is invoked explicitly via `node plugins/shipguard/task-review/cli.mjs`.
