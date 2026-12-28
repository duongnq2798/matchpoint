import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export const PY_SCRIPT = here('../py/matchpoint_py.py');

let python;
/** The Python command, or null when there is none. */
export function findPython() {
  if (python !== undefined) return python;
  const names = [process.env.MATCHPOINT_PYTHON, 'python3', 'python3.13', 'python'].filter(Boolean);
  python = names.find((n) => spawnSync(n, ['-I', '-c', 'import sys; sys.exit(sys.version_info < (3, 11))']).status === 0) ?? null;
  return python;
}

/** One request to the Python helper that does not run any regex. */
export function askPython(command, payload) {
  const r = spawnSync(findPython(), ['-I', PY_SCRIPT, command], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    timeout: 60000,
  });
  if (r.status !== 0) throw new Error(`Python helper failed: ${(r.stderr || String(r.error)).slice(-300)}`);
  return JSON.parse(r.stdout);
}

function runFrom(lang, jobs, limitMs) {
  return new Promise((resolve, reject) => {
    const [cmd, args] = lang === 'py' ? [findPython(), ['-I', PY_SCRIPT, 'run']] : [process.execPath, [here('./child.mjs')]];
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const results = [];
    let buffer = '';
    let err = '';
    let ready = false;
    let killed = false;
    let timer;
    const arm = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        killed = true;
        child.kill('SIGKILL');
      }, ms);
    };
    arm(30000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buffer += d;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const msg = JSON.parse(line);
        if (msg.ready) ready = true;
        else results.push(msg);
        arm(limitMs);
      }
    });
    child.stderr.on('data', (d) => (err += d));
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (killed && ready && results.length < jobs.length) results.push({ timeout: true });
      else if (results.length < jobs.length) return reject(new Error(`regex runner stopped (exit ${code}): ${err.slice(-300)}`));
      return resolve(results);
    });
    child.stdin.end(JSON.stringify(jobs));
  });
}

/** Runs every job; a job over the limit gets {timeout: true} and the rest still run. */
export async function runAll(lang, jobs, { limitMs = 1500 } = {}) {
  const results = [];
  while (results.length < jobs.length) results.push(...(await runFrom(lang, jobs.slice(results.length), limitMs)));
  return results;
}
