import { readFileSync } from 'node:fs';

const texts = JSON.parse(readFileSync(new URL('../messages.json', import.meta.url), 'utf8'));
export const say = (key, values = {}) => texts[key].replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
export const parameters = JSON.parse(readFileSync(new URL('../parameters.json', import.meta.url), 'utf8'));

export function locator(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const narrow = !/[\ud800-\udfff]/.test(text);
  const at = index => {
    let low = 0, high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= index) low = middle; else high = middle - 1;
    }
    return { line: low + 1, column: (narrow ? index - starts[low] : [...text.slice(starts[low], index)].length) + 1 };
  };
  at.span = (start, end) => (narrow ? Math.min(end, text.length) - start : [...text.slice(start, end)].length);
  return at;
}

export function finding(at, rule, start, end) {
  return { rule, ...at(start), length: at.span(start, end) };
}

export function literal(at, start, end, kind = 'literal') {
  return { kind, ...at(start), length: at.span(start, end) };
}

export const hasSpace = value => /\s/u.test(value);
