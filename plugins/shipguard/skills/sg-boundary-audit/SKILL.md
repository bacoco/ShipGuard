---
name: sg-boundary-audit
description: "Audit trust boundaries and data egress in a change or in everything not yet in production: who may assert an identity, what leaves the machine and under which approval, whether received data is executed or rendered, whether an identifier is bound to its owner, and whether a mode switches a control off. Use when a change touches authentication or permissions, outgoing calls, exports, logs or telemetry, rendering of fetched data, identifiers taken from requests or files, or debug, demo or offline modes, even if the user never says boundary. Report only; runs alone or as an sg-ship lane. Not for file-level bug scans (sg-code-audit) or contract and invariant checks (sg-logic-audit)."
---

# /sg-boundary-audit — Trust boundaries and data egress

Read the five paragraphs under “Priorité n° 1 — Faire réussir l’action, jamais l’éviter” in the [packaged ShipGuard instructions](../sg-test-audit/SKILL.md). Apply them when judging a correction or a proposed restriction.

File-level audits see each line; this lane follows data across the boundaries where trust changes.
It answers **"can a caller claim more than it is, and does anything leave without approval?"** It is
report-only: never edit source, configuration or tests.

## Scope

Name the diff base explicitly in the scope question, with its commit and why it was chosen. Resolve
the committed scope with `git diff {base}...HEAD`, the base being the upstream merge-base or, without
an upstream, the default branch; `--diff=<ref>` overrides the base, `--all` selects the whole
repository and `--focus=<path>` restricts either. An explicit `--diff`, `--all` or `--focus` (as
`sg-ship` passes) settles the scope: do not ask again. `--report-only` spells out the default;
refuse `--fix`. State that staged or uncommitted work is outside a committed diff.

When the line under review has not shipped yet, offer **everything not yet in production** next to
the recent slice: use as base the revision that actually runs in production or was last released,
taken from deployment evidence, a release tag or the release branch. Name which evidence was used.
If none is available, say so and let the user choose the base. A recent slice of the same unshipped
line leaves earlier defects unaudited; say so when that slice is chosen.

## The five boundaries

For each changed path, follow the data to the boundary it crosses, then read the boundary code in
full. Ask:

1. **Asserted identity.** Who may set each identity, role, tenant or permission signal the code
   trusts? A value set by an upstream component is trustworthy only when the code can tell it came
   from that component. Examples: a forwarded identity header accepted from any local client; a
   command-line flag or environment variable that grants elevated rights; a client-supplied role
   field.
2. **Egress and approval.** List everything that leaves the process or the machine: external APIs
   and models, telemetry, logs and crash reports, webhooks, messages, uploads, exports. For each:
   what data, to whom, and what guarantees it was approved or redacted **before** sending. Check
   every input that reaches the outgoing call, including free text typed by a person, attachments,
   error messages and retried payloads. Examples: a user's note sent to a remote model outside the
   redaction step; a stack trace with personal data sent to an error tracker.
3. **Received data executed or rendered.** Data fetched or received must not reach HTML, a shell, a
   query, a template, a file path or a deserializer without the encoding that context requires.
   Examples: a URL fragment fetched and inserted into the page as HTML; a file name passed to a
   shell command; a stored value interpolated into a query.
4. **Identifier bound to its owner.** An identifier taken from a request, path, message or file
   must be checked against the tenant, parent record or account it is used under **before** use,
   and every side effect must land on the checked record. Example: a child identifier from the URL
   loaded without checking it belongs to the parent in the same URL, and a status written on the
   other parent.
5. **Modes that switch a control off.** Find demo, test, debug, offline, maintenance or similar
   modes and flags that bypass authentication, redaction, validation, rate limits or approval.
   Check how each is enabled, its default, and whether a production or released build can reach it.

A boundary with no changed path in scope is out of scope; name it in `boundary-report.md` rather
than skipping it silently.
Absence claims (no check, no redaction, no caller) need the complete search record required by the
[code audit's negative-evidence rule](../sg-code-audit/references/agent-prompt.md#negative-claims-require-positive-proof-of-the-search).

## Coverage

When the scope is split between readers, give every changed file exactly one owner. Each reader
returns, per file: `read fully`, `read by diff only` or `not read`, with a reason for the last two.
Never fill a gap with a guess. A clean result covers only the files read and the boundaries traced.
An expected `401`/`403` without a valid test identity leaves the protected action `untested` /
`auth-required` — never classify it as clean or covered by `read_fully` alone.

## Results

Write `visual-tests/_results/boundary-results.json` and a short `boundary-report.md` beside it.
Print the highest-severity finding first, then every egress without established approval, then the
files not read.

```json
{
  "schema_version": "1.0",
  "scope": {"mode": "diff", "base_ref": "<ref>", "base_sha": "<sha>", "head_sha": "<sha>", "base_evidence": "<why this base>"},
  "findings": [
    {
      "id": "B-001",
      "boundary": "identity|egress|execution|ownership|mode",
      "severity": "critical|high|medium|low",
      "file": "<path>",
      "line": 1,
      "title": "<short title>",
      "trace": "<entry point -> boundary -> effect>",
      "evidence": "reasoned|measured",
      "confidence": "high|medium|low",
      "fix_tier": "mechanical|test-first|human-only"
    }
  ],
  "egress": [{"destination": "<service or channel>", "data": "<what leaves>", "approval": "<guarantee, or none found>"}],
  "coverage": {"read_fully": ["<path>"], "read_by_diff": ["<path>"], "not_read": [{"path": "<path>", "reason": "<why>"}], "untested": [{"path": "<path>", "reason": "auth-required"}]}
}
```

`coverage.untested` is optional (for backward compatibility with existing consumers); record protected
actions stopped by an expected `401`/`403` without a valid test identity there instead of leaving
them implied clean.

Severity follows the [code audit calibration](../sg-code-audit/references/agent-prompt.md#severity-definitions-strict--use-only-these-4-values-lowercase).
Policy decisions on identity, egress and modes default to `human-only`. Keep secrets and personal
data out of results; cite the field or variable, not its value. If the user accepts a correction,
hand the selected findings to the owning fix workflow; this lane stays read-only.
