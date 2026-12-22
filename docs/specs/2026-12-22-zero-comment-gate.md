# Zero-comment gate: decision record

Issue [#288](https://github.com/bacoco/ShipGuard/issues/288). Base `c198d4bf`. Contract:
[`plugins/shipguard/docs/zero-comment-gate.md`](../../plugins/shipguard/docs/zero-comment-gate.md).

**Before.** ShipGuard had no check of written files. `PostToolUse` ran only `dialogue-check.mjs`.
**After.** A dependency-free gate command, a separately versioned analyzer package and an opt-in
post-write hook. Nothing is rewritten on detection.

Each entry lists the constraint, the options, the choice, the reasons and the evidence.

## D1. Where the analyzer package lives

- Constraint: analyzers stay outside the zero-dependency core. The hook must find them in an
  installed plugin.
- Options: (a) a separate repository; (b) a top-level `packages/` directory; (c) `plugins/shipguard/analyzers/pdd-analyzers/`
  with its own `package.json`, version and report schema.
- Choice: (c). The package ships inside the plugin, so the hook can resolve it next to the gate. The
  core reaches it only through a subprocess and the `pdd-analyzers/1` JSON contract.
- Rejected: (a) needs a new repository and a second distribution channel, outside this change.
  (b) is not part of the plugin, so an installed hook could not find it.
- Evidence: the gate smoke test asserts that the gate imports only `node:` modules. Missing, malformed or
  crashing analyzer packages yield exit 2.

## D2. JavaScript and TypeScript parsing

- Constraint: only syntactic facts. A `/` can start a regular expression or a division, and JSX text may contain `//`.
- Options: (a) the TypeScript compiler as a pinned dependency; (b) a hand-written lexer; (c) a Node
  built-in (Node 20 exposes no parser).
- Choice: (a), `typescript` 5.9.3, pinned with registry integrity in `package-lock.json`. Comments
  are collected as leading and trailing trivia of every token of the parse tree. JSDoc subtrees and
  JSX text are skipped.
- Rejected: (b) would decide regex-versus-division without parser context.
- Consequences: `npm ci --prefix plugins/shipguard/analyzers/pdd-analyzers` is required. Without it,
  JS/TS files are `unavailable` (exit 2), and the analyzer smoke test fails with the install
  command instead of passing untested.
- Evidence: the analyzer smoke test covers trailing comments, comments in template substitutions,
  `// @ts-ignore`, JSX text, regular expressions containing `//`, and divisions.
  Mutation check: when trailing ranges are removed, the test fails.

## D3. Python and YAML

- Choice: CPython `tokenize` for comments and the shebang, and `ast` for docstrings, inert strings
  and `__doc__`. For YAML, PyYAML tokens. Any `#` in the text between tokens is a comment. Any other
  character there is `indeterminate`.
- Interpreter flags: `python3 -E`, not `-I`. `-I` also hides user site-packages, where PyYAML was
  installed on the development host, and that made every YAML file `unavailable`. `-E` still ignores
  the `PYTHON*` variables. The script directory is the package's own.
- Evidence: the test passes Python files with comments, a shebang, an encoding cookie, docstrings
  at three levels, an inert string, `description=__doc__` and `f.__doc__`. A YAML `#` inside a
  quoted scalar or a block scalar is not reported.

## D4. Shell, Rust and SQL

- Constraint: no native AST tool was available (no `shfmt`, `tree-sitter` or parse-only `rustc`),
  and installing host tools was out of scope.
- Choice: deterministic lexers in the package. For shell, `bash -n` (no execution, empty
  environment apart from `PATH`) also validates the syntax. Constructs whose lexing depends on
  context or dialect are `indeterminate`, never clean.
- Bash rules were observed, not assumed, on bash 3.2: `#` after `>`, `;`, `|`, `&` opens a comment.
  After a backslash-newline it continues the current word. Inside `(( ))` it is not a comment
  (arithmetic error). Inside `[[ ]]` it is one.
- Evidence: positive and negative fixtures per language, including here-documents, `$#`, `${#x}`,
  `16#ff`, raw strings, char literals and lifetimes, nested Rust block comments, `#[doc = ...]`,
  SQL dollar quoting and `E'...'`. Mutation checks on shell comments and Rust `doc` attributes fail
  the test.

## D5. Literals

- Owner decision: the detector settles proven syntactic facts. Possibly externalizable literals
  need an inventory and a reasoned review decision.
- Choice: literals that contain whitespace, and JS directive prologues, are listed in `inventory`
  with positions. They are not findings and do not change the exit code.

## D6. Exit codes and rule identity

- Choice: reuse the 0/1/2/3 meanings and the 2 > 3 > 1 > 0 precedence of `shipguard.mjs`. A file
  that changed between hashing and the end of the check is `stale` (exit 2). A rule fingerprint
  mismatch is exit 3. A missing `pdd` is exit 2, and the analysis is still reported.
- Rule check: the gate hashes the exact bytes of `pdd rule` and compares the hash with
  `pdd rule --sha256`, then with an expected fingerprint when the caller pins one. There is no skip
  option. `pdd rule --json` is not consumed because its shape is not published yet.
- Evidence: the gate smoke test uses a fake `pdd`. It covers verified, consistent, pinned mismatch,
  self-hash mismatch, text without a final line feed, an absent command, stale input and usage
  errors.

## D7. Hook behavior

- Constraint: report, never rewrite. Any new blocking rule requires the requester's agreement.
- Choice: opt-in through `SHIPGUARD_WRITE_GATE=1`, like the dialogue hooks. The result is reported
  as `additionalContext` and is silent when clean. Blocking review or delivery is left to the
  caller, which reads the gate's exit code.
- Correction after review of `0437260b`: the first version overstated its shell coverage. It
  compared `git status` before and after, so it missed files committed by the same command,
  nested repositories, ignored files, failed commands and versions committed then rewritten. Its
  `git status` also rewrote `.git/index`. See D10 for the replacement.
- Evidence: see D10.

## D8. Output through pipes

- Found while self-checking: `process.exit()` right after writing to a pipe truncated reports above
  about 16 KiB. The gate then saw no JSON and returned exit 2.
- Choice: set `process.exitCode`. A gate test with 3000 findings fails on the old code and passes on
  the new one.

## D9. Documentation and parameters categories

- Observation: the pilot could not use the gate on a complete task. Markdown written by the rule
  provider itself was refused as an uncovered format (exit 3). Decision records are JSON and were
  already covered.
- Constraint: classify proven non-executable documentation and legitimate parameters. Embedded code,
  misleading extensions and unclassified formats must not pass. No exemption by path or by
  extension alone. Keep the report schema and the meaning of `clean` and `violations`, because callers
  check `status` against the exit code.
- Options:
  - (a) Exempt `.md` by extension. Rejected: it is an exemption by extension, and it lets embedded
    code and raw HTML through.
  - (b) A hand-written Markdown reader. Rejected: CommonMark block and inline rules (raw HTML, code
    spans, fences in containers) would be guessed.
  - (c) `markdown-it` 14.1.0, a CommonMark parser pinned with lockfile integrity. Its token stream
    decides raw HTML, fences, links and positions.
  - Version: 15.2.0 was published the day before this change. 14.1.0 has been the stable release since
    March 2024, so I kept it to limit supply-chain risk.
- Choice: (c). The new field `category` takes `code`, `parameters` or `documentation`. Schemas stay
  at version 1 because the change is additive. The package goes to 0.2.0.
- Concealment rules:
  - Raw HTML (HTML comments included), links with an unsupported scheme and fenced blocks in an
    unsupported language make a document `indeterminate`. An interpreter line or an executable bit on documentation or parameters does
    the same.
  - A Markdown file that is also a valid Python or JavaScript program containing an acting
    statement is `indeterminate`.
  - Parameters must have an object or sequence at the root and no multi-line text value.
- Behavior change from `0437260b`, YAML: block scalars and multi-line scalars were `clean` and are
  now `indeterminate`, because a workflow step or command stored as multi-line text cannot be proven
  inert. Root-level scalars are also refused, in YAML and in JSON.
- Program probes: the first version counted any statement as a program. That flagged `- item`
  followed by a fence, which JavaScript reads as a tagged template on an empty template, and plain
  Markdown lists, which Python reads as unary expressions. Only acting statements now count, and an
  empty tagged template no longer does.
- Evidence:
  - Pilot recipe on the public rule provider: at `60c98271`, 23 documents and 3 parameters are
    clean; on its decision-journal branch, 24 documents and 24 decision records are clean.
  - The smoke tests include a fictional journal, map and decision record (exit 0), plus 22
    concealment cases.
  - Mutation checks: disabling raw HTML detection, fence analysis, either program probe, multi-line
    YAML detection, the JSON root check, the permission check or the link check each fails the
    analyzer test.

## D10. Corrections after review of `0437260b` and `cb9f3a93`

Two reviews refused `0437260b`. Every case they gave was replayed on `cb9f3a93` before changing code.

| Case from the reviews | `cb9f3a93` | Now |
|---|---|---|
| `grep "fin$" a.txt # note`, `echo "$'" # note` | `clean` | `comment` found |
| `echo "${x:-it's}" # note` | `invalid` | `indeterminate`: bash 3.2 and bash 4.3+ disagree |
| `a: \| # note` in YAML | `indeterminate`, comment not reported | comment found and file `indeterminate` |
| Python with CR line ends | comment at a wrong position | right position |
| Here-document to `python3`, PL/pgSQL body | `clean` | analyzed, `comment` found |
| Workflow `run: \|` | `indeterminate` | unchanged |
| JS prologue sentence, parenthesized string | `clean` | `inert-string` |
| f-string statement, `getattr(x, '__doc__')`, `inspect.getdoc`, `cfg_attr(..., doc = ...)` | `clean` | `inert-string` or `doc-reinjection` |
| Empty `.mjs` in a batch | `clean` (whole batch failed on `0437260b`) | `clean`, test added |
| Unbalanced Rust or SQL | `clean` | `invalid` |
| Analyzer report without `sha256`, `clean` with a finding, contradicting exit code | gate exit 0 | gate exit 2 |
| Shell write then commit, nested repository, ignored file, failed command, commit then rewrite | silent | reported, or listed as not checked |
| `Write` citing `*** Begin Patch`, patch deleting then adding a file | silent | reported |
| Pre-command check | rewrote `.git/index` | reads only |
| Unlabeled, `text` or indented Markdown block hiding a comment (requested with the reviews) | `clean` | `indeterminate` |
| Gate or hook started through a directory alias (found during a trial installation of `1af2ce1d`) | gate exit 0 with no output, hook silent | runs normally; the hook treats a gate run without a complete, consistent JSON report as exit 2 |
| `setattr(f, '__do' + 'c__', '...')`, `'a' + 'b'`, `'a', 'b'`, `void 'a'` (reviews of `1af2ce1d`) | `clean` | `violations` |
| `{'getdoc': 1}['getdoc']`, `#[cfg(doc)]` | `violations` | `clean` |
| Shell command writing a file twice, or run in the background | silent | coverage unknown, exit 3 |
| Shell command that changes directory to another repository | starting tree not walked | starting tree walked |

- Shell writes: the hook now records a start time and compares file change times (`ctime`) under
  the work tree, which a command cannot set back. Options considered: a `git status` snapshot with
  ignored files (large, and it still rewrites the index); file-system events (not portable, no
  dependency allowed in the core); a change-time walk (chosen; 15 ms for this repository's 952
  entries). Commits are taken from the reflog, by committer time, and analyzed as committed.
- Ignored files are not analyzed: build outputs and caches would turn every test run into
  `uncovered` reports. They are listed as not checked, which is the coverage-unknown answer the
  review allowed.
- Unlabeled Markdown blocks: Python, JavaScript and shell are probed by parsing. SQL and Rust have
  lexers only, so any `--` or `//` would refuse CLI options, table rules and URLs (29 of the 121
  unlabeled blocks of this repository with a plain SQL probe). A comment written as in code (`--`,
  `//` or `/*` followed by a blank) is refused; that rule refuses none of the 121 blocks here and
  none of the pilot's.
- Prose in code: reasons and operator messages moved to `messages.json` files; directive and
  documentation names to `parameters.json`. Rendered texts are unchanged.
- Mutation checks: disabling any of the 21 new analyzer rules, the 2 lexer probe rules, the 4 gate
  consistency rules or the 8 hook rules makes the corresponding smoke test fail.
- Pilot recipe, unchanged public files of the rule provider: `60c98271` has 23 documents and 3
  parameter files, its decision-journal branch 24 and 24, all `clean`.

## D11. Corrections after the reviews of `169a674e`

| Case | `169a674e` | Now |
|---|---|---|
| `true ? "a b" : "c d";` (JS), `"a b" if True else "c d"` (Python) | `clean` | `inert-string` |
| `` `${pay("Order accepted")}`; `` (JS), `f"{pay('Order accepted')}"` (Python): the call prints the text | `inert-string`, text missing from `inventory` | `clean`, text in `inventory` |
| Shell command writing `transient.py` with a comment, then moving it out of the work tree | silent | exit 3, coverage unknown |
| Shell command rewriting an existing file in place | versions note | unchanged: no entry note |
| Report consumers such as the dual review | interface not written down | "Consuming the report" in the contract |

- Inert statements. Choice: a statement is inert when it holds text and every part of it has no
  effect: literals, names, operators other than assignment and update, conditionals, and
  interpolations made of those. Any call, attribute access or subscript makes it active, so its
  texts are inventoried instead of hidden. Alternatives rejected: treating every template or
  f-string as inert, which hid a real call and lost its text from the inventory; refusing any
  statement that holds text, which would refuse ordinary calls such as `print("a b")`. A name is
  taken as without effect; a name read that raises is not considered.
- Transient files. Choice: a walked directory whose change time is newer than the snapshot had an
  entry added, removed or renamed during the command, and the hook reports coverage unknown. A
  file rewritten in place does not change its directory, so it adds no such note. Alternatives
  rejected: announcing coverage unknown after every shell command, which would also flag commands
  that write nothing; recording every write through a file system journal or a tracer, which is
  not available to a hook without host changes; refusing shell writes, which would be a new
  blocking rule. The hook stays advisory; a complete write journal belongs to the caller.
- Report consumers. Choice: the gate report keeps its schema and gains no Git fields. The caller
  chooses the files, runs the gate and checks the fields listed under "Consuming the report",
  including each file's SHA-256 against its current bytes. Alternatives rejected: adding commit or
  tree identifiers to the report, which would make the gate depend on Git and on the caller's
  notion of a candidate; a signed receipt, which needs a key service that does not exist here.
  The dual review adapts its own contract to this report; its code is not changed in this lot.
- Version: `pdd-analyzers` 0.5.0, because findings change.
- Evidence: each new rule was disabled in a throwaway copy and the matching smoke test failed
  (6 analyzer and 3 hook mutations). Inverse witnesses: a call inside an interpolation or a
  conditional stays `clean` with its texts inventoried; a command that writes nothing stays silent.

## Not changed here

- The `sg-code-audit` checklists that conflict with the rule stay unchanged. Review skills are
  maintained separately.
- No release, tag or changelog entry. Only the separately versioned `pdd-analyzers` package changes version.
