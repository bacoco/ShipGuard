import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const here = import.meta.dirname;
const { values } = parseArgs({ options: { archive: { type: 'string' } } });
const { pyyaml } = JSON.parse(readFileSync(join(here, 'python-dependencies.json'), 'utf8'));
const target = join(here, 'python_modules');
const fail = text => { console.error(`install-python: ${text}`); process.exit(1); };
let archive;
if (values.archive) archive = readFileSync(values.archive);
else {
  const response = await fetch(pyyaml.url);
  if (!response.ok) fail(`${pyyaml.url} answered ${response.status}`);
  archive = Buffer.from(await response.arrayBuffer());
}
const digest = createHash('sha256').update(archive).digest('hex');
if (digest !== pyyaml.sha256) fail(`PyYAML ${pyyaml.version} archive has sha256 ${digest}, expected ${pyyaml.sha256}`);
const work = mkdtempSync(join(tmpdir(), 'pdd-analyzers-python-'));
try {
  const top = `pyyaml-${pyyaml.version}`;
  writeFileSync(join(work, 'archive.tar.gz'), archive);
  const run = spawnSync('tar', ['-xzf', join(work, 'archive.tar.gz'), '-C', work, `${top}/lib/yaml`, `${top}/LICENSE`], { encoding: 'utf8' });
  if (run.status !== 0) fail(`tar failed: ${(run.stderr || run.error?.message || '').trim()}`);
  mkdirSync(target, { recursive: true });
  cpSync(join(work, top, 'lib', 'yaml'), join(target, 'yaml'), { recursive: true });
  cpSync(join(work, top, 'LICENSE'), join(target, 'PyYAML-LICENSE'));
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`install-python: PyYAML ${pyyaml.version} (sha256 ${digest}) installed in ${target}`);
