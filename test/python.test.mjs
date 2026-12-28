import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareTrees } from '../src/compare.mjs';
import { makePool } from '../src/pool.mjs';
import { askPython, runAll } from '../src/run.mjs';

const py = (source, flags = '', method = 'search') => ({ lang: 'py', source, flags, method });

test('finds patterns, aliases, flags and constants', () => {
  const code = [
    'import re', 'import re as r', 'from re import compile as c, I', 'ID = r"^\\d+$"', '',
    'A = re.compile("a" "b", re.I | re.M)', 'def f(s):', '    return r.match(ID, s) or c("q", I)', '',
    'class K:', '    def g(self, s):', '        return re.sub(r"x+", "", s, flags=re.S)', '',
    'def h(p): return re.search(p, "")', 'B = re.compile(b"raw")', 'C = re.compile(f"{ID}x")',
  ].join('\n');
  const [r] = askPython('extract', [code]);
  assert.deepEqual(r.regexes.map((x) => [x.source, x.flags, x.method, x.line, x.context]), [
    ['ab', 'im', 'search', 6, 'A'], ['^\\d+$', '', 'match', 8, 'f'], ['q', 'i', 'search', 8, 'f'], ['x+', 's', 'search', 12, 'K/g'],
  ]);
  assert.deepEqual(r.dynamic.map((d) => d.line), [14, 15, 16]);
});
test('a file that does not parse is reported', () => {
  assert.ok(askPython('extract', ['print "old"'])[0].error);
});
test('a hanging regex is stopped', async () => {
  const [a, b] = await runAll('py', [{ ...py('^(a+)+$'), strings: ['a'.repeat(40) + '!'] }, { ...py('b(c)?'), strings: ['bc'] }], { limitMs: 500 });
  assert.equal(a.timeout, true);
  assert.deepEqual(b.matches, [[[0, 2, 'c']]]);
});
test('agrees with the real engine on every short string', async () => {
  const alphabet = ['a', 'b', '-', '\n', ' '];
  const texts = [''];
  for (let i = 0, from = 0; i < 4; i += 1) {
    const end = texts.length;
    for (; from < end; from += 1) for (const c of alphabet) texts.push(texts[from] + c);
  }
  const list = [];
  for (const s of ['^a', 'a$', '^a*$', '\\Aa+\\Z', 'a+b?', '\\ba', 'b\\B', '(?=a)', '(?<=a)b', '(?!a)', '[^a]$', '^$', 'a{2,3}', '(?i:A)b', '(?:a|-)*b', '.', '']) {
    for (const f of ['', 'm']) list.push(py(s, f));
    for (const m of ['match', 'fullmatch']) list.push(py(s, '', m));
  }
  const pool = makePool();
  const trees = askPython('tree', { regexes: list, pool });
  const real = (await runAll('py', list.map((r) => ({ ...r, strings: texts })), { limitMs: 5000 })).map((r) => r.matches.map((m) => m.length > 0));
  let checked = 0;
  for (let i = 0; i < list.length; i += 1) {
    for (let j = 0; j < list.length; j += 1) {
      if (!trees[i].exact || !trees[j].exact) continue;
      const d = compareTrees(trees[i].tree, trees[j].tree, pool, { anchorA: list[i].method !== 'search', anchorB: list[j].method !== 'search' });
      const label = `${JSON.stringify(list[i])} vs ${JSON.stringify(list[j])}`;
      assert.equal(texts.some((_, k) => real[i][k] && !real[j][k]) && d.lost.length === 0, false, `${label} should lose something`);
      assert.equal(texts.some((_, k) => !real[i][k] && real[j][k]) && d.gained.length === 0, false, `${label} should gain something`);
      for (const [strings, k] of [[d.lost, 1], [d.gained, 0]]) {
        for (const s of strings) {
          const at = texts.indexOf(s);
          if (at >= 0) assert.ok(real[i][at] === Boolean(k) && real[j][at] !== Boolean(k), `${label} on ${JSON.stringify(s)}`);
        }
      }
      checked += 1;
    }
  }
  assert.ok(checked > 3000, `only ${checked} pairs checked`);
});
test('one unusual file does not stop the others', () => {
  const [a, b, c] = askPython('extract', [`x=${'-'.repeat(20000)}1`, '\ufeffimport re\nX = re.compile("a")\n', 'import re\nY = re.compile("b")\n']);
  assert.ok(a.error);
  assert.equal(b.regexes.length, 1);
  assert.equal(c.regexes.length, 1);
});
