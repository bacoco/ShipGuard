const execution = new RegExp([
  '^#!',
  '^#.*coding[:=]',
  '^#\\s*(syntax|escape|check)\\s*=',
  '^(#|//|/\\*|--|;)\\s*(type:\\s*ignore|noqa|pylint:|pragma:|fmt:|mypy:|ruff:|flake8:|isort:|pyright:|shellcheck\\s|swift-tools-version|swiftlint:|yaml-language-server:|sqlfluff:|@ts-|eslint-|global\\s|biome-ignore|prettier-ignore|(istanbul|c8|v8)\\s+ignore|webpack\\w+:|@vite-ignore|[@#]__\\w+__|[#@]\\s*sourceMappingURL)',
  '^#\\s*type:\\s*\\S',
  '^//(go:|\\s*\\+build\\s)',
  '^///\\s*<(reference|amd)',
  '^/\\*\\*?\\s*@jsx',
  '^/\\*(\\+|!\\d{5})',
  '^<!--(\\[if\\s|<!\\[|#\\w)',
].join('|'), 'i');
const license = /\blicen[cs]ed?\b|\bcopyright\b|\bspdx-|©|\(c\)\s*\d{4}|@preserve\b|^\/\*!/i;

export function needed(text, findings) {
  const lines = text.split('\n').map(line => [...line]);
  return findings.map(item => {
    if (item.rule !== 'comment' && item.rule !== 'shebang') return item;
    let own = '', left = item.length ?? 0;
    for (let row = item.line - 1, from = item.column - 1; left > 0 && row < lines.length && own.length < 4000; row++, from = 0) {
      const part = lines[row].slice(from, from + left);
      own += `${part.join('')}\n`;
      left -= part.length + 1;
    }
    const use = item.rule === 'shebang' || execution.test(own) ? 'execution' : license.test(own) ? 'license' : null;
    return use ? { ...item, needed: use } : item;
  });
}
