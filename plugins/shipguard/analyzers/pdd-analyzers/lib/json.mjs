import { locator, literal, hasSpace } from './position.mjs';

export function analyze(text) {
  let value;
  try { value = JSON.parse(text); } catch (error) { return { status: 'invalid', reason: `json: ${error.message}` }; }
  const at = locator(text);
  const inventory = [];
  let embedded = null;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '"') continue;
    let j = i + 1;
    while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
    const decoded = JSON.parse(text.slice(i, j + 1));
    if (hasSpace(decoded)) inventory.push(literal(at, i, j + 1));
    if (embedded === null && /[\n\r]/.test(decoded)) embedded = at(i).line;
    i = j;
  }
  if (value === null || typeof value !== 'object') {
    return { status: 'indeterminate', reason: 'the JSON value is not an object or an array of parameters', findings: [], inventory };
  }
  if (embedded !== null) {
    return { status: 'indeterminate', reason: `multi-line text value at line ${embedded}: whether it is executed depends on its consumer`, findings: [], inventory };
  }
  return { status: 'clean', findings: [], inventory };
}
