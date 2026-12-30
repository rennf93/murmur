/* Which answers a message can be given with one press. The one place that decides; no DOM.
   An answer: what its button says, the verdict, what is sent, and what the box starts with when words are added. */
const YES_NO = [{ label: 'Yes', verdict: 'agree', body: 'AGREE yes', prefill: 'AGREE ' },
  { label: 'No', verdict: 'disagree', body: 'DISAGREE no', prefill: 'DISAGREE ' }];
const APPROVE = [{ label: 'Approve', verdict: 'agree', body: 'AGREE approved', prefill: 'AGREE ' },
  { label: 'Reject', verdict: 'disagree', body: 'DISAGREE rejected', prefill: 'DISAGREE ' }];
const OPTIONS_MOST = 6;
const OPTION_CHARS = 40;

/** The options of a last line `CHOICE: a | b`, null without one, and none where they cannot be offered: too many, a long one, or one
    with a tag, since a press would tell whom the asker chose. */
export function offered(text) {
  const line = /(?:^|\n)CHOICE:(.*\|.*)$/.exec(text.trimEnd());
  if (!line) return null;
  const all = line[1].split('|').map((x) => x.trim());
  // A character that is not seen, or turns the writing round, makes a button lie about what it sends.
  const fits = (x) => x && [...x].length <= OPTION_CHARS && !x.includes('@') && !/\p{Cf}/u.test(x);
  return all.length <= OPTIONS_MOST && new Set(all).size === all.length && all.every(fits) ? all : [];
}
/** Without code and addresses, whose words and question marks ask nothing; blanked, so that every place stays where it was. */
const spoken = (text) => text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\([^)\s]*\)|\bhttps?:\/\/\S+/g,
  (x) => (x.startsWith('```') ? x.replace(/[^\n]/g, ' ') : '~'.repeat(x.length)));
/** The sentences of `masked`: what counts, where it starts, and as it is written in `text`. */
function sentences(masked, text) {
  let at = 0;
  return masked.split(/(?<=[.!?])\s+|\n+/).map((said) => {
    const from = masked.indexOf(said, at);
    at = from + said.length;
    return { said, from, written: text.slice(from, at).trim() };
  });
}
const asks = (s) => /\?[\])"'*_]*$/.test(s.said.trim());
/** A question with one of these wants more than a yes. */
const OPEN = /\b(?:what|which|when|where|who|whom|whose|why|how|or|objections?|mind|reasons?)\b/i;
/** The sentence that asks, the first of the first line, else the last of the text; open: a yes does not answer it. */
function question(text) {
  const masked = spoken(text);
  const all = sentences(masked, text);
  const end = masked.indexOf('\n', masked.search(/\S/));
  const found = all.find((s) => asks(s) && (end < 0 || s.from < end)) ?? all.filter(asks).at(-1);
  if (!found) return null;
  return { written: found.written, open: OPEN.test(found.said) || /^\W*or\b/i.test(all[all.indexOf(found) + 1]?.said ?? '') };
}
/** Without the lines at the end that a question asked again carries: they are old, and ask nothing now. */
function current(m) {
  const lines = String(m.body || '').split('\n');
  while (lines.length && /^(?:Asked before: .*)?\s*$/.test(lines.at(-1))) lines.pop();
  return lines.join('\n');
}

/** `m`: kind and body. An open question has none: it takes words. */
export function answersTo(m) {
  const text = current(m);
  const options = offered(text);
  if (options) return options.map((o) => ({ label: o, verdict: 'choice', body: 'CHOICE ' + o, prefill: 'CHOICE ' + o + ' ' }));
  // Another kind may quote a question: a yes to it would say nothing clear.
  if (m.kind && m.kind !== 'question') return APPROVE;
  const q = question(text);
  if (q && !q.open) return YES_NO;
  return m.kind || q ? [] : APPROVE;
}
/** The sentence a Yes or a No answers, as written; null where the answers are others. */
export const yesNoSentence = (m) => (answersTo(m) === YES_NO ? question(current(m)).written : null);
