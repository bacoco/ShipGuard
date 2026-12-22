const inert = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'console', 'output', 'log']);
const embedded = {
  python: ['python', '.py'], py: ['python', '.py'],
  javascript: ['javascript', '.js'], js: ['javascript', '.js'], mjs: ['javascript', '.mjs'], cjs: ['javascript', '.cjs'], jsx: ['javascript', '.jsx'],
  typescript: ['javascript', '.ts'], ts: ['javascript', '.ts'], tsx: ['javascript', '.tsx'],
  sh: ['shell', '.sh'], bash: ['shell', '.sh'], shell: ['shell', '.sh'],
  yaml: ['yaml', '.yaml'], yml: ['yaml', '.yaml'], json: ['json', '.json'],
  rust: ['rust', '.rs'], rs: ['rust', '.rs'], sql: ['sql', '.sql'],
};
const schemes = new Set(['http', 'https', 'mailto']);

let engine;
async function load() {
  if (engine === undefined) {
    try {
      const { default: MarkdownIt } = await import('markdown-it');
      engine = new MarkdownIt({ html: true });
      engine.validateLink = () => true;
    } catch { engine = null; }
  }
  return engine;
}

function region(language, extension, text, line, fileLines) {
  const offsets = text.split('\n').map((piece, index) => {
    const original = (fileLines[line - 1 + index] ?? '').replace(/\r$/, '');
    return original.endsWith(piece) ? [...original].length - [...piece].length : 0;
  });
  return { language, extension, text, line, offsets };
}

export async function analyze(text) {
  const parser = await load();
  if (!parser) return { status: 'unavailable', reason: 'the markdown-it dependency of pdd-analyzers is not installed' };
  const lines = text.split('\n');
  const regions = [], blocks = [], unclear = [];
  let body = text;
  if (lines[0].replace(/\r$/, '') === '---') {
    const close = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\r?$/.test(line));
    if (close > 0) {
      regions.push(region('yaml', '.yaml', `${lines.slice(1, close).join('\n')}\n`, 2, lines));
      body = lines.map((line, index) => (index <= close ? '' : line)).join('\n');
    }
  }
  const visit = (tokens, line) => {
    for (const token of tokens) {
      const at = token.map ? token.map[0] + 1 : line;
      if (token.type === 'html_block' || token.type === 'html_inline') {
        unclear.push(['raw HTML', at]);
      } else if (token.type === 'fence') {
        const info = token.info.trim().split(/\s+/)[0].toLowerCase();
        if (embedded[info]) regions.push(region(...embedded[info], token.content, at + 1, lines));
        else if (inert.has(info)) blocks.push(region(null, null, token.content, at + 1, lines));
        else unclear.push([`embedded ${info} block is not covered`, at]);
      } else if (token.type === 'code_block') {
        blocks.push(region(null, null, token.content, at, lines));
      } else if (token.type === 'link_open' || token.type === 'image') {
        const target = token.attrGet(token.type === 'image' ? 'src' : 'href') ?? '';
        const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(target)?.[1].toLowerCase();
        if (scheme && !schemes.has(scheme)) unclear.push([`link with the ${scheme}: scheme`, at]);
      }
      if (token.children) visit(token.children, at);
    }
  };
  visit(parser.parse(body, {}), 1);
  if (unclear.length) return { status: 'indeterminate', reason: `markdown: ${unclear[0][0]} at line ${unclear[0][1]}`, findings: [], inventory: [], regions, blocks };
  return { status: 'clean', findings: [], inventory: [], regions, blocks };
}
