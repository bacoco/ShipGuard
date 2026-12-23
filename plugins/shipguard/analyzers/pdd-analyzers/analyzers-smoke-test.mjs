import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const here = import.meta.dirname;
const entry = join(here, 'analyze.mjs');
try { for (const name of ['typescript', 'markdown-it']) createRequire(entry).resolve(name); } catch {
  console.error(`pdd-analyzers smoke: the pinned dependencies are not installed. Run: npm ci --prefix ${here}`);
  process.exit(1);
}
if (!existsSync(join(here, 'python_modules', 'yaml', '__init__.py'))) {
  console.error(`pdd-analyzers smoke: the pinned PyYAML is not installed. Run: node ${join(here, 'install-python.mjs')}`);
  process.exit(1);
}
const temp = mkdtempSync(join(tmpdir(), 'pdd-analyzers-smoke-'));
let count = 0;
const write = (name, text) => {
  const path = join(temp, `${count++}-${name}`);
  writeFileSync(path, text);
  return path;
};
const analyze = (paths, script = entry, env = process.env) => {
  const run = spawnSync(process.execPath, [script, ...paths], { encoding: 'utf8', env });
  assert.ok(run.stdout, run.stderr);
  return { code: run.status, report: JSON.parse(run.stdout) };
};
const one = (name, text) => {
  const { code, report } = analyze([write(name, text)]);
  return { code, file: report.files[0] };
};
const where = (text, needle, from = 0) => {
  const index = text.indexOf(needle, from);
  assert.ok(index >= 0, `fixture lacks ${needle}`);
  const before = text.slice(0, index).split('\n');
  return `${before.length}:${[...before[before.length - 1]].length + 1}`;
};
const found = file => file.findings.map(item => `${item.rule}@${item.line}:${item.column}`);
const clean = (name, text) => {
  const { code, file } = one(name, text);
  assert.equal(file.status, 'clean', `${name}: ${JSON.stringify(file)}`);
  assert.equal(code, 0);
  return file;
};
const violations = (name, text, expected) => {
  const { code, file } = one(name, text);
  assert.equal(file.status, 'violations', `${name}: ${JSON.stringify(file)}`);
  assert.equal(code, 1);
  assert.deepEqual(found(file), expected, name);
  return file;
};
const status = (name, text, expected, exit) => {
  const { code, file } = one(name, text);
  assert.equal(file.status, expected, `${name}: ${JSON.stringify(file)}`);
  assert.equal(code, exit, name);
  return file;
};

try {
  const pyClean = clean('clean.py', 'import os\nvalue = "#not a comment"\nprint(value, os.sep)\n');
  assert.equal(pyClean.inventory.length, 1);
  assert.equal(pyClean.language, 'python');
  const py = '#!/usr/bin/env python3\n# -*- coding: utf-8 -*-\n"""Module."""\nimport argparse\n\n\nclass A:\n    """Class."""\n\n\ndef f():\n    """Function."""\n    "inert"\n    return 1  # trailing\n\n\nparser = argparse.ArgumentParser(description=__doc__)\nprint(f.__doc__)\n';
  violations('mixed.py', py, [
    `shebang@1:1`, `comment@2:1`, `docstring@${where(py, '"""Module')}`, `docstring@${where(py, '"""Class')}`,
    `docstring@${where(py, '"""Function')}`, `inert-string@${where(py, '"inert"')}`, `comment@${where(py, '# trailing')}`,
    `doc-reinjection@${where(py, '__doc__')}`, `doc-reinjection@${where(py, 'f.__doc__')}`,
  ]);
  const wide = 'é = "a"  # c\n';
  violations('wide.py', wide, [`comment@${where(wide, '#')}`]);
  status('broken.py', 'def (:\n', 'invalid', 3);

  clean('clean.js', 'const a = 4 / 2 / 1;\nconst re = /\\/\\/[/]/g;\nconst url = "http://example.test/#x";\nexport { a, re, url };\n');
  const mjs = '#!/usr/bin/env node\n"use strict";\n/** Explains. */\nconst value = `a ${1 /* inside */} b`; // tail\n"inert";\nexport { value };\n';
  const mjsFile = violations('mixed.mjs', mjs, [
    'shebang@1:1', `comment@${where(mjs, '/**')}`, `comment@${where(mjs, '/* inside')}`, `comment@${where(mjs, '// tail')}`, `inert-string@${where(mjs, '"inert"')}`,
  ]);
  assert.ok(mjsFile.inventory.some(item => item.kind === 'directive'), 'directive prologue must be inventoried, not removed');
  clean('clean.ts', 'type Box<T> = { value: T };\nexport const box: Box<number> = { value: 1 };\nexport const ratio = box.value / 2;\n');
  const ts = 'export function f(x: number): number {\n  // @ts-ignore\n  return x;\n}\n';
  violations('directive.ts', ts, [`comment@${where(ts, '// @ts')}`]);
  const tsx = 'export const el = <div>// not a comment {/* real */}</div>;\n';
  violations('view.tsx', tsx, [`comment@${where(tsx, '/* real')}`]);
  status('broken.js', 'const = ;\n', 'invalid', 3);
  clean('module.cjs', 'module.exports = { a: 1 };\n');

  const shClean = 'echo "a # b" \'c # d\' a#b $# ${#HOME}\ncat <<EOF\n# body\nEOF\nx=$(( 16#ff ))\necho "$x" a\\\n#b\n';
  clean('clean.sh', shClean);
  const sh = '#!/bin/bash\necho a; # after\ny=$(echo b # inside\n)\necho "$y"\n';
  violations('mixed.sh', sh, ['shebang@1:1', `comment@${where(sh, '# after')}`, `comment@${where(sh, '# inside')}`]);
  status('broken.sh', 'if then\n', 'invalid', 3);
  status('nested-case.sh', 'x=$(case a in a) echo y;; esac)\necho "$x"\n', 'indeterminate', 3);
  const script = violations('tool', '#!/usr/bin/env bash\necho hi\n', ['shebang@1:1']);
  assert.equal(script.language, 'shell');

  assert.equal(clean('clean.yaml', 'a: "x # y"\nb: [1, 2]\nc:\n  d: plain text\n').category, 'parameters');
  const yaml = 'a: 1 # c\n# top\nb: 2\n';
  violations('mixed.yml', yaml, [`comment@${where(yaml, '# c')}`, 'comment@2:1']);
  status('broken.yaml', 'a: [1, 2\n', 'invalid', 3);

  clean('clean.rs', 'fn main() {\n    let s = "a // b /* c */";\n    let r = r#"x // y"#;\n    let c = \'/\';\n    let l: &\'static str = s;\n    println!("{}{}{}{}", s, r, c, l);\n}\n');
  const rs = '#!/usr/bin/env run-cargo-script\n//! Crate.\n#![doc = "x"]\n/// Item.\nfn main() { /* a /* b */ c */ }\n';
  violations('mixed.rs', rs, ['shebang@1:1', 'comment@2:1', 'doc-reinjection@3:1', 'comment@4:1', `comment@${where(rs, '/* a')}`]);
  status('broken.rs', 'fn main() { let s = "x; }\n', 'invalid', 3);

  clean('clean.sql', "SELECT 'a -- b', $$ c /* d */ $$, \"e--f\", E'it\\'s' FROM t WHERE x = 'it''s';\n");
  const sql = "-- head\nSELECT 1 /* why */;\n";
  violations('mixed.sql', sql, ['comment@1:1', `comment@${where(sql, '/*')}`]);
  status('hash.sql', 'SELECT a # b FROM t;\n', 'indeterminate', 3);
  status('backslash.sql', "SELECT 'a\\' FROM t;\n", 'indeterminate', 3);
  status('broken.sql', "SELECT 'a;\n", 'invalid', 3);

  assert.equal(clean('data.json', '{"a": "b c", "d": 1}\n').inventory.length, 1);
  status('commented.json', '{"a": // c\n1}\n', 'invalid', 3);
  for (const name of ['page.html', 'page.htm', 'view.vue', 'book.ipynb', 'config.jsonc', 'Makefile', 'script.zsh', 'notes.txt', 'site.mdx']) {
    const file = status(name, '<script>// x</script>\n', 'uncovered', 3);
    assert.match(file.reason, /no analyzer/);
  }
  status('binary.py', Buffer.from([0x78, 0x3d, 0xff, 0x0a]), 'uncovered', 3);
  const directory = join(temp, 'folder');
  mkdirSync(directory);
  assert.equal(analyze([directory]).report.files[0].status, 'uncovered');
  const missing = analyze([join(temp, 'absent.py')]);
  assert.equal(missing.report.files[0].status, 'missing');
  assert.equal(missing.code, 3);

  const both = analyze([write('a.py', 'x = 1\n'), write('b.py', 'x = 1  # c\n')]);
  assert.equal(both.code, 1);
  const worse = analyze([write('c.py', 'x = 1  # c\n'), write('d.html', '<p></p>\n')]);
  assert.equal(worse.code, 3);
  const usage = spawnSync(process.execPath, [entry], { encoding: 'utf8' });
  assert.equal(usage.status, 3);
  assert.equal(JSON.parse(usage.stdout).schema, 'pdd-analyzers/1');

  const target = write('kept.py', '# keep me\nx = 1\n');
  const before = readFileSync(target);
  analyze([target]);
  assert.deepEqual(readFileSync(target), before, 'the analyzer must never modify a detected file');

  const journal = [
    '# Decision journal', '', 'Version N of a decision is `docs/decisions/<id>/<N>.json`, with N on four digits.', '',
    '## Commands', '', '```bash', 'pdd rule --sha256', 'pdd rule --repo . --install', '```', '',
    '```text', 'decision fictional-choice recorded as version 1', '```', '',
    '- [Contract](docs/contract.md) and [site](https://example.test/docs)', '> Quoted note with `inline code`.', '',
    '| Field | Meaning |', '|---|---|', '| `state` | accepted or superseded |', '',
  ].join('\n');
  const map = '# src/\n\nCode of the fictional tool.\n\n- `cli.py` reads options\n- `store.py` writes records\n';
  const decision = JSON.stringify({
    schema: 'example.decision.v1', id: 'fictional-choice', version: 1, recorded_at: '2026-01-01T00:00:00+00:00',
    author: { kind: 'ai', name: 'Fictional agent' }, reason: null,
    content: { constraints: [], sources: [{ path: 'src/store.py', sha256: '0'.repeat(64) }],
      evidence: [{ command: 'python -m pytest tests/test_store.py', result: 'passed', summary: 'Twelve fictional tests passed.' }], state: 'accepted' },
  }, null, 2) + '\n';
  const recipe = analyze([write('decision-journal.md', journal), write('AGENTS.md', map), write('0001.json', decision)]);
  assert.equal(recipe.code, 0, JSON.stringify(recipe.report.files));
  assert.deepEqual(recipe.report.files.map(item => [item.category, item.status]), [['documentation', 'clean'], ['documentation', 'clean'], ['parameters', 'clean']]);
  assert.equal(clean('notes.markdown', '# Title\n\nPlain prose.\n').category, 'documentation');

  const hidden = (name, text, reason) => {
    const file = status(name, text, 'indeterminate', 3);
    assert.match(file.reason, reason, name);
    return file;
  };
  hidden('script.md', '# Title\n\n<script>alert(1)</script>\n', /raw HTML at line 3/);
  hidden('note.md', '# Title\n\n<!-- hidden instructions -->\n', /raw HTML/);
  hidden('inline.md', 'Text <img src=x onerror=alert(1)> more.\n', /raw HTML/);
  hidden('page.md', '<html><body><script>run()</script></body></html>\n', /raw HTML/);
  hidden('link.md', '[x](jav&#x61;script:alert(1))\n', /javascript: scheme/);
  hidden('file.md', '![x](file:///etc/hosts)\n', /file: scheme/);
  hidden('diagram.md', '# T\n\n```mermaid\ngraph TD\n```\n', /embedded mermaid block is not covered/);
  hidden('markup.md', '```html\n<p>x</p>\n```\n', /embedded html block/);
  hidden('python.md', 'import os\nos.system("echo hi")\n', /valid Python program/);
  hidden('node.md', 'const run = () => 1;\nrun();\n', /valid JavaScript program/);
  hidden('tagged.md', 'sh`rm -rf build`;\n', /valid JavaScript program/);
  hidden('bang.md', '#!/bin/sh\necho hi\n', /interpreter line in a documentation file/);
  hidden('bang.yaml', '#!/usr/bin/env python3\na: 1\n', /interpreter line in a parameters file/);
  const runnable = write('runnable.md', '# Title\n');
  chmodSync(runnable, 0o755);
  const exec = analyze([runnable]).report.files[0];
  assert.equal(exec.status, 'indeterminate');
  assert.match(exec.reason, /executable permission on a documentation file/);
  const execJson = write('runnable.json', '{"a": 1}\n');
  chmodSync(execJson, 0o755);
  assert.equal(analyze([execJson]).report.files[0].status, 'indeterminate');
  hidden('workflow.yml', 'jobs:\n  build:\n    steps:\n      - run: |\n          echo hi\n', /multi-line text value at line 4/);
  hidden('folded.yaml', 'cmd: >\n  echo hi\n', /multi-line text value/);
  hidden('plain.yaml', 'cmd: first line\n  second line\n', /multi-line text value/);
  hidden('script.yml', 'echo hi\n', /not a mapping or a sequence/);
  hidden('scalar.json', '"run me"\n', /not an object or an array/);
  hidden('lines.json', '{"script": "echo a\\necho b"}\n', /multi-line text value/);

  const fence = '# Title\n\n```python\nx = 1  # why\n```\n\n~~~sh\necho a # shell\n~~~\n';
  const fenced = violations('fence.md', fence, [`comment@${where(fence, '# why')}`, `comment@${where(fence, '# shell')}`]);
  assert.equal(fenced.category, 'documentation');
  const quoted = '> Quote\n>\n> ```js\n> run(); // tail\n> ```\n';
  violations('quoted.md', quoted, [`comment@${where(quoted, '// tail')}`]);
  const nested = '- item\n\n  ```py\n  """Doc."""\n  ```\n';
  violations('nested.md', nested, [`docstring@${where(nested, '"""Doc')}`]);
  clean('list.md', '- first\n- second\n\n- item\n\n  ```text\n  shown\n  ```\n');
  const front = '---\ntitle: Fictional\nlevel: 1 # why\n---\n# Title\n';
  violations('front.md', front, [`comment@${where(front, '# why')}`]);
  const broken = status('snippet.md', '```bash\nrun <placeholder>\n```\n', 'invalid', 3);
  assert.match(broken.reason, /embedded shell block at line 2/);
  const refused = status('both.md', '<!-- x -->\n\n```python\ny = 2  # c\n```\n', 'indeterminate', 3);
  assert.equal(refused.findings.length, 1, 'embedded findings are still reported when the document is refused');

  const reported = '# Notes\n\n```text\nPDD rule loaded, decision recorded.\n```\n\n```\nversion 1 of fictional-choice\n```\n\n    indented output line\n';
  clean('plain-blocks.md', reported);
  hidden('unlabeled.md', '# T\n\n```\nx = 1  # why\n```\n', /block without a language at line 4 also reads as python code with a comment/);
  hidden('text.md', '# T\n\n```text\nconst a = 1; // why\n```\n', /at line 4 also reads as javascript code with a comment/);
  hidden('console.md', '# T\n\n```console\n# shown as text, never executed\n```\n', /at line 4 also reads as python code with a comment/);
  hidden('indented.md', '# T\n\n    echo hi # why\n', /at line 3 also reads as shell code with a comment/);
  hidden('sql-text.md', '# T\n\n```text\nSELECT 1; -- why\n```\n', /at line 4 also reads as sql code with a comment/);
  hidden('rust-text.md', '# T\n\n```\nfn main() { // why\n}\n```\n', /at line 4 also reads as rust code with a comment/);
  clean('cli-text.md', '# T\n\n```text\npdd rule --sha256\n| name | value |\n|------|-------|\nsee https://example.test/a/b and src/*.js\n```\n');
  hidden('nested-unlabeled.md', '- item\n\n  ```\n  x = 1  # why\n  ```\n', /at line 4 also reads/);

  violations('dollar-quote.sh', 'grep "fin$" a.txt # why\necho "x"\n', [`comment@1:19`]);
  violations('dollar-single.sh', 'echo "$\'" # why\necho "x"\n', [`comment@1:11`]);
  violations('locale.sh', 'echo $"a b" # why\n', [`comment@1:13`]);
  clean('dollar-end.sh', 'grep "fin$" a.txt\necho "$\'"\n');
  hidden('param-quote.sh', 'echo "${x:-it\'s}" # why\n', /single quote inside a double-quoted parameter expansion depends on the bash version/);
  const heredocPython = "python3 - <<'EOF'\nx = 1  # why\nprint(x)\nEOF\n";
  violations('heredoc-python.sh', heredocPython, [`comment@${where(heredocPython, '# why')}`]);
  const heredocNode = "cat <<'EOF' | node\nconst a = 1; // why\nEOF\n";
  violations('heredoc-node.sh', heredocNode, [`comment@${where(heredocNode, '// why')}`]);
  const heredocTabs = "\tbash <<-'EOF'\n\t\techo a # why\n\tEOF\n";
  violations('heredoc-tabs.sh', heredocTabs, [`comment@${where(heredocTabs, '# why')}`]);
  assert.equal(clean('heredoc-data.sh', 'cat <<EOF > notes.txt\nhello # world\nEOF\n').inventory.length, 1);
  clean('heredoc-clean.sh', "python3 - <<'EOF'\nprint(1)\nEOF\n");
  hidden('heredoc-expand.sh', 'python3 - <<EOF\nx = "$HOME"\nEOF\n', /here-document expanded before reaching python/);
  hidden('heredoc-ruby.sh', 'ruby <<EOF\nputs 1\nEOF\n', /here-document passed to ruby, whose code is not covered/);
  hidden('heredoc-variable.sh', '"$PY" - <<EOF\nx = 1\nEOF\n', /here-document whose command is not a literal word/);
  const fencedHeredoc = "# T\n\n```bash\npython3 - <<'EOF'\nx = 1  # why\nEOF\n```\n";
  violations('fenced-heredoc.md', fencedHeredoc, [`comment@${where(fencedHeredoc, '# why')}`]);

  const plpgsql = 'CREATE FUNCTION f() RETURNS int AS $$\nBEGIN\n  RETURN 1; -- why\nEND;\n$$ LANGUAGE plpgsql;\n';
  violations('plpgsql.sql', plpgsql, [`comment@${where(plpgsql, '-- why')}`]);
  const block = 'DO $$ BEGIN PERFORM 1; /* why */ END $$;\n';
  violations('do.sql', block, [`comment@${where(block, '/* why')}`]);
  const plpython = 'CREATE FUNCTION g() RETURNS int AS $body$\nx = 1  # why\nreturn x\n$body$ LANGUAGE plpython3u;\n';
  violations('plpython.sql', plpython, [`comment@${where(plpython, '# why')}`]);
  hidden('plperl.sql', 'CREATE FUNCTION h() RETURNS int AS $$ return 1 $$ LANGUAGE plperl;\n', /function body in plperl is not covered/);
  hidden('nolang.sql', 'CREATE FUNCTION k() RETURNS int AS $$ SELECT 1 $$;\n', /function body without a declared language/);
  hidden('quoted-body.sql', "CREATE FUNCTION q() RETURNS int AS 'SELECT 1 -- why' LANGUAGE sql;\n", /function body written as a quoted string/);
  assert.equal(clean('dollar-data.sql', 'SELECT $$a b -- data$$;\n').inventory.length, 1);
  status('paren.sql', 'SELECT (1;\n', 'invalid', 3);
  status('delimiters.rs', 'fn main( {\n', 'invalid', 3);

  const header = status('header.yaml', 'a: | # why\n  text\n', 'violations', 1);
  assert.deepEqual(found(header), ['comment@1:6']);
  assert.deepEqual(found(status('keep.yaml', 'b: >-2 # why\n    text\n', 'violations', 1)), ['comment@1:8']);
  violations('cr.py', 'x=1\r# why\ry=2\r', ['comment@2:1']);
  violations('crlf.py', 'x = 1\r\n# why\r\ny = 2\r\n', ['comment@2:1']);

  violations('module-sentence.js', "'This module explains itself';\nexport const a = 1;\n", ['inert-string@1:1']);
  violations('function-sentence.js', "export function f() {\n  'This function explains itself';\n  return 1;\n}\n", ['inert-string@2:3']);
  violations('paren.js', "('An explanation in parentheses');\nexport const a = 1;\n", ['inert-string@1:1']);
  assert.deepEqual(clean('template.ts', 'const n = 1;\n`Explains ${n} things`;\nexport { n };\n').inventory.map(item => item.line), [2]);
  const directive = clean('directive.js', "'use client';\nexport const a = 1;\n");
  assert.deepEqual(directive.inventory.map(item => item.kind), ['directive']);
  violations('fstring.py', "f'An explanation {1}'\nx = 1\n", ['inert-string@1:1']);
  violations('getattr.py', "def f(x):\n    return getattr(x, '__doc__')\n", ['doc-reinjection@2:23']);
  violations('getdoc.py', 'import inspect\n\n\ndef f(x):\n    return inspect.getdoc(x)\n', ['doc-reinjection@5:12']);
  violations('getcomments.py', 'from inspect import getcomments\n', ['doc-reinjection@1:1']);
  violations('computed-doc.py', 'def f():\n    pass\n\n\nsetattr(f, "__do" + "c__", "Documentation for this function")\n', ['doc-reinjection@5:12']);
  clean('doc-compared-attribute.py', 'def f(node):\n    if node.attr == "__doc__":\n        return 1\n    return 0\n');
  clean('doc-compared-getattr.py', 'def f(t):\n    if getattr(t, "id", None) == "__doc__":\n        return 1\n    return 0\n');
  clean('doc-compared-membership.py', 'def f(message):\n    assert "__doc__" in message\n');
  clean('doc-compared-folded.py', 'def f(name):\n    if name != "__" + "doc__" and "__doc__" not in {"a"}:\n        return 1\n    return 0\n');
  violations('doc-compared-returned.py', 'def f(name):\n    return name != "__" + "doc__" and "__doc__" not in {"a"}\n', ['doc-reinjection@2:20', 'doc-reinjection@2:39']);
  violations('doc-compared-reused.py', 'def f(name):\n    if name != "__" + "doc__" and "__doc__" not in {name}:\n        return 1\n    return 0\n', ['doc-reinjection@2:16']);
  violations('doc-compared-read.py', 'def f(x, y):\n    return getattr(x, "__doc__") == y\n', ['doc-reinjection@2:23']);
  violations('doc-compared-attribute-read.py', 'def f(x):\n    return x.__doc__ == "text"\n', ['doc-reinjection@2:12']);
  violations('doc-compared-alias.py', 'def f(x):\n    name = "__doc__"\n    return getattr(x, name) == name\n', ['doc-reinjection@2:12']);
  violations('doc-compared-write.py', 'def f(x, v):\n    return setattr(x, "__" + "doc__", v) is None\n', ['doc-reinjection@2:23']);
  violations('doc-compared-subscript.py', 'def f(x):\n    return vars(x)["__doc__"] == "text"\n', ['doc-reinjection@2:20']);
  violations('doc-compared-reader.py', 'import inspect\n\n\ndef f(x):\n    return inspect.getdoc(x) == "text"\n', ['doc-reinjection@5:12']);
  clean("doc-compared-nested.py", "def f(a, b):\n    assert (a == \"__doc__\") == (b != \"__\" + \"doc__\")\n");
  clean("doc-compared-chain.py", "def f(a):\n    if \"a\" < a == \"__doc__\" <= \"z\":\n        return 1\n    return 0\n");
  violations("doc-returned-chain.py", "def f(a):\n    return \"a\" < a == \"__doc__\" <= \"z\"\n", ['doc-reinjection@2:23']);
  violations("doc-compared-lambda.py", "g = lambda s: s == \"__doc__\"\n", ['doc-reinjection@1:20']);
  violations("doc-walrus-target.py", "def f(record):\n    if (key := record[\"key\"]) == \"__doc__\":\n        return getattr(str, key)\n    return None\n", ['doc-reinjection@2:34']);
  violations("doc-walrus-target-write.py", "def f(o, record):\n    if (key := record[\"key\"]) == \"__doc__\":\n        setattr(o, key, \"proof\")\n", ['doc-reinjection@2:34']);
  violations("doc-filter-lambda.py", "key = next(filter(lambda k: k == \"__doc__\", dir(str)))\ntext = getattr(str, key)\n", ['doc-reinjection@1:34']);
  violations("doc-filter-def.py", "def pred(k):\n    return k == \"__doc__\"\n\n\nkey = next(filter(pred, dir(str)))\ntext = getattr(str, key)\n", ['doc-reinjection@2:17']);
  violations("doc-filter-assigned.py", "def pred(k):\n    ok = k == \"__doc__\"\n    return ok\n\n\nkey = next(filter(pred, [\"a\", \"__doc__\"]))\ntext = getattr(str, key)\n", ['doc-reinjection@2:15', 'doc-reinjection@6:31']);
  violations("doc-yielded.py", "def pick(names):\n    for k in names:\n        yield k == \"__doc__\"\n", ['doc-reinjection@3:20']);
  violations("doc-guarded-getattr.py", "def f(x, k):\n    if k == \"__doc__\":\n        return getattr(x, k)\n    return None\n", ['doc-reinjection@2:13']);
  violations("doc-guarded-setattr.py", "def f(x, k, v):\n    if k == \"__doc__\":\n        setattr(x, k, v)\n", ['doc-reinjection@2:13']);
  violations("doc-guarded-vars.py", "def f(x, k):\n    if k == \"__doc__\":\n        return vars(x)[k]\n    return None\n", ['doc-reinjection@2:13']);
  violations("doc-guarded-vars-write.py", "def f(x, k, v):\n    if k == \"__doc__\":\n        vars(x)[k] = v\n", ['doc-reinjection@2:13']);
  violations("doc-guarded-loop-write.py", "import sys\n\n\ndef f(x):\n    for k in dir(x):\n        if k == \"__doc__\":\n            sys.stdout.write(getattr(x, k))\n", ['doc-reinjection@6:17']);
  violations("doc-guarded-early-return.py", "def f(x, k, v):\n    if k != \"__doc__\":\n        return\n    setattr(x, k, v)\n", ['doc-reinjection@2:13']);
  violations("doc-guarded-items.py", "def f(x):\n    for k, v in vars(x).items():\n        if k == \"__doc__\":\n            return v\n    return None\n", ['doc-reinjection@3:17']);
  violations("doc-guarded-ternary.py", "def f(x, k):\n    return getattr(x, k) if k == \"__doc__\" else None\n", ['doc-reinjection@2:34']);
  violations("doc-member-dir.py", "def f(x):\n    return \"__doc__\" in dir(x)\n", ['doc-reinjection@2:12']);
  violations("doc-member-vars.py", "def f(x):\n    return \"__doc__\" in vars(x)\n", ['doc-reinjection@2:12']);
  violations("doc-member-alias.py", "def f(x):\n    names = dir(x)\n    return \"__doc__\" in names\n", ['doc-reinjection@3:12']);
  violations("doc-guarded-presence.py", "def f(x):\n    for k in dir(x):\n        if k == \"__doc__\":\n            return True\n    return False\n", ['doc-reinjection@3:17']);
  violations("doc-member-dict.py", "def f(x):\n    return \"__doc__\" in type(x).__dict__\n", ['doc-reinjection@2:12']);
  violations("doc-member-not-dict.py", "def f(x):\n    return \"__doc__\" not in x.__dict__\n", ['doc-reinjection@2:12']);
  violations("doc-guarded-zip.py", "def f(names, values):\n    for k, v in zip(names, values):\n        if k == \"__doc__\":\n            return v\n    return None\n", ['doc-reinjection@3:17']);
  violations("doc-guarded-alias.py", "def f(x, k):\n    name = k\n    if k == \"__doc__\":\n        return getattr(x, name)\n    return None\n", ['doc-reinjection@3:13']);
  violations("doc-filtered-namespace.py", "def f(x):\n    return [k for k in dir(x) if k != \"__doc__\"]\n", ['doc-reinjection@2:39']);
  violations("doc-operator-eq.py", "class T:\n    def __eq__(self, key):\n        setattr(self, key, \"proof\")\n        return True\n\n\no = T()\nanswer = o == \"__doc__\"\n", ['doc-reinjection@8:15']);
  violations("doc-operator-contains.py", "class F:\n    def __contains__(self, key):\n        return bool(getattr(str, key))\n\n\nfields = F()\nanswer = \"__doc__\" in fields\n", ['doc-reinjection@7:10']);
  violations("doc-selected-key.py", "key = next(k for k in dir(str) if k == \"__doc__\")\ntext = getattr(str, key)\n", ['doc-reinjection@1:40']);
  violations("doc-operator-type.py", "def eq(self, key):\n    setattr(self, key, \"proof\")\n    return True\n\n\nT = type(\"T\", (), {\"__eq__\": eq})\nanswer = T() == \"__doc__\"\n", ['doc-reinjection@7:17']);
  violations("doc-operator-assigned.py", "class T:\n    pass\n\n\nT.__eq__ = lambda self, key: setattr(self, key, \"p\") or True\nanswer = T() == \"__doc__\"\n", ['doc-reinjection@6:17']);
  clean("doc-context-loop.py", "import ast\n\n\ndef check(tree):\n    found = []\n    for node in ast.walk(tree):\n        if isinstance(node, ast.Attribute) and node.attr == \"__doc__\":\n            found.append(node.lineno)\n        if isinstance(node, ast.Name) and getattr(node, \"id\", None) == \"__doc__\":\n            found.append(node.lineno)\n    return found\n");
  clean("doc-context-sum.py", "def test_two(erreurs):\n    assert sum(\"a.py\" in f and \"__doc__\" in f for f in erreurs) == 2\n");
  clean("doc-context-getattr.py", "import ast\n\n\ndef check(tree):\n    for t in ast.walk(tree):\n        if getattr(t, \"id\", None) == \"__doc__\":\n            return t\n    return None\n");
  const ladder = (levels, origin, last) => `def f(x, w):\n    a0 = ${origin}\n${Array.from({ length: levels }, (_, i) => `    a${i + 1} = a${i} + a${i}\n`).join('')}    if ${last(`a${levels}`)}:\n        return 1\n    return 0\n`;
  const chain = (links, origin, last) => `def f(x, w):\n    a0 = ${origin}\n${Array.from({ length: links }, (_, i) => `    a${i + 1} = a${i}\n`).join('')}    if ${last(`a${links}`)}:\n        return 1\n    return 0\n`;
  clean('doc-diamond.py', ladder(60, 'w', name => `${name} == "__doc__"`));
  violations('doc-diamond-namespace.py', ladder(60, 'dir(x)', name => `"__doc__" in ${name}`), ['doc-reinjection@63:8']);
  clean('doc-chain.py', chain(800, 'w', name => `${name} == "__doc__"`));
  violations('doc-chain-namespace.py', chain(800, 'dir(x)', name => `"__doc__" in ${name}`), ['doc-reinjection@803:8']);
  violations("doc-shared-receiver.py", "class C:\n    def check(self):\n        if self.k == \"__doc__\":\n            return 1\n        return 0\n\n    def read(self, x):\n        return getattr(x, self.k)\n", ['doc-reinjection@3:22']);
  violations("doc-shared-global.py", "import sys\n\nK = sys.argv[1]\n\n\ndef check():\n    if K == \"__doc__\":\n        return 1\n    return 0\n\n\ndef read(x):\n    return getattr(x, K)\n", ['doc-reinjection@7:13']);
  clean("doc-local-method.py", "class C:\n    def check(self, node):\n        if node.attr == \"__doc__\":\n            return 1\n        return 0\n\n    def other(self, node):\n        return node.attr\n");
  clean("doc-local-two-functions.py", "import ast\n\n\ndef first(tree):\n    for node in ast.walk(tree):\n        if isinstance(node, ast.Attribute) and node.attr == \"__doc__\":\n            return node.lineno\n    return 0\n\n\ndef names(tree):\n    return [node.attr for node in ast.walk(tree) if isinstance(node, ast.Attribute)]\n");
  clean("doc-proven-comprehension.py", "import ast\n\n\ndef check(tree):\n    found = []\n    for node in ast.walk(tree):\n        if isinstance(node, ast.Attribute) and node.attr == \"__doc__\":\n            found.append(node.lineno)\n        if isinstance(node, ast.Name) and getattr(node, \"id\", None) == \"__doc__\":\n            found.append(node.lineno)\n    return found\n\n\ndef blocks(node):\n    return [getattr(node, c, None) for c in (\"body\", \"orelse\", \"finalbody\")]\n");
  violations("doc-loop-refused.py", "import ast\n\n\ndef blocks(node):\n    out = []\n    for c in (\"body\", \"orelse\"):\n        out.append(getattr(node, c, None))\n    return out\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@12:21"]);
  clean("doc-plain-string-exec.py", "import ast\n\n\ndef check(source):\n    tree = ast.parse(source, mode=\"exec\")\n    for node in ast.walk(tree):\n        if isinstance(node, ast.Attribute) and node.attr == \"__doc__\":\n            return True\n    return False\n");
  violations("doc-scope-comprehension-shared.py", "import sys\n\nkey = sys.argv[1]\n\n\ndef check(denied):\n    if any(key == \"blocked\" for key in denied):\n        return False\n    if key == \"__doc__\":\n        return True\n    return False\n\n\ndef read(x):\n    return getattr(x, key)\n\n\nif check([\"safe\"]):\n    print(read(str))\n", ["doc-reinjection@9:15"]);
  violations("doc-scope-comprehension-renamed.py", "import sys\n\nkey = sys.argv[1]\n\n\ndef check(denied):\n    if any(item == \"blocked\" for item in denied):\n        return False\n    if key == \"__doc__\":\n        return True\n    return False\n\n\ndef read(x):\n    return getattr(x, key)\n\n\nif check([\"safe\"]):\n    print(read(str))\n", ["doc-reinjection@9:15"]);
  violations("doc-predicate-if.py", "def keep(k):\n    if k == \"__doc__\":\n        return True\n    return False\n\n\nkey = next(filter(keep, dir(str)))\ntext = getattr(str, key)\n", ["doc-reinjection@2:13"]);
  violations("doc-dynamic-unsafe-tuple.py", "import ast\n\n\ndef check(tree):\n    found = []\n    for node in ast.walk(tree):\n        if isinstance(node, ast.Attribute) and node.attr == \"__doc__\":\n            found.append(node.lineno)\n        if isinstance(node, ast.Name) and getattr(node, \"id\", None) == \"__doc__\":\n            found.append(node.lineno)\n    return found\n\n\ndef blocks(node):\n    return [getattr(node, c, None) for c in (\"body\", \"__dict__\")]\n", ["doc-reinjection@7:61", "doc-reinjection@9:72"]);
  violations("doc-dynamic-open-iterable.py", "import ast\n\n\ndef check(tree):\n    found = []\n    for node in ast.walk(tree):\n        if isinstance(node, ast.Attribute) and node.attr == \"__doc__\":\n            found.append(node.lineno)\n        if isinstance(node, ast.Name) and getattr(node, \"id\", None) == \"__doc__\":\n            found.append(node.lineno)\n    return found\n\n\ndef blocks(node):\n    return [getattr(node, c, None) for c in node._fields]\n", ["doc-reinjection@7:61", "doc-reinjection@9:72"]);
  violations("doc-dynamic-loop-rebound.py", "import ast\n\n\ndef blocks(node):\n    out = []\n    for c in (\"body\", \"orelse\"):\n        c = \"x\" + c\n        out.append(getattr(node, c, None))\n    return out\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@13:21"]);
  violations("doc-dynamic-alias.py", "g = getattr\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@5:21"]);
  violations("doc-dynamic-hasattr.py", "def check(node, k):\n    if node.attr == \"__doc__\":\n        return 1\n    return hasattr(node, k)\n", ["doc-reinjection@2:21"]);
  violations("doc-dynamic-dir.py", "def check(node, x):\n    if node.attr == \"__doc__\":\n        return 1\n    return len(dir(x))\n", ["doc-reinjection@2:21"]);
  violations("doc-dynamic-compile.py", "import ast\n\n\ndef check(tree):\n    code = compile(tree, \"f\", \"exec\")\n    if tree.body and tree.body[0].attr == \"__doc__\":\n        return code\n    return None\n", ["doc-reinjection@6:43"]);
  clean("doc-proven-with-regex.py", "import ast\nimport re\n\nPATTERN = re.compile(r\"[a-z]+\")\n\n\ndef check(tree):\n    found = []\n    for node in ast.walk(tree):\n        if isinstance(node, ast.Attribute) and node.attr == \"__doc__\":\n            found.append(node.lineno)\n        if isinstance(node, ast.Name) and getattr(node, \"id\", None) == \"__doc__\":\n            found.append(node.lineno)\n    return found\n\n\ndef blocks(node):\n    return [getattr(node, c, None) for c in (\"body\", \"orelse\", \"finalbody\")]\n");
  violations("doc-comprehension-condition-refused.py", "def blocks(node, c):\n    return [getattr(node, c, None) for c in (\"body\",) if getattr(node, c, None)]\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@6:21"]);
  violations("doc-loop-else.py", "def blocks(node):\n    for c in ():\n        pass\n    else:\n        return getattr(node, c, None)\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@9:21"]);
  violations("doc-comprehension-before-binding.py", "def blocks(node, c):\n    return [x for x in getattr(node, c) for c in (\"body\",)]\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@6:21"]);
  violations("doc-dynamic-eval.py", "def run(source):\n    return eval(source)\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@6:21"]);
  violations("doc-dynamic-builtins-compile.py", "import builtins\n\n\ndef run(source):\n    return builtins.compile(source, \"f\", \"exec\")\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@9:21"]);
  clean("doc-proven-dict-comprehension.py", "def blocks(node):\n    return {c: getattr(node, c, None) for c in (\"body\", \"orelse\")}\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n");
  violations("doc-loop-walrus-rebound.py", "def f(o, aliases):\n    if any(key == \"__doc__\" for key in aliases.values()):\n        for key in (\"summary\", \"title\"):\n            if any((key := value) for name, value in aliases.items() if name == key):\n                return getattr(o, key)\n", ["doc-reinjection@2:19"]);
  violations("doc-loop-plain.py", "def f(o, aliases):\n    if any(key == \"__doc__\" for key in aliases.values()):\n        for key in (\"summary\", \"title\"):\n            return getattr(o, key)\n", ["doc-reinjection@2:19"]);
  violations("doc-comprehension-branch.py", "def blocks(node):\n    return [getattr(node, c, None) if c else None for c in (\"body\", \"orelse\")]\n\n\ndef check(node):\n    if node.attr == \"__doc__\":\n        return 1\n    return 0\n", ["doc-reinjection@6:21"]);
  violations('doc-compared-inert.py', '"__doc__" == "__doc__"\n', ['inert-string@1:1']);
  violations('folded-doc.py', 'a = f"{\'__d\'}oc__"\nb = "_".join(["", "", "doc", "", ""])\nc = "_" * 2 + "doc__"\n', ['doc-reinjection@1:5', 'doc-reinjection@2:5', 'doc-reinjection@3:5']);
  clean('reader-key.py', 'print({"getdoc": 1}["getdoc"])\n');
  clean('quiet-values.py', '0\n...\nx = 1\n');
  violations('concat.py', '"Explains " + "things"\nx = 1\n', ['inert-string@1:1']);
  violations('void.js', 'void "Documentation for this module";\nexport const a = 1;\n', ['inert-string@1:1']);
  violations('sum.js', '"Explains " + `things`;\nexport const a = 1;\n', ['inert-string@1:1']);
  clean('void-zero.js', 'void 0;\nexport const a = 1;\n');
  violations('ternary.js', 'true ? "Documentation for this module" : "Another documentation";\nexport const a = 1;\n', ['inert-string@1:1']);
  violations('ternary.py', '"Documentation here" if True else "Other text"\nx = 1\n', ['inert-string@1:1']);
  assert.deepEqual(clean('template-name.js', 'const x = 1;\n`total ${x} items`;\n').inventory.map(item => item.line), [2]);
  assert.deepEqual(clean('operand-name.py', 'class Fee:\n    def __add__(self, text):\n        print(text)\nfee = Fee()\nfee + "Order accepted"\n').inventory.map(item => item.line), [5]);
  assert.deepEqual(clean('shift-name.py', 'import sys\n\n\nclass Flux:\n    def __lshift__(self, text):\n        sys.stdout.write(text)\n        return self\n\n\nout = Flux()\nout << "Sending failed"\n').inventory.map(item => item.line), [11]);
  assert.deepEqual(clean('pipe-name.py', 'lines | "Write the lines" >> write\n').inventory.map(item => item.line), [1]);
  assert.deepEqual(clean('format-name.py', 'f"{amount} units"\n').inventory.map(item => item.line), [1]);
  assert.deepEqual(clean('operand-name.js', 'const amount = { valueOf() { console.log("Order accepted"); return 2; } };\namount + " units";\n').inventory.map(item => item.line), [1, 2]);
  assert.deepEqual(clean('tuple-name.py', 'reason, "Explain why"\n').inventory.map(item => item.line), [1]);
  assert.deepEqual(clean('in.js', '"a b" in "c d";\nexport const a = 1;\n').inventory.map(item => item.line), [1, 1]);
  violations('array.js', '["Explain", "why"];\nexport const a = 1;\n', ['inert-string@1:1']);
  violations('compare.py', '"Explain why" == "Because"\nx = 1\n', ['inert-string@1:1']);
  assert.deepEqual(clean('interpolated-call.js', 'function pay(text) { console.log(text); }\n`${pay("Order accepted")}`;\n').inventory.map(item => [item.kind, item.line]), [['literal', 2]], 'a call inside an interpolation runs: the statement is not inert and its text stays inventoried');
  assert.deepEqual(clean('interpolated-call.py', 'def pay(text):\n    print(text)\n\n\nf"{pay(\'Order accepted\')}"\n').inventory.map(item => [item.kind, item.line]), [['literal', 5]]);
  assert.deepEqual(clean('ternary-call.js', 'function pay(text) { console.log(text); }\nready ? pay("Order accepted") : pay("Order refused");\n').inventory.length, 2);
  clean('ternary-call.py', 'def pay(text):\n    print(text)\n\n\npay("Order accepted") if True else pay("Order refused")\n');
  clean('call.js', 'console.log("a b");\n');
  violations('cfg-attr.rs', '#[cfg_attr(all(), doc = "Notice")]\npub fn f() {}\n', ['doc-reinjection@1:1']);
  clean('derive.rs', '#[derive(Debug)]\npub struct S;\n');
  clean('cfg-doc.rs', '#[cfg(doc)]\npub struct Shown;\n#[cfg(any(doc, test))]\npub struct Both;\n');
  violations('doc-hidden.rs', '#[cfg_attr(all(), doc(hidden))]\npub struct S;\n', ['doc-reinjection@1:1']);
  violations('tuple.py', '"Explain", "why"\nx = 1\n', ['inert-string@1:1']);
  violations('plus.js', "'Explain ' + 'why';\nexport const a = 1;\n", ['inert-string@1:1']);
  violations('pipe-runner.sh', "cat <<'PY' |\nprint(42) # body comment\nPY\npython3\n", ['comment@2:11']);
  violations('escaped-runner.sh', "pyth\\on3 <<'PY'\nprint(42) # body comment\nPY\n", ['comment@2:11']);
  assert.deepEqual(clean('pipe-data.sh', "cat <<'X' |\nkeep # this data\nX\ngrep keep\n").inventory.map(item => item.line), [2]);
  violations('do-language.sql', "DO LANGUAGE plpgsql $$ BEGIN\n-- body comment\nRAISE NOTICE 'hello';\nEND $$;\n", ['comment@2:1']);
  status('do-language-quoted.sql', "DO LANGUAGE plpgsql 'BEGIN NULL; END';\n", 'indeterminate', 3);
  violations('colon.sh', ': "This explains why we echo ok"\necho ok\n', ['inert-string@1:3']);
  violations('colon-words.sh', ': explains why we echo ok\necho ok\n', ['inert-string@1:3']);
  violations('colon-heredoc.sh', ": <<'END'\nThis explains why we echo ok: historical reasons.\nEND\necho ok\n", ['inert-string@1:3']);
  clean('colon-active.sh', ': "${NAME:=default value}"\n: > "out file"\nwhile :; do break; done\n: "$(echo side effect)"\n: <<END\n$(echo side effect)\nEND\necho "$NAME"\n');
  clean('colon-redefined.sh', 'function :() { echo "$@"; }\n: "a note here"\n');
  violations('note.rs', 'fn main() { "this explains the next line"; }\n', ['inert-string@1:13']);
  violations('raw-note.rs', 'fn main() {\n    let a = 1;\n    r#"this explains the next line"#;\n    let _ = a;\n}\n', ['inert-string@3:5']);
  assert.deepEqual(clean('grep-argument.sh', "cat <<'X' |\npython3 # this is data\nX\ngrep python3\n").inventory.map(item => item.line), [2]);
  status('wrapped-runner.sh', "cat <<'PY' |\nprint(42) # body comment\nPY\ntimeout 5 python3\n", 'indeterminate', 3);
  violations('tee-pipeline.sh', "cat <<'PY' |\nprint(42) # body comment\nPY\ntee /dev/null |\npython3\n", ['comment@2:11']);
  assert.deepEqual(clean('colon-underscore.sh', ': "Order accepted"\nprintf \'%s\\n\' "$_"\n').inventory.map(item => item.line), [1]);
  assert.deepEqual(clean('colon-redirect.sh', ': "a note here" > out.txt\n').inventory.map(item => item.line), [1]);
  assert.deepEqual(clean('macro-input.rs', 'macro_rules! say {\n    ($s:literal;) => { println!("{}", $s) };\n    () => {};\n}\nfn main() {\n    say! { "Order accepted"; }\n}\n').inventory.map(item => item.line), [6]);
  assert.deepEqual(clean('macro-lines.rs', 'macro_rules! lines { ($($s:expr;)*) => { $(println!("{}", $s);)* } }\nfn main() {\n    lines! {\n        "hello world";\n        "second line";\n    }\n}\n').inventory.map(item => item.line), [4, 5]);
  violations('nested-note.rs', 'fn main() {\n    if true { "inside if block note"; }\n}\n', ['inert-string@2:15']);
  violations('do-quoted-language.sql', 'DO LANGUAGE "plpgsql" $$ BEGIN\n-- body comment\nRAISE NOTICE \'hello\';\nEND $$;\n', ['comment@2:1']);
  status('do-quoted-other.sql', 'DO LANGUAGE "PlPgSql" $$ BEGIN\n-- body comment\nEND $$;\n', 'indeterminate', 3);
  for (const [name, text] of [
    ['stdin-for-program.sh', "python3 -c 'print(input())' <<'DATA'\n# Order accepted\nDATA\n"],
    ['stdin-plain-data.sh', "python3 -c 'print(input())' <<'DATA'\nOrder accepted\nDATA\n"],
    ['stdin-for-bash-c.sh', "bash -c 'read x; echo $x' <<'EOF'\n# shown\nEOF\n"],
    ['stdin-for-script.sh', "node app.js <<'EOF'\n// data line\nEOF\n"],
    ['stdout-to-file.sh', 'cat <<EOF > notes.txt | python3\nhello # world\nEOF\n'],
  ]) assert.equal(clean(name, text).inventory.length > 0, true, name);
  status('mail-body.sh', "mail -s hi me <<'EOF'\nHello there\nEOF\n", 'indeterminate', 3);
  violations('stdin-dash.sh', "python3 - <<'PY'\nprint(42) # body comment\nPY\n", ['comment@2:11']);
  violations('env-quoted.sh', "cat <<'PY' |\nprint(42) # body comment\nPY\nenv -i 'python3'\n", ['comment@2:11']);
  violations('env-assignment.sh', "x=1 env python3 <<'EOF'\nprint(1) # c\nEOF\n", ['comment@2:10']);
  for (const [name, text, reader] of [
    ['timeout-quoted.sh', "cat <<'PY' |\nprint(42) # body comment\nPY\ntimeout 5 'python3'\n", 'timeout'],
    ['timeout-variable.sh', "cmd=python3\ncat <<'PY' |\nprint(42) # body comment\nPY\ntimeout 5 \"$cmd\"\n", 'timeout'],
    ['ssh-body.sh', "ssh host <<'EOF'\nls # list\nEOF\n", 'ssh'],
    ['sorted-code.sh', "cat <<'X' | sort | python3\nprint(1) # c\nX\n", 'sort | python3'],
  ]) assert.match(status(name, text, 'indeterminate', 3).reason, new RegExp(`read through ${reader.replace('|', '\\|')}, which may run it`), name);
  for (const [name, text] of [
    ['sudo-user.sh', "sudo -u bob python3 <<'EOF'\nprint(1) # c\nEOF\n"],
    ['sudo-user-plain.sh', "sudo -u bob python3 <<'EOF'\nprint(1)\nEOF\n"],
    ['env-variable-tight.sh', "cmd=python3\nenv -i \"$cmd\" <<'PY'\nprint(42)# body comment\nPY\n"],
  ]) assert.match(status(name, text, 'indeterminate', 3).reason, /is not a literal word, or follows a wrapper/, name);
  assert.match(status('timeout-tight.sh', "cat <<'PY' |\nprint(42)# body comment\nPY\ntimeout 5 'python3'\n", 'indeterminate', 3).reason, /read through timeout, which may run it/);
  for (const operand of ['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0', '-- /dev/stdin']) violations(`stdin-operand-${operand.length}.sh`, `python3 ${operand} <<'PY'\nprint(42) # body comment\nPY\n`, ['comment@2:11']);
  violations('source-stdin.sh', "source /dev/fd/0 <<'EOF'\necho hi # c\nEOF\n", ['comment@2:9']);
  assert.match(status('nested-macro-group.rs', 'macro_rules! say {\n    ({ $s:literal; }) => { println!("{}", $s) };\n    ({}) => {};\n}\nfn main() {\n    say! { { "Order accepted"; } }\n}\n', 'indeterminate', 3).reason, /line 6 inside a group nested in a macro invocation/);
  const corpus = JSON.parse(readFileSync(join(here, 'fixtures', 'regression-corpus.json'), 'utf8'));
  const corpusReport = analyze(corpus.map(item => write(item.file, `${item.lines.join('\n')}\n`))).report;
  corpus.forEach((item, index) => {
    const file = corpusReport.files[index];
    assert.equal(file.status, item.status, `${item.file}: ${JSON.stringify(file)}`);
    assert.deepEqual(file.findings.map(entry => `${entry.rule}@${entry.line}`), item.findings, item.file);
  });
  const pyRead = `'import sys; print(sys.stdin.read(), end="")'`;
  const shRead = `'while IFS= read -r m; do printf "%s\\n" "$m"; done'`;
  const readers = [
    ...['python3', 'python3 -', 'python3 -u', 'python3 -u -', 'python3 -- -', 'python3 /dev/stdin', 'python3 /dev/fd/0', 'python3 -B -u', 'python3 -X utf8', 'python3 -W ignore -'].map(reader => [reader, 'py', 'code']),
    ...[`python3 -c ${pyRead}`, `python3 -uc ${pyRead}`, `python3 -u -c ${pyRead}`, 'python3 tool.py'].map(reader => [reader, 'py', 'data']),
    ...['bash', 'bash -s', 'bash -s arg', 'bash -x -s', 'bash -o errexit', 'bash -eo pipefail', 'bash -', 'sh', 'sh -s'].map(reader => [reader, 'sh', 'code']),
    ...[`bash -c ${shRead}`, `bash -sc ${shRead}`, `bash -cs ${shRead}`, `bash -s -c ${shRead}`].map(reader => [reader, 'sh', 'data']),
  ];
  const relays = [['', 'exact'], ['cat', 'exact'], ['cat -', 'exact'], ['cat /dev/stdin', 'exact'], ['cat /dev/fd/0', 'exact'], ['cat -u', 'exact'], ['tee /dev/null', 'exact'], ['cat -n', 'changed'], ['sort', 'changed'], ['cat other.txt -', 'changed'], ['cat other.txt', 'ignored']];
  const openings = [["<<'X'", ''], ['<<X', ''], ["<<-'X'", '\t']];
  const bodies = { py: 'print(42)# body comment', sh: 'echo 42 # body comment' };
  const equivalences = readers.flatMap(([reader, kind, role]) => relays.flatMap(([relay, flow]) => openings.map(([opening, indent]) => {
    const head = relay ? `${relay} ${opening} | ${reader}` : `${reader} ${opening}`;
    const expected = role === 'data' || flow === 'ignored' ? 'clean' : flow === 'exact' ? 'violations' : 'indeterminate';
    return { text: `${head}\n${indent}${bodies[kind]}\n${indent}X\n`, expected };
  })));
  const equivalenceReport = analyze(equivalences.map((item, index) => write(`equivalence-${index}.sh`, item.text))).report;
  equivalences.forEach((item, index) => assert.equal(equivalenceReport.files[index].status, item.expected, `${item.text}${equivalenceReport.files[index].reason ?? ''}`));
  assert.equal(equivalences.length, 891);
  for (const reader of ['bash -- -', 'bash - -', 'sh -- -', 'dash -- -']) {
    assert.deepEqual(clean(`script-named-dash-${reader.length}.sh`, `cat <<'X' | ${reader}\necho data # kept\nX\n`).inventory.map(item => item.line), [2], reader);
  }
  for (const [name, text] of [
    ['c-python.sh', "cat - <<'X' | bash -c 'python3'\nprint(42)  # why\nX\n"],
    ['c-python-stdin.sh', "cat /dev/./stdin <<'X' | bash -c 'python3'\nprint(42)  # why\nX\n"],
    ['c-nested.sh', "bash -c 'bash -c python3' <<'X'\nprint(42)  # why\nX\n"],
    ['descriptor-zero.sh', "cat 0<<'X' | python3\nprint(42)  # why\nX\n"],
    ['descriptor-stderr.sh', "python3 2>/dev/null <<'X'\nprint(42)  # why\nX\n"],
    ['eval-substitution.sh', "eval \"$(cat <<'X'\necho 42  # why\nX\n)\"\n"],
  ]) violations(name, text, [`comment@${where(text, '# why')}`]);
  for (const [name, text, reason] of [
    ['process-substitution.sh', "python3 <(cat <<'X'\nprint(42)  # why\nX\n)\n", /through <\(…\)/],
    ['here-string.sh', "python3 - <<< 'print(42)  # why'\n", /here-string run by python/],
    ['substitution-command-word.sh', "$(cat <<'X'\necho 42  # why\nX\n)\n", /through \$\(…\)/],
    ['substitution-argument.sh', "python3 -c \"$(cat <<'X'\nprint(42)  # why\nX\n)\"\n", /through python3 \$\(…\)/],
    ['other-descriptor.sh', "python3 /dev/fd/3 3<<'X'\nprint(42)  # why\nX\n", /3<</],
    ['c-program-runs.sh', "cat <<'X' | python3 -c 'import os; os.system(\"python3\")'\nprint(42)  # why\nX\n", /may run its input/],
    ['c-complex-runner.sh', "cat <<'X' | bash -c 'cd /tmp && python3'\nprint(42)  # why\nX\n", /may run its input/],
    ['eval-quoted-substitution.sh', "eval \"printf '%s' '$(cat <<'EOF'\n# visible\nEOF\n)'\"\n", /eval/],
    ['eval-unquoted.sh', "eval $(cat <<'EOF'\necho 42 # why\nEOF\n)\n", /eval/],
    ['eval-substitution-argument.sh', "eval echo \"$(cat <<'EOF'\n# visible\nEOF\n)\"\n", /eval/],
    ['c-two-lines.sh', "bash -c 'true\nbash' <<'EOF'\necho ran # comment\nEOF\n", /may run its input/],
    ['herestring-descriptor.sh', "bash /dev/fd/3 3<<< 'echo ran # comment'\n", /3<<</],
  ]) assert.match(status(name, text, 'indeterminate', 3).reason, reason, name);
  for (const [name, text] of [
    ['commit-message.sh', "git commit -m \"$(cat <<'EOF'\nFix it  # issue 4\nEOF\n)\"\n"],
    ['assigned-text.sh', "msg=$(cat <<'X'\nhello  # data\nX\n)\necho \"$msg\"\n"],
    ['c-read-loop.sh', "bash -c 'while read l; do echo \"$l\"; done' <<'X'\nline  # data\nX\n"],
    ['c-grep.sh', "cat <<'X' | bash -c 'grep x'\nx  # data\nX\n"],
    ['string-data.sh', "grep x <<< 'x  # data'\n"],
  ]) clean(name, text);
  for (const text of ["python3 < other.txt <<'X'\nprint(42)# body comment\nX\n", "python3 <<'A' <<'B'\nprint(1)# first\nA\nprint(2)# second\nB\n", "cat <<'X' | python3 < other.txt\nprint(42)# body comment\nX\n", "bash -Q <<'X'\necho 42 # body comment\nX\n", "bash --debugger <<'X'\necho 42 # body comment\nX\n"]) {
    assert.equal(analyze([write('several-inputs.sh', text)]).report.files[0].status, 'indeterminate', text);
  }
  violations('literal-underscore.sh', ": 'literal $_'\necho ok\n", ['inert-string@1:3']);
  violations('underscore-later.sh', ': "This explains why the next step runs twice"\necho step\ntrue; v="$_"\necho "$v"\n', ['inert-string@1:3']);
  assert.match(status('underscore-nested.sh', ': "Order accepted"\nx=$(printf "%s" "$_")\necho "$x"\n', 'indeterminate', 3).reason, /may be read later through \$_/);
  for (const [name, text] of [
    ['piped-program-option.sh', "cat <<'X' |\n# data line\nX\npython3 -c 'import sys; print(sys.stdin.read(), end=\"\")'\n"],
    ['piped-script.sh', "cat <<'X' |\n# data line\nX\npython3 tool.py\n"],
    ['direct-program-option.sh', "python3 -c 'import sys; print(sys.stdin.read(), end=\"\")' <<'X'\n# data line\nX\n"],
  ]) assert.equal(clean(name, text).inventory.some(item => item.line === 2), true, name);
  assert.match(status('wrapped-program.rs', 'macro_rules! wrap { ($($t:tt)*) => { $($t)* } }\nwrap! {\n    fn main() {\n        "this explains why we print x";\n        println!("x");\n    }\n}\n', 'indeterminate', 3).reason, /line 4 inside a group nested in a macro invocation/);
  violations('not-ready.rs', 'fn main() {\n    let ready = false;\n    if !ready { "this explains the next line"; println!("done"); }\n}\n', ['inert-string@3:17']);
  violations('function-named-language.sql', 'CREATE FUNCTION "language"() RETURNS int AS $$ SELECT 1; -- why $$ LANGUAGE sql;\n', ['comment@1:58']);
  assert.deepEqual(clean('rust-values.rs', 'fn main() { let s = "keep this text"; println!("{}", s); let a = ["x y"; 2]; let f = || "x y"; }\nfn g() -> &\'static str { "tail value here" }\n').inventory.length, 4);
  const level = (depth, body) => depth ? `bash <<'L${depth}'\n${level(depth - 1, body)}L${depth}\n` : body;
  const deep = `# T\n\n\`\`\`bash\n${level(4, 'echo a\n')}\`\`\`\n`;
  hidden('deep.md', deep, /embedded code nested more than four levels deep/);
  const shallow = `# T\n\n\`\`\`bash\n${level(2, 'echo a # why\n')}\`\`\`\n`;
  violations('shallow.md', shallow, [`comment@${where(shallow, '# why')}`]);

  const batch = analyze([write('empty.mjs', ''), write('empty.sh', ''), write('filled.py', 'x = 1  # why\n')]);
  assert.deepEqual(batch.report.files.map(item => item.status), ['clean', 'clean', 'violations'], 'an empty file must not hide the findings of the batch');
  assert.equal(batch.code, 1);
  status('empty.json', '', 'invalid', 3);

  const bare = join(temp, 'bare');
  for (const part of ['analyze.mjs', 'package.json', 'parameters.json', 'messages.json', 'lib', 'python']) cpSync(join(here, part), join(bare, part), { recursive: true });
  const absent = analyze([write('e.js', 'export const a = 1;\n'), write('f.py', 'x = 1\n')], join(bare, 'analyze.mjs'));
  assert.equal(absent.report.files[0].status, 'unavailable');
  assert.equal(absent.report.files[1].status, 'clean');
  const noMarkdown = analyze([write('g.md', '# Title\n')], join(bare, 'analyze.mjs'));
  assert.equal(noMarkdown.report.files[0].status, 'unavailable');
  assert.equal(noMarkdown.code, 2);
  assert.equal(absent.code, 2);

  for (const source of ['analyze.mjs', 'lib/position.mjs', 'lib/javascript.mjs', 'lib/rust.mjs', 'lib/shell.mjs', 'lib/sql.mjs', 'lib/json.mjs', 'lib/markdown.mjs', 'python/analyze.py', 'parameters.json', 'messages.json', 'analyzers-smoke-test.mjs']) {
    const { file } = { file: analyze([join(here, source)]).report.files[0] };
    assert.equal(file.status, 'clean', `${source} must carry no comment: ${JSON.stringify(file.findings)}`);
  }
  const planted = join(temp, 'planted');
  mkdirSync(join(planted, 'yaml'), { recursive: true });
  writeFileSync(join(planted, 'yaml', '__init__.py'), 'raise SystemExit(9)\n');
  writeFileSync(join(planted, 'ast.py'), 'raise SystemExit(9)\n');
  const isolated = analyze([write('isolated.yaml', 'answer: 42\n'), write('isolated.py', 'answer = 42\n')], entry, { ...process.env, PYTHONPATH: planted, PYTHONUSERBASE: planted, HOME: planted });
  assert.deepEqual(isolated.report.files.map(file => file.status), ['clean', 'clean'], 'a module planted outside the package is never loaded');
  const stripped = join(temp, 'bare-package');
  cpSync(here, stripped, { recursive: true, filter: source => !/[\\/](node_modules|python_modules)$/.test(source) });
  symlinkSync(join(here, 'node_modules'), join(stripped, 'node_modules'));
  const ambient = join(temp, 'ambient');
  cpSync(join(here, 'python_modules', 'yaml'), join(ambient, 'site', 'yaml'), { recursive: true });
  const real = spawnSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(ambient, 'python3'), `#!/bin/sh\nPYTHONPATH=${JSON.stringify(join(ambient, 'site'))} exec ${JSON.stringify(real)} -B "$3"\n`);
  chmodSync(join(ambient, 'python3'), 0o755);
  const foreign = analyze([write('foreign.yaml', 'answer: 42\n')], join(stripped, 'analyze.mjs'), { ...process.env, PATH: `${ambient}:${process.env.PATH}` });
  assert.equal(foreign.report.files[0].status, 'unavailable', 'a PyYAML found outside the package is refused');
  console.log('pdd-analyzers smoke: passed (python, js/mjs/cjs/ts/tsx, shell, yaml, rust, sql, json, markdown documentation, parameters, concealment, uncovered formats)');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
