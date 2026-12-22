# Zero-comment gate and write hook

Issue: [#288](https://github.com/bacoco/ShipGuard/issues/288). Deterministic, report-only check of
authored files against the project rule served by `pdd rule`. It never rewrites a file.

## Parts

| Part | Path | Dependencies |
|---|---|---|
| Gate (core CLI) | `plugins/shipguard/cli/zero-comment-gate.mjs` | Node.js 20+ built-ins only |
| Analyzer package `pdd-analyzers` (own version, schema `pdd-analyzers/1`) | `plugins/shipguard/analyzers/pdd-analyzers/` | `typescript` 5.9.3 (JS/TS), `python3` (Python), PyYAML (YAML), `bash` (shell syntax) |
| Post-write hook (opt-in) | `plugins/shipguard/hooks/write-zero-gate.mjs` | the gate |

Install the analyzer dependency before running tests or the gate.

In a source checkout, before `node scripts/run-smoke-suite.mjs`:

```bash
npm ci --prefix plugins/shipguard/analyzers/pdd-analyzers
```

For an installed plugin, the plugin cache is never written to. Copy
`plugins/shipguard/analyzers/pdd-analyzers` from the same release to a stable directory outside the
cache, without `node_modules`. Install it there and point the gate and the hook at it:

```bash
npm ci --prefix /stable/path/pdd-analyzers
export SHIPGUARD_ANALYZERS=/stable/path/pdd-analyzers
```

`npm ci` installs exactly the version and integrity recorded in `package-lock.json`. A missing
dependency is reported as `unavailable` (exit 2) for the affected files, never as clean.

## Gate command

```bash
node plugins/shipguard/cli/zero-comment-gate.mjs [--pdd <command>] [--rule-sha256 <hex>] [--analyzers <dir>] [--] <file>...
```

| Option | Environment | Default |
|---|---|---|
| `--pdd` | `SHIPGUARD_PDD` | `pdd` on `PATH` |
| `--rule-sha256` | `SHIPGUARD_RULE_SHA256` | none: the rule is only checked for self-consistency |
| `--analyzers` | `SHIPGUARD_ANALYZERS` | `../analyzers/pdd-analyzers` next to the gate |

Rule check, on every run: the bytes printed by `pdd rule` must be UTF-8 text ending with a line feed,
their SHA-256 must equal the lowercase hex printed by `pdd rule --sha256`, and, when an expected
fingerprint is given, that fingerprint too. `rule.status` is `verified` (pinned and equal),
`consistent` (not pinned), `mismatch`, `invalid`, `unavailable` or `failed`.

Output: one JSON object on stdout, schema `shipguard/zero-comment-gate/1`, with `exit`, `rule`,
`analyzers` (name, version, path), `summary` and `files`. Each file carries `path`, `sha256`,
`language`, `status`, `findings` (`rule`, `line`, `column`, `length`), `inventory`, `stale` and an
optional `reason`. Positions are 1-based; columns and lengths count Unicode code points. No file
content is copied into the report.

### Exit codes

Precedence when several apply: 2 > 3 > 1 > 0.

| Code | Meaning |
|---|---|
| 0 | Every file analyzed and free of findings; rule consistent or verified |
| 1 | Certain syntactic findings in at least one file |
| 2 | Tooling cannot be trusted: `pdd` or an analyzer missing or failing, malformed analyzer report, or a file changed during the check (`stale`) |
| 3 | Incomplete as declared: format not covered, indeterminate or unparsable file, missing input, rule fingerprint mismatch or invalid rule text, usage error |

### File statuses

`clean`, `violations` (exit 1); `uncovered`, `indeterminate`, `invalid`, `missing` (exit 3);
`unavailable`, `failed` (exit 2).

### Findings

| Rule | Meaning |
|---|---|
| `comment` | Any comment, including documentation comments and directives written as comments (`# type:`, `// @ts-ignore`, encoding cookies) |
| `shebang` | Interpreter line at the top of the file |
| `docstring` | Python module, class or function docstring |
| `inert-string` | String expression statement with no effect (Python, JS/TS outside the directive prologue) |
| `doc-reinjection` | `__doc__` read or written (Python), `#[doc = ...]` attribute (Rust) |

`inventory` lists literals that contain whitespace, and JS directive prologues, with their positions.
They are not findings: whether such text is code, a parameter or a resource is decided by reviewing
its consumers.

### Coverage

| Language | Extensions | Method |
|---|---|---|
| Python | `.py`, `.pyi`, shebang `python*` | CPython `tokenize` and `ast` |
| JavaScript / TypeScript | `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`, `.tsx`, shebang `node` | TypeScript compiler parse tree |
| YAML | `.yaml`, `.yml` | PyYAML scanner; text between tokens |
| Shell | `.sh`, `.bash`, shebang `sh`/`bash`/`dash` | lexer, then `bash -n` |
| Rust | `.rs` | lexer (nested comments, raw strings, lifetimes) |
| SQL | `.sql` | ANSI/PostgreSQL lexer |
| JSON | `.json` | `JSON.parse` and string scan |

Everything else is `uncovered` (exit 3), including mixed formats (HTML, Vue, Markdown, notebooks),
JSONC, Makefiles, zsh and files that are not UTF-8. Dialect-dependent constructs are
`indeterminate`: `#` or a backslash in a standard SQL string, nested SQL block comments, a `case`
statement inside a nested shell command, `#` at a word start inside `(( ))`, and command
substitutions containing `#` inside an expanding here-document.

## Write hook

Disabled unless the session environment sets:

```bash
export SHIPGUARD_WRITE_GATE=1
```

On `PostToolUse` for `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `apply_patch` and shell tools it
runs the gate on the whole of every written file and adds the result to the agent context
(`additionalContext`). It does not block, revert or edit anything and is silent when the gate
returns 0.

| Tool input | Files checked |
|---|---|
| `file_path`, `notebook_path`, `path` | That file, relative to the session `cwd` |
| Patch text (`*** Begin Patch`) | Added, updated and moved-to files; deleted and moved-from files are skipped |
| Shell command in a Git work tree | Files whose size or modification time changed since `PreToolUse`; every modified or untracked file when no snapshot exists |
| Shell command outside a Git work tree | None; the hook reports that coverage is unknown |

The shell snapshot is a temporary file keyed by session and tool-use id, removed after use.

Limits: shell writes to ignored files or outside the work tree, writes by MCP tools, and versions
overwritten before the hook runs are not observed. A complete write journal belongs to the caller.
