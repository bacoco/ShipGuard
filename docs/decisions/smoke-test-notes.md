# Notes moved out of the smoke tests

The source files listed here hold no comments. These explanations were written in them until `c754b638` and were moved here word for word when the files were next changed; the executable code of that move is identical. Each entry names the function or constant that the text explained. Section rules and the interpreter line are not kept: run the files with `node`.

## `plugins/shipguard/cli/cli-smoke-test.mjs`

### File

- cli-smoke-test.mjs — pure-function + subprocess tests for shipguard.mjs

### `cfg`

- yamlParse: config v2 shape

### `man`

- yamlParse: manifest shape (steps list of maps)

### `recordedValues`

- sg-record → CLI scalar round-trip (#193)

### Main body

- exit codes constant

### `help`

- subprocess: --help exits 0 and prints subcommands

### `code`

- subprocess: unknown subcommand exits 3

### Main body

- validateConfig

### `cfg2`

- resolveProfile

### `tmp`

- init: scaffolds and is idempotent

### `code3`

- missing config -> exit 3 for crawl

### `projBad`

- unusable base_url -> exit 3 (config), not an uncaught throw in startApp

### `projScope`

- valueless --scope -> exit 3, never a silent empty selection

### Main body

- tolerantJson

### `cons`

- normalizeConsole

### `shotDir`

- validateScreenshot

### `PNG_BASE64`

- Real 2x2 RGB PNG emitted by agent-browser 0.39.1 (two IDAT chunks).

### Main body

- Complete chunk framing and CRCs isolate dimension and compressed-data checks.

### `memoryTestPng`

- Encode complete PNGs with correct CRCs so memory guards, not broken framing, decide the result. A lying IHDR deliberately describes fewer rows than IDAT.

### Main body

- 90 million 1-bit pixels expand to valid rows from a tiny compressed file.

### `originalInflate`

- Observe the real inflater used by the imported validator: the pixel guard must run before inflation, and a small IHDR must not permit a large output.

### `jpeg`

- Real 2x2 RGB JPEG, encoded from the PNG screenshot by macOS sips. Keep the .png path: agent-browser's user config can override its encoding.

### `progressiveJpeg`

- Real 2x2 progressive JPEG encoded by Pillow/libjpeg; no runtime dependency.

### `jpegHead`

- Additional validJpeg marker/table/restart-interval coverage (#265).

### `badExtraJpegs`

- ah=3, al=1 (gap > 1)

### `snap`

- matchSnapshotRef Line shape copied from real `agent-browser 0.27.0 snapshot -i` output (element names kept from the original fixture). The previous fixture invented an `@eN` snapshot shape the binary never emits, so these assertions only ever proved the parser agreed with whoever wrote the fixture. The live probe at the end of this file is what actually pins the shape to the installed binary.

### Main body

- The ref is returned as `@eN` because that is the only spelling the consuming commands accept: `agent-browser click e9` answers "Unknown ref", and `click "[ref=e9]"` is parsed as a CSS attribute selector and finds nothing.

### `legacySnap`

- Older agent-browser emitted the bare token; keep reading it.

### `trapSnap`

- An accessible name (or a `-u` url) that itself contains `ref=eN` must not shadow the line's real ref.

### `run`

- buildRunJson

### `projR`

- loadManifests: scope filtering

### Main body

- A healthy suite reports no lost coverage — deprecated is excluded silently.

### `projU`

- loadManifests: a manifest that cannot be loaded is reported, not dropped

### Main body

- A leading document marker is outside this parser subset and is rejected.
- The scope filter runs after the parse gate, so a lost manifest is declared whatever the scope — it has no readable path/url pair to filter it on.

### `APP_U`

- End to end, through a live app and a stand-in browser, so the run reaches the visual lane instead of short-circuiting on an infra precondition (an unreachable base_url or a missing browser would make this pass for the wrong reason). Same app.start idiom as appserver-smoke-test.mjs.

### `invalid`

- executeManifest: an unknown action is an invalid manifest, never a PASS

### `savedBrowser`

- The documented expected field must drive the verdict. This stand-in browser supplies deterministic captures; these are contract tests, not UI evidence.

### `URL_BIN`

- recorded open URLs reach the real interpolator intact (#122) Capture the browser arguments; no browser or network is involved.

### Main body

- This contract concerns open; omit the generated trailing screenshot.

### `auditDir`

- audited CLI regressions (r1-z01)

### Main body

- Exercise the real recorder/parser/executor path up to the browser boundary. NUL is covered by the parser round-trip above; OS arguments cannot carry it.
- Missing/blank interpolated targets and required arguments must fail as declaration errors without picking the first unrelated button or passing an empty URL.
- Astra #273 follow-ups: no credential leak in failure_reason, browser errors stdout fallback, explicit blank selector/target rejected, validation before target resolution, absolute browser URL.
- Recorded uploads keep their targets through the real YAML parser and executor, even when selectors contain quotes, backslashes, or YAML syntax.

### `codeR`

- run without agent-browser -> exit 2 (infra), run.json declares it SHIPGUARD_AGENT_BROWSER points at a nonexistent binary (agent-browser shares nvm's bin dir with node, so PATH restriction cannot hide one without the other).

### `FAKE_F`

- exit-code aggregation: each code is an instruction, not a severity 0 "nothing to see" | 1 "look at your product" | 2 "retry, the tooling broke" | 3 "fix your declaration". The axis between 2 and 3 is whether re-running unchanged could ever help. Precedence 2 > 3 > 1 > 0. Each fixture is a full `run` over a real app and a stand-in browser, because the aggregation reads lanes that only a real run produces.

### `runFixture`

- A project-local no-op builder keeps the dashboard out of every case that is not about the dashboard (it is also the only way to control its failure).

### `fScope`

- a scope that selects nothing while the suite exists: the run asserted nothing and the fix is the scope string, not a retry

### `fLlm`

- a manifest this deterministic layer cannot evaluate is not a PASS, and a run made only of those evaluated nothing

### `fMixed`

- a pending handoff BESIDE real mechanical work is not a fault: needs-agent is a declared handoff like not-applicable, not an incomplete recette

### `emptyCalls`

- no manifests and no crawl: every individual skip is legitimate, their conjunction is a run that asserted nothing

### `fInvalid`

- an invalid manifest is closer to a bad config than to a broken machine

### `fTool`

- a tooling failure keeps 2, and outranks a declaration fault in the same run: a human who fixes only the manifest still gets untrusted evidence

### `fDash`

- logic-016: a dashboard that never built is a lane like any other, and cmdReview already maps the same crash to EXIT.INFRA

### `fGap`

- The reason an evidence gap on an ALREADY-FAILED test does not move the code: telling a CI "retry, the tooling broke" when a real, reproducible product failure is sitting in the artifact sends the human to the wrong place. It is safe because a SYSTEMIC capture failure still reaches 2 on its own — every test that would otherwise PASS is promoted to ERROR. Green both ways: this guards the decision, it does not prove the change.

### `fClean`

- non-regression: the four documented codes on their own paths

### `cliRun`

- uncaught throw -> exit 2 (infra), never 1 (findings) Without a top-level catch, any throw becomes an unhandled rejection and Node exits 1 — the code reserved for "ran, findings present". Both halves matter: main() and 4 of the 7 subcommands are synchronous, so a sync throw escapes a catch chained onto Promise.resolve(main(...)) evaluated eagerly.

### `projT`

- async path: a DIRECTORY where run.json must be written makes cmdRun throw EISDIR mid-await. The trigger used to be a scheme-less base_url — until validateConfig started rejecting that at load and returning exit 3 before anything could throw. Two correct fixes, and the old fixture stopped reproducing its own scenario: the config here is deliberately VALID, so the only thing left to fail is the write itself.

### `projS`

- sync path: a regular file where visual-tests/ must be a directory makes cmdInit's mkdirSync throw ENOTDIR synchronously, before any promise exists.

### `projRv`

- review: the exit code is read from build-review.mjs, not assumed (u-03) Every non-zero code used to become EXIT.INFRA on the untested assumption that the builder can only fail as a tool. A missing visual-tests/_config.yaml is a config fault; the builder says so with code 3 and `review` must pass it on instead of reporting a broken machine.

### Main body

- The builder's other failures stay infra, and the observed code is named rather than swallowed.

### `linkBase`

- entry guard: a symlinked invocation path must still run the CLI process.argv\[1] keeps the path the caller typed; import.meta.url carries the one the ESM loader resolved. A symlink anywhere in the path makes the two strings differ for the same file (macOS /var -> /private/var, i.e. every mktemp -d), and a string comparison then reads "imported as a library": the CLI ran nothing, printed nothing and exited 0.

### Main body

- non-regression, the reason the guard exists: importing the module must expose its functions without executing the CLI. This very file imports it above.

### `liveSource`

- Exercise the actual live-probe block with an opened browser whose click fails. This is deliberately isolated: it cannot use or close a real browser session.

### `abBin`

- matchSnapshotRef vs the real binary (fixture-vs-binary guard) The fixtures above are captured, not invented — but a captured fixture still freezes. This probe re-derives the contract from whatever agent-browser is installed: snapshot shape in, `@eN` out, and the ref actually accepted by a consuming command. A future format change fails here instead of silently breaking every click/fill/select/upload in the field. Skipped (never failed) when no browser is available, so this stays a smoke test, not an e2e suite.

### Main body

- browser already gone

## `plugins/shipguard/cli/appserver-smoke-test.mjs`

### File

- appserver-smoke-test.mjs — serve/stop lifecycle against a real tiny HTTP app

### `port`

- findFreePort returns a usable port

### `tmp`

- Fixture project: app.start is a one-line node HTTP server honoring {port}

### `out`

- serve: exits 0, prints base_url, writes .app.pid

### `res`

- the served app actually answers

### `st`

- status reports it

### Main body

- stop: kills it, removes pidfile

### `tmp2`

- serve with a command that never opens the port -> exit 2 (infra), no zombie pidfile

### `invalidRoot`

- Invalid health URLs must be rejected before any detached child exists.

### `stubbornRoot`

- A server that ignores SIGTERM retains its pidfile and reports failure.

### `groupRoot`

- The shell leader may exit while another member of its group survives.

### `cleanupRoot`

- run must surface failure to clean up the server it owns.

## `plugins/shipguard/cli/crawl-smoke-test.mjs`

### File

- crawl-smoke-test.mjs — extractAssets pure tests + end-to-end crawl on a fixture site

### `runCli`

- async subprocess runner — execFileSync would block the event loop and deadlock the in-process fixture HTTP server the CLI needs to reach

### `assets`

- extractAssets

### `multi`

- multiple URL attributes on ONE tag must all be captured

### Main body

- clean-URL page-follow rules
- #197: simulated slow resources, including HEAD -> GET fallback
- Expiration also covers the GET fallback, without counting its HEAD as a completed check.

### `budgetServer`

- Both CLI entry points persist incomplete coverage and return declaration exit 3.

### `redirectServer`

- Redirected HTML resolves relative assets against the final response URL.

### `outsideRequests`

- Redirect checks use two harmless loopback origins. The second must never receive a request, even through a same-origin hop or a HEAD -> GET fallback.

### `collectionRoot`

- A failed collection after the initial health probe must dominate a passing visual lane.

### `site`

- fixture site: index links page2; page2 has one broken img

### `proj`

- cmdCrawl subprocess: writes artifact, exits 1 on findings

### `proj2`

- unreachable base_url -> exit 2

### Main body

- #117: a linked HTTP error is neither a second finding nor a crawled page

### `headStatus`

- HEAD and GET can disagree: retain the visit and any distinct GET failure.

### Main body

- logic-007: reaching the page cap is DECLARED, never silent A site larger than the cap is not defective, so truncation is a fact in the artifact (reason-carrying, like a non-"ran" lane in run.json) and not a failure — but it must never be indistinguishable from a complete crawl.

### `projT`

- cmdCrawl end to end: capped run declares truncation and returns exit 3 (incomplete evidence); raising the cap un-truncates it and finds the real bug.

### Main body

- The crawler declares the gap; the exit aggregation decides what it costs. A crawl bounded below the site never covered the site, and "incomplete is never clean" — so not 0. Not 2 either: re-running an unchanged truncated crawl stops at exactly the same page, and 2's whole sentence is "retry". 3 is the code whose sentence is "fix a declared file", which is the only thing that can actually widen the coverage.

### `siteD`

- logic-008: a page that cannot be fetched is a finding, not a crawled page The asset half of crawl() already treats status 0 as broken; the page half discarded it. Fixture: HEAD answers 200, GET drops the connection.

## `plugins/shipguard/cli/review-serve-smoke-test.mjs`

### File

- A successful HTML build followed by a refused review start is infrastructure, while the product results stay intact. No persistent review server is started.

## `plugins/shipguard/skills/sg-record/lib/recorder-click-smoke-test.mjs`

### File

- Real toolbar capture -> unedited YAML -> deterministic CLI replay (#121). Requires an already-installed agent-browser and Chromium; installs nothing.

### Main body

- No filtering, assertion insertion, or repair of the captured actions.
- Cross-component regression: captured CSS fallback, Enter focus and scoped text checks must survive the converter and the mechanical runner together.
- Preserve existing fallback clicks; this fix must not discard every custom control.
- A bare body click can still be useful without an onclick attribute or role.

## `plugins/shipguard/skills/sg-record/lib/recorder-host-smoke-test.mjs`

### File

- Exercise the real recorder main/bridge lifecycle with an isolated Playwright boundary. Browser capture itself is covered by recorder-audit-browser-smoke-test.

### Main body

- All targets use the real CLI and a fake Playwright boundary: no DNS, TLS connection, credentials, or browser trust settings are involved.

## `plugins/shipguard/skills/sg-record/lib/recorder-navigation-smoke-test.mjs`

### File

- CE-01/CE-02/CE-03: real POST and manual history navigation + untouched YAML replay. The host's classification callback is executed verbatim with Chromium's actual history.

### `manualTraverse`

- agent-browser 0.39.1 back/forward execute history.back()/forward() in the page. Use Chromium's browser-side command for the manual-navigation witness.

### Main body

- Reproduce Astra's document-load path deterministically. A bfcache restore does not emit DOMContentLoaded, which is the host callback under test.
- Same real route as Astra's CE-02 witness; feed every visited entry to the actual host callback, including destinations suppressed after link clicks.
- Actual POST -> link -> Idle -> Back -> Forward -> Back. The browser can restore its cached POST response; replay must use history, never GET it.
- This history witness declares settling waits after the two document-changing clicks, plus a destination assertion. Keep the converted history actions untouched; the separate CE-01 witness above still replays raw recorder YAML.
- CE-03: a captured page button already traverses history. Exercise Back, Forward, and then a manual Back after an unrelated click in the same tab.
- The browser may restore One without an HTTP request. The destination assertion above proves the page; the log must not show the extra home GET.

## `plugins/shipguard/skills/sg-scout/offline-dry-run-smoke-test.mjs`

### File

- ShipGuard scout offline/dry-run smoke test. Validates the offline repo fixture against the documented shape (repos\[].{full_name,url,readme,files\[].{path,content}}) and verifies it produces a local scout report reflecting the fixture inputs — without GitHub, network, issues, or techniques-library writes.

## `plugins/shipguard/skills/sg-visual-review/monitor-smoke-test.mjs`

### File

- ShipGuard monitor endpoint smoke test. Starts the review server in an isolated fixture and exercises the audit monitor API: start, agent updates, status, completion, and persistence.

### `request`

- non-JSON response

### `waitForServer`

- keep polling

### `main`

- A new run reuses zone IDs; late events from the previous run must not overwrite its agents, complete it, or resume it from a quota pause.
- Preserve legacy clients that omit run identity and completion status.

## `plugins/shipguard/skills/sg-visual-review/review-smoke-test.mjs`

### File

- ShipGuard review dashboard smoke test. Runs against the build-review.mjs and _review-template.html files installed next to this script. It creates an isolated visual-tests fixture in /tmp, builds review.html, starts the local review server, and verifies the minimum dashboard data surface.

### `waitForServer`

- keep polling

### `checkStaticConfinement`

- Every target, including those outside _results, is harmless temporary data.

### `checkScopedIpv6Authorities`

- Inject the scoped local socket address without depending on a link-local interface being available on the machine running this integration test.

### `createFixture`

- `quarantined` is a bucket this build has never heard of, and it must survive alongside the five it knows.
- No pages/broken.yaml on disk: a producer result whose manifest is gone is still a result, and carries every additive field of report-formats.md.

### `checkYamlRegressions`

- #144: exercise YAML through the real generator and its embedded dashboard data.
- HTML stringifies step values; inspect the production parser as well to distinguish quoted booleans/numbers from the unchanged unquoted types.
- A refusal must neither create a misleading report nor rewrite existing evidence.
- All YAML readers carry the same filename diagnostic, even outside walkDir.

### `checkLastRunBanner`

- An orphan's screenshot and every producer field must survive rebuilding.

### `checkAuditRegressions`

- Native elements provide Tab/Enter/Space behavior in the browser. Here, check the rendered controls, state synchronization and focus after rebuilds.

### `checkPidRegressions`

- Execute the production stop/replacement blocks with in-memory files and signal spies only. Never send even signal 0 to a real process (#143).

### `checkCrawlHistory`

- #190: the review must not attribute A's retained crawl to B's --no-crawl run.
- A standalone review rebuild must also preserve the producer documents.

### `main`

- The dashboard is a rendering layer: it adds, it does not destroy Everything below describes what the producer wrote and what must still be there once the page a human reads has been built on top of it.
- summary and scope describe the same run: recomputing one and preserving the other made them contradict each other.
- An unknown status word is a contract fault, not selector drift
- The producer's measured reason must reach the page, not only the file.
- Unified findings (evidence-first)
- The dashboard must expose in-flight orchestration honestly: planned or running lanes are not green execution receipts.
- Execute the installed renderer, not a reimplementation or an embedded-text check. Minimal DOM seam proves row construction; browser visibility is checked separately.
- Exercise the actual audit row renderer and the unified Findings consumer.
- Config v2 parse safety: app+profiles blocks must not break the builder
- A scoped run: summary.total and scope.selected_total count the same thing, so the build must not move one of them. It used to recompute the summary over every manifest on disk and leave the scope alone.
- Observed selector drift belongs in Findings; inventory-only STALE does not. Declaration failures and tool failures must not claim browser evidence.
- An unparseable producer document is the only evidence of its own fault. Report it, do not overwrite it.
- Bootstrap (anti-over-correction): with no producer document at all, the build is the producer of last resort and must still write one.
- A second build now sees the synthesized contract as input; it must still distinguish inventory placeholders from results of an actual execution.

## `plugins/shipguard/skills/sg-improve/improve-dry-run-smoke-test.mjs`

### File

- ShipGuard improve dry-run smoke test. Validates that structured audit/visual fixtures can produce a preview report without writing .shipguard state, snapshots, source files, or GitHub issues.

### `validateFixtureSchemas`

- Assert that both fixtures carry the fields the producers (sg-code-audit, sg-visual-run) are contracted to emit. Producer-schema drift must fail here.

## `plugins/shipguard/skills/sg-improve/improve-rollback-smoke-test.mjs`

### File

- ShipGuard improve rollback smoke test. Validates the rollback contract in isolated fixtures: - existing case: files that pre-existed are restored from the newest snapshot, and the consumed snapshot is removed; - first-run case: meta.yaml records the files as absent at snapshot time, so rollback DELETES the files the run created.

### `createFirstRunCaseFixture`

- First run: both target files were ABSENT at snapshot time, so the snapshot holds no copies — only meta.yaml recording the pre-state.
- The run then created both files.

### `rollbackLatest`

- Pre-state was absent: the run created the file; rollback deletes it.

## `plugins/shipguard/skills/sg-visual-fix/visual-fix-dry-run-smoke-test.mjs`

### File

- ShipGuard visual-fix dry-run smoke test. Deterministic contract test for the dry-run flow: - the fixture fix-manifest.json is a real dashboard-export sample (top-level action "validate-and-fix" + timestamp; per-test optional boolean flags redo_entirely / revert_to_before / improve_ui; annotations with normalized 0-1 coordinates, note, and severity defaulting to "critical"), - the generated dry-run plan contains one entry per test with the correct mode label (validate-and-fix / redo / improve), - no fixture source file the plan-builder could plausibly touch is modified.

### `createFixture`

- Fixture project source files — the sentinels the plan-builder could plausibly touch (candidate files traced from each test's route).
- Real dashboard-export sample. action is ALWAYS "validate-and-fix" at the top level; per-test behavior comes from the three optional boolean flags. Test-level url is resolved; step urls are raw ({base_url} placeholder). screenshot paths are relative to visual-tests/_results/ and already include the screenshots/ prefix.
- severity intentionally omitted: the consumer must default to "critical".

### `assertManifestContract`

- Field-presence assertions on the fixture itself, so contract drift fails the test.

### `modeForTest`

- Per-test mode from the optional flags (mirrors SKILL.md Step 1).

### `buildPlan`

- Screenshot paths are relative to visual-tests/_results/ and already include the screenshots/ prefix — resolve directly, never prepend.
- Candidate files via the SKILL.md Step 2b method (static HTML route lookup from the resolved test-level url).

### `main`

- Sentinels INSIDE the fixture project that the plan-builder could plausibly touch (they are its candidate files).
