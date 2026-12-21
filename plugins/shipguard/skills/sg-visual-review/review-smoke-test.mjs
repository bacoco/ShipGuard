#!/usr/bin/env node
/**
 * ShipGuard review dashboard smoke test.
 *
 * Runs against the build-review.mjs and _review-template.html files installed
 * next to this script. It creates an isolated visual-tests fixture in /tmp,
 * builds review.html, starts the local review server, and verifies the minimum
 * dashboard data surface.
 */

import { closeSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createServer, request as httpRequest } from 'http';
import { tmpdir } from 'os';
import { dirname, isAbsolute, join, relative, sep } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync, spawn, spawnSync } from 'child_process';
import { runInNewContext } from 'vm';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const SOURCE_BUILD = join(SCRIPT_DIR, 'build-review.mjs');
const SOURCE_TEMPLATE = join(SCRIPT_DIR, '_review-template.html');
const DEFAULT_PORT_BASE = 21000;

function parseArgs() {
  const options = {
    port: null,
    keepTmp: false,
    debug: false,
    pidOnly: false,
    ipv6Only: false,
  };
  for (const arg of process.argv.slice(2)) {
    if (arg === '--keep-tmp') options.keepTmp = true;
    else if (arg === '--pid-only') options.pidOnly = true;
    else if (arg === '--ipv6-only') options.ipv6Only = true;
    else if (arg === '--debug') options.debug = true;
    else if (arg.startsWith('--port=')) options.port = parseInt(arg.split('=')[1], 10);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const envPort = process.env.SHIPGUARD_REVIEW_SMOKE_PORT || process.env.SHIPGUARD_SMOKE_PORT;
  if (!options.port && envPort) options.port = parseInt(envPort, 10);
  if (options.port && (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)) {
    throw new Error(`Invalid port: ${options.port}`);
  }
  return options;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2), 'utf8');
}

function createProcessLog(child) {
  const lines = [];
  function push(prefix, chunk) {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line) continue;
      lines.push(`${prefix}${line}`);
      if (lines.length > 200) lines.shift();
    }
  }
  child.stdout.on('data', chunk => push('stdout: ', chunk));
  child.stderr.on('data', chunk => push('stderr: ', chunk));
  return {
    tail(count = 40) {
      return lines.slice(-count).join('\n') || '(no child output captured)';
    },
  };
}

function formatFailure(error, root, port, log) {
  const tail = log ? log.tail() : '(server was not started)';
  const eperm = tail.match(/listen EPERM[^\n]*/);
  const sandboxHint = eperm
    ? `\nLocal server bind denied by sandbox: ${eperm[0]}\nRerun with localhost/network permission, or outside the sandbox.`
    : '';
  return [
    error.message,
    `Fixture: ${root || '(not created)'}`,
    root ? `Rerun server: cd ${root} && node build-review.mjs --serve --port=${port}` : null,
    sandboxHint.trim() || null,
    'Server output:',
    tail,
  ].filter(Boolean).join('\n');
}

async function request(port, method, path, body = null, headers = {}, withSession = true, host = '127.0.0.1') {
  const token = method === 'POST' && withSession ? JSON.parse((await request(port, 'GET', '/api/session', null, {}, true, host)).body).token : null;
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = httpRequest({
      host,
      port,
      path,
      method,
      headers: { ...(payload ? {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      } : {}), ...(token ? { 'X-ShipGuard-Session': token } : {}), ...headers },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: text, headers: res.headers }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function checkRequestBoundary(port, root) {
  const local = `http://127.0.0.1:${port}`;
  const foreign = `http://untrusted.invalid:${port}`;
  const persistedPaths = ['fix-manifest.json', 'audit-monitor.json'].map(name => join(root, '_results', name));
  const persistedBefore = persistedPaths.map(path => existsSync(path) ? readFileSync(path, 'utf8') : null);
  for (const path of ['/health', '/review.html', '/api/session', '/api/monitor/status']) {
    for (const headers of [
      { Host: `untrusted.invalid:${port}` },
      { Host: `untrusted.invalid:${port}`, Origin: foreign },
      { Origin: foreign }, { Origin: 'null' }, { Origin: '' },
      { Origin: `${local}/` }, { Origin: `http://localhost:${port + 1}` },
    ]) {
      const res = await request(port, 'GET', path, null, headers);
      assert(res.status === 403 && !res.headers['access-control-allow-origin'], `untrusted GET accepted: ${path}`);
    }
  }
  const session = await request(port, 'GET', '/api/session');
  const token = JSON.parse(session.body).token;
  assert(/^[a-f0-9]{64}$/.test(token) && session.headers['cache-control'] === 'no-store', 'session proof missing or cacheable');
  assert(!(await request(port, 'GET', '/review.html')).body.includes(token), 'session proof persisted in HTML');
  for (const Origin of [local, `http://localhost:${port}`]) {
    const res = await request(port, 'GET', '/api/session', null, { Origin });
    assert(res.status === 200 && JSON.parse(res.body).token === token, 'trusted local origin lost its session');
    const preflight = await request(port, 'OPTIONS', '/save-manifest', null, { Origin,
      'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'X-ShipGuard-Session' });
    assert(preflight.status === 204 && preflight.headers['access-control-allow-headers'].includes('X-ShipGuard-Session'), 'local preflight failed');
  }
  assert((await request(port, 'OPTIONS', '/save-manifest', null, { Origin: foreign })).status === 403, 'foreign preflight accepted');
  for (const path of ['/save-manifest', '/api/monitor/audit-start', '/api/monitor/agent-update', '/api/monitor/audit-complete']) {
    for (const headers of [
      {}, { Origin: local }, { Origin: 'null', 'X-ShipGuard-Session': token },
      { 'X-ShipGuard-Session': 'wrong-session' },
      { Origin: foreign, 'X-ShipGuard-Session': token },
      { Host: `untrusted.invalid:${port}`, Origin: foreign, 'X-ShipGuard-Session': token },
      { Host: `untrusted.invalid:${port}`, 'X-ShipGuard-Session': token },
    ]) {
      assert((await request(port, 'POST', path, { action: 'validate-and-fix', tests: [] }, headers, false)).status === 403,
        `write accepted without a trusted origin and session: ${path}`);
    }
  }
  assert(persistedPaths.every((path, i) => (existsSync(path) ? readFileSync(path, 'utf8') : null) === persistedBefore[i]),
    'rejected writes changed persisted state');
  assert(JSON.parse((await request(port, 'GET', '/api/monitor/status')).body).status === 'idle', 'rejected writes changed monitor memory');
  console.log('Request boundary passed: trusted hosts/origins, preflights, session proof, rejected writes leave state unchanged.');
  return token;
}

async function waitForServer(port) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const res = await request(port, 'GET', '/health');
      if (res.status === 200) return;
    } catch {
      // keep polling
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('review server did not become ready');
}

async function checkStaticConfinement(port, root) {
  // Every target, including those outside _results, is harmless temporary data.
  const results = join(root, '_results');
  const fixtures = join(results, 'static-fixtures');
  const outside = join(root, '_results-neighbor');
  mkdirSync(join(fixtures, 'nested'), { recursive: true });
  mkdirSync(outside);
  const regular = join(fixtures, 'nested', 'ordinary file.json');
  const regularBody = '{"fixture":"ordinary file"}\n';
  const outsideFile = join(outside, 'outside.txt');
  const outsideBody = 'harmless outside fixture\n';
  writeFileSync(regular, regularBody);
  writeFileSync(outsideFile, outsideBody);
  symlinkSync(outsideFile, join(fixtures, 'outside-file'));
  symlinkSync(outside, join(fixtures, 'outside-dir'), 'dir');
  symlinkSync(regular, join(fixtures, 'inside-file'));
  symlinkSync(join(fixtures, 'nested'), join(fixtures, 'inside-dir'), 'dir');
  symlinkSync(join(outside, 'missing.txt'), join(fixtures, 'dangling'));
  symlinkSync(join(fixtures, 'outside-file'), join(fixtures, 'chain'));

  for (const path of ['outside-file', 'outside-dir/outside.txt', 'inside-file',
    'inside-dir/ordinary%20file.json', 'dangling', 'chain', '%6futside-file']) {
    for (const method of ['GET', 'HEAD']) {
      const response = await request(port, method, `/static-fixtures/${path}`);
      assert(response.status === 403, `${method} symlink ${path} was not rejected (${response.status})`);
      assert(!response.body.includes(outsideBody), 'temporary outside content was served');
    }
  }
  const response = await request(port, 'GET', '/static-fixtures/nested/ordinary%20file.json?cache=1');
  assert(response.status === 200 && response.body === regularBody, 'ordinary nested file changed');
  assert(response.headers['content-type'] === 'application/json', 'ordinary file MIME type changed');
  assert(response.headers['cache-control'] === 'no-cache, no-store, must-revalidate', 'cache policy changed');
  const head = await request(port, 'HEAD', '/static-fixtures/nested/ordinary%20file.json');
  assert(head.status === 200 && head.body === '', 'ordinary file HEAD changed');
  assert((await request(port, 'GET', '/static-fixtures/nested')).status === 403, 'directory was served');
  assert((await request(port, 'GET', '/static-fixtures/missing')).status === 404, 'missing-file status changed');
  assert((await request(port, 'GET', '/health')).status === 200, 'rejected paths stopped the server');
  assert(readFileSync(regular, 'utf8') === regularBody && readFileSync(outsideFile, 'utf8') === outsideBody,
    'static requests modified temporary files');
  console.log('Static confinement passed: symlinks refused; regular files, HEAD, MIME and cache policy preserved.');
}

function checkStaticOpenRaces() {
  const source = readFileSync(SOURCE_BUILD, 'utf8');
  const start = source.indexOf('  function openServedFile(');
  const end = source.indexOf('  // ── Origin policy', start);
  assert(start >= 0 && end > start, 'static opener boundaries missing');
  for (const phase of ['realpath', 'open-file', 'open-directory']) {
    const root = mkdtempSync(join(tmpdir(), 'shipguard-review-open-'));
    const results = join(root, '_results');
    const outside = join(root, '_results-neighbor');
    const descriptors = new Set();
    try {
      mkdirSync(join(results, 'nested'), { recursive: true });
      mkdirSync(outside);
      writeFileSync(join(results, 'nested', 'file.txt'), 'ordinary temporary fixture');
      writeFileSync(join(outside, 'file.txt'), 'outside temporary fixture');
      const filePath = join(results, 'nested', 'file.txt');
      const swap = () => {
        if (phase === 'open-file') {
          rmSync(filePath);
          symlinkSync(join(outside, 'file.txt'), filePath);
        } else {
          renameSync(join(results, 'nested'), join(results, 'original'));
          symlinkSync(outside, join(results, 'nested'), 'dir');
        }
      };
      const context = {
        RESULTS_ROOT: results, RESULTS_REAL_ROOT: realpathSync(results), filePath,
        join, relative, isAbsolute, sep, lstatSync, fstatSync, constants,
        realpathSync(path) {
          if (phase === 'realpath') swap();
          return realpathSync(path);
        },
        openSync(path, flags) {
          if (phase !== 'realpath') swap();
          if (constants.O_NOFOLLOW) assert(flags & constants.O_NOFOLLOW, 'no-follow flag missing');
          const fd = openSync(path, flags);
          descriptors.add(fd);
          return fd;
        },
        closeSync(fd) { closeSync(fd); descriptors.delete(fd); },
      };
      const result = runInNewContext(source.slice(start, end) + '\nopenServedFile(filePath);', context);
      assert(result.status === 403 && result.fd === undefined, `${phase} replacement was not refused`);
      assert(descriptors.size === 0, `${phase} replacement leaked a descriptor`);
    } finally {
      for (const fd of descriptors) closeSync(fd);
      rmSync(root, { recursive: true, force: true });
    }
  }
  console.log('Static open races passed: realpath escape, final-link swap and directory swap refused without reading data.');
}

async function checkScopedIpv6Authorities() {
  const root = createFixture();
  const preload = join(root, 'scoped-ipv6.cjs');
  // Inject the scoped local socket address without depending on a link-local
  // interface being available on the machine running this integration test.
  writeFileSync(preload, `
const http = require('node:http');
const createServer = http.createServer;
http.createServer = function (handler) {
  return createServer((req, res) => {
    if (req.headers.host.includes('%') || req.headers['x-smoke-scoped-ipv6'] === '1') {
      Object.defineProperty(req.socket, 'localAddress', {
        value: 'fe80::1%en0', configurable: true,
      });
    }
    return handler(req, res);
  });
};
require('node:module').syncBuiltinESMExports();
`, 'utf8');
  for (const host of ['::', '0.0.0.0']) {
    let server;
    let log;
    let port;
    try {
      server = spawn(process.execPath, ['--require', preload, 'build-review.mjs', '--serve', '--port=0', `--host=${host}`],
        { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      log = createProcessLog(server);
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !port && server.exitCode === null) {
        port = Number(log.tail().match(/Server: http:\/\/.*:(\d+) \(PID/)?.[1]);
        if (!port) await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert(port, `--host=${host}: server did not start`);
      await waitForServer(port);
      if (host === '::') {
        const ipv6Origin = `http://[::1]:${port}`;
        assert((await request(port, 'GET', '/health', null, { Origin: ipv6Origin }, true, '::1')).status === 200,
          'normal IPv6 loopback rejected');
        for (const headers of [
          { Host: `[fe80::1%en0]:${port}` },
          { Host: `[fe80::1%25en0]:${port}` },
          { Origin: ipv6Origin, 'X-Smoke-Scoped-IPv6': '1' },
        ]) {
          const rejected = await request(port, 'GET', '/health', null, { ...headers, Connection: 'close' }, true, '::1');
          assert(rejected.status === 403 && !rejected.headers['access-control-allow-origin'], 'scoped IPv6 authority was not refused cleanly');
          assert(server.exitCode === null && (await request(port, 'GET', '/health', null, {}, true, '::1')).status === 200,
            'server did not survive scoped IPv6 authority');
        }
      }
      assert((await request(port, 'GET', '/health')).status === 200, `--host=${host}: normal loopback changed`);
      assert((await request(port, 'POST', '/save-manifest', { action: 'validate-and-fix', tests: [] },
        { Origin: `http://localhost:${port}` })).status === 200, `--host=${host}: legitimate POST changed`);
      assert((await request(port, 'GET', '/health', null, { Host: `untrusted.invalid:${port}` })).status === 403,
        `--host=${host}: foreign authority accepted`);
    } catch (error) {
      throw new Error(formatFailure(error, root, port, log));
    } finally {
      if (server && server.exitCode === null) {
        const stopped = new Promise(resolve => server.once('exit', resolve));
        server.kill('SIGTERM');
        await stopped;
      }
    }
  }
  console.log(`IPv6 authority regressions passed: scoped address injection returns 403, server survives, loopback/wildcard/POST unchanged. Fixture: ${root}`);
}

function createFixture() {
  assert(existsSync(SOURCE_BUILD), `Missing ${SOURCE_BUILD}`);
  assert(existsSync(SOURCE_TEMPLATE), `Missing ${SOURCE_TEMPLATE}`);

  const root = mkdtempSync(join(tmpdir(), 'shipguard-review-smoke-'));
  copyFileSync(SOURCE_BUILD, join(root, 'build-review.mjs'));
  copyFileSync(SOURCE_TEMPLATE, join(root, '_review-template.html'));
  mkdirSync(join(root, 'pages'), { recursive: true });
  mkdirSync(join(root, 'manifests'), { recursive: true });
  mkdirSync(join(root, '_results', 'screenshots'), { recursive: true });
  mkdirSync(join(root, '_results', 'change-reports', 'demo'), { recursive: true });

  writeFileSync(join(root, '_config.yaml'), 'base_url: http://127.0.0.1:8001\n', 'utf8');
  writeFileSync(join(root, 'pages', 'root-index.yaml'), [
    'name: Home',
    'description: Home page smoke test',
    'priority: high',
    'requires_auth: false',
    'steps:',
    '  - action: open',
    '    url: /',
    '    screenshot: root-index.png',
    '',
  ].join('\n'), 'utf8');
  writeFileSync(join(root, 'pages', 'quarantined.yaml'), [
    'name: Quarantined',
    'description: Carries a status word this build does not know',
    'steps:',
    '  - action: open',
    '    url: /quarantined',
    '',
  ].join('\n'), 'utf8');
  writeFileSync(join(root, 'manifests', 'recorded-login.yaml'), [
    'name: Recorded Login',
    'description: Smoke recorded manifest',
    'source: recorded',
    'recorded_at: "2026-06-29T13:30:00Z"',
    'steps:',
    '  - action: open',
    '    url: /login',
    '  - action: assert_text',
    '    expected: Login',
    '',
  ].join('\n'), 'utf8');

  writeJson(join(root, '_results', 'visual-results.json'), {
    schema_version: '1.0',
    run_id: 'visual-smoke-20260629-133000',
    timestamp: '2026-06-29T13:30:00Z',
    base_url: 'http://127.0.0.1:8001',
    scope: {
      type: 'from-audit',
      source: 'visual-tests/_results/audit-results.json',
      selected_routes: ['/'],
      selected_manifests: ['visual-tests/pages/root-index.yaml'],
      uncovered_routes: [{ route: '/review.html', status: 'uncovered', reason: 'no_visual_manifest' }],
      selected_total: 1,
      full_suite_total: 99,
    },
    // `quarantined` is a bucket this build has never heard of, and it must
    // survive alongside the five it knows.
    summary: { total: 3, pass: 1, fail: 1, error: 0, stale: 0, skipped: 0, quarantined: 1, duration_ms: 1200 },
    tests: [
      { id: 'pages/root-index', manifest: 'visual-tests/pages/root-index.yaml', name: 'Home', url: '/', status: 'PASS', duration_ms: 1200, screenshot: null, failure_reason: null, browser_errors: [], llm_steps_pending: 0 },
      // No pages/broken.yaml on disk: a producer result whose manifest is gone
      // is still a result, and carries every additive field of report-formats.md.
      { id: 'pages/broken', manifest: 'visual-tests/pages/broken.yaml', name: 'Broken', url: '/broken.html', status: 'FAIL', duration_ms: 900, screenshot: null, failure_reason: 'assert_text: not found', browser_errors: [{ level: 'error', text: 'Uncaught TypeError: x is not a function' }], screenshot_error: 'screenshot empty file', console_capture_error: 'agent-browser: console bridge crashed', manifest_error: 'unknown action "clik"' },
      { id: 'pages/quarantined', manifest: 'visual-tests/pages/quarantined.yaml', name: 'Quarantined', url: '/quarantined', status: 'QUARANTINED', duration_ms: 10, screenshot: null, failure_reason: 'held for triage' },
    ],
  });
  writeJson(join(root, '_results', 'audit-results.json'), {
    summary: { total_bugs: 1, files_audited: 1, by_severity: { critical: 1, high: 0, medium: 0, low: 0 }, by_category: {} },
    bugs: [{ id: 'r1-z01-001', severity: 'critical', category: 'security', file: 'app.py', line: 12,
      title: 'Missing ownership check', description: 'Any user can read any doc.',
      verification_score: 90, verified: true,
      verification_protocol: { status: 'parsed', reason: null, semantic_verification: 'not_verified',
        raw_reply: 'PRIVATE VERIFIER RESPONSE', raw_reply_bytes: 25, raw_reply_sha256: 'private-digest' } }],
    fixed_since_last_run: [{ file: 'old.py', title: 'Old leak', severity: 'low',
      verification_protocol: { status: 'parsed', raw_reply: 'PRIVATE FIXED VERIFIER RESPONSE', raw_reply_sha256: 'private-fixed-digest' } }],
    not_rechecked_items: [{ file: 'other.py', title: 'Unchecked item', severity: 'medium',
      verification_protocol: { status: 'parsed', raw_reply: 'PRIVATE NR VERIFIER RESPONSE', raw_reply_sha256: 'private-nr-digest' } }],
    impacted_ui_routes: [{ route: '/', severity: 'low', reason: 'Smoke route', bug_count: 0 }],
    agents: [{ id: 'z1', label: 'Zone 1', status: 'completed', files_audited: 1, bugs_found: 0, duration_ms: 10, paths: ['pages/root-index.yaml'] }],
  });
  writeJson(join(root, '_results', 'process-results.json'), {
    schema_version: '1.0',
    mode: 'hybrid',
    summary: { units: 1, behavior_changed: 1, new_errors: 0, surprises: 0, evidence_mix: { reasoned: 0, measured: 1 } },
    units: [{
      id: 'u01', kind: 'function', ref: 'chunk_text', file: 'pipeline.py', verdict: 'behavior-changed',
      actions: [{ seed: 1, evidence: 'measured', delta: 'output length 12 -> 9', surprise: false }],
    }],
  });
  writeJson(join(root, '_results', 'logic-results.json'), {
    schema_version: '1.0',
    repo: 'smoke-fixture',
    timestamp: '2026-08-29T10:00:00Z',
    mode: 'reason',
    depth: 'standard',
    status: 'completed',
    summary: {
      candidates_checked: 1, obligations_checked: 1, confirmed_violations: 1,
      risks: 0, contract_conflicts: 1, questions: 1, uncovered: 1,
      evidence_mix: { reasoned: 1, measured: 0 },
    },
    candidates: [{
      id: 'p01', kind: 'procedure', name: 'job lifecycle', files: ['worker.py'],
      obligations: [{ id: 'o01', statement: 'Completed jobs cannot return to running', source_kind: 'declared', confidence: 'high' }],
      findings: [{
        id: 'logic-001', kind: 'invariant-violation', severity: 'high', status: 'confirmed',
        obligation_id: 'o01', evidence: 'reasoned', confidence: 'high',
        counterexample: 'late retry callback', file: 'worker.py', line: 41,
      }],
    }],
    contract_conflicts: [{ candidate_id: 'p01', description: 'Contract requires cents; consumer expects euros', source: 'docs/currency.md', sources: [{ file: 'client.py', line: 12 }] }],
    questions: [{ candidate_id: 'p01', description: 'Who decides the session versus global scope?', source: 'docs/scope.md' }],
    uncovered: [{ candidate_id: 'p01', description: 'Worker recovery path could not be traced', file: 'worker.py' }],
    skipped: [],
    impacted_backend: [], impacted_ui_routes: [],
  });
  writeJson(join(root, '_results', 'crawl-results.json'), {
    schema_version: '1.0',
    timestamp: '2026-07-04T10:00:00Z',
    base_url: 'http://127.0.0.1:8001',
    pages: 2,
    assets_checked: 5,
    broken: [{ url: 'http://127.0.0.1:8001/media/ghost.mp4', status: 404, found_on: 'http://127.0.0.1:8001/ec09-captions.html', tag: 'source' }],
  });
  writeJson(join(root, '_results', 'fix-manifest.json'), {
    action: 'validate-and-fix',
    tests: [{ test: 'pages/root-index', url: 'http://127.0.0.1:8001/', screenshot: 'screenshots/root-index.png', annotations: [{ x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 }], steps: [] }],
  });
  writeJson(join(root, '_results', 'run.json'), {
    schema_version: '1.0',
    run_id: 'run-20260704100000',
    timestamp: '2026-07-04T10:00:00Z',
    scope: { type: 'profile', value: 'site-accessible' },
    lanes: {
      audit: { status: 'ran', results: 'audit-results.json' },
      logic: { status: 'ran', results: 'logic-results.json' },
      process: { status: 'ran', results: 'process-results.json' },
      visual: { status: 'ran', results: 'visual-results.json' },
      crawl: { status: 'ran', results: 'crawl-results.json' },
      llm_checks: { status: 'needs-agent', reason: '2 llm-check steps require an agent lane', count: 2 },
    },
  });
  writeJson(join(root, '_results', 'change-reports', 'demo', 'report.json'), {
    id: 'demo',
    title: 'Demo change',
    summary: 'Smoke change report.',
    route: '/',
    audiences: ['client'],
    changes: [{ id: 'home', title: 'Home page', summary: 'Smoke evidence.', impact: 'No user impact.' }],
  });
  return root;
}

function checkEvidenceLinks() {
  const root = mkdtempSync(join(tmpdir(), 'shipguard-review-links-'));
  try {
    copyFileSync(SOURCE_BUILD, join(root, 'build-review.mjs'));
    copyFileSync(SOURCE_TEMPLATE, join(root, '_review-template.html'));
    writeFileSync(join(root, '_config.yaml'), 'base_url: http://localhost:8001\n');
    mkdirSync(join(root, '_results/change-reports/demo'), { recursive: true });
    const reportPath = join(root, '_results/change-reports/demo/report.json');
    const outputPath = join(root, '_results/persona-reports/demo/client.html');
    const safe = [
      '../../review.html', './screenshots/before.png', 'evidence.txt', '/evidence',
      '#home', '?view=evidence', String.raw`\evidence`,
      'https://example.invalid/evidence?a=1&b=2', 'http://example.invalid/evidence',
      'HTTPS://example.invalid/evidence', ' https://example.invalid/evidence ',
      'mailto:review@example.invalid', './file:name.txt',
      'java%73cript:void(0)', 'javascript&#58;void(0)',
    ].map((href, i) => ({ label: `Safe <${i}>`, href }));
    const unsafe = [
      '//example.invalid/evidence', String.raw`\\example.invalid\evidence`,
      '\u0000 //example.invalid/evidence', ' ' + String.raw`\\example.invalid\evidence`,
      '/\t/example.invalid/evidence', '\\\r\n\\example.invalid\\evidence',
      String.raw`/\example.invalid/evidence`, String.raw`\/example.invalid/evidence`,
      'javascript:void(0)', 'JaVaScRiPt:void(0)', '  javascript:void(0)',
      '\u0000javascript:void(0)', 'java\tscript:void(0)',
      'java\nscript:void(0)', 'java\rscript:void(0)',
      'data:text/html,harmless', 'DATA:text/plain,harmless',
      'vbscript:Empty', 'blob:https://example.invalid/id', 'file:///evidence',
      'custom:evidence', 'https://[', '', ' \t\r\n', 42, {}, [], null,
    ].map(href => ({ label: 'Unsupported evidence', href }));
    const report = { id: 'demo', title: 'Evidence <review>', generated_at: '2026-10-29T00:00:00Z',
      audiences: ['client'], changes: [{ id: 'home', title: 'Home', impact: 'Unchanged content' }] };
    const build = links => {
      writeJson(reportPath, { ...report, links });
      const source = readFileSync(reportPath, 'utf8');
      const result = spawnSync(process.execPath, ['build-review.mjs'], { cwd: root, encoding: 'utf8' });
      assert(result.status === 0, `evidence links build failed: ${result.stderr}`);
      assert(readFileSync(reportPath, 'utf8') === source, 'evidence link validation changed the source report');
      return readFileSync(outputPath, 'utf8');
    };
    const emptyHtml = build([]);
    const safeHtml = build(safe);
    const escape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const anchors = safe.map(({ label, href }) => `<a class="button" href="${escape(href)}">${escape(label)}</a>`).join('');
    assert(safeHtml.includes(anchors), 'ordinary evidence hrefs, labels, order or escaping changed');
    assert(safeHtml.replace(anchors, '') === emptyHtml, 'content outside evidence links changed');
    assert(build([...safe, ...unsafe, null, {}]) === safeHtml,
      'unsupported evidence destinations were rendered or changed surrounding content');
    console.log(`Evidence links passed: ${safe.length} ordinary destinations preserved; ${unsafe.length} unsafe/malformed destinations omitted; surrounding HTML and source unchanged.`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// #144: exercise YAML through the real generator and its embedded dashboard data.
function checkYamlRegressions() {
  const root = mkdtempSync(join(tmpdir(), 'shipguard-review-yaml-'));
  const failures = [];
  const check = (label, fn) => { try { fn(); } catch (error) { failures.push(`${label}: ${error.message}`); } };
  try {
    copyFileSync(SOURCE_BUILD, join(root, 'build-review.mjs'));
    copyFileSync(SOURCE_TEMPLATE, join(root, '_review-template.html'));
    mkdirSync(join(root, 'pages'));
    writeFileSync(join(root, '_config.yaml'), 'base_url: null\n');
    // HTML stringifies step values; inspect the production parser as well to
    // distinguish quoted booleans/numbers from the unchanged unquoted types.
    check('scalar types', () => {
      const source = readFileSync(SOURCE_BUILD, 'utf8');
      const context = {};
      runInNewContext(source.slice(source.indexOf('function yamlParse('), source.indexOf('const yaml =')), context);
      for (const raw of ['0042', 'true', 'false', 'null', '~', '|', '>', '!!str', '!local', '!<tag:example.com,2026:label>']) {
        const quoted = JSON.stringify(raw);
        const doc = context.yamlParse(`name: ${quoted}\ndata:\n  value: ${quoted}\nsteps:\n  - expected: ${quoted}\n    criteria: ${quoted}\n`);
        assert([doc.name, doc.data.value, doc.steps[0].expected, doc.steps[0].criteria].every(v => v === raw),
          `quoted ${raw} changed type or value`);
      }
      const doc = context.yamlParse('count: 42\nenabled: true\nempty: null\ntilde: ~\ndata:\n  count: 42\nsteps:\n  - count: 42\n    enabled: false\n');
      assert(doc.count === 42 && doc.enabled === true && doc.empty === null && doc.tilde === null,
        'unquoted top-level types changed');
      assert(doc.steps[0].count === 42 && doc.steps[0].enabled === false && doc.data.count === '42',
        'unquoted array/nested types changed');
      assert(context.yamlParse("name: 'l''accueil' # comment").name === "l'accueil", 'single quote escape lost');
      assert(context.yamlParse('name: "a # b" # comment').name === 'a # b', 'quoted hash lost');
      assert(context.yamlParse('name: "a\\n\\"b\\""').name === 'a\n"b"', 'double quote escapes lost');
    });
    const manifestPath = join(root, 'pages', 'yaml.yaml');
    const build = () => spawnSync(process.execPath, ['build-review.mjs'], { cwd: root, encoding: 'utf8' });
    writeFileSync(manifestPath, [
      'name: "0042"',
      "description: '  true  ' # keep spaces and type",
      'requires_auth: false',
      'steps:',
      '  - expected: "0042"',
      "    criteria: 'false'",
      '  - action: open',
      '    url: "{base_url}/"',
      '',
    ].join('\n'));
    check('quoted strings', () => {
      const result = build();
      assert(result.status === 0, result.stderr);
      const html = readFileSync(join(root, '_results/review.html'), 'utf8');
      const data = JSON.parse(html.match(/var __VISUAL_DATA__ = ([\s\S]*?);\nvar __RECORDED_DATA__/)[1]);
      const test = data.tests[0];
      assert(test.name === '0042', `name became ${JSON.stringify(test.name)}`);
      assert(test.description === '  true  ', 'quoted whitespace/comment was altered');
      assert(test.steps[0].expected === '0042', 'array leading property lost its quoted type');
      assert(test.steps[0].criteria === 'false', 'array property lost its quoted type');
      assert(test.requiresAuth === false, 'unquoted false changed type');
      assert(test.url === 'http://localhost:6969/', 'unquoted null config changed type');
    });
    const historical = [
      'name: "0042"', 'description: |', '  First line', '  Second line',
      'steps:', '  - action: open', '    url: "{base_url}/"',
      '  - action: llm-check', '    criteria: |',
      '      The heading is visible', '      The form is labelled', '',
    ].join('\n');
    const refused = [
      ['historical #12', historical],
      ['tagged block (Astra)', [
        'name: Tagged block', 'description: !!str |', '  First line', '  Second line',
        'steps:', '  - action: llm-check', '    criteria: !!str |', '      The heading is visible', '',
      ].join('\n')],
      ['tagged quoted string (Astra)', 'name: !!str "0042"\n'],
      ['tagged folded block', 'description: !!str >-\n  first\n  second\n'],
      ['tagged array leading property', 'steps:\n  - criteria: !!str |\n      first\n'],
      ['tagged array property', 'steps:\n  - action: llm-check\n    criteria: !!str |\n      first\n'],
      ['tagged nested value', 'data:\n  value: !!int "0042"\n'],
      ['tagged scalar list item', 'tags:\n  - !label demo\n'],
      ['tagged inline list item', 'tags: [!!str "0042"]\n'],
      ['local tag', 'name: !label "0042"\n'],
      ['named tag handle', 'name: !custom!label "0042"\n'],
      ['verbatim tag', 'name: !<tag:yaml.org,2002:str> "0042"\n'],
      ['folded block', 'description: >- # folded\n  first\n  second\n'],
      ['array leading block', 'steps:\n  - criteria: |+\n      first\n'],
      ['array property block', 'steps:\n  - action: llm-check\n    criteria: |\n      first\n'],
      ['nested block', 'data:\n  criteria: >2-\n    first\n'],
      ['anchor', 'name: &label Demo\n'],
      ['alias', 'name: *label\n'],
      ['multiline quote', 'name: "first\n  second"\n'],
      ['unsupported escape', 'name: "\\e"\n'],
    ];
    for (const [label, yaml] of refused) check(label, () => {
      // A refusal must neither create a misleading report nor rewrite existing evidence.
      for (const existing of [false, true]) {
        const paths = ['review.html', 'visual-results.json', 'findings.json'].map(name => join(root, '_results', name));
        for (const path of paths) {
          rmSync(path, { force: true });
          if (existing) writeFileSync(path, 'previous evidence');
        }
        writeFileSync(manifestPath, yaml);
        const result = build();
        assert(result.status !== 0, 'unsupported YAML was accepted with exit 0');
        assert(result.stderr.includes(manifestPath) && /unsupported YAML/i.test(result.stderr) && /at line \d+/.test(result.stderr),
          `missing explicit file diagnostic: ${result.stderr}`);
        for (const path of paths) assert(existing ? readFileSync(path, 'utf8') === 'previous evidence' : !existsSync(path),
          'refused YAML changed generated output');
      }
    });
    // All YAML readers carry the same filename diagnostic, even outside walkDir.
    for (const filename of ['_config.yaml', '_regressions.yaml']) check(filename, () => {
      rmSync(manifestPath);
      const path = join(root, filename);
      writeFileSync(path, 'description: |\n  unsupported\n');
      const result = build();
      assert(result.status !== 0 && result.stderr.includes(path) && /unsupported YAML/i.test(result.stderr),
        'unsupported YAML did not fail explicitly');
      rmSync(path);
      writeFileSync(manifestPath, 'name: Plain\n');
      if (filename === '_config.yaml') writeFileSync(path, 'base_url: null\n');
    });
    assert(!failures.length, failures.join('\n'));
    console.log('review YAML regressions passed');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function checkManifestDiscovery() {
  const root = mkdtempSync(join(tmpdir(), 'shipguard-review-discovery-'));
  try {
    copyFileSync(SOURCE_BUILD, join(root, 'build-review.mjs'));
    copyFileSync(SOURCE_TEMPLATE, join(root, '_review-template.html'));
    mkdirSync(join(root, '_results'), { recursive: true });
    writeFileSync(join(root, '_config.yaml'), 'base_url: http://localhost:8001\n');
    const cases = [
      ['pages/existing.yaml', 'PASS'],
      ['pages/nested/flow.yaml-copy.yml', 'FAIL'],
      ['root-yaml.yaml', 'PASS'],
      ['root-yml.yml', 'ERROR'],
    ];
    const ignored = [
      '_helper.yaml', '_helper.yml', '.hidden.yaml', '.hidden.yml',
      '_shared/login.yml', '.private/login.yaml', 'lib/helper.yml',
      'node_modules/helper.yaml', 'manifests/recorded.yaml', 'notes.txt',
    ];
    for (const path of [...cases.map(([path]) => path), ...ignored, 'old.yml', 'pages/old.yml']) {
      mkdirSync(join(root, dirname(path)), { recursive: true });
      writeFileSync(join(root, path), `name: ${path}\n${path.endsWith('old.yml') ? 'deprecated: true\n' : ''}steps:\n  - action: open\n    url: /example\n`);
    }
    const producer = {
      schema_version: '1.0',
      run_id: 'manifest-discovery',
      summary: { total: 4, pass: 2, fail: 1, error: 1, stale: 0, skipped: 0 },
      scope: { type: 'full', selected_total: 4 },
      tests: cases.map(([path, status], index) => ({
        id: path.replace(/\.ya?ml$/, ''), manifest: `visual-tests/${path}`, status,
        duration_ms: index + 1, screenshot: null, failure_reason: status === 'PASS' ? null : 'measured reason',
      })),
    };
    writeJson(join(root, '_results/visual-results.json'), producer);
    const build = spawnSync(process.execPath, ['build-review.mjs'], { cwd: root, encoding: 'utf8' });
    assert(build.status === 0, `manifest discovery build failed: ${build.stderr}`);
    const html = readFileSync(join(root, '_results/review.html'), 'utf8');
    const data = JSON.parse(html.match(/var __VISUAL_DATA__ = ([\s\S]*?);\nvar __RECORDED_DATA__/)[1]);
    assert(data.tests.length === cases.length, 'manifest discovery omitted a supported path or included a private/deprecated file');
    for (const result of producer.tests) {
      const test = data.tests.find(test => test.id === result.id);
      assert(test, `manifest missing from review: ${result.manifest}`);
      assert(test.status === result.status && test.durationMs === result.duration_ms && test.inLastRun,
        `producer result not matched to ${result.manifest}`);
      assert(test.failureReason === result.failure_reason, `failure reason changed for ${result.manifest}`);
      assert(data.categories.includes(test.category), `sidebar category missing for ${result.manifest}`);
    }
    for (const key of ['total', 'pass', 'fail', 'error', 'stale', 'skipped']) {
      assert(data.summary[key] === producer.summary[key], `review ${key} count disagrees with discovered manifests`);
    }
    const persisted = JSON.parse(readFileSync(join(root, '_results/visual-results.json'), 'utf8'));
    assert(persisted.generated_at, 'manifest discovery build did not retain its generated_at contract');
    delete persisted.generated_at;
    assert(JSON.stringify(persisted) === JSON.stringify(producer), 'manifest discovery changed producer storage');
    const recorded = JSON.parse(html.match(/var __RECORDED_DATA__ = ([\s\S]*?);\n/)[1]);
    assert(recorded.length === 1 && recorded[0].file === 'recorded.yaml', 'recorded manifests changed category or storage');
    console.log('Manifest discovery regressions passed (.yml nested, .yaml/.yml root, exclusions, producer storage).');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function checkLastRunBanner() {
  const root = mkdtempSync(join(tmpdir(), 'shipguard-review-last-run-'));
  try {
    copyFileSync(SOURCE_BUILD, join(root, 'build-review.mjs'));
    copyFileSync(SOURCE_TEMPLATE, join(root, '_review-template.html'));
    mkdirSync(join(root, 'pages'));
    mkdirSync(join(root, '_results/screenshots'), { recursive: true });
    writeFileSync(join(root, '_config.yaml'), 'base_url: http://localhost:8001\n');
    for (const id of ['a', 'b']) writeFileSync(join(root, 'pages', id + '.yaml'), `name: ${id}\n`);
    const producer = {
      schema_version: '1.0', run_id: 'removed-manifest', timestamp: '2026-10-29T12:00:00Z',
      summary: { total: 2, pass: 1, fail: 1, error: 0, stale: 0, skipped: 0 },
      scope: { type: 'full', selected_total: 2 },
      tests: [
        { id: 'pages/a', manifest: 'visual-tests/pages/a.yaml', status: 'PASS', screenshot: null },
        { id: 'pages/b', manifest: 'visual-tests/pages/b.yaml', status: 'FAIL', screenshot: 'screenshots/b.png', failure_reason: 'observed failure', browser_errors: [] },
      ],
    };
    // An orphan's screenshot and every producer field must survive rebuilding.
    const screenshot = Buffer.from('retained screenshot artifact');
    writeFileSync(join(root, '_results/screenshots/b.png'), screenshot);
    writeJson(join(root, '_results/visual-results.json'), producer);
    const build = () => {
      const result = spawnSync(process.execPath, ['build-review.mjs'], { cwd: root, encoding: 'utf8' });
      assert(result.status === 0, `last-run banner build failed: ${result.stderr}`);
      const html = readFileSync(join(root, '_results/review.html'), 'utf8');
      const data = JSON.parse(html.match(/var __VISUAL_DATA__ = ([\s\S]*?);\nvar __RECORDED_DATA__/)[1]);
      for (const id of ['stats', 'meta', 'visual-orphan-warning']) assert(html.includes(`id="${id}"`), `banner mount missing: ${id}`);
      const nodes = new Map();
      const document = {
        createElement() { return {}; },
        getElementById(id) {
          if (!nodes.has(id)) nodes.set(id, { style: {}, children: [], appendChild(child) { this.children.push(child); } });
          return nodes.get(id);
        },
      };
      const start = html.indexOf('function renderStats()');
      const end = html.indexOf('function renderVisualContractWarning()', start);
      assert(start >= 0 && end > start, 'stats renderer missing');
      runInNewContext(html.slice(start, end) + '\nrenderStats();', { D: data, document });
      const stats = nodes.get('stats').children.map(node => node.textContent);
      assert(stats.includes('Last run: 2 tests') && stats.includes('1 pass') && stats.includes('1 fail') && stats.includes('50.0%'),
        `last-run banner misrepresents A PASS/B FAIL: ${stats.join(', ')}`);
      return { data, nodes };
    };
    const before = build();
    assert(before.data.summary.total === 2 && before.data.orphanedResults.length === 0, 'intact inventory reported as orphaned');
    assert(before.nodes.get('visual-orphan-warning').style.display === 'none', 'orphan warning shown for intact inventory');
    rmSync(join(root, 'pages/b.yaml'));
    for (const hasSummary of [true, false]) {
      if (!hasSummary) {
        delete producer.summary;
        writeJson(join(root, '_results/visual-results.json'), producer);
      }
      const { data, nodes } = build();
      assert(data.tests.length === 1 && data.tests[0].id === 'pages/a' && data.summary.total === 1,
        'run counters changed the current inventory or its selection surface');
      assert(nodes.get('meta').textContent.includes('Current inventory: 1 manifests'), 'current inventory not distinguished from run');
      assert(data.orphanedResults.length === 1 && data.orphanedResults[0].id === 'pages/b', 'removed result not identified');
      const warning = nodes.get('visual-orphan-warning');
      assert(warning.style.display === 'block' && warning.textContent.includes('pages/b (FAIL)'), 'orphaned failure not signaled');
      const persisted = JSON.parse(readFileSync(join(root, '_results/visual-results.json'), 'utf8'));
      delete persisted.generated_at;
      assert(JSON.stringify(persisted) === JSON.stringify(producer), 'banner changed producer results, summary or scope');
      assert(readFileSync(join(root, '_results/screenshots/b.png')).equals(screenshot), 'orphan screenshot changed or disappeared');
    }
    console.log('Last-run banner passed: A PASS/B FAIL, removal of B, orphan warning, unchanged inventory and artifacts (with/without summary).');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

function checkAuditRegressions() {
  const root = mkdtempSync(join(tmpdir(), 'shipguard-review-regressions-'));
  const failures = [];
  const check = (id, fn) => { try { fn(); } catch (error) { failures.push(`${id}: ${error.message}`); } };
  try {
    copyFileSync(SOURCE_BUILD, join(root, 'build-review.mjs'));
    copyFileSync(SOURCE_TEMPLATE, join(root, '_review-template.html'));
    writeFileSync(join(root, '_config.yaml'), 'base_url: http://localhost:8001\n');
    for (const id of ['user/login', 'admin/login', 'pages/error', 'pages/old', 'pages/unique']) {
      mkdirSync(join(root, dirname(id)), { recursive: true });
      writeFileSync(join(root, id + '.yaml'), `name: ${id}\nsteps:\n  - action: open\n    url: /\n`);
    }
    mkdirSync(join(root, '_results/screenshots/nested'), { recursive: true });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5ioAAAAASUVORK5CYII=', 'base64');
    writeFileSync(join(root, '_results/screenshots/nested/custom.png'), png);
    writeFileSync(join(root, '_results/screenshots/old.png'), png);
    writeJson(join(root, '_results/visual-results.json'), { tests: [
      { id: 'login', manifest: 'visual-tests/user/login.yaml', status: 'PASS', duration_ms: 17, screenshot: 'screenshots/nested/custom.png' },
      { id: 'pages/error', status: 'ERROR', failure_reason: 'browser unavailable', screenshot: null },
      { id: 'unique', status: 'PASS' },
    ] });
    writeJson(join(root, '_results/process-results.json'), { units: [{ id: 'mixed', verdict: 'behavior-changed', actions: [
      { delta: 'unchanged', evidence: 'measured' }, { delta: 'wrong result', evidence: 'reasoned' },
    ] }] });
    const build = spawnSync(process.execPath, ['build-review.mjs'], { cwd: root, encoding: 'utf8' });
    assert(build.status === 0, build.stderr);
    const html = readFileSync(join(root, '_results/review.html'), 'utf8');
    const data = JSON.parse(html.match(/var __VISUAL_DATA__ = ([\s\S]*?);\nvar __RECORDED_DATA__/)[1]);
    const byId = id => data.tests.find(t => t.id === id);
    check('r1-z04-001', () => {
      assert(byId('user/login').status === 'PASS', 'qualified result lost');
      assert(byId('admin/login').status === 'STALE', 'unexecuted same-basename test inherited PASS');
      assert(byId('admin/login').durationMs === undefined, 'duration crossed identities');
      assert(byId('pages/unique').status === 'PASS', 'unique legacy slug no longer resolves');
      assert(data.orphanedResults.length === 0, 'qualified manifest or unique legacy slug falsely reported as orphaned');
    });
    check('r1-z04-004', () => assert(byId('user/login').screenshot === 'screenshots/nested/custom.png', 'producer screenshot path ignored'));
    check('r1-z04-007', () => {
      const findings = JSON.parse(readFileSync(join(root, '_results/findings.json'), 'utf8'));
      assert(findings.findings.find(f => f.source === 'process').evidence === 'reasoned', 'mixed proof upgraded to measured');
    });
    const slice = (start, end) => {
      const a = html.indexOf(start), b = html.indexOf(end, a);
      assert(a >= 0 && b > a, `renderer boundaries missing: ${start}`);
      return html.slice(a, b);
    };
    const nodes = new Map();
    function element(tag = 'div') {
      const classes = new Set();
      const node = { tagName: tag.toUpperCase(), style: {}, value: '', children: [], handlers: {}, attributes: {},
        inert: false, isConnected: true, tabIndex: 0,
        focus() { document.activeElement = this; },
        getAttribute(name) { return this.attributes[name]; },
        getClientRects() { return this.style.display === 'none' ? [] : [{}]; },
        get firstChild() { return this.children[0]; },
        appendChild(x) { this.children.push(x); },
        setAttribute(name, value) { this.attributes[name] = value; },
        querySelector(selector) {
          for (const child of this.children) {
            if ((child.className || '').split(' ').includes(selector.slice(1))) return child;
            const found = child.querySelector(selector);
            if (found) return found;
          }
          return null;
        },
        addEventListener(name, fn) { this.handlers[name] = fn; },
        classList: { add(c) { classes.add(c); }, remove(c) { classes.delete(c); }, contains(c) { return classes.has(c); } } };
      let text = '';
      Object.defineProperty(node, 'textContent', { get() { return text; }, set(value) { text = value; this.children = []; } });
      return node;
    }
    const document = { createElement: element, createTextNode(text) { return { textContent: text }; },
      handlers: {}, addEventListener(name, fn) { this.handlers[name] = fn; },
      getElementById(id) { if (!nodes.has(id)) { const node = element(); node.id = id; nodes.set(id, node); } return nodes.get(id); } };
    check('r1-z04-002', () => {
      const context = { document, pendingAnnot: {}, editingIndex: 0, selectedCount: 0 };
      runInNewContext(slice('function showNoteInput(', 'function saveAnnotation(') + slice("document.addEventListener('keydown', function(e) {", '// ── Toast'), context);
      context.showNoteInput('first'); document.handlers.keydown({ key: 'Escape' }); context.showNoteInput('second');
      const overlay = document.getElementById('note-overlay');
      assert(overlay.classList.contains('visible') && overlay.style.display !== 'none', 'note stays hidden after Escape');
      assert(context.pendingAnnot === null && context.editingIndex === null, 'Escape must cancel pending annotation');
    });
    check('r1-z04-003', () => {
      const context = { document, selected: { x: true }, selectedCount: 1, annotationData: { x: [] }, redoFlags: { x: true }, revertFlags: { x: true }, renderGrid() {}, updateBar() {} };
      runInNewContext(slice('function toggleSelect(', 'var redoFlags ='), context);
      context.toggleSelect('x'); context.toggleSelect('x');
      assert(!context.revertFlags.x, 'deselect retained revert intent');
      context.revertFlags.x = true;
      runInNewContext(slice("document.getElementById('btn-clear').addEventListener(", '// ── Lightbox navigation'), context);
      document.getElementById('btn-clear').handlers.click();
      assert(!context.revertFlags.x, 'Clear retained revert intent');
    });
    check('r1-z04-005', () => {
      const context = { document, D: data, lastRunOnly: true, activeCat: 'all', activeStatus: 'ALL', query: '', isUpdated() { return false; } };
      runInNewContext(slice('function renderSidebar(', 'function renderGrid('), context);
      const ids = context.getFiltered().map(t => t.id);
      assert(ids.includes('pages/error'), 'last-run error without screenshot hidden');
      assert(!ids.includes('pages/old') && !ids.includes('admin/login'), 'unexecuted tests included');
      context.renderSidebar();
      assert(document.getElementById('cat-list').children[0].firstChild.children[1].textContent === ids.length, 'sidebar count disagrees with last-run grid');
    });
    // Native elements provide Tab/Enter/Space behavior in the browser. Here,
    // check the rendered controls, state synchronization and focus after rebuilds.
    check('#198 native visual controls', () => {
      const opened = [];
      const context = { document, D: data, lastRunOnly: false, activeCat: 'all', activeStatus: 'ALL', query: '',
        selected: {}, selectedCount: 0, annotationData: {}, revertFlags: {}, isUpdated() { return false; },
        openLightbox(id) { opened.push(id); } };
      runInNewContext(slice('function renderSidebar(', '// ── Annotation State'), context);
      context.renderSidebar(); context.renderGrid();
      const list = document.getElementById('cat-list');
      const category = list.children[1].firstChild;
      assert(category.tagName === 'BUTTON' && category.type === 'button', 'category is not a native button');
      category.focus(); category.handlers.click();
      assert(context.activeCat === data.categories[0], 'category activation did not filter');
      assert(list.children[1].firstChild.attributes['aria-pressed'] === 'true', 'active category not exposed');
      assert(document.activeElement === list.children[1].firstChild, 'category rebuild lost focus');
      assert(list.children[0].firstChild.attributes['aria-pressed'] === 'false', 'old category still pressed');
      context.activeCat = 'all'; context.renderGrid();
      const grid = document.getElementById('grid');
      const card = grid.firstChild;
      const open = card.querySelector('.card-open');
      assert(open.tagName === 'BUTTON' && open.type === 'button' && open.attributes['aria-label'].includes(context.getFiltered()[0].name), 'card opener has no native named button');
      card.handlers.click();
      assert(opened[0] === card.attributes['data-id'], 'card no longer opens the matching test');
      const input = card.querySelector('.card-select');
      assert(input.tagName === 'INPUT' && input.type === 'checkbox' && !input.checked && input.attributes['aria-label'], 'selection is not a named unchecked checkbox');
      let stopped = false;
      input.focus(); card.querySelector('.card-check').handlers.click({ stopPropagation() { stopped = true; } });
      assert(stopped && opened.length === 1, 'selection opened the card');
      assert(context.selectedCount === 1 && grid.firstChild.querySelector('.card-select').checked, 'selection state not synchronized');
      assert(document.activeElement === grid.firstChild.querySelector('.card-select'), 'selection rebuild lost focus');
      grid.firstChild.querySelector('.card-check').handlers.click({ stopPropagation() {} });
      assert(context.selectedCount === 0 && !grid.firstChild.querySelector('.card-select').checked, 'deselection state not synchronized');
    });
    check('#198 lightbox modal focus and return after grid rebuild', () => {
      const lb = document.getElementById('lightbox');
      const note = document.getElementById('note-overlay');
      note.classList.remove('visible');
      const close = document.getElementById('lb-close');
      const next = document.getElementById('lb-next');
      const hidden = element('button'); hidden.style.display = 'none';
      const disabled = element('button'); disabled.disabled = true;
      lb.querySelectorAll = () => [close, next, hidden, disabled];
      lb.contains = node => [close, next, hidden, disabled].includes(node);
      const input = document.getElementById('note-input');
      const save = document.getElementById('note-save');
      note.querySelectorAll = () => [input, save];
      note.contains = node => [input, save].includes(node);
      const background = element('main'), alreadyInert = element();
      alreadyInert.inert = true;
      document.body = { children: [background, alreadyInert, lb, note] };
      const opener = element('button'), replacement = element('button');
      const tests = ['a', 'b'].map(id => ({ id, name: id, status: 'PASS', screenshot: id + '.png', steps: [] }));
      const context = { document, D: { tests }, getFiltered: () => tests, window: {},
        selected: { a: true }, selectedCount: 1, annotationData: { a: [{ note: 'Keep me' }] },
        pendingAnnot: null, editingIndex: null };
      const originalState = JSON.stringify([context.selected, context.annotationData]);
      runInNewContext(slice('var currentLbIndex =', '// ── Last Run Only toggle') +
        slice("document.addEventListener('keydown', function(e) {", '// ── Toast') +
        slice('function navLightbox(', "document.getElementById('lb-prev')"), context);
      opener.focus(); context.openLightbox('a', opener);
      assert(document.activeElement === close, 'opening left focus on the card behind the lightbox');
      assert(background.inert && alreadyInert.inert && !lb.inert && !note.inert, 'background not inert or annotation editor blocked');
      function tab(shiftKey) {
        let prevented = false;
        document.handlers.keydown({ key: 'Tab', shiftKey, preventDefault() { prevented = true; } });
        return prevented;
      }
      assert(tab(true) && document.activeElement === next, 'Shift+Tab escaped or reached hidden/disabled controls');
      assert(tab(false) && document.activeElement === close, 'Tab escaped the lightbox');
      assert(!tab(false), 'ordinary Tab navigation was intercepted');
      note.classList.add('visible'); input.focus();
      assert(tab(true) && document.activeElement === save, 'annotation editor cannot retain keyboard focus');
      note.classList.remove('visible');
      assert(tab(false) && document.activeElement === close, 'focus did not return inside after annotation editor closed');
      next.focus(); context.navLightbox(1);
      assert(document.activeElement === next, 'image navigation reset focus or replaced the original opener');
      opener.isConnected = false;
      document.getElementById('grid').querySelectorAll = () => [{
        getAttribute: () => 'a', querySelector: () => replacement,
      }];
      document.handlers.keydown({ key: 'Escape' });
      assert(!lb.classList.contains('visible') && !background.inert && alreadyInert.inert, 'close did not restore background inert states');
      assert(document.activeElement === replacement, 'close did not return to the rebuilt original card button');
      assert(JSON.stringify([context.selected, context.annotationData]) === originalState, 'modal focus changed selection or annotations');
      context.openLightbox('a', replacement);
      document.getElementById('lb-close').handlers.click();
      assert(document.activeElement === replacement && !background.inert, 'mouse close did not restore focus and background');
    });
    check('#198 native recorded controls', () => {
      const context = { document, recSelected: {}, recData: [{ id: 'login', name: 'Recorded Login', stepCount: 2 }, { id: 'search', name: 'Recorded Search' }] };
      runInNewContext(slice('function renderRecordedGrid(', 'function recRunSelected('), context);
      context.renderRecordedGrid();
      const grid = document.getElementById('rec-grid');
      const card = grid.firstChild;
      const toggle = card.querySelector('.card-open');
      const input = card.querySelector('.card-select');
      assert(toggle.tagName === 'BUTTON' && toggle.type === 'button' && toggle.attributes['aria-pressed'] === 'false' && toggle.attributes['aria-label'].includes('Recorded Login'), 'recorded card is not a named native toggle');
      assert(input.tagName === 'INPUT' && input.type === 'checkbox' && input.attributes['aria-label'] && !input.checked, 'recorded selection is not a named checkbox');
      toggle.focus(); card.handlers.click();
      assert(grid.firstChild.querySelector('.card-open').attributes['aria-pressed'] === 'true' && grid.firstChild.querySelector('.card-select').checked, 'recorded card selection not synchronized');
      assert(document.activeElement === grid.firstChild.querySelector('.card-open'), 'recorded toggle rebuild lost focus');
      grid.firstChild.querySelector('.card-select').focus();
      let stopped = false;
      grid.firstChild.querySelector('.rec-check').handlers.click({ stopPropagation() { stopped = true; } });
      assert(stopped && !grid.firstChild.querySelector('.card-select').checked && grid.firstChild.querySelector('.card-open').attributes['aria-pressed'] === 'false', 'recorded checkbox did not deselect independently');
      assert(document.activeElement === grid.firstChild.querySelector('.card-select'), 'recorded checkbox rebuild lost focus');
      context.recSelectAll();
      assert(grid.children.every(c => c.querySelector('.card-select').checked && c.querySelector('.card-open').attributes['aria-pressed'] === 'true'), 'Select All did not synchronize native states');
      context.recSelectAll();
      assert(grid.children.every(c => !c.querySelector('.card-select').checked && c.querySelector('.card-open').attributes['aria-pressed'] === 'false'), 'Select All did not clear native states');
    });
    check('r1-z04-006', () => {
      const context = { document };
      runInNewContext(slice('function procVerdictBadge(', 'function procEvidenceOf('), context);
      assert(context.procVerdictBadge('unchanged').className === 'badge badge-pass', 'unchanged classified as changed');
      assert(context.procVerdictBadge('behavior-changed').className === 'mc-sev mc-sev-high', 'changed verdict lost warning');
    });
    assert(!failures.length, failures.join('\n'));
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// Execute the production stop/replacement blocks with in-memory files and
// signal spies only. Never send even signal 0 to a real process (#143).
async function checkPidRegressions() {
  const source = readFileSync(SOURCE_BUILD, 'utf8');
  const helperStart = source.indexOf('// Check whether a PID');
  const stopStart = source.indexOf('// ── --stop:');
  const stopEnd = source.indexOf('// Dynamically discover', stopStart);
  const serveStart = source.indexOf("if (process.argv.includes('--serve')) {");
  const serveEnd = source.indexOf("  const http = await import('http');", serveStart);
  assert(helperStart >= 0 && stopStart > helperStart && stopEnd > stopStart
    && serveStart > stopEnd && serveEnd > serveStart, 'PID block boundaries missing');
  const helpers = source.slice(helperStart, stopStart);
  const invalid = ['', ' ', '0', '-1', '-42', '4242junk', '12.5', '1e3', '+4242',
    '0x1092', 'NaN', 'Infinity', '4242 43', '9007199254740992', '9'.repeat(400)];
  const failures = [];
  let checked = 0;
  for (const mode of ['stop', 'serve']) {
    const scenarios = [
      ...invalid.map(text => ({ text, invalid: true })),
      { text: '4242', pid: 4242 },
      { text: ' 004242 \n8888\n', pid: 4242 },
      { text: '9007199254740991', pid: Number.MAX_SAFE_INTEGER },
      { text: '4242', pid: 4242, stale: true },
      { text: '7777', pid: 7777, self: true },
      { text: null },
    ];
    for (const scenario of scenarios) {
      const label = `${mode} PID ${JSON.stringify(scenario.text)}`;
      const calls = [], errors = [], removed = [];
      let stopped = false, exitCode = null;
      const exit = {};
      const context = {
        PID_FILE: '/fixture/.server.pid',
        existsSync: () => scenario.text !== null,
        readFileSync: () => scenario.text,
        unlinkSync: path => removed.push(path),
        console: { log() {}, error: message => errors.push(message) },
        process: {
          argv: [mode === 'stop' ? '--stop' : '--serve'], pid: 7777,
          exit(code) { exitCode = code; throw exit; },
          kill(pid, signal) {
            calls.push([pid, signal]);
            if (scenario.stale || stopped) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
            if (signal === undefined) stopped = true;
          },
        },
        setTimeout(resolve) { resolve(); },
      };
      const block = mode === 'stop' ? source.slice(stopStart, stopEnd)
        : source.slice(serveStart, serveEnd) + '\n}';
      try {
        try { await runInNewContext(`(async () => {\n${helpers}\n${block}\n})()`, context); }
        catch (error) { if (error !== exit) throw error; }
        if (scenario.invalid) {
          assert(calls.length === 0, `${label}: reached signal spy ${JSON.stringify(calls)}`);
          assert(exitCode === 1 && errors.some(message => /Invalid PID file/.test(message)), `${label}: missing explicit refusal`);
          assert(removed.length === 0, `${label}: invalid PID evidence removed`);
        } else {
          const expected = scenario.text === null || (mode === 'serve' && scenario.self) ? []
            : scenario.stale ? [[scenario.pid, 0]]
            : mode === 'stop' ? [[scenario.pid, 0], [scenario.pid, undefined]]
            : [[scenario.pid, 0], [scenario.pid, undefined], [scenario.pid, 0]];
          assert(JSON.stringify(calls) === JSON.stringify(expected), `${label}: nominal/stale/self behavior changed`);
          assert(exitCode === (mode === 'stop' ? 0 : null) && errors.length === 0, `${label}: unexpected refusal`);
          assert(removed.length === (mode === 'stop' && scenario.text !== null ? 1 : 0), `${label}: cleanup changed`);
        }
        checked++;
      } catch (error) { failures.push(error.message); }
    }
  }
  assert(failures.length === 0, `PID regressions (${failures.length} failures):\n${failures.join('\n')}`);
  console.log(`PID regressions passed: ${checked} cases, signal spies only`);
}

// #190: the review must not attribute A's retained crawl to B's --no-crawl run.
async function checkCrawlHistory() {
  const root = mkdtempSync(join(tmpdir(), 'shipguard-review-crawl-history-'));
  const visual = join(root, 'visual-tests');
  const results = join(visual, '_results');
  mkdirSync(visual);
  copyFileSync(SOURCE_BUILD, join(visual, 'build-review.mjs'));
  copyFileSync(SOURCE_TEMPLATE, join(visual, '_review-template.html'));
  let fixed = false;
  let linkRequests = 0;
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/') return res.end('<a href="/missing.html">Link</a>');
    linkRequests++;
    res.statusCode = fixed ? 200 : 404;
    res.end(fixed ? 'Fixed' : 'Missing');
  });
  const cli = join(SCRIPT_DIR, '..', '..', 'cli', 'shipguard.mjs');
  const invoke = args => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: root, stdio: 'pipe' });
    const log = createProcessLog(child);
    child.on('error', reject);
    child.on('close', code => resolve({ code, log: log.tail() }));
  });
  const run = flags => invoke(['run', '--profile=links', ...flags]);
  const read = name => readFileSync(join(results, name), 'utf8');
  const rebuild = () => {
    const rebuilt = spawnSync(process.execPath, ['build-review.mjs'], { cwd: visual, encoding: 'utf8' });
    assert(rebuilt.status === 0, `review rebuild failed: ${rebuilt.stderr}`);
    return JSON.parse(read('findings.json')).findings.find(f => f.source === 'crawler');
  };
  let passed = false;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    writeFileSync(join(visual, '_config.yaml'), `base_url: http://127.0.0.1:${server.address().port}\nprofiles:\n  links:\n    checks: [local-assets]\n`);
    const standalone = await invoke(['crawl']);
    assert(standalone.code === 1, `standalone crawl: expected product findings, got ${standalone.code}: ${standalone.log}`);
    const standaloneCrawl = read('crawl-results.json');
    assert(!existsSync(join(results, 'run.json')), 'standalone crawl unexpectedly created a run');
    const standaloneFinding = rebuild();
    assert(standaloneFinding.title === 'Missing local resource (a)' && standaloneFinding.origin.historical === false
      && standaloneFinding.origin.timestamp === JSON.parse(standaloneCrawl).timestamp,
      'standalone crawl without run.json was mislabeled as historical');
    assert(!existsSync(join(results, 'run.json')) && read('crawl-results.json') === standaloneCrawl,
      'standalone review rebuild changed the source crawl or created a run');

    const a = await run([]);
    assert(a.code === 1, `crawl A: expected product findings, got ${a.code}: ${a.log}`);
    const crawlA = read('crawl-results.json');
    const source = JSON.parse(crawlA);
    const findingA = JSON.parse(read('findings.json')).findings.find(f => f.source === 'crawler');
    assert(source.broken.length === 1 && source.broken[0].status === 404, 'crawl A: broken link was not measured');
    assert(findingA.title === 'Missing local resource (a)' && findingA.origin.timestamp === source.timestamp
      && findingA.origin.historical === false, 'crawl A: current evidence was mislabeled');

    fixed = true;
    const requestsBeforeB = linkRequests;
    const b = await run(['--no-crawl']);
    assert(b.code === 3, `crawl B: empty run result changed, got ${b.code}: ${b.log}`);
    const runB = read('run.json');
    assert(JSON.parse(runB).lanes.crawl.status === 'skipped' && JSON.parse(runB).exit_code === b.code,
      'crawl B: skipped lane or run outcome changed');
    assert(linkRequests === requestsBeforeB && read('crawl-results.json') === crawlA,
      'crawl B: skipped crawl made requests or changed the retained artifact');
    const findingB = JSON.parse(read('findings.json')).findings.find(f => f.source === 'crawler');
    assert(findingB.origin.historical === true && findingB.origin.timestamp === source.timestamp
      && findingB.title === `Historical crawl (${source.timestamp}): ${findingA.title}`,
      'crawl B: retained crawl was not explicitly dated and historical');
    const { title: titleA, origin: originA, ...restA } = findingA;
    const { title: titleB, origin: originB, ...restB } = findingB;
    assert(JSON.stringify(restB) === JSON.stringify(restA), 'crawl B: historical evidence changed beyond attribution');

    // A standalone review rebuild must also preserve the producer documents.
    rebuild();
    assert(read('run.json') === runB && read('crawl-results.json') === crawlA,
      'review rebuild changed the source crawl or the current run');
    assert(read('review.html').includes(findingB.title), 'historical attribution did not reach the review page');

    fixed = false;
    const fresh = await invoke(['crawl']);
    assert(fresh.code === 1, `fresh crawl: expected product findings, got ${fresh.code}: ${fresh.log}`);
    const freshCrawl = read('crawl-results.json');
    const freshSource = JSON.parse(freshCrawl);
    assert(Date.parse(freshSource.timestamp) > Date.parse(JSON.parse(runB).timestamp), 'fresh crawl did not postdate run B');
    const freshFinding = rebuild();
    assert(freshFinding.title === findingA.title && freshFinding.origin.historical === false
      && freshFinding.origin.timestamp === freshSource.timestamp,
      'fresh crawl newer than the --no-crawl run was mislabeled as historical');
    const { title: freshTitle, origin: freshOrigin, ...freshRest } = freshFinding;
    assert(JSON.stringify(freshRest) === JSON.stringify(restA), 'fresh crawl evidence changed beyond attribution');
    assert(read('run.json') === runB && read('crawl-results.json') === freshCrawl,
      'fresh review rebuild changed the source crawl or the skipped run');
    passed = true;
    console.log('crawl history regressions passed: no run, A then B --no-crawl, newer standalone crawl; artifacts and exits preserved');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`crawl history fixture kept: ${root}`);
  }
}

async function main() {
  const options = parseArgs();
  if (options.ipv6Only) return checkScopedIpv6Authorities();
  await checkPidRegressions();
  if (options.pidOnly) return;
  await checkScopedIpv6Authorities();
  let root = null;
  let port = null;
  let server = null;
  let log = null;
  let passed = false;
  try {
    checkEvidenceLinks();
    checkYamlRegressions();
    checkManifestDiscovery();
    checkLastRunBanner();
    checkAuditRegressions();
    await checkCrawlHistory();
    root = createFixture();
    const producerDoc = JSON.parse(readFileSync(join(root, '_results', 'visual-results.json'), 'utf8'));
    const auditBefore = readFileSync(join(root, '_results', 'audit-results.json'), 'utf8');
    const firstBuild = spawnSync(process.execPath, ['build-review.mjs'], { cwd: root, encoding: 'utf8' });
    assert(firstBuild.status === 0, `build-review.mjs exited ${firstBuild.status}: ${firstBuild.stderr}`);
    assert(existsSync(join(root, '_results', 'review.html')), 'review.html was not generated');
    assert(existsSync(join(root, '_results', 'visual-results.json')), 'visual-results.json was not generated');
    const rebuiltVisualResults = JSON.parse(readFileSync(join(root, '_results', 'visual-results.json'), 'utf8'));
    assert(rebuiltVisualResults.run_id === 'visual-smoke-20260629-133000', 'visual-results run_id was not preserved');
    assert(rebuiltVisualResults.scope?.type === 'from-audit', 'visual-results scope was not preserved');
    assert(rebuiltVisualResults.scope?.full_suite_total === 99, 'visual-results full_suite_total was not preserved');
    assert(rebuiltVisualResults.scope?.uncovered_routes?.[0]?.reason === 'no_visual_manifest', 'visual-results uncovered routes were not preserved');
    assert(existsSync(join(root, '_results', 'persona-reports', 'demo', 'index.html')), 'persona report was not generated');

    // ── The dashboard is a rendering layer: it adds, it does not destroy ──
    // Everything below describes what the producer wrote and what must still be
    // there once the page a human reads has been built on top of it.
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const testById = (doc, id) => (doc.tests || []).find(t => t && t.id === id);
    assert(rebuiltVisualResults.tests.length === producerDoc.tests.length,
      `producer results were dropped: ${producerDoc.tests.length} in, ${rebuiltVisualResults.tests.length} out`);
    assert(testById(rebuiltVisualResults, 'pages/broken'),
      'a producer result whose manifest is no longer on disk was deleted');
    const broken = testById(rebuiltVisualResults, 'pages/broken');
    assert(broken.failure_reason === 'assert_text: not found',
      `producer failure_reason was dropped (got ${JSON.stringify(broken.failure_reason)})`);
    for (const field of ['screenshot_error', 'console_capture_error', 'manifest_error']) {
      assert(eq(broken[field], testById(producerDoc, 'pages/broken')[field]),
        `additive producer field ${field} was dropped`);
    }
    assert(eq(broken.browser_errors, testById(producerDoc, 'pages/broken').browser_errors),
      'browser_errors was not preserved');
    const home = testById(rebuiltVisualResults, 'pages/root-index');
    assert(Array.isArray(home.browser_errors) && home.browser_errors.length === 0,
      'an observed-empty browser_errors was dropped, turning "no errors seen" into "nothing said"');
    assert(home.llm_steps_pending === 0, 'llm_steps_pending: 0 was dropped');
    assert(home.manifest === 'visual-tests/pages/root-index.yaml',
      `the producer's manifest path was rewritten (got ${JSON.stringify(home.manifest)})`);
    assert(home.url === '/', `the producer's recorded url was rewritten (got ${JSON.stringify(home.url)})`);
    // summary and scope describe the same run: recomputing one and preserving
    // the other made them contradict each other.
    assert(eq(rebuiltVisualResults.summary, producerDoc.summary),
      `summary was recomputed instead of preserved (got ${JSON.stringify(rebuiltVisualResults.summary)})`);
    assert(eq(rebuiltVisualResults.scope, producerDoc.scope), 'scope was rewritten instead of preserved');
    assert(rebuiltVisualResults.generated_at, 'generated_at (the one additive field) is missing');

    // ── An unknown status word is a contract fault, not selector drift ──
    const quarantined = testById(rebuiltVisualResults, 'pages/quarantined');
    assert(quarantined.status === 'QUARANTINED',
      `an unknown status was coerced instead of preserved (got ${JSON.stringify(quarantined.status)})`);
    assert(/WARN: status "QUARANTINED"/.test(firstBuild.stderr),
      `the unknown status was accepted silently (stderr: ${JSON.stringify(firstBuild.stderr)})`);
    assert(!/"status": "STALE"/.test(JSON.stringify(quarantined)), 'unknown status was filed as STALE');
    const firstHtml = readFileSync(join(root, '_results', 'review.html'), 'utf8');
    assert(/"name":\s*"Quarantined"[\s\S]{0,600}"status":\s*"ERROR"/.test(firstHtml),
      'the unknown-status test is not rendered in a bucket a human will look at');
    // The producer's measured reason must reach the page, not only the file.
    assert(firstHtml.includes('assert_text: not found') || firstHtml.includes('held for triage'),
      'no producer failure_reason reached review.html');

    // ── Unified findings (evidence-first) ──
    assert(existsSync(join(root, '_results', 'findings.json')), 'findings.json was not generated');
    const findings = JSON.parse(readFileSync(join(root, '_results', 'findings.json'), 'utf8'));
    assert(findings.schema_version === '1.0', 'findings: schema_version missing');
    assert(findings.findings.length === 8, `findings: expected 8, got ${findings.findings.length}`);
    assert(findings.findings[0].id === 'SG-001' && findings.findings[0].severity === 'critical', 'findings: not severity-sorted with SG ids');
    const f = findings.findings;
    assert(f.some(x => x.source === 'audit' && x.evidence === 'reasoned' && x.file === 'app.py'), 'findings: audit -> reasoned');
    const auditFinding = f.find(x => x.source === 'audit');
    assert(auditFinding.verification_score === 90 && auditFinding.verified === true,
      'findings: audit review score and assessment were dropped');
    assert(eq(auditFinding.verification_protocol, { status: 'parsed', reason: null, semantic_verification: 'not_verified' }),
      'findings: verification scope was dropped or private response metadata leaked');
    for (const secret of ['PRIVATE VERIFIER RESPONSE', 'private-digest', 'PRIVATE FIXED VERIFIER RESPONSE', 'private-fixed-digest', 'PRIVATE NR VERIFIER RESPONSE', 'private-nr-digest']) {
      assert(!JSON.stringify(findings).includes(secret) && !firstHtml.includes(secret),
        `findings: private verifier response (${secret}) was projected into the public report`);
    }
    assert(readFileSync(join(root, '_results', 'audit-results.json'), 'utf8') === auditBefore,
      'dashboard changed the canonical audit producer document');
    assert(f.some(x => x.source === 'process' && x.evidence === 'measured'), 'findings: process w/ measured action -> measured');
    assert(f.some(x => x.source === 'logic' && x.evidence === 'reasoned' && x.file === 'worker.py'), 'findings: logic -> reasoned');
    assert(f.some(x => x.source === 'browser' && x.evidence === 'measured' && x.title.includes('FAIL')), 'findings: visual FAIL -> measured');
    assert(f.some(x => x.source === 'browser' && x.title === 'Browser console error'), 'findings: browser_errors surfaced');
    assert(f.some(x => x.source === 'crawler' && x.evidence === 'measured' && x.severity === 'high'), 'findings: crawler -> measured/high');
    assert(f.some(x => x.source === 'human' && x.evidence === 'manual'), 'findings: annotation -> manual');
    assert(findings.summary.by_evidence.measured >= 4, 'findings: evidence tally wrong');

    const builtHtml = readFileSync(join(root, '_results', 'review.html'), 'utf8');
    assert(!builtHtml.includes('__PLACEHOLDER_FINDINGS_DATA__'), 'template: findings placeholder not replaced');
    assert(!builtHtml.includes('__PLACEHOLDER_LOGIC_DATA__'), 'template: logic placeholder not replaced');
    assert(!builtHtml.includes('__PLACEHOLDER_RUN_DATA__'), 'template: run placeholder not replaced');
    assert(builtHtml.includes('"laneAvailability"'), 'data: laneAvailability not injected');
    assert(builtHtml.includes('id="main-tab-findings"'), 'template: Findings tab button missing');
    assert(builtHtml.includes('id="main-tab-logic"'), 'template: Logic tab button missing');
    assert(builtHtml.includes('renderLogicTab'), 'template: logic renderer missing');
    // The dashboard must expose in-flight orchestration honestly: planned or
    // running lanes are not green execution receipts.
    {
      const nodes = new Map([['lane-chips', { children: [], appendChild(child) { this.children.push(child); } }]]);
      const document = {
        createElement() { return { className: '', textContent: '' }; },
        getElementById(id) { return nodes.get(id) || null; },
      };
      const start = builtHtml.indexOf('function laneReason(');
      const end = builtHtml.indexOf('function renderFindingsTab(', start);
      assert(start >= 0 && end > start, 'lane renderer boundaries missing');
      runInNewContext(builtHtml.slice(start, end) + '\nrenderLaneChips();', {
        document,
        __RUN_DATA__: { lanes: {
          audit: { status: 'running', reason: 'Phase 1 active' },
          process: { status: 'pending', reason: 'awaiting Phase 2' },
        } },
      });
      const chips = nodes.get('lane-chips').children;
      assert(chips.length === 2, 'lane chips: expected running and pending states');
      assert(chips[0].className === 'lane-chip running', 'running lane was not rendered distinctly');
      assert(chips[1].className === 'lane-chip pending', 'pending lane was not rendered distinctly');
      assert(chips.every(chip => !chip.className.includes(' ran')), 'transitional lane rendered as ran');
    }
    // Execute the installed renderer, not a reimplementation or an embedded-text check.
    // Minimal DOM seam proves row construction; browser visibility is checked separately.
    const nodes = new Map();
    const htmlIds = new Set([...builtHtml.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
    function element() {
      return { children: [], style: {}, className: '', classList: { add() {} },
        _text: '', set textContent(value) { this._text = String(value); this.children = []; },
        get textContent() { return this._text + this.children.map(x => x.textContent).join(''); },
        appendChild(child) { this.children.push(child); } };
    }
    const document = {
      createElement: element,
      getElementById(id) { if (!htmlIds.has(id)) return null; if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    };
    // Exercise the actual audit row renderer and the unified Findings consumer.
    const auditStart = builtHtml.indexOf('function auditVerificationInfo(');
    const auditEnd = builtHtml.indexOf('// ── Auto-load on page open:', auditStart);
    assert(auditStart >= 0 && auditEnd > auditStart, 'audit verification renderer boundaries missing');
    const auditContext = { document };
    runInNewContext(builtHtml.slice(auditStart, auditEnd), auditContext);
    const cases = [
      [{ verification_score: 90, verified: true }, 'Review 90/100', 'Static review assessment'],
      [{ verification_score: 55, verified: 'uncertain' }, 'Review 55/100', 'severity downgrade'],
      [{ verification_score: 12, verified: false }, 'Review 12/100', 'unverified'],
      [{ verification_score: null, verification_protocol: { status: 'unavailable', reason: 'finding_id_mismatch' } },
        'Unavailable', 'another finding'],
      [{ verification_score: null, verification_protocol: { status: 'unavailable', reason: 'reply_not_text' } },
        'Unavailable', 'No text response'],
      [{ verification_score: null }, 'Not verified', 'Reason not recorded'],
      [{}, 'Not verified', 'Reason not recorded'],
      [{ verification_score: null, verification_protocol: { status: 'unavailable', reason: '<script>not markup</script>' } },
        'Unavailable', '<script>not markup</script>'],
      [{ verification_score: null, verification_protocol: { status: 'unavailable', reason: 'constructor' } },
        'Unavailable', 'constructor'],
    ];
    for (const [verification, label, detail] of cases) {
      const bug = { id: 'r1-z01-001', severity: 'high', category: 'security', title: 'Sample', ...verification };
      const before = JSON.stringify(bug);
      const row = auditContext.makeBugRow(bug);
      const cell = row.children[7];
      assert(cell.textContent === label, `audit verification label: expected ${label}, got ${cell.textContent}`);
      assert(cell.title.includes(detail), `audit verification detail missing: ${detail}`);
      assert(!cell.title.includes('Confirmed'), 'model assessment was called confirmed');
      assert(JSON.stringify(bug) === before, 'audit renderer changed the source assessment');
    }
    const findingsStart = builtHtml.indexOf('function renderFindingsTab(');
    const findingsEnd = builtHtml.indexOf('// backward-compat alias', findingsStart);
    runInNewContext(builtHtml.slice(findingsStart, findingsEnd) + '\nrenderFindingsTab();', {
      document, __FINDINGS_DATA__: findings, __RUN_DATA__: null,
      auditVerificationInfo: auditContext.auditVerificationInfo,
    });
    const auditRow = nodes.get('findings-tbody').children.find(row => row.children[3].textContent === 'audit');
    assert(auditRow.children[2].textContent === 'reasoned · Review 90/100',
      'Findings tab did not preserve reasoned evidence and the static review assessment');
    assert(auditRow.children[2].title.includes('not an observed result'),
      'Findings tab did not explain the review scope');
    {
      const audit = JSON.parse(auditBefore);
      audit.bugs = cases.map(([verification], i) => ({
        id: `r1-z01-${String(i + 1).padStart(3, '0')}`, severity: 'high', category: 'security',
        file: 'app.py', line: i + 1, title: `Verification case ${i + 1}`, ...verification,
      }));
      writeJson(join(root, '_results', 'audit-results.json'), audit);
      const original = readFileSync(join(root, '_results', 'audit-results.json'), 'utf8');
      execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
      const projected = JSON.parse(readFileSync(join(root, '_results', 'findings.json'), 'utf8')).findings.filter(x => x.source === 'audit');
      assert(projected.length === audit.bugs.length, 'verification projection changed finding selection');
      for (const item of projected) {
        const input = audit.bugs.find(x => x.id === item.origin.id);
        assert(input && item.severity === input.severity && item.evidence === 'reasoned',
          'verification projection changed origin, severity or evidence type');
        assert(item.verification_score === (input.verification_score ?? null) && item.verified === (input.verified ?? null),
          'verification projection changed the original assessment');
        for (const field of ['status', 'reason', 'semantic_verification']) {
          assert((item.verification_protocol?.[field] ?? null) === (input.verification_protocol?.[field] ?? null),
            `verification projection lost ${field}`);
        }
        if (!input.verification_protocol) assert(item.verification_protocol === null,
          'verification projection invented a protocol for a legacy finding');
      }
      assert(readFileSync(join(root, '_results', 'audit-results.json'), 'utf8') === original,
        'verification projection mutated the canonical audit input');
      writeFileSync(join(root, '_results', 'audit-results.json'), auditBefore);
    }
    const start = builtHtml.indexOf('function logicEntries(');
    const end = builtHtml.indexOf('function procAsText(', start);
    assert(start >= 0 && end > start, 'logic renderer boundaries missing');
    const data = JSON.parse(readFileSync(join(root, '_results', 'logic-results.json'), 'utf8'));
    runInNewContext(builtHtml.slice(start, end) + '\nrenderLogicTab();', {
      document, __LOGIC_DATA__: data, laneReason: () => '', procSeverityCell: value => {
        const cell = element(); cell.textContent = value; return cell;
      },
    });
    const rows = nodes.get('logic-concerns-tbody').children;
    assert(rows.length === 3, 'logic concerns: expected three rendered rows');
    ['contract_conflicts', 'questions', 'uncovered'].forEach((key, index) => {
      assert(rows[index].children[0].textContent === key.replace(/_/g, '-'), `logic concerns: ${key} type missing`);
      assert(rows[index].children[2].textContent === data[key][0].description, `logic concerns: ${key} description missing`);
      assert(rows[index].children[3].textContent === (data[key][0].source || data[key][0].file), `logic concerns: ${key} source missing`);
    });
    assert(nodes.get('logic-concerns-section').style.display === 'block', 'logic concerns section hidden');

    const preReview = { schema_version: '1.0', request: 'Reuse existing interface', status: 'partial',
      candidates: [{ reference: 'worker.py', decision: 'undetermined', justification: 'Consumer not traced' }],
      interfaces: [], usages: [], contract_conflicts: [], questions: [], uncovered: [{ description: 'Missing consumer evidence' }], search_scope: [{ roots: ['plugins/shipguard'], query: 'worker', exclusions: [] }], context: { selected_references: [], transmission: "not observable" } };
    writeJson(join(root, '_results', 'prereview-results.json'), preReview);
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    const preHtml = readFileSync(join(root, '_results', 'review.html'), 'utf8');
    const preStart = preHtml.indexOf('function renderPreReviewTab(');
    const preEnd = preHtml.indexOf('function logicEntries(', preStart);
    runInNewContext(preHtml.slice(preStart, preEnd) + '\nrenderPreReviewTab();', { document, __PREREVIEW_DATA__: preReview });
    assert(nodes.get('prereview-summary').textContent.startsWith('partial'), 'partial review appears completed');
    assert(nodes.get('prereview-tbody').children.length === 3, 'pre-review candidates/uncovered/search scope not rendered');
    assert(!preHtml.includes('__PLACEHOLDER_PREREVIEW_DATA__'), 'pre-review data not embedded');
    writeJson(join(root, '_results', 'prereview-results.json'), { ...preReview, status: 'completed' });
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    assert(readFileSync(join(root, '_results', 'review.html'), 'utf8').includes('"status":"partial"'), 'undetermined completion not downgraded');
    writeJson(join(root, '_results', 'prereview-results.json'), { ...preReview, questions: [{}] });
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    assert(readFileSync(join(root, '_results', 'review.html'), 'utf8').includes('Pre-review result could not be read'), 'malformed concern accepted');
    writeFileSync(join(root, '_results', 'prereview-results.json'), '{invalid');
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    assert(readFileSync(join(root, '_results', 'review.html'), 'utf8').includes('Pre-review result could not be read'), 'invalid pre-review not reported');
    assert(f.some(x => x.kind === 'contract-conflict' && x.status === 'unresolved' && x.title.includes('cents')), 'unresolved conflict missing from Findings');
    assert(f.some(x => x.kind === 'contract-conflict' && x.file === 'client.py' && x.detail.includes('docs/currency.md') && x.detail.includes('client.py')), 'conflict sources lost in Findings');

    assert(builtHtml.includes('renderFindingsTab'), 'template: findings renderer missing');
    assert(builtHtml.includes('DEFAULT_TAB_ORDER'), 'template: dynamic default tab logic missing');
    assert(builtHtml.includes('id="lane-chips"'), 'template: lane chips container missing');

    // ── Config v2 parse safety: app+profiles blocks must not break the builder ──
    writeFileSync(join(root, '_config.yaml'), [
      'version: 2',
      'base_url: http://127.0.0.1:8001',
      'credentials:',
      '  username: "u"',
      '  password: "p"',
      'app:',
      '  type: static-site',
      '  root: docs',
      '  start: "python3 -m http.server {port} --bind 127.0.0.1"',
      '  healthcheck: "/index.html"',
      'profiles:',
      '  site-accessible:',
      '    scope: "site-accessible"',
      '    checks:',
      '      - page-load',
      '      - local-assets',
      '',
    ].join('\n'), 'utf8');
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    assert(existsSync(join(root, '_results', 'review.html')), 'config v2: builder failed on app+profiles blocks');

    // ── A scoped run: summary.total and scope.selected_total count the same
    // thing, so the build must not move one of them. It used to recompute the
    // summary over every manifest on disk and leave the scope alone. ──
    const scopedDoc = {
      schema_version: '1.0',
      run_id: 'visual-scoped-1',
      timestamp: '2026-06-29T13:30:00Z',
      base_url: 'http://127.0.0.1:8001',
      scope: { type: 'scope', value: 'pages/root-index', selected_total: 1, full_suite_total: 2 },
      summary: { total: 1, pass: 1, fail: 0, error: 0, stale: 0, skipped: 0, duration_ms: 5 },
      tests: [{ id: 'pages/root-index', manifest: 'visual-tests/pages/root-index.yaml', name: 'Home', url: '/', status: 'PASS', duration_ms: 5, screenshot: null, failure_reason: null }],
    };
    writeJson(join(root, '_results', 'visual-results.json'), scopedDoc);
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    const scoped = JSON.parse(readFileSync(join(root, '_results', 'visual-results.json'), 'utf8'));
    assert(scoped.summary.total === scoped.scope.selected_total,
      `scoped run: summary.total ${scoped.summary.total} contradicts scope.selected_total ${scoped.scope.selected_total}`);
    assert(scoped.tests.length === 1,
      `scoped run: ${scoped.tests.length} tests written for a 1-test run — manifests that never ran were invented into it`);
    assert(scoped.summary.stale === 0, 'scoped run: unrun manifests were counted as STALE results of this run');

    // Observed selector drift belongs in Findings; inventory-only STALE does not.
    // Declaration failures and tool failures must not claim browser evidence.
    const visualFindingsDoc = {
      ...scopedDoc,
      tests: [
        { id: 'pages/stale-zero', status: 'STALE', duration_ms: 0, failure_reason: null },
        { id: 'pages/stale-legacy', status: 'STALE', failure_reason: 'Element not found: #submit' },
        { id: 'pages/unrun', status: 'STALE', duration_ms: null, failure_reason: null, screenshot: 'screenshots/root-index.png' },
        { id: 'pages/pending', status: 'SKIPPED', failure_reason: 'agent steps pending' },
        { id: 'pages/invalid', status: 'ERROR', duration_ms: 0, failure_reason: 'a different general failure', manifest_error: 'unknown action "clik"',
          browser_errors: [{ level: 'error', text: 'An independently captured console error' }] },
        { id: 'pages/tooling', status: 'ERROR', duration_ms: 1, failure_reason: 'open: browser process exited' },
      ],
      summary: { total: 6, pass: 0, fail: 0, error: 2, stale: 3, skipped: 1, duration_ms: 1 },
    };
    writeJson(join(root, '_results', 'visual-results.json'), visualFindingsDoc);
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    const visualFindings = JSON.parse(readFileSync(join(root, '_results', 'findings.json'), 'utf8'));
    const visualRows = visualFindings.findings.filter(f => f.origin.lane === 'visual');
    for (const id of ['pages/stale-zero', 'pages/stale-legacy']) {
      assert(visualRows.some(f => f.origin.id === id && f.source === 'browser' && f.evidence === 'measured' && f.title.endsWith(': STALE')),
        `findings: observed STALE ${id} was lost`);
    }
    assert(!visualRows.some(f => ['pages/unrun', 'pages/pending'].includes(f.origin.id)),
      'findings: a never-executed manifest was promoted to an observed defect');
    assert(visualRows.some(f => f.origin.id === 'pages/invalid' && f.source === 'declaration' && f.evidence === 'reasoned' && f.detail === 'unknown action "clik"'),
      'findings: manifest validation was presented as measured browser evidence');
    assert(visualRows.some(f => f.origin.id === 'pages/tooling' && f.source === 'tooling' && f.detail === 'open: browser process exited'),
      'findings: tooling failure was presented as a browser finding');
    assert(visualRows.some(f => f.origin.id === 'pages/invalid' && f.source === 'browser' && f.evidence === 'measured' && f.title === 'Browser console error'),
      'findings: an independent console observation was lost alongside a declaration error');
    assert(visualRows.length === 5 && visualFindings.summary.by_source.declaration === 1 && visualFindings.summary.by_source.tooling === 1,
      'findings: visual projection count or source tallies are wrong');
    const visualAfterProjection = JSON.parse(readFileSync(join(root, '_results', 'visual-results.json'), 'utf8'));
    assert(eq(visualAfterProjection, { ...visualFindingsDoc, generated_at: visualAfterProjection.generated_at }),
      'findings: visual producer document was changed beyond the existing generated_at enrichment');

    // ── An unparseable producer document is the only evidence of its own
    // fault. Report it, do not overwrite it. ──
    writeFileSync(join(root, '_results', 'visual-results.json'), '{ this is not json', 'utf8');
    const onInvalid = spawnSync(process.execPath, ['build-review.mjs'], { cwd: root, encoding: 'utf8' });
    assert(onInvalid.status === 0, 'builder did not survive an invalid visual-results.json');
    assert(readFileSync(join(root, '_results', 'visual-results.json'), 'utf8') === '{ this is not json',
      'an unparseable visual-results.json was overwritten — the evidence of the fault is gone');
    assert(/left untouched/.test(onInvalid.stderr), 'the untouched file was not reported');
    assert(existsSync(join(root, '_results', 'review.html')), 'review.html was not built from the fallback');

    // ── Bootstrap (anti-over-correction): with no producer document at all,
    // the build is the producer of last resort and must still write one. ──
    rmSync(join(root, '_results', 'visual-results.json'));
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    assert(existsSync(join(root, '_results', 'visual-results.json')),
      'bootstrap: no canonical contract was written for a suite that has never run');
    const bootstrapped = JSON.parse(readFileSync(join(root, '_results', 'visual-results.json'), 'utf8'));
    assert(bootstrapped.tests.length === 2 && bootstrapped.tests.every(t => t.status === 'STALE'),
      'bootstrap: manifests on disk were not written as STALE');
    assert(bootstrapped.summary.total === 2 && bootstrapped.summary.stale === 2, 'bootstrap: summary not derived');
    // A second build now sees the synthesized contract as input; it must still
    // distinguish inventory placeholders from results of an actual execution.
    execFileSync(process.execPath, ['build-review.mjs'], { cwd: root, stdio: 'pipe' });
    const bootstrapFindings = JSON.parse(readFileSync(join(root, '_results', 'findings.json'), 'utf8'));
    assert(!bootstrapFindings.findings.some(f => f.origin.lane === 'visual'),
      'bootstrap: rebuilding a never-run suite invented measured STALE findings');

    port = options.port || DEFAULT_PORT_BASE + Math.floor(Math.random() * 10000);
    console.error(`review smoke test: fixture=${root} port=${port}`);
    server = spawn(process.execPath, ['build-review.mjs', '--serve', `--port=${port}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    log = createProcessLog(server);
    await waitForServer(port);
    const review = await request(port, 'GET', '/review.html');
    assert(review.status === 200, 'review.html was not served');
    assert(review.body.includes('recorded-login.yaml'), 'recorded manifest was not embedded in review.html');
    assert((await request(port, 'GET', '/audit-results.json')).status === 200, 'audit-results.json was not served');
    assert((await request(port, 'GET', '/logic-results.json')).status === 200, 'logic-results.json was not served');
    assert((await request(port, 'GET', '/visual-results.json')).status === 200, 'visual-results.json was not served');
    assert((await request(port, 'GET', '/persona-reports/demo/index.html')).status === 200, 'persona report was not served');

    const oldToken = await checkRequestBoundary(port, root);
    const save = await request(port, 'POST', '/save-manifest', { action: 'validate-and-fix', tests: [] });
    assert(save.status === 200, 'POST /save-manifest failed');
    assert(existsSync(join(root, '_results', 'fix-manifest.json')), 'fix-manifest.json was not written');

    assert((await request(port, 'GET', '/..%2Fsecret.txt')).status === 403, 'encoded path traversal was not rejected');
    const stopped = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await stopped;
    server = spawn(process.execPath, ['build-review.mjs', '--serve', `--port=${port}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    log = createProcessLog(server);
    await waitForServer(port);
    assert(JSON.parse((await request(port, 'GET', '/api/session')).body).token !== oldToken, 'session proof survived restart');
    const manifestBefore = readFileSync(join(root, '_results', 'fix-manifest.json'), 'utf8');
    assert((await request(port, 'POST', '/save-manifest', { action: 'validate-and-fix', tests: [{ test: 'stale-session' }] },
      { 'X-ShipGuard-Session': oldToken }, false)).status === 403, 'previous session proof accepted');
    assert(readFileSync(join(root, '_results', 'fix-manifest.json'), 'utf8') === manifestBefore, 'stale session changed manifest');
    assert((await request(port, 'POST', '/save-manifest', { action: 'validate-and-fix', tests: [] },
      { Origin: `http://localhost:${port}` })).status === 200, 'fresh trusted session cannot write');
    await checkStaticConfinement(port, root);
    checkStaticOpenRaces();
    passed = true;
    console.log('review smoke test passed');
    if (options.debug) console.error(log.tail());
  } catch (error) {
    throw new Error(formatFailure(error, root, port, log));
  } finally {
    if (server) server.kill('SIGTERM');
    if (root && passed && !options.keepTmp && !options.debug) {
      rmSync(root, { recursive: true, force: true });
    } else if (root) {
      console.error(`review smoke test fixture kept: ${root}`);
    }
  }
}

main().catch(error => {
  console.error(`review smoke test failed: ${error.message}`);
  process.exit(1);
});
