---
name: sg-task-code-review
description: "Task-scoped independent implementation review (Agent A) on a single immutable snapshot. Checks code, tests, contracts, purity, three-family separation, and consumer isolation without documentation or added loaders. Report-only; preserves repository-wide sg-code-audit."
---

# /sg-task-code-review — Task Implementation Review (Agent A)

Perform a dedicated, task-scoped implementation review on one immutable candidate snapshot. Reuse the verification discipline of `sg-code-audit`, `sg-process-check`, `sg-test-audit`, and `sg-change-report` without launching repository-wide audits for a task change.

## Scope and boundaries

- **Report-only.** Never edit source files, tests, parameters, resources, or external decision records.
- **Distinct from author and Agent B.** Must run with an `identity_id` and `session_id` distinct from both the task author and the Agent B algorithm reviewer. Avoid sharing a model family with Agent B whenever multiple families are available; record `model_family` explicitly.
- **Single immutable snapshot.** Review the exact candidate captured by `plugins/shipguard/task-review/cli.mjs snapshot` (including staged, unstaged, untracked, deleted, renamed, mode-changed, and generated files alongside `base_sha`, loaded rules, parameters, resources, contracts, manifest, and consumer proofs).
- **Preserves repository-wide audits.** `sg-code-audit` remains the separate lane for full-repository inventory, migrations, and wide audits.
- **Trial verdicts never certify.** When running a pilot, fixture, or rehearsal, emit `verdict_origin: "trial"`. Only a live, independent review on a valid snapshot with `write_tracking.status` equal to `complete` or `replayed_proven` (with proof digest) can produce `verdict_origin: "live"`.

## What Agent A checks (independently of hooks)

1. **Code and contracts** — Correctness of changed behavior, boundary checks, error handling, backward compatibility, and impacted callers/dependencies.
2. **Purity and zero reinjection** — Zero comments, headers, TODOs, shebang directives in comment syntax, inert explanatory strings, or reinjected documentation in code or generated outputs (including via JSON, annotations, docstrings, decorators, metadata, or generators).
3. **Three-family separation** — Code stays executable logic and required literals; settings live in validated parameter files; operational texts live in versioned resources consumed explicitly. Developer prose, history, and justifications stay outside the product.
4. **Consumer isolation** — Verify the product starts and executes its real consumers without external decision records or documentation files. Challenge any dependency created solely by an added loader: compare results with the text, without the text, and without both the text and the added loader.
5. **Tests and coverage** — Confirm changed and affected tests exercise the authorized action in both the reported and ordinary valid cases and fail if the action is skipped or a required resource/constraint is removed.
6. **Tool and rule binding** — Verify `snapshot_digest`, `tree_digest`, `tool_version`, `rule_sha256`, and `analyzer_versions` match the snapshot.

## Optional advisory specialists

If the orchestrator activates `sg-task-specialists`, Agent A must seal its own initial analysis (`plugins/shipguard/task-review/cli.mjs seal --role=agent-a`) before receiving sealed outputs from specialists 2, 3, or 4. Specialists cannot vote and never replace Agent A's verdict.

## Output verdict contract

Emit one structured JSON verdict bound to the exact snapshot:

```json
{
  "role": "agent-a",
  "identity_id": "<unique-reviewer-id>",
  "session_id": "<unique-session-id>",
  "model_family": "<family-or-empty>",
  "verdict_origin": "live",
  "cycle": 0,
  "snapshot_digest": "<sha256>",
  "tree_digest": "<sha256>",
  "decisions_digest": "<sha256>",
  "tool_binding": {
    "tool_name": "shipguard-task-review",
    "tool_version": "1.0.0",
    "rule_sha256": "<sha256>",
    "analyzer_versions": {}
  },
  "decision": "approve | reject | changes_requested | abstain | unavailable",
  "rationale": "<concise motivated justification citing concrete files, contracts, and evidence>",
  "findings": [],
  "loader_challenges": [],
  "uncovered": []
}
```

## Disagreement, invalidation, and cycle limit

- Never read Agent B's verdict before depositing Agent A's verdict.
- Any modification to the snapshot assiette (code, files, parameters, resources, rules, decisions, manifest, consumer proofs, or substantive issue/PR content) invalidates both Agent A and Agent B verdicts and requires a fresh snapshot and a full dual review.
- Publishing verdicts, acknowledgements, or non-substantive comments never changes `assiette_digest` and never restarts review.
- `cycle` counts the number of corrections already performed (`0` initial review, `1` after first correction, `2` after second correction). A 3rd refusal (`cycle >= 2`) yields `arbitration_required` while keeping the block active until both approvals are recorded on the same valid snapshot.
- If `write_tracking` (initial or current) is absent, `unknown`, `lost_unproven`, has non-empty `missing_versions`, or lacks a positive integer `sequence_count`, do not approve or certify retroactively.
- `verdict_origin` must be explicit on both verdicts, the blind seal, and every specialist; `rationale_exposed_at` and `sealed_at` must be valid ISO-8601 timestamps with `sealed_at <= rationale_exposed_at`.
- `tool_binding.rule_sha256` (non-zero SHA-256), non-empty `tool_binding.analyzer_versions`, full changed-file coverage across `new_code_entries`/`parameters`/`resources` (or allowlisted Markdown decision-log `withheld_from_blind` entries without code blocks, or PDD journal files `docs/decisions/<id>/<n>.json` conforming at every level, nested options included, to the PDD journal schema pinned in `plugins/shipguard/task-review/pdd-decision-schema.json`, carrying `{ path, sha256, reason }`, never code/parameters/other JSON/workflows/agent instruction files; a decision document shown in `new_code_entries`, `parameters`, `resources` or `old_code_entries` (a path that may be withheld, a PDD journal, or JSON carrying author keys such as `rationale` or `pr_ref`) blocks the blind bundle and the verdict with `decision_log_in_blind_input`; a problem statement or entry shown to B that contains a declared explanation of any length (an option `reason`, `content.sole_constraint`, or the root `reason`) as a whole phrase (after decoding escapes, entities and JSON strings, quotes and whitespace folded) or a declared decision, its options or one option, and a problem statement, parameter or resource that states a choice (a title under a choice key or the decision id anywhere in its JSON, `key=value` or YAML tree path, each YAML document read whole by the built-in subset reader that gives PyYAML `safe_load` values, folded and escaped scalars, block scalars, anchors, aliases, standard tags and YAML 1.1 scalars included, a title key with a yes/no value, or beside a boolean under a choice key in the same mapping), block them with `decision_copy_in_blind_input`, and a `.yaml`/`.yml` file whose YAML cannot be read exactly, or a problem statement, parameter or resource that names an option title or the decision id (after JavaScript and YAML escape decoding, letters and digits only) while its YAML cannot be read exactly (other tag, merge key in any mapping, complex key, directive, duplicate key, unknown alias, more than 100000 nodes, or text outside the subset) blocks them as indeterminate (`decision_structure_indeterminate`), without resolving other tags or running code; every `withheld_from_blind` file is in the reviewed tree and its non-use by the product is not proven, so it blocks the verdict, the blind bundle and reconciliation as indeterminate (`withheld_product_file_indeterminate`), or as an established read (`withheld_file_read_by_code`) when delivered code or parameters name its path, decision folder or id; the normal path keeps the journal out of the reviewed tree and passes it through `decisions` only; the code exemption follows the nature established from the path, and a data file declared in `new_code_entries` or code declared as a parameter or resource is refused with `entry_nature_mismatch`, while `old_code_entries` keeps the previous bytes of any modified or deleted file, code or data; the blind bundle is refused before delivery when a changed file is not covered or a declared entry differs from the tree, and the original file is never removed or changed; the blind bundle is also refused (`blind_blocked_<kind>`) while a withheld file holds code or no longer matches, and the reconcile bundle is refused while such a copy or an unbound journal remains; a withheld PDD journal must appear in `decisions` with its `id`, `version` and either its file `sha256` or its exact content, and the same `options` with their reasons, otherwise `withheld_decision_log_unbound`; a renamed file's old path stays in `old_code_entries` unless that old path may itself be withheld) and `old_code_entries`, non-empty substantive `decisions`, measured `live` `consumer_proofs` bound to a candidate digest (`tree_digest`, `git_tree_oid`, or `snapshot_digest`), and a clean `shipguard/zero-comment-gate/1` report (`exit: 0`, pinned rule, every changed file present with matching `sha256`) are required for a real approval. The snapshot records each gate file path relative to `--repo`, so a snapshot frozen in one folder verifies with `verify --run-gate=true` in a copy elsewhere with the same bytes and relative paths; a path outside the root or that cannot be resolved inside it stays as reported and is refused (`invalid_gate_files`), and any change of content or relative path makes the snapshot stale.
- `cli.mjs verify` requires `--repo <path>` to recompute freshness directly from the Git working tree and supports `--rule-sha256` as an alias for `--expected-rule-sha256`. A real approval requires `--run-gate=true` (optionally `--gate-cli <path>`): `verify` runs the gate itself on every remaining changed file and reports `gate_run`. A supplied report (`--gate-result <file>` or `gate_result` in `--live-meta`) cannot approve on its own, and combining it with `--run-gate` exits 3. A change that only deletes files needs no gate run. `verify` runs the gate with every `NODE_*` variable removed from its environment, so `NODE_OPTIONS` cannot preload code into it. `real_approval: true` also requires that the program run is the gate shipped with this plugin (same SHA-256) and that its report names the shipped `pdd-analyzers` package (`analyzers/pdd-analyzers` in the plugin, or `analyzers/` at the root of the extracted release bundle that holds the plugin at `plugins/shipguard`); any other `--gate-cli` or `SHIPGUARD_ANALYZERS` keeps `approved` at most, with `real_approval: false`, `gate_run.bundled_gate: false` and the warning `gate_not_bundled`. `--require-distinct-families=true` refuses a verdict without `model_family` (`model_family_missing`). `real_approval` checks that the declared author, A and B records, seals and gate run are consistent with each other and with the tree; it does not authenticate who wrote them.
