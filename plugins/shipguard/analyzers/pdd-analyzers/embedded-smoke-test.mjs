import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const here = import.meta.dirname;
const cases = ['embedded', 'searched'].flatMap(kind => JSON.parse(readFileSync(join(here, 'fixtures', `${kind}-corpus.json`), 'utf8')).cases);
const temp = mkdtempSync(join(tmpdir(), 'pdd-embedded-smoke-'));
const analyze = paths => {
  const run = spawnSync(process.execPath, [join(here, 'analyze.mjs'), ...paths], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.ok(run.stdout, run.stderr);
  return JSON.parse(run.stdout).files;
};
const write = (index, name, text) => {
  mkdirSync(join(temp, String(index)));
  writeFileSync(join(temp, String(index), name), text);
  return join(temp, String(index), name);
};
const count = (file, kind) => file.inventory.filter(item => item.kind === kind).length;

try {
  const files = analyze(cases.map(({ file, lines }, index) => write(index, file, lines.join('\n'))));
  cases.forEach(({ name, status, findings, unread, unproven }, index) => {
    const file = files[index];
    assert.deepEqual(file.findings.map(({ rule, line, column }) => [rule, line, column]), findings, `${name}: ${JSON.stringify(file)}`);
    assert.equal(file.status, status, name);
    assert.deepEqual([count(file, 'unread-program'), count(file, 'unproven-program')], [unread, unproven], `${name}: listed programs`);
  });

  const many = Array.from({ length: 300 }, (_, index) => `play("""\nconst a${index} = f(); // why\n""")\n`).join('');
  const crossed = Array.from({ length: 40 }, (_, index) => `a = a + b if c else "x${index}"\nb = b + a if c else "y${index}"\n`).join('');
  const nested = `x = ${Array.from({ length: 3000 }, () => '"a"').join(' + ')}\ndb.execute(x)\n`;
  const start = Date.now();
  const [played, bounded, deep] = analyze([
    write('many', 'many.py', `def play(code):\n    subprocess.run(["node", "-e", code])\n${many}`),
    write('crossed', 'crossed.py', `a = b = ""\n${crossed}db.execute(a + b + a + b)\n`),
    write('nested', 'nested.py', nested),
  ]);
  assert.equal(played.findings.length, 300);
  assert.ok(['clean', 'indeterminate'].includes(deep.status), deep.reason);
  assert.equal(bounded.status, 'clean', bounded.reason);
  assert.ok(Date.now() - start < 30000, 'following the strings must stay bounded');
  console.log(`pdd-analyzers embedded smoke: passed (${cases.length} cases, 300 programs through one function, bounded search)`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
