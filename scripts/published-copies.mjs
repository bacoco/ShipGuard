import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { COPY_GROUPS } from '../plugins/shipguard/cli/shipguard.mjs';

const root = resolve(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args], { cwd: root, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
if (git('rev-parse', '--is-shallow-repository')[0] !== 'false') throw new Error('incomplete history: run git fetch --unshallow origin, then this command again');
const versions = {};
for (const { skill, required, optional } of COPY_GROUPS) {
  for (const file of [...required, ...optional]) {
    const path = `plugins/shipguard/skills/${skill}/${file}`;
    versions[`${skill}/${file}`] = {};
    for (const commit of git('log', '-m', '--full-history', '--reverse', '--format=%H', '--diff-filter=AMR', 'origin/main', '--', path)) {
      versions[`${skill}/${file}`][git('rev-parse', `${commit}:${path}`)[0]] ??= commit;
    }
  }
}
writeFileSync(resolve(root, 'plugins/shipguard/cli/published-copies.json'), `${JSON.stringify(versions, null, 2)}\n`);
console.log(Object.entries(versions).map(([file, known]) => `${file}: ${Object.keys(known).length}`).join('\n'));
