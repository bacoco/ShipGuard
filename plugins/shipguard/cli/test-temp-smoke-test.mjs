import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const temp = mkdtempSync(join(tmpdir(), 'sg-release-'));
try {
  const shared = join(temp, 'shared');
  const other = join(shared, 'sg-exit-other');
  const report = join(temp, 'report.txt');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'kept.txt'), 'from another run');
  const helper = pathToFileURL(join(import.meta.dirname, 'test-temp.mjs')).href;
  const late = join(temp, 'late.txt');
  const endings = [
    ['success', '', null, 0, null],
    ['failure', "throw new Error('fictional failure');", null, 1, null],
    ['early exit', 'process.exit(3);', null, 3, null],
    ['interruption', 'setInterval(() => {}, 1000);', 'SIGINT', null, 'SIGINT'],
    ['interruption during synchronous work', 'for (let told = false;;) told ||= ready();', 'SIGINT', null, 'SIGINT'],
    ['child that writes after a kill', 'setInterval(() => {}, 1000);', 'SIGKILL', null, 'SIGKILL', `spawn('/bin/sh', ['-c', 'sleep 1.5; mkdir -p "$1" && echo done > "$2"', 'late', join(tmpdir(), 'late'), ${JSON.stringify(late)}], { detached: true, stdio: 'ignore' });`],
    ['kill', 'setInterval(() => {}, 1000);', 'SIGKILL', null, 'SIGKILL'],
  ];
  for (const [name, end, signal, code, by, before = ''] of endings) {
    const program = join(temp, 'program.mjs');
    writeFileSync(program, `import { mkdtempSync, writeFileSync, writeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from ${JSON.stringify(helper)};
for (const prefix of ['sg-exit-', 'sg-run-']) writeFileSync(join(mkdtempSync(join(tmpdir(), prefix)), 'file.txt'), 'x');
writeFileSync(${JSON.stringify(report)}, ${JSON.stringify(name)});
${before}
const ready = () => writeSync(1, tmpdir()) > 0;
${end.includes('ready()') ? end : `ready();\n${end}`}
`);
    const child = spawn(process.execPath, [program], { env: { ...process.env, TMPDIR: shared }, stdio: ['ignore', 'pipe', 'ignore'] });
    const ended = new Promise(resolve => child.on('close', (...result) => resolve(result)));
    const folder = String(await new Promise(resolve => child.stdout.once('data', resolve)));
    assert.equal(join(folder, '..'), shared);
    if (signal) {
      assert.deepEqual(readdirSync(folder).map(entry => entry.slice(0, 7)).sort(), ['sg-exit', 'sg-run-'], name);
      child.kill(signal);
    }
    assert.deepEqual(await ended, [code, by], name);
    for (let turn = 0; before && !existsSync(late); turn++) {
      assert.ok(turn < 400, 'the late child must have written');
      await wait(25);
    }
    for (let turn = 0; existsSync(folder) && turn < 200; turn++) await wait(25);
    assert.deepEqual(readdirSync(shared), ['sg-exit-other'], name);
    assert.equal(readFileSync(join(other, 'kept.txt'), 'utf8'), 'from another run', name);
    assert.equal(readFileSync(report, 'utf8'), name, 'a report written elsewhere is kept');
  }
  console.log(`test-temp smoke: passed (${endings.map(([name]) => name).join(', ')}; other folders and reports kept)`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
