import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const temp = mkdtempSync(join(tmpdir(), 'pdd-analyzers-smoke-'));
let count = 0;
const write = (name, text) => {
  const path = join(temp, `${count++}-${name}`);
  writeFileSync(path, text);
  return path;
};
const analyze = (paths, script = entry) => {
  const run = spawnSync(process.execPath, [script, ...paths], { encoding: 'utf8' });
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
    '```text', '# shown as text, never executed', '```', '',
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

  const bare = join(temp, 'bare');
  for (const part of ['analyze.mjs', 'package.json', 'lib', 'python']) cpSync(join(here, part), join(bare, part), { recursive: true });
  const absent = analyze([write('e.js', 'export const a = 1;\n'), write('f.py', 'x = 1\n')], join(bare, 'analyze.mjs'));
  assert.equal(absent.report.files[0].status, 'unavailable');
  assert.equal(absent.report.files[1].status, 'clean');
  const noMarkdown = analyze([write('g.md', '# Title\n')], join(bare, 'analyze.mjs'));
  assert.equal(noMarkdown.report.files[0].status, 'unavailable');
  assert.equal(noMarkdown.code, 2);
  assert.equal(absent.code, 2);

  for (const source of ['analyze.mjs', 'lib/position.mjs', 'lib/javascript.mjs', 'lib/rust.mjs', 'lib/shell.mjs', 'lib/sql.mjs', 'lib/json.mjs', 'lib/markdown.mjs', 'python/analyze.py', 'analyzers-smoke-test.mjs']) {
    const { file } = { file: analyze([join(here, source)]).report.files[0] };
    assert.equal(file.status, 'clean', `${source} must carry no comment: ${JSON.stringify(file.findings)}`);
  }
  console.log('pdd-analyzers smoke: passed (python, js/mjs/cjs/ts/tsx, shell, yaml, rust, sql, json, markdown documentation, parameters, concealment, uncovered formats)');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
