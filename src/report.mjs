const MAX_ANNOTATIONS = 50;
const MAX_SUMMARY = 45_000;

/** Text in quotes, with every character that could confuse a reader or a log escaped. */
export function show(s, max = 80) {
  if (s.length > 1000 && max >= 80) return `${show(`${s.slice(0, 20)}…`)} (${s.length.toLocaleString('en-US')} characters)`;
  const cut = s.length > max ? `${s.slice(0, max)}…` : s;
  return JSON.stringify(cut).replace(/[^ -~…]/gu, (c) => (/\p{L}|\p{N}|\p{Emoji_Presentation}/u.test(c) ? c : `\\u{${c.codePointAt(0).toString(16)}}`));
}

// Control, hidden and text-direction characters, and spaces that look like ordinary ones.
const visible = (s) => s.replace(/\p{C}|(?! )\p{Z}/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

export function showRegex(r) {
  const body = r.source.replace(/\n/g, '\\n').replace(/\r/g, '\\r');
  const cut = body.length > 200 ? `${body.slice(0, 200)}…` : body;
  const clean = visible(cut);
  if (r.lang === 'js') return `/${clean}/${r.flags}`;
  const name = r.method === 'search' ? '' : ` with ${r.method}()`;
  return `r"${clean}"${r.flags ? ` flags ${r.flags.toUpperCase()}` : ''}${name}`;
}

const list = (xs) => xs.map((s) => show(s)).join(', ');

function attackText({ length, parts, suffix }) {
  const pumps = parts.map((p) => `${p.prefix ? `${show(p.prefix, 20)} then ` : ''}${show(p.pump, 20)} repeated`).join(', ');
  return `${length.toLocaleString('en-US')} characters: ${pumps}${suffix ? `, then ${show(suffix, 20)}` : ''}`;
}

/** @returns {{title: string, lines: [label: string|null, text: string][]}} */
export function explain(f) {
  const lines = f.old ? [['Before', showRegex(f.old)], ['After', showRegex(f.regex)]] : [['Regex', showRegex(f.regex)]];
  const add = (label, text) => lines.push([label, text]);
  const say = (text) => lines.push([null, text]);
  let title;
  switch (f.kind) {
    case 'match':
      title = `This edit changes what the regex matches${f.level === 'error' || f.eased ? ', and no test changed' : ''}`;
      if (f.lost.length > 0) add('Matched before, not now', list(f.lost));
      if (f.gained.length > 0) add('Did not match before, does now', list(f.gained));
      say(
        f.level === 'error' || f.eased
          ? 'Fix: correct the regex, or if this change is intended, add a test that uses these strings.'
          : 'A test changed in this pull request. Check that it covers these strings.',
      );
      break;
    case 'span': {
      const cut = (ms) => ms.slice(0, 3).map(([x, y]) => show(f.span.s.slice(x, y), 40)).join(', ');
      title = 'The regex still matches, but selects different text';
      add('In the text', show(f.span.s));
      add('Selected before', cut(f.span.before));
      add('Selected now', cut(f.span.after));
      say('Check the code that uses the selected text.');
      break;
    }
    case 'groups':
      title = 'The capture groups changed';
      add('Same match, different groups in', show(f.groups[0]));
      say('Check code that reads groups by number or name.');
      break;
    case 'hang':
      title = `This regex can hang${f.known ? ' (it could before this change too)' : ''}`;
      add('Takes over 1 second with only', attackText(f.attack));
      say('Fix: remove the overlap between repeated parts, or limit the input length first.');
      break;
    default:
      title = `This regex is slow on long text${f.known ? ' (it was before this change too)' : ''}`;
      add('Takes over 1 second with', attackText(f.attack));
      say('This matters only if someone else controls the text. If so, limit its length first.');
  }
  if (f.eased) say('This is only a warning because the file is in scripts/ or docs/, or is a setup.py.');
  return { title, lines };
}

const escapeText = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeValue = (s) => escapeText(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
// Inline code that stays intact whatever backticks the text holds.
const code = (s) => {
  const flat = visible(s.replace(/[\r\n]+/g, ' '));
  const ticks = '`'.repeat(Math.max(0, ...(flat.match(/`+/g) ?? []).map((t) => t.length)) + 1);
  return `${ticks} ${flat} ${ticks}`;
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function render({ findings, skipped, counts }) {
  const out = [];
  for (const f of findings.slice(0, MAX_ANNOTATIONS)) {
    const { title, lines } = explain(f);
    out.push(`::${f.level} file=${escapeValue(f.regex.file)},line=${f.regex.line},title=${escapeValue(title)}::${escapeText(lines.map(([k, v]) => (k ? `${k}: ${v}` : v)).join('\n'))}`);
  }
  const md = [];
  const errors = findings.filter((f) => f.level === 'error').length;
  if (counts.edited + counts.added + counts.removed === 0 && skipped.length === 0) {
    md.push('### MatchPoint: nothing to check', '', counts.notRead ? 'No regex changed in the files that were read.' : 'No regex changed in this pull request.');
  } else {
    md.push(`### MatchPoint: ${errors > 0 ? `${plural(errors, 'regex problem')} to look at` : 'no blocking problem'}`, '');
    md.push(`Regexes in this pull request: ${counts.edited} edited, ${counts.added} new, ${counts.removed} removed.`);
    for (const f of findings) {
      const { title, lines } = explain(f);
      md.push('', `**${{ error: '❌', warning: '⚠️', notice: 'ℹ️' }[f.level]} ${title}**`, '', `- ${code(`${f.regex.file}:${f.regex.line}`)}`);
      for (const [k, v] of lines) md.push(k ? `- ${k}: ${code(v)}` : `- ${v}`);
    }
    if (skipped.length > 0) {
      md.push('', `**Not checked: ${skipped.length}**`, '');
      for (const s of skipped.slice(0, 40)) md.push(`- ${code(s.line ? `${s.file}:${s.line}` : s.file)} ${code(s.reason)}`);
      if (skipped.length > 40) md.push(`- and ${skipped.length - 40} more`);
    }
    if (counts.sampled > 0) md.push('', `Compared on samples only: ${counts.sampled} (very large, or with parts that cannot be compared step by step).`);
    if (counts.edited > 0) md.push('', 'Each difference above was seen by running both regexes. When none is listed, none was found; that does not prove the two are equal.');
  }
  if (counts.notRead > 0) md.push('', `${plural(counts.notRead, 'vendored or generated file')} in this pull request ${counts.notRead === 1 ? 'was' : 'were'} not read.`);
  let summary = md.join('\n');
  if (summary.length > MAX_SUMMARY) summary = `${summary.slice(0, summary.lastIndexOf('\n', MAX_SUMMARY))}\n\nThe list is cut here. The annotations hold the first ${MAX_ANNOTATIONS}.`;
  return { annotations: out, summary, failed: errors > 0 };
}
