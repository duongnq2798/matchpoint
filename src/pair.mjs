/** Shared-text ratio, 0 to 1 (longest common subsequence). */
export function similarity(a, b) {
  const [x, y] = [a.slice(0, 400), b.slice(0, 400)];
  if (x.length + y.length === 0) return 1;
  let prev = new Array(y.length + 1).fill(0);
  for (const c of x) {
    const row = [0];
    for (let j = 1; j <= y.length; j += 1) row.push(c === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]));
    prev = row;
  }
  return (2 * prev[y.length]) / (x.length + y.length);
}

const same = (r) => JSON.stringify([r.lang, r.source, r.flags, r.method]);
const score = (o, n) => similarity(o.source, n.source);

/**
 * Matches old regexes to the new ones that replaced them. When it is not clear which
 * belongs to which, both stay unpaired: a wrong pair would report a false difference.
 */
export function pairRegexes(olds, news) {
  const counts = new Map();
  for (const o of olds) counts.set(same(o), (counts.get(same(o)) ?? 0) + 1);
  const added = [];
  // Prefer to cancel within the same file, then anywhere (moved code).
  const inFile = new Map();
  for (const o of olds) {
    const k = `${o.file} ${same(o)}`;
    inFile.set(k, (inFile.get(k) ?? 0) + 1);
  }
  const later = [];
  const usedOld = new Map();
  const use = (file, key) => usedOld.set(`${file} ${key}`, (usedOld.get(`${file} ${key}`) ?? 0) + 1);
  for (const n of news) {
    const k = `${n.file} ${same(n)}`;
    if ((inFile.get(k) ?? 0) > 0) {
      inFile.set(k, inFile.get(k) - 1);
      use(n.file, same(n));
    } else later.push(n);
  }
  const leftOver = [];
  for (const o of olds) {
    const k = `${o.file} ${same(o)}`;
    if ((usedOld.get(k) ?? 0) > 0) usedOld.set(k, usedOld.get(k) - 1);
    else leftOver.push(o);
  }
  for (const n of later) {
    const i = leftOver.findIndex((o) => same(o) === same(n));
    if (i >= 0) leftOver.splice(i, 1);
    else added.push(n);
  }

  const pairs = [];
  const join = (o, n) => {
    pairs.push({ old: o, new: n });
    leftOver.splice(leftOver.indexOf(o), 1);
    added.splice(added.indexOf(n), 1);
  };
  const place = (r) => `${r.lang} ${r.file} ${r.context}`;
  for (const key of new Set(added.map(place))) {
    const os = leftOver.filter((o) => place(o) === key);
    const ns = added.filter((n) => place(n) === key);
    // The only regex a place ever held is surely the one that was edited.
    const alone = olds.filter((o) => place(o) === key).length === 1 && news.filter((n) => place(n) === key).length === 1;
    if (os.length === ns.length && os.every((o, i) => score(o, ns[i]) >= (alone ? 0.3 : 0.5))) os.forEach((o, i) => join(o, ns[i]));
  }
  const greedy = (allowed, least) => {
    const options = [];
    for (const o of leftOver) for (const n of added) if (o.lang === n.lang && allowed(o, n)) options.push([score(o, n), o, n]);
    options.sort((a, b) => b[0] - a[0]);
    for (const [s, o, n] of options) if (s >= least && leftOver.includes(o) && added.includes(n)) join(o, n);
  };
  greedy((o, n) => place(o) === place(n), 0.5);
  greedy((o, n) => o.file === n.file, 0.7);
  return { pairs, removed: leftOver, added };
}
