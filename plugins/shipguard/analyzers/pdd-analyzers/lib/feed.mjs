import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function opened(input) {
  let folder;
  try {
    folder = mkdtempSync(join(tmpdir(), 'pdd-analyzers-'));
    const path = join(folder, 'input');
    writeFileSync(path, input, { mode: 0o600 });
    return openSync(path, 'r');
  } catch {
    return undefined;
  } finally {
    try {
      if (folder) rmSync(folder, { recursive: true, force: true });
    } catch {
      folder = undefined;
    }
  }
}

export function feed(command, args, input, options) {
  const file = opened(input);
  try {
    return spawnSync(command, args, file === undefined ? { ...options, input } : { ...options, stdio: [file, 'pipe', 'pipe'] });
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
