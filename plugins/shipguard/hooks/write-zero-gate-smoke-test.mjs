import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { WRITE_TOOLS } from './write-zero-gate.mjs';

const hook = join(import.meta.dirname, 'write-zero-gate.mjs');
const temp = mkdtempSync(join(tmpdir(), 'write-zero-gate-smoke-'));
const RULE = 'Keep authored code free of comments.\n';
const pdd = join(temp, 'pdd');
writeFileSync(pdd, `#!/bin/sh\nif [ "$2" = "--sha256" ]; then printf "%s\\n" "${createHash('sha256').update(RULE).digest('hex')}"; else printf "%s" "${RULE.trim()}\n"; fi\n`);
chmodSync(pdd, 0o755);
const env = { ...process.env, SHIPGUARD_WRITE_GATE: '1', SHIPGUARD_PDD: pdd };
delete env.SHIPGUARD_RULE_SHA256;
delete env.SHIPGUARD_ANALYZERS;
const run = (input, overrides = {}) => {
  const result = spawnSync(process.execPath, [hook], { input: JSON.stringify(input), encoding: 'utf8', env: { ...env, ...overrides } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput : null;
};
const repo = join(temp, 'repo');
const git = (...args) => {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
};
const write = (name, text) => {
  const path = join(repo, name);
  writeFileSync(path, text);
  return path;
};

try {
  mkdirSync(repo);
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'user.name', 'Fixture');
  write('base.py', 'x = 1\n');
  git('add', '.');
  git('commit', '-qm', 'fixture');

  const commented = write('commented.py', 'x = 1  # why\n');
  const written = readFileSync(commented);
  const post = (tool_name, tool_input, extra = {}) => ({ hook_event_name: 'PostToolUse', tool_name, tool_input, cwd: repo, session_id: 's', tool_use_id: 't', ...extra });

  assert.equal(run(post('Write', { file_path: commented }), { SHIPGUARD_WRITE_GATE: '' }), null, 'the hook is a no-op unless enabled');
  const reported = run(post('Write', { file_path: commented, content: 'x = 1  # why\n' }));
  assert.equal(reported.hookEventName, 'PostToolUse');
  assert.match(reported.additionalContext, /exit 1/);
  assert.match(reported.additionalContext, /commented\.py: violations/);
  assert.match(reported.additionalContext, /1:8 comment/);
  assert.deepEqual(readFileSync(commented), written, 'the hook must never modify a detected file');
  assert.match(run(post('Edit', { file_path: 'commented.py' })).additionalContext, /commented\.py/, 'relative paths resolve from the session cwd');
  assert.equal(run(post('Write', { file_path: join(repo, 'base.py') })), null, 'a conforming write is silent');
  assert.equal(run(post('Read', { file_path: commented })), null, 'reads are not writes');
  assert.equal(run(post('Write', { file_path: write('journal.md', '# Journal\n\n- decision recorded\n') })), null, 'proven documentation is silent');
  const hiddenNote = run(post('Write', { file_path: write('hidden.md', '# Notes\n\n<script>run()</script>\n') })).additionalContext;
  assert.match(hiddenNote, /hidden\.md: indeterminate \(markdown: raw HTML at line 3\)/);

  write('added.py', '# added\n');
  write('moved.py', 'y = 2  # moved\n');
  const patch = '*** Begin Patch\n*** Add File: added.py\n+# added\n*** Update File: old.py\n*** Move to: moved.py\n@@\n-y = 2\n+y = 2  # moved\n*** Delete File: gone.py\n*** End Patch\n';
  const patched = run(post('apply_patch', { input: patch })).additionalContext;
  assert.match(patched, /added\.py: violations/);
  assert.match(patched, /moved\.py: violations/);
  assert.doesNotMatch(patched, /old\.py|gone\.py|missing|commented\.py/, 'only the files named by the patch are checked');

  const pre = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'fixture' }, cwd: repo, session_id: 's', tool_use_id: 'shell-1' };
  assert.equal(run(pre), null);
  write('made.sh', 'echo hi # shell\n');
  const shell = run({ ...pre, hook_event_name: 'PostToolUse' }).additionalContext;
  assert.match(shell, /made\.sh: violations/);
  assert.doesNotMatch(shell, /commented\.py|added\.py/, 'files unchanged by the shell command are not re-reported');
  const fallback = run({ ...pre, hook_event_name: 'PostToolUse', tool_use_id: 'shell-2' }).additionalContext;
  assert.match(fallback, /commented\.py/);
  assert.match(fallback, /made\.sh/);
  assert.equal(run({ ...pre, tool_use_id: 'shell-3' }), null);
  assert.equal(run({ ...pre, hook_event_name: 'PostToolUse', tool_use_id: 'shell-3' }), null, 'a shell command that writes nothing is silent');
  const leftovers = existsSync(join(tmpdir(), 'shipguard-write-gate')) ? readdirSync(join(tmpdir(), 'shipguard-write-gate')) : [];
  for (const id of ['shell-1', 'shell-3']) {
    assert.ok(!leftovers.includes(createHash('sha256').update(`s\0${id}`).digest('hex')), 'snapshots are removed after use');
  }

  const outside = join(temp, 'outside');
  mkdirSync(outside);
  const unknown = run({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'fixture' }, cwd: outside }).additionalContext;
  assert.match(unknown, /not tracked/);
  assert.match(unknown, /unknown, not verified/);

  const missing = run(post('Write', { file_path: join(repo, 'base.py') }), { SHIPGUARD_PDD: join(temp, 'absent') }).additionalContext;
  assert.match(missing, /exit 2/);
  assert.match(missing, /rule: unavailable/);

  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, 'hooks.json'), 'utf8'));
  const command = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/write-zero-gate.mjs"';
  const entry = event => manifest.hooks[event].find(group => group.hooks.some(item => item.command === command));
  assert.deepEqual(entry('PostToolUse').matcher.split('|').sort(), [...WRITE_TOOLS].sort());
  assert.deepEqual(entry('PreToolUse').matcher.split('|').sort(), ['Bash', 'exec_command', 'local_shell', 'shell']);
  console.log('write-zero-gate smoke: passed (opt-in, native writes, patches, shell snapshots, unknown coverage, no file mutation)');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
