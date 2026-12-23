import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const temp = mkdtempSync(join(tmpdir(), 'pdd-input-smoke-'));
try {
  const bin = join(temp, 'bin');
  const log = join(temp, 'log');
  const scratch = join(temp, 'scratch');
  mkdirSync(bin);
  mkdirSync(scratch);
  const real = process.env.PATH.split(delimiter).map(folder => join(folder, 'python3')).find(existsSync);
  writeFileSync(join(bin, 'python3'), `#!/bin/sh\nif [ -f /dev/stdin ]; then echo file > '${log}'; else echo other > '${log}'; fi\nls -A "$TMPDIR" >> '${log}' 2>/dev/null\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, 'python3'), 0o755);
  const path = join(temp, 'long.yaml');
  writeFileSync(path, `card:\n${Array.from({ length: 5000 }, (_, index) => `  item${index}: fictional text ${index}\n`).join('')}  last: 1 # why\n`);
  const analyzed = folder => {
    const run = spawnSync(process.execPath, [join(import.meta.dirname, 'analyze.mjs'), path], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, TMPDIR: folder }, timeout: 150000,
    });
    assert.ok(run.stdout, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout).files[0].findings.map(({ rule, line, column }) => [rule, line, column]), [['comment', 5002, 11]]);
    return readFileSync(log, 'utf8').trim();
  };
  assert.equal(analyzed(scratch), 'file');
  assert.deepEqual(readdirSync(scratch), []);
  assert.equal(analyzed(join(temp, 'absent')), 'other');
  console.log('pdd-analyzers input smoke: passed (a long input is read from a file, already removed when Python starts, pipe without a temporary folder)');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
