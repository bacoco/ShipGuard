import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { CHECKED_BEFORE, SHELL_TOOLS, WRITE_TOOLS } from './write-zero-gate.mjs';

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
  if (!result.stdout) return null;
  const output = JSON.parse(result.stdout);
  const specific = output.hookSpecificOutput ?? {};
  return { ...specific, decision: output.decision, permission: specific.permissionDecision, text: specific.additionalContext ?? specific.permissionDecisionReason ?? output.reason };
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
  assert.equal(reported.decision, 'block', 'a written file with findings is refused after the write');
  assert.match(reported.text, /The write already happened and was not undone/);
  assert.match(reported.text, /exit 1/);
  assert.match(reported.text, /commented\.py: violations/);
  assert.match(reported.text, /1:8 comment/);
  assert.deepEqual(readFileSync(commented), written, 'the hook must never modify a detected file');
  assert.match(run(post('Edit', { file_path: 'commented.py' })).text, /commented\.py/, 'relative paths resolve from the session cwd');
  assert.equal(run(post('Write', { file_path: join(repo, 'base.py') })), null, 'a conforming write is silent');
  assert.equal(run(post('Read', { file_path: commented })), null, 'reads are not writes');
  assert.equal(run(post('Write', { file_path: write('journal.md', '# Journal\n\n- decision recorded\n') })), null, 'proven documentation is silent');
  const hiddenNote = run(post('Write', { file_path: write('hidden.md', '# Notes\n\n<script>run()</script>\n') })).text;
  assert.match(hiddenNote, /hidden\.md: indeterminate \(markdown: raw HTML at line 3\)/);

  write('added.py', '# added\n');
  write('moved.py', 'y = 2  # moved\n');
  const patch = '*** Begin Patch\n*** Add File: added.py\n+# added\n*** Update File: old.py\n*** Move to: moved.py\n@@\n-y = 2\n+y = 2  # moved\n*** Delete File: gone.py\n*** End Patch\n';
  const patched = run(post('apply_patch', { input: patch })).text;
  assert.match(patched, /added\.py: violations/);
  assert.match(patched, /moved\.py: violations/);
  assert.doesNotMatch(patched, /old\.py|gone\.py|missing|commented\.py/, 'only the files named by the patch are checked');

  const marker = write('marker.py', 'x = "*** Begin Patch"  # note\n');
  assert.match(run(post('Write', { file_path: marker, content: 'x = "*** Begin Patch"  # note\n' })).text, /marker\.py: violations/, 'a Write whose content cites a patch is checked as the declared file');
  write('again.py', 'y = 2  # again\n');
  const recreated = run(post('apply_patch', { input: '*** Begin Patch\n*** Delete File: again.py\n*** Add File: again.py\n+y = 2  # again\n*** End Patch\n' })).text;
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
    return { status: done.status, output: result?.text ?? null, event: result?.hookEventName };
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
  const detached = run({ ...background, hook_event_name: 'PostToolUse' }).text;
  assert.match(detached, /runs in the background: its later writes are not observed\. Coverage is unknown/);
  const moved = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'fixture' }, cwd: repo, session_id: session, tool_use_id: 'moved' };
  run(moved);
  writeFileSync(join(repo, 'before-cd.sh'), 'echo a # c\n');
  mkdirSync(join(temp, 'elsewhere'), { recursive: true });
  assert.match(run({ ...moved, hook_event_name: 'PostToolUse', cwd: join(temp, 'elsewhere') }).text, /before-cd\.sh: violations/, 'the work tree recorded before the command is walked even if the directory changed');

  const orphan = run({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'fixture' }, cwd: repo, session_id: session, tool_use_id: 'never-seen' }).text;
  assert.match(orphan, /No pre-command snapshot/);
  assert.match(orphan, /unknown, not verified/);

  const outside = join(temp, 'outside');
  mkdirSync(outside);
  const loose = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'fixture' }, cwd: outside, session_id: session, tool_use_id: 'outside' };
  run(loose);
  writeFileSync(join(outside, 'loose.sh'), 'echo a # c\n');
  assert.match(run({ ...loose, hook_event_name: 'PostToolUse' }).text, /loose\.sh: violations/, 'writes outside a Git work tree are checked under the session directory');

  const alias = join(temp, 'plugin-alias');
  symlinkSync(join(import.meta.dirname, '..'), alias);
  assert.match(run(post('Write', { file_path: commented }), {}, join(alias, 'hooks', 'write-zero-gate.mjs')).text, /commented\.py: violations/, 'a hook path through a directory alias still runs');
  const fakeRoot = join(temp, 'fake-plugin');
  mkdirSync(join(fakeRoot, 'cli'), { recursive: true });
  cpSync(import.meta.dirname, join(fakeRoot, 'hooks'), { recursive: true });
  const fakeHook = join(fakeRoot, 'hooks', 'write-zero-gate.mjs');
  for (const [name, body] of [['silent', ''], ['contradicting', 'process.stdout.write(JSON.stringify({ schema: "shipguard/zero-comment-gate/1", exit: 0, files: [] }) + "\\n"); process.exitCode = 1;\n'], ['foreign', 'process.stdout.write(JSON.stringify({ exit: 0 }) + "\\n");\n']]) {
    writeFileSync(join(fakeRoot, 'cli', 'zero-comment-gate.mjs'), body);
    const refused = run(post('Write', { file_path: commented }), {}, fakeHook);
    assert.ok(refused, `${name}: a gate without a complete JSON report is never silent`);
    assert.match(refused.text, /exit 2/, name);
  }

  const missingRun = run(post('Write', { file_path: join(repo, 'base.py') }), { SHIPGUARD_PDD: join(temp, 'absent') });
  assert.match(missingRun.text, /exit 2/);
  assert.match(missingRun.text, /rule: unavailable/);
  assert.equal(missingRun.decision, 'block', 'a check that cannot run is an explicit failure after the write');
  assert.match(missingRun.text, /could not run, so their conformity is not verified/);

  const pre = (tool_name, tool_input) => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: repo, session_id: session, tool_use_id: 'before' });
  const fresh = join(repo, 'fresh.py');
  const denied = run(pre('Write', { file_path: fresh, content: 'x = 1  # why\n' }));
  assert.equal(denied.hookEventName, 'PreToolUse');
  assert.equal(denied.permission, 'deny', 'a Write whose content has findings is refused before it happens');
  assert.match(denied.text, /Nothing was written/);
  assert.match(denied.text, /fresh\.py: violations/);
  assert.match(denied.text, /1:8 comment/);
  assert.doesNotMatch(denied.text, /do not/, 'an ordinary comment has no warning');
  const kept = run(pre('Write', { file_path: 'kept.py', content: '#!/usr/bin/env python3\n# Copyright 2026 Demo\nx = 1\n' }));
  assert.equal(kept.permission, 'deny');
  assert.match(kept.text, /1:1 shebang, read by a tool: do not just remove it/);
  assert.match(kept.text, /2:1 comment, license or author notice: do not remove it/);
  const many = run(pre('Write', { file_path: 'many.py', content: `${'x = 1  # why\n'.repeat(70)}# Copyright 2026 Demo\n# why\n` }));
  assert.match(many.text, /12 more findings in the JSON report of zero-comment-gate\.mjs; 2 of them are read by a tool or are a license/, 'a notice that is not shown is still announced');
  assert.ok(!existsSync(fresh), 'the refusal writes nothing');
  assert.equal(run(pre('Write', { file_path: fresh, content: 'x = 1\n' })), null, 'a conforming Write is allowed silently');
  writeFileSync(fresh, 'x = 1\n');
  const owned = readFileSync(fresh);
  const editDenied = run(pre('Edit', { file_path: fresh, old_string: 'x = 1', new_string: 'x = 2  # why' }));
  assert.equal(editDenied.permission, 'deny', 'an Edit that adds a comment is refused before it happens');
  assert.deepEqual(readFileSync(fresh), owned, 'the owner file is left as it was');
  assert.equal(run(pre('Edit', { file_path: fresh, old_string: 'x = 1', new_string: 'x = 2' })), null, 'a conforming Edit is allowed');
  assert.equal(run(pre('MultiEdit', { file_path: fresh, edits: [{ old_string: 'x = 1', new_string: 'y = 1' }, { old_string: 'y = 1', new_string: 'y = 1  # why' }] })).permission, 'deny', 'MultiEdit applies its edits in order');
  const unknownEdit = run(pre('Edit', { file_path: fresh, old_string: 'absent', new_string: '# why' }));
  assert.equal(unknownEdit.permission, undefined, 'an edit that cannot be computed is not refused');
  assert.match(unknownEdit.text, /checked after the write/);
  assert.equal(run(pre('apply_patch', { command: '*** Begin Patch\n*** Add File: patched.py\n+z = 3  # why\n*** End Patch\n' })).permission, 'deny', 'a patch adding a commented file is refused');
  assert.equal(run(pre('apply_patch', { command: '*** Begin Patch\n*** Update File: fresh.py\n@@\n-x = 1\n+x = 3  # why\n*** End Patch\n' })).permission, 'deny', 'a patch updating a file with a comment is refused');
  assert.equal(run(pre('apply_patch', { command: '*** Begin Patch\n*** Update File: fresh.py\n@@\n-x = 1\n+x = 3\n*** End Patch\n' })), null, 'a conforming patch is allowed');
  assert.ok(!existsSync(join(repo, 'patched.py')));
  const unavailableBefore = run(pre('Write', { file_path: fresh, content: 'x = 4\n' }), { SHIPGUARD_PDD: join(temp, 'absent') });
  assert.equal(unavailableBefore.permission, 'deny', 'a check that cannot run refuses the write before it happens');
  assert.match(unavailableBefore.text, /the check could not run/);
  assert.match(unavailableBefore.text, /exit 2/);
  const created = join(repo, 'created.py');
  assert.equal(run(pre('Edit', { file_path: created, old_string: '', new_string: 'x = 1  # why\n' })).permission, 'deny', 'an Edit that creates a file is checked before the write');
  assert.ok(!existsSync(created));
  assert.equal(run(pre('Edit', { file_path: created, old_string: '', new_string: 'x = 1\n' })), null);
  const legacy = join(repo, 'legacy.py');
  writeFileSync(legacy, 'a = 1  # one\nb = 2  # two\nc = 3\n');
  const partial = run(pre('Edit', { file_path: legacy, old_string: 'a = 1  # one', new_string: 'a = 1' }));
  assert.equal(partial.permission, 'deny', 'an edit that leaves a comment in the file is refused, even when it removes another');
  assert.match(partial.text, /legacy\.py: violations/);
  assert.match(partial.text, /2:8 comment/);
  assert.equal(run(pre('Edit', { file_path: legacy, old_string: 'c = 3', new_string: 'c = 4' })).permission, 'deny', 'the whole file is checked, not only the edited text');
  assert.equal(run(pre('Write', { file_path: legacy, content: 'a = 1\nb = 2\nc = 3\n' })), null, 'one write of the whole file, clean and keeping its code, is allowed');
  assert.equal(readFileSync(legacy, 'utf8'), 'a = 1  # one\nb = 2  # two\nc = 3\n');
  const mixedBefore = run(pre('Write', { file_path: join(repo, 'mixed.sh'), content: "echo hi # c\nmystery <<'EOF'\nbody\nEOF\n" }));
  assert.equal(mixedBefore.permission, 'deny', 'a certain finding is refused even when the rest of the file is indeterminate');
  assert.match(mixedBefore.text, /mixed\.sh: indeterminate/);
  assert.match(mixedBefore.text, /1:9 comment/);
  const uncoveredBefore = run(pre('Write', { file_path: join(repo, 'picture.bin'), content: 'raw' }));
  assert.equal(uncoveredBefore.permission, undefined, 'a declared limit stays visible without refusing the write');
  assert.match(uncoveredBefore.text, /exit 3/);
  assert.match(uncoveredBefore.text, /picture\.bin: uncovered/);
  assert.equal(run(pre('Write', { file_path: fresh, content: 'x = 1  # why\n' }), { SHIPGUARD_WRITE_GATE: '' }), null, 'the refusal is opt-in');

  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, 'hooks.json'), 'utf8'));
  const command = 'node "${CLAUDE_PLUGIN_ROOT}/hooks/write-zero-gate.mjs"';
  const entry = event => manifest.hooks[event].find(group => group.hooks.some(item => item.command === command));
  assert.deepEqual(entry('PostToolUse').matcher.split('|').sort(), [...WRITE_TOOLS].sort());
  assert.deepEqual(entry('PreToolUse').matcher.split('|').sort(), [...CHECKED_BEFORE, ...SHELL_TOOLS].sort());
  assert.deepEqual(entry('PostToolUseFailure').matcher.split('|').sort(), ['Bash', 'exec_command', 'local_shell', 'shell']);
  console.log('write-zero-gate smoke: passed (opt-in, native writes, patches, shell writes, commits, nested and ignored files, failures, unknown coverage, no file mutation)');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
