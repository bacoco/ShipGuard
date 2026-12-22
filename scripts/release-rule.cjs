const { readFileSync } = require('node:fs')
const { createHash } = require('node:crypto')

const bytes = readFileSync('../rule/rule.md')
if (process.argv.length === 2) process.stdout.write(bytes)
else if (process.argv.length === 3 && process.argv[2] === '--sha256') {
  console.log(createHash('sha256').update(bytes).digest('hex'))
} else process.exitCode = 3
