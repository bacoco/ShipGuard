import { locator, literal, hasSpace } from './position.mjs';

export function analyze(text) {
  try { JSON.parse(text); } catch (error) { return { status: 'invalid', reason: `json: ${error.message}` }; }
  const at = locator(text);
  const inventory = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '"') continue;
    let j = i + 1;
    while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
    if (hasSpace(JSON.parse(text.slice(i, j + 1)))) inventory.push(literal(at, i, j + 1));
    i = j;
  }
  return { status: 'clean', findings: [], inventory };
}
