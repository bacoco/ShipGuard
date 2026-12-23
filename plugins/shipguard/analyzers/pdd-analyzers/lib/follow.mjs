const CROSSED = 64;
const DEPTH = 1500;
const STEPS = 100000;
const TOTAL = 1500000;

function aligned(item) {
  if (!item.chunks.every(Boolean)) return item;
  const text = item.chunks.map(chunk => chunk.text).join('');
  const margins = text.split('\n').filter(line => /[^ \t]/.test(line)).map(line => /^[ \t]*/.exec(line)[0].length);
  const margin = Math.min(...(margins.length < 5000 ? margins : [0]));
  if (!margin || margin === Infinity) return item;
  const chunks = [];
  let column = 0;
  for (const chunk of item.chunks) {
    const points = [...chunk.text], place = index => {
      const run = chunk.runs.findLast(entry => entry[0] <= index) ?? chunk.runs[0];
      return [run[1], run[2] + (run[3] ? index - run[0] : 0), run[3]];
    };
    const starts = new Set(chunk.runs.map(run => run[0])), runs = [];
    let kept = '', count = 0, jump = true;
    points.forEach((point, index) => {
      const gone = point !== '\n' && column < margin;
      column = point === '\n' ? 0 : column + 1;
      if (gone) { jump = true; return; }
      if (jump || starts.has(index)) runs.push([count, ...place(index)]);
      jump = false;
      kept += point;
      count++;
    });
    if (count) chunks.push({ text: kept, runs });
  }
  return { ...item, chunks };
}

const hole = { chunks: [null], doubt: false };

export function follow({ vars, defs, classes, bases, loose, returns, calls }) {
  const active = new Set();
  let steps = 0, total = 0, cut = false;
  const spent = (size = 1) => {
    steps += size;
    total += size;
    if (steps > STEPS || total > TOTAL) cut = true;
    return cut;
  };
  const guarded = (key, depth, compute) => {
    if (active.has(key)) return [];
    if (depth > DEPTH || spent()) { cut = true; return []; }
    active.add(key);
    try { return compute(); } finally { active.delete(key); }
  };
  const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : []);
  const doubted = (list, doubt) => (doubt ? list.map(item => ({ ...item, doubt: true })) : list);
  const values = (list, depth) => list.flatMap(item => settle(item, depth + 1));

  const outside = new Set(loose);
  const byMember = new Map();
  classes.forEach((members, id) => {
    for (const name of Object.keys(members)) byMember.set(name, [...(byMember.get(name) ?? []), id]);
  });
  let parents = null;
  const descends = (heir, id, seen = new Set()) => {
    parents ??= bases.map(list => list.flatMap(item => settle(item, 0)).flatMap(({ node }) => (node?.owner === undefined ? [] : [node.owner])));
    if (seen.has(heir)) return false;
    seen.add(heir);
    return parents[heir].some(parent => parent === id || descends(parent, id, seen));
  };
  const holder = (id, name, seen = new Set()) => {
    if (id === undefined || seen.has(id)) return null;
    if (Object.hasOwn(classes[id], name)) return id;
    seen.add(id);
    descends(id, id);
    return parents[id].map(parent => holder(parent, name, seen)).find(found => found !== null) ?? null;
  };
  const member = (name, id, depth, doubt) => guarded(`${id}.${name}`, depth, () => {
    const list = own(classes[id], name);
    return doubted(values(list, depth), doubt || list.length > 1 || outside.has(name) || classes.some((members, heir) => heir !== id && Object.hasOwn(members, name) && descends(heir, id)));
  });
  const targets = (node, depth) => {
    if (node.var !== undefined) {
      const { defs: all, shared } = vars[node.var];
      const doubt = shared || (!node.defs && all.length > 1);
      return (node.defs ?? all).flatMap(id => guarded(`=${id}`, depth, () => doubted(settle(defs[id], depth + 1), doubt)));
    }
    if (node.maybe !== undefined) return doubted(settle(node.maybe, depth + 1), true);
    if (node.attr !== undefined) {
      if (node.class !== undefined && Object.hasOwn(classes[node.class], node.attr)) return member(node.attr, node.class, depth, false);
      const owners = (node.of ? settle(node.of, depth + 1) : []).map(({ node: held, doubt }) => ({ id: holder(held?.owner ?? held?.instance, node.attr), doubt })).filter(({ id }) => id !== null);
      if (owners.length) return owners.flatMap(({ id, doubt }) => member(node.attr, id, depth, doubt));
      return (byMember.get(node.attr) ?? []).flatMap(id => member(node.attr, id, depth, true));
    }
    if (node.call !== undefined) {
      return settle(node.call, depth + 1).flatMap(({ node: called, doubt }) => (called?.owner !== undefined ? [{ node: { instance: called.owner }, doubt }] : called?.function === undefined ? []
        : guarded(`${called.function}()`, depth, () => doubted(values(returns[called.function], depth), doubt))));
    }
    if (node.times !== undefined) {
      const [left, right] = node.times.map(item => settle(item, depth + 1));
      return [[left, right], [right, left]].flatMap(([texts, counts]) => {
        const known = counts.length > 0 && counts.every(item => item.node?.number !== undefined && !item.doubt);
        if (known && counts.every(item => item.node.number <= 0)) return [];
        return doubted(texts.filter(item => item.node && item.node.number === undefined), !known || counts.some(item => item.node.number <= 0));
      });
    }
    if (node.param !== undefined) {
      return guarded(`${node.param}(${node.name})`, depth, () => received(node.param).flatMap(({ args, named, doubt }) => {
        const spread = args.findIndex(item => item?.spread !== undefined);
        const given = Object.hasOwn(named, node.name) ? named[node.name]
          : node.index >= 0 && node.index < args.length && (spread < 0 || node.index < spread) ? args[node.index] : undefined;
        return given === undefined ? [] : doubted(settle(given, depth + 1), doubt);
      }));
    }
    if (node.item !== undefined) return settle(node.item, depth + 1).flatMap(({ node: held, doubt }) => picked(node, held, doubt, depth));
    return node.any.flatMap(item => settle(item, depth + 1));
  };
  const picked = ({ key, each }, held, doubt, depth) => {
    const id = typeof key === 'string' ? holder(held?.owner ?? held?.instance, key) : null;
    if (id !== null) return member(key, id, depth, doubt);
    if (!held?.list) return [{ node: null, doubt }];
    const { list, keys } = held;
    if (each) return keys ? [{ node: null, doubt }] : elements(held, depth).flatMap(item => doubted(settle(item, depth + 1), doubt));
    if (key === null || key === undefined || (keys && keys.includes(null)) || list.some(item => item?.spread !== undefined)) return doubted(values(list, depth), true);
    const index = keys ? keys.lastIndexOf(key) : key < 0 ? list.length + key : key;
    return index in list ? doubted(settle(list[index], depth + 1), doubt) : [{ node: null, doubt }];
  };
  const settle = (node, depth) => {
    if (!node || node.text !== undefined || node.list || node.cat || node.join !== undefined || node.dedent !== undefined || node.function !== undefined || node.owner !== undefined || node.number !== undefined) return [{ node, doubt: false }];
    if (node.spread !== undefined) return [{ node: null, doubt: false }];
    const found = targets(node, depth);
    spent(found.length);
    return found.length ? found : [{ node: null, doubt: false }];
  };
  let given = null;
  const received = key => {
    if (!given) {
      given = new Map();
      for (const { callee, args, named } of calls) {
        for (const { node, doubt } of settle(callee, 0)) if (node?.function !== undefined) given.set(node.function, [...(given.get(node.function) ?? []), { args, named, doubt }]);
      }
    }
    return given.get(key) ?? [];
  };
  const elements = (node, depth) => node.list.flatMap(item => (item?.spread === undefined ? [item] : lists(item.spread, depth + 1)[0]?.items ?? [null]));
  const lists = (node, depth) => {
    if (depth > DEPTH) return [];
    return settle(node, depth).flatMap(({ node: held, doubt }) => {
      if (held?.list) return [{ items: elements(held, depth), doubt }];
      if (!held?.cat) return [];
      const parts = held.cat.map(part => lists(part, depth + 1)[0]);
      return parts.some(Boolean) ? [{ items: parts.flatMap(part => part?.items ?? [null]), doubt: doubt || parts.some(part => part?.doubt) }] : [];
    });
  };
  const joined = (parts, depth) => {
    let done = [{ chunks: [], doubt: false }];
    for (const part of parts) {
      const next = texts(part, depth + 1);
      if (next.length === 1 && done.length === 1) {
        done[0] = { chunks: done[0].chunks, doubt: done[0].doubt || next[0].doubt };
        for (const chunk of next[0].chunks) done[0].chunks.push(chunk);
        if (spent(next[0].chunks.length)) return done;
        continue;
      }
      const cross = done.length * next.length <= CROSSED;
      const size = cross ? done.length * next.length : Math.max(done.length, next.length);
      if (spent(size * (done[0].chunks.length + 1))) return [done[0]];
      done = Array.from({ length: size }, (_, k) => {
        const left = done[cross ? Math.floor(k / next.length) : k % done.length], right = next[k % next.length];
        return { chunks: [...left.chunks, ...right.chunks], doubt: left.doubt || right.doubt };
      });
    }
    return done;
  };
  const texts = (node, depth = 0) => {
    if (depth > DEPTH || spent()) { cut = true; return [hole]; }
    return settle(node, depth).flatMap(({ node: held, doubt }) => {
      if (held?.text !== undefined) return [{ chunks: [held], doubt }];
      if (held?.dedent !== undefined) return doubted(texts(held.dedent, depth + 1).map(aligned), doubt);
      if (held?.cat) return doubted(joined(held.cat, depth), doubt);
      if (held?.join === undefined) return [{ chunks: [null], doubt }];
      const found = lists(held.of, depth + 1).flatMap(({ items, doubt: unsure }) => doubted(joined(items.flatMap((item, k) => (k ? [held.join, item] : [item])), depth), doubt || unsure));
      return found.length ? found : [{ chunks: [null], doubt }];
    });
  };
  const local = (node, name) => settle(node, 0).some(({ node: held }) => holder(held?.instance, name) !== null || held?.keys?.includes(name));
  return { texts, local, lists, restart: () => { steps = 0; cut = false; }, isCut: () => cut };
}
