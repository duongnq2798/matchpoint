// src/child.mjs
import { readFileSync, writeSync } from "node:fs";
var say = (x) => writeSync(1, `${JSON.stringify(x)}
`);
var jobs = JSON.parse(readFileSync(0, "utf8"));
say({ ready: true });
for (const { source, flags, strings, time } of jobs) {
  try {
    if (time) {
      const re2 = new RegExp(source, flags.replace("g", ""));
      const t = performance.now();
      re2.test(strings[0]);
      say({ ms: performance.now() - t });
      continue;
    }
    const sticky = flags.includes("y");
    const re = new RegExp(source, sticky ? flags.replace("g", "") : `${flags.replace("g", "")}g`);
    say({
      matches: strings.map((s) => {
        re.lastIndex = 0;
        const out = [];
        for (let m = re.exec(s); m && out.length < 50; m = re.exec(s)) {
          out.push([m.index, m.index + m[0].length, ...m.slice(1).map((g) => g ?? null)]);
          if (sticky) break;
          if (m[0] === "") re.lastIndex += 1;
        }
        return out;
      })
    });
  } catch (e) {
    say({ error: String(e.message).slice(0, 200) });
  }
}
