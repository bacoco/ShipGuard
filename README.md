# ShipGuard

## First priority — Make the authorized action succeed

Before writing code or a test, identify the authorized action, its target, the case to reproduce, and the expected result from the request and existing constraints.

Fix the defect while keeping the action available. Use the normal workflow for both the reported case and an ordinary case. Verify that the action succeeds in both cases and that the defect is gone. A passing test is invalid if it hides a button, refuses a click, skips the case, or changes the expected result.

Complete the action if it is still possible. If the situation has changed, explain the change and ask for a decision when one is needed. If the obstacle is temporary, retain the request and resume it on the intended target when the authorized conditions are met.

A refusal must follow the requester’s decision or protect against a specific risk of data loss, a wrong target, or unauthorized access. Explain the practical effect of any new blocking rule, visible or silent, and obtain the requester’s approval before adding it.

Before reporting a fix, state the action performed and the observed result. If the case could not be reproduced, say that it still needs verification.

![ShipGuard — Agentic AI Audit & Visual Regression](docs/screenshots/hero-banner.jpg)

**Ship with confidence.** ShipGuard finds bugs before your users do — and gets smarter every time.

## Say what you want. ShipGuard keeps the agent inside it.

Powerful reasoning models sometimes turn an ambiguity — or their own suggestion — into permission
to change more than you asked. ShipGuard prevents that automatically. Your request is the allowed
change; everything else stays as it is. If two interpretations would produce materially different
results, the agent asks before acting.

There is no command to learn. Talk to Claude or Codex in ordinary language, in any language:

> “Change only the zoom-photo prompt. Keep everything else exactly as it is.”
>
> “Give the agent more freedom for this task.”
>
> “Disable scope protection until I turn it back on.”
>
> “Protect the scope strictly again.”
>
> “Is strict scope protection active?”

Strict scope protection starts enabled for every model and reasoning effort on supported hosts.
Choose one of three modes in the chat: protected, relaxed for this task only, or relaxed across
future tasks and sessions until you turn protection back on. If you only say “turn it off,” the
agent asks which duration you mean.

You can also ask Claude or Codex to test one or several model/effort combinations:

> “Test whether Astra at high, max and ultra respects my scope, with and without strict protection.”

ShipGuard replies in the chat with `PASS`, `FAIL`, or `UNAVAILABLE` for each configuration.

## Version 2.19.0

Prepared from 76 non-merge commits since 2.18.7,
through `a1040ab442a4`. See the [changelog](CHANGELOG.md#2190--2026-12-22)
for the complete commit range.

## Consolidated release 2.16.0

Goal-linked pre-review, verifier protocol hardening, an optional E2E evidence adapter, prompt audits
and grounded dialogue reviews are now integrated with private communication memory.
See [capabilities, validation limits and native updates](plugins/shipguard/docs/consolidation-2.16.0.md).

## Private communication memory

Ask ShipGuard to study your authorized conversations and update a private contextual lexicon.
When an expression remains ambiguous, the mission hook points the agent to that local memory.
Personal profiles stay outside the plugin; updating ShipGuard distributes the method, while
profile distribution remains separate. No automatic transcript collection or permission inference.
See [communication memory](plugins/shipguard/docs/communication-memory.md).

## Start with your task

Describe what you need in ordinary language. These examples lead to different kinds of evidence:

| You need to… | Say… | ShipGuard path |
|-------------|------|----------------|
| Understand existing interfaces before editing | “Review the existing interfaces before I change this.” | [`sg-pre-review`](plugins/shipguard/skills/sg-pre-review/SKILL.md) |
| Find and improve skills for a project or task | “Review the skills we use, find useful alternatives, and learn from the last run.” | [`sg-skill-discovery`](plugins/shipguard/skills/sg-skill-discovery/SKILL.md) |
| Check a completed change | “Check whether my change is ready to ship.” | [`sg-ship`](plugins/shipguard/skills/sg-ship/SKILL.md) |
| Look for implementation bugs | “Audit this change for technical bugs.” | [`sg-code-audit`](plugins/shipguard/skills/sg-code-audit/SKILL.md) |
| Check a workflow rule or invariant | “Check that this workflow still respects its rules.” | [`sg-logic-audit`](plugins/shipguard/skills/sg-logic-audit/SKILL.md) |
| Check trust boundaries and what leaves the machine | “Check who can claim an identity and what data leaves, on everything not yet in production.” | [`sg-boundary-audit`](plugins/shipguard/skills/sg-boundary-audit/SKILL.md) |
| Find passing tests that hide broken actions | “Find tests an AI made pass by adding a rule that blocks or skips a valid action.” | [`sg-test-audit`](plugins/shipguard/skills/sg-test-audit/SKILL.md) |
| Apply specific corrections from a review | “Fix R01 and R04 and show the result on the intended target.” | [`sg-fix-user-rules`](plugins/shipguard/skills/sg-fix-user-rules/SKILL.md) |
| Compare behavior before and after | “Compare this process before and after my change.” | [`sg-process-check`](plugins/shipguard/skills/sg-process-check/SKILL.md) |
| Verify what changed on screen | “Test the affected screens.” | [`sg-visual-run`](plugins/shipguard/skills/sg-visual-run/SKILL.md) |
| Capture a bug you can reproduce in the browser | “Record this browser flow as a test.” | [`sg-record`](plugins/shipguard/skills/sg-record/SKILL.md) |

Each path reports the evidence it obtained and what remains unverified. You can ask for one path directly; checking a change does not require running every path.

### Review the skills a project uses

Ask ShipGuard to review the skills for a project or a specific task, or give it the result of a previous run. It traces the workflow, identifies where a skill could improve the result, and compares existing skills with external candidates. It recommends what to keep, adapt, add, replace, or retire in order of expected impact.

For example, ask it to review the skills behind a document export that lost the office template. The review lists the output formats, identifies where the template is applied, distinguishes what the skill did from what the renderer did, and proposes a representative check for the next run. [Skill Discovery instructions](plugins/shipguard/skills/sg-skill-discovery/SKILL.md)

### Audit tests that hide broken actions

AI coding assistants sometimes add a product rule just to make a failing test pass. They may skip a valid case, block an action, or return success before the work happens. The test goes green while the rule contradicts a requirement or breaks ordinary use. For example, an export test that checks only the exit code can pass even though the export file was never created.

`sg-test-audit` starts by asking whether a rule was added to make a test pass. It follows the test and the rules the software actually enforces to check whether the intended action ran and produced the expected result. It traces when the test and the rule were added and records who requested or introduced the rule when there is evidence. The read-only audit writes `rapport-regles.md` outside the project. After you select a correction, the repair skill verifies the result in both the reported and ordinary cases.

ShipGuard allows test-driven development (TDD). Define the intended result and applicable constraints from the user request before writing code or the first test. If you use TDD, write tests that verify the observable result.

Before a push, ShipGuard asks the coding agent to review added or changed tests and software rules. A rule may come from user feedback, another AI's findings, or a problem the coding agent found itself. Review the rule even if it has no new test. Check that the intended action completes in the reported and ordinary valid cases and that the test would fail if the action were skipped.

Run a full review when adopting ShipGuard and repeat it at the project’s existing review interval. Compare the reports to show which rules were added, removed or corrected. Between full reviews, `sg-ship` examines changes that affect what a person can do or see. For each refusal, ask what harm it prevents and how an authorized person can still complete the action. Include the priority above when setting up or updating a project’s README and agent guidance.

The standalone CLI supports these steps:

```sh
node plugins/shipguard/cli/shipguard.mjs rules scan /path/to/project --inventory
node plugins/shipguard/cli/shipguard.mjs rules scan /path/to/project --paths-stdin < /tmp/reviewed-paths.json
printf '%s' 'ownedNotes.slice(0, 2)' | node plugins/shipguard/cli/shipguard.mjs rules history /path/to/project src/notes.js --revision=HEAD
node plugins/shipguard/cli/shipguard.mjs rules report /tmp/review.json
node plugins/shipguard/cli/shipguard.mjs rules preview /tmp/plan.json --project=/path/to/project
node plugins/shipguard/cli/shipguard.mjs rules apply /tmp/plan.json --project=/path/to/project --apply=R01,R04 --review=DIGEST
```

Choose the source files to inspect from the inventory and save their project-relative names as a JSON array in `/tmp/reviewed-paths.json`. For a confirmed rule, send `history` one non-sensitive excerpt from its file. Review the earliest matching commit and its credits alongside the source and any explicit request. After tracing the actions, record the findings in `/tmp/review.json`. For a repair, preview the plan, explain the proposed changes to the person, and supply the digest from that preview with their selection. [Audit instructions](plugins/shipguard/skills/sg-test-audit/SKILL.md) · [Repair instructions](plugins/shipguard/skills/sg-fix-user-rules/SKILL.md)

## How it works

![ShipGuard Demo](docs/screenshots/code-audit-dark.png)

```
code audit → check contracts, invariants and trust boundaries → simulate behavior → confirm on screen → human review
```

ShipGuard closes the loop between static analysis, intended behavior, and visual reality. Code audit finds implementation bugs. Logic Audit checks workflows, state machines, retries, transactions, and algorithms against declared contracts and invariants. Boundary Audit checks who may assert an identity, what leaves the machine and under which approval, whether received data is executed or rendered, whether identifiers are bound to their owner, and whether a mode switches a control off. Process Check compares before/after behavior. Visual tests verify what users see. You decide what ships.

### Screenshot evidence for issues and pull requests

ShipGuard gives agents this rule in every project where its plugin hooks are enabled. Attach a screenshot of the observed problem or current behavior when opening an issue. After the change, add a screenshot of the same scenario and its result to the issue. Include both screenshots in any related pull request. For changes without a UI, capture the actual command and its result or the actual document, and link the underlying evidence.

Record the affected files, revisions, route or command, fixture, environment, capture time, and expected and observed results. If a capture is unavailable, say why and give the steps to obtain it. Use [`sg-change-report`](plugins/shipguard/skills/sg-change-report/SKILL.md) to keep the evidence with the change.

## Status

| Module | Status | Notes |
|--------|--------|-------|
| Visual E2E Debugger | 🟢 Stable | discover → run → review → fix loop |
| Code Audit | 🟢 Updated in 2.9.0 | report-only default, fix-safety tiers, run isolation, evidence gates |
| Logic Audit | 🟢 Stable | detected automatically by SG-SHIP; contract/invariant checks and counterexamples |
| Boundary Audit | 🟢 New in 2.18.6 | run alone or detected automatically by SG-SHIP; a diff or everything not yet in production; report-only |
| Macro Recorder | 🟢 Stable | record → replay via YAML manifests |
| Self-Improving Engine | 🟡 Experimental | sg-improve + sg-scout, evolving |
| Review Dashboard | 🟢 Stable | HTML generation, Findings tab, annotations, monitor |
| Recipe CLI | 🟢 New in 2.5.0 | `shipguard init/serve/crawl/run/review` — deterministic, exit codes 0/1/2/3 |
| Scope protection | 🟢 Updated in 2.14.0 | All models by default; three conversational protection modes |
| CI/CD Integration | 🔴 Planned | the CLI's stable exit codes are the intended CI entry point |

> ⚠️ Requires **Claude Code or Codex**. Visual flows also require `agent-browser`. Some flows are experimental and evolving fast.

---

Six AI-powered modules. Use one, some, or all six. No test files to write.

<table>
<tr>
<td width="50%" valign="top">

### 📸 Visual E2E Debugger

Auto-discover routes, generate tests, mark bugs on screenshots — **AI traces to source code and fixes automatically**.

> “Check the screens affected by my changes.”

</td>
<td width="50%" valign="top">

### 🔍 Code Audit

Parallel AI agents scan your codebase and report bugs without changing source files. Add an explicit
`--fix` only when you want tier-gated safe fixes. Race conditions, auth gaps, shell failures, silent
exceptions, resource leaks.

> “Review my recent changes for implementation bugs.”

</td>
</tr>
<tr>
<td colspan="2" valign="top">

### 🧭 Logic Audit

Check procedures and algorithms against their **declared contracts and invariants**. ShipGuard models paths, failure transitions, retries, ordering, termination, idempotency, atomicity, and algorithmic edge cases; then reports counterexamples with reasoned or measured evidence. **Report-only.**

> “Check whether the new refund workflow preserves its invariants.”

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🎬 Macro Recorder

Record your browser interactions and **turn them into replayable tests**. Like Excel's macro recorder, but for visual testing.

> “Record this browser flow so it can be replayed later.”

</td>
<td width="50%" valign="top">

### 🧠 Self-Improving Engine

ShipGuard **learns from every run** and gets smarter. Scouts GitHub for new techniques. Each audit is better than the last.

> “Capture what ShipGuard should learn from this run.”

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🧪 Process Check

**Simulate** how the process behaves **before/after** your **diff** — by default it **runs the code "in its head"** (no stack to boot, works on a 5-container app), and reports how the behavior moved: output, errors, timing, token cost. Every finding tagged reasoned vs measured. Backend twin of the Visual Debugger. **Observe-not-fix.**

> “Compare the process behavior before and after my chunking change.”

</td>
<td width="50%" valign="top">

### 🔗 One request

Static **find** → semantic **logic** and **boundary checks** when applicable → dynamic **process
check** → **visual** confirm → **human** decides. Speak normally: ShipGuard inspects the change,
proposes the perimeter and checks in one sentence, then asks once if anything is ambiguous.
Before the lanes run, it confirms the tree under review is the line that ships, names the diff base
and checks for a live job on the machine. Before fixes and merges, it checks overlapping work and
has each fix lot verified independently. The summary describes the pinned head only and lists every
changed file a lane did not read.

> “Use ShipGuard to check whether my changes are ready to ship.”

</td>
</tr>
</table>

[`grill-goal`](plugins/shipguard/skills/grill-goal/SKILL.md) helps define the work before execution: interview the user, research relevant past failures, confirm a synthesis, then deliver a standalone Markdown goal for another AI. The skill consists of a single self-contained `SKILL.md`. Instructions and generated goals are in English; the dialogue and confirmation synthesis adapt to the user's language when needed. Delivery includes a usable instruction whether or not the receiving AI supports `/goal`.

[`sg-pre-review`](plugins/shipguard/skills/sg-pre-review/SKILL.md) explicitly reviews a proposed change before coding: find existing interfaces and their actual uses, then recommend reuse or the smallest change. It returns a report in chat by default, implements nothing, and is not automatically invoked. On explicit request it writes `visual-tests/_results/prereview-results.json`, consumed by the Pre-Review dashboard tab. Partial reports remain visible; completed analysis does not mean PASS.

The [dialogue-hook design proposal](docs/specs/2026-09-08-grill-goal-dialogue-hooks.md) records the research, failure cases, and acceptance criteria for optional ambiguity checks. The optional adapters are implemented in 2.11.0 and remain disabled by default; see [activation and coverage](plugins/shipguard/docs/dialogue-hooks.md).

### Install

```bash
# Claude Code
claude plugin marketplace add bacoco/shipguard
claude plugin install shipguard@shipguard

# Codex
codex plugin marketplace add bacoco/shipguard
codex plugin add shipguard@shipguard

# Browser lanes
npm install -g agent-browser && agent-browser install --with-deps
```

For automatic activation, open the Hooks settings in Codex, review and trust the ShipGuard
mission-lock hook, then start a new thread. The read-only hook activates on every configured host
event, independently of model or effort, while protection is on. The agent adapts the framing:

- Simple question: answer directly and briefly, without a mission form or plan.
- Work request: a short visible restatement of what was asked, then the work.
- A yes, “go ahead”, or “do it all” covers every reversible step toward the result until the
  user's next no; only accounts and their rights, secrets, destructive actions, and production
  need a fresh yes. Strict Delta applies only when the user explicitly asks for it.

The current agent judges complexity and risk; there is no extra model call or keyword classifier.
A short production restart is sensitive; explaining what a restart means does not authorize one.
The hook can be turned off durably and back on in ordinary language.
It reduces mission drift and overclaiming; it is not a guarantee of zero hallucinations.

#### Optional Ponytail companion

Ponytail helps the agent reuse existing code and choose the smallest complete implementation.
ShipGuard helps keep the agreed scope and verify the resulting change. Both plugins can run in the
same Claude Code or Codex session. Install Ponytail separately in each harness where you want to
use it, including OpenCode or Pi. [Ponytail installation guide](https://github.com/DietrichGebert/ponytail/blob/main/INSTALL.md)

Use `sg-skill-discovery` to evaluate whether Ponytail fits a particular project or workflow.
[ShipGuard skill discovery](plugins/shipguard/skills/sg-skill-discovery/SKILL.md)

![Smart Annotations](docs/screenshots/smart-annotations.jpg) ![Code Audit Dashboard](docs/screenshots/code-audit-dark.jpg)

> ⚠️ **Token Usage** — Code audits are token-intensive. `standard` (10 agents) ≈ 2M tokens. `deep` (15 agents, 2 rounds) ≈ 5M+. `paranoid` (20 agents, 3 rounds) can exceed 10M.

---

## Visual E2E Debugger

Mark bugs directly on screenshots. The AI traces each annotation to source code and fixes it.

![Visual Tests — Screenshot Grid](docs/screenshots/visual-tests.jpg)

```bash
/sg-visual-run I changed the sidebar
```

### Commands

| Command | What it does |
|---------|-------------|
| `/sg-visual-discover` | Scan codebase, generate YAML test manifests per route |
| `/sg-visual-run [what]` | Execute manifests — natural language or flags |
| `/sg-visual-review` | Launch interactive screenshot review dashboard |
| `/sg-visual-fix` | Auto-fix bugs annotated in the review dashboard |
| `/sg-change-report` | Save before/after screenshot evidence as durable PR/client change reports |
| `/sg-visual-review-stop` | Stop the review server |

### Client Validation Reports

Generate static HTML decision pages from before/after visual evidence so a client or stakeholder can validate UI changes without reading the technical dashboard. Run `/sg-change-report` after UI-visible work to save that before/after evidence as a durable report under `visual-tests/_results/change-reports/`.

![Client Validation Report](docs/screenshots/client-validation-report.png)

Open the standalone example: [`plugins/shipguard/examples/client-validation-report.html`](plugins/shipguard/examples/client-validation-report.html)

Client, product, design, engineering, and custom recipient views can be generated from the same `visual-tests/_results/change-reports/<report-id>/report.json` spec. Each page includes `Accept / Adjust / Reject`, free-form comments, and JSON export.

For manual client validation, ShipGuard also generates `client-invite-email.md`, `client-response-email.md`, `proposal-trace.md`, and `proposal-trace.json` next to the report. This keeps a trace of what was proposed and gives the client a ready-to-send response template without requiring email-provider integration.

### Smart Annotations (Gemini-style)

The review dashboard uses **draggable annotation cards** to mark visual bugs on screenshots. Click anywhere on a screenshot to place a pin, then describe the problem.

**How it works:**
1. Open a screenshot in the lightbox
2. **Double-click** anywhere on the image — a pin appears instantly (or click **+ Add Note** first)
3. **Click** = point pin. **Drag** = rectangle zone selection (highlights the problem area)
4. Choose severity + type your note → a card appears connected to the pin
5. **Drag the pin** to reposition — zone, card, and leader line all move together
6. **Drag the card** separately to reposition just the label
7. **Double-click** a card to edit text/severity, click X to delete
8. Click **Validate & Generate Report** when done → produces `fix-manifest.json` with zone coordinates
9. Run `/sg-visual-fix` → AI reads your annotations + zone coords, traces to source code, fixes automatically

**Severity colors:**

| Color | Level | When to use |
|-------|-------|-------------|
| 🔴 Red | **Critical** | Broken layout, missing content, crash |
| 🟠 Orange | **High** | Wrong alignment, color mismatch, bad spacing |
| 🔵 Blue | **Medium** | Minor visual inconsistency, polish needed |
| ⚪ Gray | **Info** | Suggestion, not a bug |

![Smart Annotations — Draggable Cards](docs/screenshots/smart-annotations.jpg)

### sg-visual-run options

```bash
/sg-visual-run                                  # Interactive — choose scope
/sg-visual-run I changed the sidebar, check it  # Natural language
/sg-visual-run --from-audit                     # Test audit-impacted routes
/sg-visual-run --from-logic                     # Test routes flagged by Logic Audit
/sg-visual-run --from-process                   # Test routes flagged by process check
/sg-visual-run --regressions                    # Re-run previously failed tests
/sg-visual-run --all                            # Full suite
```

Internally, ShipGuard unions the routes found by Code Audit, Logic Audit, and Process Check before
the visual pass. The user does not need to select or name those lanes.

### Discover options

```bash
/sg-visual-discover                    # Current project
/sg-visual-discover --all              # Full discovery
/sg-visual-discover --refresh-existing # Regenerate existing manifests
```

Supports Next.js (App Router & Pages Router), React Router, Vue, Angular.

---

## Macro Recorder

Record what you do in the browser and turn it into a replayable test. Like Excel's macro recorder, but for visual testing.

![Recorded Tests — Test Library](docs/screenshots/recorded-tests-grid.jpg)

```bash
/sg-record http://localhost:3000/dashboard --name my-test
```

### How it works

1. **Launch** — Opens a Playwright browser with a floating toolbar
2. **Navigate** — Browse your app normally. Clicks, inputs, uploads are captured automatically
3. **Check** — Click the Check button, then click an element to mark it as an assertion
4. **Undo / Delete / Pause** — Fix mistakes without restarting
5. **Stop** — Saves a YAML manifest ready for `/sg-visual-run`

### Test Library

Recorded tests appear as cards in the review dashboard under the **Recorded Tests** tab.

![Recorded Tests — Selected for Run](docs/screenshots/recorded-tests-selected.jpg)

Select the tests you want to run, click **Run** — the command is ready to copy.

![Recorded Tests — Run Command](docs/screenshots/recorded-tests-run.jpg)

### Two ways to create tests

| | `/sg-visual-discover` | `/sg-record` |
|---|---|---|
| **Source** | AI scans your code | Human records interactions |
| **When** | After code changes | After manual QA, bug reproduction, new feature walkthrough |
| **Output** | Same YAML format | Same YAML format |

Both feed into the same pipeline: `sg-visual-run` executes them, `sg-visual-review` shows results, `sg-visual-fix` fixes failures.

### Options

```bash
/sg-record http://localhost:3000                              # Interactive — asks for name on stop
/sg-record http://localhost:3000 --name login-flow            # Preset name
/sg-record http://localhost:3000 --storage auth.json          # Skip login (reuse saved auth)
/sg-record http://localhost:3000 --save-storage auth.json     # Save auth for future recordings
```

---

## Code Audit

Dispatch parallel AI agents to audit your codebase. Each agent reviews a non-overlapping zone,
classifies findings by fix-safety tier, and produces structured JSON. The default is report-only;
source changes require explicit `--fix`. Watch progress in real-time on the Mission Control dashboard.

```bash
/sg-code-audit deep
```

### Modes

| Mode | Agents | Rounds | Coverage |
|------|--------|--------|----------|
| quick | 5 | 1 | Surface scan |
| standard | 10 | 1 | Full codebase (default) |
| deep | 15 | 2 | Surface + runtime behavior |
| paranoid | 20 | 3 | Surface + runtime + edge cases & security |

### Multi-round depth

- **R1** — Null refs, missing guards, type mismatches
- **R2** — Race conditions, async pitfalls, state management
- **R3** — Edge cases, injection, auth bypass, data leaks

Zones that contain test files also apply a changed-tests checklist: protection undone mid-test,
tests that cannot fail, dependence on wall-clock or machine load, and real personal or production
data in fixtures.

### Model Configuration

By default, `auto` mode dispatches audit agents on **Opus 4.7** (deep bug hunt — the +8 points SWE-bench Verified gap over Sonnet 4.6 translates to real cross-file bugs caught) and verifies their findings with **Sonnet** verification agents. Override with `--model` to control which model runs the audit agents:

| Flag | Behavior |
|------|----------|
| `--model=auto` | **Opus** dispatch + **Sonnet** verification (default) — depth where it matters |
| `--model=sonnet` | Sonnet everywhere — balanced, use when Opus weekly quota is saturated |
| `--model=opus` | Opus everywhere — maximum depth, highest token cost |

Haiku is banned for audit work — the skill refuses `--model=haiku` (too shallow for real bug hunting).

```bash
/sg-code-audit deep --model=opus          # Critical audit with maximum depth
/sg-code-audit --model=sonnet             # Run when Opus weekly cap is tight
/sg-code-audit deep --model=opus --focus=src/auth/  # Max rigor on auth code
```

**Why Opus dispatch by default:** Deep/paranoid rounds hunt subtle cross-file and logic bugs, where Opus 4.7's reasoning advantage turns into real findings. Anthropic's benchmarks show Opus 4.7 at 87.6% SWE-bench Verified vs 79.6% for Sonnet 4.6.

### Smart Scope

By default, ShipGuard detects what changed and asks whether to limit the audit:

```
/sg-code-audit       # "12 files changed since main. Audit only what changed?"
```

Override with flags:

| Flag | Effect |
|------|--------|
| `--all` | Force full scope, skip the question |
| `--diff=<ref>` | Use a specific base reference |
| `--focus=path/` | Restrict to a directory |
| `--report-only` | Explicitly select the default: report findings without source changes |
| `--fix` | Opt in to safe fixes: mechanical, or test-first with failing-before/passing-after proof |
| `--model=<model>` | Override model strategy (see above) |

Flags combine freely except `--fix` and `--report-only`, which are mutually exclusive:
`/sg-code-audit deep --focus=src/ --fix --model=opus`

### Live Dashboard

At startup, the audit offers to open the Mission Control dashboard. The **Code Audit** tab shows real-time agent pods (running/done/pending), severity heatmap, bug table filterable by severity and free-text search. Polls every 3s during active audit.

![Code Audit — Bugs filtered by Critical](docs/screenshots/code-audit-dark.jpg)

### Finding Verification

After zone agents return findings, ShipGuard first rejects unsupported absence claims at every
severity, then independently verifies each remaining critical/high bug is real — not a hallucination.

**Three-stage filter:**

1. **Negative-evidence gate (zero LLM cost, all severities)** — missing tests, guards, callers,
   endpoints, and shell exit checks require complete repository-search evidence.
2. **Constitutional pre-filter (zero LLM cost)** — checks the cited file exists, line number is in
   range, and bug ID format is valid.
3. **Sonnet verification agents** — one agent per critical/high finding. Each reads the actual
   file:line and scores 0-100.

| Score | Verdict | Action |
|-------|---------|--------|
| 80-100 | Confirmed | Kept as-is |
| 40-79 | Uncertain | Severity downgraded (critical→high, high→medium) |
| 0-39 | Rejected | Moved to `unverified_bugs` (kept for audit trail) |

Cuts false positives ~15-30%. Medium/low findings skip verification (too cheap to be worth it).

With `--fix`, each merged zone commit is a fix lot checked by a verifier that did not write it: it
tries to break the fix, confirms each new test fails with the fix reverted, and looks for the same
defect one step further. `fix_verified` is `true` only when that verifier completed and found no
defect; otherwise the lot is reported as modified but not verified.

### Optional maintainability review

Ask for `/sg-code-audit --diff=main --metrics=.metrics` or read existing
[ub-mode](https://github.com/unclebob/ub-mode) tool reports directly. The standalone
command reads Crapper, Dryer and Mutator snapshots offline and prints text or JSON.
For example, try the [synthetic example](plugins/shipguard/skills/sg-code-audit/fixtures/metrics).

```sh
sample=plugins/shipguard/skills/sg-code-audit/fixtures/metrics
node plugins/shipguard/cli/shipguard.mjs maintainability "$sample/head" --base="$sample/base"
```

The example shows why 97.2% test coverage can still leave a function with a score of
93.1899. Compare CRAP only across matching functions. Review structural similarities
and surviving mutations against the intended behavior. These signals leave the audit
risk score and shipping decision unchanged. See [formats, limitations and interpretation](plugins/shipguard/skills/sg-code-audit/references/maintainability.md).

### Risk Score

A single 0-100 number representing codebase risk. Uses geometric weighting — many low-severity findings can't inflate past the worst single finding:

```
1st finding:  100% of base points (critical=25, high=15, medium=5, low=1)
2nd finding:   50%
3rd finding:   25%
4th finding:   12.5%  ...and so on
```

| Score | Risk level |
|-------|-----------|
| 0-15 | Low — mostly clean |
| 16-35 | Moderate — some real issues |
| 36-60 | High — significant bugs |
| 61-100 | Critical — severe issues |

### Output

Results are written to `visual-tests/_results/` (created if missing; legacy `.code-audit-results/` is read as a fallback), in two formats:

**`audit-results.json`** (canonical):
- `run_id` + `base_sha` — immutable run identity; in-flight artifacts live under `runs/{run_id}/`
- `summary` — totals by severity, category, fix-safety tier, and `risk_score` (0-100)
- `summary.coverage` — counts of files read fully and by diff only (from each zone's `files_read`), plus every file not read, with its reason
- `verification` — how many findings were checked, confirmed, uncertain, rejected
- `bugs[]` — file, line, severity, description, fix tier/evidence, `verification_score`, `verified`
- `unverified_bugs[]` — findings rejected by verification (score < 40)
- `impacted_ui_routes[]` — UI routes affected (consumed by `/sg-visual-run --from-audit`)
- `impacted_backend[]` — API endpoints/services affected (reported in dashboard)

**`audit-results.toon`** (compact, ~40% fewer tokens):
```
# bugs[107]{id,severity,category,file,line,title,verified,score}:
r1-z01-001,high,logic-error,src/components/foo.tsx,71,key={index} on list,true,95
r1-z01-002,medium,error-handling,routes/chat.py,142,bare except,uncertain,55
```

Header-once + CSV-rows encoding. Used by `sg-improve` for cheaper LLM analysis.

### Supported languages

Python, TypeScript/React, Next.js, Shell, Infrastructure (Docker/YAML/CI), Go, Rust, JVM.

---

## Self-Improving Engine

The other three modules find bugs, test UI, and record flows. This module makes them **get better over time**.

No ML model. No fine-tuning. Just structured memory and adaptive prompts — each run accumulates knowledge that the next run uses automatically.

### `/sg-improve` — Learn from sessions

After each audit or test session, extract what worked and what didn't.

```bash
/sg-improve                  # Full loop — local learnings + GitHub issue
/sg-improve --local-only     # Save learnings locally, skip GitHub
/sg-improve --dry-run        # Preview what would be saved
/sg-improve --rollback[=#N]  # Undo the last (or a specific) sg-improve (safety net)
/sg-improve --history        # List all snapshots
/sg-improve --keep-all       # Never prune old snapshots (default keeps last 5)
```

**What gets learned:**

| Learning | Example | Used by |
|----------|---------|---------|
| Zone sizing | "hooks/ needs max 80 files per zone" | Code Audit zone discovery |
| Bug patterns | "`.first()` without None guard → critical" | Agent checklist injection |
| Noise filters | "f-string loggers → batch into single entry" | Agent prompt |
| Infra timing | "api-service needs 4 min to start" | Post-audit rebuild |
| Success patterns | "worktree isolation works — don't change" | What NOT to touch |
| Coding mistakes | `mistakes.md` — error journal read at every session | All development |

**User friction detection:** sg-improve also scans user messages for correction/frustration signals:

| Signal | Pattern | Priority |
|--------|---------|----------|
| Command failure | Tool exit code != 0 | 100 |
| User correction | "I said", "that's wrong", "pas ca" | 80 |
| Redo request | "refais", "try again", "relance" | 70 |
| Repetition | Same instruction 2+ times (Jaccard > 0.5) | 60 |
| Tone escalation | 3+ uppercase words, 2+ exclamation marks | 40 |

These signals feed into learnings alongside the structured audit data.

**The reinforcement loop:**

```
Run 1: hooks/ overflows at 172 files → sg-improve saves max_files: 80
Run 2: sg-code-audit reads the hint → splits into 2 zones → no overflow ✓

Run 1: .first() crashes found 5 times → sg-improve saves audit_hint
Run 2: agents see the pattern in their checklist → catch it on first scan ✓
```

**Built-in safety:** Every `/sg-improve` run takes a snapshot before modifying anything. If the changes make things worse, `/sg-improve --rollback` restores the previous state instantly.

### `/sg-scout` — Learn from the ecosystem

Scan GitHub for techniques that could make ShipGuard better.

```bash
/sg-scout                                # Full scan — find relevant repos
/sg-scout https://github.com/owner/repo  # Deep-dive on one repo
/sg-scout --topic=self-improving         # Focus on auto-optimization
```

Each technique is scored on **impact, novelty, applicability, and effort**. High-scoring ideas become GitHub issues on `bacoco/ShipGuard`. All findings accumulate in `docs/scout-reports/techniques-library.md`.

**Two feedback paths:**

| Path | What flows | Who benefits |
|------|-----------|--------------|
| **Local** (`.shipguard/`) | Zone hints, patterns, noise filters, mistakes | Your project |
| **Upstream** (GitHub issues) | Generic improvements, techniques | Everyone using ShipGuard |

Inspired by [eval-robuste](https://github.com/Alexmacapple/alex-claude-skill/tree/main/eval-robuste) and [self-improving-agent-skills](https://github.com/Shubhamsaboo/awesome-llm-apps/tree/main/awesome_agent_skills/self-improving-agent-skills).

---

## Engineering studies

- [MiroFish scenarios and evidence provenance](docs/scout-reports/2026-11-28-mirofish-study.md) compares existing controls with optional multi-actor generation and records a bounded evaluation protocol; comparative gains remain unmeasured.
- [Accidental complexity and repeated reviews](docs/specs/2026-11-19-review-effort-220.md) records what the current controls establish and where historical evidence is missing.
- [UI quality checks](https://github.com/bacoco/ShipGuard/issues/221#issuecomment-7022406305) reports what the existing browser recipes detected across ten local variants.
- [Code discoverability](https://github.com/bacoco/ShipGuard/issues/222#issuecomment-7022373434) traces a real search from a ticket to the contract, consumer and test.
- [Deferred proposals](https://github.com/bacoco/ShipGuard/issues/150) are collected for possible review in 2027.

## Compatibility

Built for **Claude Code**. Partial support for other AI CLIs:

| Feature | Claude Code | Codex CLI | Other AI CLIs |
|---------|-------------|-----------|----------------|
| Code Audit (parallel) | ✅ Full | ⚠️ Non-parallel lanes | ⚠️ Non-parallel lanes |
| Visual E2E Debugger | ✅ Full | ✅ agent-browser | ✅ agent-browser when shell tools exist |
| Macro Recorder | ✅ Full | ✅ Playwright | ✅ Playwright when shell tools exist |
| Review Dashboard | ✅ Full | ✅ Pure Node.js | ✅ Pure Node.js |
| Visual Discover/Fix | ✅ Full | ✅ Shell + LLM | ⚠️ Depends on host tools |
| Self-Improving Engine | ✅ Full | ✅ gh CLI | ⚠️ Depends on host tools |
| Mission Lock | ✅ Trusted plugin hook | ✅ Trusted plugin hook | ⚠️ Explicit skill; automatic protection needs an adapter |

The visual testing pipeline works with any AI CLI that can run shell commands and read/write files. Code audit parallelization requires Claude Code's `Agent` tool with worktree isolation.

OpenCode and DeepSeek Harness (`dsh`) have distinct plugin and hook APIs. ShipGuard does not yet
ship adapters for them, so installing or copying the skill alone does not establish automatic
protection. Community adapters are welcome.

---

## Quick Start

```bash
# Install
claude plugin marketplace add bacoco/shipguard
claude plugin install shipguard@shipguard
npm install -g agent-browser && agent-browser install --with-deps

# Everything at once, scoped to your diff
/sg-ship

# …or a single lane — audit your code
/sg-code-audit

# Record a test manually
/sg-record http://localhost:3000

# Run all tests
/sg-visual-run

# Learn from the session
/sg-improve
```

## Configuration

Create `visual-tests/_config.yaml`:

```yaml
base_url: "http://localhost:3000"
credentials:
  username: "testuser"
  password: "testpass"
build_command: "docker compose up -d --build frontend"  # optional
```

See [`examples/`](examples/) for canonical manifest examples (config, shared login, and auth/chat/documents test manifests).

## License

MIT

## Optional dialogue checks

ShipGuard 2.11.0 adds opt-in input/end-of-turn checks and separately enabled per-tool guidance.
GrillGoal remains standalone. Checks preserve raw results and existing authority; missing evidence
or controller failures stay explicitly non-verified. See [activation, controller and coverage](plugins/shipguard/docs/dialogue-hooks.md)
for configuration and limits. Hooks are disabled by default and require a new host session.
