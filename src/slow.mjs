// The package only exports its pure JavaScript build to browsers, so take it by path.
import { checkSync } from '../node_modules/recheck/lib/browser.mjs';
import { runAll } from './run.mjs';

export const HANG_CHARS = 2000;
export const SLOW_CHARS = 50000;
export const LIMIT_MS = 1000;

/** Writes a tree as a JavaScript regex, so one analyser can serve both languages. */
export function treeToJs(tree, pool) {
  const esc = (c) => `\\u{${c.codePointAt(0).toString(16)}}`;
  const all = pool.length;
  const go = (n) => {
    switch (n.t) {
      case 'char': {
        if (n.m.length === 0) return '[]';
        if (n.m.length > all / 2) {
          const s = new Set(n.m);
          return `[^${pool.filter((_, i) => !s.has(i)).map(esc).join('')}]`;
        }
        return `[${n.m.map((i) => esc(pool[i])).join('')}]`;
      }
      case 'seq':
        return n.xs.map(go).join('');
      case 'alt':
        return `(?:${n.xs.map(go).join('|')})`;
      case 'rep':
        return `(?:${go(n.x)}){${n.min},${n.max ?? ''}}`;
      case 'prev':
        return n.edge && n.m.length === 0 ? '^' : '';
      case 'next':
        return n.edge && n.m.length === 0 ? '$' : '';
      default:
        return '';
    }
  };
  return go(tree);
}

/** Stretches the analyser's attack to a chosen length. */
function stretch({ pumps, suffix }, length) {
  const fixed = suffix.length + pumps.reduce((n, p) => n + p.prefix.length, 0);
  const unit = pumps.reduce((n, p) => n + p.pump.length, 0);
  const k = Math.max(1, Math.floor((length - fixed) / unit));
  return pumps.map((p) => p.prefix + p.pump.repeat(k)).join('') + suffix;
}

/** Describes an attack in words short enough for a report. */
function describe({ pumps, suffix }, string) {
  return { length: string.length, parts: pumps.map((p) => ({ prefix: p.prefix, pump: p.pump })), suffix };
}

/**
 * @param analyse {source, flags}: what the analyser reads (JavaScript syntax)
 * @returns {{verdict: 'ok'|'slow'|'hang'|'unknown', attack?, string?, reason?}}
 */
export async function measureSlow(regex, analyse = regex) {
  let found;
  try {
    // The analyser does not know flag v, which reads most patterns as u does.
    found = checkSync(analyse.source, analyse.flags.replace(/[gyd]/g, '').replace('v', 'u'), { timeout: 5000, randomSeed: 1 });
  } catch (e) {
    return { verdict: 'unknown', reason: String(e.message).slice(0, 100) };
  }
  if (found.status === 'safe') return { verdict: 'ok' };
  if (found.status !== 'vulnerable' || !found.attack?.pumps?.length) return { verdict: 'unknown', reason: found.error?.kind === 'timeout' ? 'the analysis took too long' : 'the analyser cannot read it' };
  for (const [verdict, chars] of [['hang', HANG_CHARS], ['slow', SLOW_CHARS]]) {
    const string = stretch(found.attack, chars);
    if (string.length > chars) continue;
    const [r] = await runAll(regex.lang ?? 'js', [{ ...regex, strings: [string], time: true }], { limitMs: LIMIT_MS + 300 });
    if (r.error) return { verdict: 'unknown', reason: r.error };
    if (r.timeout || r.ms > LIMIT_MS) return { verdict, attack: describe(found.attack, string), string };
  }
  return { verdict: 'ok' };
}
