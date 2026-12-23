import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { enabled } from './lib/dialogue-check.mjs';

export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'Bash', 'shell', 'exec_command', 'local_shell'];
export const SHELL_TOOLS = ['Bash', 'shell', 'exec_command', 'local_shell'];
export const CHECKED_BEFORE = ['Write', 'Edit', 'MultiEdit', 'apply_patch'];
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
  let shown = 0, hidden = 0, kept = 0;
  for (const file of report.files ?? []) {
    if (!file.exit) continue;
    const path = labels.get(file.path) ?? (relative(cwd, file.path) || file.path);
    lines.push(say('file', { path, status: file.status }) + (file.stale ? say('stale') : '') + (file.reason ? say('reason', file) : ''));
    for (const item of file.findings) {
      if (shown < 60) { shown++; lines.push(say(item.needed ? `finding-${item.needed}` : 'finding', item)); } else { hidden++; if (item.needed) kept++; }
    }
  }
  if (hidden) lines.push(say(kept ? 'hidden-needed' : 'hidden', { count: hidden, kept }));
  return lines.join('\n');
}

function respond(event, text) {
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } })}\n`);
}

function deny(text) {
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text } })}\n`);
}

function block(text) {
  process.stdout.write(`${JSON.stringify({ decision: 'block', reason: text })}\n`);
}

export function refuses(report) {
  if (report.exit === 2) return 'failed';
  return (report.files ?? []).some(file => file.findings?.length) ? 'refused' : null;
}

function replaced(text, from, to, all) {
  if (typeof from !== 'string' || typeof to !== 'string' || from === '') return null;
  if (all) return text.includes(from) ? text.split(from).join(to) : null;
  const at = text.indexOf(from);
  return at < 0 ? null : text.slice(0, at) + to + text.slice(at + from.length);
}

function patched(text, lines) {
  let result = text;
  const hunks = [];
  for (const line of lines) {
    if (line.startsWith('@@')) { hunks.push({ before: [], after: [] }); continue; }
    if (!hunks.length) hunks.push({ before: [], after: [] });
    const hunk = hunks.at(-1);
    if (line.startsWith('-')) hunk.before.push(line.slice(1));
    else if (line.startsWith('+')) hunk.after.push(line.slice(1));
    else if (line.startsWith(' ') || line === '') { hunk.before.push(line.slice(1)); hunk.after.push(line.slice(1)); }
    else return null;
  }
  for (const { before, after } of hunks) {
    if (!before.length) return null;
    const from = `${before.join('\n')}\n`;
    if (result.indexOf(from) < 0 || result.indexOf(from) !== result.lastIndexOf(from)) return null;
    result = replaced(result, from, `${after.join('\n')}\n`, false);
  }
  return result;
}

export function proposedFiles(input) {
  const tool = input.tool_input ?? {};
  const cwd = input.cwd || process.cwd();
  const current = path => { try { return readFileSync(path, 'utf8'); } catch { return null; } };
  const target = path => resolve(cwd, path);
  if (input.tool_name === 'Write') return typeof tool.file_path === 'string' && typeof tool.content === 'string' ? [{ path: target(tool.file_path), text: tool.content }] : null;
  if (input.tool_name === 'Edit' || input.tool_name === 'MultiEdit') {
    if (typeof tool.file_path !== 'string') return null;
    const path = target(tool.file_path);
    let text = current(path);
    let edits = input.tool_name === 'Edit' ? [tool] : Array.isArray(tool.edits) ? tool.edits : null;
    if (!edits) return null;
    if (text === null && edits[0]?.old_string === '' && typeof edits[0].new_string === 'string') {
      text = edits[0].new_string;
      edits = edits.slice(1);
    }
    if (text === null) return null;
    for (const edit of edits) {
      text = replaced(text, edit?.old_string, edit?.new_string, edit?.replace_all === true);
      if (text === null) return null;
    }
    return [{ path, text }];
  }
  if (input.tool_name !== 'apply_patch') return null;
  const patch = [tool, ...Object.values(tool)].find(value => typeof value === 'string' && value.includes(PATCH));
  if (!patch) return null;
  const results = new Map();
  let section = null;
  const finish = () => {
    if (!section) return true;
    if (section.action === 'Add File') results.set(section.path, section.lines.map(line => line.slice(1)).join('\n') + (section.lines.length ? '\n' : ''));
    if (section.action === 'Update File') {
      const text = results.has(section.source) ? results.get(section.source) : current(target(section.source));
      const updated = text === null ? null : patched(text, section.lines);
      if (updated === null) return false;
      if (section.path !== section.source) results.delete(section.source);
      results.set(section.path, updated);
    }
    if (section.action === 'Delete File') results.delete(section.path);
    return true;
  };
  for (const line of patch.split('\n')) {
    const [, action, path] = /^\*\*\* (Add File|Update File|Move to|Delete File): (.+)$/.exec(line) ?? [];
    if (action === 'Move to' && section?.action === 'Update File') { section.path = path; continue; }
    if (action) {
      if (!finish()) return null;
      section = { action, path, source: path, lines: [] };
      continue;
    }
    if (line === '*** End Patch') {
      if (!finish()) return null;
      section = null;
      continue;
    }
    if (line === '*** Begin Patch' || line === '*** End of File') continue;
    if (!section) continue;
    if (section.action === 'Add File' && !line.startsWith('+')) { if (line === '') continue; return null; }
    section.lines.push(line);
  }
  if (!finish()) return null;
  return [...results].map(([path, text]) => ({ path: target(path), text }));
}

function gate(files) {
  const run = spawnSync(process.execPath, [gatePath, ...files], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: 280000 });
  let report;
  try { report = JSON.parse(run.stdout); } catch { report = null; }
  if (report?.schema !== SCHEMA || report.exit !== run.status) {
    report = { exit: 2, error: (run.error?.message ?? run.stderr ?? '').trim().split('\n').pop() || say('incomplete', { status: run.status ?? run.signal }) };
  }
  return report;
}

function precheck(input, cwd) {
  const proposed = proposedFiles(input);
  if (!proposed) return false;
  if (!proposed.length) return true;
  const scratch = mkdtempSync(join(tmpdir(), 'shipguard-write-gate-before-'));
  try {
    const labels = new Map();
    const copies = proposed.slice(0, LIMITS.files).map(({ path, text }, index) => {
      const copy = join(scratch, String(index), basename(path));
      mkdirSync(dirname(copy), { recursive: true });
      writeFileSync(copy, text);
      let mode = 0o644;
      try { mode = statSync(path).mode & 0o777; } catch {}
      chmodSync(copy, mode);
      labels.set(copy, relative(cwd, path) || path);
      return copy;
    });
    const report = gate(copies);
    if (proposed.length > LIMITS.files) report.exit = report.exit || 3;
    const refusal = refuses(report);
    if (refusal) deny(`${say(`${refusal}-before`)}\n${message(report, cwd, [], labels)}`);
    else if (report.exit) respond('PreToolUse', message(report, cwd, [], labels));
    return true;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const seen = { event: null, tool: null };

function main() {
  if (!enabled(process.env.SHIPGUARD_WRITE_GATE)) return;
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
  seen.event = input.hook_event_name ?? null;
  seen.tool = input.tool_name ?? null;
  if (input.tool_name && !WRITE_TOOLS.includes(input.tool_name)) return;
  const event = input.hook_event_name;
  if (event === 'PreToolUse') {
    if (SHELL_TOOLS.includes(input.tool_name)) snapshot(input);
    else if (CHECKED_BEFORE.includes(input.tool_name)) {
      const cwd = realpathSync(input.cwd || process.cwd());
      if (!precheck({ ...input, cwd }, cwd)) respond('PreToolUse', say('unchecked-before'));
    }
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
    const report = gate(unique.slice(0, LIMITS.files));
    const refused = refuses(report);
    if (notes.length && !report.exit) report.exit = 3;
    if (refused && event === 'PostToolUse') block(`${say(`${refused}-after`)}\n${message(report, cwd, notes, labels)}`);
    else if (report.exit) respond(event, message(report, cwd, notes, labels));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const real = path => { try { return realpathSync(path); } catch { return null; } };
if (process.argv[1] && real(process.argv[1]) === real(import.meta.filename)) {
  try {
    main();
  } catch (error) {
    const text = say('crash', { error: error.message });
    if (seen.event === 'PreToolUse' && CHECKED_BEFORE.includes(seen.tool)) deny(`${say('failed-before')}\n${text}`);
    else if (seen.event === 'PostToolUse') block(`${say('failed-after')}\n${text}`);
    else respond(seen.event ?? 'PostToolUse', text);
  }
}
