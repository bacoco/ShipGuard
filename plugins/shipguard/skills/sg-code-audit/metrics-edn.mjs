// Only the data written by Crapper, Dryer and Mutator. No tagged values or reader extensions.
export const MAX_METRICS_BYTES = 16 * 1024 * 1024;

export function parseMetrics(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_METRICS_BYTES) {
    throw new SyntaxError('Expected a metrics snapshot of at most 16 MiB');
  }
  let pos = 0;
  let remaining = 1_000_000;
  const atom = /[^\s,{}[\]"\\]+/y;
  const invalid = () => { throw new SyntaxError('Invalid metrics EDN at offset ' + pos); };

  function peek() {
    while (pos < text.length && /[\s,]/.test(text[pos])) pos++;
    return text[pos];
  }

  function quoted() {
    const start = ++pos;
    while (pos < text.length) {
      if (text[pos] === '"') return text.slice(start, pos++).replace(/\\(.)/g, '$1');
      // The three writers only escape backslashes and double quotes.
      if (text[pos] === '\\' && !['"', '\\'].includes(text[++pos])) invalid();
      pos++;
    }
    invalid();
  }

  function token() {
    atom.lastIndex = pos;
    const match = atom.exec(text);
    if (!match) invalid();
    pos = atom.lastIndex;
    return match[0];
  }

  function key() {
    if (peek() === '"') return quoted();
    const name = token();
    if (!/^:[a-zA-Z_][\w-]*$/.test(name)) invalid();
    return name.slice(1);
  }

  function collection(depth, mapKey = null) {
    const vector = text[pos++] === '[';
    const allowOutcomeStatus = !vector && depth === 1 && mapKey === 'outcomes';
    const result = vector ? [] : Object.create(null);
    while (peek() !== (vector ? ']' : '}')) {
      if (vector) result.push(value(depth + 1));
      else {
        const name = key();
        if (Object.hasOwn(result, name)) invalid();
        result[name] = value(depth + 1, name, allowOutcomeStatus);
      }
    }
    pos++;
    return result;
  }

  function value(depth, mapKey = null, allowOutcomeStatus = false) {
    if (depth > 16 || --remaining < 0) invalid();
    const ch = peek();
    if (ch === '[' || ch === '{') return collection(depth, mapKey);
    if (ch === '"') return quoted();
    const item = token();
    if (item === 'nil') return null;
    if (allowOutcomeStatus && /^:(killed|survived|uncovered)$/.test(item)) return item.slice(1);
    if (!/^-?\d+(\.\d+)?$/.test(item) || Math.abs(Number(item)) > Number.MAX_SAFE_INTEGER) invalid();
    return Number(item);
  }

  if (peek() !== '{') invalid();
  const snapshot = value(0);
  if (peek() !== undefined) invalid();
  return snapshot;
}
