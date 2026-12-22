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
  2. Require an invariant contract and proof recorded in the external decision log (PDD), with zero comments or headers required in source code.
- **Chosen:** Option 2.
- **Details added after independent review:**
  - The external PDD record designates the source file and function/symbol (never add references or comments inside source code).
  - Auditors must confront the recorded contract and proof against the current `unsafe` block and its current callers, flagging stale or undecidable proofs (for example, when a caller no longer guarantees a minimum buffer length even though the old PDD link still exists).
  - In repositories without a PDD record yet, existing `unsafe` comments are transferred to the external record rather than deleted silently.
- **Reason:** Preserves memory-safety verification while keeping prose and proofs outside source code. Option 1 would weaken safety coverage.
- **Limit:** These edits update skill instructions and deterministic text/template tests only; they do not execute a live Rust audit or prove LLM compliance at runtime.

### 2. Reconcile shell strict-mode and dialect wording

- **Before:** `checklists.md:72` endorsed comments and license blocks before strict mode; `checklists.md:71`, `agent-prompt.md:133`, and `SKILL.md:251` assumed shebangs in source.
- **Chosen:** Keep complete strict-mode scanning (`set -e`, `set -u`, `set -o pipefail`, combined forms) and helper-prelude detection without endorsing comments, license headers, or shebangs in source. Determine dialect from extension, caller, or external launcher (inspecting legacy shebangs only if present). Clarified `checklists.md:72` to say "when the repository applies a zero-comment source rule" so it does not refer to an undefined plugin-wide rule.
- **Reason:** Preserves shell audit checks without contradicting repositories that enforce zero comments in source.

### 3. Deliver the common separation section unconditionally

- **Before:** `Code, Parameters, and Resources Separation (all languages)` existed in `checklists.md`, but `references/agent-prompt.md` and `SKILL.md` only injected round, detected-language, and optional test-file checklists, so zones such as Python or Go without tests in R1 did not receive it.
- **Chosen:** Add an unconditional placeholder for that section outside conditional blocks in `references/agent-prompt.md`, state unconditional inclusion in `SKILL.md` Phase 2 and Round 1 instructions, and verify injection via `assertCommonDoctrinePromptInjection()` in `code-audit-contract-smoke-test.mjs` (which renders a synthetic Python R1 no-tests prompt and asserts all three directives are present).
- **Preserved untouched:** Full repository-wide coverage and all safety checks of `sg-code-audit` and `sg-logic-audit`.
- **Limit:** The smoke test verifies instruction text and template substitution deterministically, not live agent execution.

### 4. Repository-wide scan of equivalent wording

- `plugins/shipguard/skills/sg-logic-audit/SKILL.md:96`: mentions skipping comment-only diffs during semantic audit discovery; does not require comments in source code — kept intact.
- `plugins/shipguard/skills/sg-improve/SKILL.md:280`: mentions preserving comments in external `.shipguard/learnings.yaml` project state, not source code — kept intact.
- `plugins/shipguard/skills/sg-test-audit/SKILL.md:80`: originally checked commits and nearby code comments for who requested a rule; updated to also check external decision logs (e.g. PDD) without removing existing checks.
- `plugins/shipguard/skills/sg-record/lib/actions-to-yaml.mjs` and test fixtures: unrelated to audit doctrine rules — kept out of scope.

### 5. Clean modified test file and branch isolation

- Removed the inherited shebang and comments from `plugins/shipguard/skills/sg-code-audit/code-audit-contract-smoke-test.mjs` so the modified code file carries zero comments or headers.
- Worktree and branch `feat/pdd-doctrine-71` remain separate from `feat/pdd-reviews-71` (PR #291).
