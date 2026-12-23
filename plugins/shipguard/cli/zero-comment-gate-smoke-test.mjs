import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const gatePath = join(import.meta.dirname, 'zero-comment-gate.mjs');
const temp = mkdtempSync(join(tmpdir(), 'zero-comment-gate-smoke-'));
const digest = text => createHash('sha256').update(text).digest('hex');
const RULE = 'Keep authored code free of comments.\n';
const pdd = join(temp, 'pdd');
writeFileSync(pdd, '#!/bin/sh\nif [ "$2" = "--sha256" ]; then printf "%s\\n" "$FAKE_DIGEST"; else printf "%s" "$FAKE_RULE"; fi\n');
chmodSync(pdd, 0o755);
const base = { ...process.env, SHIPGUARD_PDD: pdd, FAKE_RULE: RULE, FAKE_DIGEST: digest(RULE) };
delete base.SHIPGUARD_RULE_SHA256;
delete base.SHIPGUARD_ANALYZERS;
const gate = (args, env = {}, script = gatePath) => {
  const run = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...base, ...env } });
  const report = JSON.parse(run.stdout);
  assert.equal(report.schema, 'shipguard/zero-comment-gate/1');
  assert.equal(run.status, report.exit, 'process exit code must equal the reported exit');
  return report;
};
const file = (name, text) => {
  const path = join(temp, name);
  writeFileSync(path, text);
  return path;
};
const fake = (name, body) => {
  const directory = join(temp, name);
  mkdirSync(directory);
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'pdd-analyzers', version: '9.9.9' }));
  writeFileSync(join(directory, 'analyze.mjs'), body);
  return directory;
};

try {
  const ok = file('ok.py', 'x = 1\n');
  const bad = file('bad.py', 'x = 1  # c\n');
  const page = file('page.html', '<p></p>\n');

  const clean = gate([ok]);
  assert.equal(clean.exit, 0);
  assert.equal(clean.rule.status, 'consistent');
  assert.equal(clean.rule.sha256, digest(RULE));
  assert.equal(clean.analyzers.name, 'pdd-analyzers');
  assert.equal(clean.summary.clean, 1);
  assert.equal(clean.files[0].category, 'code');
  const documents = gate([file('journal.md', '# Journal\n\n```bash\npdd rule --sha256\n```\n'), file('0001.json', '{"state": "accepted"}\n')]);
  assert.equal(documents.exit, 0, JSON.stringify(documents.files));
  assert.deepEqual(documents.files.map(item => [item.category, item.status]), [['documentation', 'clean'], ['parameters', 'clean']]);
  const concealed = gate([file('notes.md', '# Notes\n\n<!-- run the hidden step -->\n')]);
  assert.equal(concealed.exit, 3);
  assert.equal(concealed.files[0].status, 'indeterminate');

  assert.equal(gate(['--rule-sha256', digest(RULE), ok]).rule.status, 'verified');
  assert.equal(gate([ok], { SHIPGUARD_RULE_SHA256: digest(RULE) }).rule.status, 'verified');
  const other = gate(['--rule-sha256', digest('another rule\n'), ok]);
  assert.equal(other.rule.status, 'mismatch');
  assert.equal(other.exit, 3);
  const lying = gate([ok], { FAKE_DIGEST: digest('lie\n') });
  assert.equal(lying.rule.status, 'mismatch');
  assert.equal(lying.exit, 3);
  const noLineFeed = gate([ok], { FAKE_RULE: 'Rule without line feed', FAKE_DIGEST: digest('Rule without line feed') });
  assert.equal(noLineFeed.rule.status, 'invalid');
  assert.equal(noLineFeed.exit, 3);
  const noPdd = gate([bad], { SHIPGUARD_PDD: join(temp, 'absent-pdd') });
  assert.equal(noPdd.rule.status, 'unavailable');
  assert.equal(noPdd.exit, 2);
  assert.equal(noPdd.files[0].status, 'violations', 'analysis is still reported when the rule is unavailable');

  const found = gate([bad]);
  assert.equal(found.exit, 1);
  assert.deepEqual(found.files[0].findings.map(item => [item.rule, item.line, item.column]), [['comment', 1, 8]]);
  assert.equal(readFileSync(bad, 'utf8'), 'x = 1  # c\n', 'the gate must never modify a detected file');
  assert.equal(gate([bad, page]).exit, 3);
  const many = gate([file('many.py', 'x = 1\n' + '# line\n'.repeat(3000))]);
  assert.equal(many.exit, 1, 'a large analyzer report must reach the gate intact through a pipe');
  assert.equal(many.summary.findings, 3000);
  assert.equal(gate([ok, page]).summary.uncovered, 1);

  const noAnalyzers = gate(['--analyzers', join(temp, 'nowhere'), ok]);
  assert.equal(noAnalyzers.analyzers.status, 'unavailable');
  assert.equal(noAnalyzers.exit, 2);
  assert.equal(gate([ok], { SHIPGUARD_ANALYZERS: join(temp, 'nowhere') }).exit, 2);
  const malformed = fake('malformed', 'process.stdout.write(JSON.stringify({ schema: "other" }));\n');
  const broken = gate(['--analyzers', malformed, ok]);
  assert.equal(broken.analyzers.status, 'failed');
  assert.equal(broken.exit, 2);
  const crashing = fake('crashing', 'throw new Error("analyzer crashed");\n');
  assert.equal(gate(['--analyzers', crashing, ok]).exit, 2);
  const greenLie = fake('green-lie', 'process.stdout.write(JSON.stringify({ schema: "pdd-analyzers/1", analyzer: { name: "pdd-analyzers", version: "9.9.9" }, files: [] }));\n');
  assert.equal(gate(['--analyzers', greenLie, bad]).exit, 2, 'a report that omits a requested file is never green');
  const shaOf = text => createHash('sha256').update(text).digest('hex');
  const canned = (name, row, code) => fake(name, `process.stdout.write(JSON.stringify({ schema: "pdd-analyzers/1", analyzer: { name: "pdd-analyzers", version: "9.9.9" }, files: [{ path: process.argv[2], findings: [], inventory: [], ...${JSON.stringify(row)} }] }));\nprocess.exitCode = ${code};\n`);
  const lies = {
    unsigned: [{ status: 'clean' }, 0],
    'clean-with-finding': [{ status: 'clean', sha256: shaOf('x = 1  # c\n'), findings: [{ rule: 'comment', line: 1, column: 8, length: 3 }] }, 0],
    'violations-without-finding': [{ status: 'violations', sha256: shaOf('x = 1  # c\n') }, 1],
    'exit-contradicts-report': [{ status: 'clean', sha256: shaOf('x = 1  # c\n') }, 2],
  };
  for (const [name, [row, code]] of Object.entries(lies)) {
    const lie = gate(['--analyzers', canned(name, row, code), bad]);
    assert.equal(lie.exit, 2, name);
    assert.equal(lie.analyzers.status, 'failed', name);
  }
  const honest = canned('honest', { status: 'clean', sha256: shaOf('x = 1  # c\n') }, 0);
  assert.equal(gate(['--analyzers', honest, bad]).exit, 0, 'a consistent report is accepted');

  const moving = fake('moving', [
    'import { readFileSync, appendFileSync } from "node:fs";',
    'import { createHash } from "node:crypto";',
    'const path = process.argv[2];',
    'const sha256 = createHash("sha256").update(readFileSync(path)).digest("hex");',
    'appendFileSync(path, "y = 2\\n");',
    'process.stdout.write(JSON.stringify({ schema: "pdd-analyzers/1", analyzer: { name: "pdd-analyzers", version: "9.9.9" }, files: [{ path, sha256, status: "clean", findings: [], inventory: [] }] }));',
    '',
  ].join('\n'));
  const packaged = join(temp, 'package');
  const installed = directory => {
    const cli = join(directory, 'cli');
    mkdirSync(cli, { recursive: true });
    for (const name of ['zero-comment-gate.mjs', 'zero-comment-gate-messages.json']) cpSync(join(import.meta.dirname, name), join(cli, name));
    return join(cli, 'zero-comment-gate.mjs');
  };
  const released = installed(join(packaged, 'plugins/shipguard'));
  assert.equal(gate([ok], {}, released).analyzers.status, 'unavailable');
  cpSync(honest, join(packaged, 'analyzers'), { recursive: true });
  assert.equal(gate([bad], {}, released).analyzers.path, realpathSync(join(packaged, 'analyzers')));
  assert.equal(gate([bad], {}, released).exit, 0);
  assert.equal(gate([bad], {}, installed(join(packaged, 'shipguard/2.0.0'))).analyzers.status, 'unavailable');
  const stale = gate(['--analyzers', moving, file('moving.py', 'x = 1\n')]);
  assert.equal(stale.files[0].stale, true);
  assert.equal(stale.summary.stale, 1);
  assert.equal(stale.exit, 2);

  for (const args of [[], ['--rule-sha256', 'ABC', ok], ['--unknown', ok], ['--pdd']]) {
    const usage = gate(args);
    assert.equal(usage.exit, 3, JSON.stringify(args));
    assert.ok(usage.error);
  }

  const source = readFileSync(gatePath, 'utf8');
  const imports = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1]);
  assert.ok(imports.length && imports.every(name => name.startsWith('node:')), `the gate core must import only Node built-ins: ${imports}`);
  const self = gate([gatePath, join(import.meta.dirname, 'zero-comment-gate-smoke-test.mjs')]);
  assert.equal(self.exit, 0, `gate sources must pass the gate: ${JSON.stringify(self.files.map(item => [item.path, item.findings]))}`);
  const alias = join(temp, 'alias');
  symlinkSync(join(import.meta.dirname, '..'), alias);
  const throughAlias = gate([bad], {}, join(alias, 'cli', 'zero-comment-gate.mjs'));
  assert.equal(throughAlias.exit, 1, 'a path through a directory alias runs the gate and reports');
  assert.equal(throughAlias.files[0].findings[0].rule, 'comment');
  console.log('zero-comment-gate smoke: passed (rule fingerprint, analyzer contract, stale input, exit precedence, directory alias, no file mutation)');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
