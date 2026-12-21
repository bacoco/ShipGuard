#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skill = readFileSync(join(here, "SKILL.md"), "utf8");
const phase = skill.match(/2bis\. \*\*Write the lane manifest\.\*\*[\s\S]*?```json\n([\s\S]*?)\n```/);

assert.ok(phase, "Phase 0 run.json example is missing");
const manifest = JSON.parse(phase[1]);
const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Require the audited full SHA from initialization (matching sg-boundary-audit).
function hasAuditedHeadSha(doc) {
  const value = doc?.scope?.head_sha;
  return typeof value === "string" && FULL_SHA_RE.test(value);
}

assert.equal(
  manifest?.scope?.head_sha,
  "<full-sha>",
  "Phase 0 run.json example must declare scope.head_sha as <full-sha>",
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
assert.equal(
  hasAuditedHeadSha({ ...manifest, scope: { type: "diff", value: "main", head_sha: "abc123" } }),
  false,
  "a manifest with an abbreviated scope.head_sha must be rejected",
);
assert.equal(
  hasAuditedHeadSha({ ...manifest, scope: { type: "diff", value: "main", head_sha: " " + "a".repeat(40) + " " } }),
  false,
  "a manifest with a whitespace-padded scope.head_sha must be rejected",
);

function laneRecordedRevision(laneResult) {
  return laneResult?.head_sha ?? laneResult?.scope?.head_sha ?? laneResult?.base_sha ?? null;
}

// Compare revisions by SHA, never by diff emptiness, and keep prior results pinned.
function evaluateTargetRevision(manifestDoc, currentTipSha, laneResult) {
  assert.ok(hasAuditedHeadSha(manifestDoc), "missing or non-full scope.head_sha");
  const auditedSha = manifestDoc.scope.head_sha;
  const targetDrift = currentTipSha !== auditedSha;
  const laneRevision = laneRecordedRevision(laneResult);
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
const repoReal = realpathSync(repo);
const isolatedEnv = { ...process.env };
for (const key of [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
]) {
  delete isolatedEnv[key];
}
Object.assign(isolatedEnv, {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});
const git = (...args) =>
  execFileSync("git", args, {
    cwd: repoReal,
    encoding: "utf8",
    env: isolatedEnv,
  }).trim();

try {
  git("init");
  assert.equal(
    realpathSync(git("rev-parse", "--show-toplevel")),
    repoReal,
    "temporary git commands must stay isolated inside the temp repository",
  );
  git("commit", "--allow-empty", "-m", "audited");
  const auditedSha = git("rev-parse", "HEAD");
  assert.match(auditedSha, FULL_SHA_RE);

  const ordinaryManifest = { ...manifest, scope: { type: "diff", value: "main", head_sha: auditedSha } };
  for (const [label, laneResult] of [
    ["explicit head_sha", { head_sha: auditedSha }],
    ["boundary scope.head_sha", { scope: { head_sha: auditedSha } }],
    ["code-audit base_sha", { base_sha: auditedSha }],
  ]) {
    const ordinary = evaluateTargetRevision(ordinaryManifest, auditedSha, laneResult);
    assert.equal(ordinary.targetDrift, false, `${label}: matching revision must not report drift`);
    assert.equal(ordinary.laneMatchesTarget, true, `${label}: matching lane result covers the target revision`);
  }

  git("commit", "--allow-empty", "-m", "new-tip");
  const newTipSha = git("rev-parse", "HEAD");
  assert.notEqual(newTipSha, auditedSha);
  const diffExit = git("diff", "--exit-code", "HEAD^", "HEAD");
  assert.equal(diffExit, "", "fixture expects an empty diff between audited and new-tip");

  const drifted = evaluateTargetRevision(ordinaryManifest, newTipSha, { scope: { head_sha: auditedSha } });
  assert.equal(drifted.targetDrift, true, "empty-diff commit advance must still report drift");
  assert.equal(drifted.laneRevision, auditedSha, "existing lane result must stay pinned to auditedSha");
  assert.equal(drifted.laneMatchesTarget, false, "lane result from auditedSha must not claim newTipSha");

  // Authorized fix updates manifest head_sha to B while a prior reused result remains pinned to A.
  const updatedManifest = { ...manifest, scope: { type: "diff", value: "main", head_sha: newTipSha } };
  const staleReuse = evaluateTargetRevision(updatedManifest, newTipSha, { base_sha: auditedSha });
  assert.equal(staleReuse.targetDrift, false, "updated manifest matches newTipSha");
  assert.equal(staleReuse.laneRevision, auditedSha, "prior result stays pinned to auditedSha");
  assert.equal(staleReuse.laneMatchesTarget, false, "prior result from A must not claim updated tip B");
} finally {
  rmSync(repo, { recursive: true, force: true });
}

console.log("sg-ship run manifest smoke: ok");
