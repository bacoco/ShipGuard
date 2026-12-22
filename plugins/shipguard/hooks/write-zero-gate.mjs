import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { enabled } from './lib/dialogue-check.mjs';

export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'Bash', 'shell', 'exec_command', 'local_shell'];
export const SHELL_TOOLS = ['Bash', 'shell', 'exec_command', 'local_shell'];
export const LIMITS = { entries: 200000, files: 400, commits: 50, day: 86400000 };
const PATCH = '*** Begin Patch';
const SCHEMA = 'shipguard/zero-comment-gate/1';
const gatePath = resolve(import.meta.dirname, '../cli/zero-comment-gate.mjs');
const texts = JSON.parse(readFileSync(join(import.meta.dirname, 'write-zero-gate-messages.json'), 'utf8'));
const say = (key, values = {}) => texts[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
const snapshots = join(tmpdir(), 'shipguard-write-gate');
const quiet = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
const git = (cwd, args, options = {}) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: quiet, maxBuffer: 256 * 1024 * 1024, ...options });

export function patchFiles(text) {
  const kept = new Map();
  let last = null;
  for (const line of text.split('\n')) {
    const [, action, path] = /^\*\*\* (Add File|Update File|Move to|Delete File): (.+)$/.exec(line) ?? [];
    if (!action) continue;
    if (action === 'Move to') {
      if (last) kept.set(last, false);
      kept.set(path, true);
    } else kept.set(path, action !== 'Delete File');
    last = action === 'Update File' ? path : null;
  }
  return [...kept].filter(([, present]) => present).map(([path]) => path);
}

export function workRoot(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  return top.status === 0 ? top.stdout.trim() : resolve(cwd);
}

export function changedSince(root, since) {
  const files = [], repositories = [], directories = [];
  let entries = 0, truncated = false;
  const visit = directory => {
    try { if (statSync(directory, { bigint: true }).ctimeNs >= since) directories.push(directory); } catch {}
    let items;
    try { items = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    if (items.some(item => item.name === '.git')) repositories.push(directory);
    for (const item of items) {
      if (++entries > LIMITS.entries) { truncated = true; return; }
      const path = join(directory, item.name);
      if (item.name === '.git') {
        if (item.isDirectory()) visit(join(path, 'hooks'));
      } else if (item.isDirectory()) visit(path);
      else if (item.isFile()) {
        try { if (statSync(path, { bigint: true }).ctimeNs >= since) files.push(path); } catch {}
      }
    }
  };
  visit(root);
  return { files, repositories, directories, truncated };
}

function owner(path, repositories) {
  return repositories.filter(root => path.startsWith(root + sep)).sort((a, b) => b.length - a.length)[0] ?? null;
}

export function ignoredFiles(files, repositories) {
  const ignored = new Set();
  for (const root of repositories) {
    const mine = files.filter(path => owner(path, repositories) === root && !path.includes(`${sep}.git${sep}`));
    if (!mine.length) continue;
    const check = git(root, ['check-ignore', '-z', '--stdin'], { input: mine.map(path => relative(root, path)).join('\0') });
    for (const path of check.stdout.split('\0').filter(Boolean)) ignored.add(join(root, path));
  }
  return ignored;
}

export function newCommits(repositories, since) {
  const seconds = Number(since / 1000000000n);
  const commits = [];
  for (const root of repositories) {
    const log = git(root, ['reflog', 'show', '--all', '--format=%H%x09%ct']);
    if (log.status !== 0) continue;
    const seen = new Set();
    for (const line of log.stdout.split('\n')) {
      const [commit, time] = line.split('\t');
      if (!commit || seen.has(commit) || Number(time) < seconds) continue;
      seen.add(commit);
      commits.push({ root, commit });
    }
  }
  return commits;
}

export function extractCommits(commits, into, cwd) {
  const labels = new Map();
  for (const { root, commit } of commits) {
    const names = git(root, ['diff-tree', '-r', '--root', '-m', '--first-parent', '--no-commit-id', '--name-only', '-z', '--diff-filter=d', commit]);
    for (const name of new Set(names.stdout.split('\0').filter(Boolean))) {
      const blob = git(root, ['cat-file', 'blob', `${commit}:${name}`], { encoding: 'buffer' });
      if (blob.status !== 0) continue;
      const mode = git(root, ['ls-tree', commit, '--', name]).stdout.split(' ')[0];
      const target = join(into, `${labels.size}`, name);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, blob.stdout);
      chmodSync(target, mode === '100755' ? 0o755 : 0o644);
      labels.set(target, say('committed', { path: relative(cwd, join(root, name)) || name, commit: commit.slice(0, 12) }));
    }
  }
  return labels;
}

function snapshotPath(input) {
  if (!input.session_id || !input.tool_use_id) return null;
  return join(snapshots, createHash('sha256').update(`${input.session_id}\0${input.tool_use_id}`).digest('hex'));
}

export function snapshot(input) {
  const saved = snapshotPath(input);
  if (!saved) return;
  mkdirSync(snapshots, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(snapshots)) {
    const path = join(snapshots, name);
    try { if (Date.now() - statSync(path).mtimeMs > LIMITS.day) rmSync(path, { force: true }); } catch {}
  }
  const since = BigInt(Date.now()) * 1000000n;
  const root = workRoot(input.cwd || process.cwd());
  const known = newCommits([root], since - 2000000000n).map(item => item.commit);
  writeFileSync(saved, JSON.stringify({ since: String(since), known, root }), { mode: 0o600 });
}

export function writtenFiles(input, scratch) {
  const tool = input.tool_input ?? {};
  const cwd = input.cwd || process.cwd();
  const real = path => { try { return realpathSync(resolve(cwd, path)); } catch { return resolve(cwd, path); } };
  if (!SHELL_TOOLS.includes(input.tool_name)) {
    const patch = input.tool_name === 'apply_patch' ? [tool, ...Object.values(tool)].find(value => typeof value === 'string' && value.includes(PATCH)) : null;
    if (patch) return { files: patchFiles(patch).map(real), notes: [] };
    const declared = ['file_path', 'notebook_path', 'path'].map(key => tool[key]).filter(value => typeof value === 'string');
    return { files: declared.map(real), notes: [] };
  }
  const saved = snapshotPath(input);
  let since = null, known = [], before = null;
  if (saved) {
    try { ({ since, known, root: before } = JSON.parse(readFileSync(saved, 'utf8'))); since = BigInt(since); } catch { since = null; }
    rmSync(saved, { force: true });
  }
  if (since === null) return { files: [], notes: [say('snapshot')] };
  const notes = [];
  if (tool.run_in_background === true) notes.push(say('background'));
  const roots = [...new Set([before, workRoot(cwd)].filter(Boolean))];
  const walks = roots.map(root => changedSince(root, since));
  const walked = { files: [...new Set(walks.flatMap(item => item.files))], repositories: [...new Set(walks.flatMap(item => item.repositories))], directories: [...new Set(walks.flatMap(item => item.directories))], truncated: walks.some(item => item.truncated) };
  const root = roots.join(', ');
  if (walked.truncated) notes.push(say('truncated', { limit: LIMITS.entries, root }));
  const ignored = ignoredFiles(walked.files, walked.repositories);
  if (ignored.size) notes.push(say('ignored', { count: ignored.size, examples: [...ignored].slice(0, 3).map(path => relative(cwd, path)).join(', ') }));
  const commits = newCommits(walked.repositories, since).filter(item => !known.includes(item.commit));
  if (commits.length > LIMITS.commits) notes.push(say('commits', { limit: LIMITS.commits }));
  const labels = extractCommits(commits.slice(0, LIMITS.commits), scratch, cwd);
  const kept = walked.files.filter(path => !ignored.has(path));
  if (kept.length) notes.push(say('versions', { count: kept.length }));
  if (walked.directories.length) notes.push(say('entries', { count: walked.directories.length, example: relative(roots[0], walked.directories[0]) || '.' }));
  return { files: [...kept, ...labels.keys()], notes, labels };
}

export function message(report, cwd, notes = [], labels = new Map()) {
  const lines = [say('header', { exit: report.exit }), ...notes];
  if (report.error) lines.push(say('gate', { error: report.error }));
  if (report.rule && report.rule.exit) lines.push(say('rule', report.rule));
  if (report.analyzers && report.analyzers.exit) lines.push(say('analyzers', report.analyzers));
  let shown = 0, hidden = 0;
  for (const file of report.files ?? []) {
    if (!file.exit) continue;
    const path = labels.get(file.path) ?? (relative(cwd, file.path) || file.path);
    lines.push(say('file', { path, status: file.status }) + (file.stale ? say('stale') : '') + (file.reason ? say('reason', file) : ''));
    for (const item of file.findings) {
      if (shown < 60) { shown++; lines.push(say('finding', item)); } else hidden++;
    }
  }
  if (hidden) lines.push(say('hidden', { count: hidden }));
  return lines.join('\n');
}

function respond(event, text) {
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } })}\n`);
}

function main() {
  if (!enabled(process.env.SHIPGUARD_WRITE_GATE)) return;
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
  if (input.tool_name && !WRITE_TOOLS.includes(input.tool_name)) return;
  const event = input.hook_event_name;
  if (event === 'PreToolUse') {
    if (SHELL_TOOLS.includes(input.tool_name)) snapshot(input);
    return;
  }
  if (event !== 'PostToolUse' && event !== 'PostToolUseFailure') return;
  const cwd = realpathSync(input.cwd || process.cwd());
  input.cwd = cwd;
  const scratch = mkdtempSync(join(tmpdir(), 'shipguard-write-gate-commits-'));
  try {
    const { files, notes, labels } = writtenFiles(input, scratch);
    const unique = [...new Set(files)];
    if (unique.length > LIMITS.files) notes.push(say('skipped', { count: unique.length - LIMITS.files }));
    if (!unique.length) {
      if (notes.length) respond(event, message({ exit: 3 }, cwd, notes));
      return;
    }
    const run = spawnSync(process.execPath, [gatePath, ...unique.slice(0, LIMITS.files)], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: 280000 });
    let report;
    try { report = JSON.parse(run.stdout); } catch { report = null; }
    if (report?.schema !== SCHEMA || report.exit !== run.status) {
      report = { exit: 2, error: (run.error?.message ?? run.stderr ?? '').trim().split('\n').pop() || say('incomplete', { status: run.status ?? run.signal }) };
    }
    if (notes.length && !report.exit) report.exit = 3;
    if (report.exit) respond(event, message(report, cwd, notes, labels));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const real = path => { try { return realpathSync(path); } catch { return null; } };
if (process.argv[1] && real(process.argv[1]) === real(import.meta.filename)) {
  try { main(); } catch (error) { respond('PostToolUse', say('crash', { error: error.message })); }
}
