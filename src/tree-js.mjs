import { RegExpParser } from '@eslint-community/regexpp';

// Tree nodes shared by both languages. `m` lists indexes into the character pool.
//   {t:'char', m}  {t:'seq', xs}  {t:'alt', xs}  {t:'rep', x, min, max|null}
//   {t:'prev', m, edge}  {t:'next', m, edge}   zero-width: what stands on that side
// `edge` says whether the start (prev) or the end (next) of the text is accepted.
export const EMPTY = { t: 'seq', xs: [] };
const LINE_ENDS = /[\n\r\u2028\u2029]/;

export function jsTree(source, flags, pool) {
  const f = flags.replace(/[gyd]/g, '');
  const unicode = /[uv]/.test(f);
  const ast = new RegExpParser({ ecmaVersion: 2025 }).parsePattern(source, 0, source.length, {
    unicode: f.includes('u'),
    unicodeSets: f.includes('v'),
  });
  let exact = true;
  const cache = new Map();
  const inexact = (node) => {
    exact = false;
    return node;
  };

  const members = (raw, fl) => {
    const key = `${fl}/${raw}`;
    if (!cache.has(key)) {
      const re = new RegExp(`^(?:${raw})$`, fl.replace('m', ''));
      cache.set(key, pool.flatMap((c, i) => ((unicode || c.length === 1) && re.test(c) ? [i] : [])));
    }
    return cache.get(key);
  };
  const edgeSet = (fl) => (fl.includes('m') ? pool.flatMap((c, i) => (LINE_ENDS.test(c) ? [i] : [])) : []);
  const complement = (m) => {
    const s = new Set(m);
    return pool.flatMap((_, i) => (s.has(i) ? [] : [i]));
  };

  /** The character set of a node that always matches exactly one character, or null. */
  const single = (alternatives, fl) => {
    const all = new Set();
    for (const alt of alternatives) {
      if (alt.elements.length !== 1) return null;
      const el = alt.elements[0];
      if (!['Character', 'CharacterSet', 'CharacterClass'].includes(el.type) || el.strings) return null;
      for (const i of members(el.raw, fl)) all.add(i);
    }
    return [...all];
  };

  const alternatives = (alts, fl) => {
    const xs = alts.map((a) => ({ t: 'seq', xs: a.elements.map((e) => walk(e, fl)) }));
    return xs.length === 1 ? xs[0] : { t: 'alt', xs };
  };

  const walk = (n, fl) => {
    switch (n.type) {
      case 'Character':
      case 'CharacterSet':
      case 'CharacterClass':
      case 'ExpressionCharacterClass': {
        const node = { t: 'char', m: members(n.raw, fl) };
        // Sets that can match several characters at once (flag v).
        return fl.includes('v') && n.type !== 'Character' && /\\q|\\p\{(RGI|Basic_Emoji|Emoji_Keycap)/.test(n.raw) ? inexact(node) : node;
      }
      case 'Group': {
        let inner = fl;
        if (n.modifiers) {
          for (const k of ['ignoreCase', 'multiline', 'dotAll']) {
            const letter = { ignoreCase: 'i', multiline: 'm', dotAll: 's' }[k];
            if (n.modifiers.remove?.[k]) inner = inner.replace(letter, '');
            if (n.modifiers.add?.[k] && !inner.includes(letter)) inner += letter;
          }
        }
        return alternatives(n.alternatives, inner);
      }
      case 'CapturingGroup':
        return alternatives(n.alternatives, fl);
      case 'Quantifier':
        return { t: 'rep', x: walk(n.element, fl), min: n.min, max: n.max === Infinity ? null : n.max };
      case 'Backreference':
        return inexact(EMPTY);
      case 'Assertion': {
        if (n.kind === 'start') return { t: 'prev', m: edgeSet(fl), edge: true };
        if (n.kind === 'end') return { t: 'next', m: edgeSet(fl), edge: true };
        if (n.kind === 'word') {
          const w = members('\\w', fl);
          const nw = complement(w);
          const both = (a, ae, b, be) => ({ t: 'seq', xs: [{ t: 'prev', m: a, edge: ae }, { t: 'next', m: b, edge: be }] });
          return n.negate
            ? { t: 'alt', xs: [both(w, false, w, false), both(nw, true, nw, true)] }
            : { t: 'alt', xs: [both(w, false, nw, true), both(nw, true, w, false)] };
        }
        const m = single(n.alternatives, fl);
        if (!m) return inexact(EMPTY);
        return { t: n.kind === 'lookahead' ? 'next' : 'prev', m: n.negate ? complement(m) : m, edge: n.negate };
      }
      default:
        return inexact(EMPTY);
    }
  };
  const tree = alternatives(ast.alternatives, f);
  return { tree, exact };
}
