// Characters used to tell regex character sets apart. The order is a preference:
// when several characters behave the same, the first one appears in the report.
const ascii = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i));
const isLower = (c) => c >= 'a' && c <= 'z';
const isDigit = (c) => c >= '0' && c <= '9';
const isUpper = (c) => c >= 'A' && c <= 'Z';
const isPrintable = (c) => c >= ' ' && c <= '~';

const BASE = [
  ...ascii.filter(isLower),
  '1', '2', '3', '4', '5', '6', '7', '8', '9', '0',
  ...ascii.filter(isUpper),
  ...ascii.filter((c) => isPrintable(c) && !isLower(c) && !isDigit(c) && !isUpper(c)),
  '\n', '\t', '\r',
  'é', 'É', 'ß', '中', 'я', '٣',
  '\u00a0', '\u2028', '\u2029', '\u0085', '\ufeff', '\u017f', '\u212a',
  ...ascii.filter((c) => !isPrintable(c) && !'\n\t\r'.includes(c)),
];

/** The shared character list, plus characters the regexes themselves mention. */
export function makePool(extra = []) {
  const pool = [...new Set([...BASE, ...extra])];
  // Lone surrogates cannot be printed or passed between processes safely.
  return pool.filter((c) => !/^[\ud800-\udfff]$/.test(c));
}

/**
 * For JavaScript regexes without flag u or v, which read text in 16-bit units: an emoji is
 * two of them. Returns a pool of single units, and the two-unit characters built from them.
 */
export function makeUnitPool(sources) {
  const wide = [...new Set(['😀', ...sources.flatMap(mentionedChars).filter((c) => c.length === 2)])];
  const halves = new Set(wide.flatMap((c) => [c[0], c[1]]));
  const add = (n) => {
    for (const k of [n - 1, n, n + 1]) if (k >= 0xd800 && k <= 0xdfff) halves.add(String.fromCharCode(k));
  };
  for (const s of sources) {
    for (let i = 0; i < s.length; i += 1) add(s.charCodeAt(i));
    for (const m of s.matchAll(/\\u(d[89a-f][0-9a-f]{2})/gi)) add(Number.parseInt(m[1], 16));
  }
  const narrow = makePool(sources.flatMap(mentionedChars).filter((c) => c.length === 1));
  return { pool: [...narrow, ...[...halves].slice(0, 100)], wide };
}

/** Non-ASCII characters written in a regex source, with their neighbours (for ranges). */
export function mentionedChars(source) {
  const out = new Set();
  const add = (n) => {
    for (const k of [n - 1, n, n + 1]) {
      if (k > 127 && k <= 0x10ffff && !(k >= 0xd800 && k <= 0xdfff)) out.add(String.fromCodePoint(k));
    }
  };
  for (const ch of source) add(ch.codePointAt(0));
  for (const m of source.matchAll(/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\U([0-9a-f]{8})/gi)) {
    add(Number.parseInt(m[1] ?? m[2] ?? m[3] ?? m[4], 16));
  }
  return [...out].slice(0, 200);
}
