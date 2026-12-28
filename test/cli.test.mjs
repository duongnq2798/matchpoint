import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, symlinkSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = process.env.MATCHPOINT_CLI ?? fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const exec = promisify(execFile);
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** Makes a two-commit repository and runs the command line on it. */
async function run(before, afterFiles, { base = 'HEAD^', removed = [], args = [], cli = CLI, submodule = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'matchpoint-test-'));
  dirs.push(dir);
  const git = (...a) => exec('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd: dir });
  const put = async (files, all = true) => {
    for (const [p, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), text);
    }
    await git('add', ...(all ? ['-A'] : ['--', ...Object.keys(files)]));
    await git('commit', '-q', '--allow-empty', '-m', 'x');
  };
  await git('init', '-q');
  await put({ 'README.md': 'x', ...before });
  for (const p of removed) unlinkSync(join(dir, p));
  if (submodule) await git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},${submodule}`);
  await put(afterFiles, !submodule);
  const env = { ...process.env, CHAINGUARD_BASE_REVISION: base };
  const r = await exec(process.execPath, [cli, ...args], { cwd: dir, env }).then((x) => ({ ...x, code: 0 }), (e) => e);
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

describe('scripts, docs and setup.py only warn', { concurrency: 4 }, () => {
  const py = (re) => `import re\nX = re.compile(r"${re}")\n`;
  test('changed matches', async () => {
    const r = await run(
      { 'scripts/release.js': js('/^a+$/'), 'docs/conf.py': py('^a+$'), 'setup.py': py('^a+$') },
      { 'scripts/release.js': js('/^b+$/'), 'docs/conf.py': py('^b+$'), 'setup.py': py('^b+$') },
    );
    assert.equal(r.code, 0, r.out);
    assert.equal(r.notes.filter((n) => n.startsWith('::warning')).length, 3);
    assert.doesNotMatch(r.out, /A test changed/);
    assert.match(r.notes[0], /only a warning/);
  });
  test('a regex that can hang', async () => {
    const r = await run({}, { 'scripts/x.js': js('/^(a+)+$/') });
    assert.equal(r.code, 0, r.out);
    assert.match(r.notes[0], /^::warning.*can hang/);
  });
  test('a scripts folder inside the source still fails', async () => {
    const r = await run({ 'src/scripts/a.js': js('/^a+$/') }, { 'src/scripts/a.js': js('/^b+$/') });
    assert.equal(r.code, 1, r.out);
  });
});

describe('the examples shown', { concurrency: 4 }, () => {
  const examples = async (before, now, ext = 'js') => {
    const code = (x) => (ext === 'py' ? `import re\nX = re.compile(${x})\n` : js(x));
    const r = await run({ [`a.${ext}`]: code(before) }, { [`a.${ext}`]: code(now) });
    const of = (label) => r.notes[0]?.match(new RegExp(`${label}: (.*?)(?:%0A|$)`))?.[1] ?? '';
    return { lost: of('Matched before, not now'), gained: of('Did not match before, does now') };
  };
  test('every kind of loss is shown, not three forms of one', async () => {
    const d = await examples('/\\.(?:[mc]?[jt]s|[jt]sx)$/i', '/\\.(?:[mc]?js|tsx?)$/i');
    assert.deepEqual(d, { lost: '".cts", ".jsx", ".mts"', gained: '' });
  });
  test('different words are different examples', async () => {
    assert.equal((await examples('/^(?:get|post|put|delete)$/', '/^get$/')).lost, '"put", "post", "delete"');
    assert.equal((await examples('/^cat$/', '/^(?:cat|dog|bird)$/')).gained, '"dog", "bird"');
  });
  test('a short list of characters is spelled out', async () => {
    assert.match((await examples('/^[+-]?\\d+$/', '/^\\d+$/')).lost, /^"\+1", "-1"/);
  });
  test('characters of a large set count as one example', async () => {
    assert.equal((await examples('/^[a-z\\d]$/', '/^\\d$/')).lost, '"a"');
  });
  test('extra text around a match is not a new example', async () => {
    assert.equal((await examples('/\\.jsx?$/', '/\\.js$/')).lost, '".jsx"');
    assert.equal((await examples("r'\\.pyi?$'", "r'\\.py$'", 'py')).lost, '".pyi"');
  });
  test('text around a match is kept when it makes the difference', async () => {
    assert.match((await examples('/cat/', '/\\bcat\\b/')).lost, /^"\wcat", "cat\w"/);
  });
  test('both ends of a length limit are shown', async () => {
    assert.equal((await examples('/^\\d+$/', '/^\\d{2,3}$/')).lost, '"1", "1111"');
  });
});

describe('found in review', { concurrency: 4 }, () => {
  test('a repository without JavaScript or Python passes quietly', async () => {
    const r = await run({ 'main.go': 'package main\n' }, { 'main.go': 'package main // x\n', 'a.yml': 'x: 1\n' });
    assert.deepEqual([r.code, r.notes], [0, []]);
    assert.match(r.out, /nothing to check/);
  });
  const edit = [{ 'a.js': js('/^a+$/') }, { 'a.js': js('/^b+$/') }];
  test('every JavaScript and TypeScript file ending is read', async () => {
    const files = ['js', 'cjs', 'mjs', 'jsx', 'ts', 'cts', 'mts', 'tsx'].map((e) => `src/${e}.${e}`);
    const all = (re) => Object.fromEntries(files.map((f) => [f, js(re)]));
    const r = await run(all('/^\\d+$/'), all('/^\\d{2,}$/'));
    assert.equal(r.code, 1);
    assert.deepEqual(files.filter((f) => !r.out.includes(f)), []);
  });
  test('works when reached through a link', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matchpoint-test-'));
    dirs.push(dir);
    symlinkSync(dirname(dirname(CLI)), join(dir, 'link'), 'junction');
    const r = await run(...edit, { cli: join(dir, 'link', basename(dirname(CLI)), 'cli.mjs') });
    assert.equal(r.code, 1);
  });
  test('a submodule named like a code file', async () => {
    const r = await run(...edit, { submodule: 'lib/three.js' });
    assert.equal(r.code, 1, r.out);
  });
  test('a file name that is not UTF-8', { skip: process.platform !== 'linux' && 'needs Linux file names' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matchpoint-test-'));
    dirs.push(dir);
    const git = (...a) => exec('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: dir });
    const name = Buffer.concat([Buffer.from(`${dir}/caf`), Buffer.from([0xe9]), Buffer.from('.js')]);
    await git('init', '-q');
    for (const re of ['/^a+$/', '/^b+$/']) {
      writeFileSync(name, js(re));
      await git('add', '-A');
      await git('commit', '-q', '-m', 'x');
    }
    const r = await exec(process.execPath, [CLI, '--base', 'HEAD^'], { cwd: dir }).then(() => ({ code: 0 }), (e) => e);
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.stdout, /Matched before, not now/);
  });
  test('Django tests.py counts as a test and is not checked itself', async () => {
    const r = await run({ 'app/v.py': 'import re\nX = re.compile(r"^a+$")\n' }, { 'app/v.py': 'import re\nX = re.compile(r"^b+$")\n', 'app/tests.py': 'import re\nY = re.compile(r"^(a+)+$")\n' });
    assert.equal(r.code, 0, r.out);
    assert.equal(r.notes.length, 1);
  });
  test('invalid new regexes are listed as not checked', async () => {
    const r = await run({}, { 'a.js': 'export const X = new RegExp("(a");\n', 'b.py': 'import re\nX = re.compile(r"(\\d+")\n' });
    assert.equal(r.code, 0);
    assert.match(r.out, /Not checked: 2/);
  });
  test('source folders called build are read, vendored files are counted', async () => {
    const r = await run({ 'src/build/p.ts': js('/^a+$/') }, { 'src/build/p.ts': js('/^b+$/'), 'vendor/x.js': js('/a/') });
    assert.equal(r.code, 1);
    assert.match(r.out, /1 vendored or generated file/);
  });
  test('emoji and flag u', async () => {
    const r = await run({ 'a.js': js('/^😀$/'), 'b.js': js('/^.$/'), 'c.js': js('/[\\ud83c-\\ud83e][\\udc00-\\udfff]/') }, { 'a.js': js('/^😁$/'), 'b.js': js('/^.$/u'), 'c.js': js('/[\\ud83c-\\ud83d][\\udc00-\\udfff]/') });
    assert.equal(r.notes.filter((n) => n.startsWith('::error')).length, 3, r.out);
  });
  test('large length limits', async () => {
    const r = await run({ 'a.js': js('/^[a-z]{1,5000}$/') }, { 'a.js': js('/^[a-z]{1,9000}$/') });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /5,001 characters/);
  });
  test('says when a regex was only compared on samples', async () => {
    const r = await run({ 'a.js': js('/^(a|b)\\1$/') }, { 'a.js': js('/^([ab])\\1$/') });
    assert.equal(r.code, 0);
    assert.match(r.out, /samples only: 1/);
  });
  test('an old version over 1 MB is listed, not called new', async () => {
    const r = await run({ 'a.js': `${js('/^a+$/')}//${'x'.repeat(1_000_001)}` }, { 'a.js': js('/^b+$/') });
    assert.match(r.out, /over 1 MB/);
    assert.doesNotMatch(r.out, /1 new/);
  });
  test('hidden text-direction characters are shown as codes', async () => {
    const r = await run({ 'a.js': js('/^a$/') }, { 'a.js': js('/^b\u202e$/') });
    assert.ok(!r.out.includes('\u202e'));
  });
  test('dropping the g flag is reported', async () => {
    const r = await run({ 'a.js': js('/-/g') }, { 'a.js': js('/-/') });
    assert.match(r.notes[0], /^::warning.*selects different text/);
  });
  test('edits made on the base branch meanwhile are not reported', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'matchpoint-test-'));
    dirs.push(dir);
    const git = (...a) => exec('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: dir });
    const commit = async (text) => {
      writeFileSync(join(dir, 'a.js'), text);
      await git('add', '-A');
      await git('commit', '-q', '--allow-empty', '-m', 'x');
    };
    await git('init', '-q', '-b', 'main');
    await commit(js('/^a+$/'));
    await git('switch', '-q', '-c', 'work');
    await commit(`${js('/^a+$/')}// note\n`);
    await git('switch', '-q', 'main');
    await commit(js('/^b+$/'));
    await git('switch', '-q', 'work');
    const r = await exec(process.execPath, [CLI, '--base', 'main'], { cwd: dir });
    assert.match(r.stdout, /nothing to check/);
  });
});
