# MatchPoint

**Someone edited a regex. What does it match now that it didn't before?**

MatchPoint is a [Chainguard Check](https://www.chainguard.dev/docs/chainguard/checks) that answers this on every pull request. It runs the old regex and the new one, and shows you the exact strings where they differ, on the line that changed:

```
src/env.js:1  This edit changes what the regex matches, and no test changed
  Before: /^v?\d+(\.\d+)*(-\w+)?$/
  After:  /^v?[\d.]+$/
  Matched before, not now: "1-5", "1-a", "v9-1"
  Did not match before, does now: ".", ".1", "1."
  Fix: correct the regex, or if this change is intended, add a test that uses these strings.
```

It also finds regexes that can hang on a short string, and shows you that string.

It reads JavaScript, TypeScript and Python. It needs no setup, no network and no secrets.

## Why

A regex edit is one line in a diff, and few reviewers can say what it changed. A [study of 356 merged regex pull requests](https://arxiv.org/abs/2104.09693) at Apache, Mozilla, Facebook and Google found that 46% fixed a regex that matched the wrong thing, and 51% of the pull requests changed no test.

## Add it to your repository

1. Copy [`.chainguard/ci/regex.yaml`](.chainguard/ci/regex.yaml) into your repository:
   - as `.chainguard/regex.yaml` if you already have a `.chainguard/ci.yaml`;
   - as `.chainguard/ci/regex.yaml` if you don't.
2. Open a pull request.

You don't need to change anything in the file. To report without blocking merges, uncomment `advisory: true`.

**What it can reach:** nothing. The check has no network access and no credentials. Chainguard fetches this repository at one fixed commit before the check starts. MatchPoint never runs your code, only the regexes in it.

## What it reports

| In the pull request | Result |
|---|---|
| No regex changed, or no difference found | Pass |
| Some string matched before and doesn't now, or the reverse, and no test changed | **Fail** |
| The same, and a test was added or edited | Warning |
| It still matches, but selects different text | Warning |
| Only the capture groups changed | Note |
| A new or edited regex takes over 1 second on 2,000 characters or fewer | **Fail** |
| A new or edited regex takes over 1 second only on longer text, up to 50,000 characters | Warning |
| It was already that slow before | Warning |
| Any failure above, in a top-level `scripts/` or `docs/` folder or in a `setup.py` | Warning |
| The regex was removed, is built from a variable, or can't be read | Pass, listed as not checked |

A failure means "look at this, or add a test". MatchPoint compares the regex itself. It can't see whether the code around it, such as a `.trim()`, makes up for the difference.

## How it works

1. `git diff` finds the changed files. A parser finds the regexes in both versions.
2. Each edited regex is paired with the one it replaced. When it isn't clear which belongs to which, both are listed as not compared.
3. Both regexes are walked side by side, one character at a time, to find the shortest strings that only one of them matches. Generated samples cover the rest.
4. Every string is run through both regexes in the real engine, Node or Python. Only differences seen there are reported.
5. [`recheck`](https://github.com/makenowjust-labs/recheck) suggests a string that could make the regex hang. MatchPoint times it in a separate process that it can stop.

## Limits

- "No difference found" does not prove that two regexes are equal. Very large regexes, backreferences and longer lookarounds are only sampled, and the report counts them.
- A test counts as changed when any test file is added or edited. MatchPoint can't tell whether it covers this regex.
- It reads regexes written in full in the code, including `RegExp("...")` with fixed text. It doesn't see patterns kept as plain strings in a list or table and compiled later, patterns passed to `"text".match("...")` as strings, or regexes in `.vue`, `.svelte`, YAML or JSON files.
- Regexes in test files are not checked. Files in `node_modules`, `vendor`, `third_party`, `dist` or a virtual environment, in a top-level `build` or `out` folder, and minified or bundled files are not read; the report says how many there were. Files over 1 MB are listed as not checked.
- When an item of a list is replaced by a different one at another position, MatchPoint treats it as one removed and one new, not as an edit.

## Development

Needs Node 22 or newer and Python 3.11 or newer.

```bash
npm ci
npm test
npm run build
node src/cli.mjs --base main   # try it on your current branch
```

`tools/scan.mjs` runs MatchPoint over the history of any repository you have cloned.

## Licence

MIT. The bundled packages are listed in [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).
