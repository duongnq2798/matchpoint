/** Shared-text ratio, 0 to 1 (longest common subsequence). */
export function similarity(a, b) {
  let [x, y] = [a.slice(0, 400), b.slice(0, 400)];
  const total = x.length + y.length;
  if (total === 0) return 1;
  let same = 0;
  while (same < x.length && x[same] === y[same]) same += 1;
  [x, y] = [x.slice(same), y.slice(same)];
  let end = 0;
  while (end < Math.min(x.length, y.length) && x.at(-1 - end) === y.at(-1 - end)) end += 1;
  [x, y] = [x.slice(0, x.length - end), y.slice(0, y.length - end)];
  let prev = new Uint16Array(y.length + 1);
  let row = new Uint16Array(y.length + 1);
  for (let i = 0; i < x.length; i += 1) {
    const c = x.charCodeAt(i);
    for (let j = 1; j <= y.length; j += 1) row[j] = c === y.charCodeAt(j - 1) ? prev[j - 1] + 1 : Math.max(prev[j], row[j - 1]);
    [prev, row] = [row, prev];
  }
  return (2 * (same + end + prev[y.length])) / total;
}

const same = (r) => JSON.stringify([r.lang, r.source, r.flags, r.method]);
const place = (r) => JSON.stringify([r.lang, r.file, r.context]);
const group = (xs, key) => {
  const out = new Map();
  for (const x of xs) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
  return out;
};

/**
 * Splits the regexes of one place (such as the items of a list) at the ones that did not
 * change, so an item is only compared with what now stands at the same point.
 * @returns {[old[], new[]][]}
 */
function gaps(os, ns) {
  const [a, b] = [os.map(same), ns.map(same)];
  if (a.length * b.length > 4_000_000) return [[os, ns]];
  const best = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) best[i][j] = a[i] === b[j] ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  }
  const out = [[[], []]];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push([[], []]);
      i += 1;
      j += 1;
    } else if (j >= b.length || (i < a.length && best[i + 1][j] >= best[i][j + 1])) out.at(-1)[0].push(os[i++]);
    else out.at(-1)[1].push(ns[j++]);
  }
  return out;
}

/**
 * Matches old regexes to the new ones that replaced them. When it is not clear which
 * belongs to which, both stay unpaired: a wrong pair would report a false difference.
 */
export function pairRegexes(olds, news) {
  // Regexes that did not change cancel out: first within the same file, then anywhere (moved code).
  const oldLeft = new Set(olds);
  const newLeft = new Set(news);
  for (const key of [(r) => `${r.file}\0${same(r)}`, same]) {
    const waiting = group(oldLeft, key);
    for (const n of [...newLeft]) {
      const o = waiting.get(key(n))?.shift();
      if (!o) continue;
      oldLeft.delete(o);
      newLeft.delete(n);
    }
  }

  const pairs = [];
  const join = (o, n) => {
    pairs.push({ old: o, new: n });
    oldLeft.delete(o);
    newLeft.delete(n);
  };
  /** Joins the closest first. In long lists, only items at about the same position are tried. */
  const closest = (os, ns, least, allowed = () => true) => {
    const near = os.length * ns.length > 2500 ? 20 : Infinity;
    const options = [];
    os.forEach((o, i) => {
      for (let j = Math.max(0, near === Infinity ? 0 : i - near); j < Math.min(ns.length, i + near + 1); j += 1) {
        if (allowed(o, ns[j])) options.push([o.source === ns[j].source ? 2 : similarity(o.source, ns[j].source), o, ns[j]]);
      }
    });
    options.sort((a, b) => b[0] - a[0]);
    for (const [score, o, n] of options) if (score >= least && oldLeft.has(o) && newLeft.has(n)) join(o, n);
  };

  const oldPlaces = group(olds, place);
  const newPlaces = group(news, place);
  for (const key of new Set([...newLeft].map(place))) {
    const [os, ns] = [oldPlaces.get(key) ?? [], newPlaces.get(key)];
    // The only regex a place ever held is surely the one that was edited.
    const least = os.length === 1 && ns.length === 1 ? 0.3 : 0.5;
    for (const [a, b] of gaps(os, ns)) closest(a.filter((o) => oldLeft.has(o)), b.filter((n) => newLeft.has(n)), least);
  }
  // A renamed variable or function: only when the regex itself is nearly the same.
  const oldFiles = group(oldLeft, (r) => `${r.lang} ${r.file}`);
  for (const [key, ns] of group(newLeft, (r) => `${r.lang} ${r.file}`)) {
    const gone = (r, places) => !places.has(place(r));
    closest(oldFiles.get(key) ?? [], ns, 0.7, (o, n) => gone(o, newPlaces) && gone(n, oldPlaces));
  }
  return { pairs, removed: olds.filter((o) => oldLeft.has(o)), added: news.filter((n) => newLeft.has(n)) };
}
