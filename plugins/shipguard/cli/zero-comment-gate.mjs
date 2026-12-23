import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const texts = JSON.parse(readFileSync(join(import.meta.dirname, 'zero-comment-gate-messages.json'), 'utf8'));
const say = (key, values = {}) => texts[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name]));

export const SCHEMA = 'shipguard/zero-comment-gate/1';
export const ANALYZER_SCHEMA = 'pdd-analyzers/1';
const HEX = /^[0-9a-f]{64}$/;
const codes = { clean: 0, violations: 1, uncovered: 3, indeterminate: 3, invalid: 3, missing: 3, unavailable: 2, failed: 2 };
const rank = { 0: 0, 1: 1, 3: 2, 2: 3 };
const read = new Set(['clean', 'violations', 'indeterminate', 'invalid']);
const worst = list => list.reduce((a, b) => (rank[b] > rank[a] ? b : a), 0);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

class Usage extends Error {}

export function shippedAnalyzers() {
  const plugin = realpathSync(resolve(import.meta.dirname, '..'));
  const release = resolve(plugin, '../..');
  const source = resolve(plugin, 'analyzers/pdd-analyzers');
  const packaged = resolve(release, 'analyzers');
  const released = plugin === resolve(release, 'plugins/shipguard') && !existsSync(source);
  return released ? packaged : source;
}

export function options(argv, env = process.env) {
  const chosen = {
    pdd: env.SHIPGUARD_PDD || 'pdd',
    expected: env.SHIPGUARD_RULE_SHA256 || null,
    analyzers: env.SHIPGUARD_ANALYZERS || shippedAnalyzers(),
    files: [],
  };
  const keys = { '--pdd': 'pdd', '--rule-sha256': 'expected', '--analyzers': 'analyzers' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (keys[arg]) {
      if (argv[i + 1] === undefined) throw new Usage(say('needs-value', { option: arg }));
      chosen[keys[arg]] = argv[++i];
    } else if (arg === '--') {
      chosen.files.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith('-')) {
      throw new Usage(say('unknown-option', { option: arg }));
    } else {
      chosen.files.push(arg);
    }
  }
  if (!chosen.files.length) throw new Usage(say('no-file'));
  if (chosen.expected !== null && !HEX.test(chosen.expected)) throw new Usage(say('fingerprint-format'));
  chosen.files = chosen.files.map(file => resolve(file));
  chosen.analyzers = resolve(chosen.analyzers);
  if (existsSync(chosen.analyzers)) chosen.analyzers = realpathSync(chosen.analyzers);
  return chosen;
}

export function checkRule(pdd, expected) {
  const text = spawnSync(pdd, ['rule'], { maxBuffer: 16 * 1024 * 1024, timeout: 30000 });
  if (text.error) return { status: text.error.code === 'ENOENT' ? 'unavailable' : 'failed', command: pdd, reason: text.error.code ?? text.error.message, exit: 2 };
  if (text.status !== 0) return { status: 'failed', command: pdd, reason: say('rule-exit', { status: text.status }), exit: 2 };
  const bytes = text.stdout;
  let readable = bytes.length > 0 && bytes[bytes.length - 1] === 0x0a;
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { readable = false; }
  if (!readable) return { status: 'invalid', command: pdd, reason: say('rule-text'), exit: 3 };
  const digest = sha256(bytes);
  const declared = spawnSync(pdd, ['rule', '--sha256'], { encoding: 'utf8', timeout: 30000 });
  if (declared.error || declared.status !== 0) return { status: 'failed', command: pdd, sha256: digest, reason: say('rule-digest-missing'), exit: 2 };
  const announced = declared.stdout.replace(/\n$/, '');
  if (announced !== digest) return { status: 'mismatch', command: pdd, sha256: digest, declared: HEX.test(announced) ? announced : null, reason: say('rule-digest-mismatch'), exit: 3 };
  if (expected && expected !== digest) return { status: 'mismatch', command: pdd, sha256: digest, expected, reason: say('rule-expected'), exit: 3 };
  return { status: expected ? 'verified' : 'consistent', command: pdd, sha256: digest, expected, exit: 0 };
}

export function runAnalyzers(directory, files) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')); } catch {
    return { status: 'unavailable', path: directory, reason: say('analyzers-missing'), exit: 2 };
  }
  if (manifest.name !== 'pdd-analyzers' || typeof manifest.version !== 'string') {
    return { status: 'failed', path: directory, reason: say('analyzers-foreign'), exit: 2 };
  }
  const identity = { name: manifest.name, version: manifest.version, path: directory };
  const run = spawnSync(process.execPath, [join(directory, 'analyze.mjs'), ...files], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: 300000 });
  let report;
  try { report = JSON.parse(run.stdout); } catch {
    return { ...identity, status: 'failed', reason: (run.error?.message ?? run.stderr ?? '').trim().split('\n').pop() || say('no-report'), exit: 2 };
  }
  const valid = report.schema === ANALYZER_SCHEMA && report.analyzer?.version === manifest.version && Array.isArray(report.files) &&
    report.files.length === files.length && report.files.every((file, index) => file && file.path === files[index] &&
      file.status in codes && Array.isArray(file.findings) && Array.isArray(file.inventory) &&
      (!read.has(file.status) || HEX.test(file.sha256 ?? '')) &&
      (file.status !== 'clean' || !file.findings.length) && (file.status !== 'violations' || file.findings.length));
  if (!valid) return { ...identity, status: 'failed', reason: say('report-schema', { schema: ANALYZER_SCHEMA }), exit: 2 };
  if (run.status !== worst(report.files.map(file => codes[file.status]))) return { ...identity, status: 'failed', reason: say('report-exit', { status: run.status ?? run.signal }), exit: 2 };
  return { ...identity, status: 'ran', files: report.files, exit: 0 };
}

function current(path) {
  try { return sha256(readFileSync(path)); } catch { return null; }
}

export function gate(chosen) {
  const rule = checkRule(chosen.pdd, chosen.expected);
  const analyzers = runAnalyzers(chosen.analyzers, chosen.files);
  const files = (analyzers.files ?? []).map(file => {
    const stale = file.sha256 !== undefined && current(file.path) !== file.sha256;
    return { ...file, stale, exit: stale ? 2 : codes[file.status] };
  });
  delete analyzers.files;
  const summary = { files: chosen.files.length, stale: files.filter(file => file.stale).length };
  for (const status of Object.keys(codes)) summary[status] = files.filter(file => file.status === status).length;
  summary.findings = files.reduce((total, file) => total + file.findings.length, 0);
  summary.inventory = files.reduce((total, file) => total + file.inventory.length, 0);
  const exit = worst([rule.exit, analyzers.exit, ...files.map(file => file.exit)]);
  return { schema: SCHEMA, exit, rule, analyzers, summary, files };
}

const real = path => { try { return realpathSync(path); } catch { return null; } };
if (process.argv[1] && real(process.argv[1]) === real(import.meta.filename)) {
  let report;
  try {
    report = gate(options(process.argv.slice(2)));
  } catch (error) {
    report = { schema: SCHEMA, exit: error instanceof Usage ? 3 : 2, error: error.message };
  }
  process.stdout.write(`${JSON.stringify(report)}\n`);
  process.exitCode = report.exit;
}
