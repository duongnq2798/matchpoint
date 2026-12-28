import { execFileSync } from 'node:child_process';
import { check, isCode, isSkipped, isTest } from './check.mjs';
import { render } from './report.mjs';

const MAX_BYTES = 1_000_000;
const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 1 << 29, stdio: ['pipe', 'pipe', 'pipe'] });

/** Files (not links or submodules) changed between two commits: [{path, oldPath, before, after}], contents as ids. */
function changes(base, head) {
  const parts = git(['diff', '--raw', '--no-abbrev', '-z', '-M', '--no-ext-diff', base, head]).toString('utf8').split('\0');
  const out = [];
  for (let i = 0; i < parts.length - 1; ) {
    const [oldMode, newMode, oldId, newId, status] = parts[i].slice(1).split(' ');
    const moved = /^[RC]/.test(status);
    const file = (mode, id) => (mode.startsWith('100') ? id : null);
    out.push({ oldPath: parts[i + 1], path: parts[i + (moved ? 2 : 1)], before: file(oldMode, oldId), after: file(newMode, newId) });
    i += moved ? 3 : 2;
  }
  return out.filter((c) => c.before !== c.after);
}

/** The text of each file id; `false` when it is too large to read. Ids work whatever the file is called. */
function readAll(ids) {
  const texts = new Map();
  if (ids.length === 0) return texts;
  const sizes = git(['cat-file', '--batch-check=%(objectname) %(objectsize)'], `${ids.join('\n')}\n`).toString().trim().split('\n');
  const small = [];
  for (const [id, size] of sizes.map((l) => l.split(' '))) {
    if (Number(size) > MAX_BYTES) texts.set(id, false);
    else small.push(id);
  }
  if (small.length === 0) return texts;
  const all = git(['cat-file', '--batch'], `${small.join('\n')}\n`);
  let at = 0;
  for (const id of small) {
    const start = all.indexOf(10, at) + 1;
    const size = Number(all.toString('latin1', at, start - 1).split(' ')[2]);
    texts.set(id, all.toString('utf8', start, start + size).replace(/^\ufeff/, ''));
    at = start + size + 1;
  }
  return texts;
}

/** Where the branch started, so later edits on the base branch are not reported as this one's. */
function startOf(base, head) {
  try {
    return git(['merge-base', base, head]).toString().trim();
  } catch {
    return base;
  }
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const option = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const base = option('base') ?? env.CHAINGUARD_BASE_REVISION;
  const head = option('head') ?? 'HEAD';
  if (!base) {
    console.log('MatchPoint: no base commit to compare with, so there is nothing to check.');
    return 0;
  }
  const changed = changes(startOf(base, head), head);
  const testsChanged = changed.some((c) => c.after && isTest(c.path));
  const wanted = changed
    .map((c) => ({ path: c.path, before: isCode(c.oldPath) ? c.before : null, after: isCode(c.path) ? c.after : null }))
    .filter((c) => c.before || c.after);
  const texts = readAll([...new Set(wanted.flatMap((c) => [c.before, c.after]).filter(Boolean))]);
  const text = (id) => (id === null ? null : texts.get(id));
  const files = wanted.map((c) => ({ path: c.path, before: text(c.before), after: text(c.after) }));
  const result = await check({ files, testsChanged });
  result.counts.notRead = changed.filter((c) => c.after && isSkipped(c.path)).length;
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ...result, testsChanged }));
    return result.findings.some((f) => f.level === 'error') ? 1 : 0;
  }
  const { annotations, summary, failed } = render(result);
  for (const a of annotations) console.log(a);
  console.log(`::sandbox-summary::\n${summary}\n::end-sandbox-summary::`);
  return failed ? 1 : 0;
}

// Always runs: a test for "started directly" can be wrong behind a link, and would then pass silently.
main().then(
  (code) => (process.exitCode = code),
  (e) => {
    console.log(`::error::MatchPoint itself failed, so this change was not checked: ${String(e.stderr || e.message).trim().replace(/[\r\n]+/g, ' ').slice(0, 500)}`);
    // Indented, so no line can start with `::` and be read as an annotation.
    console.error(String(e.stack).replace(/^/gm, '  '));
    process.exitCode = 2;
  },
);
