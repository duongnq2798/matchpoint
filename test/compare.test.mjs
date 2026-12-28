import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareTrees, sampleStrings, seeded } from '../src/compare.mjs';
import { makePool, mentionedChars } from '../src/pool.mjs';
import { jsTree } from '../src/tree-js.mjs';

function diff(a, b, opts) {
  const pool = makePool([...mentionedChars(a.source), ...mentionedChars(b.source)]);
  const ta = jsTree(a.source, a.flags, pool);
  const tb = jsTree(b.source, b.flags, pool);
  const d = compareTrees(ta.tree, tb.tree, pool, opts);
  const matches = (re, s) => new RegExp(re.source, re.flags.replace(/[gy]/g, '')).test(s);
  if (ta.exact && tb.exact && !opts) {
    for (const s of d.lost) assert.ok(matches(a, s) && !matches(b, s), `lost ${JSON.stringify(s)}`);
    for (const s of d.gained) assert.ok(!matches(a, s) && matches(b, s), `gained ${JSON.stringify(s)}`);
  }
  return { ...d, exact: ta.exact && tb.exact };
}

test('finds strings lost and gained', () => {
  const d = diff(/^v?\d+(\.\d+)*(-\w+)?$/, /^v?[\d.]+$/);
  assert.ok(d.lost.length > 0);
  assert.equal(d.gained[0], '.');
});
test('word boundaries', () => {
  const d = diff(/\bfoo\b/, /foo/);
  assert.equal(d.lost.length, 0);
  assert.ok(d.gained.length > 0);
});
test('ProofShift PR #14: same language, only the group changed', () => {
  const d = diff(/^sources:\s*(\[\])?\s*$/u, /^sources:\s*(?:\[\]\s*)?$/u);
  assert.deepEqual([d.lost, d.gained, d.complete], [[], [], true]);
});
test('ProofShift PR #15: a leading newline no longer counts', () => {
  const d = diff(/^\s+discovery_provider:\s*(\S+)/mu, /^[ \t]+discovery_provider:\s*(\S+)/mu);
  assert.ok(d.lost[0].startsWith('\n'));
  assert.equal(d.gained.length, 0);
});
test('ProofShift PR #24: blank value', () => {
  assert.ok(diff(/^ {4}vi:\s*(.+)$/mu, /^ {4}vi:\s*(\S.*)$/mu).lost.length > 0);
});
test('counted repeats', () => {
  const d = diff(/^a{1,100}$/, /^a{1,200}$/);
  assert.equal(d.gained[0], 'a'.repeat(101));
});
test('ignore-case, multiline and dotall flags', () => {
  assert.ok(diff(/^abc$/, /^abc$/i).gained.length > 0);
  assert.ok(diff(/^a$/, /^a$/m).gained.length > 0);
  assert.ok(diff(/^a.b$/, /^a.b$/s).gained.length > 0);
});
test('one-character lookarounds are exact', () => {
  const d = diff(/(?<!a)b(?!c)/, /b/);
  assert.equal(d.exact, true);
  assert.ok(d.gained.length > 0);
  assert.equal(d.lost.length, 0);
});
test('unicode ranges mentioned by the regex are in the pool', () => {
  assert.ok(diff(/^[\u{1F600}-\u{1F610}]$/u, /^[\u{1F600}-\u{1F620}]$/u).gained.length > 0);
});
test('anchored search', () => {
  assert.ok(diff(/a/, /a/, { anchorB: true }).lost.length > 0);
});
test('backreferences are marked as not exact', () => {
  assert.equal(diff(/(a)\1/, /aa/).exact, false);
});
test('agrees with brute force on every short string', () => {
  const alphabet = ['a', 'b', '-', '\n', ' '];
  const texts = [''];
  for (let i = 0, from = 0; i < 5; i += 1) {
    const end = texts.length;
    for (; from < end; from += 1) for (const c of alphabet) texts.push(texts[from] + c);
  }
  const sources = ['^a', 'a$', '^a*$', 'a+b?', '\\ba', 'b\\B', '^(a|b)+$', '(?=a)', '(?<=a)b', '(?!a)', '^\\s*a', '[^a]$', '^$', 'a{2,3}', '(?:a|-)*b', '^-+|-+$', '.', ''];
  let checked = 0;
  for (const fl of ['', 'm']) {
    for (const x of sources) {
      for (const y of sources) {
        const [a, b] = [new RegExp(x, fl), new RegExp(y, fl)];
        const d = diff(a, b);
        const lost = texts.some((s) => a.test(s) && !b.test(s));
        const gained = texts.some((s) => !a.test(s) && b.test(s));
        if (lost) assert.ok(d.lost.length > 0, `${a} vs ${b} should lose something`);
        if (gained) assert.ok(d.gained.length > 0, `${a} vs ${b} should gain something`);
        checked += 1;
      }
    }
  }
  assert.equal(checked, 648);
});
test('samples are repeatable', () => {
  const pool = makePool();
  const { tree } = jsTree('^a+b{2,}$', '', pool);
  assert.deepEqual(sampleStrings(tree, pool, seeded(7), 30), sampleStrings(tree, pool, seeded(7), 30));
});
