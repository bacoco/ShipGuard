---
name: sg-task-algo-review
description: "Task-scoped independent algorithm and decision review (Agent B) on a single immutable snapshot. Seals a blind counter-analysis from problem statement and old/new code before reading rationale, decision logs, issues, PRs, or specialist reports. Report-only; preserves repository-wide sg-logic-audit."
---

# /sg-task-algo-review — Independent Algorithm and Decision Review (Agent B)

Perform a dedicated, blind-first algorithm and decision review on one immutable candidate snapshot. Reuse the obligation and counterexample discipline of `sg-logic-audit` without launching repository-wide audits for a task change.

## Scope and boundaries

- **Report-only.** Never edit source files, tests, parameters, resources, or external decision records.
- **Distinct from author and Agent A.** Must run with an `identity_id` and `session_id` distinct from both the task author and Agent A. Avoid sharing a model family with Agent A whenever multiple families are available; record `model_family` explicitly.
- **Never purely documentary.** Even working code with well-written justifications must be rejected when a counterexample, omitted decision, artificial loader dependency, or superior alternative is found.
- **Preserves repository-wide audits.** `sg-logic-audit` remains the separate lane for full-repository contract and invariant audits.
- **Trial verdicts never certify.** Pilot, fixture, or rehearsal verdicts must use `verdict_origin: "trial"` and can never satisfy a live approval gate.

## Strict two-phase protocol (seal before exposure)

Phase separation is enforced materially by the launcher using `plugins/shipguard/task-review/cli.mjs` — a prompt instruction alone does not prove blinding.

### Phase 1 — Blind counter-analysis (before any rationale)

1. Request the blind bundle:
   ```sh
   node plugins/shipguard/task-review/cli.mjs bundle --snapshot="<snapshot.json>" --role=agent-b-blind --sentinels="<sentinels.json>" --out="<blind-bundle.json>"
   ```
   Allowed inputs ONLY: neutral problem statement, old code, new code, parameters, resources, allowlisted non-executable `withheld_from_blind` decision-log metadata (Markdown without code blocks, or a PDD journal `docs/decisions/<id>/<n>.json` that conforms at every level, nested options included, to the PDD journal schema pinned in `plugins/shipguard/task-review/pdd-decision-schema.json`; `path`, `sha256`, `reason` only — never content, code, parameters, other JSON, workflows, or agent instruction files such as `SKILL.md`, `AGENTS.md`, `CLAUDE.md`), and snapshot binding metadata. The bundle is refused (`decision_log_in_blind_input`) when a code, parameter or resource entry is a decision document: a path that may be withheld, a PDD journal, or JSON carrying author keys such as `rationale` or `pr_ref`. It is also refused (`decision_copy_in_blind_input`) when the problem statement or any entry contains a declared explanation of any length (an option `reason`, `content.sole_constraint`, or the revision's root `reason`), as a whole phrase, after decoding escapes, entities and JSON strings and folding quotes and whitespace. It is refused as well when the problem statement, a parameter or a resource states a choice: an option title under a choice key or the decision id anywhere in its key path (JSON objects, `key=value` lines, and every YAML document read into a full tree by a built-in reader of a defined subset that gives the same values as PyYAML `safe_load`: block and flow collections, compact `- key:` items, plain scalars folded over several lines, quoted scalars with every YAML escape and line folding, `|` and `>` block scalars with chomping and indentation indicators, anchors and aliases, the standard tags `!!str`, `!!map`, `!!seq`, `!!bool`, `!!int`, `!!float` and `!!null`, and YAML 1.1 booleans, integers and floats), a title as a key with a yes/no value, or a title beside a boolean under a choice key, wherever these fields sit in the same mapping. YAML the reader cannot read exactly is uncertain: another tag, a merge key `<<` in any mapping, a `?` complex key, a `%` directive, a duplicate key, an unknown alias, more than 100000 nodes after alias expansion, or text outside the subset. When the problem statement, a parameter or a resource is uncertain and names an option title or the decision id (after JavaScript and YAML escape decoding, compared on letters and digits only, case ignored), the review is indeterminate and blocked (`decision_structure_indeterminate`). A `.yaml` or `.yml` file whose reading is uncertain is indeterminate even when it names nothing. Reasons are also looked for in the YAML-decoded text. No other tag is resolved and no code runs; the file is never changed. The same refusal applies when a JSON entry contains a declared decision, its options or one option. Code is checked for reasons and copies only: a value in code is what B must review. Whether an entry is code is established from its path (`.json`, `.yaml`, `.md` and other data extensions are data), never from the section it is declared in; a data file declared in `new_code_entries`, or code declared as a parameter or resource, refuses the bundle (`entry_nature_mismatch`). `old_code_entries` holds the previous bytes of every modified or deleted file, code or data, with no nature check. Before any delivery, every changed file must be covered and its declared content must match the tree: otherwise the blind bundle is refused (`blind_blocked_missing_new_code_entry_coverage`, `blind_blocked_new_code_entry_mismatch`) instead of failing only at `verify`. **The normal path gives B the whole product and the decisions strictly apart:** the decision journal stays out of the reviewed tree and reaches the review through `decisions` only. A `withheld_from_blind` file is in the reviewed tree. Nothing proves that the product does not read it, because the absence of its path in code proves nothing. It therefore makes the review indeterminate and blocks it (`withheld_product_file_indeterminate`, `blind_blocked_withheld_file_in_product`). When delivered code or parameters name its path, its decision folder or its id, the read is established instead (`withheld_file_read_by_code`). In both cases, separate the journal from the product at the source; the file is never removed or changed. The blind bundle is also refused (`blind_blocked_<kind>`) while a withheld file holds code, is executable, starts with `#!` or no longer matches its digest. The reconcile bundle is refused while a withheld journal is unbound or a decision copy is exposed.
   Forbidden inputs BEFORE sealing: author rationale, decision records (including contents of withheld files), author EGM inventory, issue bodies/comments, PR descriptions/comments/links, Agent A verdict, and specialist outputs.
2. Independently reconstruct the algorithm and list every decision point: conditions, constants, ordering, tie-breaking, error/timeout/retry handling, defaults, caller/callee assumptions, and behavior-preserving choices.
3. Reconstruct the classification of every text fragment, watch for forgotten consumers, and challenge any dependency caused solely by an added loader.
4. Search for credible alternatives (including reusing existing code) and concrete counterexamples (such as missing idempotency on timeout retry).
5. Seal this analysis immutably BEFORE reading any rationale (explicit `--origin`, `--cycle`, and non-empty `decision_points` required):
   ```sh
   node plugins/shipguard/task-review/cli.mjs seal --snapshot="<snapshot.json>" --role=agent-b --phase=blind_counter_analysis --identity="<id>" --session="<sid>" --origin=live --cycle=0 --input="<blind-analysis.json>" --out="<seal.json>"
   ```

### Phase 2 — Reconciliation (only after verified seal)

1. Request the reconciliation bundle with the verified seal (and sealed specialist outputs if enabled):
   ```sh
   node plugins/shipguard/task-review/cli.mjs bundle --snapshot="<snapshot.json>" --role=agent-b-reconcile --seal="<seal.json>" --cycle=0 --specialists="<specialists.json>" --out="<reconcile-bundle.json>"
   ```
   The CLI refuses to emit this bundle if the seal is missing, empty, tampered, `trial` (unless `--allow-trial=true`), belongs to a different snapshot/tree/base/revision/cycle/tool binding, or has the wrong role or phase, or if any specialist report leaks forbidden keys/sentinels or uses `trial` origin in a `live` review.
2. Compare every decision point discovered blind against the recorded decision log entries, author inventory, substantive issue/PR context, consumer proofs, and sealed specialist reports.
3. Flag omitted decisions, weak rejections, loader-only proofs, unresolved text classifications, and counterexamples. Accept or dismiss specialist observations with explicit reasons (specialists do not vote).

## Output verdict contract

Emit one structured JSON verdict bound to the exact snapshot and matching Agent B's sealed `identity_id` and `session_id`:

```json
{
  "role": "agent-b",
  "identity_id": "<same-id-as-blind-seal>",
  "session_id": "<same-session-as-blind-seal>",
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
  "rationale": "<motivated reconciliation summary and counterexample or agreement>",
  "omitted_decisions": [],
  "counterexamples": [],
  "specialist_dispositions": []
}
```

## Disagreement, invalidation, and cycle limit

- Never open rationale, decision records, issue/PR context, or specialist outputs if Phase 1 sealing fails or detects a leak.
- Any modification to the assiette invalidates both the blind seal and both verdicts, requiring a fresh blind analysis on the new snapshot.
- Publishing verdicts, acknowledgements, or non-substantive comments never invalidates the snapshot or triggers a loop.
- `cycle` counts the number of corrections already performed (`0` initial review, `1` after first correction, `2` after second correction). A 3rd refusal (`cycle >= 2`) yields `arbitration_required`, keeping the block active until both approvals are recorded.
- Absent, `unknown`, or `lost_unproven` `write_tracking` prohibits retroactive approval.
