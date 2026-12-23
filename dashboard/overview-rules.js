/* What "And N more" stands for, and the line of "Since you left". Imports nothing, so a test can hold it. */

/** The rows shown, how many are not, and whether any of those is a message for the owner. */
export function cut(all, unseen, most) {
  const rest = all.slice(most);
  const hidden = Math.max(0, unseen);
  return { shown: all.slice(0, most), more: rest.length + hidden, toOwner: hidden > 0 || rest.some((x) => !!x.ask) };
}
const KINDS = ['decision', 'blocker', 'pivot'];
const of = (n, one, many) => n.toLocaleString('en-US') + ' ' + (n === 1 ? one : many);
/** Messages of the three kinds since the visit: from the broker's counts, or from the hits, which stop at 50. */
const numberOf = (hits, counts, k) => (counts ? counts[k] || 0 : hits.filter((m) => m.kind === k).length);
export const sinceTotal = (hits, counts) => KINDS.reduce((n, k) => n + numberOf(hits, counts, k), 0);
/** After "... to now: ": pieces of { text, bold?, all? }, `all` the way to every message. null: nothing is new.
    A broker that sends no `counts` gives only the three kinds. */
export function sinceLine(hits, counts) {
  const others = counts ? Object.values(counts).reduce((a, b) => a + b, 0) - sinceTotal(hits, counts) : 0;
  const said = KINDS.flatMap((k) => {
    const n = numberOf(hits, counts, k);
    return n ? [{ text: of(n, k, k + 's'), bold: true }] : [];
  });
  if (!said.length) {
    return others ? [{ text: of(others, 'message', 'messages'), all: true }, { text: ', no decision, pivot or blocker.' }] : null;
  }
  if (others) said.push({ text: of(others, 'other message', 'other messages'), all: true });
  return said.flatMap((piece, i) => (i === 0 ? [piece] : [{ text: i === said.length - 1 ? ' and ' : ', ' }, piece])).concat({ text: '.' });
}
