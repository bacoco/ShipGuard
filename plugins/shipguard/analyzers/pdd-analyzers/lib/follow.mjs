const CROSSED = 64;
const DEPTH = 1500;
const STEPS = 100000;
const TOTAL = 1500000;

const hole = { chunks: [null], doubt: false };

export function follow({ scopes, blocks, classes, returns, calls }) {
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
  const contains = (outer, inner) => {
    for (let id = inner; id !== null; id = blocks[id][0]) if (id === outer) return true;
    return false;
  };
  const chain = id => { const found = []; for (; id !== null; id = blocks[id][0]) found.unshift(blocks[id]); return found; };
  const exclusive = (left, right) => {
    if (contains(left, right) || contains(right, left)) return false;
    const a = chain(left), b = chain(right);
    const k = a.findIndex((item, index) => item !== b[index]);
    return Boolean(a[k] && b[k] && a[k][3] && a[k][1] === b[k][1]);
  };
  const lookup = (name, scope) => {
    for (let id = scope; id !== null; id = scopes[id].parent) {
      if ((id === scope || scopes[id].class === null) && Object.hasOwn(scopes[id].names, name)) return id;
    }
    return null;
  };
  const reaching = ({ ref, scope, pos, block }) => {
    const id = lookup(ref, scope);
    if (id === null) return { found: [], doubt: false };
    const all = scopes[id].names[ref];
    if (scopes[id].host !== scopes[scope].host) return { found: all, doubt: all.length > 1 };
    const found = [], kept = new Set();
    for (let k = all.length - 1; k >= 0; k--) {
      const [at, inside] = all[k];
      if (at >= pos || exclusive(inside, block)) continue;
      if (![...kept].some(other => contains(other, inside))) found.push(all[k]);
      kept.add(inside);
      if (contains(inside, block)) return { found, doubt: false };
    }
    return found.length ? { found, doubt: false } : { found: all, doubt: true };
  };
  const doubted = (list, doubt) => (doubt ? list.map(item => ({ ...item, doubt: true })) : list);
  const values = (list, depth) => list.flatMap(item => settle(item, depth + 1));

  const byMember = new Map();
  classes.forEach((members, id) => {
    for (const name of Object.keys(members)) byMember.set(name, [...(byMember.get(name) ?? []), id]);
  });
  const member = (name, id, depth, doubt) => guarded(`${id}.${name}`, depth, () => {
    const list = own(classes[id], name);
    return doubted(values(list, depth), doubt || list.length > 1);
  });
  const targets = (node, depth) => {
    if (node.ref !== undefined) {
      const { found, doubt } = reaching(node);
      return found.flatMap(([at, , value]) => guarded(`${node.ref}@${at}`, depth, () => doubted(settle(value, depth + 1), doubt)));
    }
    if (node.attr !== undefined) {
      if (node.class !== undefined && Object.hasOwn(classes[node.class], node.attr)) return member(node.attr, node.class, depth, false);
      const owner = node.of ? settle(node.of, depth + 1).find(item => item.node?.owner !== undefined) : null;
      if (owner && Object.hasOwn(classes[owner.node.owner], node.attr)) return member(node.attr, owner.node.owner, depth, owner.doubt);
      return (byMember.get(node.attr) ?? []).flatMap(id => member(node.attr, id, depth, true));
    }
    if (node.call !== undefined) {
      return settle(node.call, depth + 1).flatMap(({ node: called, doubt }) => (called?.function === undefined ? []
        : guarded(`${called.function}()`, depth, () => doubted(values(returns[called.function], depth), doubt))));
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
    if (!held?.list) return [{ node: null, doubt }];
    const { list, keys } = held;
    if (each) return keys ? [{ node: null, doubt }] : elements(held, depth).flatMap(item => doubted(settle(item, depth + 1), doubt));
    if (key === null || key === undefined || (keys && keys.includes(null)) || list.some(item => item?.spread !== undefined)) return doubted(values(list, depth), true);
    const index = keys ? keys.lastIndexOf(key) : key < 0 ? list.length + key : key;
    return index in list ? doubted(settle(list[index], depth + 1), doubt) : [{ node: null, doubt }];
  };
  const settle = (node, depth) => {
    if (!node || node.text !== undefined || node.list || node.cat || node.join !== undefined || node.function !== undefined || node.owner !== undefined) return [{ node, doubt: false }];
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
      if (held?.cat) return doubted(joined(held.cat, depth), doubt);
      if (held?.join === undefined) return [{ chunks: [null], doubt }];
      const found = lists(held.of, depth + 1).flatMap(({ items, doubt: unsure }) => doubted(joined(items.flatMap((item, k) => (k ? [held.join, item] : [item])), depth), doubt || unsure));
      return found.length ? found : [{ chunks: [null], doubt }];
    });
  };
  return { texts, lists, restart: () => { steps = 0; cut = false; }, isCut: () => cut };
}
