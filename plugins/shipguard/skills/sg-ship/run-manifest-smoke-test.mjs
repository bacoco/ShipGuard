#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skill = readFileSync(join(here, "SKILL.md"), "utf8");
const phase = skill.match(/2bis\. \*\*Write the lane manifest\.\*\*[\s\S]*?```json\n([\s\S]*?)\n```/);

assert.ok(phase, "Phase 0 run.json example is missing");
const manifest = JSON.parse(phase[1]);

// Require the audited full SHA from initialization (matching sg-boundary-audit).
function hasAuditedHeadSha(doc) {
  return typeof doc?.scope?.head_sha === "string" && doc.scope.head_sha.trim().length > 0;
}

assert.ok(
  hasAuditedHeadSha(manifest),
  "Phase 0 run.json example must record scope.head_sha at initialization",
);
assert.equal(
  hasAuditedHeadSha({ ...manifest, scope: { type: "diff", value: "main" } }),
  false,
  "a manifest without scope.head_sha must be rejected",
);
assert.equal(
  hasAuditedHeadSha({ ...manifest, scope: { type: "diff", value: "main", head_sha: "   " } }),
  false,
  "a manifest with a blank scope.head_sha must be rejected",
);

// Compare revisions by SHA, never by diff emptiness, and keep prior results pinned.
function evaluateTargetRevision(manifestDoc, currentTipSha, laneResult) {
  assert.ok(hasAuditedHeadSha(manifestDoc), "missing scope.head_sha");
  const auditedSha = manifestDoc.scope.head_sha;
  const targetDrift = currentTipSha !== auditedSha;
  const laneRevision = laneResult?.head_sha ?? null;
  const laneMatchesTarget = laneRevision === currentTipSha;
  return { auditedSha, currentTipSha, targetDrift, laneRevision, laneMatchesTarget };
}

for (const lane of ["audit", "logic", "boundary", "process"]) {
  assert.equal(manifest.lanes[lane].status, "pending", `${lane} pre-claims execution`);
  assert.match(manifest.lanes[lane].reason, /awaiting Phase/, `${lane} has no pending reason`);
}

assert.match(skill, /switch it to `running` immediately before invoking the lane/);
assert.match(skill, /use `ran` only after its\s+declared result exists and can be read/);
assert.match(skill, /never leave a completed\s+run with `pending` or `running`/);
assert.match(skill, /Record the full `head_sha` \(`git rev-parse HEAD`\)/);
assert.match(skill, /Record the full commit SHA from `git rev-parse HEAD`\s+in `scope\.head_sha` at initialization/);
assert.match(skill, /compare `scope\.head_sha` against `HEAD`[\s\S]*?by SHA, even when `git diff` is empty/);
assert.match(skill, /Results describe `head_sha` only and remain\s+pinned to the revision they actually read/);
assert.match(skill, /require that the canonical JSON has that exact `run_id` and `base_sha`/);
assert.match(skill, /its named `runs\/\{run_id\}\/dispatch\.json` has `status: "completed"`/);
assert.match(skill, /do not pass\s+`--from-audit` to later lanes after this failure/);
assert.doesNotMatch(
  phase[1],
  /"(?:audit|logic|process)"\s*:\s*\{\s*"status"\s*:\s*"ran"/,
  "Phase 0 example contains a false execution receipt",
);

assert.match(skill, /Confirm the tree under review is the line that will ship/);
assert.match(skill, /Never call the change ready while a changed file was not read/);
assert.match(skill, /Before writing fixes and again before merging/);
assert.match(skill, /Verify every fix lot independently/);
assert.match(skill, /live instance or long-running job/);

// Reproduce ordinary matching revision and empty-diff commit drift with real Git commits.
const repo = mkdtempSync(join(tmpdir(), "sg-ship-head-sha-"));
const git = (...args) =>
  execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();

try {
  git("init");
  git("commit", "--allow-empty", "-m", "audited");
  const auditedSha = git("rev-parse", "HEAD");
  assert.match(auditedSha, /^[0-9a-f]{40}$/);

  const ordinary = evaluateTargetRevision(
    { ...manifest, scope: { type: "diff", value: "main", head_sha: auditedSha } },
    auditedSha,
    { head_sha: auditedSha },
  );
  assert.equal(ordinary.targetDrift, false, "matching revision must not report drift");
  assert.equal(ordinary.laneMatchesTarget, true, "matching lane result covers the target revision");

  git("commit", "--allow-empty", "-m", "new-tip");
  const newTipSha = git("rev-parse", "HEAD");
  assert.notEqual(newTipSha, auditedSha);
  const diffExit = execFileSync("git", ["diff", "--exit-code", "HEAD^", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(diffExit, "", "fixture expects an empty diff between audited and new-tip");

  const drifted = evaluateTargetRevision(
    { ...manifest, scope: { type: "diff", value: "main", head_sha: auditedSha } },
    newTipSha,
    { head_sha: auditedSha },
  );
  assert.equal(drifted.targetDrift, true, "empty-diff commit advance must still report drift");
  assert.equal(drifted.laneRevision, auditedSha, "existing lane result must stay pinned to auditedSha");
  assert.equal(drifted.laneMatchesTarget, false, "lane result from auditedSha must not claim newTipSha");
} finally {
  rmSync(repo, { recursive: true, force: true });
}

console.log("sg-ship run manifest smoke: ok");
