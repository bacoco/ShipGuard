const none = {};
const both = (a, b) => (b === none || a === b ? a : a === none ? b : { from: [a, b] });

export function lastArgument() {
  let state = none, sure = false, negated = false, lost = false, looked = false;
  const read = [], calls = new Map();
  const level = kind => ({ kind, all: none, base: state, start: state, before: state, done: none, failed: none, joined: false, piped: false, seen: false });
  const stack = [level('file')];
  const top = () => stack.at(-1);
  const settle = () => {
    const held = top();
    if (held.piped) state = both(held.before, state);
    if (held.piped || negated) sure = false;
    if (held.piped) held.joined = true;
    held.piped = negated = false;
  };
  const end = (background = false) => {
    const held = top();
    settle();
    state = background ? held.start : both(both(state, held.done), held.failed);
    Object.assign(held, { done: none, failed: none, start: state, before: state, joined: false });
    sure = false;
  };
  const branch = () => {
    end();
    const held = top();
    held.all = both(held.all, state);
    state = held.start = held.before = held.all;
  };
  return {
    end,
    branch,
    kind: () => top().kind,
    negate: () => { negated = !negated; },
    look: () => { looked = top().seen = true; read.push(state); },
    run: ({ step, certain, name }) => {
      if (name && state !== none) calls.set(name, both(calls.get(name) ?? none, state));
      state = step === null ? none : { step };
      sure = certain;
    },
    pipe: () => {
      top().piped = true;
      state = top().before;
    },
    join: operator => {
      settle();
      const held = top();
      if (operator === '&&') {
        if (!sure) held.failed = both(held.failed, state);
        state = both(state, held.done);
        held.done = none;
      } else {
        held.done = both(held.done, state);
        state = both(state, held.failed);
        held.failed = none;
      }
      Object.assign(held, { before: state, joined: true });
      sure = false;
    },
    open: (kind, name = null) => {
      const outer = level(kind);
      stack.push(outer);
      if (name === null) return;
      outer.name = name;
      state = outer.start = outer.before = { name };
    },
    close: (...kinds) => {
      if (stack.length < 2 || !kinds.includes(top().kind)) { lost = true; return; }
      end();
      const held = stack.pop();
      if (held.kind === 'quiet') { state = held.base; return; }
      if (held.kind !== '{' && held.kind !== '(') state = both(held.all, state);
      if (held.seen && /^(for|select|while|until)$/.test(held.kind)) read.push(state);
      if (held.kind === '(' || held.name !== undefined) state = held.base;
      if (held.name === undefined) top().seen ||= held.seen;
      top().joined = true;
      sure = false;
    },
    reads: () => {
      const steps = new Set(), seen = new Set(read);
      for (const { step, name, from } of seen) {
        if (step !== undefined) steps.add(step);
        if (calls.has(name)) seen.add(calls.get(name));
        from?.forEach(held => seen.add(held));
      }
      return { has: step => steps.has(step) || (lost && looked) };
    },
  };
}
