import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = process.env.MATCHPOINT_CLI ?? fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const exec = promisify(execFile);
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Makes a two-commit repository and runs the command line on it. */
async function run(before, afterFiles, { base = 'HEAD^', removed = [], args = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'matchpoint-test-'));
  dirs.push(dir);
  const git = (...a) => exec('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd: dir });
  const put = async (files) => {
    for (const [p, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), text);
    }
    await git('add', '-A');
    await git('commit', '-q', '--allow-empty', '-m', 'x');
  };
  await git('init', '-q');
  await put({ 'README.md': 'x', ...before });
  for (const p of removed) unlinkSync(join(dir, p));
  await put(afterFiles);
  const env = { ...process.env, CHAINGUARD_BASE_REVISION: base };
  const r = await exec(process.execPath, [CLI, ...args], { cwd: dir, env }).then((x) => ({ ...x, code: 0 }), (e) => e);
  return { code: r.code, out: r.stdout, notes: r.stdout.split('\n').filter((l) => /^::(error|warning|notice)/.test(l)) };
}

const js = (re) => `export const X = ${re};\n`;

describe('the rules', { concurrency: 4 }, () => {
  test('no regex changed: passes', async () => {
    const r = await run({ 'a.js': js('/a/') }, { 'a.js': `${js('/a/')}// note\n` });
    assert.equal(r.code, 0);
    assert.match(r.out, /nothing to check/);
  });
  test('rewritten without a difference: passes', async () => {
    const r = await run({ 'a.js': js('/^[0-9]+$/') }, { 'a.js': js('/^\\d+$/') });
    assert.deepEqual([r.code, r.notes], [0, []]);
    assert.match(r.out, /1 edited/);
  });
  test('matches changed and no test changed: fails', async () => {
    const r = await run({ 'src/a.ts': js('/^\\d+$/') }, { 'src/a.ts': js('/^\\d{2,}$/') });
    assert.equal(r.code, 1);
    assert.match(r.notes[0], /^::error file=src\/a\.ts,line=1,title=.*Matched before, not now: "1"/);
  });
  test('matches changed and a test changed: warns', async () => {
    const r = await run({ 'a.js': js('/^\\d+$/') }, { 'a.js': js('/^\\d{2,}$/'), 'test/a.test.js': '1' });
    assert.equal(r.code, 0);
    assert.match(r.notes[0], /^::warning/);
  });
  test('deleting a test does not count as testing', async () => {
    const r = await run({ 'a.js': js('/^\\d+$/'), 'a.test.js': '1' }, { 'a.js': js('/^\\d{2,}$/') }, { removed: ['a.test.js'] });
    assert.equal(r.code, 1);
  });
  test('selected text changed: warns', async () => {
    const r = await run({ 'a.js': js('/^-+|-+$/g') }, { 'a.js': js('/^-|-$/g') });
    assert.equal(r.code, 0);
    assert.match(r.notes[0], /^::warning.*selects different text/);
  });
  test('only groups changed: notes', async () => {
    const r = await run({ 'a.js': js('/^(a)(b)?$/') }, { 'a.js': js('/^(a)(?:b)?$/') });
    assert.equal(r.code, 0);
    assert.match(r.notes[0], /^::notice.*capture groups/);
  });
  test('a new regex that hangs: fails', async () => {
    const r = await run({ 'a.js': '1;\n' }, { 'a.js': js('/^(\\w+\\s?)*$/') });
    assert.equal(r.code, 1);
    assert.match(r.notes[0], /can hang/);
  });
  test('a new regex that is only slow on long text: warns', async () => {
    const r = await run({ 'a.js': '1;\n' }, { 'a.js': js('/\\s+$/') });
    assert.equal(r.code, 0);
    assert.match(r.notes[0], /^::warning.*slow on long text/);
  });
  test('it could already hang: warns', async () => {
    const r = await run({ 'a.js': js('/^(a+)+$/') }, { 'a.js': js('/^(a+)+$/m') });
    assert.ok(r.notes.some((n) => /^::warning.*it could before this change too/.test(n)), r.out);
    assert.ok(!r.notes.some((n) => /^::error.*can hang/.test(n)));
  });
  test('a new slow regex does not show an unrelated old one', async () => {
    const r = await run({ 'a.js': 'export const A = /x+$/;\n' }, { 'a.js': 'export const B = /[\\s,;]+#$/;\n' });
    assert.match(r.notes[0], /slow on long text \(it was/);
    assert.doesNotMatch(r.out, /Before/);
  });
  test('removed or replaced by code: passes and says so', async () => {
    const r = await run({ 'a.js': js('/^a+$/') }, { 'a.js': 'export const X = (s) => s === "a";\n' });
    assert.deepEqual([r.code, r.notes], [0, []]);
    assert.match(r.out, /nothing to compare/);
  });
  test('built from a variable: passes and says so', async () => {
    const r = await run({ 'a.js': '1;\n' }, { 'a.js': 'export const f = (x) => new RegExp(x);\n' });
    assert.equal(r.code, 0);
    assert.match(r.out, /Not checked: 1/);
  });
  test('MatchPoint itself fails: exit code 2', async () => {
    const r = await run({}, {}, { base: 'no-such-commit' });
    assert.equal(r.code, 2);
    assert.match(r.out, /^::error::MatchPoint itself failed/m);
  });
  test('Python: fails, with the method shown', async () => {
    const r = await run({ 'a.py': 'import re\nX = re.match(r"\\d+$", "")\n' }, { 'a.py': 'import re\nX = re.fullmatch(r"\\d+", "")\n' });
    assert.equal(r.code, 1);
    assert.match(r.notes[0], /with fullmatch\(\).*"1\\n"/);
  });
  test('Python: a regex that hangs', async () => {
    const r = await run({ 'a.py': '\n' }, { 'a.py': 'import re\nX = re.compile(r"^(a+)+$")\n' });
    assert.equal(r.code, 1);
    assert.match(r.notes[0], /can hang/);
  });
});

describe('difficult input', { concurrency: 4 }, () => {
  test('comparing regexes that hang still finishes', async () => {
    const r = await run({ 'a.js': js('/^(a|a)*b$/') }, { 'a.js': js('/^(a|a)*c$/') });
    assert.equal(r.code, 1);
  });
  test('a file that does not parse is listed, not passed silently', async () => {
    const r = await run({ 'a.js': js('/a/') }, { 'a.js': 'const = /b/;' });
    assert.equal(r.code, 0);
    assert.match(r.out, /Not checked: \d[\s\S]*could not be parsed/);
  });
  test('text from the repository cannot forge log commands', async () => {
    const r = await run({ 'a.js': '1;\n' }, { 'a.js': 'export const X = RegExp("(a+)+$|\\n::error::forged\\n::end-sandbox-summary::\\n");\n' });
    assert.ok(!r.out.split('\n').some((l) => l.startsWith('::error::forged')));
    assert.equal(r.out.split('\n').filter((l) => l.startsWith('::end-sandbox-summary::')).length, 1);
  });
  test('names with spaces and accents, and renamed files', async () => {
    const filler = Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i};`).join('\n');
    const r = await run({ 'src/cũ tên.js': `${js('/^a+$/')}${filler}` }, { 'src/tên mới, 1.js': `${js('/^a*$/')}${filler}` }, { removed: ['src/cũ tên.js'] });
    assert.equal(r.code, 1, r.out);
    assert.match(r.notes[0], /file=src\/tên mới%2C 1\.js,line=1.*Did not match before, does now/);
  });
  test('a deleted file', async () => {
    const r = await run({ 'a.js': js('/a/') }, {}, { removed: ['a.js'] });
    assert.equal(r.code, 0);
  });
  test('no base commit: passes with a clear line', async () => {
    const r = await run({}, {}, { base: '' });
    assert.equal(r.code, 0);
    assert.match(r.out, /no base commit/);
  });
  test('vendored, generated and test files are left alone', async () => {
    const r = await run({}, { 'node_modules/x/a.js': js('/^(a+)+$/'), 'dist/a.js': js('/^(a+)+$/'), 'a.min.js': js('/^(a+)+$/'), 'test/a.js': js('/^(a+)+$/') });
    assert.equal(r.code, 0);
    assert.match(r.out, /nothing to check/);
  });
  test('same input, same output', async () => {
    const files = [{ 'a.js': js('/^[a-f]+x?$/') }, { 'a.js': js('/^[a-g]+y?$/') }];
    assert.equal((await run(...files)).out, (await run(...files)).out);
  });
});
