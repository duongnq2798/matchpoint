# MatchPoint Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A Chainguard Check that shows how a pull request's regex edits change what they match, and whether they can hang.

**Architecture:** Two front ends (JavaScript/TypeScript, Python) turn regexes into one small tree format. One comparer walks both trees together and finds the shortest strings where they disagree. Every string is then run through the real old and new regex, in the real language, in a killable child process; only confirmed differences are reported.

**Tech stack:** Node 24, Python 3.13, git. `@babel/parser`, `@eslint-community/regexpp`, `recheck` (all MIT), bundled into `dist/` because a Check has no network.

**Spec:** `../DESIGN.md` (Vietnamese), section numbers below refer to it.

**Change from the spec:** `refa` is not used. The spike showed it rejects `^`, `$` and `\b`, so it failed on every one of 12 test pairs. The comparer is our own.

## Global constraints

- Never run repository code, only regexes. No network, no secrets.
- Every reported string is confirmed on the real engine. Never say two regexes are equal; say "no difference found".
- Same input, same output: the random generator is seeded.
- Hang = over 1 s with at most 2,000 characters. Slow = over 1 s only with 2,000 to 50,000 characters.
- Whole run at most 5 minutes; anything not reached is listed as not checked.
- At most 3 strings per direction and 50 annotations.
- Repository text is English. Not published until the owner says so.

## Review focus

1. A regex that hangs while being compared: the run must finish and say so.
2. A file that does not parse (syntax error, unusual dialect): listed as not checked, not a crash and not a silent pass.
3. Strings holding newlines, `::` or control characters: must not forge or break an annotation.
4. File names with spaces or non-ASCII letters, renamed files, deleted files.
5. No base commit (run after merging, first commit): pass with a clear line.

## Files

| File | Responsibility |
|---|---|
| `src/tree-js.mjs` | JS regex to tree |
| `src/compare.mjs` | Find candidate strings from two trees |
| `src/extract-js.mjs` | Find regexes in JS/TS code |
| `py/matchpoint_py.py` | Python: find regexes, make trees, run regexes |
| `src/run.mjs`, `src/child.mjs` | Run regexes in a killable child process |
| `src/pair.mjs` | Match old regexes to new ones |
| `src/slow.mjs` | Attack strings and timing |
| `src/check.mjs` | Whole flow and the rules of section 3 |
| `src/report.mjs` | Annotations and summary |
| `src/cli.mjs` | Git, arguments, exit code |
| `check/regex.yaml` | The file users copy |

## Tasks

Each task: write the tests, see them fail, implement, see them pass, commit.

### Task 1: tree and comparer

- `jsTree(source, flags, pool) -> {tree, exact}`; `compareTrees(a, b, pool, {anchorA, anchorB}) -> {lost, gained, complete}`; `sampleStrings(tree, pool, rng, n) -> string[]`.
- Tests: `/^v?\d+(\.\d+)*(-\w+)?$/` vs `/^v?[\d.]+$/` gives a lost and a gained string; `/\bfoo\b/` vs `/foo/` gives only gained; PR #14's pair gives none; PR #15's gives a lost string starting with a newline; PR #24's gives a lost string; `a{1,100}` vs `a{1,200}` with anchors gives a gained string of 101 characters. Each string is confirmed with `RegExp.test`.

### Task 2: running regexes safely

- `runAll(lang, jobs, {limitMs}) -> results[]`, job `{source, flags, method, strings}`, result `{matches}` or `{timeout: true}` or `{error}`.
- Tests: spans and groups are right; `/^(a+)+$/` on 40 characters returns `timeout` and later jobs still finish.

### Task 3: finding regexes in JS/TS

- `extractJs(code, file) -> {regexes, dynamic, error?}`, regex `{source, flags, method, line, col, context}`.
- Tests: literal, `RegExp("..", "i")`, TSX, template with a variable is dynamic, a syntax error sets `error`.

### Task 4: pairing

- `pairRegexes(olds, news) -> {pairs, removed, added}`.
- Tests: moved unchanged is ignored; same variable pairs; PR #17's `FACT_LINE` does not pair with `FACT_HEAD`; two regexes edited in one function pair in order.

### Task 5: slowness

- `measureSlow(lang, regex) -> 'ok' | 'slow' | 'hang' | 'unknown'` with the attack string.
- Tests: `/^(a+)+$/` hang, `/\s+$/` slow, `/abc/` ok.

### Task 6: rules, report, command line

- Tests on throwaway git repositories, one per row of the table in section 3, plus the five review-focus lines.

### Task 7: Python

- Same tests as tasks 1, 3 and 5 for `.py`: `re.compile/search/match/fullmatch/sub/subn/split/findall/finditer`, aliases, flags, `$` before a final newline, bytes patterns listed as not checked.

### Task 8: bundle, `check/regex.yaml`, README, licences

- Test: the bundle alone, copied outside the repository with no `node_modules`, gives the same result as the source.

### Task 9: acceptance (section 7)

- The 25 ProofShift pull requests against a hand-made answer table; at least 10 public repositories; read the first 30 reports by hand; repositories with nothing to check.
