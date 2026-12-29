/* Which answers a message can be given with one press. The one place that decides; no DOM.
   An answer: what its button says, the verdict, what is sent, and what the box starts with when words are added. */
const YES_NO = [{ label: 'Yes', verdict: 'agree', body: 'AGREE yes', prefill: 'AGREE ' },
  { label: 'No', verdict: 'disagree', body: 'DISAGREE no', prefill: 'DISAGREE ' }];
const APPROVE = [{ label: 'Approve', verdict: 'agree', body: 'AGREE approved', prefill: 'AGREE ' },
  { label: 'Reject', verdict: 'disagree', body: 'DISAGREE rejected', prefill: 'DISAGREE ' }];
const OPTIONS_MOST = 6;
const OPTION_CHARS = 40;

/** The options of a last line `CHOICE: a | b`, or null. One with a tag is not offered: a press would tell whom the asker chose. */
function offered(text) {
  const line = /(?:^|\n)CHOICE:(.+)$/.exec(text.trimEnd());
  const all = line ? line[1].split('|').map((x) => x.trim()) : [];
  const fits = (x) => x && [...x].length <= OPTION_CHARS && !x.includes('@');
  return all.length > 1 && all.length <= OPTIONS_MOST && new Set(all).size === all.length && all.every(fits) ? all : null;
}
/** Without code and addresses, whose words and question marks ask nothing. */
const spoken = (text) => text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, ' ').replace(/\]\([^)\s]*\)|\bhttps?:\/\/\S+/g, ' ');
const asked = (text) => text.split(/(?<=[.!?])\s+|\n+/).filter((s) => /\?[\])"'*_]*$/.test(s.trim()));
/** The sentence that asks: the first of the first line, else the last of the text. */
function question(text) {
  const whole = spoken(text).trim();
  return asked(whole.split('\n')[0])[0] ?? asked(whole).at(-1) ?? null;
}
/** A question with one of these wants more than a yes. */
const OPEN = /\b(?:what|which|when|where|who|whom|whose|why|how|or)\b/i;

/** `m`: kind and body. An open question has none: it takes words. */
export function answersTo(m) {
  const text = String(m.body || '');
  const options = offered(text);
  if (options) return options.map((o) => ({ label: o, verdict: 'choice', body: 'CHOICE ' + o, prefill: 'CHOICE ' + o + ' ' }));
  const q = question(text);
  if (q && !OPEN.test(q)) return YES_NO;
  return m.kind === 'question' || (q && !m.kind) ? [] : APPROVE;
}
