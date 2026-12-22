#!/usr/bin/env node
/**
 * build-review.mjs — Generate a self-contained HTML review page
 * from Visual test manifests, report, and screenshots.
 *
 * Usage: node visual-tests/build-review.mjs
 * Output: visual-tests/_results/review.html
 *
 * Security note: All data is generated at build time from trusted local
 * YAML files and report.md. The HTML is a static artifact with no user
 * input at runtime. Data is escaped once at the serialization boundary
 * (embedJson) when inlined into the template; the template renders
 * dynamic strings via textContent only.
 */

import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, mkdirSync, unlinkSync } from 'fs';
import { join, relative, basename, dirname, resolve, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';

// Minimal YAML parser — handles flat keys, arrays, nested objects used in test manifests.
// No external dependency needed.
function yamlParse(text, source = 'YAML input') {
  const result = {};
  let currentKey = null;
  let currentArray = null;
  let currentObj = null;
  let inArray = false;   // true when current top-level key holds an array

  let lineNumber = 0;
  function unsupported(form) {
    const error = new Error(`Unsupported YAML ${form} in ${source} at line ${lineNumber}`);
    error.code = 'UNSUPPORTED_YAML';
    throw error;
  }
  function scalar(raw) {
    const value = raw.trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      // As in the CLI reader, identify quotes before any scalar conversion.
      // Quoted whitespace and # belong to the string, not YAML syntax.
      let end = 1;
      for (; end < value.length; end++) {
        if (quote === '"' && value[end] === '\\') { end++; continue; }
        if (value[end] !== quote) continue;
        if (quote === "'" && value[end + 1] === "'") { end++; continue; }
        break;
      }
      const tail = value.slice(end + 1);
      if (end >= value.length || !/^(?:\s*|\s+#.*)$/.test(tail)) unsupported('quoted scalar');
      let decoded;
      if (quote === "'") decoded = value.slice(1, end).replace(/''/g, "'");
      else {
        try { decoded = JSON.parse(value.slice(0, end + 1)); }
        catch { unsupported('quoted escape'); }
      }
      return { value: decoded, quoted: true };
    }
    // These forms cannot be represented by this inline-only subset. Refuse
    // before any output is written, including inside steps or nested maps.
    if (/^[|>](?:[1-9][+-]?|[+-][1-9]?)?(?:\s+#.*)?$/.test(value)) unsupported('block scalar');
    if (/^[&*]/.test(value)) unsupported('anchor or alias');
    if (value.startsWith('!')) unsupported('tag');
    return { value, quoted: false };
  }

  for (const rawLine of text.split('\n')) {
    lineNumber++;
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;

    // Top-level key: value
    const kvMatch = line.match(/^([a-z_][a-z0-9_-]*):\s*(.*)$/i);
    if (kvMatch && !line.startsWith(' ') && !line.startsWith('\t')) {
      inArray = false;
      currentArray = null;
      currentObj = null;
      const [, key, rawVal] = kvMatch;
      const { value: val, quoted } = scalar(rawVal);
      if (quoted) { result[key] = val; currentKey = key; continue; }

      if (key === 'tags' && val.startsWith('[')) {
        result[key] = val.slice(1, -1).split(',').map(s => scalar(s).value);
        currentKey = key;
        continue;
      }
      if (val === '') {
        // Empty value — could be an array or a nested object; decide on next line
        currentKey = key;
        result[key] = null; // placeholder; will be set to [] or {} on first child line
        continue;
      }
      if (val === 'true') { result[key] = true; currentKey = key; continue; }
      if (val === 'false') { result[key] = false; currentKey = key; continue; }
      // Without this, `base_url: null` became the 4-character string "null",
      // which is truthy: `config.base_url || DEFAULT` then kept it and every
      // test URL rendered as `null/login`. shipguard.mjs's own parser has
      // always mapped null/~ to null, so two parsers read one config and
      // disagreed about it.
      if (val === 'null' || val === '~') { result[key] = null; currentKey = key; continue; }
      if (/^-?\d+(\.\d+)?$/.test(val)) { result[key] = parseFloat(val); currentKey = key; continue; }
      result[key] = val;
      currentKey = key;
      continue;
    }

    // Indented line under currentKey
    if (currentKey !== null) {
      // Array item: line starts with optional whitespace + "- "
      const arrayItemMatch = line.match(/^(\s+)-\s+(.*)/);
      if (arrayItemMatch) {
        // First array item — promote placeholder to array if needed
        if (!Array.isArray(result[currentKey])) {
          result[currentKey] = [];
          inArray = true;
          currentArray = result[currentKey];
        }
        const rest = arrayItemMatch[2];
        // Check if item leads with a key (e.g. "- action: foo" or "- test: bar")
        const leadKeyMatch = rest.match(/^([a-z_][a-z0-9_-]*):\s*(.*)/i);
        if (leadKeyMatch) {
          const { value: propVal, quoted } = scalar(leadKeyMatch[2]);
          currentObj = {};
          currentObj[leadKeyMatch[1]] = quoted ? propVal : propVal === '' ? null
            : propVal === 'true' ? true
            : propVal === 'false' ? false
            : /^-?\d+(\.\d+)?$/.test(propVal) ? parseFloat(propVal)
            : propVal;
          currentArray.push(currentObj);
        } else {
          // Plain scalar array item (e.g. "- foo")
          const scalarVal = scalar(rest).value;
          currentArray.push(scalarVal);
          currentObj = null;
        }
        continue;
      }

      // Property of current array object
      if (inArray && currentObj && typeof currentObj === 'object') {
        const propMatch = line.match(/^\s+([a-z_][a-z0-9_-]*):\s*(.+)/i);
        if (propMatch) {
          const { value: val, quoted } = scalar(propMatch[2]);
          if (quoted) currentObj[propMatch[1]] = val;
          else if (val === 'true') currentObj[propMatch[1]] = true;
          else if (val === 'false') currentObj[propMatch[1]] = false;
          else if (/^-?\d+(\.\d+)?$/.test(val)) currentObj[propMatch[1]] = parseFloat(val);
          else currentObj[propMatch[1]] = val;
          continue;
        }
      }

      // Nested key under current top-level key (e.g., data:, credentials:)
      if (!inArray) {
        if (result[currentKey] === null) result[currentKey] = {}; // promote placeholder
        if (typeof result[currentKey] === 'object' && !Array.isArray(result[currentKey])) {
          const nestedMatch = line.match(/^\s+([a-z_][a-z0-9_-]*):\s*(.+)/i);
          if (nestedMatch) {
            const val = scalar(nestedMatch[2]).value;
            result[currentKey][nestedMatch[1]] = val;
          }
        }
      }
    }
  }
  return result;
}

const yaml = { load: yamlParse };

const ROOT = dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR = join(ROOT, '_results');
const SCREENSHOTS_DIR = join(RESULTS_DIR, 'screenshots');
const VISUAL_RESULTS_PATH = join(RESULTS_DIR, 'visual-results.json');
const REPORT_PATH = join(RESULTS_DIR, 'report.md');
const PROCESS_RESULTS_PATH = join(RESULTS_DIR, 'process-results.json');
const LOGIC_RESULTS_PATH = join(RESULTS_DIR, 'logic-results.json');
const BOUNDARY_RESULTS_PATH = join(RESULTS_DIR, 'boundary-results.json');
const REGRESSIONS_PATH = join(ROOT, '_regressions.yaml');
const CONFIG_PATH = join(ROOT, '_config.yaml');
const OUTPUT_PATH = join(RESULTS_DIR, 'review.html');
const CHANGE_REPORTS_DIR = join(RESULTS_DIR, 'change-reports');
const PERSONA_REPORTS_DIR = join(RESULTS_DIR, 'persona-reports');
const PID_FILE = join(RESULTS_DIR, '.server.pid');
const FINDINGS_PATH = join(RESULTS_DIR, 'findings.json');
const CRAWL_RESULTS_PATH = join(RESULTS_DIR, 'crawl-results.json');
const RUN_JSON_PATH = join(RESULTS_DIR, 'run.json');
const FIX_MANIFEST_PATH = join(RESULTS_DIR, 'fix-manifest.json');
const AUDIT_RESULTS_PATH = join(RESULTS_DIR, 'audit-results.json');

// Check whether a PID refers to a live process (EPERM = alive but not ours)
function pidExists(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}

// Validate the complete first line before conversion or any signal (even 0).
// Numeric validity does not establish the identity of a stale positive PID.
function readServerPid() {
  const text = readFileSync(PID_FILE, 'utf8').split('\n')[0].trim();
  const pid = /^[0-9]+$/.test(text) ? Number(text) : NaN;
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    console.error('Invalid PID file. If a server is still running, kill it by port (see /sg-visual-review-stop).');
    process.exit(1);
  }
  return pid;
}

// ── --stop: short-circuit before any config parse / build / persona work ──
if (process.argv.includes('--stop')) {
  if (existsSync(PID_FILE)) {
    const pid = readServerPid();
    if (pidExists(pid)) {
      try { process.kill(pid); } catch { /* died in between */ }
      console.log(`Server stopped (PID ${pid}).`);
    } else {
      console.log(`No server process with PID ${pid} — cleaning up stale PID file.`);
    }
    try { unlinkSync(PID_FILE); } catch { /* ignore */ }
  } else {
    console.log('No server running.');
  }
  process.exit(0);
}

// Dynamically discover test categories by scanning subdirectories (fixes #20)
const CATEGORIES = readdirSync(ROOT, { withFileTypes: true })
  .filter(d => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.')
    && d.name !== 'lib' && d.name !== 'node_modules' && d.name !== 'manifests')
  .map(d => d.name)
  .sort();

// ── 1. Parse config ──
if (!existsSync(CONFIG_PATH)) {
  console.error('Error: visual-tests/_config.yaml missing — run /sg-visual-discover first.');
  // u-03: a missing config is a config fault, not a broken tool. Exit 3 so the
  // `shipguard review` mapping can read the distinction instead of assuming
  // every non-zero code here is infra. Every other exit stays 1.
  process.exit(3);
}
const config = yaml.load(readFileSync(CONFIG_PATH, 'utf8'), CONFIG_PATH);

const KNOWN_STATUSES = ['PASS', 'FAIL', 'ERROR', 'STALE', 'SKIPPED'];

// An unrecognized status word is a contract fault, not an observation about the
// product. Filing it under STALE asserted selector drift no run ever measured,
// and did it silently — so a producer emitting a sixth word saw it disappear
// into the one bucket humans read as benign. Rendering still needs a bucket for
// what it cannot name, and that bucket is the one that means "no usable verdict,
// look at this": ERROR, announced on stderr. The canonical artifact is not
// rendering, so it keeps the producer's literal value untouched (see
// buildVisualResultsContract).
const unknownStatusSeen = new Map();

function knownStatus(value) {
  const status = String(value ?? '').trim().toUpperCase();
  return KNOWN_STATUSES.includes(status) ? status : null;
}

function displayStatus(value, testId) {
  const known = knownStatus(value);
  if (known) return known;
  const raw = String(value ?? '').trim() || '(empty)';
  if (!unknownStatusSeen.has(raw)) unknownStatusSeen.set(raw, new Set());
  if (testId) unknownStatusSeen.get(raw).add(normalizeTestId(testId) || String(testId));
  return 'ERROR';
}

function reportUnknownStatuses() {
  for (const [raw, ids] of unknownStatusSeen) {
    const where = ids.size ? ` on ${[...ids].sort().join(', ')}` : '';
    console.warn(`  WARN: status "${raw}"${where} is not one of ${KNOWN_STATUSES.join('/')} `
      + '— shown as ERROR; visual-results.json keeps it as written.');
  }
}

function normalizeTestId(value) {
  let id = String(value || '').replace(/\\/g, '/').trim();
  if (!id) return '';
  id = id.replace(/^.*?visual-tests\//, '');
  id = id.replace(/\.ya?ml$/i, '');
  id = id.replace(/^\/+/, '');
  return id;
}

function visualResultKeys(test) {
  const identifiers = [normalizeTestId(test.id), normalizeTestId(test.manifest)].filter(Boolean);
  // A qualified manifest identifies the test even with a basename-only id.
  const qualified = identifiers.filter(key => key.includes('/'));
  return qualified.length ? qualified : identifiers;
}

// ── 2. Parse visual-results.json first, then report.md as a legacy fallback ──
function parseVisualResults() {
  if (!existsSync(VISUAL_RESULTS_PATH)) return { statusMap: {}, source: 'missing' };
  try {
    const raw = JSON.parse(readFileSync(VISUAL_RESULTS_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object') throw new Error('expected JSON object');
    if (raw.tests != null && !Array.isArray(raw.tests)) throw new Error('tests must be an array');

    const statusMap = {};
    const durationMap = {};
    const reasonMap = {};
    const screenshotMap = {};
    for (const test of raw.tests || []) {
      if (!test || typeof test !== 'object') continue;
      const status = displayStatus(test.status, test.id || test.manifest);
      const duration = Number.isFinite(test.duration_ms) ? test.duration_ms : null;
      // The reason the run measured belongs on the page a human reads. Before,
      // only _regressions.yaml could supply one, so every reason produced by
      // this run was shown as "none".
      const reason = typeof test.failure_reason === 'string' && test.failure_reason ? test.failure_reason : null;
      for (const key of visualResultKeys(test)) {
        statusMap[key] = status;
        if (duration != null) durationMap[key] = duration;
        if (reason) reasonMap[key] = reason;
        if (typeof test.screenshot === 'string' && test.screenshot) screenshotMap[key] = test.screenshot;
      }
    }

    const summary = raw.summary && typeof raw.summary === 'object' ? raw.summary : {};
    return {
      source: 'json',
      statusMap,
      durationMap,
      reasonMap,
      screenshotMap,
      runKeys: Object.keys(statusMap),
      runTimestamp: raw.timestamp || null,
      run_id: raw.run_id || null,
      scope: raw.scope && typeof raw.scope === 'object' ? raw.scope : null,
      total: Number.isFinite(summary.total) ? summary.total : (raw.tests || []).length,
      pass: Number.isFinite(summary.pass) ? summary.pass : 0,
      fail: Number.isFinite(summary.fail) ? summary.fail : 0,
      error: Number.isFinite(summary.error) ? summary.error : 0,
      stale: Number.isFinite(summary.stale) ? summary.stale : 0,
      skipped: Number.isFinite(summary.skipped) ? summary.skipped : 0,
      durationMs: Number.isFinite(summary.duration_ms) ? summary.duration_ms : null,
      lastRun: raw.timestamp || raw.generated_at || null,
      baseUrl: raw.base_url || null,
    };
  } catch (e) {
    return {
      statusMap: {},
      source: 'invalid',
      error: `visual-results.json is invalid: ${e.message}`,
    };
  }
}

function parseReport() {
  if (!existsSync(REPORT_PATH)) return { statusMap: {} };
  const md = readFileSync(REPORT_PATH, 'utf8');
  const statusMap = {};
  for (const line of md.split('\n')) {
    // Format 1: | test-slug | PASS | or | category/test-slug | PASS |
    let m = line.match(/^\|\s*([a-z0-9_/-]+)\s*\|\s*(?:\*\*)?(PASS|FAIL|ERROR|STALE|SKIPPED)(?:\*\*)?\s*\|/i);
    if (m) { statusMap[m[1]] = displayStatus(m[2], m[1]); continue; }
    // Format 2: - category/test-slug: PASS
    m = line.match(/^-\s+([a-z0-9_/-]+):\s*(PASS|FAIL|ERROR|STALE|SKIPPED)/i);
    if (m) { statusMap[m[1]] = displayStatus(m[2], m[1]); continue; }
  }
  const summaryMatch = md.match(/Tests:\s*(\d+)\s*run,\s*(\d+)\s*pass,\s*(\d+)\s*fail/);
  const dateMatch = md.match(/# Visual Report — (\S+ \S+)/);
  return {
    statusMap,
    total: summaryMatch ? parseInt(summaryMatch[1]) : 0,
    pass: summaryMatch ? parseInt(summaryMatch[2]) : 0,
    fail: summaryMatch ? parseInt(summaryMatch[3]) : 0,
    lastRun: dateMatch ? dateMatch[1] : 'unknown',
  };
}

function mergeStatusSources(visualResults, markdownReport) {
  const statusMap = { ...(markdownReport.statusMap || {}) };
  for (const [key, status] of Object.entries(visualResults.statusMap || {})) {
    statusMap[key] = status;
  }
  return {
    ...markdownReport,
    ...Object.fromEntries(Object.entries(visualResults).filter(([, value]) => value !== null && value !== undefined)),
    statusMap,
    lastRun: visualResults.lastRun || markdownReport.lastRun || 'unknown',
  };
}

// ── 3. Parse regressions ──
function parseRegressions() {
  if (!existsSync(REGRESSIONS_PATH)) return {};
  const data = yaml.load(readFileSync(REGRESSIONS_PATH, 'utf8'), REGRESSIONS_PATH);
  const map = {};
  // Support both `regressions:` and `tests:` as the top-level array key
  const regs = Array.isArray(data?.regressions) ? data.regressions
              : Array.isArray(data?.tests)       ? data.tests
              : [];
  for (const r of regs) {
    if (r && r.test) map[r.test] = r;
  }
  return map;
}

// ── 4. Walk test directories ──
function collectTests() {
  const tests = [];
  for (const cat of CATEGORIES) {
    const catDir = join(ROOT, cat);
    if (!existsSync(catDir)) continue;
    walkDir(catDir, cat, tests);
  }
  // Root-level manifests share the CLI's extension and private-file rules.
  // Keep category traversal (including the recorded-manifests exclusion) intact.
  walkDir(ROOT, 'root', tests, false);
  return tests;
}

function walkDir(dir, category, tests, recursive = true) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!recursive && (entry.name.startsWith('_') || entry.name.startsWith('.'))) continue;
    if (entry.isDirectory()) {
      if (recursive) walkDir(join(dir, entry.name), category, tests);
    } else if (/\.ya?ml$/.test(entry.name)) {
      try {
        const fullPath = join(dir, entry.name);
        const manifest = yaml.load(readFileSync(fullPath, 'utf8'), fullPath);
        if (!manifest || manifest.deprecated) continue;
        const relPath = relative(ROOT, fullPath).replace(/\.ya?ml$/, '');
        tests.push(buildEntry(relPath, category, manifest));
      } catch (e) {
        if (e.code === 'UNSUPPORTED_YAML') throw e;
        console.warn(`  WARN: Failed to parse ${join(dir, entry.name)}: ${e.message}`);
      }
    }
  }
}

// NOTE (B9): data is kept clean here and escaped once at the serialization
// boundary (see embedJson) when it is inlined into the HTML template. The
// canonical visual-results.json therefore contains unmangled values.

function buildEntry(id, category, manifest) {
  const slug = id.split('/').pop();
  return {
    id: String(id),
    category: String(category),
    name: String(manifest.name || slug),
    description: String(manifest.description || ''),
    priority: String(manifest.priority || 'medium'),
    tags: (manifest.tags || []).map(t => String(t)),
    requiresAuth: manifest.requires_auth ?? true,
    featureFlag: manifest.feature_flag ? String(manifest.feature_flag) : null,
    url: extractUrl(manifest.steps || []),
    steps: (manifest.steps || []).map(s => {
      const step = {};
      for (const k in s) { step[k] = String(s[k]); }
      return step;
    }),
    screenshot: findScreenshot(id, slug, manifest.steps || []),
    screenshotBefore: findBeforeScreenshot(id, slug, manifest.steps || []),
    screenshotMtime: getScreenshotMtime(id, slug, manifest.steps || []),
    status: 'STALE',
    failureReason: null,
    fixCycles: 0, // will be set from regressions history
  };
}

function extractUrl(steps) {
  const openStep = steps.find(s => s.action === 'open' && s.url);
  if (!openStep) return '';
  return String(openStep.url).replace('{base_url}', config.base_url || 'http://localhost:6969');
}

function getScreenshotMtime(id, slug, steps) {
  const candidates = [];
  for (const s of steps) { if (s.screenshot) candidates.push(s.screenshot); }
  candidates.push(`${slug}.png`, id.replace(/\//g, '-') + '.png');
  for (const c of candidates) {
    const p = join(SCREENSHOTS_DIR, c);
    if (existsSync(p)) return statSync(p).mtimeMs;
  }
  return 0;
}

function findBeforeScreenshot(id, slug, steps) {
  const candidates = [];
  for (const s of steps) {
    if (s.screenshot) candidates.push(s.screenshot.replace('.png', '-before.png'));
  }
  candidates.push(`${slug}-before.png`, id.replace(/\//g, '-') + '-before.png');
  for (const c of candidates) {
    if (existsSync(join(SCREENSHOTS_DIR, c))) return `screenshots/${c}`;
  }
  return null;
}

function findScreenshot(id, slug, steps) {
  const candidates = [];
  // Manifest screenshot field takes priority over slug/id patterns
  for (const s of steps) {
    if (s.screenshot) candidates.push(s.screenshot);
  }
  candidates.push(`${slug}.png`);
  candidates.push(id.replace(/\//g, '-') + '.png');
  for (const c of candidates) {
    if (existsSync(join(SCREENSHOTS_DIR, c))) return `screenshots/${c}`;
  }
  return null;
}

// ── 5. Merge status from report ──
function mergeStatus(tests, report, regressions) {
  const slugCounts = {};
  for (const test of tests) {
    const slug = test.id.split('/').pop();
    slugCounts[slug] = (slugCounts[slug] || 0) + 1;
  }
  const durationMap = report.durationMap || {};
  const reasonMap = report.reasonMap || {};
  const screenshotMap = report.screenshotMap || {};
  const runKeys = new Set(report.runKeys || Object.keys(report.statusMap));
  for (const t of tests) {
    const slug = t.id.split('/').pop();
    // Legacy basename-only results are usable only for a unique inventory id.
    const key = report.statusMap[t.id] ? t.id : slugCounts[slug] === 1 && report.statusMap[slug] ? slug : null;
    t.inLastRun = runKeys.has(t.id) || (slugCounts[slug] === 1 && runKeys.has(slug));
    if (key) {
      t.status = report.statusMap[key];
      if (Number.isFinite(durationMap[key])) t.durationMs = durationMap[key];
      if (screenshotMap[key]) {
        const path = resolve(RESULTS_DIR, screenshotMap[key]);
        const rel = relative(RESULTS_DIR, path).replace(/\\/g, '/');
        const usable = !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && existsSync(path) && statSync(path).isFile();
        t.screenshot = usable ? rel : null;
        t.screenshotMtime = usable ? statSync(path).mtimeMs : 0;
      }
    }
    // This run's measured reason describes this run; _regressions.yaml only
    // remembers the last one recorded, so it fills in when the run said nothing.
    const measuredReason = key ? reasonMap[key] : null;
    if (measuredReason) t.failureReason = String(measuredReason);
    const reg = regressions[t.id] || regressions[slug];
    if (reg) {
      if (!t.failureReason) t.failureReason = String(reg.failure_reason || '');
      if (t.status === 'STALE') t.status = 'FAIL';
      // consecutive_passes === 0 means currently broken = at least 1 fix cycle attempted
      if (typeof reg.consecutive_passes === 'number' && reg.consecutive_passes === 0) {
        t.fixCycles = Math.max(1, t.fixCycles);
      }
    }
  }
}

// The producer of visual-results.json owns it: `shipguard run` for a mechanical
// run, /sg-visual-run for an agent run. This build is a rendering layer, so it
// ADDS what it discovered and replaces or deletes nothing the run measured.
//
//   preserve  — a parseable producer document exists. It is kept verbatim:
//               statuses (including a word this build cannot name), every
//               failure_reason, summary, scope, the tests whose manifest is no
//               longer on disk, and every additive field this build has never
//               heard of (screenshot_error, console_capture_error,
//               manifest_error, and whatever a later producer adds). The only
//               additions are `generated_at` and a screenshot found on disk for
//               a test the producer left without one.
//   bootstrap — no producer document at all: a legacy report.md project, or a
//               suite that has never run. Here this build IS the producer of
//               last resort and synthesizes the contract from the manifests and
//               the resolved statuses, as it always has.
//
// An unparseable document is neither, and is not written at all (see the call
// site): overwriting it would destroy the only evidence of the fault reported.
function buildVisualResultsContract(data, statusSource, rawDoc) {
  if (statusSource.source === 'json' && rawDoc && typeof rawDoc === 'object') {
    const discovered = {};
    for (const test of data.tests) {
      if (test.screenshot) discovered[normalizeTestId(test.id)] = test.screenshot;
    }
    const enrich = (raw) => {
      if (!raw || typeof raw !== 'object') return raw;
      if (raw.screenshot) return { ...raw };
      const found = discovered[normalizeTestId(raw.id)] || discovered[normalizeTestId(raw.manifest)];
      return found ? { ...raw, screenshot: found } : { ...raw };
    };
    return {
      ...rawDoc,
      // Reassigning an existing key keeps its original position, so a producer
      // that already writes generated_at keeps its field order.
      generated_at: data.generated,
      ...(Array.isArray(rawDoc.tests) ? { tests: rawDoc.tests.map(enrich) } : {}),
    };
  }
  return {
    schema_version: '1.0',
    ...(statusSource.run_id ? { run_id: statusSource.run_id } : {}),
    // Preserve the producer's run timestamp (B11); generated_at is the build time.
    timestamp: statusSource.runTimestamp || data.generated,
    generated_at: data.generated,
    base_url: config.base_url || statusSource.baseUrl || null,
    summary: {
      total: data.summary.total,
      pass: data.summary.pass,
      fail: data.summary.fail,
      error: data.summary.error || 0,
      stale: data.summary.stale,
      skipped: data.summary.skipped || 0,
      duration_ms: statusSource.durationMs ?? null,
    },
    tests: data.tests.map(test => ({
      id: test.id,
      manifest: `${test.id}.yaml`,
      name: test.name,
      url: test.url || '',
      status: test.status,
      // Preserve the producer's per-test duration when available (B11)
      duration_ms: Number.isFinite(test.durationMs) ? test.durationMs : null,
      screenshot: test.screenshot,
      failure_reason: test.failureReason || null,
    })),
  };
}

// ── 6. Read HTML template ──
function getHtmlTemplate() {
  // The template is a separate file for clarity
  return readFileSync(join(ROOT, '_review-template.html'), 'utf8');
}

// ── 7. Persona-aware change reports ──
const DEFAULT_REPORT_AUDIENCES = {
  client: {
    id: 'client',
    label: 'Client validation',
    badge: 'Decision view',
    focus: 'Choose what feels right and leave clear validation comments.',
    sections: ['impact', 'choices', 'risk'],
  },
  business: {
    id: 'business',
    label: 'Business stakeholder',
    badge: 'Outcome view',
    focus: 'Understand the business outcome, tradeoffs, and remaining risk.',
    sections: ['impact', 'priority', 'risk'],
  },
  product: {
    id: 'product',
    label: 'Product',
    badge: 'Roadmap view',
    focus: 'Evaluate scope, priority, acceptance criteria, and next decisions.',
    sections: ['problem', 'impact', 'priority', 'tests'],
  },
  design: {
    id: 'design',
    label: 'Design / UX',
    badge: 'UX rationale',
    focus: 'Review before/after evidence, interaction rationale, and visual tradeoffs.',
    sections: ['problem', 'decision', 'impact', 'risk'],
  },
  engineering: {
    id: 'engineering',
    label: 'Engineering',
    badge: 'Implementation view',
    focus: 'Check files, tests, technical risks, and implementation boundaries.',
    sections: ['rationale', 'tradeoff', 'reading_order', 'decision', 'evidence', 'tests', 'files', 'risk'],
  },
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeEvidenceHref(href) {
  if (typeof href !== 'string' || !href.trim()) return false;
  try {
    // Reject scheme-relative hosts: they become file:// in locally opened reports.
    const normalizedHref = href.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '');
    if (/^[\\/]{2}/.test(normalizedHref)) return false;
    // Parse as the browser does, including whitespace/control normalization.
    // The base permits relative links; keep the original href for rendering.
    const { protocol } = new URL(href, 'https://shipguard.invalid/');
    return ['http:', 'https:', 'mailto:'].includes(protocol);
  } catch {
    return false;
  }
}

function slugify(value) {
  return String(value || 'report')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'report';
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function asArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function normalizeAudience(value) {
  if (typeof value === 'string') {
    const known = DEFAULT_REPORT_AUDIENCES[value];
    return known ? { ...known } : {
      id: slugify(value),
      label: value,
      badge: 'Custom view',
      focus: 'Review the change report from this audience perspective.',
      sections: ['problem', 'decision', 'impact', 'risk'],
    };
  }
  if (value && typeof value === 'object') {
    const id = slugify(value.id || value.label || 'custom');
    const known = DEFAULT_REPORT_AUDIENCES[id] || {};
    return {
      ...known,
      ...value,
      id,
      label: value.label || known.label || id,
      badge: value.badge || known.badge || 'Custom view',
      focus: value.focus || known.focus || 'Review the change report from this audience perspective.',
      sections: asArray(value.sections || known.sections || ['problem', 'decision', 'impact', 'risk']),
    };
  }
  return null;
}

function normalizeChangeReport(id, raw) {
  if (!raw || typeof raw !== 'object') throw new Error(`Invalid report.json for ${id}: expected object`);
  const changes = Array.isArray(raw.changes) ? raw.changes : null;
  if (!changes) throw new Error(`Invalid report.json for ${id}: changes must be an array`);
  const configuredAudiences = raw.audiences || raw.personas || ['client', 'product', 'design', 'engineering'];
  const audiences = asArray(configuredAudiences).map(normalizeAudience).filter(Boolean);
  if (audiences.length === 0) throw new Error(`Invalid report.json for ${id}: at least one audience is required`);
  const client = raw.client && typeof raw.client === 'object' ? raw.client : {};
  const validation = raw.validation && typeof raw.validation === 'object' ? raw.validation : {};
  return {
    id: slugify(raw.id || id),
    title: raw.title || id,
    subtitle: raw.subtitle || raw.summary || '',
    summary: raw.summary || raw.subtitle || '',
    route: raw.route || raw.url || '',
    generatedAt: raw.generated_at || raw.generatedAt || new Date().toISOString(),
    status: raw.status || 'draft',
    links: Array.isArray(raw.links) ? raw.links : [],
    revisions: raw.revisions && typeof raw.revisions === 'object'
      ? { base: raw.revisions.base || '', head: raw.revisions.head || '' }
      : null,
    readingOrder: asArray(raw.reading_order || raw.readingOrder).map(item =>
      typeof item === 'string'
        ? { label: item, target: '', reason: '', href: '' }
        : (item && typeof item === 'object'
          ? { label: item.label || item.target || '', target: item.target || '', reason: item.reason || '', href: item.href || '' }
          : null)
    ).filter(item => item && item.label),
    client: {
      name: client.name || validation.client_name || validation.clientName || raw.client_name || raw.clientName || 'Client',
      contact: client.contact || client.email || validation.client_contact || validation.clientContact || '',
    },
    validation: {
      reference: validation.reference || raw.reference || raw.id || id,
      reviewUrl: validation.review_url || validation.reviewUrl || raw.review_url || raw.reviewUrl || '',
      replyTo: validation.reply_to || validation.replyTo || raw.reply_to || raw.replyTo || '',
      deadline: validation.deadline || raw.deadline || '',
      senderName: validation.sender_name || validation.senderName || raw.sender_name || raw.senderName || '',
      senderCompany: validation.sender_company || validation.senderCompany || raw.sender_company || raw.senderCompany || '',
    },
    audiences,
    changes: changes.map((change, index) => ({
      id: slugify(change.id || `change-${index + 1}`),
      title: change.title || `Change ${index + 1}`,
      summary: change.summary || '',
      problem: change.problem || '',
      decision: change.decision || change.solution || '',
      rationale: change.rationale || '',
      tradeoff: change.tradeoff || '',
      readingOrder: asArray(change.reading_order || change.readingOrder).map(item =>
        typeof item === 'string'
          ? { label: item, target: '', reason: '', href: '' }
          : (item && typeof item === 'object'
            ? { label: item.label || item.target || '', target: item.target || '', reason: item.reason || '', href: item.href || '' }
            : null)
      ).filter(item => item && item.label),
      evidence: asArray(change.evidence).filter(item => item && typeof item === 'object' && item.claim).map(item => {
        const kind = String(item.kind || 'unknown').trim().toLowerCase();
        const verifyingKinds = new Set(['code', 'test_run', 'deployment']);
        const rawStatus = String(item.status || '').trim().toLowerCase();
        const ref = item.ref ? String(item.ref).trim() : '';
        const href = item.href ? String(item.href).trim() : '';
        const hasProof = Boolean(ref) || (href && isSafeEvidenceHref(href));
        const revision = item.revision ? String(item.revision).trim() : '';
        const environment = item.environment ? String(item.environment).trim() : '';
        const kindComplete = kind === 'code' ? Boolean(revision)
          : kind === 'deployment' ? Boolean(environment)
            : true;
        const status = verifyingKinds.has(kind) && rawStatus === 'verified' && hasProof && kindComplete ? 'verified' : 'unknown';
        return {
          claim: String(item.claim),
          kind,
          status,
          revision,
          environment,
          ref,
          href,
          detail: item.detail ? String(item.detail) : '',
        };
      }),
      impact: change.impact || '',
      choices: asArray(change.choices),
      priority: change.priority || change.severity || '',
      risk: change.risk || change.residual_risk || '',
      tests: asArray(change.tests),
      files: asArray(change.files),
      tags: asArray(change.tags),
      before: normalizeShot(change.before),
      after: normalizeShot(change.after),
    })),
  };
}

function normalizeShot(value) {
  if (!value) return null;
  if (typeof value === 'string') return { src: value, caption: '' };
  if (typeof value === 'object' && value.src) {
    return {
      src: String(value.src),
      caption: value.caption || value.label || '',
      alt: value.alt || value.caption || value.label || '',
    };
  }
  return null;
}

// `generated_at` comes from an artifact, and `new Date(x).toISOString()` throws
// RangeError on anything unparseable. This ran two call frames outside the
// try/catch that skips a malformed change report, so one bad timestamp aborted
// the whole build AFTER review.html and the report index were already written,
// leaving persona-reports/ half-built and the dashboard silently stale.
function isoDay(value) {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? 'unknown' : at.toISOString().slice(0, 10);
}

function collectChangeReports() {
  if (!existsSync(CHANGE_REPORTS_DIR)) return [];
  const reports = [];
  for (const entry of readdirSync(CHANGE_REPORTS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const reportPath = join(CHANGE_REPORTS_DIR, entry.name, 'report.json');
    if (!existsSync(reportPath)) continue;
    try {
      reports.push(normalizeChangeReport(entry.name, readJson(reportPath)));
    } catch (e) {
      console.warn(`  WARN: Skipping change report "${entry.name}": ${e.message}`);
    }
  }
  return reports;
}

function reportAssetHref(report, src) {
  if (!src) return '';
  if (/^(https?:|data:|blob:)/.test(src)) return src;
  const cleaned = src.replace(/^\.?\//, '');
  return `../../change-reports/${encodeURIComponent(report.id)}/${cleaned.split('/').map(encodeURIComponent).join('/')}`;
}

function renderMaybe(label, value) {
  if (!value || (Array.isArray(value) && value.length === 0)) return '';
  const body = Array.isArray(value)
    ? `<ul>${value.map(v => `<li>${escapeHtml(v)}</li>`).join('')}</ul>`
    : `<p>${escapeHtml(value)}</p>`;
  return `<div class="fact"><strong>${escapeHtml(label)}</strong>${body}</div>`;
}

function renderShot(report, label, shot) {
  if (!shot) {
    return `<div class="shot empty"><div class="shot-label"><strong>${escapeHtml(label)}</strong><span>No screenshot provided</span></div></div>`;
  }
  const href = escapeHtml(reportAssetHref(report, shot.src));
  return `
    <a class="shot" href="${href}">
      <div class="shot-label"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(shot.caption || '')}</span></div>
      <img src="${href}" alt="${escapeHtml(shot.alt || shot.caption || label)}" loading="lazy" />
    </a>`;
}

function renderReadingOrder(items, title = 'Reading order') {
  if (!Array.isArray(items) || items.length === 0) return '';
  const lis = items.map(item => {
    const label = escapeHtml(item.label);
    const link = item.href && isSafeEvidenceHref(item.href)
      ? `<a href="${escapeHtml(item.href)}">${label}</a>`
      : label;
    const meta = [item.target, item.reason].filter(Boolean).map(escapeHtml).join(' — ');
    return `<li>${link}${meta ? ` <span>(${meta})</span>` : ''}</li>`;
  }).join('');
  return `<div class="fact"><strong>${escapeHtml(title)}</strong><ol>${lis}</ol></div>`;
}

function renderEvidenceClaims(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  const lis = items.map(item => {
    const safeHref = item.href && isSafeEvidenceHref(item.href);
    const label = item.ref ? escapeHtml(item.ref) : (safeHref ? escapeHtml(item.href) : '');
    const refHtml = safeHref ? `<a href="${escapeHtml(item.href)}">${label}</a>` : label;
    const meta = [item.kind, item.revision, item.environment].filter(Boolean).map(escapeHtml).join(' · ');
    return `<li><strong>[${escapeHtml(item.status)}]</strong> ${escapeHtml(item.claim)}${meta ? ` <span>(${meta})</span>` : ''}${refHtml ? ` — ${refHtml}` : ''}${item.detail ? ` — ${escapeHtml(item.detail)}` : ''}</li>`;
  }).join('');
  return `<div class="fact"><strong>Evidence</strong><ul>${lis}</ul></div>`;
}

function audienceFacts(change, audience) {
  const sections = new Set(audience.sections || []);
  const isEngineering = audience.id === 'engineering';
  const facts = [];
  if (sections.has('problem')) facts.push(renderMaybe('Problem', change.problem));
  if (isEngineering && sections.has('rationale')) facts.push(renderMaybe('Rationale', change.rationale));
  if (isEngineering && sections.has('tradeoff')) facts.push(renderMaybe('Trade-off', change.tradeoff));
  if (isEngineering && sections.has('reading_order')) facts.push(renderReadingOrder(change.readingOrder));
  if (sections.has('decision')) facts.push(renderMaybe('Decision', change.decision));
  if (isEngineering && sections.has('evidence')) facts.push(renderEvidenceClaims(change.evidence));
  if (sections.has('impact')) facts.push(renderMaybe('Expected impact', change.impact));
  if (sections.has('choices')) facts.push(renderMaybe('Choices to validate', change.choices));
  if (sections.has('priority')) facts.push(renderMaybe('Priority', change.priority));
  if (sections.has('tests')) facts.push(renderMaybe('Tests / routes', change.tests));
  if (sections.has('files')) facts.push(renderMaybe('Files', change.files));
  if (sections.has('risk')) facts.push(renderMaybe('Residual risk', change.risk));
  return facts.filter(Boolean).join('');
}

function renderAudienceReport(report, audience) {
  const title = `${report.title} - ${audience.label}`;
  const storageKey = `shipguard:persona-report:${report.id}:${audience.id}`;
  const changeCards = report.changes.map(change => `
    <article class="change" data-change="${escapeHtml(change.id)}">
      <div class="change-head">
        <div>
          <h2>${escapeHtml(change.title)}</h2>
          <p>${escapeHtml(change.summary || change.impact || change.problem || '')}</p>
        </div>
        ${change.tags.length ? `<div class="tags">${change.tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="evidence">
        ${renderShot(report, 'Before', change.before)}
        ${renderShot(report, 'After', change.after)}
      </div>
      <div class="facts">${audienceFacts(change, audience)}</div>
      <div class="review">
        <textarea data-note placeholder="Comment for ${escapeHtml(audience.label)}..."></textarea>
        <div class="decision-row">
          <label><input type="radio" name="${escapeHtml(change.id)}" value="accept" /> Accept</label>
          <label><input type="radio" name="${escapeHtml(change.id)}" value="adjust" /> Adjust</label>
          <label><input type="radio" name="${escapeHtml(change.id)}" value="reject" /> Reject</label>
        </div>
      </div>
    </article>`).join('');

  const isEngineering = audience.id === 'engineering';
  const revisionLine = isEngineering && report.revisions && (report.revisions.base || report.revisions.head)
    ? `<p><strong>Revisions:</strong> ${escapeHtml(report.revisions.base || 'unknown')} &rarr; ${escapeHtml(report.revisions.head || 'unknown')}</p>`
    : '';
  const reportReadingOrder = isEngineering ? renderReadingOrder(report.readingOrder, 'Suggested reading order') : '';
  const links = report.links.map(link => {
    if (!link || !isSafeEvidenceHref(link.href)) return '';
    return `<a class="button" href="${escapeHtml(link.href)}">${escapeHtml(link.label || link.href)}</a>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#0b1020;color:#edf2f7;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;line-height:1.5}a{color:inherit}.hero{padding:28px min(5vw,56px);background:linear-gradient(180deg,#121a2b,#0b1020);border-bottom:1px solid #263247}.brand{color:#79b8ff;font-size:13px;font-weight:900;letter-spacing:.08em;text-transform:uppercase}.pill{display:inline-flex;border:1px solid #315078;border-radius:999px;color:#cfe2ff;background:#162b45;font-size:12px;font-weight:750;padding:5px 9px;margin-left:8px}h1{font-size:clamp(28px,4vw,46px);line-height:1.08;margin:14px 0 8px}h2,h3,p{margin:0}.subtitle{color:#a6b2c2;font-size:15px;max-width:940px}.meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-top:20px}.metric,.note,.change{background:#151e30;border:1px solid #2b374c;border-radius:8px}.metric{padding:13px 14px}.metric strong{display:block;font-size:24px}.metric span,.note p,.change-head p,.fact p,.fact li,.shot-label span,.footer{color:#a6b2c2}main{padding:24px min(5vw,56px) 56px}.note{padding:16px;margin-bottom:18px}.toolbar{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.button,button{background:#0f1726;border:1px solid #2b374c;border-radius:6px;color:#edf2f7;cursor:pointer;display:inline-flex;font:inherit;font-size:13px;font-weight:750;padding:8px 10px;text-decoration:none}.changes{display:grid;gap:18px}.change{overflow:hidden}.change-head{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;border-bottom:1px solid #2b374c;padding:16px}.tags{display:flex;gap:6px;flex-wrap:wrap}.tags span{background:#22314a;border:1px solid #344763;border-radius:999px;color:#b9c8dc;font-size:12px;padding:4px 8px}.evidence{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.shot{border-right:1px solid #2b374c;min-width:0}.shot:last-child{border-right:0}.shot-label{display:flex;justify-content:space-between;gap:10px;background:#1d2940;border-bottom:1px solid #2b374c;padding:10px 12px}.shot img{display:block;width:100%;height:auto;background:#0f1726}.shot.empty{min-height:180px;background:#0f1726}.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;border-top:1px solid #2b374c;padding:14px 16px}.fact strong{display:block;font-size:12px;text-transform:uppercase;margin-bottom:4px}.fact ul{margin:0;padding-left:18px}.review{border-top:1px solid #2b374c;padding:14px 16px 16px}textarea{display:block;width:100%;min-height:86px;resize:vertical;background:#0f1726;border:1px solid #2b374c;border-radius:6px;color:#edf2f7;font:inherit;font-size:13px;padding:10px}textarea:focus{outline:none;border-color:#79b8ff}.decision-row{display:flex;gap:12px;flex-wrap:wrap;margin-top:10px;color:#a6b2c2}.decision-row input{accent-color:#79b8ff}.footer{font-size:12px;margin-top:24px}@media(max-width:860px){.evidence{grid-template-columns:1fr}.shot{border-right:0;border-bottom:1px solid #2b374c}.shot:last-child{border-bottom:0}}
</style>
</head>
<body>
<header class="hero">
  <div><span class="brand">ShipGuard</span><span class="pill">${escapeHtml(audience.badge)}</span></div>
  <h1>${escapeHtml(title)}</h1>
  <p class="subtitle">${escapeHtml(audience.focus)}</p>
  <div class="meta">
    <div class="metric"><strong>${report.changes.length}</strong><span>changes to review</span></div>
    <div class="metric"><strong>${escapeHtml(report.status)}</strong><span>report status</span></div>
    <div class="metric"><strong>${escapeHtml(report.route || 'n/a')}</strong><span>route / flow</span></div>
    <div class="metric"><strong>${escapeHtml(isoDay(report.generatedAt))}</strong><span>generated</span></div>
  </div>
</header>
<main>
  <section class="note">
    <h2>Report context</h2>
    <p>${escapeHtml(report.summary || report.subtitle || 'No summary provided.')}</p>
    ${revisionLine}
    ${reportReadingOrder}
    <div class="toolbar">
      <a class="button" href="index.html">All audiences</a>
      <a class="button" href="client-invite-email.md">Email to send</a>
      <a class="button" href="client-response-email.md">Client reply email</a>
      <a class="button" href="proposal-trace.md">Proposal trace</a>
      <button id="export-comments" type="button">Export comments JSON</button>
      <button id="clear-comments" type="button">Clear local comments</button>
      ${links}
    </div>
  </section>
  <section class="changes">${changeCards}</section>
  <p class="footer">Generated by ShipGuard Persona Reports. Comments are stored locally in this browser and can be exported as JSON.</p>
</main>
<script>
(function(){
  var storageKey=${JSON.stringify(storageKey)};
  var changes=Array.prototype.slice.call(document.querySelectorAll('[data-change]'));
  function readState(){try{return JSON.parse(localStorage.getItem(storageKey)||'{}')}catch(_){return {}}}
  function writeState(state){localStorage.setItem(storageKey,JSON.stringify(state))}
  function collect(){var state={};changes.forEach(function(node){var id=node.getAttribute('data-change');var checked=node.querySelector('input[type=radio]:checked');state[id]={note:node.querySelector('[data-note]').value,decision:checked?checked.value:null}});return state}
  function restore(){var state=readState();changes.forEach(function(node){var id=node.getAttribute('data-change');var data=state[id]||{};node.querySelector('[data-note]').value=data.note||'';if(data.decision){var input=node.querySelector("input[value='"+data.decision+"']");if(input)input.checked=true}})}
  changes.forEach(function(node){node.addEventListener('input',function(){writeState(collect())});node.addEventListener('change',function(){writeState(collect())})});
  document.getElementById('export-comments').addEventListener('click',function(){var payload={report:${JSON.stringify(report.id)},audience:${JSON.stringify(audience.id)},exported_at:new Date().toISOString(),comments:collect()};var blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});var url=URL.createObjectURL(blob);var link=document.createElement('a');link.href=url;link.download=${JSON.stringify(`${report.id}-${audience.id}-review.json`)};document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url)});
  document.getElementById('clear-comments').addEventListener('click',function(){localStorage.removeItem(storageKey);changes.forEach(function(node){node.querySelector('[data-note]').value='';Array.prototype.forEach.call(node.querySelectorAll('input[type=radio]'),function(input){input.checked=false})})});
  restore();
}());
</script>
</body>
</html>`;
}

function renderAudienceIndex(report) {
  const links = report.audiences.map(audience => `
    <a class="audience" href="${encodeURIComponent(audience.id)}.html">
      <strong>${escapeHtml(audience.label)}</strong>
      <span>${escapeHtml(audience.focus)}</span>
    </a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(report.title)} - ShipGuard audiences</title><style>body{margin:0;background:#0b1020;color:#edf2f7;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{padding:32px min(5vw,56px)}h1{font-size:clamp(28px,4vw,44px);margin:0 0 10px}.muted{color:#a6b2c2;max-width:860px;line-height:1.5}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-top:24px}.audience,.artifact{display:block;background:#151e30;border:1px solid #2b374c;border-radius:8px;color:inherit;padding:16px;text-decoration:none}.audience:hover,.artifact:hover{border-color:#79b8ff}.audience strong,.artifact strong{display:block;margin-bottom:6px}.audience span,.artifact span{color:#a6b2c2;font-size:14px;line-height:1.45}.section{margin-top:30px}</style></head><body><main><h1>${escapeHtml(report.title)}</h1><p class="muted">${escapeHtml(report.summary || 'Choose the audience-specific view to review this change report.')}</p><div class="grid">${links}</div><div class="section"><h2>Validation artifacts</h2><p class="muted">Use these files to keep a trace of what was proposed and to exchange validation by email.</p><div class="grid"><a class="artifact" href="client-invite-email.md"><strong>Email to send</strong><span>Prepared message for sending the analysis to the client.</span></a><a class="artifact" href="client-response-email.md"><strong>Client reply email</strong><span>Prepared response template the client can send back.</span></a><a class="artifact" href="proposal-trace.md"><strong>Proposal trace</strong><span>Human-readable trace of the proposed changes and generated artifacts.</span></a><a class="artifact" href="proposal-trace.json"><strong>Proposal trace JSON</strong><span>Machine-readable trace for archiving or later automation.</span></a></div></div></main></body></html>`;
}

function renderReportsIndex(generated) {
  const links = generated.map(item => `<a class="report" href="${encodeURIComponent(item.id)}/index.html"><strong>${escapeHtml(item.title)}</strong><span>${item.audiences} audience views</span></a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>ShipGuard Persona Reports</title><style>body{margin:0;background:#0b1020;color:#edf2f7;font-family:Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{padding:32px min(5vw,56px)}h1{font-size:clamp(28px,4vw,44px);margin:0 0 10px}.muted{color:#a6b2c2}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-top:24px}.report{display:block;background:#151e30;border:1px solid #2b374c;border-radius:8px;color:inherit;padding:16px;text-decoration:none}.report:hover{border-color:#79b8ff}.report strong{display:block;margin-bottom:6px}.report span{color:#a6b2c2;font-size:14px}</style></head><body><main><h1>ShipGuard Persona Reports</h1><p class="muted">Audience-specific reports generated from change-report specs.</p><div class="grid">${links || '<p class="muted">No reports generated.</p>'}</div></main></body></html>`;
}

function md(value) {
  return String(value ?? '').replace(/\r/g, '').trim();
}

function mdList(values) {
  const items = asArray(values).map(value => md(value)).filter(Boolean);
  return items.length ? items.map(value => `- ${value}`).join('\n') : '- n/a';
}

function clientAudienceId(report) {
  return report.audiences.some(audience => audience.id === 'client') ? 'client' : report.audiences[0].id;
}

function clientReviewTarget(report) {
  return report.validation.reviewUrl || `${clientAudienceId(report)}.html`;
}

function renderChangeDecisionTemplate(report) {
  return report.changes.map(change => [
    `- ${md(change.title)} (${change.id})`,
    '  Decision: [Accept / Adjust / Reject]',
    '  Comment:'
  ].join('\n')).join('\n');
}

function renderClientInviteEmail(report) {
  const deadline = report.validation.deadline ? `\nRequested response date: ${md(report.validation.deadline)}\n` : '';
  const replyTo = report.validation.replyTo ? `\nPlease reply to: ${md(report.validation.replyTo)}\n` : '';
  const signature = [report.validation.senderName, report.validation.senderCompany].map(md).filter(Boolean).join('\n');
  return `Subject: Validation request - ${md(report.title)}

Hello ${md(report.client.name)},

We prepared the following ShipGuard validation report for your review:

${md(report.title)}

${md(report.summary || 'Please review the proposed changes and send back your validation decision.')}

Review page:
${clientReviewTarget(report)}
${deadline}${replyTo}
Please review the before/after evidence and send back a decision for each proposed change:

${renderChangeDecisionTemplate(report)}

Decision values:
- Accept: the proposal is approved as presented.
- Adjust: the direction is approved, but changes are requested.
- Reject: the proposal should not move forward.

Reference: ${md(report.validation.reference)}

${signature}
`;
}

function renderClientResponseEmail(report) {
  const replyTo = report.validation.replyTo ? `To: ${md(report.validation.replyTo)}\n` : '';
  return `${replyTo}Subject: Validation response - ${md(report.title)}

Hello,

After reviewing the ShipGuard validation report, here is our response.

Report: ${md(report.title)}
Reference: ${md(report.validation.reference)}
Review page: ${clientReviewTarget(report)}

Overall decision: [Accept / Adjust / Reject]

Change decisions:
${renderChangeDecisionTemplate(report)}

Additional comments:

Client name:
Decision date:
`;
}

function proposalArtifacts(report) {
  const audienceArtifacts = report.audiences.map(audience => ({
    type: 'audience_html',
    audience: audience.id,
    path: `${audience.id}.html`,
  }));
  return [
    { type: 'audience_index', path: 'index.html' },
    ...audienceArtifacts,
    { type: 'email_to_send', path: 'client-invite-email.md' },
    { type: 'client_reply_email', path: 'client-response-email.md' },
    { type: 'proposal_trace_markdown', path: 'proposal-trace.md' },
    { type: 'proposal_trace_json', path: 'proposal-trace.json' },
  ];
}

function renderProposalTraceMarkdown(report) {
  const changes = report.changes.map(change => `## ${md(change.title)}

- Change ID: ${change.id}
- Summary: ${md(change.summary || 'n/a')}
- Problem: ${md(change.problem || 'n/a')}
- Proposed decision: ${md(change.decision || 'n/a')}
- Expected impact: ${md(change.impact || 'n/a')}
- Choices:
${mdList(change.choices)}
- Residual risk: ${md(change.risk || 'n/a')}
- Tests / routes:
${mdList(change.tests)}
- Files:
${mdList(change.files)}
`).join('\n');

  const artifacts = proposalArtifacts(report).map(artifact => {
    const audience = artifact.audience ? ` (${artifact.audience})` : '';
    return `- ${artifact.type}${audience}: ${artifact.path}`;
  }).join('\n');

  return `# Proposal Trace - ${md(report.title)}

Status: prepared
Generated at: ${md(report.generatedAt)}
Reference: ${md(report.validation.reference)}
Client: ${md(report.client.name)}
Client contact: ${md(report.client.contact || 'n/a')}
Route / flow: ${md(report.route || 'n/a')}
Review target: ${clientReviewTarget(report)}

This file records what ShipGuard prepared for client validation. It is the local trace of the proposal before any manual email is sent.

# Proposed Changes

${changes}

# Generated Artifacts

${artifacts}

# Client Return

The client can return validation manually by sending back \`client-response-email.md\`, or by exporting JSON from the HTML report.
`;
}

function proposalTraceJson(report) {
  return {
    schema_version: 'shipguard.client-validation-trace.v1',
    status: 'prepared',
    generated_at: report.generatedAt,
    reference: report.validation.reference,
    report: {
      id: report.id,
      title: report.title,
      summary: report.summary,
      route: report.route,
      review_target: clientReviewTarget(report),
    },
    client: report.client,
    validation: report.validation,
    changes: report.changes.map(change => ({
      id: change.id,
      title: change.title,
      summary: change.summary,
      problem: change.problem,
      proposed_decision: change.decision,
      expected_impact: change.impact,
      choices: change.choices,
      residual_risk: change.risk,
      tests: change.tests,
      files: change.files,
      tags: change.tags,
    })),
    artifacts: proposalArtifacts(report),
    return_channel: {
      mode: 'manual_email_or_json_export',
      client_reply_template: 'client-response-email.md',
      browser_json_export: `${report.id}-${clientAudienceId(report)}-review.json`,
    },
  };
}

function writeValidationArtifacts(outDir, report) {
  writeFileSync(join(outDir, 'client-invite-email.md'), renderClientInviteEmail(report), 'utf8');
  writeFileSync(join(outDir, 'client-response-email.md'), renderClientResponseEmail(report), 'utf8');
  writeFileSync(join(outDir, 'proposal-trace.md'), renderProposalTraceMarkdown(report), 'utf8');
  writeFileSync(join(outDir, 'proposal-trace.json'), JSON.stringify(proposalTraceJson(report), null, 2), 'utf8');
}

function generatePersonaReports() {
  const reports = collectChangeReports();
  if (reports.length === 0) return 0;
  mkdirSync(PERSONA_REPORTS_DIR, { recursive: true });
  const generated = [];
  for (const report of reports) {
    const outDir = join(PERSONA_REPORTS_DIR, report.id);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'index.html'), renderAudienceIndex(report), 'utf8');
    for (const audience of report.audiences) {
      writeFileSync(join(outDir, `${audience.id}.html`), renderAudienceReport(report, audience), 'utf8');
    }
    writeValidationArtifacts(outDir, report);
    generated.push({ id: report.id, title: report.title, audiences: report.audiences.length });
  }
  writeFileSync(join(PERSONA_REPORTS_DIR, 'index.html'), renderReportsIndex(generated), 'utf8');
  return generated.reduce((sum, item) => sum + item.audiences + 1, 1);
}

// ── Unified findings (evidence-first) ──
// One derived list merging all signal sources. The canonical producer
// schemas stay untouched — this is an additive projection. Evidence taxonomy:
// measured (a real observation), reasoned (a static/simulated prediction),
// manual (a human annotation).
function readJsonSafe(path) {
  if (!existsSync(path)) return null;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
}

const SEV_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

function buildFindings({ audit, logicResults, boundaryResults, processResults, visual, crawlResults, runData, fixManifest }) {
  const publicOrigin = (origin) => (origin && typeof origin === 'object' ? {
    run_id: origin.run_id ?? null,
    base_sha: origin.base_sha ?? null,
    timestamp: origin.timestamp ?? null,
  } : null);
  const runSha = runData?.scope?.head_sha || null;
  const laneLoaded = {
    audit: !!(audit && Array.isArray(audit.bugs)),
    boundary: !!(boundaryResults && Array.isArray(boundaryResults.findings)),
    logic: !!(logicResults && (Array.isArray(logicResults.candidates) || Array.isArray(logicResults.contract_conflicts))),
    process: !!(processResults && Array.isArray(processResults.units)),
    visual: !!(visual && Array.isArray(visual.tests)),
    crawl: !!(crawlResults && Array.isArray(crawlResults.broken)),
  };
  const isHistoricalLane = (lane, artifactSha, requireShaWhenRunHasSha = false) => {
    if (!runData) return false;
    const laneInfo = runData.lanes?.[lane];
    const status = laneInfo?.status;
    if (status === 'error') {
      if (lane === 'visual' && !laneInfo?.results) return true;
    } else if (status !== 'ran') {
      return true;
    }
    if (runSha && requireShaWhenRunHasSha && !artifactSha) return true;
    if (runSha && artifactSha && artifactSha !== runSha) return true;
    return false;
  };
  const auditSha = audit?.base_sha || audit?.scope?.head_sha || null;
  const historicalAudit = isHistoricalLane('audit', auditSha, true); // audit contract carries base_sha (#255)
  const findings = [];
  for (const bug of (laneLoaded.audit ? audit.bugs : [])) {
    if (!bug || typeof bug !== 'object') continue;
    const baseTitle = bug.title || 'Audit finding';
    findings.push({
      title: historicalAudit
        ? `Historical audit (${auditSha || 'stale lane'}): ${baseTitle}`
        : baseTitle,
      severity: SEV_RANK[bug.severity] !== undefined ? bug.severity : 'medium',
      evidence: 'reasoned', // static analysis (even verified) predicts; it does not observe
      source: historicalAudit ? 'audit-historical' : 'audit',
      route: null,
      file: bug.file || null,
      line: Number.isFinite(bug.line) ? bug.line : null,
      detail: bug.description || '',
      origin: { lane: 'audit', id: bug.id || null, head_sha: auditSha, historical: historicalAudit },
      verification_score: bug.verification_score ?? null,
      verified: bug.verified ?? null,
      // Preserve review scope and lifecycle tracking without overwriting finding.origin or leaking private verifier responses.
      lifecycle: bug.lifecycle ?? null,
      worsened: bug.worsened === true,
      worsening_reason: bug.worsening_reason ?? null,
      first_seen: publicOrigin(bug.origin),
      verification_protocol: bug.verification_protocol && typeof bug.verification_protocol === 'object' ? {
        status: bug.verification_protocol.status ?? null,
        reason: bug.verification_protocol.reason ?? null,
        semantic_verification: bug.verification_protocol.semantic_verification ?? null,
      } : null,
    });
  }
  const boundaryLoaded = laneLoaded.boundary;
  const boundarySha = boundaryResults?.scope?.head_sha || null;
  const historicalBoundary = isHistoricalLane('boundary', boundarySha, true);
  for (const finding of (boundaryLoaded ? boundaryResults.findings : [])) {
    if (!finding || typeof finding !== 'object') continue;
    const baseTitle = finding.title || 'Boundary finding';
    const detail = [
      finding.boundary ? `Boundary: ${finding.boundary}` : null,
      finding.trace || null,
    ].filter(Boolean).join(' — ');
    findings.push({
      title: historicalBoundary
        ? `Historical boundary (${boundarySha || 'unknown SHA'}): ${baseTitle}`
        : baseTitle,
      severity: SEV_RANK[finding.severity] !== undefined ? finding.severity : 'medium',
      evidence: finding.evidence === 'measured' ? 'measured' : 'reasoned',
      source: historicalBoundary ? 'boundary-historical' : 'boundary',
      route: null,
      file: finding.file || null,
      line: Number.isFinite(finding.line) ? finding.line : null,
      detail,
      origin: { lane: 'boundary', id: finding.id || null, head_sha: boundarySha, historical: historicalBoundary },
    });
  }
  const logicSha = logicResults?.scope?.head_sha || logicResults?.head_sha || null;
  const historicalLogic = isHistoricalLane('logic', logicSha, false);
  for (const candidate of (logicResults && Array.isArray(logicResults.candidates) ? logicResults.candidates : [])) {
    if (!candidate || typeof candidate !== 'object') continue;
    const obligations = new Map(
      (Array.isArray(candidate.obligations) ? candidate.obligations : [])
        .filter((o) => o && typeof o === 'object')
        .map((o) => [o.id, o])
    );
    for (const finding of (Array.isArray(candidate.findings) ? candidate.findings : [])) {
      if (!finding || typeof finding !== 'object') continue;
      const obligation = obligations.get(finding.obligation_id);
      const detail = [
        obligation && obligation.statement ? `Obligation: ${obligation.statement}` : null,
        finding.counterexample ? `Counterexample: ${finding.counterexample}` : null,
      ].filter(Boolean).join(' — ');
      const baseTitle = `${candidate.name || candidate.id || 'Logic candidate'}: ${finding.kind || 'logic finding'}`;
      findings.push({
        title: historicalLogic ? `Historical logic (${logicSha || 'stale lane'}): ${baseTitle}` : baseTitle,
        severity: SEV_RANK[finding.severity] !== undefined ? finding.severity : 'medium',
        evidence: finding.evidence === 'measured' ? 'measured' : 'reasoned',
        source: historicalLogic ? 'logic-historical' : 'logic',
        route: null,
        file: finding.file || (Array.isArray(candidate.files) ? candidate.files[0] : null) || null,
        line: Number.isFinite(finding.line) ? finding.line : null,
        detail,
        origin: { lane: 'logic', id: finding.id || null, head_sha: logicSha, historical: historicalLogic },
      });
    }
  }
  for (const conflict of (logicResults && Array.isArray(logicResults.contract_conflicts) ? logicResults.contract_conflicts : [])) {
    if (!conflict || typeof conflict !== 'object') continue;
    const refs = [conflict.source, ...(Array.isArray(conflict.sources) ? conflict.sources : [])].filter(Boolean);
    const refText = ref => typeof ref === 'string' ? ref : JSON.stringify(ref);
    const firstFile = refs.find(ref => ref && typeof ref === 'object' && typeof ref.file === 'string');
    const baseTitle = 'Contract conflict: ' + (conflict.description || 'Unresolved sources');
    findings.push({ title: historicalLogic ? `Historical logic (${logicSha || 'stale lane'}): ${baseTitle}` : baseTitle,
      severity: 'medium', evidence: 'reasoned', source: historicalLogic ? 'logic-historical' : 'logic', kind: 'contract-conflict',
      status: 'unresolved', route: null, file: conflict.file || (firstFile && firstFile.file) || null, line: null,
      detail: refs.map(refText).join(' — '), origin: { lane: 'logic', id: conflict.candidate_id || null, head_sha: logicSha, historical: historicalLogic } });
  }
  const processSha = processResults?.scope?.head_sha || processResults?.head_sha || null;
  const historicalProcess = isHistoricalLane('process', processSha, false);
  for (const unit of (processResults && Array.isArray(processResults.units) ? processResults.units : [])) {
    if (!unit || typeof unit !== 'object' || unit.verdict === 'unchanged') continue;
    const actions = Array.isArray(unit.actions) ? unit.actions : [];
    const measured = actions.length > 0 && actions.every((a) => a && a.evidence === 'measured');
    const surprise = actions.some((a) => a && a.surprise);
    const baseTitle = `${unit.kind || 'unit'} ${unit.ref || unit.id || ''}: ${unit.verdict || 'changed'}`.trim();
    findings.push({
      title: historicalProcess ? `Historical process (${processSha || 'stale lane'}): ${baseTitle}` : baseTitle,
      // The producer already grades these. Deriving severity from the verdict
      // instead discarded that: on a real run, 30 units declared
      // ('behavior-changed', 'high') were emitted as 'medium' and buried in the
      // middle band, where a reviewer triaging by severity skips them.
      severity: unit.impacted_backend && unit.impacted_backend.severity
        ? unit.impacted_backend.severity
        : (unit.verdict === 'new-error' || surprise ? 'high' : 'medium'),
      evidence: measured ? 'measured' : 'reasoned',
      source: historicalProcess ? 'process-historical' : 'process',
      route: null,
      file: unit.file || null,
      line: null,
      detail: actions.map((a) => a && a.delta).filter(Boolean).join('; ') || (unit.verdict || ''),
      origin: { lane: 'process', id: unit.id || null, head_sha: processSha, historical: historicalProcess },
    });
  }
  const visualSha = visual?.scope?.head_sha || visual?.head_sha || null;
  const historicalVisual = isHistoricalLane('visual', visualSha, false);
  for (const t of (visual && Array.isArray(visual.tests) ? visual.tests : [])) {
    if (!t || typeof t !== 'object') continue;
    // Bootstrap contracts also contain STALE inventory placeholders. A real
    // execution supplies a duration (including zero) or a failure reason;
    // a discovered screenshot alone does not establish that this test ran.
    const observedStale = t.status === 'STALE' && (Number.isFinite(t.duration_ms)
      || (typeof t.failure_reason === 'string' && t.failure_reason.trim().length > 0));
    if (t.status === 'FAIL' || t.status === 'ERROR' || observedStale) {
      const declarationError = t.status === 'ERROR' && !!t.manifest_error;
      const baseTitle = `${t.name || t.id || 'visual test'}: ${t.status}`;
      const baseSource = t.status === 'ERROR' ? (declarationError ? 'declaration' : 'tooling') : 'browser';
      findings.push({
        title: historicalVisual ? `Historical visual (${visualSha || 'stale lane'}): ${baseTitle}` : baseTitle,
        severity: t.status === 'FAIL' ? 'high' : 'medium',
        // Manifest validation is static; an ERROR without it records a tool
        // failure. Neither is a measured observation about the product page.
        evidence: declarationError ? 'reasoned' : 'measured',
        source: historicalVisual ? `${baseSource}-historical` : baseSource,
        route: t.url || null,
        file: null,
        line: null,
        detail: declarationError ? t.manifest_error : (t.failure_reason || ''),
        origin: { lane: 'visual', id: t.id || null, head_sha: visualSha, historical: historicalVisual },
      });
    }
    for (const err of (Array.isArray(t.browser_errors) ? t.browser_errors : [])) {
      if (!err || err.level !== 'error') continue;
      findings.push({
        title: historicalVisual ? `Historical visual (${visualSha || 'stale lane'}): Browser console error` : 'Browser console error',
        severity: 'medium',
        evidence: 'measured',
        source: historicalVisual ? 'browser-historical' : 'browser',
        route: t.url || null,
        file: null,
        line: null,
        detail: err.text || '',
        origin: { lane: 'visual', id: t.id || null, head_sha: visualSha, historical: historicalVisual },
      });
    }
  }
  // Only a crawl predating an existing run whose crawl lane did not run
  // is historical; a standalone or newer crawl remains current evidence.
  const historicalCrawl = !!runData && runData.lanes?.crawl?.status !== 'ran'
    && Date.parse(crawlResults?.timestamp) < Date.parse(runData.timestamp);
  for (const b of (crawlResults && Array.isArray(crawlResults.broken) ? crawlResults.broken : [])) {
    if (!b || typeof b !== 'object') continue;
    findings.push({
      title: `${historicalCrawl ? `Historical crawl (${crawlResults.timestamp || 'date unknown'}): ` : ''}Missing local resource (${b.tag || 'asset'})`,
      severity: b.tag === 'a' ? 'medium' : 'high',
      evidence: 'measured',
      source: 'crawler',
      route: b.found_on || null,
      file: null,
      line: null,
      detail: `${b.url} → HTTP ${b.status}`,
      origin: { lane: 'crawl', id: b.url || null, timestamp: crawlResults.timestamp || null, historical: historicalCrawl },
    });
  }
  for (const t of (fixManifest && Array.isArray(fixManifest.tests) ? fixManifest.tests : [])) {
    if (!t || !Array.isArray(t.annotations) || t.annotations.length === 0) continue;
    findings.push({
      title: `Human annotation on ${t.test || 'test'}`,
      severity: 'medium',
      evidence: 'manual',
      source: 'human',
      route: t.url || null,
      file: null,
      line: null,
      detail: `${t.annotations.length} annotated region(s) on ${t.screenshot || 'screenshot'}`,
      origin: { lane: 'human', id: t.test || null },
    });
  }
  findings.sort((a, b) => (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9));
  findings.forEach((f, i) => { f.id = 'SG-' + String(i + 1).padStart(3, '0'); });
  const tally = (key) => findings.reduce((m, f) => { m[f[key]] = (m[f[key]] || 0) + 1; return m; }, {});
  const publicProofRef = (ref) => {
    if (typeof ref === 'string') return ref;
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return null;
    const out = {};
    for (const k of ['run_id', 'fix_commit', 'commit', 'ref', 'url']) {
      if (typeof ref[k] === 'string' && ref[k]) out[k] = ref[k];
    }
    return Object.keys(out).length ? out : null;
  };
  const publicLifecycleItem = (item) => {
    if (!item || typeof item !== 'object') return null;
    const out = {};
    for (const k of ['id', 'file', 'line', 'title', 'severity', 'category', 'subcategory', 'cause_id', 'symbol', 'fingerprint', 'lifecycle', 'worsening_reason']) {
      if (item[k] !== undefined) out[k] = item[k];
    }
    if (item.ambiguous_match === true) out.ambiguous_match = true;
    if (item.worsened === true) out.worsened = true;
    if (item.origin !== undefined) out.origin = publicOrigin(item.origin);
    if (item.proof_ref !== undefined) {
      const pr = publicProofRef(item.proof_ref);
      if (pr !== null) out.proof_ref = pr;
    }
    return out;
  };
  return {
    schema_version: '1.0',
    generated: new Date().toISOString(),
    findings,
    boundary_loaded: boundaryLoaded && !historicalBoundary,
    lane_loaded: {
      audit: laneLoaded.audit && !historicalAudit,
      boundary: boundaryLoaded && !historicalBoundary,
      logic: laneLoaded.logic && !historicalLogic,
      process: laneLoaded.process && !historicalProcess,
      visual: laneLoaded.visual && !historicalVisual,
      crawl: laneLoaded.crawl && !historicalCrawl,
    },
    audit_lifecycle: audit && typeof audit === 'object' && (audit.summary?.lifecycle || Array.isArray(audit.fixed_since_last_run) || Array.isArray(audit.not_rechecked_items))
      ? {
          historical: historicalAudit,
          head_sha: auditSha,
          summary: audit.summary?.lifecycle || null,
          fixed_since_last_run: Array.isArray(audit.fixed_since_last_run) ? audit.fixed_since_last_run.map(publicLifecycleItem).filter(Boolean) : [],
          not_rechecked_items: Array.isArray(audit.not_rechecked_items) ? audit.not_rechecked_items.map(publicLifecycleItem).filter(Boolean) : [],
        }
      : null,
    summary: { total: findings.length, by_severity: tally('severity'), by_evidence: tally('evidence'), by_source: tally('source') },
  };
}

// ── Main ──
console.log('Building Visual review page...');

mkdirSync(SCREENSHOTS_DIR, { recursive: true });

const visualResults = parseVisualResults();
if (visualResults.error) {
  console.warn(`  WARN: ${visualResults.error}`);
}
// The producer's document, read before anything is written: the source both
// for the findings projection and for the preserve-mode rewrite below.
const visualRawForFindings = readJsonSafe(VISUAL_RESULTS_PATH);
const report = mergeStatusSources(visualResults, parseReport());
const regressions = parseRegressions();
const tests = collectTests();

console.log(`  Found ${tests.length} test manifests`);

mergeStatus(tests, report, regressions);

const passCount = tests.filter(t => t.status === 'PASS').length;
const failCount = tests.filter(t => t.status === 'FAIL').length;
const errorCount = tests.filter(t => t.status === 'ERROR').length;
const staleCount = tests.filter(t => t.status === 'STALE').length;
const skippedCount = tests.filter(t => t.status === 'SKIPPED').length;

// Run counters belong to the recorded results, independently of today's
// manifest inventory. Keep this projection out of the producer contract.
const lastRunTests = visualResults.source === 'json'
  ? (visualRawForFindings.tests || []).filter(test => test && typeof test === 'object')
  : Object.entries(report.statusMap).map(([id, status]) => ({ id, status }));
const lastRunSummary = { total: lastRunTests.length, pass: 0, fail: 0, error: 0, stale: 0, skipped: 0 };
for (const test of lastRunTests) lastRunSummary[displayStatus(test.status, test.id || test.manifest).toLowerCase()]++;
lastRunSummary.passRate = lastRunSummary.total ? lastRunSummary.pass / lastRunSummary.total * 100 : 0;
const inventoryIds = new Set(tests.map(test => test.id));
const slugCounts = new Map();
for (const test of tests) {
  const slug = test.id.split('/').pop();
  slugCounts.set(slug, (slugCounts.get(slug) || 0) + 1);
}
const orphanedResults = lastRunTests.filter(test => !visualResultKeys(test).some(key =>
  inventoryIds.has(key) || (!key.includes('/') && slugCounts.get(key) === 1)
)).map(test => ({ id: test.id || test.manifest || '(unknown test)', status: test.status }));

const data = {
  generated: new Date().toISOString(),
  summary: {
    total: tests.length,
    pass: passCount,
    fail: failCount,
    error: errorCount,
    stale: staleCount,
    skipped: skippedCount,
    passRate: tests.length > 0 ? (passCount / tests.length) * 100 : 0,
    lastRun: report.lastRun || new Date().toISOString().split('T')[0],
  },
  lastRunSummary: visualResults.source === 'json' || lastRunTests.length ? lastRunSummary : null,
  orphanedResults,
  categories: [...new Set(tests.map(t => t.category))],
  tests,
  visualResultsSource: visualResults.source,
  visualResultsError: visualResults.error || null,
  // Track last fix-manifest timestamp to detect "updated" screenshots
  lastFixTimestamp: existsSync(join(RESULTS_DIR, 'fix-manifest.json'))
    ? statSync(join(RESULTS_DIR, 'fix-manifest.json')).mtimeMs : 0,
};

reportUnknownStatuses();

if (visualResults.source === 'invalid') {
  // The artifact this build is reporting a fault in is the only evidence of
  // that fault. Rewriting it would erase what the producer actually emitted.
  console.warn(`  WARN: ${VISUAL_RESULTS_PATH} left untouched — fix or delete it, then re-run the producer.`);
} else {
  writeFileSync(VISUAL_RESULTS_PATH, JSON.stringify(buildVisualResultsContract(data, report, visualRawForFindings), null, 2), 'utf8');
}

console.log(`  Status: ${passCount} pass, ${failCount} fail, ${errorCount} error, ${staleCount} stale, ${skippedCount} skipped`);
console.log(`  Screenshots matched: ${tests.filter(t => t.screenshot).length}/${tests.length}`);
if (visualResults.source !== 'invalid') console.log(`  Visual results: ${VISUAL_RESULTS_PATH}`);

// ── Collect recorded manifests ──
const MANIFESTS_DIR = join(ROOT, 'manifests');
const recordedTests = [];
if (existsSync(MANIFESTS_DIR)) {
  for (const file of readdirSync(MANIFESTS_DIR).filter(f => f.endsWith('.yaml'))) {
    try {
      const text = readFileSync(join(MANIFESTS_DIR, file), 'utf8');
      const manifest = yamlParse(text);
      if (!manifest.name) continue;
      const steps = Array.isArray(manifest.steps) ? manifest.steps : [];
      const stepCount = steps.filter(s => s.action !== 'screenshot').length;
      const checkCount = steps.filter(s => s.action === 'assert_text' || s.action === 'llm-check').length;
      const openStep = steps.find(s => s.action === 'open');
      const testUrl = openStep ? (openStep.url || '').replace('{base_url}', '') : '';
      const slug = file.replace('.yaml', '');
      recordedTests.push({
        id: 'recorded/' + slug,
        file,
        name: manifest.name,
        description: manifest.description || '',
        source: manifest.source || 'recorded',
        recordedAt: manifest.recorded_at || null,
        stepCount,
        checkCount,
        url: testUrl,
        status: null,
        summary: steps
          .filter(s => ['open', 'click', 'fill', 'assert_text', 'llm-check', 'upload'].includes(s.action))
          .slice(0, 5)
          .map(s => s.action + ': ' + (s.target || s.text || s.url || '').slice(0, 40))
          .join(' \u2192 '),
      });
    } catch (e) {
      console.warn('  Warning: could not parse ' + file + ': ' + e.message);
    }
  }
  console.log('  Found ' + recordedTests.length + ' recorded manifests');
}

// ── Collect process-check results (sg-process-check → Process tab) ──
let processResults = null;
if (existsSync(PROCESS_RESULTS_PATH)) {
  try {
    const parsed = JSON.parse(readFileSync(PROCESS_RESULTS_PATH, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      processResults = parsed;
      console.log('  Process check results: found');
    } else {
      console.warn('  WARN: process-results.json is not a JSON object — Process tab shows its empty state');
    }
  } catch (e) {
    console.warn(`  WARN: process-results.json is invalid JSON (${e.message}) — Process tab shows its empty state`);
  }
}

// ── Collect logic-audit results (sg-logic-audit → Logic tab) ──
let logicResults = null;
if (existsSync(LOGIC_RESULTS_PATH)) {
  try {
    const parsed = JSON.parse(readFileSync(LOGIC_RESULTS_PATH, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      logicResults = parsed;
      console.log('  Logic audit results: found');
    } else {
      console.warn('  WARN: logic-results.json is not a JSON object — Logic tab shows its empty state');
    }
  } catch (e) {
    console.warn(`  WARN: logic-results.json is invalid JSON (${e.message}) — Logic tab shows its empty state`);
  }
}

// Optional advisory pre-review artifact: malformed input remains visibly incomplete.
let preReviewResults = null;
const preReviewPath = join(RESULTS_DIR, 'prereview-results.json');
if (existsSync(preReviewPath)) {
  try {
    const parsed = JSON.parse(readFileSync(preReviewPath, 'utf8'));
    if (!parsed || parsed.schema_version !== '1.0' || typeof parsed.request !== 'string' ||
        !['completed', 'partial', 'error'].includes(parsed.status) ||
        !Array.isArray(parsed.candidates) || parsed.candidates.some(c => !c || typeof c !== 'object' ||
          typeof c.reference !== 'string' || typeof c.justification !== 'string' ||
          !['use', 'configure', 'extend', 'create', 'none', 'undetermined'].includes(c.decision)) ||
        ['interfaces', 'usages', 'contract_conflicts', 'questions', 'uncovered', 'search_scope'].some(k =>
          !Array.isArray(parsed[k]) || parsed[k].some(v => !v || typeof v !== 'object' || Array.isArray(v))) ||
        ['interfaces', 'usages'].some(k => parsed[k].some(v => typeof v.reference !== 'string' || !v.reference ||
          typeof v.description !== 'string' || !v.description || typeof v.applicability !== 'string' ||
          !['declared', 'observed-expectation', 'observed', 'assumed'].includes(v.source_kind) ||
          !['reasoned', 'measured'].includes(v.evidence))) ||
        ['contract_conflicts', 'questions', 'uncovered'].some(k => parsed[k].some(v =>
          typeof v.description !== 'string' || !v.description)) ||
        parsed.search_scope.some(v => v.state !== undefined && !['not-found', 'absent-in-scope', 'inaccessible', 'not-active', 'unsuitable'].includes(v.state)) ||
        !parsed.context || !Array.isArray(parsed.context.selected_references) || parsed.context.transmission !== 'not observable') {
      throw new Error('unsupported or incomplete pre-review schema');
    }
    preReviewResults = parsed;
    if (parsed.status === 'completed' && (parsed.candidates.some(c => c.decision === 'undetermined') || parsed.uncovered.length)) {
      preReviewResults = { ...parsed, status: 'partial' };
    }
  } catch (e) {
    preReviewResults = { status: 'error', request: 'Pre-review result could not be read', candidates: [], uncovered: [{ description: e.message }] };
    console.warn('  WARN: prereview-results.json: ' + e.message);
  }
}

// ── Build the unified findings projection + lane availability ──
const auditForFindings = readJsonSafe(AUDIT_RESULTS_PATH);
const boundaryResults = readJsonSafe(BOUNDARY_RESULTS_PATH);
const crawlResults = readJsonSafe(CRAWL_RESULTS_PATH);
const runData = readJsonSafe(RUN_JSON_PATH);
const fixManifestData = readJsonSafe(FIX_MANIFEST_PATH);
const findingsData = buildFindings({
  audit: auditForFindings,
  logicResults,
  boundaryResults,
  processResults,
  visual: visualRawForFindings,
  crawlResults,
  runData,
  fixManifest: fixManifestData,
});
writeFileSync(FINDINGS_PATH, JSON.stringify(findingsData, null, 2), 'utf8');
console.log(`  Findings: ${findingsData.summary.total} (evidence: ${JSON.stringify(findingsData.summary.by_evidence)})`);

// Build-time facts for the dashboard's dynamic default tab
data.laneAvailability = {
  findings: findingsData.summary.total,
  audit: !!auditForFindings,
  logic: !!logicResults,
  prereview: !!preReviewResults,
  process: !!processResults,
  visual: tests.some((t) => t.status && t.status !== 'STALE'),
  recorded: recordedTests.length,
};

// Escape once at the serialization boundary (B9): neutralize </script>
// injection and JS line separators when inlining data into the template.
function embedJson(value) {
  return JSON.stringify(value ?? null)
    .replace(/</g, '\\u003c')
    .replace(/[\u2028\u2029]/g, m => (m === '\u2028' ? '\\u2028' : '\\u2029'));
}

const template = getHtmlTemplate();
// Function replacement (B7) so `$&`/`$'` patterns in the data are not expanded.
const html = template
  .replace('"__PLACEHOLDER_VISUAL_DATA__"', () => embedJson(data))
  .replace('"__PLACEHOLDER_RECORDED_DATA__"', () => embedJson(recordedTests))
  .replace('"__PLACEHOLDER_PREREVIEW_DATA__"', () => embedJson(preReviewResults))
  .replace('"__PLACEHOLDER_LOGIC_DATA__"', () => embedJson(logicResults))
  .replace('"__PLACEHOLDER_PROCESS_DATA__"', () => embedJson(processResults))
  .replace('"__PLACEHOLDER_FINDINGS_DATA__"', () => embedJson(findingsData))
  .replace('"__PLACEHOLDER_RUN_DATA__"', () => embedJson(runData));
writeFileSync(OUTPUT_PATH, html, 'utf8');

console.log(`  Output: ${OUTPUT_PATH}`);

// ── Generate thumbnails (macOS sips, no dependency) ──
const THUMBS_DIR = resolve(join(RESULTS_DIR, 'thumbs'));
mkdirSync(THUMBS_DIR, { recursive: true });
let thumbCount = 0;
for (const t of tests) {
  if (!t.screenshot) continue;
  const src = join(RESULTS_DIR, t.screenshot);
  const thumbName = t.screenshot.replace('screenshots/', '');
  const dest = resolve(THUMBS_DIR, thumbName);
  // B17: refuse thumbnail destinations that escape the thumbs directory
  const destRel = relative(THUMBS_DIR, dest);
  if (destRel.startsWith('..') || isAbsolute(destRel)) {
    console.warn(`  WARN: skipping thumbnail for "${t.screenshot}" — name escapes the thumbs directory`);
    continue;
  }
  if (!existsSync(src)) continue;
  if (existsSync(dest) && statSync(dest).mtimeMs >= statSync(src).mtimeMs) { thumbCount++; continue; }
  try {
    // macOS: sips (built-in). Linux: convert (ImageMagick) or cp as fallback.
    if (process.platform === 'darwin') {
      execFileSync('sips', ['-Z', '400', src, '--out', dest], { stdio: 'pipe' });
    } else {
      try {
        execFileSync('convert', [src, '-resize', '400x>', dest], { stdio: 'pipe' });
      } catch {
        execFileSync('cp', [src, dest], { stdio: 'pipe' }); // no resize, just copy
      }
    }
    thumbCount++;
  } catch { /* thumbnail generation failed — grid uses full images */ }
}
console.log(`  Thumbnails: ${thumbCount}/${tests.filter(t => t.screenshot).length}`);

const personaReportCount = generatePersonaReports();
if (personaReportCount > 0) {
  console.log(`  Persona reports: ${personaReportCount} pages`);
}

// --serve: start HTTP server with PID file (--stop is handled at the top of the script)
if (process.argv.includes('--serve')) {
  // Kill a previously started server, then wait (up to ~2s) for it to exit
  // so the port is free before we listen (B10/B16).
  if (existsSync(PID_FILE)) {
    const oldPid = readServerPid();
    if (oldPid !== process.pid && pidExists(oldPid)) {
      try { process.kill(oldPid); } catch { /* already dead */ }
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && pidExists(oldPid)) {
        await new Promise(r => setTimeout(r, 100));
      }
    }
  }

  const http = await import('http');
  const { createReadStream, lstatSync, realpathSync, openSync, fstatSync, closeSync, constants } = await import('fs');
  const { extname, sep } = await import('path');

  const MIME = { '.html': 'text/html', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.css': 'text/css', '.js': 'text/javascript' };
  const portArg = process.argv.find(a => a.startsWith('--port='))?.split('=')[1];
  const PORT = portArg === undefined ? 8888 : Number(portArg);
  if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
    console.error(`Invalid --port value "${portArg}" — expected an integer between 0 and 65535.`);
    process.exit(1);
  }
  const HOST = process.argv.find(a => a.startsWith('--host='))?.split('=')[1] || '127.0.0.1';
  const RESULTS_ROOT = resolve(RESULTS_DIR);
  const RESULTS_REAL_ROOT = realpathSync(RESULTS_ROOT);
  if (HOST === '0.0.0.0') {
    console.warn('  WARN: --host=0.0.0.0 exposes the review server on your local network.');
  }

  // ── Monitor state (in-memory + persisted to JSON) ──
  let auditState = null;
  const MONITOR_PATH = join(RESULTS_DIR, 'audit-monitor.json');

  function persistMonitor() {
    if (auditState) writeFileSync(MONITOR_PATH, JSON.stringify(auditState, null, 2), 'utf8');
  }

  function monitorIdentityMismatch(data) {
    // Legacy clients may omit identity; reject only an explicit conflict with
    // the current run, before changing either memory or the persisted monitor.
    return ['run_id', 'base_sha'].some(field =>
      auditState?.[field] && data[field] && auditState[field] !== data[field]);
  }

  function normalizeMonitorId(value) {
    if (value === undefined || value === null) return null;
    const raw = String(value).trim();
    if (!raw) return null;
    const roundPrefixed = raw.match(/^r\d+[:_-](.+)$/i);
    return roundPrefixed ? roundPrefixed[1] : raw;
  }

  function monitorIdFrom(data) {
    return normalizeMonitorId(data?.agent_id ?? data?.zone_id ?? data?.id);
  }

  function monitorAliasesFor(data, canonicalId) {
    const aliases = new Set();
    for (const value of [data?.agent_id, data?.zone_id, data?.id]) {
      if (value !== undefined && value !== null && String(value).trim()) aliases.add(String(value).trim());
    }
    if (canonicalId) aliases.add(`r1:${canonicalId}`);
    return [...aliases].filter(alias => alias !== canonicalId);
  }

  function existingMonitorKey(canonicalId) {
    if (!auditState?.agents) return canonicalId;
    if (auditState.agents[canonicalId]) return canonicalId;
    for (const [key, agent] of Object.entries(auditState.agents)) {
      if (normalizeMonitorId(key) === canonicalId || monitorIdFrom(agent) === canonicalId) return key;
    }
    return canonicalId;
  }

  function readBody(req, maxBytes = 5 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      let body = '';
      let size = 0;
      let tooLarge = false;
      req.on('data', chunk => {
        if (tooLarge) return;
        size += chunk.length;
        if (size > maxBytes) {
          // Pause (do not destroy) so the caller can still send a 413 response.
          tooLarge = true;
          req.pause();
          reject(new Error('Payload too large'));
          return;
        }
        body += chunk;
      });
      req.on('end', () => {
        if (tooLarge) return;
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
      req.on('error', err => { if (!tooLarge) reject(err); });
    });
  }

  function resolveServedPath(requestUrl) {
    let pathname;
    try {
      const rawPath = String(requestUrl || '/').split('?')[0].split('#')[0] || '/';
      pathname = rawPath === '/' ? '/review.html' : rawPath;
      pathname = decodeURIComponent(pathname);
    } catch {
      return { error: 'Bad request path', status: 400 };
    }

    const target = resolve(RESULTS_ROOT, pathname.replace(/^\/+/, ''));
    const rel = relative(RESULTS_ROOT, target);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return { error: 'Forbidden', status: 403 };
    }
    return { path: target };
  }

  function openServedFile(filePath) {
    let fileStat, realPath;
    try {
      // Anchor at the physical root, including when a system temp path has an alias.
      let current = RESULTS_REAL_ROOT;
      fileStat = lstatSync(current);
      if (fileStat.isSymbolicLink()) return { error: 'Forbidden', status: 403 };
      for (const component of relative(RESULTS_ROOT, filePath).split(sep).filter(Boolean)) {
        current = join(current, component);
        fileStat = lstatSync(current);
        if (fileStat.isSymbolicLink()) return { error: 'Forbidden', status: 403 };
      }
      if (!fileStat.isFile()) return { error: 'Forbidden', status: 403 };
      realPath = realpathSync(current);
      const rel = relative(RESULTS_REAL_ROOT, realPath);
      if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return { error: 'Forbidden', status: 403 };
      }
    } catch {
      return { error: 'Not found', status: 404 };
    }

    let fd;
    try {
      fd = openSync(realPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const opened = fstatSync(fd);
      // Verify the opened descriptor, then stream it without reopening a pathname.
      // A component replaced between validation and open must not select another file.
      if (!opened.isFile() || opened.dev !== fileStat.dev || opened.ino !== fileStat.ino) {
        throw Object.assign(new Error('Forbidden'), { code: 'UNSAFE_STATIC_FILE' });
      }
      return { fd };
    } catch (error) {
      if (fd !== undefined) closeSync(fd);
      const forbidden = error.code === 'ELOOP' || error.code === 'UNSAFE_STATIC_FILE';
      return { error: forbidden ? 'Forbidden' : 'Internal server error', status: forbidden ? 403 : 500 };
    }
  }

  // ── Origin policy (B3): no wildcard CORS on a server with writable endpoints.
  // Allowed: requests without an Origin header (same-origin navigations, curl,
  // Node clients) and browser requests originating from this server itself.
  // Trust the configured listener and concrete local socket address, never a
  // request-supplied Host or forwarded header, when establishing local origins.
  let actualPort = PORT; // updated on listen (supports --port=0)
  const sessionToken = randomBytes(32).toString('hex');
  function trustedAuthorities(req) {
    const localAddress = req.socket.localAddress?.replace(/^::ffff:/, '');
    return new Set(['127.0.0.1', 'localhost', HOST, localAddress].filter(Boolean).flatMap(host => {
      const hostname = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
      const url = new URL(`http://${hostname}:${actualPort}`);
      return [url.host, `${url.hostname}:${actualPort}`];
    }));
  }
  function originAllowed(req) {
    let authorities;
    try {
      authorities = trustedAuthorities(req);
    } catch {
      return false; // Unparseable authorities (including scoped IPv6) fail closed.
    }
    if (!authorities.has(req.headers.host)) return false;
    const origin = req.headers.origin;
    if (origin === undefined) return true; // local navigations and native clients
    return [...authorities].some(authority => origin === new URL(`http://${authority}`).origin);
  }
  function corsHeaders(req) {
    const origin = req.headers.origin;
    if (!origin || !originAllowed(req)) return {};
    return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': 'Content-Type, X-ShipGuard-Session' };
  }

  const server = http.createServer(async (req, res) => {
    if (!originAllowed(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Untrusted request origin or host' }));
      return;
    }
    const CORS = corsHeaders(req);

    // A custom header proves access to this process's session. It is never
    // embedded in generated files, cookies, URLs, or server logs.
    if (req.method === 'POST' && req.headers['x-shipguard-session'] !== sessionToken) {
      res.writeHead(403, { 'Content-Type': 'application/json', ...CORS });
      res.end(JSON.stringify({ error: 'Invalid review session' }));
      return;
    }

    if (req.method === 'GET' && req.url === '/api/session') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', ...CORS });
      res.end(JSON.stringify({ token: sessionToken }));
      return;
    }

    if (req.method === 'GET' && req.url === '/favicon.ico') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }

    // ── GET /health ──
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...CORS });
      res.end(JSON.stringify({ status: 'ok', results_dir: RESULTS_DIR, audit_active: !!auditState }));
      return;
    }

    // ── POST /api/monitor/audit-start ──
    if (req.method === 'POST' && req.url === '/api/monitor/audit-start') {
      try {
        const data = await readBody(req);
        auditState = {
          ...data,
          agents: {},
          status: 'running',
          started_at: data.timestamp || new Date().toISOString(),
        };
        // Pre-populate agents from zones
        for (const z of (data.zones || [])) {
          const id = monitorIdFrom(z);
          if (!id) continue;
          auditState.agents[id] = {
            ...(auditState.agents[id] || {}),
            id,
            agent_id: id,
            zone_id: id,
            aliases: monitorAliasesFor(z, id),
            status: 'pending',
            paths: z.paths,
            file_count: z.file_count,
          };
        }
        persistMonitor();
        res.writeHead(200, { 'Content-Type': 'application/json', ...CORS });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json', ...CORS });
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }

    // ── POST /api/monitor/agent-update ──
    if (req.method === 'POST' && req.url === '/api/monitor/agent-update') {
      try {
        const data = await readBody(req);
        if (monitorIdentityMismatch(data)) {
          res.writeHead(409, { 'Content-Type': 'application/json', ...CORS });
          res.end(JSON.stringify({ error: 'monitor event does not match the current audit' }));
          return;
        }
        if (!auditState) {
          auditState = { agents: {}, status: 'running', started_at: new Date().toISOString() };
        }
        const id = monitorIdFrom(data);
        if (!id) {
          res.writeHead(400, { 'Content-Type': 'application/json', ...CORS });
          res.end(JSON.stringify({ error: 'agent update missing id, agent_id, or zone_id' }));
          return;
        }
        const key = existingMonitorKey(id);
        const previous = auditState.agents[key] || {};
        const aliases = new Set([...(previous.aliases || []), ...monitorAliasesFor(data, id)]);
        auditState.agents[id] = {
          ...previous,
          ...data,
          id,
          agent_id: id,
          zone_id: normalizeMonitorId(data.zone_id ?? previous.zone_id ?? id),
          aliases: [...aliases].filter(alias => alias !== id),
        };
        if (key !== id) delete auditState.agents[key];
        if (auditState.status === 'paused_quota' && data.status === 'started') {
          auditState.status = 'running';
          auditState.resumed_at = data.started_at || new Date().toISOString();
        }
        persistMonitor();
        res.writeHead(200, { 'Content-Type': 'application/json', ...CORS });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json', ...CORS });
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }

    // ── POST /api/monitor/audit-complete ──
    if (req.method === 'POST' && req.url === '/api/monitor/audit-complete') {
      try {
        const data = await readBody(req);
        if (monitorIdentityMismatch(data)) {
          res.writeHead(409, { 'Content-Type': 'application/json', ...CORS });
          res.end(JSON.stringify({ error: 'monitor event does not match the current audit' }));
          return;
        }
        if (data.status !== undefined && data.status !== 'completed' && data.status !== 'paused_quota') {
          res.writeHead(400, { 'Content-Type': 'application/json', ...CORS });
          res.end(JSON.stringify({ error: 'audit completion status must be completed or paused_quota' }));
          return;
        }
        const status = data.status === 'paused_quota' ? 'paused_quota' : 'completed';
        if (!auditState) {
          auditState = { agents: {}, started_at: data.timestamp || new Date().toISOString() };
        }
        auditState.status = status;
        if (data.run_id) auditState.run_id = data.run_id;
        if (data.base_sha) auditState.base_sha = data.base_sha;
        if (status === 'paused_quota') {
          auditState.paused_at = data.timestamp || new Date().toISOString();
          auditState.reset_at = data.reset_at || null;
          delete auditState.completed_at;
        } else {
          auditState.completed_at = data.timestamp || new Date().toISOString();
        }
        persistMonitor();
        res.writeHead(200, { 'Content-Type': 'application/json', ...CORS });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json', ...CORS });
        res.end(JSON.stringify({ error: e.message }));
      }
      return;
    }

    // ── GET /api/monitor/status ──
    if (req.method === 'GET' && req.url === '/api/monitor/status') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...CORS });
      res.end(JSON.stringify(auditState || { status: 'idle' }));
      return;
    }

    // POST /save-manifest — save fix manifest from review page
    if (req.method === 'POST' && req.url === '/save-manifest') {
      try {
        const data = await readBody(req);
        // Server-side schema validation (B3): fix-manifest export contract
        const validShape = data && typeof data === 'object' && !Array.isArray(data)
          && data.action === 'validate-and-fix'
          && Array.isArray(data.tests)
          && data.tests.every(t => t && typeof t === 'object' && typeof t.test === 'string');
        if (!validShape) {
          res.writeHead(400, { 'Content-Type': 'application/json', ...CORS });
          res.end(JSON.stringify({ error: "Invalid manifest: expected { action: 'validate-and-fix', tests: [{ test: string, ... }] }" }));
          return;
        }
        const manifestPath = join(RESULTS_DIR, 'fix-manifest.json');
        writeFileSync(manifestPath, JSON.stringify(data, null, 2), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json', ...CORS });
        res.end(JSON.stringify({ ok: true, path: manifestPath }));
      } catch (e) {
        const tooLarge = e && e.message === 'Payload too large';
        res.writeHead(tooLarge ? 413 : 400, { 'Content-Type': 'application/json', ...CORS });
        // Send the response first, then drop the oversized upload (r1-z02-012).
        res.end(JSON.stringify({ error: tooLarge ? 'Payload too large (max 5 MB)' : e.message }), () => {
          if (tooLarge) req.destroy();
        });
      }
      return;
    }
    if (req.method === 'OPTIONS') {
      if (!originAllowed(req)) { res.writeHead(403); res.end(); return; }
      res.writeHead(204, CORS);
      res.end();
      return;
    }

    // ── Static files: GET/HEAD only (B18) ──
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Allow': 'GET, HEAD', ...CORS });
      res.end('Method not allowed');
      return;
    }
    const served = resolveServedPath(req.url);
    if (served.error) { res.writeHead(served.status); res.end(served.error); return; }
    const filePath = served.path;
    const opened = openServedFile(filePath);
    if (opened.error) { res.writeHead(opened.status); res.end(opened.error); return; }
    const ext = extname(filePath);
    const noCache = { 'Cache-Control': 'no-cache, no-store, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0' };
    const stream = createReadStream(filePath, { fd: opened.fd, autoClose: true });
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', ...noCache });
    stream.pipe(res);
    stream.on('error', () => {
      // B2: a failing read must not crash the server
      stream.destroy();
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal server error');
      } else {
        res.destroy();
      }
    });
  });

  // B10: fail cleanly when the port is taken instead of throwing a stack trace
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`  Error: port ${PORT} busy — pass --port=<other> or run /sg-visual-review-stop`);
    } else {
      console.error(`  Server error: ${err && err.message ? err.message : err}`);
    }
    process.exit(1);
  });

  server.listen(PORT, HOST, () => {
    const addr = server.address();
    actualPort = addr && typeof addr === 'object' ? addr.port : PORT;
    // PID file contains two lines: <pid>\n<port> (used by /sg-visual-review-stop)
    writeFileSync(PID_FILE, `${process.pid}\n${actualPort}\n`, 'utf8');
    console.log(`  Server: http://${HOST}:${actualPort} (PID ${process.pid})`);
    console.log('  Stop: node visual-tests/build-review.mjs --stop  (or /sg-visual-review-stop)');
  });
} else {
  console.log('  Tip: --serve to start, --stop to stop');
  console.log('Done.');
}
