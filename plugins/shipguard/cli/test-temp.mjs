import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir as shared } from 'node:os';
import { join } from 'node:path';

const folder = mkdtempSync(join(shared(), 'sg-test-'));
const release = spawn('/bin/sh', ['-c', 'cat > /dev/null; rm -rf "$1"', 'release', folder], {
  cwd: '/', detached: true, stdio: ['pipe', 'ignore', 'ignore'],
});
release.unref();
release.stdin.unref();

export const tmpdir = () => folder;
