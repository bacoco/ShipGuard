import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { SHELL_TOOLS, WRITE_TOOLS } from './write-zero-gate.mjs';

const hook = join(import.meta.dirname, 'write-zero-gate.mjs');
const session = `smoke-${process.pid}-${Date.now()}`;
const temp = mkdtempSync(join(tmpdir(), 'write-zero-gate-smoke-'));
const RULE = 'Keep authored code free of comments.\n';
const pdd = join(temp, 'pdd');
writeFileSync(pdd, `#!/bin/sh\nif [ "$2" = "--sha256" ]; then printf "%s\\n" "${createHash('sha256').update(RULE).digest('hex')}"; else printf "%s" "${RULE.trim()}\n"; fi\n`);
chmodSync(pdd, 0o755);
const env = { ...process.env, SHIPGUARD_WRITE_GATE: '1', SHIPGUARD_PDD: pdd };
delete env.SHIPGUARD_RULE_SHA256;
delete env.SHIPGUARD_ANALYZERS;
const run = (input, overrides = {}, script = hook) => {
  const result = spawnSync(process.execPath, [script], { input: JSON.stringify(input), encoding: 'utf8', env: { ...env, ...overrides } });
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
  const post = (tool_name, tool_input, extra = {}) => ({ hook_event_name: 'PostToolUse', tool_name, tool_input, cwd: repo, session_id: session, tool_use_id: 't', ...extra });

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

  const marker = write('marker.py', 'x = "*** Begin Patch"  # note\n');
  assert.match(run(post('Write', { file_path: marker, content: 'x = "*** Begin Patch"  # note\n' })).additionalContext, /marker\.py: violations/, 'a Write whose content cites a patch is checked as the declared file');
  write('again.py', 'y = 2  # again\n');
  const recreated = run(post('apply_patch', { input: '*** Begin Patch\n*** Delete File: again.py\n*** Add File: again.py\n+y = 2  # again\n*** End Patch\n' })).additionalContext;
  assert.match(recreated, /again\.py: violations/, 'a file deleted then added again by one patch is checked');
  git('add', '-A');
  git('commit', '-qm', 'tracked');

  let calls = 0;
  const shell = (command, event = 'PostToolUse', tool = 'Bash') => {
    const id = `shell-${++calls}`;
    const pre = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, cwd: repo, session_id: session, tool_use_id: id };
    assert.equal(run(pre), null);
    const done = spawnSync('sh', ['-c', command], { cwd: repo });
    const result = run({ ...pre, hook_event_name: event });
    const leftovers = existsSync(join(tmpdir(), 'shipguard-write-gate')) ? readdirSync(join(tmpdir(), 'shipguard-write-gate')) : [];
    assert.ok(!leftovers.includes(createHash('sha256').update(`${session}\0${id}`).digest('hex')), 'snapshots are removed after use');
    return { status: done.status, output: result?.additionalContext ?? null, event: result?.hookEventName };
  };
  const made = shell('printf "echo hi # shell\\n" > made.sh').output;
  assert.match(made, /made\.sh: violations/);
  assert.doesNotMatch(made, /commented\.py|added\.py|marker\.py/, 'files unchanged by the shell command are not re-reported');
  const quietWrite = shell('printf "echo hi\\n" > quiet.sh').output;
  assert.match(quietWrite, /exit 3/, 'a shell write without a version journal is never reported as verified');
  assert.match(quietWrite, /1 files were written by this shell command: only their final and committed versions are checked/);
  assert.doesNotMatch(quietWrite, /quiet\.sh: /, 'the final version itself is clean');
  const overwritten = shell('printf "x = 1  # note\\n" > twice.py && printf "x = 1\\n" > twice.py').output;
  assert.match(overwritten, /intermediate versions are not observed\. Coverage is unknown/, 'a version overwritten within one command is declared unobserved');
  mkdirSync(join(temp, 'away'), { recursive: true });
  const transient = shell(`printf "x = 1  # note\\n" > transient.py && mv transient.py ${join(temp, 'away')}/`).output;
  assert.match(transient, /exit 3/, 'a file written then moved out of the tree is never silent');
  assert.match(transient, /Entries were added, removed or renamed in 1 directories during this shell command, for example \.: a file removed or moved out of the walked directory is not checked\. Coverage is unknown/);
  const inPlace = shell('printf "echo hi\\n" > quiet.sh').output;
  assert.match(inPlace, /only their final and committed versions are checked/);
  assert.doesNotMatch(inPlace, /Entries were added/, 'rewriting an existing file adds no entry');
  for (const tool of SHELL_TOOLS) {
    const twice = shell(`printf "y = 2  # note\\n" > ${tool}.py && printf "y = 2\\n" > ${tool}.py`, 'PostToolUse', tool);
    assert.match(twice.output, /exit 3/, tool);
    assert.match(twice.output, /Coverage is unknown, not verified/, tool);
    assert.equal(twice.event, 'PostToolUse', tool);
  }
  assert.equal(shell('true').output, null, 'a shell command that writes nothing is silent');
  const committed = shell('printf "echo a # c\\n" > kept.sh && git add kept.sh && git -c user.email=f@example.test -c user.name=F commit -qm kept').output;
  assert.match(committed, /kept\.sh as committed in [0-9a-f]{12}: violations/, 'a write committed by the same command is checked in the commit');
  const rewritten = shell('printf "echo a # c\\n" > swap.sh && git add swap.sh && git -c user.email=f@example.test -c user.name=F commit -qm swap && printf "echo a\\n" > swap.sh').output;
  assert.match(rewritten, /swap\.sh as committed in [0-9a-f]{12}: violations/, 'a committed version rewritten before the command ends is still checked');
  assert.doesNotMatch(rewritten, /^swap\.sh: /m);
  assert.doesNotMatch(rewritten, /kept\.sh/, 'commits made before the command are not re-reported');
  mkdirSync(join(repo, 'inner'));
  spawnSync('git', ['init', '-q'], { cwd: join(repo, 'inner') });
  assert.match(shell('printf "echo a # c\\n" > inner/n.sh').output, /inner\/n\.sh: violations/, 'writes inside a nested repository are checked');
  write('.gitignore', 'build/\n');
  const ignored = shell('mkdir -p build && printf "echo a # c\\n" > build/out.sh').output;
  assert.match(ignored, /1 written files are ignored by Git and were not checked, for example build\/out\.sh\. Coverage is unknown/);
  assert.match(ignored, /exit 3/);
  const failed = shell('printf "echo a # c\\n" > failed.sh; exit 4', 'PostToolUseFailure');
  assert.equal(failed.status, 4);
  assert.equal(failed.event, 'PostToolUseFailure');
  assert.match(failed.output, /failed\.sh: violations/, 'a failing command is still checked');
  writeFileSync(join(temp, 'old.sh'), 'echo a # old\n');
  utimesSync(join(temp, 'old.sh'), new Date(2000, 0, 1), new Date(2000, 0, 1));
  assert.match(shell(`cp -p ${JSON.stringify(join(temp, 'old.sh'))} copied.sh`).output, /copied\.sh: violations/, 'a copy that keeps an old modification time is still seen');
  const index = join(repo, '.git', 'index');
  utimesSync(index, new Date(2000, 0, 1), new Date(2000, 0, 1));
  const stamp = statSync(index).mtimeMs;
  spawnSync('touch', ['base.py'], { cwd: repo });
  shell('true');
  assert.equal(statSync(index).mtimeMs, stamp, 'the pre-command check never rewrites the Git index');

  const hooksDirectory = shell('printf "#!/bin/sh\\n# why\\nexit 0\\n" > .git/hooks/pre-push').output;
  assert.match(hooksDirectory, /\.git\/hooks\/pre-push: violations/, 'scripts written under .git/hooks are checked');
  const background = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'sleep 1; printf "x" > later.sh', run_in_background: true }, cwd: repo, session_id: session, tool_use_id: 'background' };
  run(background);
  const detached = run({ ...background, hook_event_name: 'PostToolUse' }).additionalContext;
  assert.match(detached, /runs in the background: its later writes are not observed\. Coverage is unknown/);
  const moved = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'fixture' }, cwd: repo, session_id: session, tool_use_id: 'moved' };
  run(moved);
  writeFileSync(join(repo, 'before-cd.sh'), 'echo a # c\n');
  mkdirSync(join(temp, 'elsewhere'), { recursive: true });
  assert.match(run({ ...moved, hook_event_name: 'PostToolUse', cwd: join(temp, 'elsewhere') }).additionalContext, /before-cd\.sh: violations/, 'the work tree recorded before the command is walked even if the directory changed');

  const orphan = run({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'fixture' }, cwd: repo, session_id: session, tool_use_id: 'never-seen' }).additionalContext;
  assert.match(orphan, /No pre-command snapshot/);
  assert.match(orphan, /unknown, not verified/);

  const outside = join(temp, 'outside');
  mkdirSync(outside);
  const loose = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'fixture' }, cwd: outside, session_id: session, tool_use_id: 'outside' };
  run(loose);
  writeFileSync(join(outside, 'loose.sh'), 'echo a # c\n');
  assert.match(run({ ...loose, hook_event_name: 'PostToolUse' }).additionalContext, /loose\.sh: violations/, 'writes outside a Git work tree are checked under the session directory');

  const alias = join(temp, 'plugin-alias');
  symlinkSync(join(import.meta.dirname, '..'), alias);
  assert.match(run(post('Write', { file_path: commented }), {}, join(alias, 'hooks', 'write-zero-gate.mjs')).additionalContext, /commented\.py: violations/, 'a hook path through a directory alias still runs');
  const fakeRoot = join(temp, 'fake-plugin');
  mkdirSync(join(fakeRoot, 'cli'), { recursive: true });
  cpSync(import.meta.dirname, join(fakeRoot, 'hooks'), { recursive: true });
  const fakeHook = join(fakeRoot, 'hooks', 'write-zero-gate.mjs');
  for (const [name, body] of [['silent', ''], ['contradicting', 'process.stdout.write(JSON.stringify({ schema: "shipguard/zero-comment-gate/1", exit: 0, files: [] }) + "\\n"); process.exitCode = 1;\n'], ['foreign', 'process.stdout.write(JSON.stringify({ exit: 0 }) + "\\n");\n']]) {
    writeFileSync(join(fakeRoot, 'cli', 'zero-comment-gate.mjs'), body);
    const refused = run(post('Write', { file_path: commented }), {}, fakeHook);
    assert.ok(refused, `${name}: a gate without a complete JSON report is never silent`);
    assert.match(refused.additionalContext, /exit 2/, name);
  }

  const missing = run(post('Write', { file_path: join(repo, 'base.py') }), { SHIPGUARD_PDD: join(temp, 'absent') }).additionalContext;
  assert.match(missing, /exit 2/);
  assert.match(missing, /rule: unavailable/);

  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, 'hooks.json'), 'utf8'));
  const command = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/write-zero-gate.mjs"';
  const entry = event => manifest.hooks[event].find(group => group.hooks.some(item => item.command === command));
  assert.deepEqual(entry('PostToolUse').matcher.split('|').sort(), [...WRITE_TOOLS].sort());
  assert.deepEqual(entry('PreToolUse').matcher.split('|').sort(), ['Bash', 'exec_command', 'local_shell', 'shell']);
  assert.deepEqual(entry('PostToolUseFailure').matcher.split('|').sort(), ['Bash', 'exec_command', 'local_shell', 'shell']);
  console.log('write-zero-gate smoke: passed (opt-in, native writes, patches, shell writes, commits, nested and ignored files, failures, unknown coverage, no file mutation)');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
