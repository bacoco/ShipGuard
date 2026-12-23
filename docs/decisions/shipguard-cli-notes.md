# Notes moved out of the CLI source

The source files listed here hold no comments. These explanations were written in them until `c754b638` and were moved here word for word when the files were next changed, except where a note says so; the executable code of that move is identical. Each entry names the function or constant that the text explained. Section rules and the interpreter line are not kept: run the files with `node`.

## `plugins/shipguard/cli/shipguard.mjs`

### File

- shipguard.mjs — ShipGuard deterministic recette CLI (single-file, zero-dep). Layered design: this file is the DETERMINISTIC layer (server lifecycle, mechanical manifest execution, crawling, artifacts, exit codes). LLM assertions (llm-check/llm-wait), code audit, and process simulation stay in the sg-\* skills, which call this CLI. Like build-review.mjs, this file is designed to be copied alone into a target project's visual-tests/ directory with `cp "$SHIPGUARD_PLUGIN_ROOT/cli/shipguard.mjs" visual-tests/`, then run with `node visual-tests/shipguard.mjs <subcommand>`. Exit codes (stable contract). Each code is an instruction, and the axis between 2 and 3 is whether re-running unchanged could ever help: 0 ran clean, no findings — nothing to look at 1 ran, findings present — look at your product 2 infrastructure error — retry; the tooling failed and this run's evidence cannot be trusted (app won't start, healthcheck timeout, agent-browser missing or crashed, dashboard build crashed) 3 the run could not be assembled or completed as declared — fix a declared file; retrying unchanged changes nothing (missing/bad config, unknown profile/check, a manifest that does not parse or names an unknown action, a scope that selects nothing, coverage bounded below the site, a run in which no lane evaluated anything) Precedence when several are true at once: 2 > 3 > 1 > 0. Untrustworthy evidence outranks a wrong declaration, because a human who fixes only the declaration gets another untrustworthy run; and an incomplete recette outranks its own findings, because a partial finding list must not read as a complete one. Incomplete is never clean.

### `yamlParse`

- YAML subset parser (indentation-based, recursive). Supported subset (everything ShipGuard configs and manifests use): nested maps at any depth, block lists of scalars, block lists of maps (first key inline after "- "), inline \[a, b] lists, single/double quoted strings, numbers, true/false/null/~, trailing "# comments". NOT supported: block scalars (| >), anchors, multi-line strings, flow maps.
- Find the CLOSING quote, then require only blank or a comment after it. Requiring the value to END with the quote missed `"http://x" # note`, which then fell through to comment stripping and kept its quotes, so new URL() threw on a perfectly ordinary config line. Stripping comments first is the opposite error: it cuts inside the quotes, turning `password: "p #ss" # note` into `"p` and typing a wrong password.
- Decode exactly the escapes emitted by sg-record, in one pass so literal backslash sequences are never decoded a second time.
- A mapping line must be consumed or rejected; never retry it or silently drop a declaration from the rest of the manifest.

### `KNOWN_CHECKS`

- Config v2

### `validateConfig`

- Every consumer (fetch, new URL(path, base), agent-browser) needs an absolute http(s) URL; app.start substitutes {port} first, so probe with a placeholder.
- stays null

### `GITIGNORE_BLOCK`

- init

### `APP_PID_FILE`

- App-under-test lifecycle

### `readAppPid`

- An empty or truncated pidfile — a crash between mkdir and write — makes Number('') === 0. pidAlive(0) is TRUE because process.kill(0, 0) probes the caller's own process group, and stopApp then runs process.kill(-0), which is process.kill(0): SIGTERM to every process in that group, the user's shell included, reported as a clean stop because both kills sit in bare catches. Only a positive integer is a PID.

### `startApp`

- Validate before spawning: a malformed health URL must not leak a child.
- not up yet
- already dead

### `stopApp`

- A pidfile that exists but carries no usable PID is not the same as no pidfile: something wrote it and the process it named may still be running. Reporting both as "nothing to stop" would hide a leaked server.
- ignore
- ignore

### `ASSET_TAG_RE`

- Static crawler (measured evidence: real HTTP checks, no LLM)

### `extractAssets`

- Two-phase scan: one tag can carry several URL attributes (e.g. &lt;video src="clip.mp4" poster="poster.jpg">) — capture them all.

### `isFollowablePage`

- A local &lt;a>/&lt;iframe> URL worth following in the BFS: explicit .html/.htm, a directory URL, or a clean URL (no extension in the last path segment). Non-HTML responses are filtered by content-type after fetch anyway.

### `fetchInOrigin`

- Inspect each Location before sending another request. Keep one signal for the whole chain, and retain fetch's twenty-hop bound for same-origin loops.

### `DEFAULT_MAX_PAGES`

- The page cap bounds the RUN, not the site: a site larger than the cap is not defective, so reaching it is declared (see `truncated` below), never a failure. crawl.max_pages in _config.yaml / --max-pages=N raises it.

### `resolveMaxPages`

- A valueless "--max-pages" (or "max_pages: true") parses as boolean true and Number(true) is 1 — that would silently cap the crawl at a single page.

### `crawl`

- url -> status
- Same rule the asset loop below already applies: a URL that cannot be fetched is status 0 and a finding. It was never crawled, so it is not a page either — counting it would inflate coverage with a dead page.
- The link check may already have reported this exact HTTP failure with its source page. Keep GET-only or different-status failures visible.
- Budget cancellation is missing evidence, never an HTTP failure.
- Replay in document order: concurrency must not reorder findings, choose a different source tag, or change BFS order and cross-page provenance.
- Reason-carrying and present ONLY when there is a gap — the same asymmetry buildRunJson enforces on lanes (a "ran" lane carries no reason). A non-empty leftover queue is exactly "stopped early with known work left".

### `tolerantJson`

- Browser output robustness layer

### `validJpeg`

- Validate the marker/scan structure of the Huffman JPEGs used by browsers. Segment lengths alone are insufficient: require a frame, referenced tables, nonempty scans and an actual end marker, including after byte-stuffed data.
- Sequential or progressive DCT.
- Quantization tables.
- Huffman tables and their symbol counts.
- Oversubscribed or forbidden all-ones code.
- Start of scan, then entropy-coded bytes.
- Unexpected standalone, reserved or unsupported marker.

### `validateScreenshot`

- User config can make agent-browser emit JPEG even at a .png path.
- Unknown critical chunk.
- Each nonempty Adam7 pass, or the single noninterlaced image, has a filter byte followed by a complete row of packed samples.
- One byte of headroom detects excess data; the exact row size is still required below.

### `snapshotRefOf`

- agent-browser spells element refs two ways across versions: the bracketed attribute emitted by 0.27+ (`- button "Buy now" [ref=e2]`) and the older bare token (`- button "Buy now" @e2`). Both name the same element, and every command that consumes one (`click`, `fill`, `select`, `upload`) wants `@eN`: a bare `e2` is refused ("Unknown ref: e2") and `[ref=e2]` is read as a CSS attribute selector and finds nothing. So accept both spellings, always emit `@eN`. Quoted spans are accessible names, not attributes — a link named `"Weird ref=e99 link"` must not shadow the real `[ref=e6]` on its own line — and `ref=` is only an attribute when it opens or follows a bracketed field, which keeps `[ref=e6, url=...?ref=e99]` (snapshot -u) reading as e6.

### `browser`

- SHIPGUARD_AGENT_BROWSER overrides the binary (alternate install path, tests)

### `LANE_STATUSES`

- run.json (lane manifest — declared work, never silent skips)

### `LANE_REMEDIES`

- A lane's status says WHAT happened; `remedy` says WHO can fix it, which is the only thing the exit code needs and the one thing a status word cannot carry (the five above are a closed set, and build-review.mjs coerces any unrecognised TEST status to STALE — inventing words is not an option here). Additive and present only when a lane needs one, the same asymmetry buildRunJson already enforces on `reason`.
- the machine failed; this run's evidence cannot be trusted, a retry may work
- a declared file is wrong or too narrow; retrying it unchanged is a no-op

### `EVALUATION_LANES`

- The lanes that can produce a verdict about the product. audit/process are always not-applicable in this CLI, llm_checks is a declared handoff to the agent layer, and review only renders what the others found — so none of them can make a run "evaluated". A future evaluation lane left out of this list fails closed (more 3s, never a false 0).

### `parseArgs`

- CLI plumbing

### `cmdInit`

- These modes do not scaffold or change configuration, results, or gitignore.

### `cmdStop`

- reported by the script

### `cmdCrawl`

- Same aggregation rule as cmdRun, so the two entry points cannot disagree about the same crawl: a bound below the site is a declaration a human must widen (3) — never "clean", and never INFRA, whose sentence is "retry". It outranks the findings it may itself have truncated away, so a partial finding list is never read as a complete one.

### `MECHANICAL_ACTIONS`

- Manifest loading + mechanical execution

### `AGENT_ACTIONS`

- Actions the declared grammar defines but this deterministic layer does not execute — the agent lane (/sg-visual-run) owns them. Listed so a manifest written in the declared grammar is never mistaken for an invalid one.

### `loadManifests`

- Returns {entries, unloadable} the way loadConfig returns {config, errors}: a manifest that cannot be loaded is lost coverage, and lost coverage is reported, never dropped. Three different situations used to leave by the same silent door; they now leave by three: unreadable / parse threw -> unloadable, reported as an uncovered route parsed but no `steps` list -> unloadable, reported as an uncovered route deprecated: true -> excluded on purpose, and silently: a retired manifest is not missing coverage (cli-smoke-test.mjs pins the exclusion) `unloadable` does not depend on `scope`: a manifest that never parsed has no readable path-or-url pair to test a scope against, so the loss is declared in every run rather than filtered out by a scope it cannot be compared to.

### `WAIT_CAP_MS`

- Per-step cap: a manifest may not park the recette for longer than this.

### `captureScreenshot`

- The result must belong to this attempt, including when the bridge fails.
- After a step that can change the page, the page must have drawn two frames first, see [the page reached by the click](replay-screenshot-page.md).

### `runStep`

- A failed step reports WHY it failed, not only that it failed. Every {ok:false} return carries the marker `kind`, and executeManifest maps it to one of the declared statuses: kind: 'tool' the browser tooling itself failed (crash, non-zero exit, unreadable capture) — no evidence was collected -> ERROR kind: 'stale' the browser answered, but a declared selector no longer resolves in the accessibility tree (UI drift) -> STALE kind: 'declaration' an assertion has no usable expectation; fix the manifest instead of retrying the browser -> ERROR (absent) the browser answered and the product did not satisfy what the step declared -> FAIL / ERROR Absence of evidence is never reported as evidence of absence.
- Older manifests use target as the key when key is absent.
- A declared duration is honoured or reported — never silently replaced by a default or clipped to the cap. An absent one keeps the 1s default.

### `executeManifest`

- Counted, never inspected for a verdict: this only records whether THIS layer evaluated anything at all, which is what separates PASS from SKIPPED below. No classification here depends on it.
- Declared but agent-owned (llm-check/llm-wait are short-circuited above, `include` reaches here): pending agent work, already declared as the needs-agent lane — not a defect.
- Anything else never ran, so nothing about it was observed and the test cannot be PASS. Set here, in the mirror of the branch above, and never through runStep: its `kind` marker describes a step that ran, and an unknown action never runs. ERROR is the only declared status that means "no verdict was produced"; `manifest_error` tells the aggregator this ERROR is an invalid manifest, not a browser crash.
- The bridge collected nothing: "no errors" was never observed, so it must not be concluded. Additive field, so an existing verdict stands.
- Record the tooling failure even when a verdict was already reached — additive, so a product FAIL keeps its own reason and its own status.
- No mechanical step ran, and no check reached a verdict either: this layer observed nothing, so PASS would claim an evaluation it never made. SKIPPED is the declared status for exactly that (report-formats.md; build-review.mjs already counts it), and the work itself stays declared in llm_steps_pending and in the needs-agent lane. A manifest that mixes agent and mechanical steps keeps its mechanical verdict — only a wholly un-evaluated one flips.

### `COPY_GROUPS`

- run / review subcommands Closed lists: never sync visual-tests/ wholesale. Tests are checked/refreshed only if installed; the CLI's original bootstrap installs just the review pair.

### `checkProjectCopies`

- content hashes remain authoritative
- Advisory only: a comparison failure must not change a run/review verdict.

### `refreshProjectCopies`

The behavior of this function changed afterwards: see [Older tool versions come from GitHub](copies-recovery-from-github.md).

- Read and validate the whole set before writing any destination.
- Stage every replacement before the first rename.
- Creation mode is filtered by the process umask.

### `resolveBuildReview`

- build-review.mjs resolves everything relative to its own directory, so it must live in the project's visual-tests/ — copy it there from the plugin.

### `cmdRun`

- 0. tool preconditions — a missing tool is infra, diagnosed before any network gate
- 1. app lifecycle
- 2. crawl lane (measured link/asset checks)
- Declared coverage gap, not a lane error. The remedy is a human raising crawl.max_pages / --max-pages or crawl.resource_budget_ms. The bound must be widened to request complete coverage. That is a declaration fault (3), and never EXIT.INFRA, whose whole sentence is "retry".
- 3. visual lane (mechanical)
- Nothing ran. If manifests were lost on the way in, that is a coverage loss, not an empty suite — run.json is the artifact that must carry it, since no visual-results.json is written on this path. A suite that EXISTS but matched nothing is a scope the human mistyped (a declaration fault); a project with no visual suite at all is not at fault here, and is judged only by whether any lane evaluated anything.
- Armed: a test in which no mechanical step ran is SKIPPED, so this count is the number of manifests this layer did not evaluate. It does NOT include `deprecated: true` manifests — those are retired on purpose and never enter the suite (see loadManifests).
- full_suite_total must count the manifests that were MEANT to run, or the field whose job is to reveal missing coverage inherits the loss it is supposed to expose. Deprecated ones are retired on purpose and stay out of both counts.
- Declared work that could not be executed stays in the machine contract instead of disappearing from it (report-formats.md).
- A test that errored collected no evidence — the recette is incomplete, which is an infra outcome, never a product finding. A manifest lost on the way in is the same incompleteness one step earlier. The reason keeps the two apart, and `manifest_error` marks the invalid-manifest tests, so a later aggregation can give them their own exit code (an invalid manifest is closer to a bad config than to a broken machine) without re-deriving anything here.
- Both remedies can be true at once. Infrastructure wins: a human who fixes only the manifest still gets a run whose evidence is untrusted.
- Every selected manifest is a handoff to the agent layer, so this lane produced no verdict. Calling that "ran" would let a run that evaluated nothing satisfy the aggregation's evaluation test.
- 4. dashboard
- logic-016: a dashboard that never built was silently logged and left out of every lane, so a run whose review artifact does not exist could still exit 0. cmdReview already maps a build-review crash to EXIT.INFRA; declaring it as a lane is what makes the two entry points agree, at no cost to the aggregation.
- A fixed port collides silently on busy hosts (spawn is detached) — allocate a free one, then confirm the server actually came up (the free port could be stolen between allocation and listen).
- Optional tooling that is deliberately absent — declared, no remedy, and no effect on the exit code.
- exit aggregation An incomplete recette is never "clean", and a broken tool never masquerades as a product finding. Both halves of that rule need to know WHO can fix a lane, not only that it is unhappy — which is what `remedy` carries. Precedence 2 > 3 > 1 > 0, justified at the top of this file.
- A run in which no lane evaluated anything asserts nothing about the product, so it cannot be clean — and no single lane is at fault, so the fact is run-level. Each lane's own skip may be perfectly legitimate; it is their conjunction that is empty.
- The three infra early-returns already record the code they returned; recording it here too makes run.json self-describing on every path.

### `cmdReview`

- u-03: mapping every non-zero code to infra assumed build-review.mjs can only fail as a tool. It cannot: a missing visual-tests/_config.yaml is a config fault and says so with code 3. Read the code the builder reported instead of assuming one, and name any other code on stderr so the next one added there is not swallowed the same way. Its exit 1 (PID file, port) stays infra: a tooling failure is never "findings present".

### `invokedAsCli`

- Direct invocation vs library import. process.argv\[1] keeps the path the caller typed while import.meta.url carries the one the ESM loader resolved, so the two name the same file through different strings whenever a symlink is in the path (macOS /var -> /private/var, i.e. every mktemp -d). Comparing them as strings made the CLI a silent no-op there: exit 0, no output, no command run. Compare resolved real paths instead; on any error, assume library import and stay quiet.

### Main body

- main() and 4 of the 7 subcommands are synchronous: calling main inside .then() turns a synchronous throw into a rejection .catch can see.
- An uncaught throw is a tooling failure, never "findings present" — the same mapping cmdReview applies to a build-review.mjs crash. Without this catch an unhandled rejection exits 1, the code reserved for product findings.

## `plugins/shipguard/cli/copies-smoke-test.mjs`

### File

- Project-copy upgrade regressions. Every write stays in temporary fixtures.

### Main body

- Checking alone does not scaffold config, gitignore, outputs, or backups.
- A readable entry point cannot hide missing or changed recorder companions.
- A selected source need not contain a new CLI: the remedy must invoke the current checker, carrying that explicit source through to the refresh.
- Inject one filesystem rename failure after the first file was replaced.
