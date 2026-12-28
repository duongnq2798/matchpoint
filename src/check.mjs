import { compareTrees, sampleStrings, seeded } from './compare.mjs';
import { extractJs } from './extract-js.mjs';
import { pairRegexes } from './pair.mjs';
import { makePool, mentionedChars } from './pool.mjs';
import { askPython, findPython, runAll } from './run.mjs';
import { measureSlow, treeToJs } from './slow.mjs';
import { jsTree } from './tree-js.mjs';

export const JS_FILE = /\.(?:[mc]?[jt]s|[jt]sx)$/i;
export const PY_FILE = /\.py$/i;
const SKIP_DIR = /(?:^|\/)(?:node_modules|vendor|third_party|dist|build|out|\.git|\.venv|venv|site-packages)\//;
const SKIP_FILE = /\.min\.[mc]?js$|\.bundle\.js$|\.d\.ts$/i;
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?)\/|\.(?:test|spec)\.\w+$|(?:^|\/)test_[^/]*\.py$|_test\.\w+$/i;
const MAX_BYTES = 1_000_000;

export const isTest = (path) => TEST_FILE.test(path);
export const isCode = (path) => (JS_FILE.test(path) || PY_FILE.test(path)) && !SKIP_DIR.test(path) && !SKIP_FILE.test(path) && !isTest(path);

/** Trees for a group of regexes of one language, over one shared character pool. */
function makeTrees(regexes) {
  const pool = makePool(regexes.flatMap((r) => mentionedChars(r.source)));
  if (regexes[0].lang === 'py') return { pool, trees: askPython('tree', { regexes, pool }) };
  const trees = regexes.map((r) => {
    try {
      const { tree, exact } = jsTree(r.source, r.flags, pool);
      return { tree, exact };
    } catch (e) {
      return { error: String(e.message).slice(0, 200) };
    }
  });
  return { pool, trees };
}

const unprintable = (s) => (s.match(/[^ -~]/g) ?? []).length;
const shape = (s) => s.replace(/\p{L}+/gu, 'a').replace(/\p{N}+/gu, '1').replace(/(.)\1+/g, '$1');

/** Up to three short strings that look different from each other. */
function pickExamples(strings) {
  const sorted = [...strings].sort((a, b) => unprintable(a) - unprintable(b) || a.length - b.length || (a < b ? -1 : 1));
  const byShape = new Map();
  for (const s of sorted) if (!byShape.has(shape(s))) byShape.set(shape(s), s);
  return [...byShape.values()].slice(0, 3);
}

const spans = (ms) => JSON.stringify(ms.map(([a, b]) => [a, b]));

/** Runs old and new on many strings and says how their results differ. */
async function compare({ old, new: now }) {
  const { pool, trees } = makeTrees([old, now]);
  const broken = trees.find((t) => t.error);
  if (broken) return { skipped: `not a valid regex: ${broken.error}` };
  const [a, b] = trees;
  const anchored = (r) => r.method !== 'search' || (r.lang === 'js' && r.flags.includes('y'));
  let found = { lost: [], gained: [], complete: false };
  try {
    found = compareTrees(a.tree, b.tree, pool, { anchorA: anchored(old), anchorB: anchored(now) });
  } catch (e) {
    if (e.constructor.name !== 'TooLarge') throw e;
  }
  const rng = seeded(1);
  const strings = [...new Set(['', ...found.lost, ...found.gained, ...sampleStrings(a.tree, pool, rng, 60), ...sampleStrings(b.tree, pool, rng, 60)])];
  const [x, y] = await runAll(old.lang, [{ ...old, strings }, { ...now, strings }], { limitMs: 3000 });
  if (x.timeout || y.timeout) return { skipped: `the ${y.timeout ? 'new' : 'old'} regex ran too long on a short string` };
  if (x.error || y.error) return { skipped: `not a valid regex: ${x.error ?? y.error}` };

  const out = { lost: [], gained: [], spans: [], groups: [] };
  strings.forEach((s, i) => {
    const [p, q] = [x.matches[i], y.matches[i]];
    if (p.length > 0 && q.length === 0) out.lost.push(s);
    else if (p.length === 0 && q.length > 0) out.gained.push(s);
    else if (spans(p) !== spans(q)) out.spans.push({ s, before: p.map(([u, v]) => [u, v]), after: q.map(([u, v]) => [u, v]) });
    else if (JSON.stringify(p) !== JSON.stringify(q)) out.groups.push(s);
  });
  out.spans.sort((m, n) => unprintable(m.s) - unprintable(n.s) || m.s.length - n.s.length);
  return {
    lost: pickExamples(out.lost),
    gained: pickExamples(out.gained),
    span: out.spans[0] ?? null,
    groups: pickExamples(out.groups),
    tested: strings.length,
    complete: found.complete && a.exact && b.exact,
  };
}

async function slowness(regex) {
  if (regex.lang === 'js') return measureSlow(regex);
  const { pool, trees } = makeTrees([regex]);
  if (trees[0].error) return { verdict: 'unknown' };
  const body = `(?:${treeToJs(trees[0].tree, pool)})`;
  const source = regex.method === 'search' ? body : `^${body}`;
  return measureSlow(regex, { source, flags: 'u' });
}

const RANK = { ok: 0, unknown: 0, slow: 1, hang: 2 };

/**
 * @param files [{path, oldPath, before, after}] text of changed code files (null when absent)
 * @param testsChanged whether the pull request adds or edits a test
 * @returns {{findings, skipped, counts}}
 */
export async function check({ files, testsChanged, budgetMs = 240_000, workers = 2 }) {
  const deadline = performance.now() + budgetMs;
  const olds = [];
  const news = [];
  const skipped = [];
  const findings = [];
  const skip = (file, line, reason) => skipped.push({ file, line, reason });

  // Read the regexes on both sides.
  const texts = [];
  for (const f of files) {
    for (const [side, text] of [['old', f.before], ['new', f.after]]) {
      if (text === null) continue;
      if (text.length > MAX_BYTES) {
        if (side === 'new') skip(f.path, 1, 'file is over 1 MB');
        continue;
      }
      texts.push({ side, path: f.path, text });
    }
  }
  const py = texts.filter((t) => PY_FILE.test(t.path));
  if (py.length > 0 && !findPython()) throw new Error('Python 3.11 or newer is needed to read .py files');
  const pyResults = py.length > 0 ? askPython('extract', py.map((t) => t.text)) : [];
  py.forEach((t, i) => (t.result = pyResults[i]));
  const dynamicBefore = new Set();
  const dynamicNow = [];
  for (const t of texts) {
    const r = t.result ?? extractJs(t.text, t.path);
    if (r.error) skip(t.path, 1, `${t.side === 'old' ? 'the version before this change' : 'the file'} could not be parsed: ${r.error}`);
    for (const x of r.regexes) (t.side === 'old' ? olds : news).push({ ...x, file: t.path });
    for (const d of r.dynamic) {
      if (t.side === 'old') dynamicBefore.add(d.text);
      else dynamicNow.push({ ...d, file: t.path });
    }
  }
  for (const d of dynamicNow) if (!dynamicBefore.has(d.text)) skip(d.file, d.line, 'built from a value that is not fixed in the code');

  const { pairs, removed, added } = pairRegexes(olds, news);
  for (const r of removed) skip(r.file, null, `removed or replaced, so there is nothing to compare: ${r.source.slice(0, 80)}`);

  const speed = async (now, before, pairedWith = null) => {
    const after = await slowness(now);
    if (RANK[after.verdict] === 0) return;
    let was = 0;
    for (const o of before) was = Math.max(was, RANK[(await slowness(o)).verdict]);
    const known = was >= RANK[after.verdict];
    const level = after.verdict === 'hang' && !known ? 'error' : 'warning';
    findings.push({ kind: after.verdict, level, known, regex: now, old: known ? pairedWith : null, attack: after.attack });
  };
  const jobs = [
    ...pairs.map((p) => async () => {
      const r = await compare(p);
      if (r.skipped) skip(p.new.file, p.new.line, r.skipped);
      else if (r.lost.length + r.gained.length > 0) findings.push({ kind: 'match', level: testsChanged ? 'warning' : 'error', regex: p.new, old: p.old, ...r });
      else if (r.span) findings.push({ kind: 'span', level: 'warning', regex: p.new, old: p.old, ...r });
      else if (r.groups.length > 0) findings.push({ kind: 'groups', level: 'notice', regex: p.new, old: p.old, ...r });
      await speed(p.new, [p.old], p.old);
    }),
    ...added.map((n) => () => speed(n, removed.filter((o) => o.file === n.file && o.lang === n.lang))),
  ];
  const targets = [...pairs.map((p) => p.new), ...added];
  let next = 0;
  const work = async () => {
    while (next < jobs.length) {
      const i = next;
      next += 1;
      if (performance.now() > deadline) skip(targets[i].file, targets[i].line, 'the time limit was reached first');
      else await jobs[i]();
    }
  };
  await Promise.all(Array.from({ length: workers }, work));

  const order = { error: 0, warning: 1, notice: 2 };
  const place = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line ?? 0) - (b.line ?? 0));
  findings.sort((a, b) => order[a.level] - order[b.level] || place(a.regex, b.regex) || (a.kind < b.kind ? -1 : 1));
  skipped.sort(place);
  return { findings, skipped, counts: { edited: pairs.length, added: added.length, removed: removed.length } };
}
