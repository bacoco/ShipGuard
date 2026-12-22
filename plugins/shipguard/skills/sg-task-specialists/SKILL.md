---
name: sg-task-specialists
description: "Four optional, non-voting advisory specialists with launcher-enforced input isolation and Elephant-Goldfish context separation. Sealed outputs are released to Agent A and Agent B only after their initial analyses are sealed."
---

# /sg-task-specialists — Advisory Specialists and Context-Isolation Protocol

Provide four optional, fast, non-voting advisory specialists operating in fresh context on the same immutable snapshot as Agent A and Agent B. Specialists never create a second approval hierarchy, a second decision log, or a third vote.

## Core rules

- **Zero voting power.** Specialist outputs are strictly advisory (`voting: false`). Even four approving specialist reports never replace or satisfy Agent A or Agent B approval.
- **Fresh context only.** Run each specialist in a clean session separated from the author's conversation history. If fresh context is unavailable, report the missing coverage explicitly rather than claiming independence.
- **Launcher-enforced blinding.** Use `plugins/shipguard/task-review/cli.mjs bundle` to construct each specialist's exact allowed inputs and `check-leak` to verify absence of sentinel leaks or forbidden keys. Instructions alone do not guarantee isolation.
- **Seal before delivery.** Seal every specialist report with `plugins/shipguard/task-review/cli.mjs seal --origin=<live|trial> --cycle=<n>`. Deliver sealed reports to Agent A and Agent B only after their respective initial analyses are sealed, matching the active `cycle`, and with `identity_id` and `session_id` distinct from `author`, `agent-a`, and `agent-b` (pass `--author=<author.json>` to `bundle` when not embedded in the snapshot). Every report is checked for leaks and forbidden keys (including `specialist-3`) before delivery, and `trial` specialists are blocked from entering `live` reviews.
- **Trial separation.** Pilot and evaluation runs must set `verdict_origin: "trial"` and never feed real approvals.

## The four specialists

| Role | Allowed inputs (`bundle --role=...`) | Hidden inputs | Expected output | Recipient (after seal) |
|---|---|---|---|---|
| `specialist-1` (Decision points) | New code only | Framing, author inventory, rationale, decision records, issues/PRs | List of decision points observed in new code | Agent B |
| `specialist-2` (Single entry coherence) | Targeted code excerpt + ONE decision entry (`--entry-id=<id>`) | Rest of dossier, other decision entries, issue/PR context, verdicts | Agreements and gaps between excerpt and that single entry | Agent A and Agent B |
| `specialist-3` (Behavior deltas) | Old code and new code only | Why, alternatives, justifications, issues/PRs, decision records | Observed behavioral deltas only (no rationale, no alternatives) | Agent A and Agent B |
| `specialist-4` (Test coverage) | Initial problem statement and tests only | Author narrative, justifications, decision records, issues/PRs | False-green tests and undefended requirements | Agent A and Agent B |

## Specialist 3 strict output check

Validate every `specialist-3` report before sealing or delivery:

```sh
node plugins/shipguard/task-review/cli.mjs check-leak --role=specialist-3 --bundle="<specialist-3-output.json>" --sentinels="<sentinels.json>"
```

Any rationale key, alternative explanation, justification, issue/PR link, or sentinel string in `specialist-3` output fails closed (exit code `1`).

## Elephant–Goldfish separation

- The author retains working history and records all decisions in the external decision log, including uncommitted changes, deletions, and new files.
- Specialists and reviewers start in fresh context on the exact frozen snapshot.
- The author's inventory is never passed to `specialist-1`, `specialist-3`, `specialist-4`, or `agent-b-blind`.
- Agent B reconciles against the author's inventory, decision log, issue/PR context, and specialist reports only in Phase 2 after sealing Phase 1.

## Pilot measurement protocol (before broad rollout)

When evaluating specialists on a common clean fixture repo, compare reviewers alone versus reviewers assisted by the four specialists in fresh context across:
- elapsed time;
- cost;
- real defects detected and missed;
- false alarms;
- leak checks (sentinel placed in decision log, author inventory, issue/PR fields, and specialist 2 output).

Never publish fabricated metrics or claim untested gains. Mark unmeasured items as unmeasured and record the exact test required to measure them.
