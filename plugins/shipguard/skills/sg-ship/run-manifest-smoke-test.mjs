#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skill = readFileSync(join(here, "SKILL.md"), "utf8");
const phase = skill.match(/2bis\. \*\*Write the lane manifest\.\*\*[\s\S]*?```json\n([\s\S]*?)\n```/);

assert.ok(phase, "Phase 0 run.json example is missing");
const manifest = JSON.parse(phase[1]);

for (const lane of ["audit", "logic", "boundary", "process"]) {
  assert.equal(manifest.lanes[lane].status, "pending", `${lane} pre-claims execution`);
  assert.match(manifest.lanes[lane].reason, /awaiting Phase/, `${lane} has no pending reason`);
}

assert.match(skill, /switch it to `running` immediately before invoking the lane/);
assert.match(skill, /use `ran` only after its\s+declared result exists and can be read/);
assert.match(skill, /never leave a completed\s+run with `pending` or `running`/);
assert.match(skill, /canonical JSON has that exact `run_id` and `base_sha`/,
  'a readable historical audit must not count as the new invocation');
assert.match(skill, /dispatch\.json` has `status: "completed"`/);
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

console.log("sg-ship run manifest smoke: ok");
