import { execFileSync } from 'node:child_process'

execFileSync('python3', ['scripts/test_release_evidence.py'], {
  cwd: new URL('../', import.meta.url),
  stdio: 'inherit'
})
