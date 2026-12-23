import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir as shared } from 'node:os';
import { join, resolve } from 'node:path';

const folder = mkdtempSync(join(resolve(shared()), 'sg-test-'));
const release = spawn('/bin/sh', ['-c', '/bin/cat > /dev/null && for turn in 1 2 3 4 5 6 7 8 9 10; do /bin/rm -rf "$1"; /bin/sleep 1; done', 'release', folder], {
  cwd: '/', detached: true, stdio: ['pipe', 'ignore', 'ignore'],
});
release.unref();
release.stdin.unref();

export const tmpdir = () => folder;
