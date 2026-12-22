import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { enabled } from './lib/dialogue-check.mjs';

export const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch', 'Bash', 'shell', 'exec_command', 'local_shell'];
const PATCH = '*** Begin Patch';
const gatePath = resolve(import.meta.dirname, '../cli/zero-comment-gate.mjs');

function patchFiles(tool) {
  const text = [tool, ...Object.values(tool ?? {})].find(value => typeof value === 'string' && value.includes(PATCH));
  if (!text) return null;
  const written = new Set(), moved = new Set();
  let last = null;
  for (const line of text.split('\n')) {
    const [, action, path] = /^\*\*\* (Add File|Update File|Move to|Delete File): (.+)$/.exec(line) ?? [];
    if (!action) continue;
    if (action === 'Move to') { if (last) moved.add(last); written.add(path); }
    else if (action === 'Delete File') moved.add(path);
    else written.add(path);
    last = action === 'Update File' ? path : null;
  }
  return [...written].filter(path => !moved.has(path));
}

function signature(path) {
  try {
    const stat = statSync(path, { bigint: true });
    return stat.isFile() ? `${stat.mtimeNs}:${stat.size}` : null;
  } catch { return null; }
}

export function dirty(cwd) {
  const top = spawnSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (top.status !== 0) return null;
  const root = top.stdout.trim();
  const status = spawnSync('git', ['-C', root, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (status.status !== 0) return null;
  const entries = status.stdout.split('\0');
  const files = {};
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    if (entry[0] === 'R' || entry[0] === 'C') i++;
    const path = join(root, entry.slice(3));
    const mark = signature(path);
    if (mark) files[path] = mark;
  }
  return files;
}

function snapshotPath(input) {
  if (!input.session_id || !input.tool_use_id) return null;
  return join(tmpdir(), 'shipguard-write-gate', createHash('sha256').update(`${input.session_id}\0${input.tool_use_id}`).digest('hex'));
}

export function writtenFiles(input) {
  const tool = input.tool_input ?? {};
  const cwd = input.cwd || process.cwd();
  const patched = patchFiles(tool);
  if (patched) return { files: patched.map(path => resolve(cwd, path)), coverage: 'patch' };
  const declared = ['file_path', 'notebook_path', 'path'].map(key => tool[key]).filter(value => typeof value === 'string');
  if (declared.length) return { files: declared.map(path => resolve(cwd, path)), coverage: 'declared' };
  const now = dirty(cwd);
  if (!now) return { files: [], coverage: 'untracked' };
  const saved = snapshotPath(input);
  let before = null;
  if (saved) {
    try { before = JSON.parse(readFileSync(saved, 'utf8')); } catch {}
    rmSync(saved, { force: true });
  }
  const files = Object.keys(now).filter(path => !before || before[path] !== now[path]);
  return { files, coverage: before ? 'git-changed' : 'git-dirty' };
}

export function message(report, cwd, coverage) {
  const lines = [`ShipGuard write gate: exit ${report.exit}. Files were not modified by this check.`];
  if (coverage === 'untracked') lines.push('Shell writes outside a Git work tree are not tracked: coverage is unknown, not verified.');
  if (report.error) lines.push(`gate: ${report.error}`);
  if (report.rule && report.rule.exit) lines.push(`rule: ${report.rule.status} (${report.rule.reason})`);
  if (report.analyzers && report.analyzers.exit) lines.push(`analyzers: ${report.analyzers.status} (${report.analyzers.reason})`);
  let shown = 0, hidden = 0;
  for (const file of report.files ?? []) {
    if (!file.exit) continue;
    lines.push(`${relative(cwd, file.path) || file.path}: ${file.status}${file.stale ? ', changed during the check' : ''}${file.reason ? ` (${file.reason})` : ''}`);
    for (const item of file.findings) {
      if (shown < 60) { shown++; lines.push(`  ${item.line}:${item.column} ${item.rule}`); } else hidden++;
    }
  }
  if (hidden) lines.push(`  ${hidden} more findings in the JSON report of zero-comment-gate.mjs`);
  return lines.join('\n');
}

function respond(text) {
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } })}\n`);
}

function main() {
  if (!enabled(process.env.SHIPGUARD_WRITE_GATE)) return;
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
  if (input.tool_name && !WRITE_TOOLS.includes(input.tool_name)) return;
  const cwd = input.cwd || process.cwd();
  if (input.hook_event_name === 'PreToolUse') {
    const saved = snapshotPath(input);
    const now = saved && !patchFiles(input.tool_input ?? {}) && dirty(cwd);
    if (now) {
      mkdirSync(join(tmpdir(), 'shipguard-write-gate'), { recursive: true, mode: 0o700 });
      writeFileSync(saved, JSON.stringify(now), { mode: 0o600 });
    }
    return;
  }
  if (input.hook_event_name !== 'PostToolUse') return;
  const { files, coverage } = writtenFiles(input);
  if (!files.length) {
    if (coverage === 'untracked') respond(message({ exit: 3 }, cwd, coverage));
    return;
  }
  const run = spawnSync(process.execPath, [gatePath, ...new Set(files)], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: 300000 });
  let report;
  try { report = JSON.parse(run.stdout); } catch { report = { exit: 2, error: (run.error?.message ?? run.stderr ?? '').trim().split('\n').pop() || 'no report' }; }
  if (report.exit) respond(message(report, cwd, coverage));
}

if (resolve(process.argv[1] ?? '') === resolve(import.meta.filename)) {
  try { main(); } catch (error) { respond(`ShipGuard write gate could not run: ${error.message}. Coverage is unknown, not verified.`); }
}
