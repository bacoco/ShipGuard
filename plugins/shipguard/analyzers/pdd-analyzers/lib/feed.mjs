import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function feed(command, args, input, options) {
  let folder, file;
  try {
    folder = mkdtempSync(join(tmpdir(), 'pdd-analyzers-'));
    const path = join(folder, 'input');
    writeFileSync(path, input, { mode: 0o600 });
    file = openSync(path, 'r');
  } catch {
    file = undefined;
  }
  try {
    return spawnSync(command, args, file === undefined ? { ...options, input } : { ...options, stdio: [file, 'pipe', 'pipe'] });
  } finally {
    if (file !== undefined) closeSync(file);
    if (folder) rmSync(folder, { recursive: true, force: true });
  }
}
