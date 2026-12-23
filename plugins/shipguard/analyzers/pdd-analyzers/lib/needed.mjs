const some = (...names) => names.join('|');
const start = '^(?:#+|//+|/\\*+|--+|;+|<!--)\\s*';
const anywhere = new RegExp(`${start}(?:${some(
  'pragma:', 'prettier-ignore', 'dprint-ignore', 'cspell:', 'codespell:', 'nosemgrep', 'checkov:skip', 'trivy:ignore', 'tfsec:ignore', 'zizmor:\\s*ignore', 'renovate:', 'biome-ignore', '[@#]__\\w+__', '[#@]\\s*sourceMappingURL',
)})`, 'i');
const languages = {
  python: [
    '#\\s*(?:noqa|nosec|type:\\s*ignore(?:\\[[^\\]]*\\])?)\\s*(?:$|[:#B(,–—-])', '#\\s*pylint:',
    `${start}(?:fmt:|yapf:|mypy:|ruff:|flake8:|isort:|pyright:|pytype:|cython:|distutils:)`,
    '^#\\s*type:\\s*(?:\\(.*\\)\\s*->|[\\w.]+(?:\\[.*\\])?\\s*(?:#|$))',
  ],
  javascript: [
    `${start}(?:eslint(?:-\\w|\\s+[\\w@/-]+\\s*:)|js[hl]int\\s+\\w+\\s*:|tslint:|deno-(?:lint|fmt)-ignore|oxlint-|(?:istanbul|c8|v8)\\s+ignore|webpack\\w+:|@ts-)`,
    '^/\\*\\s*(?:globals?|exported)\\s+[\\w$]+\\s*(?:,|\\*/|:\\s*(?:true|false|writable|readonly|off)\\b)',
    '^///\\s*<(?:reference|amd)', '^/[/*][\\s\\S]*(?:^|[\\s*])@(?:flow|noflow|jsx\\w*|(?:jest|vitest)-environment(?:-options)?|ts-(?:ignore|nocheck|check|expect-error)|vite-ignore)\\b',
  ],
  shell: ['^#\\s*shellcheck\\s+[\\w-]+=', '^#(?:SBATCH|PBS|BSUB|\\$)\\s'],
  yaml: ['^#cloud-config\\b', '^#\\s*(?:yaml-language-server:|yamllint\\s+(?:disable|enable)\\b)'],
  sql: ['^/\\*(?:\\+|M?!\\d{5})', `${start}(?:\\+(?:goose|migrate|micrate)\\s|migrate:(?:up|down)\\b|name:\\s*\\S+(?:\\s+:\\w+|[!<^$*])|liquibase\\s+formatted|changeset\\s+\\S+:|sqlfluff:|noqa\\b)`],
  rust: ['^//\\s*(?:@generated|cbindgen:)'],
  css: [`${start}(?:stylelint-|csslint\\s+(?:ignore|allow)\\b|autoprefixer:|rtl:|postcss-|purgecss\\s+(?:ignore|start|end)\\b|@(?:no)?flip\\b|[#@]\\s*sourceMappingURL)`],
  dockerfile: ['^#\\s*(?:syntax|escape|check)\\s*=', '^#\\s*hadolint\\s+(?:global\\s+)?\\w+='],
  swift: ['^//\\s*(?:swift-tools-version|swiftlint:|swiftformat:|swift-format-ignore|sourcery:)'],
  toml: ['^#:schema\\s', '^#\\s*taplo:'],
  html: ['^<!--\\s*(?:\\[if\\s|<!\\[|ko\\s|/ko\\b)', '^<!--#(?:include|echo|exec|set|if|elif|else|endif|config|flastmod|fsize|printenv)\\b', `${start}(?:htmlhint\\s+[\\w-]+:|eslint-|deno-fmt-ignore)`],
};
languages.svg = languages.html;
languages.dockerfile.push(...languages.shell);
const directives = Object.fromEntries(Object.entries(languages).map(([name, list]) => [name, new RegExp(list.join('|'), 'i')]));
const openers = [['<!--', ['html']], ['//', ['javascript', 'rust', 'css', 'swift']], ['/*', ['javascript', 'css', 'sql']], ['--', ['sql']], ['#', ['python', 'shell', 'yaml', 'toml', 'dockerfile']]];
const coding = /^#.*?coding[:=][ \t]*[-\w.]+/;
const notice = new RegExp(some(
  '\\bcopyright(?:ed)?\\b', '\\bspdx-', '©', '\\(c\\)\\s*(?:[\\w ,.&-]{1,60}\\b)?(?:19|20)\\d{2}\\b', '\\ball rights reserved\\b', '@(?:license|preserve|copyright)\\b', '\\bpermission is hereby granted\\b', '\\bpublic domain\\b',
  '\\blicensed under\\b', '\\b(?:released|distributed|available) under\\b[^\\n]{0,60}\\b(?:licen[cs]e|MIT|BSD|ISC|Apache|MPL|A?L?GPL)\\b', '\\b(?:MIT|BSD|ISC|Apache|MPL|A?L?GPL|GNU|Creative Commons)\\b[^\\n]{0,40}\\blicen[cs]e\\b', '\\blicen[cs]e:\\s*\\S', '\\bsee (?:the )?licen[cs]e\\b', '^/\\*!(?=[\\s\\S]*(?:\\bv?\\d+\\.\\d+|\\bv\\d|https?://))',
), 'i');

function reads(text, language, heading) {
  if (language === 'python' && heading && coding.test(text)) return true;
  if (anywhere.test(text)) return true;
  const own = openers.find(([opener]) => text.startsWith(opener))?.[1] ?? [];
  return (own.includes(language) ? [language] : own).some(name => directives[name].test(text));
}

export function needed(text, findings, file = true) {
  const rows = text.split('\n');
  const own = ({ line, column, length = 0 }) => {
    let found = '', left = length;
    for (let row = line - 1, from = column - 1; left > 0 && row < rows.length && found.length < 4000; row++, from = 0) {
      const part = [...rows[row]].slice(from, from + left).join('');
      found += `${part}\n`;
      left -= [...part].length + 1;
    }
    return found;
  };
  const docstring = ({ line, column }) => /^\w*("""|'''|"|')[\s\S]*?\1/.exec(rows.slice(line - 1, line + 200).join('\n').slice(column - 1))?.[0] ?? '';
  const alone = ({ rule, line, column }) => rule === 'comment' && !/\S/.test((rows[line - 1] ?? '.').slice(0, column - 1));
  const documented = findings.some(item => item.rule === 'doc-reinjection');
  const uses = findings.map(item => {
    if (item.rule === 'shebang' || (item.rule === 'docstring' && item.column === 1 && documented)) return 'execution';
    if (item.rule !== 'comment' && item.rule !== 'docstring') return null;
    const found = item.rule === 'comment' ? own(item) : docstring(item);
    return reads(found, item.language, file && item.line < 3 && alone(item) && (item.line === 1 || /^\s*(#|$)/.test(rows[0]))) ? 'execution' : notice.test(found) ? 'license' : null;
  });
  for (let from = 0, to; from < findings.length; from = to) {
    for (to = from + 1; to < findings.length && alone(findings[to - 1]) && alone(findings[to]) && findings[to].line === findings[to - 1].line + 1 && findings[to].column === findings[from].column; to++);
    const noticed = uses.slice(from, to).includes('license');
    for (let k = from, inside = false; k < to; k++) {
      const block = /^#\s*\/\/\/\s*(\w*)/.exec(own(findings[k]));
      if (block || inside) uses[k] = 'execution';
      if (block) inside = Boolean(block[1]);
      else if (noticed) uses[k] ??= 'license';
    }
  }
  return findings.map(({ language, ...item }, index) => (uses[index] ? { needed: uses[index], ...item } : item));
}
