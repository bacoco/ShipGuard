export function locator(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const at = index => {
    let low = 0, high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= index) low = middle; else high = middle - 1;
    }
    return { line: low + 1, column: [...text.slice(starts[low], index)].length + 1 };
  };
  at.span = (start, end) => [...text.slice(start, end)].length;
  return at;
}

export function finding(at, rule, start, end) {
  return { rule, ...at(start), length: at.span(start, end) };
}

export function literal(at, start, end, kind = 'literal') {
  return { kind, ...at(start), length: at.span(start, end) };
}

export const hasSpace = value => /\s/u.test(value);
