import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const gate = 'plugins/shipguard/cli/zero-comment-gate.mjs'
const digest = process.argv[2]
const file = 'sample.mjs'

function check(source, expected, hash = digest) {
  writeFileSync(file, source)
  const result = spawnSync(process.execPath, [
    gate, '--rule', 'rule/rule.md', '--rule-sha256', hash, file
  ], { encoding: 'utf8' })
  assert.equal(result.status, expected, result.stderr || result.stdout)
}

check('export const answer = 42\n', 0)
check('export const answer = 42 ' + '/'.repeat(2) + ' note\n', 1)
check('export const answer = 42\n', 2, '0'.repeat(64))
