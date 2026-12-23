import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const here = import.meta.dirname;
const cases = ['compose', 'workflow', 'yaml-data'].flatMap(kind => JSON.parse(readFileSync(join(here, 'fixtures', `${kind}-corpus.json`), 'utf8')).cases);
for (const unit of ['<li>one</li>', 'a=', '\t', ' ', 'env - ', "a' "]) {
  cases.push({ name: `long line of ${JSON.stringify(unit)}`, file: 'templates.yaml', lines: ['note: |', `  x${unit.repeat(Math.ceil(240000 / unit.length))}x`, '  end', ''], status: 'clean', findings: [] });
}
const temp = mkdtempSync(join(tmpdir(), 'pdd-compose-smoke-'));
try {
  const paths = cases.map(({ file, lines }, index) => {
    mkdirSync(join(temp, String(index)));
    const path = join(temp, String(index), file);
    writeFileSync(path, lines.join('\n'));
    return path;
  });
  const run = spawnSync(process.execPath, [join(here, 'analyze.mjs'), ...paths], { encoding: 'utf8' });
  assert.ok(run.stdout, run.stderr);
  const { files } = JSON.parse(run.stdout);
  const failures = cases.flatMap(({ name, status, findings, reason }, index) => {
    const seen = { status: files[index].status, findings: files[index].findings.map(item => `${item.rule}@${item.line}:${item.column}`) };
    const agreed = seen.status === status && String(seen.findings) === String(findings) && (files[index].reason ?? '').includes(reason ?? '');
    return agreed ? [] : [`${name}: expected ${status} [${findings}] ${reason ?? ''}, got ${seen.status} [${seen.findings}] ${files[index].reason ?? ''}`];
  });
  assert.deepEqual(failures, []);
  console.log(`pdd-analyzers compose, workflow and YAML data smoke: passed (${cases.length} cases)`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
