---
name: sg-record
description: Use when a user flow should be captured by demonstration — records browser interactions with Playwright into a replayable ShipGuard visual test manifest.
context: conversation
argument-hint: "<url> [--name <name>] [--storage <auth.json>] [--save-storage <path>] [--check-timeout <ms>] | --check"
---

# /sg-record — Macro Recorder

Record your browser interactions and convert them into replayable ShipGuard YAML test manifests. Like Excel's macro recorder, but for visual testing.

## Pipeline Position

```
sg-visual-discover (auto) ──┐
                             ├──► manifests/ ──► sg-visual-run ──► sg-visual-review ──► sg-visual-fix
sg-record (human)         ───┘
```

`sg-discover` scans code to auto-generate tests. `sg-record` captures what a **human** does manually. Both produce the same YAML format — zero changes to the rest of the pipeline.

## Invocations

| Command | Behavior |
|---------|----------|
| `/sg-record http://localhost:6969` | Open recorder on the given URL |
| `/sg-record http://localhost:6969 --name login-flow` | Record with a preset manifest name |
| `/sg-record http://localhost:6969 --storage auth.json` | Skip login by loading saved auth state |
| `/sg-record http://localhost:6969 --save-storage auth.json` | Save auth state after recording (for reuse) |
| `/sg-record http://localhost:6969 --check-timeout 30000` | Raise the preflight GUI-launch timeout (ms, also applies to `--check`) |
| `/sg-record --check` | Check Playwright, Chromium, and headed browser launch prerequisites |

All value flags accept both forms: `--name login-flow` and `--name=login-flow` (same for `--storage`, `--save-storage`, `--check-timeout`).

## How It Works

### 1. Launch

Run the recorder script:

```bash
node visual-tests/sg-record.mjs <url> [--name <name>] [--storage <auth.json>]
```

This opens a **Playwright Chromium** browser targeting the URL with a floating recording toolbar injected in the bottom-right corner.

### 2. Record

The user navigates the app normally. Every interaction is captured automatically:

| User action | Recorded as |
|-------------|-------------|
| Click a button/link | `action: click, target: "Button text"` |
| Fill an input field | `action: fill, target: "Field label", value: "typed text"` |
| Press Enter in a form field | `action: press, selector: "#field", key: "Enter"` — restore the field focus before pressing |
| Select a dropdown option | `action: select, target: "Label", value: "Option"` |
| Upload a file | `action: upload, file: "{data.upload_file}"` — `upload.file` must be a project-relative path, so the recorder emits a `{data.*}` placeholder plus a `data:` stub you must point at a real file |
| Navigate to a new page | `action: open, url: "/new-page"` |
| Browser Back / Forward through recorded document history | `action: back` / `action: forward` |
| Observe an internal route change after an interaction | `action: assert_url, expected: "/new-page"` — verify the route without reloading |

A checkbox or radio state change records one `click`. When an action has no text label, its CSS address is emitted as `selector:` rather than a text `target:`.

The manifest always starts with an `open` step for the URL the recorder was launched on. New tabs and popups get the toolbar injected too (best effort) — a popup that closes before injection completes (e.g. an instant OAuth redirect window) records nothing.

Document-history traversals use `back` and `forward`, preserving cached POST responses instead of reopening their URL with GET. Each action traverses one entry; a traversal across several entries emits that many actions. New link/form destinations already caused by a recorded action do not add an `open`. The host observes document-load events; restoration solely from the browser's back/forward cache without such an event is not captured by this path.

### 3. Toolbar Controls

The floating toolbar shows recorded steps in real-time:

| Control | What it does |
|---------|-------------|
| **Step list** | See every recorded action, scrollable |
| **Undo** | Remove the last step (repeatable) |
| **Delete (x)** | Remove a specific step without affecting others |
| **Pause / Resume** | Stop recording temporarily (navigate freely without capturing) |
| **Check** | Mark an element as an assertion (see below) |
| **Stop** | End recording, save manifest |
| **Minimize** | Collapse toolbar to a compact bar |

### 4. Check Mode (Assertions)

Click **Check** to enter assertion mode:
1. Toolbar border turns amber
2. Hover over elements to see what will be captured (amber highlight)
3. Click on the element you want to verify
4. The recorder captures its text content as an `assert_text` step, scoped to the chosen element with `selector:`. An element without text is rejected with a visible message; choose an element containing text.
5. If the text is long (>80 chars), it becomes an `llm-check` instead (severity `warning`; AI judges the assertion at replay time)
6. A screenshot is auto-captured at each check point
7. Check mode deactivates after one capture

### 5. Stop and Save

Click **Stop** in the toolbar:
1. If no `--name` was given, the recorder asks for a manifest name (interactive terminals only — when stdin is not a TTY the recorder refuses to start without `--name`)
2. Actions are converted to ShipGuard YAML format
3. Manifest saved to `visual-tests/manifests/recorded-<name>.yaml`
4. Terminal shows the replay hint: `/sg-visual-run recorded-<name>` (sg-visual-run has no `--manifests` flag — specific manifests are selected by natural language)
5. If upload steps were recorded, the terminal lists the recorded filenames and reminds you to point the manifest's `data.upload_file*` entries at real project files

## Output Format

The recorder produces standard ShipGuard YAML manifests:

```yaml
name: "login-flow"
description: "Recorded session for login-flow"
priority: medium
requires_auth: false
timeout: 60s
tags: [recorded]
source: recorded
recorded_at: "2026-04-11T14:30:00Z"

steps:
  - action: open
    url: "{base_url}/login"

  - action: fill
    target: "Username"
    value: "demo-user"

  - action: fill
    target: "Mot de passe"
    value: "{credentials.password}"

  - action: click
    target: "Se connecter"

  - action: assert_text
    expected: "Tableau de bord"

  - action: screenshot
    filename: "login-flow-check-1.png"
```

Notes on the format:

- Standalone `screenshot` steps use `filename:` (the `screenshot:` key exists only as evidence on `llm-check` steps, which the recorder does not emit).
- Screenshot filenames are namespaced with the manifest name (`<name>-check-N.png`, `<name>-final.png`) so parallel manifests never collide.
- `requires_auth: true` tells the runner to execute `_shared/login.yaml` BEFORE the steps. The recorder sets it to `true` only when auth was external to the recording (`--storage` was used). A recording that captured its own login keeps `requires_auth: false` — otherwise the runner would log in twice.
- The `source: recorded` field distinguishes recorded manifests from auto-generated ones (`source: discovered`).

## Test Library in Review Page

Recorded manifests appear as cards in a dedicated **"Recorded Tests"** tab in the review page (`/sg-visual-review`):

- Each card shows: name, step summary, step count, check count, recording date
- Select one or multiple cards
- Click **"Run N tests"** to get the CLI command for `sg-visual-run`
- Results appear in the existing Visual Tests tab after execution

## Authentication

Playwright opens a fresh Chromium — the user is not logged in by default.

- **Without `--storage`**: Login manually during recording. Login steps become part of the manifest, and the manifest gets `requires_auth: false` (it logs itself in).
- **With `--storage auth.json`**: Load saved cookies/localStorage to skip login. The manifest gets `requires_auth: true` so the runner executes `_shared/login.yaml` before replaying the steps.
- **First time**: Use `--save-storage auth.json` to capture auth state after logging in. Reuse with `--storage auth.json` on subsequent recordings.

Sandbox note: Playwright/browser sockets and dependency installs may need explicit permission. See [../../docs/sandbox.md](../../docs/sandbox.md).

## Execution Steps for the Skill

When the user invokes `/sg-record`, follow ALL steps in order. Do NOT skip any step.

### Step 1: Parse arguments

Parse the URL from the user's input. If missing, ask: "What URL do you want to record on?"
Store any flags: `--name`, `--storage`, `--save-storage`.

### Step 2: Bootstrap — Install recorder files into the project

The recorder runtime files ship with this plugin. They must be copied to the target project's `visual-tests/` directory before first use.

**Determine the plugin skill directory.** This is the directory containing THIS SKILL.md file. It is shown in the "Base directory for this skill" header when the skill loads. Store it as `SKILL_DIR`.

**Compare existing copies before bootstrap** (read-only; includes review files and recorder libraries):

```bash
node "${SKILL_DIR}/../../cli/shipguard.mjs" init --check-copies
```

Report any advisory difference or missing companion and preserve the current copies. Do not infer
that a different file is older: projects may pin or customize their tools. Only if the user explicitly
requests a refresh, run the printed command, equivalent to:

```bash
node "${SKILL_DIR}/../../cli/shipguard.mjs" init --refresh-copies
```

Only installed tool groups are refreshed, and no local backup is kept. A copy is replaced only when
its present bytes are on GitHub: in a pushed commit of the project, or in an older ShipGuard version.
The command prints how to get each replaced version back from its full commit SHA. A copy that is not
on GitHub stays in place together with its tool group, and the exit code is 3: commit and push it,
then run the command again. It does not alter scenarios, config, authentication state, results or dependencies.
When using a copied CLI instead, supply `--plugin-root=/path/to/plugins/shipguard`; an unavailable
source is not proof that the copies are current.

**Check if recorder is already installed:**

```bash
test -f visual-tests/sg-record.mjs && echo "INSTALLED" || echo "NOT_INSTALLED"
```

**If NOT_INSTALLED**, copy all recorder files from the plugin directory `SKILL_DIR`. Keep these steps
sequential, because `cp` depends on `mkdir`:

```bash
mkdir -p visual-tests/lib visual-tests/manifests
cp -n "${SKILL_DIR}/sg-record.mjs" visual-tests/
cp -n "${SKILL_DIR}/lib/actions-to-yaml.mjs" visual-tests/lib/
cp -n "${SKILL_DIR}/lib/recorder-toolbar.js" visual-tests/lib/
cp -n "${SKILL_DIR}/lib/recorder-toolbar.css" visual-tests/lib/
cp -n "${SKILL_DIR}/lib/actions-to-yaml.test.mjs" visual-tests/lib/
cp -n "${SKILL_DIR}/lib/integration-test.mjs" visual-tests/lib/
```

**Also check the review page files** (needed for the Recorded Tests tab):

```bash
test -f visual-tests/build-review.mjs && echo "REVIEW_INSTALLED" || echo "REVIEW_NOT_INSTALLED"
```

If REVIEW_NOT_INSTALLED, copy from the sg-visual-review skill:

```bash
REVIEW_DIR="${SKILL_DIR}/../sg-visual-review"
cp -n "${REVIEW_DIR}/build-review.mjs" visual-tests/
cp -n "${REVIEW_DIR}/_review-template.html" visual-tests/
cp -n "${REVIEW_DIR}/review-smoke-test.mjs" visual-tests/
cp -n "${REVIEW_DIR}/monitor-smoke-test.mjs" visual-tests/
```

Print: `Recorder files installed to visual-tests/`

### Step 3: Check Playwright

```bash
node visual-tests/sg-record.mjs --check
```

Expected success output:

```text
PLAYWRIGHT_OK
CHROMIUM_OK
GUI_LAUNCH_OK
```

Do not use `npx playwright --version` as a precheck; outside a Node project it can hang or try the network. If the check fails, use its diagnostic. Common failures:
- `PLAYWRIGHT_MISSING`: install the Node package in the project. A Python or global `playwright` command is not enough because `sg-record.mjs` runs `await import('playwright')`.
- `CHROMIUM_MISSING`: run the browser install.
- `GUI_LAUNCH_FAILED`: grant browser/GUI launch permission or use an environment with headed Chromium support. The check uses a 15s launch timeout and retries once; increase it with `SHIPGUARD_RECORD_CHECK_TIMEOUT=30000` or `--check-timeout=30000` on slow first launches.

If Playwright is missing, tell the user:

```bash
npm install --save-dev playwright
npx playwright install chromium
```

If there is no `package.json`, include `npm init -y` before the install command. Stop after giving the install command; do not keep retrying networked installs.

### Step 4: Check target URL is reachable

```bash
curl -s -o /dev/null -w "%{http_code}" --max-time 5 "<url>"
```

If not 200, warn the user but continue (they may want to record on a page that requires auth).

### Step 5: Create config if missing

If `visual-tests/_config.yaml` does not exist, create a minimal one:

```bash
cat > visual-tests/_config.yaml << EOF
base_url: "<url_origin>"
EOF
```

Where `<url_origin>` is extracted from the user's URL (e.g., `http://localhost:3000` from `http://localhost:3000/dashboard`).

### Step 6: Launch the recorder

For agent-driven runs, two rules are MANDATORY:

1. **Always pass `--name <name>`.** The recorder cannot prompt for a name when stdin is not a TTY — it refuses to start without `--name` in that case. Derive a name from the user's request (e.g. `login-flow`) or ask before launching.
2. **Run in the background** (Bash tool with `run_in_background: true`). A foreground Bash call times out mid-recording while the user is still interacting with the browser.

```text
node visual-tests/sg-record.mjs <url> --name <name> <flags>
```

Tell the user: "Browser is open. Navigate your app, click Check to mark verifications, click Stop when done."

### Step 7: Wait and report

The recording ends when the user clicks Stop in the browser toolbar. Check the background task for completion (poll its output; the process prints `Saved N steps to ...` and exits when done) — do not block a foreground shell on it.

Report: manifest path, step count, and the replay hint: `/sg-visual-run recorded-<name>`. If upload steps were recorded, relay the terminal warning — the manifest's `data.upload_file*` entries must be pointed at real project-relative files before replay.

Offer: "Want to run these tests now with `/sg-visual-run recorded-<name>`? Or see all recordings with `/sg-visual-review`?"

## File Structure (after bootstrap)

```text
visual-tests/
  sg-record.mjs              — CLI entry point (copied from plugin)
  lib/
    recorder-toolbar.js       — Injected toolbar (copied from plugin)
    recorder-toolbar.css      — Toolbar styles (copied from plugin)
    actions-to-yaml.mjs       — Conversion: actions → YAML (copied from plugin)
    actions-to-yaml.test.mjs  — Unit tests (copied from plugin)
    integration-test.mjs      — Pipeline smoke test (copied from plugin)
  manifests/
    recorded-*.yaml           — Output from recordings (user-generated)
  build-review.mjs            — Review page builder (from sg-visual-review)
  _review-template.html       — Review page template (from sg-visual-review)
  review-smoke-test.mjs        — Review dashboard smoke test
  monitor-smoke-test.mjs       — Monitor endpoint smoke test
  _config.yaml                — Project config (base_url, credentials)
```

## Integration Smoke Test

Use a disposable project prepared with the recorder and review files from Step 2,
including `visual-tests/lib/actions-to-yaml.mjs`, `visual-tests/lib/integration-test.mjs`,
`visual-tests/build-review.mjs`, and `visual-tests/_review-template.html`.
Create `visual-tests/_config.yaml` as described in Step 5; for this test, a minimal
`base_url: "http://localhost:6969"` is sufficient. From that project's root, run:

```bash
node visual-tests/lib/integration-test.mjs
```

The expected result is `11 pass, 0 fail`. The test checks conversion of synthetic
actions into a manifest and its inclusion in the generated review HTML. It requires
Node.js, without Playwright or a running application; browser recording, replay,
and the rendered review interface are not covered.

Run the copied test in the prepared project: its paths are relative to the test
file, so changing the working directory does not make the plugin-source copy use
the project's generator or configuration. Generator failures print their exit
status and diagnostic, and the test exits with code 1.

The test writes `visual-tests/manifests/recorded-integration-test.yaml`, then removes it, and
rebuilds files under `visual-tests/_results/`. Use only a disposable project: an
existing manifest with that name would be overwritten and removed, and generated
review results are not restored.
