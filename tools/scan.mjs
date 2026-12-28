// Runs MatchPoint on past commits of a repository: node tools/scan.mjs REPO [--count N] [--commits a,b] [--out FILE]
// It only reads git history; nothing from the repository is run.
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const [repo, ...rest] = process.argv.slice(2);
const option = (n, d) => (rest.includes(`--${n}`) ? rest[rest.indexOf(`--${n}`) + 1] : d);
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 });

// Commits that touch a line which looks like a regex.
const LOOKS = String.raw`(re\.(compile|search|match|fullmatch|sub|subn|split|findall|finditer)\(|RegExp\(|[=(,:!] *\/[^/*].*\/[dgimsuvy]*[.,;)])`;
const commits = option('commits', '')
  ? option('commits').split(',')
  : git('log', '--no-merges', '-E', '-G', LOOKS, `-n${option('count', 25)}`, '--diff-filter=M', '--format=%H', '--', '*.js', '*.mjs', '*.ts', '*.tsx', '*.jsx', '*.py', ':!*test*').trim().split('\n').filter(Boolean);

const results = [];
let next = 0;
async function work() {
  while (next < commits.length) {
    const sha = commits[next++];
    const t = performance.now();
    results.push(
      await new Promise((done) => {
        execFile(process.execPath, [cli, '--json', '--base', `${sha}^`, '--head', sha], { cwd: repo, maxBuffer: 1 << 28 }, (e, out) => {
          const code = e ? e.code : 0;
          const line = { repo: basename(repo), sha, code, seconds: Math.round((performance.now() - t) / 100) / 10 };
          try {
            done({ ...line, ...JSON.parse(out) });
          } catch {
            done({ ...line, crash: out.slice(0, 400) });
          }
        });
      }),
    );
  }
}
await Promise.all(Array.from({ length: Number(option('workers', 2)) }, work));
results.sort((a, b) => commits.indexOf(a.sha) - commits.indexOf(b.sha));
if (option('out')) writeFileSync(option('out'), JSON.stringify(results));
const has = (r, k, l) => r.findings?.some((f) => f.kind === k && f.level === l);
const n = (p) => results.filter(p).length;
console.log(`${basename(repo)}: ${results.length} commits, crash ${n((r) => r.crash)}, edited pairs ${results.reduce((s, r) => s + (r.counts?.edited ?? 0), 0)}, red ${n((r) => r.code === 1)} (match ${n((r) => has(r, 'match', 'error'))}, hang ${n((r) => has(r, 'hang', 'error'))}), slowest ${Math.max(0, ...results.map((r) => r.seconds))} s`);
