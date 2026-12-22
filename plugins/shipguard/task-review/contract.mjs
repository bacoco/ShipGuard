import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, basename, extname, relative, resolve } from 'node:path';

export const SCHEMA_VERSION = '1.0.0';
export const GATE_SCHEMA = 'shipguard/zero-comment-gate/1';
export const TOOL_NAME = 'shipguard-task-review';
export const DEFAULT_TOOL_VERSION = '1.0.0';
export const DEFAULT_MAX_CYCLES = 2;

export const VALID_ROLES = new Set([
  'agent-a',
  'agent-b',
  'specialist-1',
  'specialist-2',
  'specialist-3',
  'specialist-4',
]);

export const VALID_VERDICT_DECISIONS = new Set([
  'approve',
  'reject',
  'changes_requested',
  'abstain',
  'unavailable',
]);

export const VALID_VERDICT_ORIGINS = new Set([
  'live',
  'trial',
  'pilot',
  'fixture',
  'simulation',
]);

export const VALID_WRITE_TRACKING_STATUSES = new Set([
  'complete',
  'replayed_proven',
  'lost_unproven',
  'unknown',
]);

export const VALID_TEXT_CLASSIFICATIONS = new Set([
  'operational_resource',
  'pure_explanation',
  'parameter',
  'executable_code',
  'structural_contract',
]);

export const VALID_WITHHELD_REASONS = new Set([
  'decision_log',
  'author_rationale',
  'issue_pr_record',
  'egm_inventory',
]);

const ALLOWED_WITHHELD_EXTENSIONS = new Set(['.md', '.markdown']);
const ALLOWED_WITHHELD_PREFIXES = ['docs/decisions/', 'docs/pdd/', '.pdd/'];
const ALLOWED_WITHHELD_ROOT_FILES = new Set(['docs-decision.md']);
const AGENT_INSTRUCTION_FILES = new Set(['skill.md', 'agents.md', 'agents.override.md', 'claude.md', 'claude.local.md', 'gemini.md', 'copilot-instructions.md']);
const MARKDOWN_FENCE = /^ {0,3}(?:>\s*|[-*+]\s+|\d{1,9}[.)]\s+)*(?:`{3,}|~{3,})/m;
const MARKDOWN_INDENTED_CODE = /^ {0,3}(?:>[ \t]?[ \t]{0,3})*(?:(?:[-*+]|\d{1,9}[.)])[ \t]{5,}\S|(?: {4}|\t)[ \t]*(?!(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))\S)/m;
const DECISION_LOG_SCHEMA = /^pdd\.decision\.v\d+$/;
const PDD_DECISION_SCHEMA = JSON.parse(readFileSync(new URL('./pdd-decision-schema.json', import.meta.url), 'utf8'));

function kindOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function conforms(value, schema) {
  if (schema.$ref) return conforms(value, PDD_DECISION_SCHEMA.$defs[schema.$ref.slice('#/$defs/'.length)]);
  const kind = kindOf(value);
  const types = [].concat(schema.type ?? []);
  if (types.length > 0 && !types.some((type) => type === kind || (type === 'number' && typeof value === 'number'))) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (kind === 'string' && schema.maxLength !== undefined && [...value].length > schema.maxLength) return false;
  if (kind === 'string' && schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) return false;
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) return false;
  if (kind === 'array') {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return false;
    if (schema.minItems !== undefined && value.length < schema.minItems) return false;
    if (schema.items && !value.every((item) => conforms(item, schema.items))) return false;
  }
  if (kind === 'object') {
    const properties = schema.properties ?? {};
    if ((schema.required ?? []).some((key) => !Object.hasOwn(value, key))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some((key) => !Object.hasOwn(properties, key))) return false;
    if (!Object.entries(value).every(([key, child]) => !Object.hasOwn(properties, key) || conforms(child, properties[key]))) return false;
  }
  return true;
}
const DECISION_DOCUMENT_KEYS = new Set(['rationale', 'justification', 'justifications', 'author_rationale', 'rejected_reasons', 'alternatives_narrative', 'author_intent', 'decision_ref', 'decision_refs', 'decision_records', 'issue_ref', 'issue_body', 'issue_comments', 'pr_ref', 'pr_body', 'pr_comments']);

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, value: null };
  }
}

function hasDecisionKey(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasDecisionKey);
  return Object.entries(value).some(([key, child]) => DECISION_DOCUMENT_KEYS.has(key.toLowerCase()) || hasDecisionKey(child));
}

function isDecisionDocument(path, text) {
  if (isAllowedWithheldPath(path) || claimsDecisionLog(text)) return true;
  const parsed = parseJson(text);
  return parsed.ok && hasDecisionKey(parsed.value);
}

const QUOTES = /["'`\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f\u00ab\u00bb\u2039\u203a]/g;
const CHOICE_KEY = /(chos|choice|select|pick|decid|decision|winner|option|retain|adopt|prefer|elect)/i;
const CHOICE_WORD = /^(true|yes|y|1|on|chosen|selected|picked|retained|adopted|kept|false|no|n|0|off|rejected|dropped)$/i;

function folded(text) {
  return text.replace(QUOTES, '"').replace(/\s+/g, ' ').trim();
}

function codePoint(value, original) {
  return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : original;
}

function unescaped(text) {
  return text.replace(/\\(u\{[0-9a-fA-F]+\}|U[0-9a-fA-F]{8}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[nrtbfv0]|.)/g, (all, code) => {
    if (code[0] === 'U' && code.length === 9) return codePoint(Number.parseInt(code.slice(1), 16), all);
    if (code[0] === 'u' && code.length > 1) return codePoint(Number.parseInt(code.replace(/[u{}]/g, ''), 16), all);
    if (code[0] === 'x' && code.length === 3) return String.fromCharCode(Number.parseInt(code.slice(1), 16));
    return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' }[code] ?? code;
  }).replace(/&(quot|apos|amp|lt|gt|#\d+|#x[0-9a-fA-F]+);/g, (all, name) => {
    if (name[0] === '#') return codePoint(name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1)), all);
    return { quot: '"', apos: "'", amp: '&', lt: '<', gt: '>' }[name];
  });
}

const CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.py', '.sh', '.bash', '.zsh', '.rs', '.sql', '.go', '.rb', '.java', '.kt', '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php', '.swift', '.lua', '.pl']);
const DATA_EXTENSIONS = new Set(['.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.env', '.properties', '.txt', '.md', '.markdown', '.csv', '.tsv', '.xml', '.html', '.htm', '.svg']);

function entryNature(path, content) {
  const ext = extname(normalizeString(path)).toLowerCase();
  if (typeof content === 'string' && content.startsWith('#!')) return 'code';
  if (CODE_EXTENSIONS.has(ext)) return 'code';
  if (DATA_EXTENSIONS.has(ext) || basename(normalizeString(path)).startsWith('.env')) return 'data';
  return 'unknown';
}

function natureMismatches(projection) {
  const found = [];
  for (const key of ['new_code_entries', 'parameters', 'resources']) {
    for (const entry of Array.isArray(projection?.[key]) ? projection[key] : []) {
      const nature = entryNature(entry?.path, entry?.content);
      if (key === 'new_code_entries' ? nature === 'data' : nature === 'code') found.push({ code: 'entry_nature_mismatch', field: `${key}:${normalizeString(entry?.path)}` });
    }
  }
  return found;
}

function decisionExplanations(decision) {
  const content = decision?.content && typeof decision.content === 'object' ? decision.content : decision;
  return [decision?.reason, content?.sole_constraint, ...(Array.isArray(journalOptions(decision)) ? journalOptions(decision).map((option) => option?.reason) : [])]
    .filter((text) => typeof text === 'string' && folded(text));
}

function decisionMarks(decisions) {
  const reasons = [];
  const titles = new Set();
  const ids = new Set();
  for (const decision of Array.isArray(decisions) ? decisions : []) {
    if (normalizeString(decision?.id)) ids.add(normalizeString(decision.id));
    reasons.push(...decisionExplanations(decision).map(folded));
    const options = journalOptions(decision);
    for (const option of Array.isArray(options) ? options : []) {
      if (typeof option?.title === 'string' && option.title.trim()) titles.add(folded(option.title));
    }
  }
  return { reasons, titles, ids, copies: decisionCopies(decisions) };
}

function unquoted(text) {
  const value = text.trim().replace(/[,;]$/, '').trim();
  return /^(["'`]).*\1$/s.test(value) ? value.slice(1, -1) : value;
}

function walkFacts(value, keys, facts) {
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (!Array.isArray(value)) facts.push({ keys, value: key, key: true, siblings: value });
      walkFacts(child, Array.isArray(value) ? keys : [...keys, key], facts);
    }
  } else facts.push({ keys, value });
}

function quoteOpens(text, at) {
  const before = text.slice(0, at).replace(/\s+$/, '');
  return before === '' || /[-?:,[{]$/.test(before) || /(^|\s)[&!][^\s,[\]{}]*$/.test(before);
}

function uncommented(text) {
  let quote = null;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (quote) {
      if (char === '\\' && quote === '"') at++;
      else if (char === quote && quote === "'" && text[at + 1] === "'") at++;
      else if (char === quote) quote = null;
    } else if ((char === '"' || char === "'") && quoteOpens(text, at)) quote = char;
    else if (char === '#' && (at === 0 || /\s/.test(text[at - 1]))) return text.slice(0, at);
  }
  return text;
}

function flowDepth(text) {
  let depth = 0;
  let quote = null;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (quote) {
      if (char === '\\' && quote === '"') at++;
      else if (char === quote && quote === "'" && text[at + 1] === "'") at++;
      else if (char === quote) quote = null;
    } else if ((char === '"' || char === "'") && quoteOpens(text, at)) quote = char;
    else if (char === '#' && (at === 0 || /\s/.test(text[at - 1]))) while (at + 1 < text.length && text[at + 1] !== '\n') at++;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') depth--;
  }
  return quote ? depth + 1 : depth;
}

const YAML_UNCERTAIN = new Error('yaml_uncertain');
const YAML_PLAIN_START = /^(?![-?:](\s|$))[^,[\]{}#&*!|>'"%@`\s]/;
const YAML_DOCUMENT_MARK = /^(---|\.\.\.)(\s|$)/;
const YAML_BOOLEANS = new Map([...['yes', 'Yes', 'YES', 'true', 'True', 'TRUE', 'on', 'On', 'ON'].map((word) => [word, true]), ...['no', 'No', 'NO', 'false', 'False', 'FALSE', 'off', 'Off', 'OFF'].map((word) => [word, false])]);
const YAML_ESCAPES = { 0: '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029' };
const YAML_MAX_NODES = 100000;

function yamlUncertain() {
  throw YAML_UNCERTAIN;
}

const YAML_INT = /^(?:[-+]?0b[0-1_]+|[-+]?0[0-7_]+|[-+]?(?:0|[1-9][0-9_]*)|[-+]?0x[0-9a-fA-F_]+|[-+]?[1-9][0-9_]*(?::[0-5]?[0-9])+)$/;
const YAML_FLOAT = /^(?:[-+]?(?:[0-9][0-9_]*)\.[0-9_]*(?:[eE][-+][0-9]+)?|\.[0-9][0-9_]*(?:[eE][-+][0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

function yamlSexagesimal(digits) {
  return digits.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

function yamlPlain(text) {
  if (YAML_BOOLEANS.has(text)) return YAML_BOOLEANS.get(text);
  if (/^(~|null|Null|NULL|)$/.test(text)) return null;
  if (YAML_INT.test(text)) {
    const sign = text[0] === '-' ? -1 : 1;
    const digits = text.replace(/_/g, '').replace(/^[-+]/, '');
    if (digits === '0') return 0;
    if (digits.startsWith('0b')) return sign * Number.parseInt(digits.slice(2), 2);
    if (digits.startsWith('0x')) return sign * Number.parseInt(digits.slice(2), 16);
    if (digits.startsWith('0')) return sign * Number.parseInt(digits.slice(1), 8);
    return sign * (digits.includes(':') ? yamlSexagesimal(digits) : Number(digits));
  }
  if (YAML_FLOAT.test(text)) {
    const sign = text[0] === '-' ? -1 : 1;
    const digits = text.replace(/_/g, '').replace(/^[-+]/, '').toLowerCase();
    if (digits === '.inf') return sign * Infinity;
    if (digits === '.nan') return Number.NaN;
    return sign * (digits.includes(':') ? yamlSexagesimal(digits.split('.')[0]) + Number(`0.${digits.split('.')[1] || 0}`) : Number(digits));
  }
  return text;
}

function yamlFold(lines) {
  let out = lines[0].replace(/[ \t]+$/, '');
  let breaks = 0;
  for (const line of lines.slice(1)) {
    const text = line.trim();
    if (!text) { breaks++; continue; }
    out += breaks ? '\n'.repeat(breaks) : ' ';
    out += text;
    breaks = 0;
  }
  return out;
}

function yamlDefine(target, key, value) {
  if (key === '<<' || Object.prototype.hasOwnProperty.call(target, key)) yamlUncertain();
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function yamlTagged(tag, value, raw) {
  if (!tag) return value;
  if (tag === '!!str') return typeof value === 'string' ? value : (raw ?? yamlUncertain());
  if (tag === '!!map') return value && typeof value === 'object' && !Array.isArray(value) ? value : yamlUncertain();
  if (tag === '!!seq') return Array.isArray(value) ? value : yamlUncertain();
  const text = raw ?? (typeof value === 'string' ? value : null);
  const resolved = text === null ? value : yamlPlain(text);
  if (tag === '!!bool' && typeof resolved === 'boolean') return resolved;
  if (tag === '!!null' && resolved === null) return resolved;
  if (tag === '!!int' && Number.isInteger(resolved)) return resolved;
  if (tag === '!!float' && typeof resolved === 'number') return resolved;
  return yamlUncertain();
}

function yamlNodes(value, seen = new Map()) {
  if (!value || typeof value !== 'object') return 1;
  if (seen.has(value)) return seen.get(value);
  let count = 1;
  for (const child of Object.values(value)) {
    count += yamlNodes(child, seen);
    if (count > YAML_MAX_NODES) yamlUncertain();
  }
  seen.set(value, count);
  return count;
}

function parseYaml(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const anchors = new Map();
  let row = 0;
  const blank = (line) => /^\s*(#.*)?$/.test(line);
  const skip = () => { while (row < lines.length && blank(lines[row])) row++; };
  const indentOf = (line) => {
    const indent = line.match(/^ */)[0].length;
    if (line[indent] === '\t') yamlUncertain();
    return indent;
  };
  const flowParse = (source) => {
    let at = 0;
    const space = () => {
      while (at < source.length) {
        if (/\s/.test(source[at])) at++;
        else if (source[at] === '#' && (at === 0 || /\s/.test(source[at - 1]))) while (at < source.length && source[at] !== '\n') at++;
        else break;
      }
    };
    const quoted = (quote) => {
      let out = '';
      let kept = 0;
      at++;
      for (;;) {
        if (at >= source.length) yamlUncertain();
        const char = source[at++];
        if (char === quote) {
          if (quote === "'" && source[at] === "'") { out += "'"; at++; continue; }
          return out;
        }
        if (quote === '"' && char === '\\') {
          const code = source[at++];
          if (code === '\n') { while (/[ \t]/.test(source[at] ?? '')) at++; kept = out.length; continue; }
          const width = { x: 2, u: 4, U: 8 }[code];
          if (width) {
            const hex = source.slice(at, at + width);
            if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== width || Number.parseInt(hex, 16) > 0x10ffff) yamlUncertain();
            out += String.fromCodePoint(Number.parseInt(hex, 16));
            at += width;
          } else if (Object.prototype.hasOwnProperty.call(YAML_ESCAPES, code)) out += YAML_ESCAPES[code];
          else yamlUncertain();
          kept = out.length;
          continue;
        }
        if (char === '\n') {
          out = out.slice(0, kept) + out.slice(kept).replace(/[ \t]+$/, '');
          let breaks = 0;
          for (;;) {
            while (/[ \t]/.test(source[at] ?? '')) at++;
            if (source[at] !== '\n') break;
            breaks++;
            at++;
          }
          out += breaks ? '\n'.repeat(breaks) : ' ';
          kept = out.length;
          continue;
        }
        out += char;
      }
    };
    const plain = () => {
      const begin = at;
      if (!YAML_PLAIN_START.test(source.slice(at))) yamlUncertain();
      while (at < source.length && !/[,[\]{}]/.test(source[at])
        && !(source[at] === ':' && /[\s,[\]{}]|^$/.test(source[at + 1] ?? ''))
        && !(source[at] === '#' && /\s/.test(source[at - 1]))) at++;
      const raw = yamlFold(source.slice(begin, at).trim().split('\n'));
      if (!raw) yamlUncertain();
      return raw;
    };
    const node = () => {
      space();
      let anchor = null;
      let tag = null;
      for (let props = source.slice(at).match(/^([&!])([^\s,[\]{}]*)/); props; props = source.slice(at).match(/^([&!])([^\s,[\]{}]*)/)) {
        if (props[1] === '&') {
          if (!props[2] || anchor !== null) yamlUncertain();
          anchor = props[2];
        } else {
          if (tag !== null) yamlUncertain();
          tag = props[0];
        }
        at += props[0].length;
        space();
      }
      let out;
      let raw;
      const open = source[at];
      if (open === '*') {
        const alias = source.slice(at).match(/^\*([^\s,[\]{}]+)/);
        if (!alias || anchor !== null || tag !== null || !anchors.has(alias[1])) yamlUncertain();
        at += alias[0].length;
        return anchors.get(alias[1]);
      }
      if (open === '{' || open === '[') {
        const close = open === '{' ? '}' : ']';
        out = open === '{' ? {} : [];
        at++;
        for (;;) {
          space();
          if (source[at] === close) { at++; break; }
          if (source[at] === '?' && /\s/.test(source[at + 1] ?? '')) yamlUncertain();
          const key = node();
          space();
          let value = null;
          let pair = open === '{';
          if (source[at] === ':') {
            at++;
            pair = true;
            space();
            if (![',', '}', ']'].includes(source[at])) value = node();
          }
          if (pair && key && typeof key === 'object') yamlUncertain();
          if (open === '{') yamlDefine(out, String(key), value);
          else if (pair) { const single = {}; yamlDefine(single, String(key), value); out.push(single); }
          else out.push(key);
          space();
          if (source[at] === ',') at++;
          else if (source[at] !== close) yamlUncertain();
        }
      } else if (open === '"' || open === "'") out = quoted(open);
      else { raw = plain(); out = yamlPlain(raw); }
      out = yamlTagged(tag, out, raw);
      if (anchor !== null) anchors.set(anchor, out);
      return out;
    };
    const value = node();
    space();
    if (at !== source.length) yamlUncertain();
    return value;
  };
  const keyOf = (content) => {
    if (content[0] === '"' || content[0] === "'") {
      let at = 1;
      for (; at < content.length; at++) {
        if (content[0] === '"' && content[at] === '\\') at++;
        else if (content[at] === content[0] && content[0] === "'" && content[at + 1] === "'") at++;
        else if (content[at] === content[0]) break;
      }
      if (at >= content.length) return null;
      const colon = content.slice(at + 1).match(/^[ \t]*:(\s|$)/);
      return colon ? { key: String(flowParse(content.slice(0, at + 1))), rest: content.slice(at + 1 + colon[0].length) } : null;
    }
    if (/^\?(\s|$)/.test(content)) yamlUncertain();
    if (!YAML_PLAIN_START.test(content)) return null;
    const cut = uncommented(content);
    const colon = cut.search(/:(\s|$)/);
    if (colon <= 0) return null;
    const key = cut.slice(0, colon).trimEnd();
    return { key: String(yamlPlain(key)), rest: cut.slice(colon + 1) };
  };
  const flowFrom = (first, parent) => {
    let joined = first;
    while (flowDepth(joined) > 0) {
      row++;
      if (row >= lines.length) yamlUncertain();
      if (lines[row].trim() && indentOf(lines[row]) <= parent) yamlUncertain();
      joined += `\n${lines[row]}`;
    }
    row++;
    return flowParse(joined);
  };
  const plainFrom = (first, parent) => {
    if (!YAML_PLAIN_START.test(first) || /:(\s|$)/.test(first)) yamlUncertain();
    const parts = [first];
    let ended = uncommented(lines[row]) !== lines[row];
    row++;
    let pending = 0;
    while (!ended && row < lines.length) {
      const line = lines[row];
      if (!line.trim()) { pending++; row++; continue; }
      if (YAML_DOCUMENT_MARK.test(line) || line.trim()[0] === '#' || indentOf(line) <= parent) break;
      const text = uncommented(line).trim();
      if (/:(\s|$)/.test(text)) yamlUncertain();
      for (; pending > 0; pending--) parts.push('');
      parts.push(text);
      ended = text !== line.trim();
      row++;
    }
    const raw = yamlFold(parts);
    return { value: yamlPlain(raw), raw };
  };
  const blockScalar = (header, parent) => {
    const form = header.match(/^([|>])(?:([1-9])([-+]?)|([-+])([1-9]?))?$/);
    if (!form) yamlUncertain();
    const increment = Number(form[2] || form[5] || 0);
    const chomp = form[3] || form[4] || '';
    row++;
    const body = [];
    let indent = increment ? Math.max(parent + 1, 1) + increment - 1 : null;
    while (row < lines.length) {
      const line = lines[row];
      if (!line.trim()) { body.push(''); row++; continue; }
      const at = indentOf(line);
      if (indent === null) {
        if (at <= parent) break;
        indent = at;
      }
      if (at < indent) break;
      body.push(line.slice(indent));
      row++;
    }
    let trailing = 0;
    while (body.length > 0 && body.at(-1) === '') { body.pop(); trailing++; }
    let out = '';
    if (form[1] === '|') out = body.join('\n');
    else {
      let breaks = 0;
      let previous = null;
      for (const line of body) {
        if (line === '') { breaks++; continue; }
        const normal = !/^[ \t]/.test(line);
        if (previous === null) out = '\n'.repeat(breaks) + line;
        else out += (normal && previous ? (breaks ? '\n'.repeat(breaks) : ' ') : '\n'.repeat(breaks + 1)) + line;
        previous = normal;
        breaks = 0;
      }
    }
    if (body.length === 0) return '';
    if (chomp === '-') return out;
    return chomp === '+' ? `${out}\n${'\n'.repeat(trailing)}` : `${out}\n`;
  };
  const value = (rest, parent, sequenceAtParent) => {
    let text = uncommented(rest).trim();
    let anchor = null;
    let tag = null;
    for (let props = text.match(/^([&!])([^\s,[\]{}]*)(\s+|$)/); props; props = text.match(/^([&!])([^\s,[\]{}]*)(\s+|$)/)) {
      if (props[1] === '&') {
        if (!props[2] || anchor !== null) yamlUncertain();
        anchor = props[2];
      } else {
        if (tag !== null) yamlUncertain();
        tag = `${props[1]}${props[2]}`;
      }
      text = text.slice(props[0].length);
    }
    let out;
    let raw;
    if (!text) {
      row++;
      out = block(parent + 1, sequenceAtParent ? parent : null);
    } else if (text[0] === '|' || text[0] === '>') out = blockScalar(text, parent);
    else if (text[0] === '*') {
      const alias = text.match(/^\*([^\s,[\]{}]+)$/);
      if (!alias || anchor !== null || tag !== null || !anchors.has(alias[1])) yamlUncertain();
      row++;
      return anchors.get(alias[1]);
    } else if ('{["\''.includes(text[0])) out = flowFrom(text, parent);
    else ({ value: out, raw } = plainFrom(text, parent));
    out = yamlTagged(tag, out, raw);
    if (anchor !== null) anchors.set(anchor, out);
    return out;
  };
  const mapping = (indent) => {
    const out = {};
    for (;;) {
      skip();
      if (row >= lines.length || YAML_DOCUMENT_MARK.test(lines[row])) break;
      const at = indentOf(lines[row]);
      if (at < indent) break;
      if (at > indent) yamlUncertain();
      const content = lines[row].slice(at);
      if (/^-(\s|$)/.test(content)) break;
      const pair = keyOf(content);
      if (!pair) yamlUncertain();
      yamlDefine(out, pair.key, value(pair.rest, indent, true));
    }
    return out;
  };
  const sequence = (indent) => {
    const out = [];
    for (;;) {
      skip();
      if (row >= lines.length || YAML_DOCUMENT_MARK.test(lines[row])) break;
      const at = indentOf(lines[row]);
      if (at < indent) break;
      if (at > indent) yamlUncertain();
      const content = lines[row].slice(at);
      if (!/^-(\s|$)/.test(content)) break;
      const rest = content.slice(1);
      const lead = rest.match(/^ */)[0].length;
      const inner = rest.slice(lead);
      if (inner[0] === '\t') yamlUncertain();
      if (!uncommented(inner).trim()) { out.push(value('', indent, false)); continue; }
      const column = at + 1 + lead;
      if (/^-(\s|$)/.test(inner)) { lines[row] = ' '.repeat(column) + inner; out.push(sequence(column)); continue; }
      if (keyOf(inner)) { lines[row] = ' '.repeat(column) + inner; out.push(mapping(column)); continue; }
      out.push(value(inner, indent, false));
    }
    return out;
  };
  const block = (minimum, sequenceIndent = null) => {
    skip();
    if (row >= lines.length || YAML_DOCUMENT_MARK.test(lines[row])) return null;
    const at = indentOf(lines[row]);
    const content = lines[row].slice(at);
    const dash = /^-(\s|$)/.test(content);
    if (sequenceIndent !== null && at === sequenceIndent && dash) return sequence(at);
    if (at < minimum) return null;
    if (dash) return sequence(at);
    if (keyOf(content)) return mapping(at);
    return value(content, minimum - 1, false);
  };
  try {
    const docs = [];
    for (;;) {
      skip();
      if (row >= lines.length) break;
      if (lines[row][0] === '%') yamlUncertain();
      if (/^\.\.\.(\s|$)/.test(lines[row])) { row++; continue; }
      if (/^---(\s|$)/.test(lines[row])) {
        const rest = lines[row].slice(3);
        if (uncommented(rest).trim()) docs.push(value(rest, -1, false));
        else { row++; docs.push(block(0)); }
      } else docs.push(block(0));
      skip();
      if (row < lines.length && !YAML_DOCUMENT_MARK.test(lines[row])) yamlUncertain();
    }
    for (const doc of docs) yamlNodes(doc);
    return { ok: true, docs };
  } catch {
    return { ok: false, docs: [] };
  }
}

function yamlUnescaped(text) {
  return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|\r?\n[ \t]*|.)/g, (all, code) => {
    if (code[0] === '\r' || code[0] === '\n') return '';
    if (code.length > 1) return codePoint(Number.parseInt(code.slice(1), 16), all);
    return Object.prototype.hasOwnProperty.call(YAML_ESCAPES, code) ? YAML_ESCAPES[code] : all;
  });
}

function yamlNature(path) {
  return /\.ya?ml$/i.test(normalizeString(path) ?? '');
}

function structuredFacts(text) {
  const facts = [];
  const trees = [];
  const parsed = parseJson(text);
  if (parsed.ok) walkFacts(parsed.value, [], facts);
  for (const line of unescaped(text).split(/\r\n|\r|\n/)) {
    const assign = line.trim().match(/^([\p{L}\p{N}_.$-]+)\s*=\s*(.*)$/u);
    if (assign) facts.push({ keys: [assign[1]], value: unquoted(assign[2]) });
  }
  const yaml = parseYaml(text);
  for (const doc of yaml.docs) {
    if (doc && typeof doc === 'object') trees.push(doc);
    walkFacts(doc, [], facts);
  }
  return { facts, trees, unsure: yaml.ok ? [] : [text] };
}

function namesTitle(value, titles) {
  return (typeof value === 'string' && titles.has(folded(value)))
    || (Array.isArray(value) && value.some((item) => typeof item === 'string' && titles.has(folded(item))));
}

function choiceFact(fact, marks) {
  if (fact.line) return false;
  const keys = fact.keys.map((key) => String(key).trim());
  const value = typeof fact.value === 'string' ? fact.value : String(fact.value);
  if (!fact.key && marks.titles.has(folded(value)) && keys.some((key) => CHOICE_KEY.test(key) || marks.ids.has(key))) return true;
  const last = keys.at(-1);
  return !fact.key && last !== undefined && marks.titles.has(folded(last))
    && (typeof fact.value === 'boolean' || fact.value === 0 || fact.value === 1 || CHOICE_WORD.test(value.trim()));
}

function selectionProjection(value, marks) {
  if (!value || typeof value !== 'object') return false;
  if (!Array.isArray(value)) {
    const entries = Object.entries(value);
    const naming = entries.filter(([, child]) => namesTitle(child, marks.titles));
    const refersToDecision = entries.some(([key, child]) => marks.ids.has(key.trim()) || (typeof child === 'string' && marks.ids.has(child.trim())));
    if (naming.length > 0 && (entries.some(([key, child]) => typeof child === 'boolean' && CHOICE_KEY.test(key)) || refersToDecision)) return true;
  }
  return Object.values(value).some((child) => selectionProjection(child, marks));
}

function holdsReason(view, reason) {
  let at = view.indexOf(reason);
  while (at >= 0) {
    const before = view[at - 1] ?? ' ';
    const after = view[at + reason.length] ?? ' ';
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    at = view.indexOf(reason, at + 1);
  }
  return false;
}

function disclosesDecision(text, marks, code = false, path = null) {
  if (typeof text !== 'string' || text.length === 0) return false;
  const { facts, trees, unsure } = structuredFacts(text);
  const decoded = [text, unescaped(text), yamlUnescaped(text)];
  const views = [...decoded, ...facts.map((fact) => String(fact.value))].map(folded);
  if (views.some((view) => marks.reasons.some((reason) => holdsReason(view, reason)))) return 'decision_copy_exposed';
  const parsed = parseJson(text);
  const values = parsed.ok ? [parsed.value, ...trees] : trees;
  const visit = (value) => marks.copies.has(canonicalJson(value))
    || (Boolean(value) && typeof value === 'object' && Object.values(value).some(visit));
  if (values.some(visit)) return 'decision_copy_exposed';
  if (code) return false;
  if (facts.some((fact) => choiceFact(fact, marks)) || values.some((value) => selectionProjection(value, marks))) return 'decision_copy_exposed';
  if (unsure.length > 0 && yamlNature(path)) return 'decision_structure_indeterminate';
  const compact = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const named = decoded.map(compact).join('\n');
  const lowered = decoded.join('\n').toLowerCase();
  if (unsure.length > 0 && [...marks.titles, ...marks.ids].some((mark) => (compact(mark) ? named.includes(compact(mark)) : lowered.includes(mark.toLowerCase())))) return 'decision_structure_indeterminate';
  return false;
}

function blindDisclosures(projection, decisions) {
  const marks = decisionMarks(decisions);
  const found = [];
  const problem = disclosesDecision(projection?.problem_statement, marks);
  if (problem) found.push({ kind: problem, field: 'problem_statement' });
  for (const key of ['old_code_entries', 'new_code_entries', 'parameters', 'resources']) {
    for (const entry of Array.isArray(projection?.[key]) ? projection[key] : []) {
      const kind = disclosesDecision(entry?.content, marks, key.endsWith('code_entries') && entryNature(entry?.path, entry?.content) === 'code', entry?.path);
      if (kind) found.push({ kind, field: `${key}:${normalizeString(entry?.path)}` });
    }
  }
  return found;
}

function decisionCopies(decisions) {
  const copies = new Set();
  for (const decision of Array.isArray(decisions) ? decisions : []) {
    if (!decision || typeof decision !== 'object') continue;
    copies.add(canonicalJson(decision));
    const options = journalOptions(decision);
    if (Array.isArray(options) && options.length > 0) {
      copies.add(canonicalJson(options));
      for (const option of options) {
        if (option && typeof option === 'object') copies.add(canonicalJson(option));
        if (typeof option?.reason === 'string' && option.reason.trim()) copies.add(canonicalJson(option.reason));
      }
    }
  }
  return copies;
}


function journalOptions(value) {
  return value?.content?.options ?? value?.options;
}

function claimsDecisionLog(text) {
  const parsed = parseJson(text);
  const value = parsed.value;
  return parsed.ok && Boolean(value) && typeof value === 'object' && !Array.isArray(value) && typeof value.schema === 'string' && DECISION_LOG_SCHEMA.test(value.schema);
}

function isDecisionLog(text) {
  return claimsDecisionLog(text) && conforms(JSON.parse(text), PDD_DECISION_SCHEMA.revision);
}

function normalizePosixPath(value) {
  let out = normalizeString(value).replaceAll('\\', '/');
  while (out.startsWith('./')) out = out.slice(2);
  return out;
}

function isAllowedWithheldPath(rawPath) {
  const path = normalizePosixPath(rawPath);
  if (!path || path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return false;
  const parts = path.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return false;
  const base = basename(path).toLowerCase();
  if (AGENT_INSTRUCTION_FILES.has(base)) return false;
  const ext = extname(base);
  if (ext === '.json') return /^docs\/decisions\/[^/]+\/\d+\.json$/.test(path);
  if (!ALLOWED_WITHHELD_EXTENSIONS.has(ext)) return false;
  if (parts.length === 1) {
    return ALLOWED_WITHHELD_ROOT_FILES.has(base) || base.endsWith('.decision.md');
  }
  const lowerPath = path.toLowerCase();
  if (ALLOWED_WITHHELD_PREFIXES.some((prefix) => lowerPath.startsWith(prefix))) {
    return true;
  }
  return false;
}

function isModeExecutable(mode) {
  const text = normalizeString(mode);
  if (!text || text === '0') return false;
  const parsed = Number.parseInt(text, 8);
  if (Number.isNaN(parsed)) return false;
  return (parsed & 0o111) !== 0;
}

function isStaleFlag(obj) {
  return obj !== null && typeof obj === 'object' && obj.stale !== undefined && obj.stale !== false;
}

const GIT_MAX_BUFFER = 64 * 1024 * 1024;

export const FORBIDDEN_BLIND_KEYS = new Set([
  'decisions',
  'decision_records',
  'rationale',
  'justifications',
  'justification',
  'author_rationale',
  'author_egm_inventory',
  'egm_inventory',
  'egm_list',
  'issue_pr_context',
  'issue_body',
  'issue_ref',
  'issue_comments',
  'pr_body',
  'pr_ref',
  'pr_comments',
  'agent_a_verdict',
  'agent_b_verdict',
  'specialist_outputs',
  'sealed_specialists',
  'specialists',
  'rejected_reasons',
  'alternatives_narrative',
  'why',
  'author_intent',
  'decision_ref',
  'decision_refs',
  'consumer_proofs',
]);

export const FORBIDDEN_SPECIALIST_3_KEYS = new Set([
  'rationale',
  'justification',
  'justifications',
  'author_rationale',
  'alternatives',
  'alternatives_narrative',
  'why',
  'author_intent',
  'decision_ref',
  'decision_refs',
  'decisions',
  'decision_records',
  'rejected_reasons',
  'egm_inventory',
  'author_egm_inventory',
  'issue_pr_context',
  'issue_body',
  'pr_body',
]);

export const BLIND_CODE_CONTENT_PATHS = new Set([
  '$.old_code_entries[]',
  '$.new_code_entries[]',
  '$.parameters[]',
  '$.resources[]',
  '$.code_excerpt[]',
  '$.tests[]',
]);

const ISSUE_PR_URL_PATTERN = new RegExp('(?:(?:github\\.com|gitlab\\.com|bitbucket\\.org)\\/[^\\s"<>]+)?\\/(?:issues|pull|merge_requests|pull-requests)\\/\\d+', 'i');
const GENERIC_PR_ISSUE_REF_PATTERN = new RegExp('(?:^|[\\s(\\[])(?:(?:PR|MR|issue)\\s*#\\d+|[a-z0-9_.-]+\\/[a-z0-9_.-]+#\\d+)(?:[\\s.,;:!?\\])]|$)', 'i');
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export function canonicalize(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('non_finite_number_in_canonical_json');
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (typeof value === 'object') {
    const out = {};
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of keys) {
      if (value[key] !== undefined) {
        out[key] = canonicalize(value[key]);
      }
    }
    return out;
  }
  throw new TypeError(`unsupported_canonical_type:${typeof value}`);
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

function normalizeString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeForLeak(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ').trim();
}

function decodePercentSequences(value) {
  return String(value).replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      const bytes = [];
      for (let i = 0; i < run.length; i += 3) {
        bytes.push(parseInt(run.slice(i + 1, i + 3), 16));
      }
      return Buffer.from(bytes).toString('utf8');
    }
  });
}

function isNonTrivialHexSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0{64}$/.test(value);
}

function isValidIsoTimestamp(value) {
  if (typeof value !== 'string' || !ISO_TIMESTAMP_PATTERN.test(value)) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

function isNonEmptySubstantiveObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length === 0) {
    return false;
  }
  for (const key of keys) {
    const entry = value[key];
    if (typeof entry === 'string' && entry.trim().length > 0) return true;
    if (Array.isArray(entry) && entry.length > 0) return true;
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && Object.keys(entry).length > 0) return true;
    if (typeof entry === 'number' || typeof entry === 'boolean') return true;
  }
  return false;
}

function hasValidSealContent(role, phase, content) {
  if (!isNonEmptySubstantiveObject(content)) {
    return false;
  }
  if (role === 'agent-b' && phase === 'blind_counter_analysis') {
    return Array.isArray(content.decision_points)
      && content.decision_points.length > 0
      && content.decision_points.every((item) => (
        (typeof item === 'string' && item.trim().length > 0)
        || (item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length > 0)
      ));
  }
  return true;
}

function isSimulatedFlag(obj) {
  return obj !== null && typeof obj === 'object' && obj.simulated !== undefined && obj.simulated !== false;
}

function allowedCandidateRevisions(snapshot) {
  return new Set([
    snapshot?.snapshot_digest,
    snapshot?.tree_digest,
    snapshot?.git_tree_oid,
  ].filter(Boolean));
}

function allowedSnapshotRevisions(snapshot) {
  return new Set([
    snapshot?.snapshot_digest,
    snapshot?.tree_digest,
    snapshot?.git_tree_oid,
    snapshot?.base_sha,
  ].filter(Boolean));
}

function normalizeWithheldFromBlind(items) {
  if (!Array.isArray(items)) return [];
  return [...items]
    .map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.invalid === true) {
        return { invalid: true, path: '', sha256: '', reason: '' };
      }
      const out = {
        path: normalizeString(entry.path),
        sha256: normalizeString(entry.sha256),
        reason: normalizeString(entry.reason),
      };
      if (Object.prototype.hasOwnProperty.call(entry, 'content') || entry.has_content === true) {
        out.has_content = true;
      }
      return out;
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function validateWithheldFromBlind(snapshot) {
  const errors = [];
  const entries = Array.isArray(snapshot.withheld_from_blind) ? snapshot.withheld_from_blind : [];
  const exposedPaths = new Set(
    (Array.isArray(snapshot.new_code_entries) ? snapshot.new_code_entries : [])
      .concat(Array.isArray(snapshot.parameters) ? snapshot.parameters : [])
      .concat(Array.isArray(snapshot.resources) ? snapshot.resources : [])
      .map((entry) => normalizePosixPath(entry?.path))
      .filter(Boolean),
  );
  const modeByPath = new Map();
  for (const change of (Array.isArray(snapshot.effective_changes) ? snapshot.effective_changes : [])) {
    const p = normalizePosixPath(change?.path);
    if (p) modeByPath.set(p, normalizeString(change?.mode_after));
  }
  for (const file of (Array.isArray(snapshot.files) ? snapshot.files : [])) {
    const p = normalizePosixPath(file?.path);
    if (p && !modeByPath.has(p)) modeByPath.set(p, normalizeString(file?.mode));
  }
  const seen = new Set();
  for (const entry of entries) {
    if (entry.invalid || !entry.path) {
      errors.push({ code: 'invalid_withheld_entry', field: 'withheld_from_blind' });
      continue;
    }
    if (entry.has_content) {
      errors.push({ code: 'withheld_entry_must_not_embed_content', field: entry.path });
      continue;
    }
    const normPath = normalizePosixPath(entry.path);
    if (seen.has(normPath)) {
      errors.push({ code: 'duplicate_withheld_path', field: entry.path });
      continue;
    }
    seen.add(normPath);
    if (!isAllowedWithheldPath(normPath)) {
      errors.push({ code: 'withheld_path_not_allowlisted', field: entry.path });
      continue;
    }
    if (isModeExecutable(modeByPath.get(normPath))) {
      errors.push({ code: 'withheld_file_executable', field: entry.path });
      continue;
    }
    if (!VALID_WITHHELD_REASONS.has(entry.reason)) {
      errors.push({ code: 'invalid_withheld_reason', field: entry.path });
      continue;
    }
    if (!isNonTrivialHexSha256(entry.sha256)) {
      errors.push({ code: 'invalid_withheld_sha256', field: entry.path });
      continue;
    }
    if (exposedPaths.has(normPath)) {
      errors.push({ code: 'withheld_path_also_exposed', field: entry.path });
    }
  }
  return { ok: errors.length === 0, errors };
}

function sortByPath(items) {
  return [...items].sort((a, b) => {
    const pa = String(a?.path ?? a?.old_path ?? '');
    const pb = String(b?.path ?? b?.old_path ?? '');
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  });
}

function sortEffectiveChanges(items) {
  return [...items].sort((a, b) => {
    const ka = `${a?.status ?? ''}:${a?.old_path ?? ''}:${a?.path ?? ''}`;
    const kb = `${b?.status ?? ''}:${b?.old_path ?? ''}:${b?.path ?? ''}`;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

function extractSubstantiveIssuePr(issuePrContext) {
  if (!issuePrContext || typeof issuePrContext !== 'object') {
    return {
      issue_ref: '',
      issue_body: '',
      pr_ref: '',
      pr_body: '',
      substantive_comments: [],
    };
  }
  const comments = Array.isArray(issuePrContext.comments) ? issuePrContext.comments : [];
  const substantiveComments = comments
    .filter((comment) => {
      if (!comment || typeof comment !== 'object') return false;
      const kind = normalizeString(comment.kind).toLowerCase();
      if (kind === 'verdict' || kind === 'ack' || kind === 'acknowledgement' || kind === 'non_substantive') {
        return false;
      }
      return comment.substantive === true || kind === 'requirement' || kind === 'decision' || kind === 'substantive';
    })
    .map((comment) => ({
      id: normalizeString(comment.id),
      kind: normalizeString(comment.kind),
      text: typeof comment.text === 'string' ? comment.text : '',
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    issue_ref: normalizeString(issuePrContext.issue_ref),
    issue_body: typeof issuePrContext.issue_body === 'string' ? issuePrContext.issue_body : '',
    pr_ref: normalizeString(issuePrContext.pr_ref),
    pr_body: typeof issuePrContext.pr_body === 'string' ? issuePrContext.pr_body : '',
    substantive_comments: substantiveComments,
  };
}

function normalizeRepoState(repoState) {
  const src = repoState && typeof repoState === 'object' ? repoState : {};
  return {
    tracked_modified: sortByPath(Array.isArray(src.tracked_modified) ? src.tracked_modified : []),
    staged: sortByPath(Array.isArray(src.staged) ? src.staged : []),
    untracked: sortByPath(Array.isArray(src.untracked) ? src.untracked : []),
    deleted: sortByPath(Array.isArray(src.deleted) ? src.deleted : []),
    renamed: sortByPath(Array.isArray(src.renamed) ? src.renamed : []),
    generated: sortByPath(Array.isArray(src.generated) ? src.generated : []),
  };
}

function normalizeToolBinding(binding) {
  const src = binding && typeof binding === 'object' ? binding : {};
  return {
    tool_name: normalizeString(src.tool_name) || TOOL_NAME,
    tool_version: normalizeString(src.tool_version) || DEFAULT_TOOL_VERSION,
    rule_sha256: normalizeString(src.rule_sha256),
    analyzer_versions: src.analyzer_versions && typeof src.analyzer_versions === 'object' && !Array.isArray(src.analyzer_versions)
      ? canonicalize(src.analyzer_versions)
      : {},
  };
}

function validateToolBinding(binding, expectedRuleSha256 = '') {
  const errors = [];
  const norm = normalizeToolBinding(binding);
  if (!isNonTrivialHexSha256(norm.rule_sha256)) {
    errors.push({ code: 'missing_or_invalid_rule_sha256', field: 'tool_binding.rule_sha256' });
  } else if (expectedRuleSha256 && norm.rule_sha256 !== expectedRuleSha256) {
    errors.push({ code: 'unexpected_rule_sha256', field: 'tool_binding.rule_sha256' });
  }
  const entries = Object.entries(norm.analyzer_versions ?? {});
  if (entries.length === 0) {
    errors.push({ code: 'missing_analyzer_versions', field: 'tool_binding.analyzer_versions' });
  } else {
    for (const [key, version] of entries) {
      if (!normalizeString(key) || typeof version !== 'string' || !version.trim()) {
        errors.push({ code: 'invalid_analyzer_version', field: `tool_binding.analyzer_versions.${key}` });
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function normalizeWriteTracking(writeTracking) {
  if (!writeTracking || typeof writeTracking !== 'object' || Array.isArray(writeTracking)) {
    return {
      status: 'unknown',
      sequence_count: 0,
      missing_versions: [],
      replay_proof_digest: '',
      replay_proof: null,
      base_sha: '',
      tree_digest: '',
      git_tree_oid: '',
      snapshot_digest: '',
      revision: '',
    };
  }
  const status = normalizeString(writeTracking.status) || 'unknown';
  const missingVersions = writeTracking.missing_versions === undefined
    ? []
    : writeTracking.missing_versions;
  const out = {
    status: VALID_WRITE_TRACKING_STATUSES.has(status) ? status : 'unknown',
    sequence_count: Number.isInteger(writeTracking.sequence_count) && writeTracking.sequence_count >= 0
      ? writeTracking.sequence_count
      : 0,
    missing_versions: missingVersions,
    replay_proof_digest: normalizeString(writeTracking.replay_proof_digest),
    replay_proof: writeTracking.replay_proof && typeof writeTracking.replay_proof === 'object' && !Array.isArray(writeTracking.replay_proof)
      ? canonicalize(writeTracking.replay_proof)
      : null,
    base_sha: normalizeString(writeTracking.base_sha),
    tree_digest: normalizeString(writeTracking.tree_digest),
    git_tree_oid: normalizeString(writeTracking.git_tree_oid),
    snapshot_digest: normalizeString(writeTracking.snapshot_digest),
    revision: normalizeString(writeTracking.revision),
  };
  if (Object.prototype.hasOwnProperty.call(writeTracking, 'simulated')) {
    out.simulated = writeTracking.simulated;
  }
  if (Object.prototype.hasOwnProperty.call(writeTracking, 'verdict_origin')) {
    out.verdict_origin = writeTracking.verdict_origin;
  }
  return out;
}

function validateWriteTracking(rawWriteTracking, snapshot, prefix = '') {
  const errors = [];
  let retroactiveForbidden = false;
  const wt = normalizeWriteTracking(rawWriteTracking);
  const tag = (code) => (prefix ? `${prefix}${code}` : code);
  const field = prefix ? 'current_snapshot.write_tracking' : 'snapshot.write_tracking';

  if (wt.status === 'lost_unproven' || wt.status === 'unknown') {
    retroactiveForbidden = true;
    errors.push({
      code: tag(wt.status === 'lost_unproven' ? 'write_sequence_lost_unproven' : 'write_sequence_unknown'),
      field,
    });
  }

  if (!Array.isArray(wt.missing_versions)) {
    retroactiveForbidden = true;
    errors.push({
      code: tag('invalid_missing_versions_type'),
      field: `${field}.missing_versions`,
    });
  } else if (wt.missing_versions.length > 0) {
    retroactiveForbidden = true;
    errors.push({
      code: tag('write_sequence_missing_versions'),
      field: `${field}.missing_versions`,
    });
  }

  if (wt.status === 'complete' || wt.status === 'replayed_proven') {
    if (isSimulatedFlag(rawWriteTracking)) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('simulated_write_tracking'),
        field: `${field}.simulated`,
      });
    }
    if (rawWriteTracking?.verdict_origin !== undefined && normalizeString(rawWriteTracking.verdict_origin) !== 'live') {
      retroactiveForbidden = true;
      errors.push({
        code: tag('non_live_write_tracking'),
        field: `${field}.verdict_origin`,
      });
    }
    if (!Number.isInteger(wt.sequence_count) || wt.sequence_count < 1) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('invalid_write_sequence_count'),
        field: `${field}.sequence_count`,
      });
    }
    if (!wt.base_sha) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('write_tracking_missing_base_sha'),
        field: `${field}.base_sha`,
      });
    } else if (wt.base_sha !== snapshot.base_sha) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('write_tracking_base_sha_mismatch'),
        field: `${field}.base_sha`,
      });
    }
    if (!wt.tree_digest) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('write_tracking_missing_tree_digest'),
        field: `${field}.tree_digest`,
      });
    } else if (wt.tree_digest !== snapshot.tree_digest) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('write_tracking_tree_mismatch'),
        field: `${field}.tree_digest`,
      });
    }
    if (snapshot.git_tree_oid) {
      if (!wt.git_tree_oid) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('write_tracking_missing_git_tree_oid'),
          field: `${field}.git_tree_oid`,
        });
      } else if (wt.git_tree_oid !== snapshot.git_tree_oid) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('write_tracking_git_tree_oid_mismatch'),
          field: `${field}.git_tree_oid`,
        });
      }
    } else if (wt.git_tree_oid) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('write_tracking_git_tree_oid_mismatch'),
        field: `${field}.git_tree_oid`,
      });
    }
    if (wt.snapshot_digest && wt.snapshot_digest !== snapshot.snapshot_digest) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('write_tracking_snapshot_mismatch'),
        field: `${field}.snapshot_digest`,
      });
    }
    if (wt.revision && !allowedSnapshotRevisions(snapshot).has(wt.revision)) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('write_tracking_revision_mismatch'),
        field: `${field}.revision`,
      });
    }
  }

  if (wt.status === 'replayed_proven') {
    if (!isNonTrivialHexSha256(wt.replay_proof_digest)) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('missing_or_invalid_replay_proof'),
        field: `${field}.replay_proof_digest`,
      });
    }
    if (!wt.replay_proof) {
      retroactiveForbidden = true;
      errors.push({
        code: tag('missing_replay_proof_artifact'),
        field: `${field}.replay_proof`,
      });
    } else {
      const rp = wt.replay_proof;
      if (isSimulatedFlag(rp)) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('simulated_replay_proof'),
          field: `${field}.replay_proof.simulated`,
        });
      }
      const rpOrigin = normalizeString(rp.verdict_origin);
      if (!rpOrigin) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('replay_proof_missing_origin'),
          field: `${field}.replay_proof.verdict_origin`,
        });
      } else if (rpOrigin !== 'live') {
        retroactiveForbidden = true;
        errors.push({
          code: tag('non_live_replay_proof'),
          field: `${field}.replay_proof.verdict_origin`,
        });
      }
      if (rp.evidence_kind !== undefined && normalizeString(rp.evidence_kind).toLowerCase() !== 'measured') {
        retroactiveForbidden = true;
        errors.push({
          code: tag('replay_proof_not_measured'),
          field: `${field}.replay_proof.evidence_kind`,
        });
      }
      const versions = Array.isArray(rp.versions) ? rp.versions : [];
      const seenVersionIds = new Set();
      let duplicateVersion = false;
      let simulatedVersion = false;
      let nonLiveVersion = false;
      const versionsValid = versions.length >= 2 && versions.every((v) => {
        if (!v || typeof v !== 'object') return false;
        if (isSimulatedFlag(v)) {
          simulatedVersion = true;
          return false;
        }
        if (v.verdict_origin !== undefined && normalizeString(v.verdict_origin) !== 'live') {
          nonLiveVersion = true;
          return false;
        }
        const vid = normalizeString(v.version);
        if (!vid || !isNonTrivialHexSha256(v.sha256)) return false;
        if (seenVersionIds.has(vid)) {
          duplicateVersion = true;
          return false;
        }
        seenVersionIds.add(vid);
        return true;
      });
      if (simulatedVersion) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('simulated_replay_proof_version'),
          field: `${field}.replay_proof.versions`,
        });
      }
      if (nonLiveVersion) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('non_live_replay_proof_version'),
          field: `${field}.replay_proof.versions`,
        });
      }
      if (duplicateVersion) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('duplicate_replay_proof_versions'),
          field: `${field}.replay_proof.versions`,
        });
      } else if (!versionsValid && !simulatedVersion && !nonLiveVersion) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('invalid_replay_proof_versions'),
          field: `${field}.replay_proof.versions`,
        });
      }
      if (wt.sequence_count !== versions.length) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('replay_proof_count_mismatch'),
          field: `${field}.sequence_count`,
        });
      }
      if (rp.base_sha !== snapshot.base_sha || rp.tree_digest !== snapshot.tree_digest) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('replay_proof_revision_mismatch'),
          field: `${field}.replay_proof`,
        });
      }
      if ((snapshot.git_tree_oid || rp.git_tree_oid) && normalizeString(rp.git_tree_oid) !== (snapshot.git_tree_oid ?? '')) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('replay_proof_git_tree_oid_mismatch'),
          field: `${field}.replay_proof.git_tree_oid`,
        });
      }
      const computedDigest = sha256Hex(canonicalJson(rp));
      if (wt.replay_proof_digest && computedDigest !== wt.replay_proof_digest) {
        retroactiveForbidden = true;
        errors.push({
          code: tag('replay_proof_digest_mismatch'),
          field: `${field}.replay_proof_digest`,
        });
      }
    }
  }

  return { ok: errors.length === 0, errors, retroactiveForbidden };
}

function computeTreePayload(snapshotLike) {
  const repoState = normalizeRepoState(snapshotLike.repo_state);
  const gitTreeOid = normalizeString(snapshotLike.git_tree_oid);
  if (gitTreeOid) {
    return {
      base_sha: normalizeString(snapshotLike.base_sha),
      git_tree_oid: gitTreeOid,
      effective_changes: sortEffectiveChanges(Array.isArray(snapshotLike.effective_changes) ? snapshotLike.effective_changes : []),
      files: sortByPath(Array.isArray(snapshotLike.files) ? snapshotLike.files : []),
      generated: repoState.generated,
    };
  }
  return {
    base_sha: normalizeString(snapshotLike.base_sha),
    repo_state: repoState,
    files: sortByPath(Array.isArray(snapshotLike.files) ? snapshotLike.files : []),
  };
}

export function createSnapshot(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('snapshot_input_must_be_object');
  }
  const baseSha = normalizeString(input.base_sha);
  if (!baseSha) {
    throw new TypeError('snapshot_missing_base_sha');
  }

  const repoState = normalizeRepoState(input.repo_state);
  const gitTreeOid = normalizeString(input.git_tree_oid);
  const effectiveChanges = sortEffectiveChanges(Array.isArray(input.effective_changes) ? input.effective_changes : []);
  const files = sortByPath(Array.isArray(input.files) ? input.files : []);
  const decisions = Array.isArray(input.decisions) ? input.decisions : [];
  const authorEgmInventory = input.author_egm_inventory ?? null;
  const rules = input.rules && typeof input.rules === 'object' ? input.rules : {};
  const toolBinding = normalizeToolBinding(input.tool_binding);
  const issuePrSubstantive = extractSubstantiveIssuePr(input.issue_pr_context);
  const dependencies = input.dependencies ?? [];
  const problemStatement = typeof input.problem_statement === 'string' ? input.problem_statement : '';
  const oldCodeEntries = Array.isArray(input.old_code_entries) ? input.old_code_entries : [];
  const newCodeEntries = Array.isArray(input.new_code_entries) ? input.new_code_entries : [];
  const codeEntryMismatches = Array.isArray(input.code_entry_mismatches) ? input.code_entry_mismatches : [];
  const parameters = Array.isArray(input.parameters) ? input.parameters : [];
  const resources = Array.isArray(input.resources) ? input.resources : [];
  const withheldFromBlind = normalizeWithheldFromBlind(input.withheld_from_blind);
  const tests = Array.isArray(input.tests) ? input.tests : [];
  const contracts = Array.isArray(input.contracts) ? input.contracts : [];
  const manifest = input.manifest && typeof input.manifest === 'object' ? input.manifest : {};
  const consumerProofs = Array.isArray(input.consumer_proofs) ? input.consumer_proofs : [];
  const writeTracking = normalizeWriteTracking(input.write_tracking);
  const author = input.author && typeof input.author === 'object' ? canonicalize(input.author) : null;
  const gateResult = input.gate_result && typeof input.gate_result === 'object' && !Array.isArray(input.gate_result)
    ? canonicalize(input.gate_result)
    : null;

  const treeDigest = sha256Hex(canonicalJson(computeTreePayload({
    base_sha: baseSha,
    git_tree_oid: gitTreeOid,
    effective_changes: effectiveChanges,
    repo_state: repoState,
    files,
  })));

  const assiette = {
    schema_version: SCHEMA_VERSION,
    base_sha: baseSha,
    tree_digest: treeDigest,
    author_digest: sha256Hex(canonicalJson(author)),
    decisions_digest: sha256Hex(canonicalJson(decisions)),
    author_egm_inventory_digest: sha256Hex(canonicalJson(authorEgmInventory)),
    rules_digest: sha256Hex(canonicalJson({ rules, rule_sha256: toolBinding.rule_sha256 })),
    issue_pr_substantive_digest: sha256Hex(canonicalJson(issuePrSubstantive)),
    dependencies_digest: sha256Hex(canonicalJson(dependencies)),
    problem_statement_digest: sha256Hex(canonicalJson(problemStatement)),
    old_code_entries_digest: sha256Hex(canonicalJson(oldCodeEntries)),
    new_code_entries_digest: sha256Hex(canonicalJson(newCodeEntries)),
    code_entry_mismatches_digest: sha256Hex(canonicalJson(codeEntryMismatches)),
    parameters_digest: sha256Hex(canonicalJson(parameters)),
    resources_digest: sha256Hex(canonicalJson(resources)),
    withheld_from_blind_digest: sha256Hex(canonicalJson(withheldFromBlind)),
    contracts_digest: sha256Hex(canonicalJson(contracts)),
    tests_digest: sha256Hex(canonicalJson(tests)),
    manifest_digest: sha256Hex(canonicalJson(manifest)),
    consumer_proofs_digest: sha256Hex(canonicalJson(consumerProofs)),
    write_tracking_digest: sha256Hex(canonicalJson(writeTracking)),
    gate_result_digest: sha256Hex(canonicalJson(gateResult)),
    tool_binding_digest: sha256Hex(canonicalJson(toolBinding)),
  };

  const assietteDigest = sha256Hex(canonicalJson(assiette));

  return {
    schema_version: SCHEMA_VERSION,
    base_sha: baseSha,
    git_tree_oid: gitTreeOid,
    effective_changes: effectiveChanges,
    tree_digest: treeDigest,
    assiette_digest: assietteDigest,
    snapshot_digest: assietteDigest,
    assiette,
    repo_state: repoState,
    files,
    tool_binding: toolBinding,
    write_tracking: writeTracking,
    gate_result: gateResult,
    author,
    problem_statement: problemStatement,
    old_code_entries: oldCodeEntries,
    new_code_entries: newCodeEntries,
    code_entry_mismatches: codeEntryMismatches,
    parameters,
    resources,
    withheld_from_blind: withheldFromBlind,
    tests,
    contracts,
    dependencies,
    manifest,
    consumer_proofs: consumerProofs,
    rules,
    decisions,
    author_egm_inventory: authorEgmInventory,
    issue_pr_context: input.issue_pr_context && typeof input.issue_pr_context === 'object'
      ? input.issue_pr_context
      : null,
  };
}

export function verifySnapshotDigest(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== 'object') {
    return { ok: false, errors: [{ code: 'invalid_snapshot', field: 'snapshot' }] };
  }
  if (!snapshot.base_sha || !snapshot.assiette || typeof snapshot.assiette !== 'object') {
    return { ok: false, errors: [{ code: 'invalid_snapshot_structure', field: 'snapshot' }] };
  }

  const checkDigest = (code, field, expected, actual) => {
    if (actual !== expected) {
      errors.push({ code, field });
    }
  };

  const expectedTreeDigest = sha256Hex(canonicalJson(computeTreePayload(snapshot)));
  if (snapshot.tree_digest !== expectedTreeDigest || snapshot.assiette.tree_digest !== expectedTreeDigest) {
    errors.push({ code: 'tree_digest_mismatch', field: 'tree_digest' });
  }

  const toolBinding = normalizeToolBinding(snapshot.tool_binding);
  checkDigest('author_digest_mismatch', 'assiette.author_digest', sha256Hex(canonicalJson(snapshot.author ?? null)), snapshot.assiette.author_digest);
  checkDigest('decisions_digest_mismatch', 'assiette.decisions_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.decisions) ? snapshot.decisions : [])), snapshot.assiette.decisions_digest);
  checkDigest('author_egm_inventory_digest_mismatch', 'assiette.author_egm_inventory_digest', sha256Hex(canonicalJson(snapshot.author_egm_inventory ?? null)), snapshot.assiette.author_egm_inventory_digest);
  checkDigest('rules_digest_mismatch', 'assiette.rules_digest', sha256Hex(canonicalJson({ rules: snapshot.rules && typeof snapshot.rules === 'object' ? snapshot.rules : {}, rule_sha256: toolBinding.rule_sha256 })), snapshot.assiette.rules_digest);
  checkDigest('issue_pr_digest_mismatch', 'assiette.issue_pr_substantive_digest', sha256Hex(canonicalJson(extractSubstantiveIssuePr(snapshot.issue_pr_context))), snapshot.assiette.issue_pr_substantive_digest);
  checkDigest('tool_binding_digest_mismatch', 'assiette.tool_binding_digest', sha256Hex(canonicalJson(toolBinding)), snapshot.assiette.tool_binding_digest);
  checkDigest('dependencies_digest_mismatch', 'assiette.dependencies_digest', sha256Hex(canonicalJson(snapshot.dependencies ?? [])), snapshot.assiette.dependencies_digest);
  checkDigest('problem_statement_digest_mismatch', 'assiette.problem_statement_digest', sha256Hex(canonicalJson(typeof snapshot.problem_statement === 'string' ? snapshot.problem_statement : '')), snapshot.assiette.problem_statement_digest);
  checkDigest('old_code_entries_digest_mismatch', 'assiette.old_code_entries_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.old_code_entries) ? snapshot.old_code_entries : [])), snapshot.assiette.old_code_entries_digest);
  checkDigest('new_code_entries_digest_mismatch', 'assiette.new_code_entries_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.new_code_entries) ? snapshot.new_code_entries : [])), snapshot.assiette.new_code_entries_digest);
  checkDigest('code_entry_mismatches_digest_mismatch', 'assiette.code_entry_mismatches_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.code_entry_mismatches) ? snapshot.code_entry_mismatches : [])), snapshot.assiette.code_entry_mismatches_digest);
  checkDigest('parameters_digest_mismatch', 'assiette.parameters_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.parameters) ? snapshot.parameters : [])), snapshot.assiette.parameters_digest);
  checkDigest('resources_digest_mismatch', 'assiette.resources_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.resources) ? snapshot.resources : [])), snapshot.assiette.resources_digest);
  checkDigest('withheld_from_blind_digest_mismatch', 'assiette.withheld_from_blind_digest', sha256Hex(canonicalJson(normalizeWithheldFromBlind(snapshot.withheld_from_blind))), snapshot.assiette.withheld_from_blind_digest);
  checkDigest('contracts_digest_mismatch', 'assiette.contracts_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.contracts) ? snapshot.contracts : [])), snapshot.assiette.contracts_digest);
  checkDigest('tests_digest_mismatch', 'assiette.tests_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.tests) ? snapshot.tests : [])), snapshot.assiette.tests_digest);
  checkDigest('manifest_digest_mismatch', 'assiette.manifest_digest', sha256Hex(canonicalJson(snapshot.manifest && typeof snapshot.manifest === 'object' ? snapshot.manifest : {})), snapshot.assiette.manifest_digest);
  checkDigest('consumer_proofs_digest_mismatch', 'assiette.consumer_proofs_digest', sha256Hex(canonicalJson(Array.isArray(snapshot.consumer_proofs) ? snapshot.consumer_proofs : [])), snapshot.assiette.consumer_proofs_digest);
  checkDigest('write_tracking_digest_mismatch', 'assiette.write_tracking_digest', sha256Hex(canonicalJson(normalizeWriteTracking(snapshot.write_tracking))), snapshot.assiette.write_tracking_digest);
  checkDigest('gate_result_digest_mismatch', 'assiette.gate_result_digest', sha256Hex(canonicalJson(snapshot.gate_result && typeof snapshot.gate_result === 'object' && !Array.isArray(snapshot.gate_result) ? canonicalize(snapshot.gate_result) : null)), snapshot.assiette.gate_result_digest);

  const expectedAssietteDigest = sha256Hex(canonicalJson(snapshot.assiette));
  if (snapshot.assiette_digest !== expectedAssietteDigest || snapshot.snapshot_digest !== expectedAssietteDigest) {
    errors.push({ code: 'assiette_digest_mismatch', field: 'assiette_digest' });
  }

  return { ok: errors.length === 0, errors };
}

export function compareAssiette(beforeSnapshot, afterSnapshot) {
  const before = beforeSnapshot?.assiette ?? {};
  const after = afterSnapshot?.assiette ?? {};
  const trackedKeys = [
    'base_sha',
    'tree_digest',
    'author_digest',
    'decisions_digest',
    'author_egm_inventory_digest',
    'rules_digest',
    'issue_pr_substantive_digest',
    'dependencies_digest',
    'problem_statement_digest',
    'old_code_entries_digest',
    'new_code_entries_digest',
    'code_entry_mismatches_digest',
    'parameters_digest',
    'resources_digest',
    'withheld_from_blind_digest',
    'contracts_digest',
    'tests_digest',
    'manifest_digest',
    'consumer_proofs_digest',
    'write_tracking_digest',
    'gate_result_digest',
    'tool_binding_digest',
  ];
  const changedFields = [];
  for (const key of trackedKeys) {
    if (before[key] !== after[key]) {
      changedFields.push(key);
    }
  }
  const invalidates = changedFields.length > 0 || beforeSnapshot?.assiette_digest !== afterSnapshot?.assiette_digest;
  return {
    invalidates_verdicts: invalidates,
    loop_prevented: !invalidates,
    changed_fields: changedFields,
    before_digest: beforeSnapshot?.assiette_digest ?? '',
    after_digest: afterSnapshot?.assiette_digest ?? '',
  };
}

export function verifyIndependence(author, agentA, agentB, options = {}) {
  const errors = [];
  const warnings = [];
  const requireDistinctModelFamilies = Boolean(options.requireDistinctModelFamilies);

  const checkActor = (actor, label) => {
    if (!actor || typeof actor !== 'object') {
      errors.push({ code: 'missing_actor', field: label });
      return { identity_id: '', session_id: '', model_family: '' };
    }
    const identityId = normalizeString(actor.identity_id);
    const sessionId = normalizeString(actor.session_id);
    const modelFamily = normalizeString(actor.model_family).toLowerCase();
    if (!identityId) {
      errors.push({ code: 'missing_identity_id', field: `${label}.identity_id` });
    }
    if (!sessionId) {
      errors.push({ code: 'missing_session_id', field: `${label}.session_id` });
    }
    return { identity_id: identityId, session_id: sessionId, model_family: modelFamily };
  };

  const normAuthor = checkActor(author, 'author');
  const normA = checkActor(agentA, 'agent-a');
  const normB = checkActor(agentB, 'agent-b');

  if (normAuthor.identity_id && normA.identity_id && normAuthor.identity_id === normA.identity_id) {
    errors.push({ code: 'author_is_agent_a', field: 'agent-a.identity_id' });
  }
  if (normAuthor.identity_id && normB.identity_id && normAuthor.identity_id === normB.identity_id) {
    errors.push({ code: 'author_is_agent_b', field: 'agent-b.identity_id' });
  }
  if (normA.identity_id && normB.identity_id && normA.identity_id === normB.identity_id) {
    errors.push({ code: 'shared_reviewer_identity', field: 'identity_id' });
  }

  if (normAuthor.session_id && normA.session_id && normAuthor.session_id === normA.session_id) {
    errors.push({ code: 'author_session_reused_by_a', field: 'agent-a.session_id' });
  }
  if (normAuthor.session_id && normB.session_id && normAuthor.session_id === normB.session_id) {
    errors.push({ code: 'author_session_reused_by_b', field: 'agent-b.session_id' });
  }
  if (normA.session_id && normB.session_id && normA.session_id === normB.session_id) {
    errors.push({ code: 'shared_reviewer_session', field: 'session_id' });
  }

  let modelFamilyCheck = 'incomplete';
  let sameModelFamily = null;
  if (normA.model_family && normB.model_family) {
    sameModelFamily = normA.model_family === normB.model_family;
    modelFamilyCheck = sameModelFamily ? 'same_family' : 'distinct';
    if (sameModelFamily) {
      if (requireDistinctModelFamilies) {
        errors.push({ code: 'same_model_family_forbidden', field: 'model_family' });
      } else {
        warnings.push({ code: 'same_model_family_detected', field: 'model_family' });
      }
    }
  } else if (requireDistinctModelFamilies) {
    errors.push({ code: 'model_family_missing', field: 'model_family' });
  } else {
    warnings.push({ code: 'model_family_incomplete', field: 'model_family' });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    same_model_family: sameModelFamily,
    model_family_check: modelFamilyCheck,
  };
}

export function sealAnalysis(snapshot, params) {
  const integrity = verifySnapshotDigest(snapshot);
  if (!integrity.ok) {
    throw new Error(`cannot_seal_invalid_snapshot:${integrity.errors.map((e) => e.code).join(',')}`);
  }
  if (!params || typeof params !== 'object') {
    throw new TypeError('seal_params_must_be_object');
  }
  const role = normalizeString(params.role);
  if (!VALID_ROLES.has(role)) {
    throw new TypeError(`invalid_seal_role:${role}`);
  }
  const phase = normalizeString(params.phase) || (role === 'agent-b' ? 'blind_counter_analysis' : 'initial_analysis');
  const identityId = normalizeString(params.identity_id);
  const sessionId = normalizeString(params.session_id);
  if (!identityId || !sessionId) {
    throw new TypeError('seal_requires_identity_and_session');
  }
  const verdictOrigin = normalizeString(params.verdict_origin);
  if (!VALID_VERDICT_ORIGINS.has(verdictOrigin)) {
    throw new TypeError(`invalid_verdict_origin:${verdictOrigin}`);
  }
  const rawCycle = params.cycle === undefined ? 0 : params.cycle;
  if (!Number.isInteger(rawCycle) || rawCycle < 0) {
    throw new TypeError('invalid_seal_cycle');
  }
  const sealedAt = params.sealed_at === undefined ? new Date().toISOString() : normalizeString(params.sealed_at);
  if (!isValidIsoTimestamp(sealedAt)) {
    throw new TypeError('invalid_sealed_at');
  }
  const revision = normalizeString(params.revision);
  if (revision && !allowedSnapshotRevisions(snapshot).has(revision)) {
    throw new TypeError('seal_revision_mismatch');
  }
  const content = canonicalize(params.content);
  if (!hasValidSealContent(role, phase, content)) {
    throw new TypeError('seal_content_empty_or_incomplete');
  }
  const modelFamily = normalizeString(params.model_family).toLowerCase();

  const body = {
    schema_version: SCHEMA_VERSION,
    seal_type: 'task-review-seal',
    snapshot_digest: snapshot.snapshot_digest,
    tree_digest: snapshot.tree_digest,
    base_sha: snapshot.base_sha,
    git_tree_oid: snapshot.git_tree_oid ?? '',
    revision,
    cycle: rawCycle,
    tool_binding: normalizeToolBinding(snapshot.tool_binding),
    role,
    phase,
    identity_id: identityId,
    session_id: sessionId,
    model_family: modelFamily,
    verdict_origin: verdictOrigin,
    sealed_at: sealedAt,
    content,
  };

  return {
    ...body,
    seal_digest: sha256Hex(canonicalJson(body)),
  };
}

export function verifySeal(seal, snapshot, constraints = {}) {
  const errors = [];
  if (!seal || typeof seal !== 'object') {
    return { ok: false, errors: [{ code: 'missing_seal', field: 'seal' }] };
  }
  if (seal.seal_type !== 'task-review-seal') {
    errors.push({ code: 'invalid_seal_type', field: 'seal.seal_type' });
  }
  if (isSimulatedFlag(seal)) {
    errors.push({ code: 'simulated_seal_forbidden', field: 'seal.simulated' });
  }
  if (!normalizeString(seal.identity_id) || !normalizeString(seal.session_id)) {
    errors.push({ code: 'seal_missing_identity', field: 'seal.identity_id' });
  }
  const origin = normalizeString(seal.verdict_origin);
  if (!VALID_VERDICT_ORIGINS.has(origin)) {
    errors.push({ code: 'missing_or_invalid_verdict_origin', field: 'seal.verdict_origin' });
  }
  if (!isValidIsoTimestamp(seal.sealed_at)) {
    errors.push({ code: 'invalid_sealed_at', field: 'seal.sealed_at' });
  }
  if (!Number.isInteger(seal.cycle) || seal.cycle < 0) {
    errors.push({ code: 'invalid_seal_cycle', field: 'seal.cycle' });
  }
  if (!hasValidSealContent(seal.role, seal.phase, seal.content)) {
    errors.push({ code: 'seal_content_empty_or_incomplete', field: 'seal.content' });
  }

  const body = {
    schema_version: seal.schema_version,
    seal_type: seal.seal_type,
    snapshot_digest: seal.snapshot_digest,
    tree_digest: seal.tree_digest,
    base_sha: seal.base_sha,
    git_tree_oid: seal.git_tree_oid ?? '',
    revision: normalizeString(seal.revision),
    cycle: seal.cycle,
    tool_binding: normalizeToolBinding(seal.tool_binding),
    role: seal.role,
    phase: seal.phase,
    identity_id: seal.identity_id,
    session_id: seal.session_id,
    model_family: seal.model_family,
    verdict_origin: seal.verdict_origin,
    sealed_at: seal.sealed_at,
    content: canonicalize(seal.content),
  };

  const expectedDigest = sha256Hex(canonicalJson(body));
  if (seal.seal_digest !== expectedDigest) {
    errors.push({ code: 'seal_digest_tampered', field: 'seal.seal_digest' });
  }

  if (snapshot && typeof snapshot === 'object') {
    if (seal.snapshot_digest !== snapshot.snapshot_digest) {
      errors.push({ code: 'seal_snapshot_mismatch', field: 'seal.snapshot_digest' });
    }
    if (seal.tree_digest !== snapshot.tree_digest) {
      errors.push({ code: 'seal_tree_mismatch', field: 'seal.tree_digest' });
    }
    if (seal.base_sha !== snapshot.base_sha) {
      errors.push({ code: 'seal_base_sha_mismatch', field: 'seal.base_sha' });
    }
    if ((seal.git_tree_oid ?? '') !== (snapshot.git_tree_oid ?? '')) {
      errors.push({ code: 'seal_git_tree_oid_mismatch', field: 'seal.git_tree_oid' });
    }
    if (body.revision && !allowedSnapshotRevisions(snapshot).has(body.revision)) {
      errors.push({ code: 'seal_revision_mismatch', field: 'seal.revision' });
    }
    const expectedBinding = canonicalJson(normalizeToolBinding(snapshot.tool_binding));
    const sealBinding = canonicalJson(normalizeToolBinding(seal.tool_binding));
    if (sealBinding !== expectedBinding) {
      errors.push({ code: 'seal_tool_binding_mismatch', field: 'seal.tool_binding' });
    }
  }

  if (constraints.expectedRole && seal.role !== constraints.expectedRole) {
    errors.push({ code: 'seal_role_mismatch', field: 'seal.role' });
  }
  if (constraints.expectedPhase && seal.phase !== constraints.expectedPhase) {
    errors.push({ code: 'seal_phase_mismatch', field: 'seal.phase' });
  }
  if (constraints.expectedIdentity && seal.identity_id !== constraints.expectedIdentity) {
    errors.push({ code: 'seal_identity_mismatch', field: 'seal.identity_id' });
  }
  if (constraints.expectedSession && seal.session_id !== constraints.expectedSession) {
    errors.push({ code: 'seal_session_mismatch', field: 'seal.session_id' });
  }
  if (Number.isInteger(constraints.expectedCycle) && seal.cycle !== constraints.expectedCycle) {
    errors.push({ code: 'seal_cycle_mismatch', field: 'seal.cycle' });
  }

  return { ok: errors.length === 0, errors };
}

export function detectLeak(payload, options = {}) {
  const leaks = [];
  const rawSentinels = Array.isArray(options.sentinels) ? options.sentinels : [];
  const sentinels = rawSentinels
    .map((s) => (typeof s === 'string' ? s : ''))
    .filter((s) => s.length > 0)
    .map((s) => ({ raw: s, norm: normalizeForLeak(s) }));
  const forbiddenKeys = options.forbiddenKeys instanceof Set
    ? options.forbiddenKeys
    : new Set(Array.isArray(options.forbiddenKeys) ? options.forbiddenKeys : []);
  const forbidIssuePrLinks = Boolean(options.forbidIssuePrLinks);
  const opaqueContentPaths = options.opaqueContentPaths instanceof Set
    ? options.opaqueContentPaths
    : new Set(Array.isArray(options.opaqueContentPaths) ? options.opaqueContentPaths : []);
  const visited = new WeakSet();

  const scanString = (text, path, isOpaqueContent = false) => {
    const candidates = [text];
    const decoded = decodePercentSequences(text);
    if (decoded !== text) {
      candidates.push(decoded);
    }

    for (const candidate of candidates) {
      const norm = normalizeForLeak(candidate);
      for (const sentinel of sentinels) {
        if (candidate.includes(sentinel.raw) || (sentinel.norm.length > 0 && norm.includes(sentinel.norm))) {
          leaks.push({ kind: 'sentinel', path });
        }
      }
      if (forbidIssuePrLinks && !isOpaqueContent) {
        if (ISSUE_PR_URL_PATTERN.test(candidate)) {
          leaks.push({ kind: 'issue_pr_link', path });
        } else if (GENERIC_PR_ISSUE_REF_PATTERN.test(candidate)) {
          leaks.push({ kind: 'issue_pr_reference', path });
        }
      }
    }

    const trimmed = text.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmed);
        walk(parsed, `${path}<json>`, isOpaqueContent);
      } catch {
      }
    }
  };

  const walk = (node, path, inOpaqueContent = false) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      scanString(node, path, inOpaqueContent);
      return;
    }
    if (typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], `${path}[${i}]`, inOpaqueContent);
      }
      return;
    }

    for (const [key, value] of Object.entries(node)) {
      const nextPath = path ? `${path}.${key}` : key;
      const lowerKey = key.toLowerCase();
      if (!inOpaqueContent && forbiddenKeys.has(lowerKey)) {
        leaks.push({ kind: 'forbidden_key', path: nextPath, field: key });
      }
      scanString(key, `${nextPath}<key>`, inOpaqueContent);
      const childOpaque = inOpaqueContent || (opaqueContentPaths.has(path.replace(/\[\d+\]/g, '[]')) && lowerKey === 'content');
      walk(value, nextPath, childOpaque);
    }
  };

  walk(payload, '$', false);

  return {
    ok: leaks.length === 0,
    leaks,
  };
}

export function verifySpecialistOutput(specialistRole, output, options = {}) {
  if (specialistRole === 'specialist-3') {
    const check = detectLeak(output, {
      sentinels: options.sentinels ?? [],
      forbiddenKeys: FORBIDDEN_SPECIALIST_3_KEYS,
      forbidIssuePrLinks: true,
    });
    return {
      ok: check.ok,
      role: specialistRole,
      errors: check.leaks.map((leak) => ({
        code: `specialist_3_${leak.kind}`,
        field: leak.path,
      })),
    };
  }
  const check = detectLeak(output, {
    sentinels: options.sentinels ?? [],
    forbiddenKeys: new Set(),
    forbidIssuePrLinks: false,
  });
  return {
    ok: check.ok,
    role: specialistRole,
    errors: check.leaks.map((leak) => ({
      code: `${specialistRole}_${leak.kind}`,
      field: leak.path,
    })),
  };
}

function validateSpecialistsForDelivery(specialists, snapshot, parentOrigin, allowedRoles, sentinels, blockedActors = [], expectedCycle = undefined) {
  const errors = [];
  const verified = [];
  const blockedIds = new Set(blockedActors.map((a) => normalizeString(a?.identity_id)).filter(Boolean));
  const blockedSessions = new Set(blockedActors.map((a) => normalizeString(a?.session_id)).filter(Boolean));
  const seenSpecialistIds = new Set();
  const seenSpecialistSessions = new Set();
  for (const sp of specialists) {
    const spRole = normalizeString(sp?.role);
    const spCheck = verifySeal(sp, snapshot, { expectedCycle });
    if (!spCheck.ok || !allowedRoles.has(spRole)) {
      const cycleErr = spCheck.errors.find((err) => err.code === 'seal_cycle_mismatch');
      errors.push(cycleErr
        ? { code: 'specialist_cycle_mismatch', field: `${spRole || 'specialist'}.cycle` }
        : { code: 'invalid_specialist_seal', field: spRole || 'specialist' });
      continue;
    }
    const spId = normalizeString(sp?.identity_id);
    const spSession = normalizeString(sp?.session_id);
    if (blockedIds.has(spId)) {
      errors.push({
        code: 'specialist_shares_identity',
        field: `${spRole}.identity_id`,
      });
      continue;
    }
    if (blockedSessions.has(spSession)) {
      errors.push({
        code: 'specialist_shares_session',
        field: `${spRole}.session_id`,
      });
      continue;
    }
    if (seenSpecialistIds.has(spId)) {
      errors.push({
        code: 'duplicate_specialist_identity',
        field: `${spRole}.identity_id`,
      });
      continue;
    }
    if (seenSpecialistSessions.has(spSession)) {
      errors.push({
        code: 'duplicate_specialist_session',
        field: `${spRole}.session_id`,
      });
      continue;
    }
    seenSpecialistIds.add(spId);
    seenSpecialistSessions.add(spSession);
    if (parentOrigin === 'live' && sp.verdict_origin !== 'live') {
      errors.push({
        code: 'trial_specialist_in_live_review',
        field: `${spRole}.verdict_origin`,
      });
      continue;
    }
    const outCheck = verifySpecialistOutput(spRole, sp.content, { sentinels });
    if (!outCheck.ok) {
      errors.push(...outCheck.errors);
      continue;
    }
    verified.push(sp);
  }
  return { ok: errors.length === 0, errors, verified };
}

function validateChangedCoverage(snapshot) {
  const errors = [];
  const effectiveChanges = Array.isArray(snapshot.effective_changes) ? snapshot.effective_changes : [];
  const newPaths = new Set(
    (Array.isArray(snapshot.new_code_entries) ? snapshot.new_code_entries : [])
      .concat(Array.isArray(snapshot.parameters) ? snapshot.parameters : [])
      .concat(Array.isArray(snapshot.resources) ? snapshot.resources : [])
      .map((entry) => normalizeString(entry?.path))
      .filter(Boolean),
  );
  const oldPaths = new Set(
    (Array.isArray(snapshot.old_code_entries) ? snapshot.old_code_entries : [])
      .map((entry) => normalizeString(entry?.path))
      .filter(Boolean),
  );

  const withheldPaths = new Set(
    (Array.isArray(snapshot.withheld_from_blind) ? snapshot.withheld_from_blind : [])
      .filter((entry) => entry && !entry.invalid && !entry.has_content && VALID_WITHHELD_REASONS.has(entry.reason) && isNonTrivialHexSha256(entry.sha256) && isAllowedWithheldPath(entry.path))
      .map((entry) => normalizePosixPath(entry.path))
      .filter(Boolean),
  );

  if (effectiveChanges.length > 0) {
    for (const change of effectiveChanges) {
      const status = normalizeString(change?.status);
      const path = normalizeString(change?.path);
      const oldPath = normalizeString(change?.old_path);
      if (status !== 'D' && path && !newPaths.has(path) && !withheldPaths.has(path)) {
        errors.push({ code: 'missing_new_code_entry_coverage', field: path });
      }
      if ((status === 'M' || status === 'D' || status === 'R') && (oldPath || path)) {
        const refPath = oldPath || path;
        if (!oldPaths.has(refPath) && !withheldPaths.has(refPath) && !(withheldPaths.has(path) && isAllowedWithheldPath(refPath))) {
          errors.push({ code: 'missing_old_code_entry_coverage', field: refPath });
        }
      }
    }
  } else {
    const files = Array.isArray(snapshot.files) ? snapshot.files : [];
    for (const file of files) {
      const kind = normalizeString(file?.change_kind);
      const path = normalizeString(file?.path);
      if (kind !== 'deleted' && path && !newPaths.has(path) && !withheldPaths.has(path)) {
        errors.push({ code: 'missing_new_code_entry_coverage', field: path });
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function makeBlindProjection(snapshot) {
  return {
    schema_version: SCHEMA_VERSION,
    target: 'agent-b-blind',
    snapshot_digest: snapshot.snapshot_digest,
    tree_digest: snapshot.tree_digest,
    base_sha: snapshot.base_sha,
    tool_binding: snapshot.tool_binding,
    problem_statement: snapshot.problem_statement,
    old_code_entries: snapshot.old_code_entries,
    new_code_entries: snapshot.new_code_entries,
    parameters: snapshot.parameters,
    resources: snapshot.resources,
    withheld_from_blind: normalizeWithheldFromBlind(snapshot.withheld_from_blind),
  };
}

export function buildAgentInputBundle(snapshot, options = {}) {
  const integrity = verifySnapshotDigest(snapshot);
  if (!integrity.ok) {
    return { ok: false, bundle: null, errors: integrity.errors };
  }
  const target = normalizeString(options.target);
  const sentinels = Array.isArray(options.sentinels) ? options.sentinels : [];
  const allowTrial = Boolean(options.allow_trial);
  const authorActor = options.author ?? snapshot.author ?? null;
  if (options.author && snapshot.author) {
    if (normalizeString(options.author.identity_id) !== normalizeString(snapshot.author.identity_id)
      || normalizeString(options.author.session_id) !== normalizeString(snapshot.author.session_id)) {
      return {
        ok: false,
        bundle: null,
        errors: [{ code: 'author_snapshot_mismatch', field: 'author' }],
      };
    }
  }
  let bundle = null;
  let leakOptions = { sentinels, forbiddenKeys: new Set(), forbidIssuePrLinks: false };

  if (target === 'agent-b-blind') {
    bundle = makeBlindProjection(snapshot);
    const exposedLogs = ['old_code_entries', 'new_code_entries', 'parameters', 'resources']
      .flatMap((key) => (Array.isArray(bundle[key]) ? bundle[key] : [])
        .filter((entry) => typeof entry?.content === 'string')
        .filter((entry) => isDecisionDocument(normalizeString(entry.path), entry.content))
        .map((entry) => ({ code: 'decision_log_in_blind_input', field: `${key}:${normalizeString(entry.path)}` })))
      .concat(blindDisclosures(bundle, snapshot.decisions).map(({ kind, field }) => ({ code: kind === 'decision_copy_exposed' ? 'decision_copy_in_blind_input' : kind, field })))
      .concat((Array.isArray(snapshot.code_entry_mismatches) ? snapshot.code_entry_mismatches : [])
        .filter((mismatch) => ['withheld_file_consumed', 'withheld_file_in_product', 'withheld_file_code', 'withheld_file_executable', 'withheld_file_shebang', 'withheld_file_mismatch'].includes(mismatch?.kind))
        .map((mismatch) => ({ code: `blind_blocked_${mismatch.kind}`, field: normalizeString(mismatch.path) })))
      .concat((Array.isArray(snapshot.code_entry_mismatches) ? snapshot.code_entry_mismatches : [])
        .filter((mismatch) => ['new_code_entry_mismatch', 'old_code_entry_mismatch'].includes(mismatch?.kind))
        .map((mismatch) => ({ code: `blind_blocked_${mismatch.kind}`, field: normalizeString(mismatch.path) })))
      .concat(natureMismatches(bundle))
      .concat(validateChangedCoverage(snapshot).errors.map((error) => ({ code: `blind_blocked_${error.code}`, field: error.field })));
    if (exposedLogs.length > 0) {
      return { ok: false, bundle: null, errors: exposedLogs };
    }
    leakOptions = {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
      opaqueContentPaths: BLIND_CODE_CONTENT_PATHS,
    };
  } else if (target === 'agent-b-reconcile') {
    const sealCheck = verifySeal(options.seal, snapshot, {
      expectedRole: 'agent-b',
      expectedPhase: 'blind_counter_analysis',
      expectedCycle: options.expected_cycle,
    });
    if (!sealCheck.ok) {
      return {
        ok: false,
        bundle: null,
        errors: sealCheck.errors.map((err) => ({
          code: `reconcile_blocked_${err.code}`,
          field: err.field,
        })),
      };
    }
    if (options.seal.verdict_origin !== 'live' && !allowTrial) {
      return {
        ok: false,
        bundle: null,
        errors: [{ code: 'reconcile_blocked_trial_seal', field: 'seal.verdict_origin' }],
      };
    }
    const unbound = (Array.isArray(snapshot.code_entry_mismatches) ? snapshot.code_entry_mismatches : [])
      .filter((mismatch) => ['decision_log_unbound', 'decision_log_exposed', 'decision_copy_exposed', 'decision_structure_indeterminate', 'withheld_file_code', 'withheld_file_mismatch', 'withheld_file_consumed', 'withheld_file_in_product'].includes(mismatch?.kind))
      .concat(blindDisclosures(makeBlindProjection(snapshot), snapshot.decisions).map(({ kind, field }) => ({ kind, path: field })));
    if (unbound.length > 0) {
      return {
        ok: false,
        bundle: null,
        errors: unbound.map((mismatch) => ({ code: `reconcile_blocked_${mismatch.kind}`, field: normalizeString(mismatch.path) })),
      };
    }
    const effectiveCycle = Number.isInteger(options.expected_cycle) ? options.expected_cycle : options.seal.cycle;
    const specialists = Array.isArray(options.sealed_specialists) ? options.sealed_specialists : [];
    const allowedB = new Set(['specialist-1', 'specialist-2', 'specialist-3', 'specialist-4']);
    const blockedActors = [options.seal];
    if (authorActor) blockedActors.push(authorActor);
    const spResult = validateSpecialistsForDelivery(specialists, snapshot, options.seal.verdict_origin, allowedB, sentinels, blockedActors, effectiveCycle);
    if (!spResult.ok) {
      return { ok: false, bundle: null, errors: spResult.errors };
    }
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'agent-b-reconcile',
      snapshot_digest: snapshot.snapshot_digest,
      tree_digest: snapshot.tree_digest,
      base_sha: snapshot.base_sha,
      tool_binding: snapshot.tool_binding,
      sealed_analysis_digest: options.seal.seal_digest,
      sealed_analysis: options.seal.content,
      decisions: snapshot.decisions,
      author_egm_inventory: snapshot.author_egm_inventory,
      issue_pr_context: snapshot.issue_pr_context,
      consumer_proofs: snapshot.consumer_proofs,
      sealed_specialists: spResult.verified,
    };
  } else if (target === 'agent-a') {
    const specialists = Array.isArray(options.sealed_specialists) ? options.sealed_specialists : [];
    let verifiedSpecialists = [];
    if (specialists.length > 0) {
      const sealCheck = verifySeal(options.seal, snapshot, {
        expectedRole: 'agent-a',
        expectedCycle: options.expected_cycle,
      });
      if (!sealCheck.ok) {
        return {
          ok: false,
          bundle: null,
          errors: [{ code: 'agent_a_specialists_require_seal', field: 'seal' }],
        };
      }
      if (options.seal.verdict_origin !== 'live' && !allowTrial) {
        return {
          ok: false,
          bundle: null,
          errors: [{ code: 'agent_a_blocked_trial_seal', field: 'seal.verdict_origin' }],
        };
      }
      const effectiveCycle = Number.isInteger(options.expected_cycle) ? options.expected_cycle : options.seal.cycle;
      const allowedA = new Set(['specialist-2', 'specialist-3', 'specialist-4']);
      const blockedActors = [options.seal];
      if (authorActor) blockedActors.push(authorActor);
      const spResult = validateSpecialistsForDelivery(specialists, snapshot, options.seal.verdict_origin, allowedA, sentinels, blockedActors, effectiveCycle);
      if (!spResult.ok) {
        return { ok: false, bundle: null, errors: spResult.errors };
      }
      verifiedSpecialists = spResult.verified;
    }
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'agent-a',
      snapshot_digest: snapshot.snapshot_digest,
      tree_digest: snapshot.tree_digest,
      base_sha: snapshot.base_sha,
      tool_binding: snapshot.tool_binding,
      files: snapshot.files,
      repo_state: snapshot.repo_state,
      rules: snapshot.rules,
      old_code_entries: snapshot.old_code_entries,
      new_code_entries: snapshot.new_code_entries,
      parameters: snapshot.parameters,
      resources: snapshot.resources,
      tests: snapshot.tests,
      contracts: snapshot.contracts,
      manifest: snapshot.manifest,
      consumer_proofs: snapshot.consumer_proofs,
      sealed_specialists: verifiedSpecialists,
    };
  } else if (target === 'specialist-1') {
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'specialist-1',
      snapshot_digest: snapshot.snapshot_digest,
      new_code_entries: snapshot.new_code_entries,
    };
    leakOptions = {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
      opaqueContentPaths: BLIND_CODE_CONTENT_PATHS,
    };
  } else if (target === 'specialist-2') {
    const entryId = normalizeString(options.entry_id);
    if (!entryId) {
      return {
        ok: false,
        bundle: null,
        errors: [{ code: 'missing_entry_id', field: 'entry_id' }],
      };
    }
    const matching = snapshot.decisions.filter((d) => normalizeString(d?.id) === entryId);
    if (matching.length !== 1) {
      return {
        ok: false,
        bundle: null,
        errors: [{ code: 'entry_not_unique_or_missing', field: 'entry_id' }],
      };
    }
    const entry = matching[0];
    const codeExcerpt = options.code_excerpt ?? snapshot.new_code_entries.filter((c) => {
      const targetFiles = Array.isArray(entry.files) ? entry.files : [];
      return targetFiles.includes(c.path);
    });
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'specialist-2',
      snapshot_digest: snapshot.snapshot_digest,
      entry_id: entryId,
      decision_entry: entry,
      code_excerpt: codeExcerpt,
    };
    leakOptions = {
      sentinels,
      forbiddenKeys: new Set(['agent_a_verdict', 'agent_b_verdict', 'author_egm_inventory', 'issue_pr_context', 'sealed_specialists']),
      forbidIssuePrLinks: false,
      opaqueContentPaths: BLIND_CODE_CONTENT_PATHS,
    };
  } else if (target === 'specialist-3') {
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'specialist-3',
      snapshot_digest: snapshot.snapshot_digest,
      old_code_entries: snapshot.old_code_entries,
      new_code_entries: snapshot.new_code_entries,
    };
    leakOptions = {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
      opaqueContentPaths: BLIND_CODE_CONTENT_PATHS,
    };
  } else if (target === 'specialist-4') {
    bundle = {
      schema_version: SCHEMA_VERSION,
      target: 'specialist-4',
      snapshot_digest: snapshot.snapshot_digest,
      problem_statement: snapshot.problem_statement,
      tests: snapshot.tests,
    };
    leakOptions = {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
      opaqueContentPaths: BLIND_CODE_CONTENT_PATHS,
    };
  } else {
    return {
      ok: false,
      bundle: null,
      errors: [{ code: 'unknown_bundle_target', field: 'target' }],
    };
  }

  const leakCheck = detectLeak(bundle, leakOptions);
  if (!leakCheck.ok) {
    return {
      ok: false,
      bundle: null,
      errors: leakCheck.leaks.map((leak) => ({
        code: `leak_${leak.kind}`,
        field: leak.path,
      })),
    };
  }

  return { ok: true, bundle, errors: [] };
}

export function validateTextProofs(consumerProofs, snapshot = null) {
  const errors = [];
  const list = Array.isArray(consumerProofs) ? consumerProofs : [];
  for (const proof of list) {
    const id = normalizeString(proof?.id) || 'unnamed_proof';
    if (isSimulatedFlag(proof)) {
      errors.push({ code: 'simulated_consumer_proof', field: `${id}.simulated` });
      continue;
    }
    const origin = normalizeString(proof?.verdict_origin);
    if (!origin) {
      errors.push({ code: 'consumer_proof_missing_origin', field: `${id}.verdict_origin` });
      continue;
    }
    if (origin !== 'live') {
      errors.push({ code: 'non_live_consumer_proof', field: `${id}.verdict_origin` });
      continue;
    }
    const evidenceKind = normalizeString(proof?.evidence_kind).toLowerCase();
    if (evidenceKind !== 'measured') {
      errors.push({ code: 'consumer_proof_not_measured', field: `${id}.evidence_kind` });
      continue;
    }
    if (snapshot && typeof snapshot === 'object') {
      const hasCandidateBinding = (proof?.tree_digest !== undefined && normalizeString(proof.tree_digest).length > 0)
        || (proof?.git_tree_oid !== undefined && normalizeString(proof.git_tree_oid).length > 0)
        || (proof?.snapshot_digest !== undefined && normalizeString(proof.snapshot_digest).length > 0)
        || (proof?.revision !== undefined && allowedCandidateRevisions(snapshot).has(normalizeString(proof.revision)));
      if (!hasCandidateBinding) {
        errors.push({ code: 'consumer_proof_missing_candidate_binding', field: id });
        continue;
      }
      if (proof?.base_sha !== undefined && normalizeString(proof.base_sha) !== snapshot.base_sha) {
        errors.push({ code: 'consumer_proof_revision_mismatch', field: `${id}.base_sha` });
        continue;
      }
      if (proof?.tree_digest !== undefined && normalizeString(proof.tree_digest) !== snapshot.tree_digest) {
        errors.push({ code: 'consumer_proof_revision_mismatch', field: `${id}.tree_digest` });
        continue;
      }
      if (proof?.git_tree_oid !== undefined && normalizeString(proof.git_tree_oid) !== (snapshot.git_tree_oid ?? '')) {
        errors.push({ code: 'consumer_proof_revision_mismatch', field: `${id}.git_tree_oid` });
        continue;
      }
      if (proof?.snapshot_digest !== undefined && normalizeString(proof.snapshot_digest) !== snapshot.snapshot_digest) {
        errors.push({ code: 'consumer_proof_revision_mismatch', field: `${id}.snapshot_digest` });
        continue;
      }
      if (proof?.revision !== undefined && !allowedCandidateRevisions(snapshot).has(normalizeString(proof.revision))) {
        errors.push({ code: 'consumer_proof_revision_mismatch', field: `${id}.revision` });
        continue;
      }
    }
    const classification = normalizeString(proof?.classification).toLowerCase();
    if (!VALID_TEXT_CLASSIFICATIONS.has(classification)) {
      errors.push({ code: 'unclassified_text_fragment', field: id });
      continue;
    }
    if (!normalizeString(proof?.fragment)) {
      errors.push({ code: 'missing_proof_fragment', field: `${id}.fragment` });
      continue;
    }
    if (!normalizeString(proof?.consumer)) {
      errors.push({ code: 'missing_consumer_name', field: `${id}.consumer` });
      continue;
    }
    if (proof?.loader_only_dependency === true) {
      errors.push({ code: 'loader_only_dependency', field: id });
      continue;
    }
    if (
      proof?.without_text_result?.status === 'error'
      && proof?.without_text_result?.kind === 'loader_error'
      && proof?.without_loader_result?.status === 'ok'
    ) {
      errors.push({ code: 'loader_only_dependency', field: id });
      continue;
    }
    if (classification === 'operational_resource' || classification === 'pure_explanation') {
      if (!proof?.with_text_result || typeof proof.with_text_result !== 'object'
        || !proof?.without_text_result || typeof proof.without_text_result !== 'object') {
        errors.push({ code: 'missing_consumer_comparison', field: id });
        continue;
      }
      const equalResults = canonicalJson(proof.with_text_result) === canonicalJson(proof.without_text_result);
      if (classification === 'operational_resource' && equalResults) {
        errors.push({ code: 'insensitive_consumer_proof', field: id });
      } else if (classification === 'pure_explanation' && !equalResults) {
        errors.push({ code: 'pure_explanation_changes_output', field: id });
      }
    } else {
      const hasComparison = proof?.with_text_result && typeof proof.with_text_result === 'object'
        && proof?.without_text_result && typeof proof.without_text_result === 'object';
      const hasValidation = proof?.validation_result && typeof proof.validation_result === 'object'
        && normalizeString(proof.validation_result.status) === 'ok';
      if (!hasComparison && !hasValidation) {
        errors.push({ code: 'missing_measurement_evidence', field: id });
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

function resolveReportPath(entryPath, repoPath) {
  const raw = normalizeString(entryPath);
  if (!raw) return '';
  if (!repoPath) return normalizePosixPath(raw);
  const absRepo = (() => {
    try { return realpathSync(repoPath); } catch { return resolve(repoPath); }
  })();
  const candidate = isAbsolute(raw) ? raw : resolve(absRepo, raw);
  const realCandidate = (() => {
    try { return realpathSync(candidate); } catch { return resolve(candidate); }
  })();
  const rel = relative(absRepo, realCandidate);
  if (rel.startsWith('..') || isAbsolute(rel)) return '';
  return normalizePosixPath(rel);
}

function repoRelativeGateReport(report, repoPath) {
  if (!report || typeof report !== 'object' || Array.isArray(report) || !Array.isArray(report.files)) return report;
  return {
    ...report,
    files: report.files.map((file) => {
      if (!file || typeof file !== 'object' || Array.isArray(file) || typeof file.path !== 'string') return file;
      const relativePath = resolveReportPath(file.path, repoPath);
      return relativePath ? { ...file, path: relativePath } : file;
    }),
  };
}

function collectChangedLivePaths(snapshot) {
  const paths = new Set();
  const effective = Array.isArray(snapshot.effective_changes) ? snapshot.effective_changes : [];
  if (effective.length > 0) {
    for (const change of effective) {
      const status = normalizeString(change?.status);
      const p = normalizePosixPath(change?.path);
      if (status !== 'D' && p) paths.add(p);
    }
    return [...paths].sort();
  }
  const files = Array.isArray(snapshot.files) ? snapshot.files : [];
  for (const file of files) {
    const kind = normalizeString(file?.change_kind);
    const p = normalizePosixPath(file?.path);
    if (kind !== 'deleted' && p) paths.add(p);
  }
  if (paths.size > 0) return [...paths].sort();
  for (const entries of [snapshot.new_code_entries, snapshot.parameters, snapshot.resources]) {
    for (const entry of (Array.isArray(entries) ? entries : [])) {
      const p = normalizePosixPath(entry?.path);
      if (p) paths.add(p);
    }
  }
  return [...paths].sort();
}

export function validateGateResult(gateResult, snapshot, prefix = '', options = {}) {
  const errors = [];
  const tag = (code) => (prefix ? `${prefix}${code}` : code);
  const field = prefix ? 'current_snapshot.gate_result' : 'gate_result';
  if (gateResult === null || gateResult === undefined) {
    if (collectChangedLivePaths(snapshot).length === 0) return { ok: true, errors: [] };
  }
  if (!gateResult || typeof gateResult !== 'object' || Array.isArray(gateResult)) {
    return { ok: false, errors: [{ code: tag('missing_gate_result'), field }] };
  }
  if (isSimulatedFlag(gateResult)) {
    errors.push({ code: tag('simulated_gate_result'), field: `${field}.simulated` });
  }
  if (isStaleFlag(gateResult)) {
    errors.push({ code: tag('stale_gate_result'), field: `${field}.stale` });
  }
  if (gateResult.verdict_origin !== undefined && normalizeString(gateResult.verdict_origin) !== 'live') {
    errors.push({ code: tag('non_live_gate_result'), field: `${field}.verdict_origin` });
  }
  if (gateResult.schema !== GATE_SCHEMA) {
    errors.push({ code: tag('invalid_gate_schema'), field: `${field}.schema` });
  }
  if (gateResult.exit !== 0) {
    errors.push({ code: tag('gate_not_clean'), field: `${field}.exit` });
  }

  const rule = gateResult.rule;
  const expectedRule = normalizeString(options.expectedRuleSha256);
  const boundRule = normalizeString(snapshot.tool_binding?.rule_sha256);
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    errors.push({ code: tag('gate_rule_missing'), field: `${field}.rule` });
  } else {
    if (isSimulatedFlag(rule)) {
      errors.push({ code: tag('simulated_gate_result'), field: `${field}.rule.simulated` });
    }
    const ruleStatus = normalizeString(rule.status);
    if (rule.exit !== 0 || (ruleStatus !== 'verified' && ruleStatus !== 'consistent')) {
      errors.push({ code: tag('gate_rule_invalid'), field: `${field}.rule` });
    }
    const ruleSha = normalizeString(rule.sha256);
    if (!isNonTrivialHexSha256(ruleSha) || ruleSha !== boundRule) {
      errors.push({ code: tag('gate_rule_sha256_mismatch'), field: `${field}.rule.sha256` });
    }
    if (rule.expected !== undefined && rule.expected !== null && normalizeString(rule.expected) !== boundRule) {
      errors.push({ code: tag('gate_rule_sha256_mismatch'), field: `${field}.rule.expected` });
    }
    if (expectedRule) {
      if (ruleSha !== expectedRule) {
        errors.push({ code: tag('gate_rule_sha256_mismatch'), field: `${field}.rule.sha256` });
      }
      if (ruleStatus !== 'verified') {
        errors.push({ code: tag('gate_rule_unverified'), field: `${field}.rule.status` });
      }
    }
  }

  const analyzers = gateResult.analyzers;
  if (!analyzers || typeof analyzers !== 'object' || Array.isArray(analyzers)) {
    errors.push({ code: tag('gate_analyzers_missing'), field: `${field}.analyzers` });
  } else {
    if (isSimulatedFlag(analyzers)) {
      errors.push({ code: tag('simulated_gate_result'), field: `${field}.analyzers.simulated` });
    }
    if (analyzers.name !== 'pdd-analyzers' || analyzers.status !== 'ran' || analyzers.exit !== 0 || !normalizeString(analyzers.version)) {
      errors.push({ code: tag('gate_analyzers_invalid'), field: `${field}.analyzers` });
    }
    const boundVersion = snapshot.tool_binding?.analyzer_versions?.['pdd-analyzers'];
    if (boundVersion !== undefined && normalizeString(boundVersion) !== normalizeString(analyzers.version)) {
      errors.push({ code: tag('gate_analyzer_versions_mismatch'), field: `${field}.analyzers.version` });
    }
  }

  const reportFiles = Array.isArray(gateResult.files) ? gateResult.files : null;
  if (!reportFiles) {
    errors.push({ code: tag('invalid_gate_files'), field: `${field}.files` });
  }

  const summary = gateResult.summary;
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
    errors.push({ code: tag('gate_summary_missing'), field: `${field}.summary` });
  } else {
    if (isSimulatedFlag(summary)) {
      errors.push({ code: tag('simulated_gate_result'), field: `${field}.summary.simulated` });
    }
    if (summary.stale !== 0) {
      errors.push({ code: tag('stale_gate_result'), field: `${field}.summary.stale` });
    }
    if (summary.violations !== 0 || summary.findings !== 0) {
      errors.push({ code: tag('gate_violations_present'), field: `${field}.summary.violations` });
    }
    for (const key of ['uncovered', 'indeterminate', 'invalid', 'missing', 'unavailable', 'failed']) {
      if (summary[key] !== 0) {
        errors.push({ code: tag('gate_uncovered_present'), field: `${field}.summary.${key}` });
      }
    }
    if (reportFiles && summary.files !== reportFiles.length) {
      errors.push({ code: tag('gate_summary_invalid'), field: `${field}.summary.files` });
    }
  }

  const repoPath = options.repoPath ? resolve(options.repoPath) : '';
  const reportByPath = new Map();
  if (reportFiles) {
    for (let idx = 0; idx < reportFiles.length; idx += 1) {
      const entry = reportFiles[idx];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        errors.push({ code: tag('invalid_gate_files'), field: `${field}.files[${idx}]` });
        continue;
      }
      if (isSimulatedFlag(entry)) {
        errors.push({ code: tag('simulated_gate_result'), field: `${field}.files[${idx}].simulated` });
      }
      if (isStaleFlag(entry)) {
        errors.push({ code: tag('stale_gate_result'), field: `${field}.files[${idx}].stale` });
      }
      const normPath = resolveReportPath(entry.path, repoPath);
      if (!normPath) {
        errors.push({ code: tag('invalid_gate_files'), field: `${field}.files[${idx}].path` });
        continue;
      }
      if (entry.status === 'violations' || (Array.isArray(entry.findings) && entry.findings.length > 0)) {
        errors.push({ code: tag('gate_violations_present'), field: normPath });
      } else if (entry.status !== 'clean' || entry.exit !== 0 || !Array.isArray(entry.findings)) {
        errors.push({ code: tag('gate_not_clean'), field: normPath });
      }
      if (!isNonTrivialHexSha256(entry.sha256)) {
        errors.push({ code: tag('gate_file_sha256_mismatch'), field: normPath });
      }
      reportByPath.set(normPath, entry);
    }
  }

  const contentShaByPath = new Map();
  for (const entries of [snapshot.new_code_entries, snapshot.parameters, snapshot.resources]) {
    for (const item of (Array.isArray(entries) ? entries : [])) {
      const p = normalizePosixPath(item?.path);
      if (p && typeof item.content === 'string') {
        contentShaByPath.set(p, sha256Hex(Buffer.from(item.content, 'utf8')));
      }
    }
  }
  for (const item of (Array.isArray(snapshot.withheld_from_blind) ? snapshot.withheld_from_blind : [])) {
    const p = normalizePosixPath(item?.path);
    if (p && isNonTrivialHexSha256(item.sha256)) {
      contentShaByPath.set(p, item.sha256);
    }
  }

  const requiredPaths = collectChangedLivePaths(snapshot);
  for (const reqPath of requiredPaths) {
    const reportEntry = reportByPath.get(reqPath);
    if (!reportEntry) {
      errors.push({ code: tag('gate_missing_changed_file'), field: reqPath });
      continue;
    }
    if (repoPath) {
      const absRepo = (() => {
        try { return realpathSync(repoPath); } catch { return resolve(repoPath); }
      })();
      const absFile = resolve(absRepo, reqPath);
      const rel = relative(absRepo, absFile);
      if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(absFile) || !lstatSync(absFile).isFile()) {
        errors.push({ code: tag('gate_file_sha256_mismatch'), field: reqPath });
        continue;
      }
      const actualSha = sha256Hex(readFileSync(absFile));
      if (actualSha !== reportEntry.sha256) {
        errors.push({ code: tag('gate_file_sha256_mismatch'), field: reqPath });
      }
    } else if (contentShaByPath.has(reqPath) && contentShaByPath.get(reqPath) !== reportEntry.sha256) {
      errors.push({ code: tag('gate_file_sha256_mismatch'), field: reqPath });
    }
  }

  return { ok: errors.length === 0, errors };
}

export function verifyVerdictBinding(verdict, snapshot, expectedRole, expectedCycle) {
  const errors = [];
  if (!verdict || typeof verdict !== 'object') {
    return { ok: false, errors: [{ code: 'missing_verdict', field: expectedRole }] };
  }
  if (isSimulatedFlag(verdict)) {
    errors.push({ code: 'simulated_verdict_forbidden', field: `${expectedRole}.simulated` });
  }
  if (verdict.role !== expectedRole) {
    errors.push({ code: 'verdict_role_mismatch', field: `${expectedRole}.role` });
  }
  if (!VALID_VERDICT_DECISIONS.has(verdict.decision)) {
    errors.push({ code: 'invalid_verdict_decision', field: `${expectedRole}.decision` });
  }
  const origin = normalizeString(verdict.verdict_origin);
  if (!VALID_VERDICT_ORIGINS.has(origin)) {
    errors.push({ code: 'missing_or_invalid_verdict_origin', field: `${expectedRole}.verdict_origin` });
  }
  if (verdict.snapshot_digest !== snapshot.snapshot_digest) {
    errors.push({ code: 'verdict_snapshot_mismatch', field: `${expectedRole}.snapshot_digest` });
  }
  if (verdict.tree_digest !== snapshot.tree_digest) {
    errors.push({ code: 'verdict_tree_mismatch', field: `${expectedRole}.tree_digest` });
  }
  if (verdict.base_sha !== undefined && verdict.base_sha !== snapshot.base_sha) {
    errors.push({ code: 'verdict_base_sha_mismatch', field: `${expectedRole}.base_sha` });
  }
  if (verdict.git_tree_oid !== undefined && verdict.git_tree_oid !== (snapshot.git_tree_oid ?? '')) {
    errors.push({ code: 'verdict_git_tree_oid_mismatch', field: `${expectedRole}.git_tree_oid` });
  }
  if (verdict.revision !== undefined && !allowedSnapshotRevisions(snapshot).has(normalizeString(verdict.revision))) {
    errors.push({ code: 'verdict_revision_mismatch', field: `${expectedRole}.revision` });
  }
  const expectedBinding = canonicalJson(normalizeToolBinding(snapshot.tool_binding));
  const actualBinding = canonicalJson(normalizeToolBinding(verdict.tool_binding));
  if (actualBinding !== expectedBinding) {
    errors.push({ code: 'verdict_tool_binding_mismatch', field: `${expectedRole}.tool_binding` });
  }
  if (verdict.decisions_digest !== undefined && verdict.decisions_digest !== snapshot.assiette.decisions_digest) {
    errors.push({ code: 'verdict_decisions_digest_mismatch', field: `${expectedRole}.decisions_digest` });
  }
  if (!normalizeString(verdict.rationale)) {
    errors.push({ code: 'verdict_missing_rationale', field: `${expectedRole}.rationale` });
  }
  if (!Number.isInteger(verdict.cycle) || verdict.cycle < 0) {
    errors.push({ code: 'verdict_missing_cycle', field: `${expectedRole}.cycle` });
  } else if (Number.isInteger(expectedCycle) && verdict.cycle !== expectedCycle) {
    errors.push({ code: 'verdict_cycle_mismatch', field: `${expectedRole}.cycle` });
  }
  return { ok: errors.length === 0, errors };
}

export function evaluateReviewState(state, options = {}) {
  const errors = [];
  const warnings = [];
  const snapshot = state?.snapshot;
  const maxCycles = Number.isInteger(options.maxCycles ?? state?.max_cycles)
    ? (options.maxCycles ?? state.max_cycles)
    : DEFAULT_MAX_CYCLES;
  const rawCycle = state?.cycle;
  const cycle = rawCycle === undefined ? 0 : rawCycle;
  if (!Number.isInteger(cycle) || cycle < 0) {
    return {
      schema_version: SCHEMA_VERSION,
      status: 'blocked',
      approved: false,
      real_approval: false,
      blocked: true,
      retroactive_certification_forbidden: false,
      cycle,
      max_cycles: maxCycles,
      errors: [{ code: 'invalid_cycle', field: 'cycle' }],
      warnings,
      advisory_specialists: [],
    };
  }

  const snapshotCheck = verifySnapshotDigest(snapshot);
  if (!snapshotCheck.ok) {
    return {
      schema_version: SCHEMA_VERSION,
      status: 'blocked',
      approved: false,
      real_approval: false,
      blocked: true,
      retroactive_certification_forbidden: false,
      cycle,
      max_cycles: maxCycles,
      errors: snapshotCheck.errors,
      warnings,
      advisory_specialists: [],
    };
  }

  const expectedRuleSha256 = normalizeString(options.expectedRuleSha256 ?? state?.expected_rule_sha256);
  const bindingCheck = validateToolBinding(snapshot.tool_binding, expectedRuleSha256);
  if (!bindingCheck.ok) {
    errors.push(...bindingCheck.errors);
  }

  const hasContentEvidence = snapshot.new_code_entries.length > 0
    || snapshot.old_code_entries.length > 0
    || snapshot.files.length > 0
    || snapshot.effective_changes.length > 0;
  if (!hasContentEvidence) {
    errors.push({ code: 'missing_snapshot_evidence', field: 'snapshot' });
  }

  for (const [entries, fieldName] of [
    [snapshot.new_code_entries, 'snapshot.new_code_entries'],
    [snapshot.old_code_entries, 'snapshot.old_code_entries'],
  ]) {
    for (let idx = 0; idx < entries.length; idx += 1) {
      const entry = entries[idx];
      if (!entry || typeof entry !== 'object' || !normalizeString(entry.path) || typeof entry.content !== 'string') {
        errors.push({ code: 'invalid_code_entry', field: `${fieldName}[${idx}]` });
      }
    }
  }

  const withheldCheck = validateWithheldFromBlind(snapshot);
  if (!withheldCheck.ok) {
    errors.push(...withheldCheck.errors);
  }

  const coverageCheck = validateChangedCoverage(snapshot);
  if (!coverageCheck.ok) {
    errors.push(...coverageCheck.errors);
  }
  errors.push(...natureMismatches(snapshot));

  if (Array.isArray(snapshot.code_entry_mismatches) && snapshot.code_entry_mismatches.length > 0) {
    for (const mismatch of snapshot.code_entry_mismatches) {
      const code = mismatch?.kind === 'old_code_entry_mismatch'
        ? 'old_code_entry_base_mismatch'
        : mismatch?.kind === 'withheld_file_mismatch'
          ? 'withheld_file_digest_mismatch'
          : mismatch?.kind === 'withheld_file_executable'
            ? 'withheld_file_executable'
            : mismatch?.kind === 'withheld_file_shebang'
              ? 'withheld_file_shebang'
              : mismatch?.kind === 'withheld_file_code'
                ? 'withheld_file_contains_code'
                : mismatch?.kind === 'decision_log_exposed'
                  ? 'decision_log_in_blind_input'
                  : mismatch?.kind === 'decision_copy_exposed'
                    ? 'decision_copy_in_blind_input'
                    : mismatch?.kind === 'decision_log_unbound'
                      ? 'withheld_decision_log_unbound'
                      : mismatch?.kind === 'withheld_file_consumed'
                        ? 'withheld_file_read_by_code'
                        : mismatch?.kind === 'withheld_file_in_product'
                          ? 'withheld_product_file_indeterminate'
                          : mismatch?.kind === 'decision_structure_indeterminate'
                            ? 'decision_structure_indeterminate'
                            : 'new_code_entry_tree_mismatch';
      errors.push({
        code,
        field: normalizeString(mismatch?.path) || 'code_entries',
      });
    }
  }

  if (!Array.isArray(snapshot.consumer_proofs) || snapshot.consumer_proofs.length === 0) {
    errors.push({ code: 'missing_consumer_proofs', field: 'snapshot.consumer_proofs' });
  }

  if (!Array.isArray(snapshot.decisions) || snapshot.decisions.length === 0) {
    errors.push({ code: 'missing_decisions', field: 'snapshot.decisions' });
  } else {
    for (let idx = 0; idx < snapshot.decisions.length; idx += 1) {
      const d = snapshot.decisions[idx];
      const hasBody = d && typeof d === 'object' && !Array.isArray(d)
        && normalizeString(d.id).length > 0
        && (normalizeString(d.summary).length > 0
          || normalizeString(d.rationale).length > 0
          || normalizeString(d.decision).length > 0
          || normalizeString(d.title).length > 0
          || (typeof d.schema === 'string' && DECISION_LOG_SCHEMA.test(d.schema) && normalizeString(d.content?.title).length > 0));
      if (!hasBody) {
        errors.push({ code: 'invalid_decision_entry', field: `snapshot.decisions[${idx}]` });
      }
    }
  }

  const gateOptions = { expectedRuleSha256, repoPath: options.repoPath ?? '' };
  const gateCheck = validateGateResult(state.gate_result ?? snapshot.gate_result, snapshot, '', gateOptions);
  if (!gateCheck.ok) {
    errors.push(...gateCheck.errors);
  }

  const wtCheck = validateWriteTracking(snapshot.write_tracking, snapshot, '');
  let retroactiveForbidden = wtCheck.retroactiveForbidden;
  errors.push(...wtCheck.errors);

  let staleSnapshot = false;
  if (!state.current_snapshot || typeof state.current_snapshot !== 'object') {
    errors.push({ code: 'missing_current_snapshot', field: 'current_snapshot' });
  } else {
    const currentCheck = verifySnapshotDigest(state.current_snapshot);
    if (!currentCheck.ok) {
      errors.push(...currentCheck.errors);
    }
    const currentWtCheck = validateWriteTracking(
      state.current_snapshot.write_tracking,
      state.current_snapshot,
      'current_',
    );
    if (currentWtCheck.retroactiveForbidden) {
      retroactiveForbidden = true;
    }
    errors.push(...currentWtCheck.errors);
    const currentGateCheck = validateGateResult(
      state.current_snapshot.gate_result ?? state.gate_result,
      state.current_snapshot,
      'current_',
      gateOptions,
    );
    if (!currentGateCheck.ok) {
      errors.push(...currentGateCheck.errors);
    }
    if (snapshot.author && state.current_snapshot.author) {
      if (normalizeString(state.current_snapshot.author.identity_id) !== normalizeString(snapshot.author.identity_id)
        || normalizeString(state.current_snapshot.author.session_id) !== normalizeString(snapshot.author.session_id)) {
        errors.push({ code: 'author_live_mismatch', field: 'current_snapshot.author' });
      }
    }
    const diff = compareAssiette(snapshot, state.current_snapshot);
    if (diff.invalidates_verdicts) {
      staleSnapshot = true;
      errors.push({
        code: 'stale_snapshot',
        field: diff.changed_fields.join(','),
      });
    }
  }

  if (!snapshot.author || typeof snapshot.author !== 'object') {
    errors.push({ code: 'missing_snapshot_author', field: 'snapshot.author' });
  } else if (
    state.author
    && (normalizeString(state.author.identity_id) !== normalizeString(snapshot.author.identity_id)
      || normalizeString(state.author.session_id) !== normalizeString(snapshot.author.session_id))
  ) {
    errors.push({ code: 'author_snapshot_mismatch', field: 'author' });
  }

  const independence = verifyIndependence(
    state.author,
    state.agent_a_verdict,
    state.agent_b_verdict,
    { requireDistinctModelFamilies: Boolean(options.requireDistinctModelFamilies ?? state.require_distinct_model_families) },
  );
  warnings.push(...independence.warnings);
  if (!independence.ok) {
    errors.push(...independence.errors);
  }

  const verdictACheck = verifyVerdictBinding(state.agent_a_verdict, snapshot, 'agent-a', cycle);
  const verdictBCheck = verifyVerdictBinding(state.agent_b_verdict, snapshot, 'agent-b', cycle);
  errors.push(...verdictACheck.errors, ...verdictBCheck.errors);

  const sealCheck = verifySeal(state.agent_b_blind_seal, snapshot, {
    expectedRole: 'agent-b',
    expectedPhase: 'blind_counter_analysis',
    expectedIdentity: normalizeString(state.agent_b_verdict?.identity_id),
    expectedSession: normalizeString(state.agent_b_verdict?.session_id),
    expectedCycle: cycle,
  });
  if (!sealCheck.ok) {
    errors.push(...sealCheck.errors.map((err) => ({
      code: `agent_b_seal_${err.code}`,
      field: err.field,
    })));
  }

  if (state.rationale_exposed_at === undefined || state.rationale_exposed_at === null || state.rationale_exposed_at === '') {
    errors.push({ code: 'missing_exposure_timestamp', field: 'rationale_exposed_at' });
  } else if (!isValidIsoTimestamp(state.rationale_exposed_at)) {
    errors.push({ code: 'invalid_chronology_timestamp', field: 'rationale_exposed_at' });
  } else if (
    isValidIsoTimestamp(state.agent_b_blind_seal?.sealed_at)
    && Date.parse(state.agent_b_blind_seal.sealed_at) > Date.parse(state.rationale_exposed_at)
  ) {
    errors.push({ code: 'seal_after_exposure', field: 'agent_b_blind_seal.sealed_at' });
  }

  const sentinels = Array.isArray(options.sentinels ?? state.sentinels)
    ? (options.sentinels ?? state.sentinels)
    : [];
  if (!state.agent_b_blind_bundle || typeof state.agent_b_blind_bundle !== 'object') {
    errors.push({ code: 'missing_agent_b_blind_bundle', field: 'agent_b_blind_bundle' });
  } else {
    if (state.agent_b_blind_bundle.target !== undefined && state.agent_b_blind_bundle.target !== 'agent-b-blind') {
      errors.push({ code: 'invalid_agent_b_blind_bundle_target', field: 'agent_b_blind_bundle.target' });
    }
    if (state.agent_b_blind_bundle.snapshot_digest !== snapshot.snapshot_digest) {
      errors.push({ code: 'blind_bundle_snapshot_mismatch', field: 'agent_b_blind_bundle.snapshot_digest' });
    }
    const blindLeak = detectLeak(state.agent_b_blind_bundle, {
      sentinels,
      forbiddenKeys: FORBIDDEN_BLIND_KEYS,
      forbidIssuePrLinks: true,
      opaqueContentPaths: BLIND_CODE_CONTENT_PATHS,
    });
    if (!blindLeak.ok) {
      errors.push(...blindLeak.leaks.map((leak) => ({
        code: `agent_b_blind_leak_${leak.kind}`,
        field: leak.path,
      })));
    }
    const expectedProjection = makeBlindProjection(snapshot);
    if (canonicalJson(state.agent_b_blind_bundle) !== canonicalJson(expectedProjection)) {
      errors.push({ code: 'blind_bundle_projection_mismatch', field: 'agent_b_blind_bundle' });
    }
  }

  const originA = normalizeString(state.agent_a_verdict?.verdict_origin);
  const originB = normalizeString(state.agent_b_verdict?.verdict_origin);
  const originSeal = normalizeString(state.agent_b_blind_seal?.verdict_origin);
  const originsValid = VALID_VERDICT_ORIGINS.has(originA)
    && VALID_VERDICT_ORIGINS.has(originB)
    && VALID_VERDICT_ORIGINS.has(originSeal);
  const isTrial = originsValid && (originA !== 'live' || originB !== 'live' || originSeal !== 'live');
  if (isTrial) {
    warnings.push({ code: 'trial_verdict_not_real_approval', field: 'verdict_origin' });
  }

  const blockedActorIds = new Set([
    normalizeString(state.author?.identity_id),
    normalizeString(state.agent_a_verdict?.identity_id),
    normalizeString(state.agent_b_verdict?.identity_id),
  ].filter(Boolean));
  const blockedActorSessions = new Set([
    normalizeString(state.author?.session_id),
    normalizeString(state.agent_a_verdict?.session_id),
    normalizeString(state.agent_b_verdict?.session_id),
  ].filter(Boolean));
  const advisorySpecialists = [];
  const seenSpecialistIds = new Set();
  const seenSpecialistSessions = new Set();
  const rawSpecialists = Array.isArray(state.specialists) ? state.specialists : [];
  for (const sp of rawSpecialists) {
    const spRole = normalizeString(sp?.role);
    const spId = normalizeString(sp?.identity_id);
    const spSession = normalizeString(sp?.session_id);
    const spSealCheck = verifySeal(sp, snapshot, { expectedCycle: cycle });
    const spOutputCheck = verifySpecialistOutput(spRole, sp?.content, { sentinels });
    const spOriginValid = VALID_VERDICT_ORIGINS.has(normalizeString(sp?.verdict_origin));
    if (!spSealCheck.ok) {
      errors.push(...spSealCheck.errors.map((err) => ({
        code: `specialist_seal_${err.code}`,
        field: err.field,
      })));
    }
    if (blockedActorIds.has(spId)) {
      errors.push({ code: 'specialist_shares_identity', field: `${spRole || 'specialist'}.identity_id` });
    }
    if (blockedActorSessions.has(spSession)) {
      errors.push({ code: 'specialist_shares_session', field: `${spRole || 'specialist'}.session_id` });
    }
    if (spId && seenSpecialistIds.has(spId)) {
      errors.push({ code: 'duplicate_specialist_identity', field: `${spRole || 'specialist'}.identity_id` });
    }
    if (spSession && seenSpecialistSessions.has(spSession)) {
      errors.push({ code: 'duplicate_specialist_session', field: `${spRole || 'specialist'}.session_id` });
    }
    if (spId) seenSpecialistIds.add(spId);
    if (spSession) seenSpecialistSessions.add(spSession);
    if (!spOriginValid) {
      errors.push({ code: 'specialist_missing_or_invalid_origin', field: `${spRole || 'specialist'}.verdict_origin` });
    } else if (originsValid && !isTrial && sp.verdict_origin !== 'live') {
      errors.push({ code: 'trial_specialist_in_live_review', field: `${spRole || 'specialist'}.verdict_origin` });
    }
    if (!spOutputCheck.ok) {
      errors.push(...spOutputCheck.errors);
    }
    advisorySpecialists.push({
      role: spRole,
      voting: false,
      seal_ok: spSealCheck.ok,
      output_ok: spOutputCheck.ok,
      verdict_origin: normalizeString(sp?.verdict_origin),
      seal_digest: sp?.seal_digest ?? '',
    });
  }

  const proofCheck = validateTextProofs(snapshot.consumer_proofs, snapshot);
  if (!proofCheck.ok) {
    errors.push(...proofCheck.errors);
  }

  const decA = state.agent_a_verdict?.decision;
  const decB = state.agent_b_verdict?.decision;
  const rejected = decA === 'reject' || decA === 'changes_requested' || decB === 'reject' || decB === 'changes_requested';
  const incomplete = !decA || !decB || decA === 'abstain' || decA === 'unavailable' || decB === 'abstain' || decB === 'unavailable';
  const bothApprove = decA === 'approve' && decB === 'approve';

  let status = 'blocked';
  let approved = false;
  let realApproval = false;

  if (staleSnapshot) {
    status = 'stale_snapshot';
  } else if (errors.length > 0) {
    status = 'blocked';
  } else if (rejected) {
    status = cycle >= maxCycles ? 'arbitration_required' : 'rework_required';
  } else if (incomplete) {
    status = 'incomplete';
  } else if (bothApprove && isTrial) {
    status = 'trial_only';
    approved = false;
    realApproval = false;
  } else if (bothApprove) {
    status = 'approved';
    approved = true;
    realApproval = true;
  }

  return {
    schema_version: SCHEMA_VERSION,
    snapshot_digest: snapshot.snapshot_digest,
    tree_digest: snapshot.tree_digest,
    status,
    approved,
    real_approval: realApproval,
    blocked: !approved,
    retroactive_certification_forbidden: retroactiveForbidden,
    cycle,
    max_cycles: maxCycles,
    independence: {
      ok: independence.ok,
      same_model_family: independence.same_model_family,
      model_family_check: independence.model_family_check,
    },
    verdicts: {
      agent_a: decA ?? 'missing',
      agent_b: decB ?? 'missing',
      origin_a: originA || 'missing',
      origin_b: originB || 'missing',
      origin_seal: originSeal || 'missing',
    },
    advisory_specialists: advisorySpecialists,
    errors,
    warnings,
  };
}

function hashFileContent(absPath) {
  const st = lstatSync(absPath);
  if (st.isSymbolicLink()) {
    return sha256Hex(`symlink:${execFileSync('readlink', [absPath], { encoding: 'utf8' })}`);
  }
  if (!st.isFile()) {
    return '';
  }
  return sha256Hex(readFileSync(absPath));
}

function fileModeOctal(absPath) {
  const st = statSync(absPath);
  return (st.mode & 0o777).toString(8);
}

export function snapshotFromWorktree(options) {
  const repoPath = resolve(options.repoPath);
  const baseRef = normalizeString(options.baseRef) || 'HEAD';
  const gitBaseArgs = ['--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.filemode=true', '-C', repoPath];
  const readOnlyGitEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_') && value !== undefined) {
      readOnlyGitEnv[key] = value;
    }
  }
  readOnlyGitEnv.GIT_OPTIONAL_LOCKS = '0';
  const baseSha = execFileSync('git', [...gitBaseArgs, 'rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`], { env: readOnlyGitEnv, encoding: 'utf8' }).trim();
  const realObjects = execFileSync('git', [...gitBaseArgs, 'rev-parse', '--path-format=absolute', '--git-path', 'objects'], { env: readOnlyGitEnv, encoding: 'utf8' }).trim();
  const realIndex = execFileSync('git', [...gitBaseArgs, 'rev-parse', '--path-format=absolute', '--git-path', 'index'], { env: readOnlyGitEnv, encoding: 'utf8' }).trim();

  const tempDir = mkdtempSync(resolve(tmpdir(), 'shipguard-snapshot-'));
  let gitTreeOid = '';
  const effectiveChanges = [];
  const files = [];
  const trackedModified = [];
  const staged = [];
  const untracked = [];
  const deleted = [];
  const renamed = [];

  try {
    const tempObjects = resolve(tempDir, 'objects');
    const tempIndex = resolve(tempDir, 'index');
    mkdirSync(tempObjects, { recursive: true });
    const gitEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!key.startsWith('GIT_') && value !== undefined) {
        gitEnv[key] = value;
      }
    }
    gitEnv.GIT_OPTIONAL_LOCKS = '0';
    gitEnv.GIT_OBJECT_DIRECTORY = tempObjects;
    gitEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES = `"${realObjects.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    gitEnv.GIT_INDEX_FILE = tempIndex;

    const captureTree = () => {
      execFileSync('git', [...gitBaseArgs, 'read-tree', 'HEAD'], { env: gitEnv });
      const indexed = existsSync(realIndex)
        ? execFileSync('git', [...gitBaseArgs, 'ls-files', '-z', '--cached'], { env: readOnlyGitEnv, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER }).split('\0').filter((path) => path && lstatSync(resolve(repoPath, path), { throwIfNoEntry: false }))
        : [];
      for (let k = 0; k < indexed.length; k += 1000) {
        execFileSync('git', [...gitBaseArgs, 'add', '-f', '--', ...indexed.slice(k, k + 1000)], { env: gitEnv });
      }
      execFileSync('git', [...gitBaseArgs, 'add', '-A'], { env: gitEnv });
      return execFileSync('git', [...gitBaseArgs, 'write-tree'], { env: gitEnv, encoding: 'utf8' }).trim();
    };

    gitTreeOid = captureTree();
    const confirmTreeOid = captureTree();
    if (confirmTreeOid !== gitTreeOid) {
      throw new Error('unstable_working_tree');
    }

    const diffRaw = execFileSync(
      'git',
      [...gitBaseArgs, 'diff-tree', '-r', '-z', '--raw', '-M', '-l0', baseSha, gitTreeOid],
      { env: gitEnv, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER },
    );
    const diffTokens = diffRaw.split('\0');
    let d = 0;
    while (d < diffTokens.length) {
      const meta = diffTokens[d];
      d += 1;
      if (!meta) continue;
      const parts = meta.replace(/^:/, '').split(' ');
      const modeBefore = parts[0] ?? '';
      const modeAfter = parts[1] ?? '';
      const oidBefore = parts[2] ?? '';
      const oidAfter = parts[3] ?? '';
      const rawStatus = parts[4] ?? '';
      const status = rawStatus[0] ?? '';
      const firstPath = diffTokens[d] ?? '';
      d += 1;
      if (status === 'R' || status === 'C') {
        const nextPath = diffTokens[d] ?? '';
        d += 1;
        effectiveChanges.push({
          status,
          old_path: firstPath,
          path: nextPath,
          mode_before: modeBefore,
          mode_after: modeAfter,
          oid_before: oidBefore,
          oid_after: oidAfter,
        });
        files.push({
          path: nextPath,
          old_path: firstPath,
          change_kind: status === 'R' ? 'renamed' : 'copied',
          mode: modeAfter,
          sha256: oidAfter,
        });
      } else {
        effectiveChanges.push({
          status,
          path: firstPath,
          mode_before: modeBefore,
          mode_after: modeAfter,
          oid_before: oidBefore,
          oid_after: oidAfter,
        });
        files.push({
          path: firstPath,
          change_kind: status === 'D' ? 'deleted' : status === 'A' ? 'added' : 'modified',
          mode: status === 'D' ? '0' : modeAfter,
          sha256: status === 'D' ? '' : oidAfter,
        });
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  const statusOutput = execFileSync(
    'git',
    [...gitBaseArgs, 'status', '--porcelain=v1', '-z', '-uall'],
    { env: readOnlyGitEnv, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER },
  );
  const tokens = statusOutput.split('\0').filter((t) => t.length > 0);
  const readInfo = (relPath) => {
    const absPath = resolve(repoPath, relPath);
    const exists = existsSync(absPath);
    return {
      blobSha: exists ? hashFileContent(absPath) : '',
      mode: exists ? fileModeOctal(absPath) : '0',
    };
  };

  let i = 0;
  while (i < tokens.length) {
    const entry = tokens[i];
    i += 1;
    const x = entry[0];
    const y = entry[1];
    const relPath = entry.slice(3);

    if (x === '?' && y === '?') {
      const info = readInfo(relPath);
      untracked.push({ path: relPath, mode: info.mode, blob_sha256: info.blobSha });
      continue;
    }
    if (x === 'R' || y === 'R') {
      const oldPath = tokens[i] ?? '';
      i += 1;
      const info = readInfo(relPath);
      renamed.push({ old_path: oldPath, path: relPath, status: `${x}${y}`, mode: info.mode, blob_sha256: info.blobSha });
      if (x === 'R') {
        staged.push({ old_path: oldPath, path: relPath, status: x, mode: info.mode, blob_sha256: info.blobSha });
      }
      continue;
    }
    if (x === 'D' || y === 'D') {
      deleted.push({ path: relPath, status: `${x}${y}` });
      if (x === 'D') {
        staged.push({ path: relPath, status: x, mode: '0', blob_sha256: '' });
      }
      continue;
    }
    if (x !== ' ') {
      const info = readInfo(relPath);
      staged.push({ path: relPath, status: x, mode: info.mode, blob_sha256: info.blobSha });
    }
    if (y !== ' ') {
      const info = readInfo(relPath);
      trackedModified.push({ path: relPath, status: y, mode: info.mode, blob_sha256: info.blobSha });
    }
  }

  const oldCodeEntries = Array.isArray(options.old_code_entries) ? options.old_code_entries : [];
  const newCodeEntries = Array.isArray(options.new_code_entries) ? options.new_code_entries : [];
  const parameters = Array.isArray(options.parameters) ? options.parameters : [];
  const resources = Array.isArray(options.resources) ? options.resources : [];
  const withheldFromBlind = normalizeWithheldFromBlind(options.withheld_from_blind);
  const codeEntryMismatches = [];

  for (const entry of withheldFromBlind) {
    if (entry.invalid || !entry.path || entry.has_content || !isNonTrivialHexSha256(entry.sha256)) {
      continue;
    }
    const absPath = resolve(repoPath, entry.path);
    const rel = relative(repoPath, absPath);
    if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(absPath) || !lstatSync(absPath).isFile()) {
      codeEntryMismatches.push({ kind: 'withheld_file_mismatch', path: entry.path });
      continue;
    }
    const st = lstatSync(absPath);
    if ((st.mode & 0o111) !== 0) {
      codeEntryMismatches.push({ kind: 'withheld_file_executable', path: entry.path });
      continue;
    }
    const rawBytes = readFileSync(absPath);
    if (rawBytes.length >= 2 && rawBytes[0] === 0x23 && rawBytes[1] === 0x21) {
      codeEntryMismatches.push({ kind: 'withheld_file_shebang', path: entry.path });
      continue;
    }
    const withheldText = rawBytes.toString('utf8');
    if (extname(entry.path).toLowerCase() === '.json' ? !isDecisionLog(withheldText) : (MARKDOWN_FENCE.test(withheldText) || MARKDOWN_INDENTED_CODE.test(withheldText))) {
      codeEntryMismatches.push({ kind: 'withheld_file_code', path: entry.path });
      continue;
    }
    const actualSha = sha256Hex(rawBytes);
    if (actualSha !== entry.sha256) {
      codeEntryMismatches.push({ kind: 'withheld_file_mismatch', path: entry.path });
      continue;
    }
    if (extname(entry.path).toLowerCase() === '.json') {
      const journal = JSON.parse(withheldText);
      const bound = (Array.isArray(options.decisions) ? options.decisions : []).some((decision) => decision && typeof decision === 'object'
        && normalizeString(decision.id) === normalizeString(journal.id)
        && decision.version === journal.version
        && (decision.sha256 === actualSha || canonicalJson(decision) === canonicalJson(journal))
        && journalOptions(journal) !== undefined
        && canonicalJson(journalOptions(decision) ?? null) === canonicalJson(journalOptions(journal)));
      if (!bound) {
        codeEntryMismatches.push({ kind: 'decision_log_unbound', path: entry.path });
      }
    }
  }

  for (const entries of [newCodeEntries, parameters, resources]) {
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || !normalizeString(entry.path) || typeof entry.content !== 'string') {
        codeEntryMismatches.push({ kind: 'new_code_entry_mismatch', path: normalizeString(entry?.path) || 'invalid' });
        continue;
      }
      const absPath = resolve(repoPath, entry.path);
      const rel = relative(repoPath, absPath);
      if (rel.startsWith('..') || isAbsolute(rel) || !existsSync(absPath) || !lstatSync(absPath).isFile()) {
        codeEntryMismatches.push({ kind: 'new_code_entry_mismatch', path: entry.path });
        continue;
      }
      const actual = readFileSync(absPath, 'utf8');
      if (actual !== entry.content) {
        codeEntryMismatches.push({ kind: 'new_code_entry_mismatch', path: entry.path });
      }
    }
  }

  for (const entry of withheldFromBlind) {
    const path = normalizePosixPath(entry?.path);
    if (!path) continue;
    const folders = path.split('/').slice(0, -1);
    const named = [path, ...(folders.length >= 3 ? [folders.join('/'), folders.at(-1)] : [])];
    const read = [...newCodeEntries, ...parameters].some((code) => typeof code?.content === 'string' && named.some((name) => code.content.includes(name)));
    codeEntryMismatches.push({ kind: read ? 'withheld_file_consumed' : 'withheld_file_in_product', path });
  }
  const marks = decisionMarks(options.decisions);
  const problem = disclosesDecision(options.problem_statement, marks);
  if (problem) codeEntryMismatches.push({ kind: problem, path: 'problem_statement' });
  for (const entry of [...oldCodeEntries, ...newCodeEntries, ...parameters, ...resources]) {
    if (typeof entry?.content === 'string' && isDecisionDocument(normalizeString(entry.path), entry.content)) {
      codeEntryMismatches.push({ kind: 'decision_log_exposed', path: normalizeString(entry.path) || 'invalid' });
    } else {
      const kind = disclosesDecision(entry?.content, marks, (oldCodeEntries.includes(entry) || newCodeEntries.includes(entry)) && entryNature(entry?.path, entry?.content) === 'code', entry?.path);
      if (kind) codeEntryMismatches.push({ kind, path: normalizeString(entry.path) || 'invalid' });
    }
  }

  for (const entry of oldCodeEntries) {
    if (!entry || typeof entry !== 'object' || !normalizeString(entry.path) || typeof entry.content !== 'string') {
      codeEntryMismatches.push({ kind: 'old_code_entry_mismatch', path: normalizeString(entry?.path) || 'invalid' });
      continue;
    }
    try {
      const actual = execFileSync('git', [...gitBaseArgs, 'show', `${baseSha}:${entry.path}`], { env: readOnlyGitEnv, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER });
      if (actual !== entry.content) {
        codeEntryMismatches.push({ kind: 'old_code_entry_mismatch', path: entry.path });
      }
    } catch {
      codeEntryMismatches.push({ kind: 'old_code_entry_mismatch', path: entry.path });
    }
  }

  return createSnapshot({
    base_sha: baseSha,
    git_tree_oid: gitTreeOid,
    effective_changes: effectiveChanges,
    repo_state: {
      tracked_modified: trackedModified,
      staged,
      untracked,
      deleted,
      renamed,
      generated: Array.isArray(options.generated) ? options.generated : [],
    },
    files,
    decisions: options.decisions ?? [],
    rules: options.rules ?? {},
    tool_binding: options.tool_binding ?? {},
    write_tracking: options.write_tracking,
    gate_result: repoRelativeGateReport(options.gate_result ?? null, repoPath),
    author: options.author ?? null,
    problem_statement: options.problem_statement ?? '',
    old_code_entries: oldCodeEntries,
    new_code_entries: newCodeEntries,
    code_entry_mismatches: codeEntryMismatches,
    parameters,
    resources,
    withheld_from_blind: withheldFromBlind,
    tests: options.tests ?? [],
    contracts: options.contracts ?? [],
    dependencies: options.dependencies ?? [],
    manifest: options.manifest ?? {},
    consumer_proofs: options.consumer_proofs ?? [],
    author_egm_inventory: options.author_egm_inventory ?? null,
    issue_pr_context: options.issue_pr_context ?? null,
  });
}
