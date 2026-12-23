import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const here = import.meta.dirname;
const cases = ['embedded', 'searched'].flatMap(kind => JSON.parse(readFileSync(join(here, 'fixtures', `${kind}-corpus.json`), 'utf8')).cases);
const temp = mkdtempSync(join(tmpdir(), 'pdd-embedded-smoke-'));
const analyze = paths => {
  const run = spawnSync(process.execPath, [join(here, 'analyze.mjs'), ...paths], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.ok(run.stdout, run.stderr);
  return JSON.parse(run.stdout).files;
};
const write = (index, name, text) => {
  mkdirSync(join(temp, String(index)));
  writeFileSync(join(temp, String(index), name), text);
  return join(temp, String(index), name);
};
const count = (file, kind) => file.inventory.filter(item => item.kind === kind).length;

try {
  const files = analyze(cases.map(({ file, lines, crlf }, index) => write(index, file, lines.join(crlf ? '\r\n' : '\n'))));
  cases.forEach(({ name, status, findings, unread, unproven }, index) => {
    const file = files[index];
    assert.deepEqual(file.findings.map(({ rule, line, column }) => [rule, line, column]), findings, `${name}: ${JSON.stringify(file)}`);
    assert.equal(file.status, status, name);
    assert.deepEqual([count(file, 'unread-program'), count(file, 'unproven-program')], [unread, unproven], `${name}: listed programs`);
  });

  const repeat = (count, line) => Array.from({ length: count }, (_, index) => line(index)).join('');
  const long = {
    'calls.py': [`def play(code):\n    subprocess.run(["node", "-e", code])\n${repeat(900, index => `play("""\nconst a${index} = f();${index % 3 ? '' : ' // why'}\n""")\n`)}`, 300, 0],
    'lines.py': [`q = "SELECT 1\\n"\n${repeat(300, () => 'q += ", 2 -- why\\n"\n')}db.execute(q)\n`, 300, 0],
    'appended.py': [`q = ""\n${repeat(6000, () => 'q += "line\\n"\n')}db.execute(q)\n`, 0, 1],
    'parts.mjs': [`db.query('SELECT 1'${repeat(300, () => " + '\\n, 2 -- why'")});\n`, 300, 0],
    'chain.py': [`s = ${Array(600).fill('"a"').join(' + ')}\ndb.execute(s)\n`, 0, 0],
    'entries.py': [`D = {${repeat(40000, index => `"key${index}": "value ${index}",\n`)}}\nos.system("ls")\n`, 0, 0],
    'shell.py': [repeat(1000, index => `os.system(f"echo {a} ${index} '#'")\n`), 0, 0],
    'query.py': [`db.execute("""SELECT 1\n${repeat(8000, () => ', 2 -- why\n')}""")\n`, 8000, 0],
    'keys.js': [`const a = { ${repeat(20000, index => `k${index}: "v ${index}", `)} };\n`, 0, 0],
    'crossed.py': [`${repeat(300, index => `a${index} = "x" if c else "y"\n`)}${repeat(100, index => `db.execute(${Array.from({ length: 200 }, (_, k) => `a${(index * 7 + k) % 300}`).join(' + ')})\n`)}db.execute("SELECT 1 -- why")\n`, 0, 101],
    'heavy.py': [`${repeat(400, index => `a${index} = "x" if c else "y"\n`)}db.execute(${Array.from({ length: 400 }, (_, index) => `a${index}`).join(' + ')})\ndb.execute("SELECT 1 -- why")\n`, 1, 1],
    'terms.mjs': [`const x = ${Array(2000).fill('"a"').join(' + ')};\ndb.query("SELECT 1 -- why");\n`, 1, 0],
    'calls.mjs': [`a${'.b()'.repeat(1000)};\n`, 0, 1],
    'nested.mjs': [`${'if (a) {\n'.repeat(700)}f();\n${'}\n'.repeat(700)}`, 0, null],
    'guessed.py': [`subprocess.run([X, "-c", """${repeat(60000, () => 'word # x\n')}"""])\n`, 0, 0],
    'dots.py': [`x = a${'.b()'.repeat(900)}\nos.system('ls')\n`, 0, 1],
    'choices.py': [`db.execute(${repeat(700, index => `"SELECT ${index} -- why" if a == ${index} else `)}"SELECT 1")\n`, 700, 0],
    'many.mjs': [repeat(130000, () => "db.query('SELECT 1--');\n"), 130000, 0],
    'letters.py': [`data = "UPDATE t SET ${'a'.repeat(400000)} -- why"\n`, 0, 0],
    'notes.py': [`tool.execute("${'/**/'.repeat(5000)}x")\n`, 0, 0],
    'choices.mjs': [`db.query(${repeat(700, index => `a === ${index} ? 'SELECT ${index} -- why' : `)}'SELECT 1');\n`, 700, 0],
  };
  assert.deepEqual(analyze([write('ends', 'a.toml', 'a = 1 # one\r\n')])[0].findings.map(item => item.length), [5], 'the end of a line is not part of its comment');
  const nested = 'db.execute(f"""SELECT 1,\n{\'2 -- why\'}""")\n';
  for (const { line, column } of analyze([write('nested', 'a.py', nested)])[0].findings) assert.ok(nested.split('\n')[line - 1].slice(column - 1).startsWith('--'), 'a place inside a multi-line f-string is exact or absent');
  const start = Date.now();
  const measured = analyze(Object.entries(long).map(([name, [text]], index) => write(`long${index}`, name, text)));
  Object.entries(long).forEach(([name, [, findings, unread]], index) => {
    const file = measured[index];
    assert.equal(file.status, file.findings.length ? 'violations' : 'clean', `${name}: ${file.reason}`);
    assert.deepEqual([file.findings.length, count(file, 'unread-program')], [findings, unread ?? count(file, 'unread-program')], name);
  });
  assert.ok(Date.now() - start < 60000, 'following the strings must stay bounded');
  console.log(`pdd-analyzers embedded smoke: passed (${cases.length} cases, ${Object.keys(long).length} long files)`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
