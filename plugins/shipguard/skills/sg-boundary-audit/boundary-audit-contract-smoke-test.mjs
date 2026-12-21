#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skill = readFileSync(join(here, "SKILL.md"), "utf8");
const ship = readFileSync(join(here, "..", "sg-ship", "SKILL.md"), "utf8");

const example = skill.match(/## Results[\s\S]*?```json\n([\s\S]*?)\n```/);
assert.ok(example, "results example is missing");
const result = JSON.parse(example[1]);

for (const key of ["base_ref", "base_sha", "head_sha", "base_evidence"]) {
  assert.ok(key in result.scope, `scope must name its ${key}`);
}
assert.deepEqual(
  result.findings[0].boundary.split("|"),
  ["identity", "egress", "execution", "ownership", "mode"],
  "every boundary lens needs a finding label",
);
assert.ok("approval" in result.egress[0], "egress entries must state their approval");
assert.deepEqual(Object.keys(result.coverage), ["read_fully", "read_by_diff", "not_read", "untested"]);
assert.ok("reason" in result.coverage.not_read[0], "an unread file needs a reason");
assert.equal(result.coverage.untested[0].reason, "auth-required", "untested auth-gated entry must state auth-required");
assert.match(skill, /401.*403.*untested/s);

assert.match(skill, /everything not yet in production/);
assert.match(skill, /Name the diff base explicitly/);
assert.match(skill, /\*\*before\*\* sending/);
assert.match(skill, /exactly one owner/);
assert.match(skill, /report-only: never edit/);

assert.match(ship, /\/sg-boundary-audit --diff=\{ref\} --report-only/, "sg-ship must run the boundary lane");
assert.match(ship, /"boundary":\s*\{"status": "pending"/, "sg-ship must declare the boundary lane");

console.log("sg-boundary-audit contract smoke: ok");
