# ShipGuard Codex Migration

Use this when a machine still has an older local Codex adapter such as `shipguard-codex@personal`, or when Claude and Codex point at different marketplace sources.

Both ShipGuard marketplaces publish the same skill collection from `plugins/shipguard/skills/`.
Use the same ShipGuard release in Claude Code and Codex. In projects using the plugin, select the ShipGuard plugin’s
`grill-goal` entry so a separately installed personal variant cannot silently substitute different
instructions. The repository consistency check verifies the marketplace and skill paths.

## 1. Inspect Current Installs

```bash
codex plugin list
claude plugin list
```

If both `shipguard-codex@personal` and `shipguard@shipguard` appear, keep `shipguard@shipguard` and remove the old adapter.

## 2. Remove Old Codex Adapter

```bash
codex plugin remove shipguard-codex@personal
```

If your Codex CLI uses a different remove command, run:

```bash
codex plugin --help
```

Then remove the stale adapter name shown by `codex plugin list`.

If removal fails with an error such as:

```text
failed to remove existing plugin cache entry: Operation not permitted
```

rerun with permission to modify the Codex plugin cache. The remove command updates local config and deletes the cached plugin entry, so sandboxes may block it even though it is only local cleanup.

After removal, verify:

```bash
codex plugin list
```

`shipguard-codex@personal` should be absent or listed as not installed. `shipguard@shipguard` should remain installed.

## 3. Install Official ShipGuard Entry

```bash
codex plugin marketplace add bacoco/shipguard
codex plugin add shipguard@shipguard
codex plugin list
```

The expected entry is `shipguard@shipguard` at the current plugin version.

### Trust the mission-lock hook

Codex requires explicit trust for plugin hooks. Open the Hooks settings, review the ShipGuard hook,
trust its current definition, and start a new thread. The hook is read-only and injects mission
guidance on every configured lifecycle event, independently of model and reasoning effort. The hook
is on by default and can be turned off persistently, then back on, by speaking normally in the chat;
that preference is stored in `~/.shipguard/mission-lock.json`, which the hook reads but never writes.
Strict Delta is separate: off by default, it applies only to the current task when the user
explicitly asks for it.

This activation supplies proportional guidance, not a mandatory full checkpoint. Simple questions
get direct answers; work requests start with a short visible restatement; a user's yes covers every
reversible step until their next no, and only accounts and their rights, secrets, destructive
actions, and production need a fresh yes. The current agent makes this decision without another model or keyword gate.
Native permissions still apply. Previously loaded skill text may remain in an existing conversation;
installation and hook trust alone do not prove the behavior of every already-running session.

If the hook is not trusted, the mission guard remains available when explicitly requested in chat,
but automatic activation is not guaranteed.

After updating ShipGuard, restart Codex and check `/hooks` even when the plugin version updated
and the hook commands did not change. If ShipGuard entries show `modified`, review and trust their
current definitions again. Installed version and hook trust status must be checked separately;
re-approval after an update was observed with Codex CLI 0.173.0 using a local adapter preserving
the upstream hooks (2.18.5 to 2.18.6: `modified` 10/10, then `trusted` 10/10 after re-approval in
`/hooks`). Reproduction with the official `shipguard@shipguard` package remains pending.

## 4. Refresh Claude

If Claude Code does not have ShipGuard yet, install it from the marketplace:

```bash
claude plugin marketplace add bacoco/shipguard
claude plugin install shipguard@shipguard
```

If it is already installed that way, update it:

```bash
claude plugin update shipguard@shipguard
claude plugin list
```

Restart Claude Code after updating. Claude and Codex use separate plugin caches, so updating one side does not refresh the other.

## 5. Validate

The smoke-test scripts ship inside the plugin; they only appear under `visual-tests/` after the `sg-visual-review` bootstrap copies them into a project. On a fresh install, run them straight from the plugin:

```bash
node "$SHIPGUARD_PLUGIN_ROOT/skills/sg-visual-review/review-smoke-test.mjs" --port=23101
node "$SHIPGUARD_PLUGIN_ROOT/skills/sg-visual-review/monitor-smoke-test.mjs" --port=23102
node "$SHIPGUARD_PLUGIN_ROOT/skills/sg-mission-lock/scripts/mission-lock-smoke-test.mjs"
```

Or run `/sg-visual-review` once in your project (the bootstrap copies the scripts), then:

```bash
node visual-tests/review-smoke-test.mjs --port=23101
node visual-tests/monitor-smoke-test.mjs --port=23102
```

If local ports are blocked, rerun with another `--port` or grant loopback bind permission in the sandbox.

## Optional dialogue hooks (2.11.0)

After updating, review the new command definitions in the Hooks settings and start a new thread. They remain
no-ops until explicitly enabled; the new hook definitions can need fresh trust even though the
mission-lock handler is unchanged. Read [dialogue-hooks.md](dialogue-hooks.md) for enable/disable
options and the distinction between installed, trusted, executed and semantically checked.
