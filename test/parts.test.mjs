import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractJs } from '../src/extract-js.mjs';
import { pairRegexes } from '../src/pair.mjs';
import { runAll } from '../src/run.mjs';
import { measureSlow } from '../src/slow.mjs';

const re = (source, flags = '') => ({ lang: 'js', source, flags, method: 'search' });

test('runs regexes and returns spans and groups', async () => {
  const [r] = await runAll('js', [{ ...re('a(b)?', 'g'), strings: ['ab a', 'x', ''] }]);
  assert.deepEqual(r.matches, [[[0, 2, 'b'], [3, 4, null]], [], []]);
});
test('a hanging regex is stopped and later jobs still run', async () => {
  const jobs = [{ ...re('^(a+)+$'), strings: ['a'.repeat(40) + '!'] }, { ...re('('), strings: ['a'] }, { ...re('b'), strings: ['b'] }];
  const [a, b, c] = await runAll('js', jobs, { limitMs: 500 });
  assert.equal(a.timeout, true);
  assert.ok(b.error);
  assert.deepEqual(c.matches, [[[0, 1]]]);
});
test('finds literals, constructors, JSX and TypeScript', () => {
  const code = 'const A = /a+/g;\nclass K { m(x: string) { return x.replace(new RegExp("b" + "c", "i"), ""); } }\nconst v = <p title="x">{String(/d/.test("d"))}</p>;\nconst z = RegExp(String.raw`\\d`);';
  const r = extractJs(code, 'x.tsx');
  assert.deepEqual(r.regexes.map((x) => [x.source, x.flags, x.line, x.context]), [['a+', 'g', 1, 'A'], ['bc', 'i', 2, 'K/m'], ['d', '', 3, 'v'], ['\\d', '', 4, 'z']]);
});
test('a regex built from a variable is dynamic', () => {
  const r = extractJs('const f = (x) => new RegExp(`^${x}$`);', 'x.js');
  assert.equal(r.regexes.length, 0);
  assert.equal(r.dynamic[0].text, 'new RegExp(`^${x}$`)');
});
test('a file that does not parse is reported', () => {
  assert.ok(extractJs('const = ;', 'x.js').error);
});
test('flow and TypeScript syntax in .js files', () => {
  assert.equal(extractJs('type A = {| a: string |}; const x = /q/;', 'x.js').regexes.length, 1);
});

const at = (source, context, file = 'a.js') => ({ ...re(source), context, file });
test('moved but unchanged regexes are ignored', () => {
  assert.deepEqual(pairRegexes([at('a+', 'x')], [at('a+', 'y', 'b.js')]), { pairs: [], removed: [], added: [] });
});
test('an edited variable is paired', () => {
  const r = pairRegexes([at('^\\d+$', 'ID'), at('z', 'Z')], [at('^\\d{3}$', 'ID'), at('z', 'Z')]);
  assert.equal(r.pairs.length, 1);
  assert.equal(r.pairs[0].new.source, '^\\d{3}$');
});
test('two edits in one function pair in order', () => {
  const r = pairRegexes([at('^a+', 'f'), at('b+$', 'f')], [at('^a*', 'f'), at('b*$', 'f')]);
  assert.deepEqual(r.pairs.map((p) => [p.old.source, p.new.source]), [['^a+', '^a*'], ['b+$', 'b*$']]);
});
test('ProofShift PR #17: a replaced regex is not paired with a smaller helper', () => {
  const r = pairRegexes([at('^\\s*-\\s*\\[(F\\d+)\\](.*?)\\|\\|(.*?)\\(sources:([^)]*)\\)\\s*$', 'FACT_LINE')], [at('^\\s*-\\s*\\[(F\\d+)\\]', 'FACT_HEAD')]);
  assert.equal(r.pairs.length, 0);
  assert.equal(r.removed.length, 1);
  assert.equal(r.added.length, 1);
});

test('hang, slow and fine regexes', async () => {
  const [hang, slow, ok] = await Promise.all([measureSlow(re('^(a+)+$')), measureSlow(re('\\s+$')), measureSlow(re('abc'))]);
  assert.equal(hang.verdict, 'hang');
  assert.ok(hang.string.length <= 2000);
  assert.equal(slow.verdict, 'slow');
  assert.equal(ok.verdict, 'ok');
});
test('highlight.js ab0ed39c: one of several regexes in a place needs a closer match', () => {
  const olds = [at('(?:[A-Z]+[a-z0-9]+)+', 'NAME'), at('(?:[A-Z]+[a-z0-9]+)+[A-Z]+', 'NAME')];
  const r = pairRegexes(olds, [at('(?:[A-Z]+[a-z0-9]+)+', 'NAME'), at('[A-Z]+', 'NAME')]);
  assert.equal(r.pairs.length, 0);
});
test('black 0a2560b9: the only regex of a variable pairs even when rewritten', () => {
  const r = pairRegexes([at('^black([^A-Z0-9._-]+.*)$', 'V')], [at('^black((?:\\s*(?:~=|==|!=|<=|>=|<|>|===)\\s*[A-Za-z0-9*+._-]+)(?:\\s*,\\s*(?:~=|==)\\s*[A-Z]+)*)\\s*$', 'V')]);
  assert.equal(r.pairs.length, 1);
});

test('list items: one removed and another added is not an edit', () => {
  const r = pairRegexes([at('^\\/users\\/\\d+$', 'routes'), at('^\\/health$', 'routes')], [at('^\\/health$', 'routes'), at('^\\/orders\\/\\d+$', 'routes')]);
  assert.equal(r.pairs.length, 0);
});
test('list items that moved and changed pair with their closest match', () => {
  const r = pairRegexes([at('^customer-invoice-\\d+$', 'x'), at('^customer-receipt-\\d+$', 'x')], [at('^customer-receipt-[0-9]+$', 'x'), at('^customer-invoice-[0-9]+$', 'x')]);
  assert.ok(r.pairs.every((p) => p.old.source.slice(0, 13) === p.new.source.slice(0, 13)));
});
test('hundreds of edited regexes pair quickly', () => {
  const words = (i) => `^(?:${[1, 2, 3, 4, 5].map((k) => `bot${(i * 7919 * k) % 100003}`).join('|')})[a-z]*/\\d+(?:\\.\\d+)*$`;
  const olds = Array.from({ length: 600 }, (_, i) => at(words(i), 'bots'));
  const t = performance.now();
  const flags = pairRegexes(olds, [...olds.map((o) => ({ ...o, flags: 'i' })), at('new', 'bots')]);
  assert.equal(flags.pairs.length, 600);
  pairRegexes(olds, [...olds.map((o) => ({ ...o, source: `${o.source}x?` })), at('new', 'bots')]);
  assert.ok(performance.now() - t < 20000, `took ${performance.now() - t} ms`);
});
test('a constant that is shadowed or reassigned is not used', () => {
  assert.equal(extractJs("const p = 'user:';\nexport function f(p) { return new RegExp(p); }", 'a.js').regexes.length, 0);
  assert.equal(extractJs("const p = 'user:';\nexport const f = () => new RegExp(p);", 'a.js').regexes.length, 1);
});
test('large data files and TypeScript accessors are read', () => {
  assert.equal(extractJs(`export const D = [${'7,'.repeat(300000)}];\nconst x = /a/;`, 'a.js').regexes.length, 1);
  assert.equal(extractJs('class A { accessor x = /a/; }', 'a.ts').regexes.length, 1);
});
test('flag v and very large regexes', async () => {
  assert.equal((await measureSlow(re('^(a+)+$', 'v'))).verdict, 'hang');
});
