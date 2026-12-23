import { execFileSync } from 'node:child_process'

execFileSync('python3', ['-B', '-E', '-s', 'scripts/test_pr_gate.py'], {
  cwd: new URL('../', import.meta.url),
  stdio: 'inherit'
})
