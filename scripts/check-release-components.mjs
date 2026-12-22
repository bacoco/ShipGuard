import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

mkdirSync('probe')
copyFileSync(new URL('./release-rule.cjs', import.meta.url), 'probe/rule')
const gate = '../plugins/shipguard/cli/zero-comment-gate.mjs'
const digest = process.argv[2]
const { version } = JSON.parse(readFileSync('analyzers/package.json', 'utf8'))

function check(source, expected, hash = digest, file = 'sample.mjs') {
  writeFileSync('probe/' + file, source)
  const result = spawnSync(process.execPath, [
    gate, '--pdd', process.execPath, '--analyzers', '../analyzers', '--rule-sha256', hash, '--', file
  ], { cwd: 'probe', encoding: 'utf8' })
  assert.equal(result.status, expected, result.stderr || result.stdout)
  const report = JSON.parse(result.stdout)
  assert.equal(report.schema, 'shipguard/zero-comment-gate/1')
  assert.equal(report.exit, expected)
  assert.equal(report.rule.status, hash === digest ? 'verified' : 'mismatch')
  assert.equal(report.rule.sha256, digest)
  assert.equal(report.analyzers.status, 'ran')
  assert.equal(report.analyzers.version, version)
  assert.equal(report.files.length, 1)
  assert.equal(report.files[0].status, expected === 1 ? 'violations' : 'clean')
  if (expected === 1) assert.ok(report.files[0].findings.some(item => item.rule === 'comment'))
}

check('export const answer = 42\n', 0)
check('export const answer = 42 ' + '/'.repeat(2) + ' note\n', 1)
check('export const answer = 42\n', 3, '0'.repeat(64))
check('answer: 42\n', 0, digest, 'sample.yaml')
check('answer: 42 # note\n', 1, digest, 'sample.yaml')
check('Answer.\n', 0, digest, 'sample.md')
check('```python\nanswer = 42  # note\n```\n', 1, digest, 'sample.md')
