import { program } from './embedded.mjs';
import { finding, locator, say } from './position.mjs';

const script = /^(|module|text\/babel|(text|application)\/(x-)?(java|ecma)script)$/;
const handlers = /^on(abort|animation(end|iteration|start)|(before|after)print|beforeunload|begin|blur|cancel|canplay|change|(aux|dbl)?click|close|context(menu|lost)|copy|cut|drag(end|enter|leave|over|start)?|drop|end|error|focus(in|out)?|hashchange|input|invalid|key(down|press|up)|load(eddata|edmetadata|start)?|message|mouse(down|enter|leave|move|out|over|up)|offline|online|page(hide|show)|paste|pause|play(ing)?|pointer(cancel|down|enter|leave|move|out|over|up)|popstate|progress|ratechange|repeat|reset|resize|scroll(end)?|seeked|seeking|select|stalled|storage|submit|suspend|timeupdate|toggle|touch(cancel|end|move|start)|transitionend|unload|volumechange|waiting|wheel)$/;
const raw = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);

function css(text, from, to, add) {
  for (let i = from; i < to; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") {
      for (i++; i < to && text[i] !== c && text[i] !== '\n'; i++) if (text[i] === '\\') i += text.startsWith('\r\n', i + 1) ? 2 : 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 || end + 2 > to ? to : end + 2;
      add('comment', i, stop);
      i = stop - 1;
    } else if (/[uU]/.test(c) && !/[\w-]/.test(text[i - 1] ?? '') && /^url\(\s*(?!["'\s])/i.test(text.slice(i, i + 64))) {
      while (i < to && text[i] !== ')') i += text[i] === '\\' ? 2 : 1;
    }
  }
}

const lineEnd = (text, from) => {
  const end = text.indexOf('\n', from);
  return end < 0 ? text.length : text[end - 1] === '\r' ? end - 1 : end;
};

function toml(text, add) {
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '#') {
      const stop = lineEnd(text, i);
      add('comment', i, stop);
      i = stop;
    } else if (c === '"' || c === "'") {
      const long = text.startsWith(c.repeat(3), i);
      for (i += long ? 3 : 1; i < text.length; i++) {
        if (c === '"' && text[i] === '\\') i++;
        else if (long ? text.startsWith(c.repeat(3), i) : text[i] === c || text[i] === '\n') break;
      }
      if (long) for (i += 2; text[i + 1] === c;) i++;
    }
  }
}

const bare = /^\/(?![\s/*])(?:\\.|[^\\\n/])*(?<!\s)\//;

function swift(text, add) {
  let i = 0;
  const start = /^#![^\r\n]*/.exec(text);
  if (start) {
    add('shebang', 0, start[0].length);
    i = start[0].length;
  }
  const levels = [];
  let quoted = null;
  while (i < text.length) {
    if (quoted) {
      const { hashes, long } = quoted;
      if (text[i] === '\\' && text.startsWith(hashes, i + 1)) {
        i += 1 + hashes.length;
        if (text[i] === '(') { levels.push({ quoted, depth: 0 }); quoted = null; }
        i++;
      } else if (text.startsWith(`${long ? '"""' : '"'}${hashes}`, i)) {
        i += (long ? 3 : 1) + hashes.length;
        quoted = null;
      } else if (!long && text[i] === '\n') quoted = null;
      else i++;
      continue;
    }
    const opening = text[i] === '#' || text[i] === '"' ? /^(#*)("""|")/.exec(text.slice(i, i + 32)) : null;
    if (opening) {
      quoted = { hashes: opening[1], long: opening[2].length === 3 };
      i += opening[0].length;
    } else if (text[i] === '#' && /^#+\//.test(text.slice(i, i + 32))) {
      const hashes = /^#+/.exec(text.slice(i))[0];
      const end = text.indexOf(`/${hashes}`, i + hashes.length + 1);
      i = end < 0 ? i + hashes.length + 1 : end + 1 + hashes.length;
    } else if (text.startsWith('//', i)) {
      const stop = lineEnd(text, i);
      add('comment', i, stop);
      i = stop;
    } else if (text.startsWith('/*', i)) {
      let end = i + 2, depth = 1;
      while (end < text.length && depth) {
        const pair = text.slice(end, end + 2);
        depth += pair === '/*' ? 1 : pair === '*/' ? -1 : 0;
        end += pair === '/*' || pair === '*/' ? 2 : 1;
      }
      add('comment', i, end);
      i = end;
    } else if (text[i] === '/' && /[\s=(,:[{;]/.test(text[i - 1] ?? ' ') && bare.test(text.slice(i, i + 2000))) {
      i += bare.exec(text.slice(i, i + 2000))[0].length;
    } else {
      const level = levels.at(-1);
      if (level && text[i] === '(') level.depth++;
      else if (level && text[i] === ')' && level.depth-- === 0) ({ quoted } = levels.pop());
      i++;
    }
  }
}

function dockerfile(text, add, run) {
  const lines = [];
  for (let start = 0; start <= text.length;) {
    const end = text.indexOf('\n', start) < 0 ? text.length : text.indexOf('\n', start);
    lines.push({ start, end, text: text.slice(start, end).replace(/\r$/, '') });
    start = end + 1;
  }
  const note = line => add('comment', line.start + line.text.search(/\S/), line.start + line.text.length);
  const comment = line => /^\s*#/.test(line.text);
  const escape = /^(\s*#\s*\w+\s*=[^\n]*\n)*\s*#\s*escape\s*=\s*`/i.test(text) ? '`' : '\\';
  const marked = new RegExp(`${escape === '`' ? '`' : '\\\\'}[\\s\\S]|(?<!\\S)(\\d*<<(-?)(?![<-])(?:"([^"\\n]+)"|'([^'\\n]+)'|([^\\s<>"'|;&()]+)))|"(?:\\\\[\\s\\S]|[^"\\\\])*"|'[^']*'`, 'g');
  const readable = escape === '\\' && !/^\s*SHELL\s/im.test(text);
  for (let k = 0; k < lines.length; k++) {
    if (comment(lines[k])) { note(lines[k]); continue; }
    const instruction = /^\s*(ONBUILD\s+)?(HEALTHCHECK\s+(--\S+\s+)*)?([A-Za-z]+)\s+(--\S+\s+)*/.exec(lines[k].text);
    if (!instruction) continue;
    const parts = [{ start: lines[k].start + instruction[0].length, end: Math.min(lines[k].end + 1, text.length) }];
    while (/\S/.test(lines[k].text) && lines[k].text.trimEnd().endsWith(escape) && k + 1 < lines.length) {
      for (k++; k + 1 < lines.length && (comment(lines[k]) || !/\S/.test(lines[k].text)); k++) if (comment(lines[k])) note(lines[k]);
      if (comment(lines[k])) { note(lines[k]); break; }
      parts.push({ start: lines[k].start, end: Math.min(lines[k].end + 1, text.length) });
    }
    const name = instruction[4].toUpperCase();
    const command = parts.map(part => text.slice(part.start, part.end)).join('');
    const marks = ['RUN', 'COPY', 'ADD'].includes(name) ? [...command.matchAll(marked)] : [];
    const first = k + 1;
    for (const [, , strip, ...words] of marks) {
      const word = words.find(Boolean);
      const last = lines.findIndex((line, index) => index > k && (strip ? line.text.replace(/^\t+/, '') : line.text) === word);
      if (last < 0) continue;
      k = last;
    }
    if (!readable || !['RUN', 'CMD', 'ENTRYPOINT'].includes(name) || /^\s*\[/.test(command)) continue;
    const body = k >= first ? { start: lines[first].start, end: lines[k].end } : null;
    if (body && command.trim() === marks[0][0]) run('shell', [{ start: body.start, end: lines[k].start }]);
    else run('shell', body ? [...parts, body] : parts);
  }
}

function blank(text, add) {
  const noted = /^\s*\{#/.test(text) || (/\{%[-+]?\s*\w/.test(text) && !/<(code|pre)\b(?:(?!<\/\1)[^{]|\{(?![{%#]))*\{[{%#]/i.test(text));
  if (!noted && !/\{%[-+]?\s*\w|\{\{/.test(text)) return text;
  const token = /\{%[-+]?\s*(raw|verbatim)\b[^%]*%\}[\s\S]*?\{%[-+]?\s*end\1\b[^%]*%\}|\{#[\s\S]*?#\}|\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}/g;
  return text.replace(token, (all, verbatim, index) => {
    if (verbatim) return all;
    if (noted && all.startsWith('{#')) add('comment', index, index + all.length);
    return all.startsWith('{{') ? `$${'x'.repeat(all.length - 1)}` : all.replace(/[^\n]/g, ' ');
  });
}

function markup(source, add, run, xml) {
  let text = blank(source, add);
  let i = 0;
  const hide = (start, end) => { text = text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end); };
  const comment = (at, limit) => {
    const end = xml ? /-->/g : /--!?>/g;
    end.lastIndex = at + 4;
    const empty = xml ? null : /^<!---?>/.exec(text.slice(at, at + 6));
    const stop = empty ? at + empty[0].length : end.exec(text) ? end.lastIndex : limit;
    add('comment', at, stop);
    return stop;
  };
  while (i < text.length) {
    const open = text.indexOf('<', i);
    if (open < 0) break;
    i = open;
    if (text.startsWith('<!--', i)) { i = comment(i, text.length); continue; }
    const skipped = xml && text.startsWith('<![CDATA[', i) ? ']]>' : text.startsWith('<?', i) ? (xml ? '?>' : '>') : text.startsWith('<!', i) ? '>' : null;
    if (skipped) { const end = text.indexOf(skipped, i); i = end < 0 ? text.length : end + skipped.length; continue; }
    const tag = /^<(\/?)([A-Za-z][^\s/>]*)/.exec(text.slice(i, i + 200));
    if (!tag) { i++; continue; }
    i += tag[0].length;
    const name = tag[2].toLowerCase(), attributes = {};
    while (i < text.length && text[i] !== '>') {
      if (/[\s/]/.test(text[i])) { i++; continue; }
      const from = i++;
      while (i < text.length && !/[\s/>=]/.test(text[i])) i++;
      const key = text.slice(from, i).toLowerCase();
      let next = i;
      while (/\s/.test(text[next] ?? '')) next++;
      if (text[next] !== '=') { attributes[key] ??= { start: i, end: i }; continue; }
      i = next + 1;
      while (/\s/.test(text[i] ?? '')) i++;
      const quote = text[i] === '"' || text[i] === "'" ? text[i] : null;
      const start = quote ? i + 1 : i;
      if (quote) i = text.indexOf(quote, start) < 0 ? text.length : text.indexOf(quote, start);
      else while (i < text.length && !/[\s>]/.test(text[i])) i++;
      attributes[key] ??= { start, end: i };
      if (quote) i++;
    }
    const closed = text[i - 1] === '/';
    i++;
    if (tag[1]) continue;
    for (const [key, { start, end }] of Object.entries(attributes)) {
      if (text.slice(start, end).includes('&')) continue;
      if (key === 'style') css(text, start, end, add);
      else if (handlers.test(key) && !name.includes('-')) run('javascript', [{ start, end }], text);
    }
    if (!raw.has(name) || (xml && (closed || !['script', 'style'].includes(name)))) continue;
    const closing = new RegExp(`</${name}(?=[\\s/>])`, xml ? 'iy' : 'gi');
    closing.lastIndex = i;
    let end = xml ? text.length : closing.exec(text)?.index ?? text.length;
    for (let at = xml ? text.indexOf('<', i) : -1; at >= 0; at = text.indexOf('<', at)) {
      closing.lastIndex = at;
      if (closing.test(text)) { end = at; break; }
      const start = at;
      at = text.length;
      if (text.startsWith('<!--', start)) hide(start, at = comment(start, text.length));
      else if (text.startsWith('<![CDATA[', start)) {
        const last = text.indexOf(']]>', start);
        hide(start, start + 9);
        if (last >= 0) hide(last, at = last + 3);
      } else at = start + 1;
    }
    const type = attributes.type ? text.slice(attributes.type.start, attributes.type.end).trim().toLowerCase() : '';
    if (name === 'style') css(text, i, end, add);
    else if (name === 'script' && script.test(type) && /\S/.test(text.slice(i, end))) run('javascript', [{ start: i, end }], text);
    i = end;
  }
}

const scanners = {
  css: (text, add) => css(text, 0, text.length, add), toml, swift, dockerfile,
  html: (text, add, run) => markup(text, add, run, false),
  svg: (text, add, run) => markup(text, add, run, true),
};
const titles = { css: 'CSS', toml: 'TOML', swift: 'Swift', dockerfile: 'Dockerfile', html: 'HTML', svg: 'SVG' };
export const formats = Object.keys(titles);

export function analyze(language, text) {
  const at = locator(text);
  const findings = [], programs = [];
  const add = (rule, start, end) => findings.push(finding(at, rule, start, end));
  const chunk = ({ start, end }, used) => {
    let { line, column } = at(start);
    const runs = [[0, line, column, 1]];
    for (let i = start, points = 1; i < end; points++) {
      const wide = used.codePointAt(i) > 0xffff;
      const half = !wide && /[\udc00-\udfff]/.test(text[i]);
      const broken = text[i] === '\n';
      if (broken) { line++; column = 1; } else if (!half) column++;
      if (broken || half) runs.push([points, line, column, 1]);
      i += wide ? 2 : 1;
    }
    return { text: used.slice(start, end), runs };
  };
  const run = (kind, parts, used = text) => programs.push([program(kind, parts.map(part => chunk(part, used)))]);
  scanners[language](text, add, run);
  return { status: 'uncovered', reason: say('searched', { format: titles[language] }), findings, inventory: [], programs };
}
