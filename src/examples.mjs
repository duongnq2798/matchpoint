// Chooses which differing strings a person sees: few, short, and each showing something new.

const MAX_EXAMPLES = 3;
const MAX_VARIANTS = 60;
// A set this small, such as [mc] or [+-], is a list of choices worth showing one by one.
// In a larger one, such as [a-z], any member stands for the rest.
const SHORT_LIST = 4;

const unprintable = (s) => (s.match(/[^ -~]/g) ?? []).length;

/** Sorts printable strings first, then short ones. */
export const byReadability = (a, b) => unprintable(a) - unprintable(b) || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/** @param groups lists of characters that neither regex can tell apart */
export function exampleTools(groups) {
  const names = new Map(); // character -> what it counts as
  const choices = new Map(); // character -> the other members of its short list
  for (const group of groups) {
    const members = new Set(group);
    const fold = (c) => (members.has(c.toLowerCase()) ? c.toLowerCase() : c);
    const list = [...new Set(group.map(fold))];
    const short = list.length <= SHORT_LIST;
    for (const c of group) {
      names.set(c, short ? fold(c) : list[0]);
      if (short && list.length > 1) choices.set(c, list.filter((x) => x !== fold(c)));
    }
  }

  /** The same strings with other members of short lists: ".cts" also gives ".mts". */
  const variants = (strings) => {
    const out = new Set();
    for (const s of strings) {
      const cs = [...s];
      cs.forEach((c, i) => {
        for (const other of choices.get(c) ?? []) {
          const v = [...cs.slice(0, i), other, ...cs.slice(i + 1)].join('');
          if (out.size < MAX_VARIANTS && v.isWellFormed()) out.add(v);
        }
      });
    }
    return [...out];
  };

  // "1111" reads better than "0115" when all digits count the same.
  const odd = (s) => [...s].filter((c) => (names.get(c) ?? c) !== c).length;
  const byPlainness = (a, b) => unprintable(a) - unprintable(b) || a.length - b.length || odd(a) - odd(b) || byReadability(a, b);

  /** Neighbouring pairs of characters, with the start and end of the text. */
  const pairsIn = (s) => {
    const cs = ['start', ...[...s].map((c) => names.get(c) ?? c), 'end'];
    return new Set(cs.slice(1).map((c, i) => `${cs[i]} ${c}`));
  };

  /**
   * @param found [{s, at: [from, to]}] strings, and where the regex that matches did so
   * @returns up to three strings, each with something the ones before it do not have
   */
  const pickExamples = (found) => {
    const all = new Set(found.map((f) => f.s));
    // " .jsx" says nothing new when ".jsx" alone already differs.
    const padded = ({ s, at: [from, to] }) => to - from < s.length && all.has(s.slice(from, to));
    const left = found.filter((f) => !padded(f)).map((f) => f.s).sort(byPlainness).map((s) => ({ s, pairs: pairsIn(s) }));
    const seen = new Set();
    const picked = [];
    while (picked.length < MAX_EXAMPLES) {
      let best = null;
      for (const x of left) {
        const fresh = [...x.pairs].filter((p) => !seen.has(p)).length / x.pairs.size;
        const rank = fresh >= 0.5 ? 2 : fresh > 0 ? 1 : 0; // mostly new, partly new, nothing new
        if (rank > (best?.rank ?? 0)) best = { ...x, rank };
        if (rank === 2) break;
      }
      if (!best) break;
      picked.push(best.s);
      for (const p of best.pairs) seen.add(p);
    }
    return picked;
  };

  return { variants, pickExamples };
}
