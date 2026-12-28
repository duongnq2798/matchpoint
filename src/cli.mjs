import { execFileSync } from 'node:child_process';
import { check, isCode, isTest } from './check.mjs';
import { render } from './report.mjs';

const git = (args, encoding = 'utf8') => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { encoding, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });

/** Changed files between two commits: [{status, path, oldPath, similarity}]. */
function changes(base, head) {
  const parts = git(['diff', '--name-status', '-z', '-M', '--no-ext-diff', base, head]).split('\0');
  const out = [];
  for (let i = 0; i < parts.length - 1; ) {
    const status = parts[i];
    if (/^[RC]/.test(status)) {
      out.push({ status: status[0], similarity: Number(status.slice(1)), oldPath: parts[i + 1], path: parts[i + 2] });
      i += 3;
    } else {
      out.push({ status, oldPath: parts[i + 1], path: parts[i + 1] });
      i += 2;
    }
  }
  return out;
}

const read = (rev, path) => git(['show', `${rev}:${path}`]);

export async function main(argv = process.argv.slice(2), env = process.env) {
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
  const changed = changes(base, head);
  const testsChanged = changed.some((c) => isTest(c.path) && c.status !== 'D' && c.similarity !== 100);
  const files = changed
    .filter((c) => c.similarity !== 100 && ['A', 'M', 'R', 'C', 'D'].includes(c.status))
    .filter((c) => isCode(c.path) || (c.status !== 'A' && isCode(c.oldPath)))
    .map((c) => ({
      path: c.path,
      before: c.status !== 'A' && isCode(c.oldPath) ? read(base, c.oldPath) : null,
      after: c.status !== 'D' && isCode(c.path) ? read(head, c.path) : null,
    }));
  const result = await check({ files, testsChanged });
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ...result, testsChanged }));
    return result.findings.some((f) => f.level === 'error') ? 1 : 0;
  }
  const { annotations, summary, failed } = render(result);
  for (const a of annotations) console.log(a);
  console.log(`::sandbox-summary::\n${summary}\n::end-sandbox-summary::`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  main().then(
    (code) => (process.exitCode = code),
    (e) => {
      console.log(`::error::MatchPoint itself failed, so this change was not checked: ${String(e.stderr || e.message).trim().replace(/[\r\n]+/g, ' ').slice(0, 500)}`);
      console.error(e.stack);
      process.exitCode = 2;
    },
  );
}
