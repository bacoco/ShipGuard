# Checklist Doctrine Alignment Decisions (#294)

## Context

Starting from `origin/main` at `c198d4bf`, `plugins/shipguard/skills/sg-code-audit/references/checklists.md` contained two direct conflicts with the zero-comment source doctrine:

- Line 72 stated that a license block, comments, or helper prelude before shell strict mode is valid.
- Line 111 asked for inline safety comments on Rust `unsafe` blocks instead of an external invariant contract and proof.

Related wording in `references/checklists.md:71`, `references/agent-prompt.md:133`, and `SKILL.md:251` assumed shebangs inside source files.

## Decisions

### 1. Keep `unsafe` invariant verification without requiring source comments

- **Before:** Rust checklist required inline safety comments on `unsafe` blocks.
- **Options considered:**
  1. Remove the `unsafe` checklist item completely.
  2. Require a linked invariant contract and proof in the external decision log (PDD), with zero comments or headers required in source code.
- **Chosen:** Option 2.
- **Reason:** Preserves the memory-safety verification while keeping explanatory prose and proofs outside source code. Option 1 would weaken safety coverage.

### 2. Reconcile shell strict-mode and dialect wording

- **Before:** `checklists.md:72` endorsed comments and license blocks before strict mode; `checklists.md:71`, `agent-prompt.md:133`, and `SKILL.md:251` assumed shebangs in source.
- **Chosen:** Keep complete strict-mode scanning (`set -e`, `set -u`, `set -o pipefail`, combined forms) and helper-prelude detection without endorsing comments, license headers, or shebangs in source. Determine dialect from extension, caller, or external launcher (inspecting legacy shebangs only if present).
- **Reason:** Preserves every shell audit check without contradicting the zero-comment rule.

### 3. Add explicit code, parameters, and resources separation note

- **Chosen:** Add a concise section in `checklists.md` separating executable code, validated parameter files, and operational resources with demonstrated final consumer usage, keeping explanations, history, and proofs in the external decision log (PDD).
- **Preserved untouched:** Full repository-wide coverage and all safety checks of `sg-code-audit` and `sg-logic-audit`.

### 4. Repository-wide scan of equivalent wording

- `plugins/shipguard/skills/sg-logic-audit/SKILL.md:96`: mentions skipping comment-only diffs during semantic audit discovery; does not require comments in source code — kept intact.
- `plugins/shipguard/skills/sg-improve/SKILL.md:280`: mentions preserving comments in external `.shipguard/learnings.yaml` project state, not source code — kept intact.
- `plugins/shipguard/skills/sg-record/lib/actions-to-yaml.mjs` and test fixtures: unrelated to audit doctrine rules — kept out of scope.

### 5. Separate branch from PR #291

- Worktree and branch `feat/pdd-doctrine-71` created directly from `origin/main` (`c198d4bf`) so PR #291 (`feat/pdd-reviews-71`, SHA `dd11d412e6fd7313630acd63d26d07875f32121c`) remains completely untouched while under dual review.
