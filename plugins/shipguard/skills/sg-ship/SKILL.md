---
name: sg-ship
description: "Use when a user asks in ordinary language whether a change is ready, wants ShipGuard to check recent work, or requests end-to-end verification before a PR or release. Resolve and confirm scope conversationally, then orchestrate code bugs, applicable contract/invariant logic, trust boundaries, behavior changes, visual evidence, and human review without requiring the user to know skill names or flags."
---

# sg-ship — Conversational ShipGuard orchestration

Read the five paragraphs under “Priorité n° 1 — Faire réussir l’action, jamais l’éviter” in the [packaged ShipGuard instructions](../sg-test-audit/SKILL.md). Pass them on when another agent reviews a correction in the target project.

`sg-ship` is the orchestrator. The user speaks normally; never require them to know a slash command,
skill name, flag, lane, or result filename. Infer the request, propose one concrete scope and lane plan,
ask one combined question only when needed, then open a single review for the user to decide.

```
static FIND ──► semantic CHECK ──► dynamic SIMULATE ──► visual CONFIRM ──► human DECIDES
sg-code-audit    sg-logic-audit      sg-process-check      sg-visual-run        sg-visual-review
```

It is a **thin sequencer** — it invokes the existing skills through internal bridges and **adds no new
analysis logic**. Each lane governs its own behavior; `sg-ship` resolves the scope once, threads it
through every lane so they all inspect the same change, and consolidates the result. Logic Audit is
an integral lane: always perform bounded candidate detection and run the semantic trace when a
workflow, state machine, retry, transaction, authorization path, or non-trivial algorithm is in scope.
For changes affecting what a person can do, supply the same scope to the read-only
[test audit](../sg-test-audit/SKILL.md). Check the authorized action at its actual destination.

> **Model guidance:** a fast, capable general-purpose model is enough to drive the orchestration; each sub-skill picks its own model (e.g. `sg-process-check` leans on the strongest available reasoning model for `reason` mode).

> ⚠️ **Token cost.** The audit alone is token-heavy (`standard` ≈ 2M), and semantic tracing adds
> cross-file work when applicable. Keep the proposed scope narrow and disclose a materially large
> plan before starting.

## Conversational entry

Examples of user requests that should trigger this skill:

- "Vérifie avec ShipGuard ce que je viens de modifier."
- "Est-ce que cette branche est prête à livrer ?"
- "Contrôle le nouveau cycle de retry avant la PR."
- "Fais une vérification complète de `src/jobs`, sans modifier le code."

Translate ordinary language into internal depth, scope, evidence, visual, and mutation controls.
Existing command/flag syntax remains backward compatible, but never advertise it or ask the user to
reformulate. A natural-language exclusion such as "sans navigateur" or "ne vérifie pas la logique
métier" is authoritative and must be recorded as the lane's skip reason. Source mutation remains
off unless the user explicitly asks ShipGuard to fix/apply/correct the findings; translate that
ordinary-language authorization into the internal audit fix control.

---

## Phase 0 — Scope & plan (once)

0. **Confirm the tree under review is the line that will ship.** Compare HEAD with the most
   recently committed local branches and worktrees (`git for-each-ref --sort=-committerdate
   refs/heads`, `git worktree list`). If HEAD is far behind an actively moving branch, or the only
   change in scope is old uncommitted work, say so and settle the target before any lane runs.
   Record the full `head_sha` (`git rev-parse HEAD`), and record it again when audit fixes move HEAD.
   Before the summary, compare it by SHA with HEAD, with any head a lane result records and with
   the tip of the shipping branch; report any drift even when `git diff` is empty, and rerun or
   name as a gap a lane that read another revision. Results describe `head_sha` only and remain
   pinned to the revision they actually read.
1. **Resolve the diff once.** Default scope = committed changes vs the merge-base of the upstream branch:
   - `base = git merge-base HEAD @{upstream}` (fall back to the repo's default branch if no upstream is set); `--diff=<ref>` overrides the base; `--all` means full-repo scope.
   - Scope = `git diff {base}...HEAD` (three-dot). **The diff scope covers committed changes only.**
   - Name the base and its commit in the scope question. When the line has not shipped, also offer
     [everything not yet in production](../sg-boundary-audit/SKILL.md#scope) as the base; a recent
     slice leaves earlier unshipped defects unaudited.
   - If `git status --porcelain` shows uncommitted or staged work, include that fact in the single
     scope question. Do not create a separate interrogation round.
   - The resolved ref is passed as an explicit `--diff={ref}` to every lane. Passing `--diff` also suppresses each sub-skill's own interactive scope question — the lanes never re-ask.
   - For issue or pull-request work, identify the reported scenario and capture or locate its baseline screenshot before any fix. If changes already exist, reproduce the baseline at its exact revision in an isolated checkout. Use the [change evidence instructions](../sg-change-report/SKILL.md#capture-and-trace-the-evidence), including terminal or document captures when the change has no UI.
2. **Detect applicable lanes.** Inspect the changed symbols and their immediate contracts/tests for
   backend code, UI/routes, and semantic candidates. Logic candidate signals include lifecycle/state
   transitions, retries, transactions, ordered effects, workers/callbacks, authorization across
   entry points, and algorithms with conservation, boundary, termination, or complexity properties.
   Always do this bounded detection; the user does not opt into it.

   Follow the diff through its callers to identify affected user actions, including commands,
   retries and background work whose result is visible to a person. Include their user-rule review
   in the same plan regardless of whether there is a screen or a Logic Audit candidate.

   Classify Logic Audit before asking about scope:

   - **applicable**: name the candidate in the proposed plan and include the lane;
   - **not applicable**: say no procedural/algorithmic candidate was detected and record the reason;
   - **ambiguous**: fold one short clarification into the scope question, naming the candidate and
     why its contract is unclear. Never ask the user what a lane or flag means.

   Classify the boundary lane the same way. Candidate signals: the diff touches identity or
   permission signals, outgoing calls or exports, rendering or execution of received data,
   identifiers taken from requests or files, or modes and flags that relax a control.

   Check whether a live instance or long-running job shares this machine (running processes, the
   project's own status commands), or ask in the scope question. If one does, run only targeted
   tests during the lanes and the full suite once at the end, so the live work keeps its resources,
   and say so in the plan.

   If the visual lane is applicable but `{base_url}` is down and `_config.yaml` declares `app.start`, start the app once for the whole pipeline: `node visual-tests/shipguard.mjs serve` (copy the CLI from `$SHIPGUARD_PLUGIN_ROOT/cli/shipguard.mjs` if missing). Stop it after Phase 5 with `node visual-tests/shipguard.mjs stop` — only if the CLI started it.

2bis. **Write the lane manifest.** Create `visual-tests/_results/run.json` now and update it after every phase, so skipped work is *declared*, never silent:

```json
{
  "schema_version": "1.0",
  "run_id": "run-<timestamp>",
  "timestamp": "<iso>",
  "scope": {"type": "diff", "value": "<ref>", "head_sha": "<full-sha>"},
  "lanes": {
    "audit":   {"status": "pending", "reason": "awaiting Phase 1"},
    "logic":   {"status": "pending", "reason": "awaiting Phase 1.5"},
    "boundary": {"status": "pending", "reason": "awaiting Phase 1.6"},
    "process": {"status": "pending", "reason": "awaiting Phase 2"},
    "visual":  {"status": "skipped", "reason": "no agent-browser"},
    "crawl":   {"status": "not-applicable", "reason": "crawl is a CLI recette lane (shipguard run) — not part of the diff pipeline"}
  }
}
```

Lane statuses: `pending` | `running` | `ran` | `skipped` | `not-applicable` | `error` |
`needs-agent` — every non-`ran` status MUST carry a `reason`. Initialize each planned lane as
`pending`, switch it to `running` immediately before invoking the lane, and use `ran` only after its
declared result exists and can be read. A lane that fails becomes `error`; never leave a completed
run with `pending` or `running`. Write each transition atomically so an interruption cannot turn
planned work into a false execution receipt. Record the full commit SHA from `git rev-parse HEAD`
in `scope.head_sha` at initialization (matching `sg-boundary-audit`), and update it when authorized
fixes advance `HEAD`. Before the summary, compare `scope.head_sha` against `HEAD`, each lane
result's recorded revision, and the shipping branch tip by SHA, even when `git diff` is empty; keep
any existing lane result pinned to the revision it actually read. The dashboard renders every state
as a lane chip and shows the declared reason in place of generic empty states.
For a change affecting user actions or adding or changing tests of those actions, add
`user_rules` as `pending` with reason `awaiting Phase 1 user-rule review`. Record any explicit
user exclusion as `skipped` with the reason.

3. **Freshness check (audit reuse).** The audit is the most expensive lane. If `visual-tests/_results/audit-results.json` already exists and is **newer than the last commit touching the scoped files**, offer to reuse it instead of re-running Phase 1. Never reuse silently — say what is being reused and why it is still fresh. A reused report without `base_sha` cannot count as current coverage when `run.json` declares `scope.head_sha`: the dashboard keeps its findings as historical.
4. **Ask at most one scope question.** Present the concrete scope and planned checks in plain
   language, including any Logic Audit candidate or reason it does not apply. Example:

   > Je vais vérifier les changements depuis `main` dans `src/jobs` : bugs de code, invariants du
   > cycle de retry et comportement avant/après. Aucune interface n'est touchée. Je lance ce
   > périmètre ?

   If the user's request already fixes the scope and checks unambiguously, proceed without asking a
   redundant question. Never make the user choose among internal lane names.

---

## Phase 1 — Code audit (static find)

Run, literally:

```
/sg-code-audit {depth} --diff={ref} --report-only [--focus={path}]
```

where `{depth}` is `quick|standard|deep|paranoid` (default `standard`) and `{ref}` is the base resolved in Phase 0. The audit lane runs with **`--report-only` by default** — `sg-ship` never lets it mutate sources unless asked.

**Fix path (opt-in):** when the user explicitly asked in ordinary language to fix/apply/correct the
audit findings (or used the backward-compatible `--fix` syntax), pass that authorization to the
audit as its internal explicit opt-in:

```
/sg-code-audit {depth} --diff={ref} --fix [--focus={path}]
```

The tree **mutates during Phase 1** in this case, so after the audit lane finishes, **re-resolve the scope** before Phase 2 (the audit's fixes are now part of the tree) and label the audit-fix delta **separately** in the Phase 5 summary — never blend the audit's edits into the user's own change.

**Before writing fixes and again before merging**, list other unmerged branches and worktrees and
any commits newer than `head_sha` that touch the files to be fixed (`git log {head_sha}..{ref} --
{files}` for each). Report each overlap and reconcile with that work instead of stacking a second
fix; a fix ported mechanically onto a moved line must be verified again on that line.

**Verify every fix lot independently**, whichever workflow wrote it. The audit lane and
`sg-fix-user-rules` already do it; for any other lot, such as one from `sg-visual-fix`, dispatch one
verifier that did not write it, with the brief of
[`sg-code-audit` Step 2.6](../sg-code-audit/SKILL.md#step-26-independent-fix-verification-fix-mode).
Report the findings before merging.

This produces `visual-tests/_results/audit-results.json` with `impacted_backend[]` (`{endpoint, reason, severity}` objects) and `impacted_ui_routes[]` (`{route, reason, severity, bug_count}` objects) — the lists the next lanes consume.

Update `run.json` to `audit.status = "running"` before invoking the lane, then to `ran` with its
result path only after `audit-results.json` is readable. For a newly invoked audit, capture its
announced `run_id` and require that the canonical JSON has that exact `run_id` and `base_sha` and
its named `runs/{run_id}/dispatch.json` has `status: "completed"`. Existence, modification time,
and unchanged source HEAD alone cannot prove that this invocation succeeded. Record `error` plus
the observed reason for `incomplete_artifact_transport` or any missing/mismatched result, even
when an older canonical report is still readable. Keep that old report as history; do not pass
`--from-audit` to later lanes after this failure or present it as the new audit. Explicit reuse
offered in Phase 0 remains a separate, announced choice.

If the audit finds nothing impacted, note it and still run the diff-scoped process-check (a clean audit doesn't mean the behavior didn't change).

---

### Review the affected user actions

When the scoped change affects an action through a screen, CLI, API or background job,
or adds or changes tests of it, invoke
[`sg-test-audit`](../sg-test-audit/SKILL.md) on the affected journeys
and their tests. Pass the scope and revision agreed in Phase 0, including any selected local
changes. If the committed revision alone is in scope and local files differ, inspect the
committed sources for those paths. Reuse evidence from the static audit and the subsequent
logic, process or visual checks for the same action and target.

For each restriction, identify the damage it prevents and how the authorized person completes
the action. Compare the reported and ordinary cases. State what was observed and which case
still needs verification. A green test, a hidden button or an early return cannot establish
delivery of the intended result. Signal a proposed new block and its effect for the requester
to decide. A recommendation from a reviewer or simulated persona stays a proposal.

Set `user_rules` to `running` before the review. Record `ran` only once the scoped
`rapport-regles.md` can be read in the temporary review directory. If the review fails,
record `error` and its reason and continue with the other applicable work. Link the
external report in the final response. Keep per-case gaps visible there even when the
review ran successfully.

## Phase 1.5 — Logic audit (semantic contract check)

After Phase 0 confirmation, run the bounded discovery internally unless the user explicitly
excluded semantic checking:

```
/sg-logic-audit --from-audit --diff={ref} --report-only [--focus={path}]
```

It extracts traceable obligations for workflows, state machines, retries, transactions, and
non-trivial algorithms impacted by the diff, searches for counterexamples, and writes
`visual-tests/_results/logic-results.json` plus `logic-report.md`. It is always report-only.

For an applicable candidate, continue through the semantic trace. For a candidate classified
not-applicable in Phase 0, stop after discovery and write the valid `not-applicable` result. Update
`run.json` with `logic.status = "ran"` and its result path in both cases: the skill executed and
declared its result. Skip the lane only when the user excluded it in ordinary language, and record
that exact exclusion.

As with every executable lane, set `logic.status = "running"` before invocation; its initial
`pending` state never counts as semantic coverage.

Logic findings judge absolute contracts and invariants. They do not replace the before/after
process lane, even when the logic result is clean.

## Phase 1.6 — Boundary audit (trust and egress)

When classified applicable, run:

```
/sg-boundary-audit --diff={ref} --report-only [--focus={path}]
```

It writes `visual-tests/_results/boundary-results.json` and `boundary-report.md`. Set `running`
before invocation and `ran` only once the result is readable. Otherwise record `not-applicable`
with the Phase 0 reason, or `skipped` with the user's exclusion.

---

## Phase 2 — Process check (dynamic behavior)

Run, literally:

```
/sg-process-check --from-audit --diff={ref} [--mode=reason|hybrid|execute]
```

(mode passthrough, default `reason`). It reads `impacted_backend[]`, simulates the behavioral delta of the changed units (reasoning by default, no infra), and writes `visual-tests/_results/process-results.json` — including any `impacted_ui_routes[]` and `surprise` flags. Findings stay tagged **reasoned vs measured**.

Set `process.status = "running"` before invocation and `ran` only after the result is readable.

---

## Phase 3 — Visual confirm (browser)

Unless `--no-visual`, no UI was detected, or agent-browser is unavailable — run, literally:

```
/sg-visual-run --from-audit --from-process
```

When Logic Audit ran, use its internal bridge:

```
/sg-visual-run --from-audit --from-logic --from-process
```

sg-visual-run **unions every selected route list** (dedupes by route, highest severity wins, ordered severity-first) and confirms the impacted routes in the browser. If the lane is skipped, **say why** (no UI / no agent-browser / `--no-visual`) — never imply visual coverage that didn't run. Record the skip in `run.json` too (status `skipped` + the stated reason) — the spoken reason alone is not enough.

When selected, set `visual.status = "running"` before invocation and `ran` only after
`visual-results.json` is readable.

**Staleness guard:** before consuming `audit-results.json`, `logic-results.json`, or `process-results.json` here (and in Phase 4), check they are not older than the current scope's last commit. Never consume results older than the scope's last commit without saying so.

---

## Phase 4 — Unified review

Run, literally:

```
/sg-visual-review
```

It builds the single dashboard from `visual-tests/_results/`. Signals land side by side as tabs: **Visual Tests** (browser), **Code Audit** (static, `audit-results.json`), **Logic** (contracts/invariants, `logic-results.json`), and **Process** (behavior delta, `process-results.json`) — plus **Recorded** for recorded manifests. The human annotates and decides; `/sg-visual-fix` handles anything they choose to fix.

When the visual lane was skipped (user exclusion, headless project, or no browser driver), the
dashboard still shows **Code Audit**, **Logic** when applicable, and **Process** — every lane writes
its results to `visual-tests/_results/`, so the review works without a browser run.

The boundary lane appears as a lane chip and its `boundary-results.json` findings are projected
into the Findings tab (marked historical when the boundary lane did not run or read another
`head_sha`); link `boundary-report.md` in the summary for full egress and coverage details.

---

## Phase 5 — Consolidated summary

Print one summary across all applicable lanes:
- **Static:** bugs by severity (from `visual-tests/_results/audit-results.json`)
- **Logic:** confirmed violations / risks / contract conflicts / uncovered, `not applicable — reason`, or `skipped — user exclusion` (from `logic-results.json`)
- **Boundaries:** findings by boundary and every egress without established approval, or the lane's reason (from `boundary-results.json`)
- **Target and coverage:** `head_sha`, the base and any drift since Phase 0. Report the code and boundary lanes' coverage (counts read fully and by diff only) and list every changed file a lane did not read, with its reason. Never call the change ready while a changed file was not read, unless the summary names it as a gap.
- **User actions** (when applicable): list the proposal IDs, intended targets, observed outcomes for the reported and ordinary cases, and remaining verification. Link the temporary user-rule report in the summary.
- **Behavior:** units changed / new errors / surprises, reasoned-vs-measured mix (from `visual-tests/_results/process-results.json`)
- **Visual:** pass/fail on impacted routes (or "skipped — reason")
- **Issue and PR evidence:** link the issue, the before and after screenshots of the same scenario, and the underlying evidence. Include both revisions, reproduction conditions and observed results. Capture terminal or document evidence for changes without a UI. Mark missing captures incomplete with their reason and reproduction steps.
- **Findings:** total from `visual-tests/_results/findings.json` with the evidence mix (measured/reasoned/manual) — the dashboard's Findings tab is the entry point
- **Tokens / cost:** report token volume and cost only when a real usage source supplies each value; identify that source and its coverage. For either missing value, state `not available`; never estimate or infer it from test durations, findings, prompts, or model pricing. Do not store prompts, identities, absolute paths, or private data.
- **Audit-fix delta** (only under `--fix`): what the audit lane itself changed, labeled separately from the user's own diff
- The dashboard URL, and the single most important thing for the human to look at first.

`sg-ship` itself **never fixes and never decides** — it sequences the find/check/simulate/confirm lanes and hands the human one place to judge. (Under `--fix`, the fixes are the audit lane's, applied under that lane's own rules; `sg-ship` still only sequences.)

---

When the user selects user-rule proposals from this summary, hand the existing report, the
identified proposals and their accepted selection to [`sg-fix-user-rules`](../sg-fix-user-rules/SKILL.md).
Use the same selection if the person has already accepted it. This follow-up has its own
implementation and verification steps.

## Graceful degradation (stay lean)

- **No semantic candidate** → keep the valid `not-applicable` result and continue; do not claim an audit was skipped.
- **No backend / no API** → process-check still runs in `reason` on the diff'd functions; its API seam is simply not used.
- **No UI / no agent-browser / user excludes visual checking** → skip Phase 3, log the reason, continue — the dashboard still shows the non-visual evidence.
- **Fix policy:** `--report-only` applies to the audit lane (and is its default under `sg-ship`); process-check and visual-run never modify sources by design. Only `--fix` allows mutation, and only in the audit lane.
- **Clean audit** → still run process-check on the diff; a no-bug audit is not a no-change diff.
- Any lane that errors is reported and the pipeline continues with the others (partial results beat no results).

---

## Final checklist

- [ ] Target confirmed against recent branches and worktrees; `head_sha` pinned and drift reported
- [ ] Scope resolved once with a named base (unshipped line offered when applicable); one plain-language scope/plan question asked only if needed
- [ ] Live instance or long job on the machine checked; heavy runs limited accordingly
- [ ] `/sg-boundary-audit --diff={ref} --report-only` run when applicable → `boundary-results.json`, or its reason recorded
- [ ] Every changed file read fully, read by diff, or named as not read in the summary
- [ ] Before fixing and before merging: overlapping branches, worktrees and newer commits checked; each fix lot verified independently
- [ ] Logic candidate detection integrated into that scope decision; no flag or lane knowledge requested from the user
- [ ] Freshness check done — a still-fresh `visual-tests/_results/audit-results.json` offered for reuse before re-running the audit lane
- [ ] `/sg-code-audit {depth} --diff={ref} --report-only` run (or with explicit `--fix`, with scope re-resolved afterwards) → `visual-tests/_results/audit-results.json`
- [ ] `/sg-logic-audit --from-audit --diff={ref} --report-only` run for applicable candidates → `logic-results.json`; `not-applicable` or explicit user exclusion recorded honestly
- [ ] `/sg-process-check --from-audit --diff={ref}` run (mode passthrough) → `visual-tests/_results/process-results.json`
- [ ] `/sg-visual-run --from-audit [--from-logic] --from-process` run (union of selected route lists, dedupe by route, highest severity wins), or skipped **with a stated reason**
- [ ] `/sg-visual-review` built — one dashboard with Visual Tests, Code Audit, Logic, Process, and Recorded tabs
- [ ] Issue or PR work has matching before and after screenshots and a trace to the request, revisions, and observed result. Missing evidence is explicitly marked incomplete.
- [ ] Before an authorized push, apply the [test audit](../sg-test-audit/SKILL.md#review-new-tests-before-pushing) to the exact outgoing diff. Reuse matching Phase 1 evidence and report gaps before pushing.
- [ ] `visual-tests/_results/run.json` written and updated after each phase — every skipped/not-applicable lane declared with a reason
- [ ] No final lane remains `pending` or `running`; `ran` names only a readable result produced or explicitly reused by this run
- [ ] Consolidated cross-lane summary printed (audit-fix delta labeled separately under `--fix`); no fixes/decisions made by sg-ship itself
