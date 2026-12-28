// Finds strings that one regex matches and the other does not, by walking both
// regexes side by side, one character at a time, shortest strings first.

const MAX_NODES = 6000;
const MAX_STATES = 20000;

export class TooLarge extends Error {}

/** Turns a tree into numbered steps: {char:m,to} {split:[...]} {side,m,edge,to} {accept}. */
function compile(tree) {
  const nodes = [];
  const add = (n) => {
    if (nodes.length >= MAX_NODES) throw new TooLarge('regex is too large to compare');
    return nodes.push(n) - 1;
  };
  const build = (n, to) => {
    switch (n.t) {
      case 'char':
        return add({ m: new Set(n.m), to });
      case 'seq':
        return n.xs.reduceRight((next, x) => build(x, next), to);
      case 'alt':
        return add({ split: n.xs.map((x) => build(x, to)) });
      case 'prev':
      case 'next':
        return add({ side: n.t, m: new Set(n.m), edge: n.edge, to });
      case 'rep': {
        let next = to;
        if (n.max === null) {
          const loop = add({ split: [to] });
          nodes[loop].split.push(build(n.x, loop));
          next = loop;
        } else {
          for (let i = n.min; i < n.max; i += 1) next = add({ split: [to, build(n.x, next)] });
        }
        for (let i = 0; i < n.min; i += 1) next = build(n.x, next);
        return next;
      }
      default:
        throw new Error(`unknown node ${n.t}`);
    }
  };
  const accept = add({ accept: true });
  return { nodes, start: build(tree, accept) };
}

/** Groups pool characters that no part of any of the regexes can tell apart. */
export function charGroups(trees, pool) {
  const lists = new Set();
  const walk = (n) => {
    if (n.m) lists.add(n.m);
    for (const x of n.xs ?? (n.x ? [n.x] : [])) walk(x);
  };
  trees.forEach(walk);
  const unique = [...new Map([...lists].map((m) => [m.join(), new Set(m)])).values()];
  const groups = new Map();
  pool.forEach((_, i) => {
    const key = unique.map((s) => (s.has(i) ? 1 : 0)).join('');
    if (groups.has(key)) groups.get(key).push(i);
    else groups.set(key, [i]);
  });
  return [...groups.values()];
}

/** Everything reachable without reading a character, given both neighbours (-1 = edge). */
function closure(machine, states, prev, next) {
  const seen = new Set(states);
  const stack = [...states];
  const reads = [];
  let accepted = false;
  while (stack.length > 0) {
    const n = machine.nodes[stack.pop()];
    let out = [];
    if (n.accept) accepted = true;
    else if (n.split) out = n.split;
    else if (n.side) {
      const c = n.side === 'prev' ? prev : next;
      if (c === -1 ? n.edge : n.m.has(c)) out = [n.to];
    } else reads.push(n);
    for (const s of out) {
      if (!seen.has(s)) {
        seen.add(s);
        stack.push(s);
      }
    }
  }
  return { accepted, reads };
}

/**
 * @param opts.anchorA / anchorB  the match must begin at the start of the text
 * @returns {{lost: string[], gained: string[], complete: boolean}}
 *   lost: only `a` matches; gained: only `b` matches; complete: every case was visited
 */
export function compareTrees(a, b, pool, opts = {}) {
  const { anchorA = false, anchorB = false, wanted = 40, budgetMs = 4000 } = opts;
  const A = compile(a);
  const B = compile(b);
  const reps = charGroups([a, b], pool).map((g) => g[0]);
  const prevSets = [A, B].flatMap(({ nodes }) => nodes.filter((n) => n.side === 'prev').map((n) => n.m));
  const prevKey = (p) => (p === -1 ? '^' : prevSets.map((s) => (s.has(p) ? 1 : 0)).join(''));

  const lost = [];
  const gained = [];
  const deadline = performance.now() + budgetMs;
  const first = { sa: [A.start], sb: [B.start], da: false, db: false, prev: -1, from: null, c: -1 };
  const seen = new Set();
  let layer = [first];
  let complete = true;

  const text = (st) => {
    const cs = [];
    for (let s = st; s.from; s = s.from) cs.push(pool[s.c]);
    return cs.reverse().join('');
  };

  while (layer.length > 0) {
    const nextLayer = [];
    for (const st of layer) {
      if (seen.size > MAX_STATES || performance.now() > deadline) return { lost, gained, complete: false };
      for (const c of [-1, ...reps]) {
        const ca = st.da ? { accepted: true, reads: [] } : closure(A, st.sa, st.prev, c);
        const cb = st.db ? { accepted: true, reads: [] } : closure(B, st.sb, st.prev, c);
        if (c === -1) {
          if (ca.accepted !== cb.accepted) {
            const list = ca.accepted ? lost : gained;
            const s = text(st);
            if (list.length < wanted && s.isWellFormed()) list.push(s); // half an emoji is not text
          }
          continue;
        }
        if (ca.accepted && cb.accepted) continue; // both match whatever follows
        const step = (r, start, anchored) => {
          if (r.accepted) return [];
          const to = new Set(anchored ? [] : [start]);
          for (const n of r.reads) if (n.m.has(c)) to.add(n.to);
          return [...to].sort((x, y) => x - y);
        };
        const sa = step(ca, A.start, anchorA);
        const sb = step(cb, B.start, anchorB);
        const key = `${ca.accepted ? '+' : sa.join()}|${cb.accepted ? '+' : sb.join()}|${prevKey(c)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        nextLayer.push({ sa, sb, da: ca.accepted, db: cb.accepted, prev: c, from: st, c });
      }
    }
    layer = nextLayer;
    if (lost.length >= wanted && gained.length >= wanted) {
      complete = false;
      break;
    }
  }
  return { lost, gained, complete };
}

/** Small seeded generator, so the same input always gives the same strings. */
export function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @returns a function that makes a string the tree is likely to match; `force` sets how often one part repeats */
function generator(pool, rng, force = null) {
  const pick = (xs) => xs[Math.floor(rng() * xs.length)];
  const gen = (n) => {
    if (n === force?.node) return gen(n.x).repeat(force.times);
    switch (n.t) {
      case 'char':
        if (n.m.length === 0) return '';
        return pool[rng() < 0.7 ? n.m[0] : pick(n.m)];
      case 'seq':
        return n.xs.map(gen).join('');
      case 'alt':
        return gen(pick(n.xs));
      case 'rep': {
        const most = Math.min(n.max ?? n.min + 3, n.min + 3);
        const k = Math.min(n.min + Math.floor(rng() * (most - n.min + 1)), 200);
        let out = '';
        for (let i = 0; i < k && out.length < 400; i += 1) out += gen(n.x);
        return out;
      }
      default:
        return '';
    }
  };
  return gen;
}

/** Strings around each large length limit, such as 5,000 and 5,001 letters for {1,5000}. */
export function limitStrings(tree, pool, rng) {
  const reps = [];
  const walk = (n) => {
    if (n.t === 'rep' && Math.max(n.min, n.max ?? 0) >= 100) reps.push(n);
    for (const x of n.xs ?? (n.t === 'rep' ? [n.x] : [])) walk(x);
  };
  walk(tree);
  const out = new Set();
  for (const node of reps.slice(0, 6)) {
    for (const times of new Set([node.min - 1, node.min, node.max ?? node.min, (node.max ?? node.min) + 1])) {
      if (times < 0 || times > 100_000) continue;
      const s = generator(pool, rng, { node, times })(tree);
      if (s.length <= 100_000 && s.isWellFormed()) out.add(s);
    }
  }
  return [...out];
}

/** Strings the regex is likely to match, plus padded and damaged versions of them. */
export function sampleStrings(tree, pool, rng, count) {
  const pick = (xs) => xs[Math.floor(rng() * xs.length)];
  const gen = generator(pool, rng);
  const pads = ['', '', ' ', '  ', '\n', '\t', 'a', '-', '\n\n', '1'];
  const out = new Set();
  for (let i = 0; i < count; i += 1) {
    const s = gen(tree);
    out.add(s);
    out.add(pick(pads) + s + pick(pads));
    if (rng() < 0.3) out.add(s + pick(pads) + s);
    if (s.length > 0 && s.length < 200) {
      const at = Math.floor(rng() * s.length);
      out.add(s.slice(0, at) + s.slice(at + 1));
      out.add(s.slice(0, at) + s[at] + s.slice(at));
      out.add(s.slice(0, at) + pick([' ', '\n', '-', '.', 'a', '1', '\r']) + s.slice(at));
    }
  }
  return [...out].filter((s) => s.length <= 500 && s.isWellFormed());
}
