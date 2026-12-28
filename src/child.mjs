// Child process: reads a list of jobs, runs regexes, prints one JSON line per job.
// The parent kills it when a job takes too long.
import { readFileSync, writeSync } from 'node:fs';

const say = (x) => writeSync(1, `${JSON.stringify(x)}\n`);
const jobs = JSON.parse(readFileSync(0, 'utf8'));
say({ ready: true });

for (const { source, flags, strings, time } of jobs) {
  try {
    if (time) {
      const re = new RegExp(source, flags.replace('g', ''));
      const t = performance.now();
      re.test(strings[0]);
      say({ ms: performance.now() - t });
      continue;
    }
    const sticky = flags.includes('y');
    const re = new RegExp(source, sticky ? flags.replace('g', '') : `${flags.replace('g', '')}g`);
    say({
      matches: strings.map((s) => {
        re.lastIndex = 0;
        const out = [];
        for (let m = re.exec(s); m && out.length < 50; m = re.exec(s)) {
          out.push([m.index, m.index + m[0].length, ...m.slice(1).map((g) => g ?? null)]);
          if (sticky) break;
          if (m[0] === '') re.lastIndex += 1;
        }
        return out;
      }),
    });
  } catch (e) {
    say({ error: String(e.message).slice(0, 200) });
  }
}
