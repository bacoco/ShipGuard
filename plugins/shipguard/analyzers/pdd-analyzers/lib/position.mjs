import { readFileSync } from 'node:fs';

const texts = JSON.parse(readFileSync(new URL('../messages.json', import.meta.url), 'utf8'));
export const say = (key, values = {}) => texts[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
export const parameters = JSON.parse(readFileSync(new URL('../parameters.json', import.meta.url), 'utf8'));

export function locator(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const wide = [];
  for (const { index } of text.matchAll(/[\ud800-\udbff][\udc00-\udfff]/g)) wide.push(index);
  const before = index => {
    let low = 0, high = wide.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (wide[middle] < index) low = middle + 1; else high = middle;
    }
    return low;
  };
  const span = (start, end) => end - start - (wide.length ? before(end) - before(start) : 0);
  const at = index => {
    let low = 0, high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= index) low = middle; else high = middle - 1;
    }
    return { line: low + 1, column: span(starts[low], index) + 1 };
  };
  at.span = (start, end) => span(start, Math.min(end, text.length));
  return at;
}

export function finding(at, rule, start, end) {
  return { rule, ...at(start), length: at.span(start, end) };
}

export function literal(at, start, end, kind = 'literal') {
  return { kind, ...at(start), length: at.span(start, end) };
}

export const hasSpace = value => /\s/u.test(value);
