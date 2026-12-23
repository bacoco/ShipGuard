# Zero-comment gate and write hook

Issue: [#288](https://github.com/bacoco/ShipGuard/issues/288). Deterministic, report-only check of
authored files against the project rule served by `pdd rule`. It never rewrites a file.

## Parts

| Part | Path | Dependencies |
|---|---|---|
| Gate (core CLI) | `plugins/shipguard/cli/zero-comment-gate.mjs` | Node.js 20+ built-ins only |
| Analyzer package `pdd-analyzers` 0.19.0 (own version, schema `pdd-analyzers/1`) | `plugins/shipguard/analyzers/pdd-analyzers/` | `typescript` 5.9.3 (JS/TS), `markdown-it` 14.1.0 (Markdown, CommonMark), `python3` (Python), PyYAML 6.0.3 pure Python (YAML), `bash` (shell syntax) |
| Post-write hook (opt-in) | `plugins/shipguard/hooks/write-zero-gate.mjs` | the gate |

Install the analyzer dependency before running tests or the gate.

In a source checkout, before `node scripts/run-smoke-suite.mjs`:

```bash
npm ci --prefix plugins/shipguard/analyzers/pdd-analyzers
node plugins/shipguard/analyzers/pdd-analyzers/install-python.mjs
```

For an installed plugin, the plugin cache is never written to. Copy
`plugins/shipguard/analyzers/pdd-analyzers` from the same release to a stable directory outside the
cache, without `node_modules`. Install it there and point the gate and the hook at it:

```bash
npm ci --prefix /stable/path/pdd-analyzers
node /stable/path/pdd-analyzers/install-python.mjs
export SHIPGUARD_ANALYZERS=/stable/path/pdd-analyzers
```

`npm ci` installs exactly the version and integrity recorded in `package-lock.json`.
`install-python.mjs` downloads the PyYAML source archive named in `python-dependencies.json`,
refuses it unless its sha256 matches, and extracts only `lib/yaml` and its `LICENSE` into
`python_modules/`; `--archive <file>` uses an archive already downloaded. The Python analyzer
runs isolated (`python3 -I -B`): `PYTHONPATH`, the user site and the working directory are not
read, so a `yaml` module elsewhere on the machine is never loaded. A release bundle already holds
`python_modules/`. A missing
dependency is reported as `unavailable` (exit 2) for the affected files, never as clean.

## Gate command

```bash
node plugins/shipguard/cli/zero-comment-gate.mjs [--pdd <command>] [--rule-sha256 <hex>] [--analyzers <dir>] [--] <file>...
```

| Option | Environment | Default |
|---|---|---|
| `--pdd` | `SHIPGUARD_PDD` | `pdd` on `PATH` |
| `--rule-sha256` | `SHIPGUARD_RULE_SHA256` | none: the rule is only checked for self-consistency |
| `--analyzers` | `SHIPGUARD_ANALYZERS` | the analyzers shipped with the gate: `../analyzers/pdd-analyzers` in a source tree, `analyzers/` at the root of an extracted release bundle |

Rule check, on every run: the bytes printed by `pdd rule` must be UTF-8 text ending with a line feed,
their SHA-256 must equal the lowercase hex printed by `pdd rule --sha256`, and, when an expected
fingerprint is given, that fingerprint too. `rule.status` is `verified` (pinned and equal),
`consistent` (not pinned), `mismatch`, `invalid`, `unavailable` or `failed`.

Output: one JSON object on stdout, schema `shipguard/zero-comment-gate/1`, with `exit`, `rule`
(`status`, `command`, `sha256`, `expected`, `exit`, optional `reason`), `analyzers` (`name`,
`version`, `path`, `status`, `exit`), `summary` (`files`, `stale`, one count per file status,
`findings`, `inventory`) and `files`, in input order. Each file carries `path` (the argument
resolved to an absolute path from the current directory, links not followed), `sha256` and `bytes`
of the analyzed bytes, `language`, `category`, `status`, `findings` (`rule`, `line`, `column`,
`length`, optional `needed`), `inventory` (`kind`, `line`, `column`, `length`), `stale`, its own `exit` and an
optional `reason`. A usage error is reported as `{schema, exit: 3, error}`. Positions are 1-based;
columns and lengths count Unicode code points. No file content is copied into the report.

Callers must read this report, not the exit code alone: a run without a complete JSON report with
this schema and an `exit` equal to the process exit code counts as exit 2. The gate runs the same
when it is started through a symbolic link or a directory alias; the hook applies the same rule to
the gate it calls.

### Consuming the report

The report is not signed and holds no Git identity: no commit, tree, base, time or origin. It
proves a state of the files only to a caller that ran the gate itself, or that recomputes each
`sha256` from the current bytes. To accept a candidate as free of prose, a caller checks all of:

| Check | Expected |
|---|---|
| Process | exit code 0, and stdout parses as one JSON object |
| `schema` | `shipguard/zero-comment-gate/1` |
| `exit` | 0, equal to the process exit code |
| `rule` | `status` is `verified`, and `sha256` equals the pinned rule fingerprint passed with `--rule-sha256` |
| `analyzers` | `name` is `pdd-analyzers`, `version` equals the pinned version, `status` is `ran` |
| `summary.files` | the number of files the caller passed |
| `files` | one entry per added or modified file of the candidate, matched by absolute `path`; each with `status` `clean`, `stale` false, and `sha256` equal to the SHA-256 of that file's current bytes |

Deleted files are not inputs. Binding the checked files to a Git tree or commit belongs to the
caller, which chooses the file list. `inventory` entries are not approvals: each needs a review
decision. A report with any other value, or missing a changed file, does not prove the candidate.

The hook's `additionalContext` text is written for the agent and is not an interface: automated
consumers run the gate and read its report.

### Exit codes

Precedence when several apply: 2 > 3 > 1 > 0.

| Code | Meaning |
|---|---|
| 0 | Every file analyzed and free of findings; rule consistent or verified |
| 1 | Certain syntactic findings in at least one file |
| 2 | Tooling cannot be trusted: `pdd` or an analyzer missing or failing, malformed analyzer report, a report that contradicts itself (a read file without `sha256`, `clean` with findings, `violations` without one, an analyzer exit code that differs from its statuses), or a file changed during the check (`stale`) |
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
| `inert-string` | Expression statement with no effect that holds text: an expression made only of literals and of operators applied to literals, for example `'a' + 'b'`, `'a', 'b'`, `['a', 'b']`, `'a' == 'b'`, `void 'a'`, `true ? 'a' : 'b'`, `'a' if True else 'b'`, and f-strings and template literals whose interpolations are themselves literals; JS/TS prologue strings that are not a known directive. In shell, the `:` builtin whose arguments are all literal words (no `$`, backquote, backslash inside double quotes or redirection) and `:` fed a here-document whose body cannot expand, unless the file redefines `:` as a function or alias or reads `$_`, the last argument of the previous command. In Rust, a string literal that is a whole statement, between `{`, `;` or `}` and `;`, outside the input of a macro (`name! { … }`, `macro_rules! name { … }`), where it stays in `inventory`. A name, a call, an attribute access, a subscript, or JS `in` and `instanceof` anywhere in the statement makes it not inert, and its texts stay in `inventory`: an operator, a condition or an interpolation applied to a name can run user code (`__add__`, `__lshift__`, `__format__`, `valueOf`, a global getter). Dict and object literals are not reported either: their texts stay in `inventory` |
| `doc-reinjection` | Python: `__doc__` as a name, an attribute, or any string the analyzer can compute from literals (`'__do' + 'c__'`, `'_' * 2 + 'doc__'`, constant f-strings, `str.join` of literals), except a string that is itself an operand of a comparison, used in place (no `:=`, not in a `lambda`, `return`, `yield` or assignment), in a file with no unresolved dynamic consumer of attribute names (`dir`, `vars`, `__dict__`, `globals`, the `eval`/`exec`/`compile` builtins but not `re.compile`, comparison methods, or `getattr`/`setattr`/`hasattr`/`delattr` whose name is not a safe literal or the target of a simple single-generator comprehension over safe literals, with the call as its element; a `for` loop never proves a name), when no other operand is reused or bound with other values (decision D23); `getdoc` or `getcomments` as a name, attribute or import. Rust: `doc = ...`, `doc(...)` or `#[doc]` inside an attribute, `cfg_attr` included; `#[cfg(doc)]` is clean |

A finding carries `needed` when its text has an effect or a legal value: `execution` for an interpreter line or a directive (`# type: ignore`, `# syntax=`, `/*+ hint */`), `license` for a license or author notice. It is still a finding. Do not only remove it: first move its effect to a launcher or a configuration file and check the same run, or keep the notice where the license requires it. When that is impossible, leave the file as it is and report it (decision D32).

`inventory` lists literals that contain whitespace, here-documents that feed no interpreter, and JS
directives, with their positions. Known directives (`parameters.json`): `use strict`, `use asm`,
`use client`, `use server`, `use cache`, `use memo`, `use no memo`.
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
| Markdown | `.md`, `.markdown` | `markdown-it` CommonMark token stream, embedded blocks analyzed as above |

Everything else is `uncovered` (exit 3), including mixed formats (Vue, MDX, notebooks), JSONC, plain
text, Makefiles, zsh and files that are not UTF-8.

HTML (`.html`, `.htm`), SVG, CSS, Swift, TOML and Dockerfiles are `uncovered` too, but their comments
are searched, with those of their scripts, styles and shell commands (decision D31). A comment is a
finding; without one, the file is still not declared clean. A caller that lets `uncovered` files pass
must read `findings` too.

 Dialect-dependent constructs are
`indeterminate`: `#` or a backslash in a standard SQL string, nested SQL block comments, a `case`
statement inside a nested shell command, `#` at a word start inside `(( ))`, command
substitutions containing `#` inside an expanding here-document, and a single quote inside a
double-quoted `${...}` (bash 3.2 reads it as a quote, bash 4.3 and later as a character).

Rust and SQL are lexed, not parsed: the lexers check strings, comments and balanced delimiters,
not the grammar.

### Embedded code

Code carried inside another file is analyzed in its own language and reported at its position in
the outer file, up to four levels deep:

| Carrier | Analyzed as | Refused (`indeterminate`) |
|---|---|---|
| Shell here-document, read on the standard input of its pipeline stage. Each stage is split into its command word and its arguments; quotes are removed from literal words, and a word holding `$` or a backquote is dynamic. Keywords, assignments, `time`, and `env` (with `-i`, `-`, `--` and assignments), `exec`, `command`, `builtin`, `nohup`, `sudo`, `doas` and `nice` followed by a literal command word are skipped | Code in that language, when the delimiter is quoted or the body has no `$`, backquote or backslash: `python*`/`pypy*` or `node`/`nodejs` with no operand, or with `-`, `/dev/stdin`, `/dev/fd/0` or `/proc/self/fd/0` as operand; `bash`, `sh` or `dash` with no operand, one of those operands or `-s`; `source` of `/dev/stdin`, `/dev/fd/0` or `/proc/self/fd/0`. Every option before the operand must be recognized, alone or combined (`-uc`, `-sc`, `-eo pipefail`, `-X utf8`, `-W ignore`), with its value when it takes one. Followed unchanged through `cat` and `tee` when every operand is standard input and every option keeps the bytes (`cat -u`, `tee -a`), to the next stage when standard output is not redirected; `cat other.txt` without a standard-input operand ignores the body | A dynamic command word; a wrapper followed by an option or a dynamic word (`sudo -u bob`, `nice -n 5`); code reached through a transforming reader (`sort`, `grep`, `sed`, `awk` and the others in the analyzer list); `ruby`, `perl`, `php`, `lua`, `Rscript`, `osascript`, `psql`, `sqlite3`, `mysql`, `deno`, `bun`, `tsx`, `ts-node`, `zsh`, `ksh`, `fish`, `pwsh`, `tclsh`, `expect`; an expanding body read as code; an option the analyzer does not recognize (`bash -Q`, `python3 --help-env`); a relay that changes the bytes (`cat -n`) or mixes a file with standard input (`cat other.txt -`); a stage with more than one standard input (`python3 < other.txt <<'X'`, two here-documents, or a here-document piped into a stage that also redirects `<`); a path that may be standard input without being `/dev/stdin`, `/dev/fd/0` or `/proc/self/fd/0` once `.`, `..` and repeated `/` are resolved (only the bare word `-` means standard input; `./-` is a file named `-`) (any other path under `/dev` or `/proc`, a relative path through `..`); a stage with no command word (`(python3)`, `{ python3; }`); a `-c`, `-e` or `--eval` program that may run its input (`exec`, `eval`, `compile`, `runpy`, `source`, `.`, `$(cat`, `Function`, `vm`, `import(`, `require(`); `python -m`; `tee` to a device path; a command the analyzer does not know (`timeout`, `ssh`, `xargs`, `mail`), whatever the body holds |
| SQL `AS $$...$$`, `DO $$...$$` or `DO LANGUAGE name $$...$$`, the name plain or as a lower-case quoted identifier (`"plpgsql"`) | `sql`/`plpgsql` as SQL, `plpython3u` as Python, `plv8` as JavaScript (`DO` defaults to `plpgsql`) | Other languages, no declared language, a body written as a quoted string |
| Markdown fence in a covered language, front matter | That language | See Categories |

### Programs written in strings

A text that the same file runs is read in its own language, and its comments, interpreter lines and docstrings are findings at their place in the outer file (decision D30). The text is followed through names, concatenations, f-strings and templates, `join`, conditions, literal lists and dictionaries, attributes, returned values and the arguments of functions of the file.

| Where the text is run | Read as |
|---|---|
| Python: `execute`, `executemany`, `executescript`; JavaScript: `prepare`, `query`, `run` and similar methods of an object named like a database; `psql`, `sqlite3`, `mysql`, `mariadb`, `duckdb` as the command of a launch or of a shell file | SQL, when the text has the structure of an SQL statement |
| A launch (`subprocess`, `child_process`) of an interpreter (`["node", "-e", CODE]`, `[sys.executable, "-c", CODE]`), its standard input, or `python3 -c`, `node -e`, `bash -c` in a shell file | Python, JavaScript or shell |
| Python `exec` and `eval`; JavaScript `eval`, `new Function` and `vm` | Same language |
| `shell=True`, `os.system`, `execSync` | Shell |
| `add_init_script`, `$eval`, and `evaluate` or `execute_script` of an object named like a page | JavaScript |

Two `inventory` kinds never change the verdict: `unread-program`, a program that cannot be read (for example an unknown part makes it invalid), and `unproven-program`, a comment of a text that may not be the one that runs (for example SQL whose reader is not in the file, or a call to `exec` in a file that replaces this name). Each needs a review.

Other here-documents are data and go to `inventory`: the program given to `-c`, `-e`, `-p`, `--eval` or `--print` when it holds none of the forms above that may run its input, a regular file or `/dev/null` given to `cat` without standard input, or a script operand (`node app.js`), reads the body as its input; `eval`, `:`, `true`, `false`, `echo` and `printf` ignore it; a stage whose standard output is redirected (`> notes.txt`) or that ends the pipeline keeps it.

A here-string (`<<<`) follows the same readers, but its code is never analyzed: read by an interpreter, it is `indeterminate`. Given to the `read` builtin it is an assignment, so it is data, when every argument is a literal word, every target is a plain variable name (no subscript, and none of `OPTIND`, `HISTCMD`, `RANDOM`, `SRANDOM`, `SECONDS`, `LINENO`, `BASHPID`), and the file neither redefines nor aliases `read`, `command` or `builtin`, nor uses `enable`, nor gives an integer attribute or a name reference (`-i` or `-n` with `declare`, `typeset`, `local`). Otherwise, and for a here-document given to `read`, the file is `indeterminate` (decision D25).

### Categories

Every covered file gets a `category`; uncovered, missing or unreadable files get `null`. The category
never relaxes the exit code: `clean` still means exit 0 and `violations` exit 1.

| Category | Formats | Accepted when |
|---|---|---|
| `code` | Python, JS/TS, shell, Rust, SQL | No finding |
| `parameters` | JSON, YAML | Every document is an object/mapping or an array/sequence, no text value spans several lines (block scalars `\|` and `>`, multi-line plain or quoted scalars, JSON strings containing a line break) except the Compose commands, workflow blocks and plain YAML texts described below, no comment, no interpreter line, no executable permission |
| `documentation` | Markdown | Proven non-executable, see below |

### Compose commands on several lines

In a YAML file whose name holds the word `compose` (`compose.yaml`, `docker-compose.gpu.yml`) and
whose single document has a `services` mapping, the consumer of three keys is known:
`services.*.entrypoint`, `services.*.command` and `services.*.healthcheck.test`. A block or plain
scalar written there on several lines is read as Compose reads it: `$$` becomes `$`, a string is
split into arguments, and `entrypoint` and `command` are joined.

| What the value holds | Result |
|---|---|
| Arguments read as data: a word without a blank (`serve`, `--port`, `page#top`, `'#ffaa00'`), or a JSON object or array. After an interpreter that is not the command word (`timeout 5 sh -c …`), a program holding `#` or `//` is not data | `clean` |
| The program given to `sh`, `bash`, `dash`, `python` or `node` (`-c`, `-e`), or the text of a `CMD-SHELL` health check | Analyzed in that language; findings are reported at their position in the YAML file |
| The same programs inside such a shell program, also after a redirection, in `$(…)`, in backquotes or on a continued line | Analyzed too |
| Inside a shell program, a text with a blank or a comment marker given to an interpreter that cannot be isolated: behind another command (`timeout 5 python3 -c '…'`, `su app -c '…'`), named by a variable (`$PY -c '…'`), or not covered (`psql -c '…'`, `perl -e '…'`) | `indeterminate` |
| A real YAML comment, before, after or on the header line of the value | `comment` finding, as everywhere |
| An unterminated quote, an invalid `$` interpolation, a program that does not parse | `invalid` |
| Any other argument that holds a blank, whatever program receives it (`timeout 5 sh -c "…"`, `ash -c "…"`, `awk '…'`, `--title "two words"`) | `indeterminate` |
| An argument that starts with `#` (except a color), `//`, `/*`, `*/` or `<!--` | `indeterminate`: Compose passes it to the program, it may be data or a note |
| An unquoted `;`, `&`, `\|`, `<`, `>`, parenthesis or backquote; a default value holding a blank, a quote or `#`; a Compose variable inside a Python or JavaScript program | `indeterminate` |

Everything else on several lines stays `indeterminate`: other keys (`environment`, `labels`,
`configs`), multi-line quoted scalars, a value or a service shared through an
anchor, `!reset` and `!override`, duplicate keys, a disabled health check, CRLF line ends.

### Workflow `run` blocks on several lines

A YAML file is read as a GitHub Actions workflow when its single document has an `on` key and a
`jobs` mapping. The file name is not used: the write hook does not keep the directory. A `run`
value written on several lines in `jobs.*.steps[]` is a program for the shell of that step.

| Shell of the step | Result |
|---|---|
| `shell: bash`, `sh` or `python`, on the step, else in the `defaults.run` of the job, else in that of the workflow | Analyzed in that language, at its position in the YAML file |
| A template that gives the file to `bash`, `sh`, `dash`, `python` or `node` (`bash -e {0}`) | Same |
| No `shell`, and `runs-on` names a Linux or macOS runner: a hosted label (`ubuntu-24.04`, `macos-latest`), or a list that holds `linux` or `macos` | Analyzed as shell: GitHub uses `bash -e {0}`, or `sh` when `bash` is missing |
| No `shell`, and any other runner: `windows-*`, `self-hosted` alone, an expression | `indeterminate`: the default is PowerShell on Windows. `shell: bash -e {0}` states the Linux and macOS default without changing it |
| `pwsh`, `powershell`, `cmd`, another program, an expression | `indeterminate` |

Programs nested in a shell block follow the same rules as in Compose. A `${{ … }}` expression stands
for a value inserted before the program runs. It is `indeterminate` when one of its string literals
is not a plain word, when `#` follows it directly, or when the program is Python or JavaScript run by
the step itself or given with `-c` or `-e`. In a here-document read by Python or JavaScript, it is read
as a name that starts with `$`: accepted inside a string, but `invalid` in Python elsewhere, even if the
inserted value would make the program valid. An expression that is not closed is `invalid`.

### Texts on several lines in other YAML files

In a YAML file that is neither a Compose file (by its name) nor a workflow, a text written on several lines is
accepted when nothing in it can be a comment or a text without effect in a covered language (decision D27). A web address is
the exception: it is read as data, although JavaScript reads `https://demo.test/a` as a label and a comment. All of these
must hold; otherwise the file is `indeterminate`:

- The text holds no `#`, `//`, `/*`, `--`, `(*`, `{-`, double quote, backquote, backslash, `$(`, `=(`, `<(`, `>(` or `esac`, and no
  apostrophe that opens a quoted text: one after a letter is accepted (`l'accord`), except after a Python prefix or an operator such as `not`. `http://` and `https://` followed by a domain
  name are accepted.
- No line starts with `;`, `%`, `!`, `=` or `rem`, and no `:` stands where a shell reads it as a command
  (at the start of a line, after `;`, `&`, `|`, `(`, `{`, a keyword, `exec`, `sudo` or another wrapper, an assignment or a redirection).
- No key above it names something that is run: `run`, `script`, `cmd`, `command`, `args`, `arguments`, `entrypoint`,
  `exec`, `shell`, `eval`, `program` or `hook`, alone or as a part of the key (`before_script`, `preCommands`).
- It has no anchor and no tag, and it is not itself a key.

Real YAML comments are reported as everywhere. There is nothing to declare, and no exemption by path or name.

A Markdown file is `documentation` and `clean` only when all of these hold:

- No raw HTML, inline or block, including HTML comments.
- No link or image whose destination scheme is other than `http`, `https` or `mailto`, after entity decoding (`javascript:`, `vbscript:`, `data:`, `file:` are refused).
- Every fenced block is either inert (no info string, `text`, `txt`, `plain`, `plaintext`, `console`, `output`, `log`) or written in a covered language (`python`/`py`, `javascript`/`js`/`mjs`/`cjs`/`jsx`, `typescript`/`ts`/`tsx`, `sh`/`bash`/`shell`, `yaml`/`yml`, `json`, `rust`/`rs`, `sql`). Covered blocks are analyzed as code or parameters. Their findings are reported at their position in the Markdown file, and an unparsable block makes the file `invalid`. Any other info string (`html`, `css`, `mermaid`, `markdown`, `diff`...) is `indeterminate`.
- A leading `---` front matter is analyzed as YAML parameters.
- The whole file is not also a valid Python or JavaScript program containing an acting statement: a call, import, declaration, assignment, control statement or tagged template call.
- No interpreter line (`#!`) and no executable permission bit.

Unlabeled fences, inert fences and indented code blocks are probed: such a block is refused when it
is also valid Python, JavaScript or shell containing a comment, or when the SQL or Rust lexer finds
a comment written as in code (`--`, `//` or `/*` followed by a blank or the end of the line).
Declaring the block's language makes it analyzed instead. Refusals are reported as
`indeterminate` (exit 3) with the first reason and line. Findings from embedded blocks are still
listed.

### Limits

What the gate cannot decide is either refused or listed here.

- Shell commands cannot be told apart from prose: a shell script saved as `.md` without a `#!` line or executable bit is accepted as documentation.
- A program given by another file, written to a file executed later, built by an unknown function, or stored in a shell variable is a literal: it goes to `inventory`, it is not analyzed.
- A here-document read by a command outside the lists above is `indeterminate`, whatever its body holds, including plain data such as a mail body.
- A `:` text stays in `inventory` when `$_` may still hold it where the file reads `$_`. A command that surely runs in between replaces `$_`, and the `:` text is reported; a command that may not run (after `||`, in a condition or a loop), a subshell, a pipeline or a background command does not replace it. A `$_` read inside `$(...)` or an expanding here-document cannot be tied to a command and makes the file `indeterminate`.
- `true` or another no-effect command with literal arguments, and a Rust literal statement wrapped in parentheses or blocks, are not reported as `inert-string`; their texts stay in `inventory`.
- A Rust literal placed directly between the brackets of a macro invocation (`lines! { "…"; }`) is macro input and stays in `inventory`. A string statement inside a group nested in a macro invocation (`say! { { "…"; } }`, `wrap! { fn main() { "…"; } }`) makes the file `indeterminate`: the macro may consume the group or emit it as code.
- A single-line string value in parameters may be executed by its consumer, for example `run: python -c "..."` in a workflow; it goes to `inventory`. Multi-line values are refused, except the workflow blocks and the Compose commands described above.
- In a Compose command, a sentence written without quotes (`serve demo this explains the choice`) is a list of plain words: Compose passes each word to the program, and the result is `clean`. An entry point set by the image, by `extends`, by a merge key or by another file is not read. `CMD-SHELL` is read as `sh`, although an image can declare another shell.
- Inside a Compose shell program, a quoted text given to a command that is not an interpreter (`awk '…'`, `jq '…'`, `demo '…'`) goes to `inventory`, as in a `.sh` file. This includes commands that run it later, such as `eval`, `trap` or `ssh`, and a command whose name and option are both held in variables.
- In unlabeled Markdown blocks, a SQL or Rust comment without a blank after `--`, `//` or `/*` is not probed, and a block the SQL or Rust lexer cannot read (for example prose with an apostrophe) is not probed by that lexer.
- In a shell program written in a Compose file, a program assembled from an array (`python3 "${a[@]}"`), from the positional parameters (`set -- -c '…'; python3 "$@"`), by `eval` or through a function is not followed, and neither is a text given to a script (`python3 app.py -c '…'`): it goes to `inventory`.
- Rust and SQL code that is lexically valid with balanced delimiters but grammatically wrong can be `clean`.
- A string built at run time from values the analyzer cannot compute (variables, calls other than `str.join` of literals) is not folded: `setattr(f, name, text)` with a computed `name` is not a finding.
- The permission check reads the file that is analyzed: a caller that copies a write to a temporary file must give the copy the captured mode.

## Write hook

Disabled unless the session environment sets:

```bash
export SHIPGUARD_WRITE_GATE=1
```

It never deletes, reverts, rewrites or edits a file. Its answers use the native hook protocol
documented for [Claude Code](https://code.claude.com/docs/en/hooks) and
[Codex](https://developers.openai.com/codex/hooks):

| Moment | Tools | Gate result | Answer |
|---|---|---|---|
| Before the write (`PreToolUse`) | `Write`, `Edit`, `MultiEdit`, `apply_patch` | a finding in the whole resulting file, whatever its status, or 2 (check cannot run) | Refused: `hookSpecificOutput.permissionDecision: "deny"` with the report as `permissionDecisionReason`. Nothing is written |
| Before the write | same | 3 without any finding (uncovered, indeterminate, rule fingerprint mismatch) | Allowed, report as `additionalContext` |
| Before the write | same, content not computable (edit text not found, patch hunk not unique, `NotebookEdit`) | none | Allowed, `additionalContext` says the write is checked after it |
| After the write (`PostToolUse`) | every write tool, shell tools | a finding, or 2 | Explicit failure: top-level `decision: "block"` with the report as `reason`. The write already happened and is kept |
| After the write | same | 3 without any finding, or coverage unknown | `additionalContext` |
| After a failed shell command (`PostToolUseFailure`) | shell tools | non-zero | `additionalContext`, the only answer this event accepts |
| Any | any | 0 | Silent |

The content checked before the write is computed from the tool input: `Write` content, `Edit` and
`MultiEdit` replacements applied in order to the current file (an `Edit` with an empty
`old_string` on a missing file creates it with `new_string`), `apply_patch` added files and
hunks applied to the current files. The whole resulting file is checked, not only the edited
text: an edit that leaves any comment in the file is refused, even if it removes another one.
A file that still holds comments is made conforming by one write of the whole file without
them, keeping its code and data. It is written to a private temporary copy with the target's
name and mode, checked, then removed. Shell commands cannot be checked before they run: their
writes are checked only after the command. `NotebookEdit` is checked only after the write.

A file with a certain finding and an indeterminate part is refused: the finding counts. A file
that is only indeterminate (for example an HTML comment in Markdown, which is raw HTML) or a rule
fingerprint that differs from `SHIPGUARD_RULE_SHA256` gives exit 3 and advice only.

What the engines do with these answers, according to their documentation: a `deny` prevents the
tool call in both engines; after the write, Claude Code shows the `reason` next to the tool result
and Codex replaces the tool result with it; neither engine undoes the write. Codex runs plugin
hooks only after they are reviewed and trusted in `/hooks`, and again after each change. Neither
engine covers every path: writes by MCP tools, by subprocesses started in the background, or by
hosts where hooks are disabled are not checked. The commit or merge check of the caller remains
the boundary that refuses non-conforming files.

The checks after the write run the gate on the whole of every written file.

| Tool | Files checked |
|---|---|
| `Write`, `Edit`, `MultiEdit`, `NotebookEdit` | The declared `file_path`, `notebook_path` or `path`, relative to the session `cwd` |
| `apply_patch` | Files added, updated or moved to, in patch order; a file deleted then added again is checked |
| Shell tools | Every file under the Git work tree, or under the session directory outside Git, whose change time (`ctime`) is newer than the `PreToolUse` snapshot, nested repositories included and `.git` skipped except `.git/hooks`; and every file of each commit created during the command, as committed |

The `PreToolUse` snapshot of a shell command holds only the start time, the work tree and the
commits already known. The recorded work tree is walked even if the command changed directory. It runs no `git status` and writes nothing in the repository. It is a temporary file keyed
by session and tool-use id, removed after use; snapshots older than a day are removed. The change
time cannot be set back without changing the system clock, so a copy that keeps an old modification time is still seen.

Reported as coverage unknown (exit 3), not silently skipped:

- every shell command that wrote files: only the final and committed versions are checked, intermediate versions are not observed;
- every shell command that added, removed or renamed an entry in a walked directory: a file written then removed or moved out during the command is not checked;
- a shell command run in the background (`run_in_background`), whose later writes come after the event;
- files ignored by Git that the command wrote (count and examples);
- a shell command without a snapshot;
- more than 200,000 entries under the walked directory, more than 400 written files, or more than 50 new commits.

Limits: files written only outside the walked directory (for example `/tmp` or a parent directory),
writes by MCP tools, and intermediate versions that were overwritten before the command ended without being
committed are not observed; the last case is announced as coverage unknown. Commits are found through the reflog with a committer time not older
than the command: a commit with a forged committer date or created without updating any ref is not
checked. A complete write journal belongs to the caller.

