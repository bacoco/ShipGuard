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

## D12. Corrections after the reviews A and B of `ee9c3dd7`

Both reviews found useful text refused. An operator applied to a name runs user code in Python
(`__add__`, `__lshift__`, `__rrshift__`) and in JavaScript (`valueOf`), so the statement prints its
text. Version 0.5.0 reported it as `inert-string`; deleting it would remove the output.

| Case, fictional content | `ee9c3dd7` (0.5.0) | Now (0.6.0) |
|---|---|---|
| `fee + "Order accepted"`, `Fee.__add__` prints its operand (review B) | `inert-string` 5, inventory empty | `clean`, literal 5 in inventory |
| `amount + " units";`, `valueOf` prints (review B) | `inert-string` 2, inventory 1 | `clean`, inventory 1 and 2 |
| `sortie << "Envoi impossible"`, `__lshift__` writes (review A) | `inert-string` 11 | `clean`, literal 11 in inventory |
| `lignes \| "Ecrire les lignes" >> ecrire` (review A) | `inert-string` 9 | `clean`, literal 9 in inventory |
| `` `total ${x} items`; ``, `f"{amount} units"`, `reason, "Explain why"` | `inert-string` | `clean`, text in inventory |
| `"a b" in "c d";` (JS, throws `TypeError`) | `inert-string` | `clean`, text in inventory |
| `'a' + 'b'`, `"a", "b"`, `["a", "b"];`, `"a" == "b"`, `void "a"`, `true ? "a" : "b"`, `f"text {1}"` | `inert-string` | unchanged: `inert-string` |
| `{"pourquoi": "..."}`, `({ pourquoi: "..." });` | `clean`, text in inventory | unchanged; the contract no longer implies otherwise |

- Choice: `inert-string` is kept for expressions made only of literals and of operators applied to
  literals. A name or identifier anywhere in the statement makes it active, as a call already did,
  and its texts go to `inventory` for review. JS `in` and `instanceof` are active too: on a
  literal right operand they throw.
- Alternatives rejected: keeping names inert and excluding only operator operands, which still
  leaves `${x}` and `f"{x}"` (`toString`, `__format__`), sets (`__hash__`), conditions on objects
  and JS global getters; inferring the type of each name, which needs data flow and imports the
  analyzer does not have; reporting a new uncertain status, which would change the report schema
  consumed by the dual review.
- Dict and object literals. Review A noted that the contract said "made only of literals" while
  `{"pourquoi": "..."}` and `({ pourquoi: "..." });` were `clean`. Choice: the contract now states
  that they are not reported and that their texts stay in `inventory`. Alternative not taken:
  reporting them as `inert-string`, a new refusal rule that needs the requester's agreement first.
  A `clean` report therefore still requires a review of every `inventory` entry.
- Tests: review cases above, the JS array rule and the Python comparison rule, which review A found
  untested. Mutation checks in a throwaway copy: restoring names as inert in Python, restoring
  identifiers as inert in JavaScript, dropping the `in` exclusion, dropping the array rule and
  dropping the comparison rule each make `analyzers-smoke-test.mjs` fail.
- Limits: an operator on two literals of incompatible types (`"a" + 1` in Python, `1n + 1` in JS)
  raises at run time and is still reported as `inert-string`. The release lot pins the analyzer
  fingerprint of 0.1.0; it must pin this version once both reviews accept it. No change there.
- Version: `pdd-analyzers` 0.6.0, because findings change.

## D13. Corrections after the reviews A and B of `1e0ed895`

Review B found code classified as data, so a certain comment was lost. Review A found inert notes
in shell and Rust rated `clean`. The gate is run with the rule pinned (`5b8b5a7a…64d0`).

| Case, fictional content | `1e0ed895` (0.6.0) | Now (0.7.0) |
|---|---|---|
| `cat <<'PY' \|` then the body, then `python3` on the next line; `bash` prints 42 (review B) | `clean`, body in inventory | `comment@2` |
| `pyth\on3 <<'PY'`, `bash` prints 42 (review B) | `clean` | `comment@2` |
| `DO LANGUAGE plpgsql $$ … -- body comment … $$;` (review B) | `clean` | `comment@2` |
| `: "This explains why we echo ok"` (review A) | `clean` | `inert-string@1` |
| `: <<'END'` with a prose body (review A) | `clean` | `inert-string@1` |
| `fn main() { "this explains the next line"; }` (review A) | `clean` | `inert-string@1` |
| `cat <<'X' \|` … `grep keep`, `cat <<'X'`, `SELECT $$ -- data $$` | `clean`, text in inventory | unchanged |
| `: "${NAME:=default value}"`, `: > "out file"`, `while :`, `: "$(…)"`, expanding `: <<END` with `$(…)` | `clean` | unchanged |
| Rust `let s = "…"`, `["x y"; 2]`, `\|\| "x y"`, a block tail value | `clean`, text in inventory | unchanged |

- Choice, consumer: a pipeline that ends a line with `|` keeps the here-document waiting until the
  command ends, and every word of the pipeline is a consumer, as on one line already. An escaped
  letter is part of the word, as bash reads it. The rule for several interpreters is unchanged.
- Choice, SQL: `DO LANGUAGE name` before the body opens it like `DO`, and the declared language is
  used. A quoted body there stays `indeterminate`.
- Choice, inert notes: `:` with only literal words and `:` reading a non-expanding here-document
  have no effect and hold text, so they are `inert-string`. A parameter expansion, a command
  substitution or a redirection makes the `:` active. A file that redefines `:` is not reported.
  In Rust, a string literal between `{`, `;` or `}` and `;` is an expression statement with no
  effect. Array repeats, closures, values and block tails are not statements and stay data.
- Alternatives rejected: returning `indeterminate` for every multi-line pipeline, which would
  refuse ordinary data piped to `grep`; listing shell and Rust notes under Limits only, which
  keeps an accepted way to hide prose in code.
- Tests: the review cases and the inverse witnesses above are in `analyzers-smoke-test.mjs`.
  Restoring the 0.6.0 `shell.mjs`, `sql.mjs` or `rust.mjs` in a throwaway copy makes it fail.
- Limits: `true` and other commands with no effect, and parenthesized Rust literals, are not
  reported; their texts stay in `inventory`.
- Version: `pdd-analyzers` 0.7.0, because findings change.

## D14. Corrections after the reviews A and B of `f5067b06`

Both reviews confirmed D13's six cases. Review B found three used texts now reported, and a SQL body
still missed; review A found the Rust macro case and an untested redirection rule. `bash` 3.2 and
`rustc` 1.88 ran the programs; no SQL server was used.

| Case, fictional content | `1e0ed895` (0.6.0) | `f5067b06` (0.7.0) | Now (0.8.0) |
|---|---|---|---|
| `cat <<'X' \|` … `python3 # this is data` … `grep python3`; bash prints the line (B) | `clean` | `comment@2` | `clean`, line 2 in inventory |
| `: "Order accepted"` then `printf '%s\n' "$_"`; bash prints the text (B) | `clean` | `inert-string@1` | `clean`, line 1 in inventory |
| `say! { "Order accepted"; }`, the macro prints it (B) | `clean` | `inert-string@6` | `clean`, line 6 in inventory |
| `lines! { "hello world"; "second line"; }`, the macro prints both (A) | `clean` | `inert-string@4`, `@5` | `clean`, lines 4 and 5 in inventory |
| `DO LANGUAGE "plpgsql" $$ … -- body comment … $$;` (B) | `clean` | `clean` | `comment@2` |
| `: "a note here" > out.txt`, creates `out.txt` (A) | `clean` | `clean`, untested | `clean`, tested |
| `cat <<'PY' \|` … `timeout 5 python3` | `clean` | `comment@2` | `indeterminate`, reason names `timeout` and `python3` |
| `cat <<'PY' \|` … `python3`; `tee /dev/null \|` then `python3` | `clean` | `comment@2` | unchanged: `comment@2` |
| `fn main() { "…"; }`, `if true { "…"; }` | `clean` | `inert-string` | unchanged |

- Choice, consumer: only the command word of each pipeline stage selects the interpreter. An
  interpreter name given as an argument to a known text reader (`cat`, `grep`, `sed`, `awk`, `tee`
  and the others listed in the contract) is data. Given to any other command (`timeout`, `xargs`,
  `sudo -u`), the reader cannot be established and the file is `indeterminate` with that reason:
  never `clean`, never a comment finding. The 0.7.0 finding for `timeout 5 python3` was right, but
  it rested on the rule that broke `grep python3`; the case is now explicitly unresolved.
- Choice, `:`: a file that reads `$_` or `${_}` keeps every `:` text in `inventory`, because the
  next command can read it. The redirection rule now has its witness.
- Choice, Rust: a literal inside a macro invocation or a `macro_rules!` body, at any depth, is
  macro input and stays in `inventory`. Statements in ordinary blocks, nested or not, are still
  reported.
- Choice, SQL: a quoted identifier is now a word of the statement. A lower-case quoted language
  name matches its plain name; another quoted name (`"PlPgSql"`) is an unknown language and
  `indeterminate`, as before for unknown languages.
- Alternatives rejected: refusing every multi-line pipeline (ordinary data piped to `grep` would be
  refused); following data flow through `$_` or macro expansion (the analyzers have no evaluator);
  removing the 0.7.0 notes rules (shell and Rust inert notes would pass again).
- Tests: every row above is in `analyzers-smoke-test.mjs`. Disabling each new rule in a throwaway
  copy makes it fail.
- Limits: a reader outside the list with a runner argument is `indeterminate` even when it only
  reads text (`xargs echo python3`); a macro that ignores its input keeps the text in `inventory`.
- Version: `pdd-analyzers` 0.8.0, because findings change. 0.7.0 was never pinned; #292 pins 0.8.0.

## D15. One consumer model for shell here-documents, after the reviews A and B of `675809a0`

Review B found a real comment passing when the interpreter name is quoted or held in a variable,
and a program's input read as code. Review A found the same input defect through a pipe and with a
script operand, and two notes hidden by too broad rules. Both asked for the cause, not one more
exception. `bash` 3.2 and `rustc` 1.88 ran every program below; no SQL server was used.

The shell analyzer now builds, for each pipeline stage, its command word, its arguments, where its
standard output goes and what its standard input carries. A here-document is attached to the
stage that reads it and takes one of four roles:

- code: the stage reads its program from standard input (`python3`, `python3 -`, `bash -s`,
  `source /dev/stdin`); the body is analyzed in that language;
- data: the stage reads the body as input of another program (`-c`, `-m`, `-e`, `--eval`, a
  script operand), ignores it (`:`, `echo`), or keeps it (redirected output, last stage);
- passed on: `cat` and `tee` give it unchanged to the next stage; a transforming reader
  (`sort`, `grep`, `sed`…) gives it changed, so code reached after one is not established;
- unknown: what runs cannot be established. The file is `indeterminate`, a blocking result with
  its own reason, never a comment finding: always for a dynamic command word or a wrapper with
  options, and for an unknown command when the body holds a comment marker.

The command word is the first literal word after keywords, assignments and wrappers. Quotes are
removed from literal words, so `'python3'` is `python3`; a word holding `$` or a backquote is
dynamic.

| Case, fictional content; bash output | 0.6.0 `1e0ed895` | 0.7.0 `f5067b06` | 0.8.0 `675809a0` | Now (0.9.0) |
|---|---|---|---|---|
| `cat <<'PY' \|` … `print(42) # body comment` … `timeout 5 'python3'`; prints 42 (B) | `clean` | `clean` | `clean` | `indeterminate` |
| Same with `timeout 5 "$cmd"`, `cmd=python3`; prints 42 (B) | `clean` | `clean` | `clean` | `indeterminate` |
| Same with `env -i 'python3'`; prints 42 (B) | `clean` | `clean` | `clean` | `comment@2` |
| Same with `timeout 5 python3`; prints 42 (D14) | `clean` | `comment@2` | `indeterminate` | `indeterminate` |
| `python3 -c 'print(input())' <<'DATA'` … `# Order accepted`; prints it (B) | `comment@2` | `comment@2` | `comment@2` | `clean`, line 2 in inventory |
| Same body `Order accepted`; prints it (B) | `invalid` | `invalid` | `invalid` | `clean`, in inventory |
| `cat <<'X' \|` … `# data line` … `python3 -c '…sys.stdin.read()…'`; prints it (A) | `clean` | `comment@2` | `comment@2` | `clean`, in inventory |
| Same with `python3 tool.py`, which prints its input (A) | `clean` | `comment@2` | `comment@2` | `clean`, in inventory |
| `python3 -c '…sys.stdin.read()…' <<'X'` … `# data line`; prints it (A) | `comment@2` | `comment@2` | `comment@2` | `clean`, in inventory |
| `bash -c 'read x; echo $x' <<'EOF'` … `# shown`; prints it | `comment@2` | `comment@2` | `comment@2` | `clean`, in inventory |
| `node app.js <<'EOF'` … `// data line` | `comment@2` | `comment@2` | `comment@2` | `clean`, in inventory |
| `cat <<EOF > notes.txt \| python3` … `hello # world`; writes `notes.txt` | `comment@2` | `comment@2` | `comment@2` | `clean`, in inventory |
| `cat <<'X' \| sort \| python3` … `print(1) # c`; prints 1 | `comment@2` | `comment@2` | `comment@2` | `indeterminate` |
| `ssh host <<'EOF'` … `ls # list` | `clean` | `clean` | `clean` | `indeterminate` |
| `sudo -u bob python3 <<'EOF'` … `print(1) # c` | `comment@2` | `comment@2` | `indeterminate` | `indeterminate` |
| `python3 - <<'PY'` … `print(42) # body comment`; prints 42 (B) | `comment@2` | `comment@2` | `comment@2` | `comment@2` |
| `cat <<'X' \| grep python3` … `python3 # this is data` (D14) | `clean` | `comment@2` | `clean` | `clean`, in inventory |
| `: "This explains why the next step runs twice"`, `echo step`, `true; v="$_"`; `$_` is `true` (A) | `clean` | `inert-string@1` | `clean` | `inert-string@1` |
| `: "Order accepted"` then `printf '%s\n' "$_"`; prints it (D14) | `clean` | `inert-string@1` | `clean` | `clean`, in inventory |
| `: "Order accepted"` then `x=$(printf "%s" "$_")`; prints it | `clean` | `inert-string@1` | `clean` | `indeterminate` |
| `: 'literal $_'` then `echo ok`; `$_` is literal text (B) | `clean` | `inert-string@1` | `clean` | `inert-string@1` |
| `wrap! { fn main() { "this explains why we print x"; println!("x"); } }`; prints x (A) | `clean` | `inert-string@4` | `clean` | `inert-string@4` |
| `lines! { "hello world"; "second line"; }`; prints both (D14) | `clean` | `inert-string@4`, `@5` | `clean` | `clean`, in inventory |
| `if !ready { "this explains the next line"; println!("done"); }`; prints done (B) | `clean` | `inert-string@3` | `clean` | `inert-string@3` |
| `CREATE FUNCTION "language"() … AS $$ SELECT 1; -- why $$ LANGUAGE sql;` (B) | `comment@1` | `comment@1` | `indeterminate` | `comment@1` |

- Choice, `$_`: a `:` text is kept only when the next command at the same level reads `$_`. A read
  in a later command refers to that command. A read inside `$(...)` or an expanding here-document
  cannot be tied to a command: the file is `indeterminate` with reason `colon-last-argument`. `$_`
  inside single quotes is text.
- Choice, Rust: only the tokens directly between the brackets of a macro invocation are macro
  input. A block or function nested in it is code. `!` is a macro bang only after an identifier.
- Choice, SQL: a quoted identifier never stands for the `LANGUAGE` keyword.
- Alternatives rejected: adding `timeout`, `ssh`, `xargs` or quoted forms one by one to lists,
  which the review asked to stop; treating every unknown reader as `indeterminate`, which would
  refuse ordinary data sent to `mail` or a tool; treating every string in a macro as
  `indeterminate`, which would refuse `lines!`.
- Tests: each row is in `analyzers-smoke-test.mjs`. 15 mutations of the new rules in throwaway
  copies make it fail: program option, script operand, redirected output, transformed flow,
  unknown reader, quoted value, wrapper option, `$_` parsing, `$_` tied to any read, `$_` with
  unknown target, nesting, last completed command, Rust bang after an identifier, Rust nested
  input, SQL quoted keyword.
- Limits: an unknown command that runs a body with no comment marker leaves it in `inventory`. A
  `:` text read through `$(...)` is `indeterminate` although bash shows it is used.
- Version: `pdd-analyzers` 0.9.0, because findings change. #292 was not pinned to 0.9.0; see D16.

## D16. Conservative classification after review B of `5d17daa2`

Review B found three cases. In each, the result depended on a detail that does not establish what runs or what a macro consumes. `bash` 3.2 and `rustc` 1.88 ran the programs.

| Case, fictional content; observed output | 0.8.0 `675809a0` | 0.9.0 `5d17daa2` | Now (0.10.0) |
|---|---|---|---|
| `say! { { "Order accepted"; } }`, where the macro prints the literal of the inner group; prints it, and prints nothing once the group is `{}` (B) | `clean` | `inert-string@6` | `indeterminate` |
| `wrap! { fn main() { "this explains why we print x"; … } }`; prints x (A of `675809a0`) | `clean` | `inert-string@4` | `indeterminate` |
| `env -i "$cmd" <<'PY'` with `print(42)# body comment`, no blank before `#`; prints 42 (B) | `clean` | `clean` | `indeterminate` |
| Same with `print(42) # body comment` (B) | `clean` | `indeterminate` | `indeterminate` |
| `cat <<'PY' \|` with `print(42)# body comment`, then `timeout 5 'python3'`; prints 42 (B) | `clean` | `clean` | `indeterminate` |
| `python3 /dev/stdin <<'PY'` with `print(42) # body comment`; `bash -c` prints 44 for the same form; run as a script file, bash 3.2 on this Mac prints nothing (B) | `comment@2` | `clean` | `comment@2` |
| `say! { {} }`, the same macro with an empty group | `clean` | `clean` | `clean` |

- Choice, Rust: a string statement in a group nested inside a macro invocation makes the file `indeterminate`, with the line in the reason. Whether the macro consumes the group or emits it as code is not established, and the result is never `inert-string`. Literals placed directly between the invocation's brackets stay macro input, in `inventory`.
- Choice, shell, unresolved reader: a dynamic command word, or a wrapper followed by an option or a dynamic word, is always `indeterminate`, whatever the body holds.
- Choice, shell, unknown named reader: the body is checked for `#`, `//`, `--` or `/*` anywhere, without requiring a blank before them. If one is found, the file is `indeterminate`.
- Choice, shell, program operand: `/dev/stdin`, `/dev/fd/0` and `/proc/self/fd/0` are the program read from standard input, like `-`.
- Corpus: the 55 counterexamples of D13 to D16, with their expected status and findings, are fixed in `fixtures/regression-corpus.json`. The analyzer smoke test checks every one of them. Each text is stored as an array of lines, so the corpus file is itself `clean`.
- Alternatives rejected:
  - `indeterminate` for every string in any macro: this would refuse `lines!`, whose literals are input.
  - `indeterminate` for every here-document read by an unknown command: this would refuse plain data, such as a mail body without markers.
  - Following macro expansion: the analyzers have no Rust expander.
- Tests and mutations: each of these four changes, made in a throwaway copy, makes the smoke test fail:
  - Rust nested group read as code;
  - markers that again require a blank;
  - unresolved reader only when dynamic;
  - standard-input operand limited to `-`.
- Limits: an unknown reader whose body holds a comment in another syntax (`;`, `%`, `REM`) leaves it in `inventory`.
- Version: `pdd-analyzers` 0.10.0. #292 will be aligned on this revision only after it is reviewed again.

## D17. A certain verdict requires a fully recognized reading chain

Requester's goal, after review B of `25c7951b`: a certain verdict depends on a reading chain that is fully recognized, options combined and streams included. Test equivalences of arguments, relays and inputs, with both kinds of output; otherwise refuse to conclude without losing the originals.

- Choice: the command that reads a here-document is resolved in three steps.
  - Every option before the operand must be recognized, with its value when it takes one. Combined short options count (`-uc`, `-sc`, `-cs`, `-eo pipefail`). Python stops at `-c` or `-m`; `-W` and `-X` take a value. Shell: `-c` makes the body data, `-s` makes it the program, and `-o`/`-O` take a value. Node: `-e`, `-p`, `--eval` and `--print` make it data. An unknown option makes the file `indeterminate`.
  - A relay passes the bytes unchanged only when every operand is standard input and every option keeps the bytes: `cat`, `cat -`, `cat /dev/stdin`, `cat /dev/fd/0`, `cat -u`, `tee` to a file. `cat -n`, `sort` and `cat other.txt -` change or mix them, so the result is `indeterminate`. `cat other.txt` without a standard-input operand does not read the body, so the body is data.
  - A stage has one standard input. A `<` redirect and a here-document each count as one; more than one on a stage, or one on a later stage that already receives the pipe, makes the file `indeterminate`.
- Equivalences:
  - Oracle check: `bash` 3.2 ran 810 variants: 27 readers × 10 relays × 3 here-document openings (`<<'X'`, `<<X`, `<<-'X'` with tabs). Each body prints 42 when executed and contains a comment. A run that prints 42 marks the body as code; a run that prints the body marks it as data.
  - Result at `25c7951b`: 273 inverted verdicts, code reported `clean` or data reported as violations.
  - Result now: 0 inverted. Code gives violations, or `indeterminate` when the relay changes the bytes or an option is not recognized. Data is `clean`.
  - The smoke test fixes 891 variants with their expected status: the same grid plus the `cat other.txt` relay, which `bash` shows prints the file, not the body.
- Tests and mutations: each of these changes, made in a throwaway copy, makes the smoke test fail:
  - not counting a here-document or a `<` redirect as an input;
  - not refusing several inputs;
  - not recognizing shell `-c` or `-s`, or the value of `-o`;
  - accepting an unknown shell option;
  - not recognizing Python `-c`, or the value of `-W`/`-X`;
  - treating a standard-input operand as a script;
  - treating `cat -n` as exact, or `cat other.txt -` as exact;
  - treating `cat other.txt` as a relay.
- Corpus: the 55 cases of D13 to D16 keep their expected results.
- Limits: the option lists cover `bash`, `sh`, `dash`, `python*`, `pypy*`, `node` and `nodejs`; another reader with options stays `indeterminate`. Options are read as written, so an option hidden in a variable is a dynamic word and stays `indeterminate`.
- Version: `pdd-analyzers` 0.11.0.

## D18. No `clean` verdict from an unrecognized variant

Requester's goal, after review B and review A `7960805084` of `bd057023`:
- A path that may be equivalent to standard input, or a pipeline stage that is not understood, gives `indeterminate`, even when the body holds no known comment marker.
- No body is concluded to be data because a syntactic variant is not recognized.
- Cases are kept as executed witnesses.

| Case; what `bash` 3.2 printed (body prints 42 when run) | `bd057023` (0.11.0) | Now (0.12.0) |
|---|---|---|
| `cat /dev/./stdin <<'X' \| python3`; 42 (B) | `clean` | `comment@2` |
| `cat <<'X' \| (python3)`; 42 (B) | `clean` | `indeterminate` |
| `(python3) <<'X'`, `{ python3; } <<'X'`; 42 | `clean` | `indeterminate` |
| `cat //dev/stdin`, `cat /dev/fd/./0`, `cat /dev/../dev/stdin` piped into `python3`; 42 | `clean` | `comment@2` |
| `cat ../../dev/stdin`, `cat /dev/tty`, `python3 /dev/tty` | `clean` | `indeterminate` |
| `python3 -c 'import sys;exec(sys.stdin.read())'`, also behind `cat - \|` with `-uc`; 42 (A) | `clean` | `indeterminate` |
| `bash -c 'eval "$(cat)"'`, `node -e 'eval(require("fs").readFileSync(0, "utf8"))'`; 42 (A) | `clean` | `indeterminate` |
| `python3 -m code <<'X'`; the console runs the body and prints 42 | `clean` | `indeterminate` |
| `cat <<'X' \| tee /dev/stdout \| python3`; 42 twice (A, witness asked) | `indeterminate` | `indeterminate` |
| `mail -s hi me <<'EOF'` with `Hello there` | `clean` | `indeterminate` |
| `python3 -c 'import sys; print(sys.stdin.read(), end="")'`; prints the body | `clean` | `clean` |
| `cat /dev/null <<'X' \| python3`, `cat other.txt <<'X' \| python3`; nothing, the file | `clean` | `clean` |

- Choice:
  - Each operand path is resolved for `.`, `..` and repeated `/` before it is compared with `-`, `/dev/stdin`, `/dev/fd/0` and `/proc/self/fd/0`.
  - Any other path under `/dev` or `/proc`, or a path through `fd`, `stdin` or a leading `..`, may be standard input, so the result is `indeterminate`. `/dev/null` is read as an empty file.
  - A stage with no command word, such as a subshell or a group fed by a pipe or a here-document, is `indeterminate`.
  - A command the analyzer does not know is `indeterminate` whatever the body holds. The comment-marker condition is removed.
  - A `-c`, `-e` or `--eval` program that holds a form that may run its input makes the result `indeterminate` (A's list, plus `Function`, `vm`, `import(` and `require(`).
  - `python -m` is `indeterminate`.
  - `tee` to any device path is not exact.
- Corpus: `mail.sh` moves from `clean` to `indeterminate`, as decided. 21 executed witnesses are added; each keeps the `bash` output in a `bash` field. The corpus now holds 76 cases.
- Equivalences: on the 810 variants run by `bash`, there are 0 inverted verdicts, the same as for `bd057023`.
- Tests and mutations: each of these changes, made in a throwaway copy, makes the smoke test fail:
  - not resolving `.`;
  - not marking device paths;
  - a relay with an unknown path read as data;
  - a stage without a command word read as data;
  - the comment-marker condition restored;
  - `/dev/null` handled like other device paths;
  - an uncertain interpreter operand read as data;
  - `tee /dev/stdout` treated as exact;
  - a `-c` program that runs its input read as data;
  - `python -m` read as data.
- Limits:
  - A program that runs its input without any of the listed forms is still data.
  - A regular file operand that is a symbolic link to standard input is not resolved.
- Version: `pdd-analyzers` 0.12.0.

## D19. The bare word `-` and a path that resolves to `-`

Review B `7961314588` of `43d099a0` found a regression in D18. A regular file named `-` contains `print(input())`. `python3 ./- <<'X'` followed by `# Order accepted` prints `# Order accepted`, so the body is data. D18 resolved `./-` to `-` and read it as the standard-input operand, which reported `comment@2`.

| Case, run by `bash -o pipefail` in a folder holding the file `-`; output | `43d099a0` | Now (0.12.1) |
|---|---|---|
| `python3 ./- <<'X'`; `# Order accepted` (B) | `comment@2` | `clean` |
| `python3 ././- <<'X'`, `python3 sub/../- <<'X'`; `# Order accepted` | `comment@2` | `clean` |
| `cat <<'X' \| python3 ./-`, `cat - <<'X' \| python3 ././-`; `# Order accepted` (B) | `comment@2` | `clean` |
| `python3 - <<'X'` with `print(42) # note`; 42 | `comment@2` | `comment@2` |

- Choice: only the bare word `-` means standard input. A path is resolved and then compared with `/dev/stdin`, `/dev/fd/0` and `/proc/self/fd/0` only. A path that resolves to `-` is a file of that name.
- Corpus: the 6 executed cases above are added, each with its `bash` output. The corpus now holds 82 cases.
- Equivalences: on the 810 variants run by `bash`, there are 0 inverted verdicts.
- Mutation: comparing the resolved path with `-` again makes the smoke test fail.
- Limit, unchanged by this fix: in `cat /dev/./stdin <<'X' | bash -c 'python3'`, the `-c` program passes its input to another interpreter. It prints 42 and stays `clean`. The `-c` forms recognized as running their input do not include this one.
- Version: `pdd-analyzers` 0.12.1.

## D20. Shell end of options and `-c` programs, after issue #288

Executed by `bash` 3.2 on Dev in the folder of each fixture, then gated on `main` `b93f594b` (0.12.1) and on this change (0.13.0). Every "runs" case prints 42 from `print(42) # note`.

| Case; real behavior | `b93f594b` | Now |
|---|---|---|
| `bash -- - <<'X'`, `bash - -`, `sh -- -`, `dash -- -`; looks for a file named `-`, the body is data | `comment@2` | `clean` |
| `bash -c python3 <<'X'`, `bash -c 'python3 -'`, `bash -c "bash -c python3"`; runs | `clean` | `comment@2` |
| `cat 0<<'X' \| python3`, `python3 2>/dev/null <<'X'`; runs | `clean` | `comment@2` |
| `eval "$(cat <<'X'…)"`; runs | `clean` | `comment@2` |
| `python3 <(cat <<'X'…)`, `python3 <<< "$(cat <<'X'…)"`, `$(cat <<'X'…)` as command word; runs | `clean` | `indeterminate` |
| `bash -c 'cd /tmp && python3'`, `bash -c 'os.system…'`; may run | `clean` | `indeterminate` |
| `git commit -m "$(cat <<'EOF'…)"`, `x=$(cat <<'X'…)`, `bash -c 'while read l; do …'`, `bash -c 'grep x'`, `grep x <<< …`; data | `clean` | `clean` |

- Choice: after `--` or a first `-`, the operand `-` of a shell is a file name. A `-c` program made only of plain words is resolved as a command; any other program is `indeterminate` when it names an interpreter, `eval`, `source`, `.`, `exec` or a call that runs input. A here-document or here-string read through `$(…)` follows its consumer: data for an assignment or an ordinary argument, code for `eval` of an exact flow, `indeterminate` otherwise. A here-document on a descriptor other than 0 is `indeterminate`.
- Alternative rejected: refusing every `-c` program. It would make ordinary commit messages and read loops `indeterminate`.
- Mutation: each of the 8 parts removed, and the whole previous `shell.mjs`, makes the smoke test fail.
- Limit: an operand that is a symbolic link to standard input is not resolved.
- Version: `pdd-analyzers` 0.13.0.

## D21. The write hook refuses instead of informing

Astra reproduced on the candidate: with `SHIPGUARD_WRITE_GATE=1` and the gate at exit 1 on a comment, the hook answered 0 with `additionalContext` only. The engines treat that as advice.

| Case | Before | Now |
|---|---|---|
| `Write`, `Edit`, `MultiEdit`, `apply_patch` whose result has a finding | written, then advice | `PreToolUse` `permissionDecision: "deny"`, nothing written |
| Same with a check that cannot run (exit 2) | written, then advice | `deny` |
| Same with a declared limit (exit 3) | written, advice | written, advice |
| Any write found non-conforming after it happened (exit 1 or 2) | advice | `PostToolUse` `decision: "block"`, the write is kept |

- Choice: refuse before the write whenever its content can be computed from the tool input; after the write, report an explicit failure and keep the owner's file. Exit 3 stays advice so that uncovered formats can still be written; the commit or merge check of the caller remains the boundary for them.
- Alternatives rejected: reverting or rewriting the file after the write, which could destroy the owner's correction; refusing exit 3 before the write, which would block every uncovered format.
- Engines: protocol fields from the Claude Code and Codex hook references; the Codex 0.178.0 binary embeds the same `PreToolUse` and `PostToolUse` output schemas. Not verified: a live session of either engine obeying the answer.
- Mutation: removing the `deny`, the exit-2 refusal, the `block` or the computed content makes the hook smoke test fail.

## D22. Corrections after reviews A and B of `ff53fc1f`

Review B `7966513519` reproduced 3 shell cases and a PyYAML gap. Review A `7966558582` raised 2 reservations. Each case below was run with `/bin/bash` 3.2, then checked with the gate, PDD `c0315e82` and Node 22.14.0.

| Case; real output | `ff53fc1f` | Now (0.13.1) |
|---|---|---|
| `eval "printf '%s' '$(cat <<'EOF'` with `# visible`; prints `# visible` (data) (B) | `comment@2` | `indeterminate` |
| `eval "x$(cat <<…)"`, `eval $(cat <<…)` unquoted, `eval echo "$(cat <<…)"` | `comment@2` | `indeterminate` |
| `eval "$(cat <<'EOF'` with `echo 1 # c`; prints 1 | `comment@2` | `comment@2` |
| `bash -c 'true⏎bash' <<'EOF'` with `echo ran # comment`; prints `ran` (B) | `clean` | `indeterminate` |
| `bash /dev/fd/3 3<<< 'echo ran # comment'`; prints `ran` (B) | `clean` | `indeterminate` |
| Package without `python_modules`, `python3` seeing a PyYAML outside the package (B) | `clean` | `unavailable` |
| `echo hi # c` then a here-document read by an unknown command: indeterminate with `comment@1`, `Write` before | advice | `deny` |
| `Edit` with `old_string: ""` creating a file with a comment (A) | advice, then `block` after the write | `deny`, file not created |

- `eval`: its text is shell code only when it is exactly the substitution, written `eval "$(`. Anything else around the substitution is `indeterminate`, because the text can be data, as in B's case. Alternative rejected: treating every `eval` of an exact flow as code; that is B's false positive.
- `-c`: a program is a single command only when it holds no line break.
- A here-string on a descriptor other than 0 is `indeterminate`, like `3<<`.
- PyYAML is accepted only when the imported module is the one in the package's `python_modules`. Otherwise the result is `unavailable`, as documented.
- Hook: a certain finding is refused even when the file is also `indeterminate`.
- Reservation 2 of A, which says that an edit of a file that already holds comments is refused: kept, by decision of the requester. The whole file is checked. A file is made conforming in one write of the whole file, without comments, keeping its code and data. Alternative rejected: comparing the number of findings before and after the edit, which would let a file keep comments.
- Mutation: removing any one of these fixes, the `eval` prefix, the `-c` line break, the here-string descriptor, the PyYAML origin, the hook's finding rule or the creation by `Edit`, makes its smoke test fail.
- Version: `pdd-analyzers` 0.13.1.

## D23. A compared `"__doc__"` string is a value only when nothing can use it as a key (#297)

### Problem

`pdd-analyzers` 0.13.1 reported `doc-reinjection` for every expression whose value folds to `__doc__`. In a plain comparison such a string is only a value, and nothing reads or writes documentation. Code that inspects other code was therefore blocked.

### Successive fixes and why they were not enough

`f6488c7` exempted every direct operand of an `ast.Compare`. Both reviews of #298 refused it:

- Review A: a value compared to `"__doc__"` and then used as an attribute name was no longer reported. Examples: `if k == "__doc__": return getattr(x, k)`, `if k != "__doc__": return` followed by `setattr(x, k, v)`, `for k, v in vars(x).items(): if k == "__doc__": return v`, the ternary form, and `"__doc__" in dir(x)` or `in vars(x)`.
- Review B: a comparison operator can pass the key to user code. Example: a class whose `__eq__` calls `setattr(self, key, …)`. B also showed key selection with `next(k for k in dir(str) if k == "__doc__")`.
- Review A on `6242edd`: a guard and its use in two scopes (`self.k`, a module name `K`).
- Second review B, on `6242edd`, found two remaining forms. One is an assignment inside the comparison, `if (key := record["key"]) == "__doc__": return getattr(str, key)` (also with `setattr`): the target `key` is what gets reused, not the compared expression. The other is a key chosen by a predicate, `next(filter(lambda k: k == "__doc__", dir(str)))`.
- Third review B, on `37f4898`, found two more variants. In one, a comprehension variable named like a global key hid the module-wide check, because comprehension targets were counted as local to the whole function. In the other, a local predicate `def keep(k): if k == "__doc__": return True` was passed to `filter(keep, dir(str))`.

- Fourth review B, on `9c4e802`, rebound the key of an accepted `for` loop. One variant rebinds it with `match … case str() as key:`, the other with `(key := value)` in a generator. Both read `str.__doc__` and came out `clean`. The proof was therefore reduced to the simple comprehension, and loops are no longer accepted.

Each fix closed one Python construction and the next review found another. The global control therefore asked for a rule at file level instead of further case-by-case tracking.

### Rule in 0.13.2

A literal or folded `"__doc__"` that is a direct operand of a comparison is exempt only when all of the following hold. Otherwise it is reported, as in 0.13.1.

1. **The file has no unresolved dynamic consumer of attribute names.** The lists come from `parameters.json`.
   - **Introspection or indirect access:** `dir`, `vars`, `getmembers`, `getmembers_static`, `globals`, `locals`, `attrgetter`, `methodcaller`, `__import__`, `__builtins__`, `__dict__`, `__slots__`, `__getattribute__`, `__getattr__`, `__setattr__`, `__delattr__`, and the comparison methods `__eq__`, `__ne__`, `__lt__`, `__le__`, `__gt__`, `__ge__` and `__contains__`. Each counts as a name, an attribute, a definition, an argument, an import or a keyword. A dunder also counts as a string, as in `type(…, {"__eq__": …})`.
   - **Code execution:** the builtins `eval`, `exec` and `compile`, as a bare name or through `builtins`. A method of another object with the same name, such as `re.compile(…)`, compiles a regular expression and runs no Python code, so it does not count. Plain strings such as `mode="exec"` do not count either.
   - **Dynamic access:** `getattr`, `setattr`, `hasattr`, `delattr` or `getattr_static`. Any use other than a direct call counts (alias, value, import alias, definition). A direct call counts when its name argument is not proven.
   - **A proven name** is either a safe literal or the target of a simple comprehension. A safe literal is a constant identifier that is not a dunder and not one of the listed names. The call must itself be the element of the comprehension (for a dict comprehension, its key or its value). The comprehension must have:
     - exactly one non-asynchronous generator and no condition;
     - a simple name as target;
     - a closed tuple or list of safe literals as iterable;
     - inside it, no `:=`, `lambda`, nested comprehension, conditional expression, boolean operator, `await` or `yield`.

     Example: `[getattr(node, c, None) for c in ("body", "orelse", "finalbody")]`. A `for` loop never proves a name: its variable can be rebound by an assignment, `:=`, a `match` capture or other means. The analyzer does not keep a list of those means.
2. **The comparison is used in place.** It contains no `:=`, and its result does not leave through a `lambda`, `return`, `yield`, `yield from` or assignment. A test (`if`, `while`, `assert`, a conditional or comprehension condition) or an argument such as `sum(…)` keeps it in place.
3. **No other operand is reused, and none is bound together with other values** (`for k, v`, `zip`, unpacking). Reuses as an assignment target or as an operand of another comparison do not count.
   - Reuse is checked in the innermost scope: comprehension, function, class or module. Each comprehension is its own scope for its targets and never makes them local to the whole function.
   - The check extends to each enclosing scope as long as the operand depends on a name that is not local there. Such names include a global, the method receiver, or a name from a class body.

There is no exception by project, file, variable or path. The analyzer does not try to emulate Python: anything it cannot prove keeps the finding.

The trade-off: a file that inspects attributes dynamically loses the exemption entirely, even for comparisons that are unrelated to that inspection. In such a file a compared `"__doc__"` may become a real access through a path the analyzer does not follow, so the 0.13.1 behaviour is kept there.

### Cases (gate with PDD `c0315e82`, Node 22.14.0; every positive case runs in `python3 -I` and really reaches `__doc__`)

| Case | 0.13.1 | `f6488c7` | 0.13.2 final |
|---|---|---|---|
| `if node.attr == "__doc__":` (#297) | reported | `clean` | `clean` |
| `if getattr(t, "id", None) == "__doc__":` (#297) | reported | `clean` | `clean` |
| `assert "__doc__" in message` (#297) | reported | `clean` | `clean` |
| Loop over `ast.walk(tree)` with two `if` tests on `node.attr` and `getattr(node, "id", None)` | reported | `clean` | `clean` |
| `assert sum("a.py" in f and "__doc__" in f for f in erreurs) == 2` | reported | `clean` | `clean` |
| `if k == "__doc__": return getattr(x, k)`, same with `setattr`, `vars(x)[k]`, `vars(x)[k] = v` | reported | **`clean`** | reported |
| `if k != "__doc__": return` followed by `setattr(x, k, v)` | reported | **`clean`** | reported |
| `for k in dir(x): if k == "__doc__": sys.stdout.write(getattr(x, k))` | reported | **`clean`** | reported |
| `for k, v in vars(x).items(): if k == "__doc__": return v` (also `zip`) | reported | **`clean`** | reported |
| `getattr(x, k) if k == "__doc__" else None` | reported | **`clean`** | reported |
| `"__doc__" in dir(x)`, `in vars(x)`, `in type(x).__dict__`, `not in x.__dict__`, through an alias `names = dir(x)` | reported | **`clean`** | reported |
| Class with `__eq__` or `__contains__` that uses the key; same through `type(…, {"__eq__": …})` or `T.__eq__ = …` | reported | **`clean`** | reported |
| `next(k for k in dir(str) if k == "__doc__")` then `getattr(str, key)` | reported | **`clean`** | reported |
| `self.k == "__doc__"` in one method, `getattr(x, self.k)` in another; module name `K` compared in one function, read in another | reported | **`clean`** | reported |
| `node.attr == "__doc__"` in one method or function, `node.attr` used in another with its own local `node` | reported | `clean` | `clean` |
| `if (key := record["key"]) == "__doc__":` then `getattr(str, key)` or `setattr(o, key, …)` | reported | **`clean`** | reported |
| `next(filter(lambda k: k == "__doc__", dir(str)))`, same with a `def` predicate that returns the comparison, directly or through a variable; `yield k == "__doc__"` | reported | **`clean`** | reported |
| Nested or chained comparison in a `return`, `lambda s: s == "__doc__"` | reported | `clean` | reported |
| The same nested or chained comparison in an `if` or an `assert` | reported | `clean` | `clean` |
| A global `key` compared in a function where a comprehension has a target also named `key`, then `getattr(x, key)` elsewhere (same with the target renamed) | reported | **`clean`** | reported |
| `def keep(k): if k == "__doc__": return True`, then `filter(keep, dir(str))` | reported | **`clean`** | reported |
| AST comparisons plus `[getattr(node, c, None) for c in ("body", "orelse", "finalbody")]`, or a dict comprehension `{c: getattr(node, c, None) for c in (…)}`, in the same file | reported | `clean` | `clean` |
| The same through a `for` loop over a closed tuple, with or without rebinding (`match` capture, `:=` in a generator, assignment); a comprehension with a condition or a conditional expression | reported | `clean` | reported |
| AST comparisons plus `ast.parse(source, mode="exec")`, or plus a module-level `re.compile(…)` beside the proven comprehension | reported | `clean` | `clean` |
| `getattr(node, c)` in the `else` of a `for` over a closed tuple, or in an iterable evaluated before `c` is bound; `eval(…)`; `builtins.compile(…)` | reported | `clean` | reported |
| Same file with `("body", "__dict__")`, with `node._fields` as iterable, with a rebound loop variable, `g = getattr`, `hasattr(node, k)`, `dir(x)` or `compile(…)` | reported | `clean` | reported |
| `getattr(x, "__doc__") == y`, `x.__doc__ == "t"`, `vars(x)["__doc__"] == "t"`, `inspect.getdoc(x) == "t"`, walrus `(n := "__doc__") == w` | reported | reported | reported |

### Cost

The global control observed that an earlier version did work on every comparison and resolved aliases recursively, which grows exponentially on a diamond-shaped graph of assignments (22 levels: 34.5 s).

That alias resolution is gone: the file-level rule makes it unnecessary.
- A file without a compared `"__doc__"` does no extra work.
- Otherwise the file is scanned once for dynamic consumers.
- Reuse is checked only for the operands of the comparisons concerned, and only on nodes of the same type.

The smoke test keeps a 60-level diamond and an 800-link chain.

### Limits (conservative by choice)

- **Dynamic files.** Any dynamic consumer anywhere in the file removes every exemption, even an unrelated one. Only a safe literal or the target of a simple comprehension over safe literals is proven. A `for` loop over the same tuple is not.
- **Flow is not followed.** Any reuse of the compared value keeps the finding, even when the flow excludes `__doc__` (`if k == "__doc__": continue`, then another use of `k`).
- **Escaping results.** A comparison that is returned, assigned, yielded or written in a `lambda` keeps the finding, even when it only compares data.
- **Other modules.** Consumers in other modules are not seen. A predicate or key handed to another module that uses `getattr` is the same limit as a dynamic name in that module, which was not resolved before either.
- **Computed names** that are not literals are still not resolved.

### Evidence

- **Smoke test.** The cases above are in `analyzers-smoke-test.mjs`, except the `match` variant, which is checked separately (see below). The operational forms (AST comparisons plus `getattr` as the element of a simple list or dict comprehension over safe literals) are `clean`. The same access through a `for` loop is reported, and so is each unsafe variant of the same file. The cases taken from the reviews were run in `python3 -I` and reach `__doc__`. The other reported cases, such as a loop without rebinding or a comprehension with a condition, are conservative refusals and are not claimed to reach it.
- **Mutations of the previous version.** They were run on the version before the file-level rule. Removing one of its conditions made a named case fail:
  - the comparison method: `doc-operator-eq.py`;
  - reuse: `doc-compared-reused.py`;
  - namespace: `doc-member-dir.py`;
  - bound together: `doc-guarded-zip.py`;
  - propagation: `doc-diamond-namespace.py`.
- **Current version.** At the global control's request, no mutation run was made on it. Its evidence is the smoke cases. The `match` variant from the fourth review B needs Python 3.10 or later. With Python 3.13 it is reported; with Python 3.9 the file is `invalid`, never `clean`. The smoke suite runs on the system Python, so it does not contain this variant. The recursive variant was stopped before it ended and is not counted.

### Versions

- `pdd-analyzers` moves from 0.13.1 to 0.13.2: a compatible fix, with no change to the report schema, the exit codes or the rule.
- ShipGuard moves from 2.19.0 to 2.19.1: a patch release that ships that package and the README fix. Tag `v2.19.0` stays as it is.
- `release/inputs.json` is pinned to the final analyzer tree.

### README presentation (same lot)

The Dev pre-commit check refused `README.md` as a whole. It held 36 comments in example blocks and a raw HTML table, all present on `main`. The README was changed as follows:

- **Comments in example blocks:** moved into the adjacent prose (labels, command tables, sentences). Every command and every comment text is kept.
- **Six-module table:** now native `###` sections with the same text.
- **`audit-results.toon` sample:** shown as three lines of inline code separated by Markdown hard line breaks, each line identical byte for byte. A fenced block cannot be used: an unlabeled, `text` or `console` block is probed as shell, and its `# bugs[…]` header reads as a comment, which leaves the file indeterminate. The `#` header is required data per `sg-code-audit/references/output-schema.md`.

## D24. A Compose command on several lines is read as Compose reads it

Requester's goal: the commit check blocked the migration of a project because two Compose files hold commands written on several lines. No comment was left in them. The check accepts only `clean` and `uncovered`, so `indeterminate` refuses the commit.

- Cause: `yaml_check` in `python/analyze.py` marked every scalar on several lines `indeterminate`, without looking at the key that holds it (D9). The refusal was right for an unknown consumer, but Compose documents what it does with `command`, `entrypoint` and `healthcheck.test`.
- Sources read: `types/command.go`, `types/healthcheck.go` and `template/template.go` of `compose-spec/compose-go`, and `shellwords.go` of `mattn/go-shellwords` v1.0.12, the version pinned by `compose-go`. A command string is split into arguments without a shell; `#` is an ordinary character there; an unquoted `;`, `&`, `|`, `<` or `>` ends the reading and the rest is dropped; a health check string is run by `CMD-SHELL`. No Docker was available on the development host, so Compose itself was not run.

| Case, fictional content | 0.13.2 | Now (0.14.0) |
|---|---|---|
| `command: >` with `serve demo`, `--port 8000` | `indeterminate` | `clean` |
| Same with `--color '#ffaa00'`, `--anchor page#top` | `indeterminate` | `clean` |
| `entrypoint: [/bin/sh, -c, \|…]` with a guard script | `indeterminate` | `clean` |
| Same script with `# why` | `indeterminate`, comment not reported | `comment` at its line and column |
| `command: >` with `sh -lc "demo ci;` … `demo run # why"` | `indeterminate`, comment not reported | `comment` |
| `python3 -c`, `node -e`, with a comment; the same or a here-document inside a shell program | `indeterminate`, comment not reported | `comment` |
| YAML comments on the header, below and after the value | `comment`, and `indeterminate` | `comment` |
| `# note` on its own line inside `command: >` | `indeterminate` | `indeterminate`, its own reason: Compose passes it as arguments |
| `serve demo ;` followed by a sentence, which Compose drops | `indeterminate` | `indeterminate`, its own reason |
| Unterminated quote, `$(date)` without `$$` | `indeterminate` | `invalid` |
| `environment`, workflow `run: \|` (see D26), a file with another name | `indeterminate` | unchanged |

- Choice: Python recognizes the position and maps every character of the value to its place in the file. `lib/compose.mjs` splits the arguments and reuses the interpreter resolution of `lib/shell.mjs` (D17) to find the program. The program goes through the analyzer of its language, and findings are moved back to the YAML file.
- Choice: both the file name and the structure are required. A name alone would be an exemption by path, and `services.*.command` exists in files that Compose does not read.
- Choice: everything that is not a recognized program must be proven to be data. A word without a blank cannot hold a sentence (behind an interpreter that is not the command word, it must also hold no `#` or `//`), and a JSON object or array has no comment. Any other text stays `indeterminate`, whatever program receives it. `--title "part # 2"` is therefore refused.
- Choice: a shell program is split into commands and words as the shell does it: quotes, escapes, continued lines, redirections, `$(…)`, backquotes, `${…}`, process substitutions and here-documents. A program given to an interpreter is then analyzed, or the file is `indeterminate`. When the text cannot be split, it is `indeterminate` if it names an interpreter or holds an option such as `-c`.
- Choice: a value inserted by Compose is replaced by a variable. The text of `${A:?message}` never reaches the shell, so an apostrophe in it opens no quote. A `#` directly after an inserted value is `indeterminate`, because an empty value makes it a comment.
- Second review: on `f6e056b`, an independent Claude ran programs with real comments that were `clean`: `python3 2>/dev/null -c '…'`, `$PY -c '…'`, and a comment between two `${A:?A isn't set}`. It also showed `python setup.py` followed by `mkdir -p /data` refused. The version before looked for interpreters and options anywhere in the text, and did not split commands.
- Third pass, by the same reviewer on `ccabbea`: six more programs with a comment ran while the file was `clean`: `node -p -e '…'`, `exec $PY -u -c '…'`, `sh -c "… ${X:- # why}"`, `python manage.py shell -c '…'`, `python3 {fd}>/dev/null -c '…'` and `{python3,-c,'…'}`. They are now analyzed or `indeterminate`. Ordinary commands refused by mistake now pass: a script path that starts with a variable, `node --test-name-pattern "…"`, `pip install -e '.[a, b]'` and a shift in arithmetic. A fourth pass added `find … -exec $PY -u -c '…'`, `python3 {-u,-c,'…'}` and `${X/a/#}`.
- Alternatives rejected:
  - accepting a folded scalar because its value has no line break: a comment written in `sh -c "…"` would pass unseen;
  - refusing only suspicious arguments. The first version of this change (`c23ac5f`) sent each argument with a blank to the comment probe used for unlabeled Markdown blocks, and refused commands that name an interpreter. An independent review showed real comments passing: `ash -c`, `awk` and `jq` programs, `sh -c` behind a script entry point, and any text the shell reader cannot follow. It also showed `mysqld --datadir /var/lib/mysql` and `uv run python -m app` refused, and a crash on `node --eval=`. Requiring a proof removes the cause of both;
  - accepting values without a known comment marker: D18 removed that condition;
  - asking authors to write the command on one line: it hides programs in `inventory`, where they are not analyzed;
  - reading workflows, `environment` or `configs` in the same change: their consumers are different and were not requested.
- Evidence:
  - `fixtures/compose-corpus.json` holds 151 cases, checked by `compose-smoke-test.mjs`, including those of the reviews. Each of 57 changes to the reading of commands, made in a throwaway copy, makes that test fail.
  - 2668 generated shell programs combine 23 ways to start a program with 33 shell constructs, with and without a comment. `bash` 5.2 ran each of them. Of the 1257 that ran a commented program, none is `clean`. Of the 1257 that ran the same program without a comment, 1190 are `clean` and none has a finding.
  - 7552 generated files combine 16 ways to run a program, 5 entry points and 8 notes. In the lists of arguments and folded commands, no shell, Python or other program holding a note written with `#` is `clean`. The remaining `clean` files hold text that is not a comment in the language that runs it, or fall under the limit on quoted texts inside a shell program.
  - On the 24 Compose files of the blocked project, read without publishing their content, 8 stayed `indeterminate` once their comments were removed. All 24 are now `clean`, with the same YAML data before and after the removal.
- Limits: they are listed in the contract, under "Compose commands on several lines" and "Limits".
- Second review, by an independent Codex on `802b7e4`: `command: |` without a text was `indeterminate`. Compose gives no argument there, so the file is `clean`. Three cases are added.
- Review of `ccf37af8`, three corrections:
  - A brace expansion can hold the interpreter only: Bash 3.2 and 5.2 run `{python3,} -c 'print(1) # why'` and `{env,python3} -c '…'`. The file was `clean` with the note unseen; `main` said `indeterminate`. The words after such an expansion are now read as arguments of a possible interpreter, and the file is `indeterminate` when one of them may be a program with a note. A program without a note stays `clean` when no word may be read as a program that needs its spaces: `{python3,} -c 'print(1)'` is `clean`, `{python3,} -c 'print(1 + 2)'` stays `indeterminate` without a finding, as on `main` before. A file name followed by data and an expansion without an interpreter stay `clean`.
  - Node stops reading its options at `--`. `node -e '<program>' -- --eval` has one program; the search for a second one now stops there, so a here-document that this program only copies is data again. A program repeated before `--` stays `indeterminate`.
  - The words that follow are copied only for a word that may run a program. One command of 40,000 words took 1.7 s, and takes 0.6 s.
  - Captures: [before](../screenshots/review4-303-before.png), [after](../screenshots/review4-303-after.png).
- Version: `pdd-analyzers` 0.14.0, because verdicts change. The report schema, the exit codes and the rule are unchanged.

## D25. A here-string given to `read` is an assignment

### Problem

`read -r state health period <<< "$state"` made a script `indeterminate` in 0.13.2 with "here-document read through read, which may run it". The analyzer did not know the `read` builtin, so it used the answer for unknown commands. The builtin splits its input into variables and does not run it: the refusal was a false positive.

### Cases (fictional content, run by `bash` 3.2 and 5.2.37; "runs" means that the input printed `RAN`)

| Case; real behavior | 0.13.2 | Now |
|---|---|---|
| `read -r a b c <<< "$s"`, `IFS=, read -ra parts <<< "$csv"`, `read -r a b <<< "$(…)"`; assigned | `indeterminate` | `clean` |
| `read -r a <<< '$(echo RAN) # kept'`; prints the text unchanged | `indeterminate` | `clean`, in inventory |
| `read -r a b <<< "$s" # note` | `indeterminate` | `comment` found |
| `declare -i a` (also `local -ai`, a flag in a variable, a continued line), then `read -r a <<< 'a[$(…)]'`; runs | `indeterminate` | `indeterminate` |
| `read -r OPTIND <<< 'a[$(…)]'`, the same through `"$name"`; runs | `indeterminate` | `indeterminate` |
| `read() { bash; }`, `function read { …; }`, `alias read='bash -s'`; runs | `indeterminate` | `indeterminate` |
| `'declare' -i a`, `dec\lare -i a`, `d=declare; $d -i a`, `declare -n a=OPTIND` (5.2 only), then `read -r a <<< 'a[$(…)]'`; runs | `indeterminate` | `indeterminate` |
| `alias 'read'='bash -s'`, `alias re\ad=…`, `alias "$name"=…`, `enable -n read`, `bin/read a <<< …`, `env read a <<< …`; runs | `indeterminate` | `indeterminate` |
| `IFS='\|' read -r a 'b[a]' <<< 'x[$(…)]\|value'`; runs | `indeterminate` | `indeterminate` |
| `read -r RANDOM_COLOR <<< red`, `read -r -d ';' -p 'a name: ' a b <<< …`, `builtin read a <<< …`; assigned | `indeterminate` | `clean` |
| `{ read -r a; bash; } <<< …`; the rest of the input runs | `indeterminate` | `indeterminate` |
| `read -r -d '' a <<'X'` then `eval "$a"`; runs | `indeterminate` | `indeterminate` |

- Choice: a here-string whose reader is `read` is data, like `a=text`, when four facts hold.
  1. The command is the builtin: written `read` without a path, alone or after `command` or `builtin`.
  2. Its options are known, and every argument is a literal word.
  3. Every target is a plain variable name. A subscript is refused, because `bash` evaluates it. So are the exact names that `bash` treats as integers (`OPTIND`, `HISTCMD`, `RANDOM`, `SRANDOM`, `SECONDS`, `LINENO`, `BASHPID`).
  4. Once escapes are decoded and quotes removed, the file does not redefine or alias `read`, `command` or `builtin`, does not use the `enable` builtin, and gives neither the integer attribute (`-i`) nor a name reference (`-n`) with `declare`, `typeset` or `local`. An assignment to such a variable can evaluate its text and run a command.

  Otherwise the refusal stays, with the same reason.
- Review: the first version (`b6d9ccb`) searched the arguments for dangerous names and the raw text for dangerous spellings. CodeRabbit showed four inputs that ran while the file was `clean`: a quoted `declare` or alias, a name reference, a subscript, and an external `read`. It also showed ordinary names such as `RANDOM_COLOR` refused, and the search repeated for each `read`. Targets are now proven, and the search runs once per file. A second review, by an independent Claude, added `SRANDOM`, functions named `command` or `builtin`, names built by brace expansion or by octal and hexadecimal escapes, and `enable -n "$n"`. It also showed the rule disabled by a variable named `read` or by `systemctl enable`, and one slow pattern. A third pass by the same reviewer added `enable` after a keyword or an assignment (a regression of the second version), an alias of `command` or `builtin`, a brace expansion in a later operand of `alias`, and a pattern that was quadratic on blank lines. CodeRabbit then showed `$'local\0…' -i a`, which `bash` cuts at the null character: a file that writes one is refused.
- Choice: a here-document given to `read` stays `indeterminate`. It is the usual way to load a multi-line program into a variable, and accepting it would let comments through that are refused today.
- Alternatives rejected:
  - adding `read` to the commands that ignore their input: the integer, redefinition and here-document cases above would become `clean`;
  - accepting a here-string only when it holds no `#`: D18 removed marker conditions because they do not establish what runs;
  - an exemption by path, file name or project: it would hide real comments.
- Not a false positive: the `#!` line. The rule counts it "without exception", so `shebang` is unchanged. A script without it is started as `bash script`. Started directly, it runs in `/bin/sh` from zsh, and a direct `execve` fails with `ENOEXEC`.
- Tests: 59 executed witnesses are in `fixtures/regression-corpus.json`, each with its `bash` output. The smoke test fails on 0.13.2, and when any one of the conditions above is removed in a throwaway copy.
- Limits:
  - a loop fed by a here-string (`while read …; do …; done <<< "$x"`) stays `indeterminate`: its body can read the same input;
  - text stored by `read` and run later by `eval` is in `inventory`, like any text stored in a variable;
  - a function, alias or integer attribute set by another sourced file is not seen;
  - a command name built while the script runs is not seen, for example `local` held in a variable or an `eval` of computed text;
  - of the integer names, `OPTIND`, `HISTCMD`, `RANDOM` and `SRANDOM` run their input on `bash` 5.2, the first two on 3.2. The three others are refused as a precaution.
- Second review, by an independent Codex on `f57b833`: `declare -a >/dev/null -i a` was `clean`, although the option after the redirection makes `read` run its input. A redirection between the options of `declare`, `typeset` or `local` is now read. Three cases are added to the corpus, one of them ordinary.
- Third review, by CodeRabbit and Codex on `89ab2a3`:
  - a redirection attached to a word (`declare>/dev/null -i a`) or with a quoted target was missed, and so was `{local,-i,a}`. The words of each command are now examined, in addition to the text;
  - the pattern for redirections took exponential time, and reading options took quadratic time. Both are now linear: 15,000 options take less than a second;
  - a text that is only printed (`echo 'declare -i a'`, `printf`, `:`) no longer makes the file `indeterminate`. This holds only when the file has no `eval`, `source`, `.`, `trap` or `alias` command and no command whose name is computed, and when the text is neither redirected nor sent to another command. Otherwise the text could be run later.
  Each refused case was run by bash and does run the text. The corpus holds 165 cases.
- Version: `pdd-analyzers` 0.13.3. The report schema, the exit codes and the rule are unchanged.

## D26. A workflow `run` block is read by the shell of its step

### Problem

D9 refuses every YAML text on several lines because its consumer is unknown. In a GitHub Actions workflow the consumer of `run` is documented: GitHub writes the text to a file and gives it to a shell. A workflow whose block held two plain commands could not be committed, with no comment to remove. A real comment in such a block was refused too, but not located.

### Cases (fictional content)

| Case | 0.14.0 | Now (0.15.0) |
|---|---|---|
| `run: \|` with commands only, on `ubuntu-24.04` | `indeterminate` | `clean` |
| The same with `# why`, also inside `python3 -c` or a Python here-document | `indeterminate` | `comment`, at its line and column |
| `shell: python` with a docstring | `indeterminate` | `docstring` |
| `windows-latest`, `self-hosted` alone, `${{ matrix.os }}`, without `shell` | `indeterminate` | `indeterminate`, with the reason |
| `shell: pwsh`, on the step or in `defaults` | `indeterminate` | `indeterminate` |
| `${{ '# why' }}`, `${{ matrix.name }}#why` | `indeterminate` | `indeterminate` |
| `with: script: \|`, an anchored block, a file without `on` | `indeterminate` | unchanged |

- Choice: the shell must be established by the file. It comes from `shell`, or from a runner named as Linux or macOS. `self-hosted` alone does not say which system runs, and PowerShell has other comments (`<# … #>`). The refusal names the missing fact, and `shell: bash -e {0}` supplies it with the default command unchanged.
- Choice: the workflow is recognized by its structure. The write hook analyzes a copy that keeps only the file name, so a rule on `.github/workflows/` would give two answers for one file.
- Choice: a shell block is split into commands as in D24, so programs nested in it are analyzed. An expression is replaced by a variable of the same length. Its own literals must be plain words, because GitHub inserts them in the program text.
- Alternatives rejected:
  - reading every block as `bash`: a PowerShell note on a Windows runner could be missed;
  - accepting a block without `#`: D18 removed marker conditions;
  - an exemption for `.github/workflows/`: it would hide real comments.
- Evidence:
  - `fixtures/workflow-corpus.json` holds 71 cases, checked by `compose-smoke-test.mjs`; 43 fail on 0.14.0. Each of 22 rules changed in a throwaway copy makes it fail.
  - On the published head of the blocked project (665 files), one verdict changes: its workflow, from `indeterminate` to `clean`.
  - On ten workflows of a second private project with `self-hosted` runners, once comments were removed and the system was written, seven refused files became six `clean` and one still refused for a multi-line `options` value.
- Limits:
  - GitHub Actions was not run: the behavior was read in its workflow syntax reference.
  - A value inserted by an expression while the workflow runs is not seen. A label that names a system is believed.
  - Composite actions (`action.yml`) are not read.
  - Inside a block, a quoted text given to a command that is not an interpreter (`awk '…'`) goes to `inventory`, as in a `.sh` file.
- Second review, by an independent Codex on `c7e58d2`: in an expression, `''` inside a text is an apostrophe. `'${{ 'a''' }} # note'` was read as a closed plain word, and the file was `clean`. The text is now read whole, is not a plain word, and the file is `indeterminate`. Three cases are added.
- Version: `pdd-analyzers` 0.15.0, because verdicts change. The report schema, the exit codes and the rule are unchanged.

## D27. A YAML text on several lines that cannot hold a comment is data

### Problem

D9 made every YAML text on several lines `indeterminate`, because a command stored that way cannot be proven inert. A catalogue of texts, read as data by its application, was therefore refused with "multi-line text value at line 2: whether it is executed depends on its consumer", without any comment to remove. D24 and D26 do not cover it: it is neither a Compose file nor a workflow.

### Cases (fictional content)

| Case | 0.15.0 | Now (0.16.0) |
|---|---|---|
| `operation: [first choice, second choice` continued on the next line, plain, quoted, `\|` or `>` | `indeterminate` | `clean` |
| The same file with `# why` on its own line, after a value or on the header of a block | `indeterminate`, comment found | `comment` found |
| A text that holds `# why`, `// why`, `-- why`, a docstring, a quoted sentence or `: why` | `indeterminate` | `indeterminate` |
| A text under `run`, `script`, `command`, `ansible.builtin.shell`, `preCommands`, also through a list or an alias | `indeterminate` | `indeterminate` |
| Other keys of a Compose file or of a workflow | `indeterminate` | `indeterminate` |

- Choice: the reader of the text stays unknown, so the text must be free of comments for every reader. It is accepted only when it holds no sign that starts a comment, a docstring or an inert string in a covered language, nor the usual signs of others. If a program ran it, there would still be nothing to report. A web address is the exception: JavaScript reads `https://demo.test/a` as a label and a comment, but refusing it would refuse ordinary catalogues. The words that follow the address on its line are accepted with it.
- Difference with D18: D18 removed the condition "holds no known marker" for here-documents, because it did not establish what runs. Here the verdict does not claim what runs. A key that names something to run keeps the refusal, so scripts are still sent to a real analyzer.
- Alternatives rejected:
  - declaring a file as data, by a list, a path or a line in the file: it is an exemption that also hides real comments, and D9 excludes it;
  - accepting every text outside Compose files and workflows: a script stored under any key would hide its comments;
  - accepting quotes and double dashes in sentences: a docstring, an inert string or an SQL comment starts the same way.
- Evidence:
  - `fixtures/yaml-data-corpus.json` holds 80 cases, checked by `compose-smoke-test.mjs`. Each of 47 changes to the rule, made in a throwaway copy, makes that test fail.
  - 6844 texts, random or built from known forms, were written both in a YAML block and as Python, JavaScript, TypeScript, shell, SQL and Rust files. In 1229 of them an analyzer reported a finding; none of these YAML files is `clean`. A first version accepted 74, such as `A=1 : why` and `https://why`. An independent review then showed `'why this'or 1`, `exec : why`, a `case` branch and a quadratic pattern in the second one, and `do'why this'` and `>& x : why` in the third. Their forms are now generated too.
  - A last independent review found accepted texts such as `0xfor'why this'`, `t'why this'` alone on its line, `eval : why`, `time -p : why` and a control character before `: why`, and a pattern whose time grew with the square of the line length: 240 KB of `<li>one</li>` on one line reached the time limit, and every other file of the same call failed with it. Its second pass found `1.jor'why this'` accepted, and ordinary lists such as `- : none` refused. All are corrected. 2756 repeated patterns now take a time proportional to their length, `compose-smoke-test.mjs` holds six lines of 240 KB, and none of 7052 generated texts (1382 with a finding) is wrongly `clean`.
  - The blocked catalogue (1.9 MB, 4313 texts on several lines), read without publishing its content, holds 11 real comments. They are reported at their lines. Without these lines it is `clean`, with the same YAML data.
  - On 665 files of another private project, no verdict changes compared with 0.15.0.
- Limits:
  - A text that holds a quoted sentence, a double dash, a backslash or `#` stays `indeterminate`, even if it is only a sentence. So does a text with an anchor or a tag.
  - The template strings of Python 3.14 (`t'why this' or 1`) are not seen inside a longer line. The Python analyzer does not know them either.
  - A comment of a language that is not covered, with a sign absent from the list, is not seen.
  - A text on one line is unchanged: it goes to `inventory`.
  - JSON strings with a line break are unchanged.
- Version: `pdd-analyzers` 0.16.0, because verdicts change. The report schema, the exit codes and the rule are unchanged.

## D28. The Python analyzer reads its input from a file

### Problem

From time to time, the check of a valid file stopped for 120 seconds and ended with `failed`, so the commit was refused. `analyze.mjs` gives the texts to `python/analyze.py` through the `input` option of `spawnSync`. With a long input, Node and Python then sometimes wait for each other: Python waits for the rest of its input, uses no processor time, and the time limit stops it.

### Measures (macOS, Node 22.14.0, five runs at a time, a run is counted as blocked after 12 seconds)

| Input | 0.16.0 | Now (0.16.1) |
|---|---|---|
| YAML file of 200 KB | 4 of 250 blocked | 0 of 400 |
| Shell file of 180 KB, checked by `bash -n` | 0 of 250 | 0 of 400, code unchanged |

Outside the analyzer, a program that only reads its input blocked 5 times in 500 with 200 KB through `input`, never in 500 from a file, and never in 250 with 4 KB.

- Choice: the input is written to a private temporary file (folder `0700`, file `0600`), opened, removed at once, and given to Python as its standard input through the open file. Nothing remains, even if the analyzer is killed while Python runs. An error during the removal does not change the verdict. When no temporary file can be written, the previous way is used, so nothing new is refused.
- Alternatives rejected:
  - trying again after a block: it hides the wait and still costs up to the time limit;
  - a shorter time limit: it refuses valid files sooner;
  - splitting the input: 200 KB can come from one file.
- Tests: `input-smoke-test.mjs` checks that Python receives a file, that the temporary folder is already empty when Python starts, and that the analysis still works when that folder does not exist. The block itself is too rare for a test.
- Limits: the cause inside Node or macOS was not established, and other versions were not measured. A forced stop between the writing and the removal, a few milliseconds, can leave the file. So can a temporary folder that refuses deletions. `bash -n` still receives its text through `input`, because no block was observed there.
- Version: `pdd-analyzers` 0.16.1. No verdict changes, except `failed` that no longer appears for this reason.

## D29. An assignment before a command may have a computed value

### Problem

`ACTION="$action" python3 - <<'PY'` was `indeterminate`: "here-document whose command is not a literal word". The shell reader skipped an assignment only when its whole word was literal, so it took `ACTION="$action"` for an unknown command, although the command is `python3`.

- Choice: a word is an assignment when a name and `=` (or `+=`) are written without quotes at its start, whatever the value holds. It is then skipped before the command. After `env`, it is an ordinary argument that the shell can split into several words, so it is skipped only when its variables are in double quotes and none can give several words: `$@`, `${@…}`, `[@]` or an indirect `${!…}`. The command itself must still be a literal word.
- Still `indeterminate`: a command in a variable (`A="$x" $P -`), a name or an `=` that comes from a variable (`${n}A=1`, `"$n"A=1`, `A$e`), a variable before the assignment (`$n A=1 python3`, where `n` can be `env`).
- Also still `indeterminate`: `env A=$x cat`, because `x='1 python3 -'` runs Python; a computed `BASH_ENV`, `PS4`, `NODE_OPTIONS`, `PYTHONSTARTUP`, `PYTHONINSPECT` or `PYTHONBREAKPOINT`, which can name a program to run; an escaped name (`\A="$x"`), which is a command.
- `A="$x" : 'why'` is now reported as an inert string, like `A=1 : 'why'`. A command made only of assignments empties `$_`, so an earlier `: 'why'` is reported even when `$_` is read afterwards.
- Alternative rejected: skipping every word that holds a variable, because `$n A=1 python3 -` can run something else.
- Tests: 38 `assign-*` cases in `regression-corpus.json`; the 31 that hold a here-document or a here-string were run by bash 3.2 and 5.2 with the same output. Twenty-four deliberate faults in the change are all detected. The first version accepted `env A=$x cat`, a computed `BASH_ENV` and an escaped name; an independent review found them, then `"${!r}"`, `PS4`, `PYTHONBREAKPOINT` and the reading of `$_` in the correction.
- Limit: an assignment to an array element (`A[0]="$x" python3 -`) stays `indeterminate`. A computed `PATH`, `PYTHONPATH` or `ENV` before a command is accepted, as it already was on a line of its own: these common names rarely choose a program, and the check trusts the names of commands. Other variables that choose a program may exist.
- Second review, by an independent Codex on `1b938b2`: in `: "why" || A=1`, the assignment does not run, so `$_` still holds the text, which was wrongly reported. After `||`, the next command, or each command of the next group, may not run: a later `$_` can then hold any of the previous texts, and they go to `inventory`. After `&&` the command is supposed to run. Eleven cases are added, compared with bash.
- Third review, by Codex on `7d68d0f`: `$_` also survives `|| A=1 | cat`, `|| if true; then A=1; fi` and `; ( A=1 )`. Special cases were replaced by one reading of the control flow, `lib/last.mjs`: at each point it holds the `:` texts that `$_` may contain, through `&&`, `||`, pipelines, subshells, conditions, loops, `case`, background commands and functions that read `$_`.
  - Bash versions differ: after a pipeline or a simple background command, bash 3.2 empties `$_` and bash 5.2 keeps it. The analyzer keeps the text, because one of the two versions still prints it.
  - `: "why" && A=1` is still reported: `$_` is empty in both versions.
  - Tests: 30 more `last-argument-*` cases, run by both versions. Programs generated at random were compared with bash, 3,000 with version 5.2 and 1,500 with version 3.2: no text printed by bash is reported. Twenty deliberate faults are all detected.
  - Limit: when the analyzer cannot tell whether a command runs, the text stays in `inventory`, so some unread texts are kept.
- Version: `pdd-analyzers` 0.16.2.

## D30. A program written in a string is read when the file runs it

### Problem

SQL, JavaScript, Python or shell written in a string went to `inventory` and the file was `clean`, whatever comments the program held: `connection.executescript(SCHEMA)`, `subprocess.run(["node", "-e", CODE])`, `python3 -c '...'`. The rule covers the fragments that run.

- Choice: follow the value, not its look. In one file, the analyzer follows a text from the place where it is written to the call that runs it: through names, `+`, `+=`, f-strings and templates, `join`, conditions, loops over literal lists, dictionaries, attributes, returned values and the arguments of local functions. It follows the control flow (branches, loops, `break`, `continue`, `return`, `raise`, `switch`, `try`): a value replaced before the call, or written in a branch that leaves before it, is not examined. Then it reads the program with the analyzer of its language, and reports the comment at its place in the outer file.
- A comment is a finding only when the call is known to run the text:
  - SQL: `execute`, `executemany`, `executescript` (Python), `prepare`, `query`, `run`, `get` and similar methods (JavaScript), when the text has the structure of an SQL statement and the object is named like a database (`db`, `cursor`, `conn`, `pool`…). For another object, `execute` and `query` need a statement written in capitals; `psql`, `sqlite3`, `mysql`, `mariadb` and `duckdb`;
  - `subprocess`, `os.exec*`, `asyncio.create_subprocess_*` and `child_process`, when the command is `python`, `node`, `sh`, `bash` or `dash`, directly, behind `env`, `sudo`, `timeout` and similar, or after `exec … --`; `sys.executable`, `process.execPath` or a name such as `NODE` count as the interpreter; the options are read as for shell scripts (D20), and so is the standard input (`input=`);
  - `exec`, `eval`, `new Function`, `vm`, `shell=True`, `os.system`, `execSync`, and the methods that run a text in a page (`add_init_script`, and `evaluate` or `execute_script` when the object is named like a page, a frame, a tab or a driver).
- Only comments, interpreter lines and docstrings of these programs are findings.
- A program that cannot be read, because an unknown part makes it invalid, its dialect is unclear or the search was cut, is listed in `inventory` as `unread-program`. A comment is listed as `unproven-program` when the text may not be the one that runs: SQL whose reader is not in the file, an attribute of an unknown object, a name with several values set elsewhere, an unknown key, a list or dictionary changed in place, an attribute that a subclass replaces, a list of arguments that no known call launches (an example, an expected value), or an interpreter name that may be a plain argument. Neither changes the verdict.
- Alternatives rejected:
  - examining every value a name receives, without order, then taking every list that holds `-c` or `-e` for a launch: independent reviews found that these versions refused texts that are only printed, compared or searched;
  - deciding from the look of a text: a test sample, a prompt or a sentence such as `Select a model -- then update it` looks like a program too, and D18 already refused verdicts of that kind;
  - making unread programs `indeterminate`: it would refuse files that hold no comment, for a doubt of the tool;
  - reading other files to follow imports: a report only covers the files it was given.
- Tests: `embedded-smoke-test.mjs` runs the 122 cases of `fixtures/embedded-corpus.json`, and 21 files built to make the search long or deep. 165 deliberate faults in the code are all detected.
- Evidence on real files, read without publishing them: 7400 Python, JavaScript, TypeScript and shell files, compared with the previous version. No finding is lost and no status becomes an error or a doubt. There are 26 new findings, all comments (7 distinct texts, repeated in copies of the same files), 12 `unproven-program` and 91 `unread-program`.
- When the values cannot be followed at all, the file keeps the result it had without this decision, and one `unread-program` is listed at its first line.
- Limits:
  - A program that crosses a file (an imported constant or helper) is not followed. After an unknown command, a text on several lines is read as Python after `-c` and as JavaScript after `-e`, and only listed.
  - Conditions are not compared: a value set under `if a` is supposed to reach a call under `if not a`. An unknown part of a text is supposed to hold no quote.
  - Before Python 3.12, texts written inside the braces of an f-string on several lines are not read, because the interpreter gives wrong places for them.
  - Not followed and not listed: a text built by an unknown function, a tagged template other than `sql`, the values of `items()` or `enumerate()`, a command given to `ssh` or `docker run` as one text, `sql` of DuckDB, `read_sql` of pandas, Ruby, Perl and other languages.
  - SQL with a backslash or `#` is only listed. Hints (`/*+ */`, `/*!40101 */`) are reported like comments: check their effect before removing them.
  - After a fixed number of steps for one call, or for the file, the rest is not followed, and a call that surely runs a program is listed as `unread-program`.
- Consequence for adopters: a file accepted until now can be refused at its next commit because of an old comment in a string. In a database schema, removing it changes the text that SQLite keeps in `sqlite_master`: test the migration first.
- Second review, by an independent Codex on `56bcecc`: ten defects, all corrected, each with a case that fails without its correction.
  - Wrong refusals: a name such as `exec`, `eval`, `run` or `spawn` that the file replaces is no longer a certain launch, and its comments are only listed; code after `return`, `raise` or `sys.exit` is not examined, except after a `with` that can stop an exception (`pytest.raises`, `suppress`); a text multiplied by zero does not run, and one multiplied by an unknown number is only listed.
  - Missed comments: a JavaScript program that holds only a comment; short statements such as `SELECT NULL -- why`, when the object is named like a database; a local function called by another name (`g = f`).
  - Long files: 130000 programs in one file stopped the analyzer without a report, and a long name in an `UPDATE` took 10 seconds. While correcting them, the test of an addition of 2000 texts failed 3 times in 15 on a loaded computer, for lack of stack; the JavaScript file is now read without recursion, and 6000 texts pass.
  - 2466 real files, one in three of the first measure, were compared with the reviewed version: no finding and no status changes, 21 more `unread-program`.
- Third review, by Codex on `464daea`: five defects, all corrected.
  - `exec("… # real")` followed by `exec = print` was only listed, because a replaced name was looked for in the whole file. The analyzer now reads what the name holds when the call runs. A replacement made inside a function can run at any time, so it still counts for the whole file.
  - `n * "… # real\n"` was neither reported nor listed. A repeated text is now read when the count is a known positive number, listed when the count is unknown, and ignored when it is zero.
  - `db.execute("Select a model -- then update it")` was reported although `db` is an object of a class of the file that only prints the text. The body of such a class now decides. If its method runs the text, the comment is still reported.
  - 700 conditions in a row gave a result that depended on the Python version. They are now read in a loop: the result is the same with 3.9, 3.10, 3.11, 3.12, 3.13 and 3.14.
  - 3614 real files were compared with the reviewed version: no finding and no status changes.
- Version: `pdd-analyzers` 0.17.0, because verdicts change. The report schema gains two `inventory` kinds; the exit codes and the rule are unchanged.

## D31. Comments are searched in HTML, CSS, Swift, TOML, Dockerfile and SVG files

### Problem

These files were `uncovered` without being read. A caller that lets uncovered files pass, as a commit hook does, accepted any comment in them.

- Choice: search the comments that are certain, and never declare the file clean. A comment is a finding. Everything else keeps the status `uncovered`, as before. So no file is refused for a new reason other than a real comment, and no file is wrongly `clean`.
- What is read:
  - CSS: `/* … */`, outside strings and unquoted `url(…)`;
  - TOML: `#`, outside the four forms of strings;
  - Swift: `//`, nested `/* … */` and `#!`, outside strings, interpolations included, and regular expressions. A `/` followed by a blank is a division;
  - Dockerfile (`Dockerfile`, `Containerfile`, `demo.dockerfile`, and `Dockerfile.gpu` when its first instruction is `FROM` or `ARG`): lines that start with `#`, also between continued lines, and the shell of `RUN`, `CMD` and `ENTRYPOINT`. A `COPY` or `ADD` here-document is data. The shell is not read when `SHELL` or `escape` changes it;
  - HTML: `<!-- … -->`, scripts, styles, `style` and `on…` attributes. Scripts of a data type (JSON, a template) are data. In a template file (one with a `{% … %}` tag), `{# … #}` is a comment, `{% raw %}` and `{% verbatim %}` are respected, a page that shows template signs in `<code>` or `<pre>` is left alone, and the inserted values are read as names in scripts;
  - SVG: the same, with XML sections, and a template comment before the root.
- A script that cannot be read is listed in `inventory` as `unread-program`.
- Alternatives rejected:
  - giving `clean` to these files: it needs a full parser of each format, and visible text can still hold an explanation;
  - reading every `.xml`: a signed document cannot be changed, and its comments are part of the signed file in some cases;
  - adding a parser as a dependency for each format.
- Tests: `fixtures/searched-corpus.json` holds 41 files. 62 of 64 deliberate faults are detected; the two others change no result in these files.
- Evidence on real files, read without publishing them, without a single difference: 1178 CSS files (10397 comments) against PostCSS; 738 HTML files against the parser of Python, for `<!-- -->`; 1200 SVG files against expat (only 2 comments); 62 TOML files against `tomli`; 499 Swift files (3045 comments) against SourceKit. No Docker parser was available.
- Limits: `<! … >`, `<? … ?>` and other malformed HTML comments, SCSS, Less, Vue, JSX in HTML, XML, Makefiles, `.gitignore`, `requirements.txt` and other formats are not read. An attribute that holds `&` is not read, and neither are the other comment forms of templates (`{% comment %}`, `{{!-- --}}`).
- Consequence for adopters: third-party style sheets with a license notice are now findings, as third-party JavaScript already was. See D32.
- Second review, by an independent Codex on `e8f84a3`: in a Dockerfile, `RUN echo 'a <<EOF'` opened a here-document that does not exist, and the comment below it was missed. Quotes are now respected. In an SVG, `<!-- -->` written in a string of a CDATA section was reported; it is text, and is now left alone. Five cases are added.
- Third review, by Codex on `4e9867a`: in an SVG, `</script>` written inside a CDATA section or an XML comment ended the script, so a true comment was missed and a false one was reported. The end of a script or a style is now found as an XML reader does. On 900 valid XML files made at random, the comments found are the same as those of expat. Two cases are added.
- Version: `pdd-analyzers` 0.18.0, because findings appear in files that had none.

## D32. A finding that a tool or a license needs is named

### Problem

An interpreter line, `# type: ignore`, `# syntax=`, an optimizer hint or a license notice was reported as an ordinary finding, and the write hook only asked for a file "without any finding". An agent could then delete a text that the program, a tool or the license needs.

- Constraint: the rule counts these texts in the zero, "without exception", and forbids exemptions. It also forbids removing them blindly: their effect must first move to a launcher or a configuration file, and be checked. When this is impossible, the file stays refused and unchanged.
- Choice: nothing becomes accepted. Such a finding carries `needed`: `execution` for an interpreter line or a directive, `license` for a notice. The write hook then says what to do first instead of only asking for its removal.
- A notice on several lines is named on each line, and so is a block of inline script metadata. Directives are read by language: `# type: LoadBalancer` in YAML is an ordinary comment. The module docstring is named when it holds a notice or when the file reads `__doc__`.
- Findings that the hook does not show, after the sixtieth, are counted with the number of those that are named.
- Alternatives rejected: accepting a `#!` on the first line, as another check does. It contradicts the rule, which only its owner can change.
- An interpreter line inside a text that the program writes to a file is data, and was already accepted.
- Tests: `needed-smoke-test.mjs`, and three cases in the smoke test of the write hook.
- Limits: the list of directives is closed; an unknown one is an ordinary finding. A name is a warning, not a verdict.
- Second review, by an independent Codex on `efa9992`: a directive inside a program held by another file, such as `# shellcheck disable=…` in a workflow `run` block, was not named, because it was read with the language of the outer file. Each finding is now read with the language of its own program.
- Third review, by Codex on `0dc164f`: `# coding: latin-1` in the Python step of a workflow, and a `# noqa` made of two joined texts, were not named, because they were read in the outer file. Each directive is now read in the text and at the position of its own program, before the position is moved to the outer file. An encoding line is named only where Python reads it: in a file, a step or a here-document, not in a text given to `exec`.
- Version: `pdd-analyzers` 0.19.0, because the report gains an optional field. Statuses and exit codes are unchanged.

## Not changed here

- The `sg-code-audit` checklists that conflict with the rule stay unchanged. Review skills are
  maintained separately.
- No tag or GitHub release is created here. Preparing 2.19.0 and 2.19.1 with `prepare-release.mjs` changed the plugin version and added changelog entries. `pdd-analyzers` has its own version (0.19.0).
