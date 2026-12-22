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

### 6. Limits and remaining checks

- `plugins/shipguard/task-review/` validates the deterministic contract and inputs supplied by a caller/orchestrator; it does not by itself launch isolated model sessions or enforce OS-level filesystem sandboxing across external agents.
- Real multi-model pilot measurements (latency, cost, detection rate, false alarms) for the four optional specialists remain unmeasured and are documented as a separate evaluation step.
- Zero comments, headers, and shebangs are enforced on the three `.mjs` files under `plugins/shipguard/task-review/`; `cli.mjs` is invoked explicitly via `node plugins/shipguard/task-review/cli.mjs`.
