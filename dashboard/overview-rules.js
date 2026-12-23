/* What "And N more" stands for, and the line of "Since you left". Imports nothing, so a test can hold it. */

/** The rows shown, and how many are not: messages for the owner, and everything else. Messages come first, but never
    push the last problem row off the page. */
export function cut(all, unseen, most) {
  const mine = all.filter((x) => !!x.ask);
  const others = all.filter((x) => !x.ask);
  const first = mine.slice(0, most - Math.min(1, others.length));
  const shown = first.concat(others.slice(0, most - first.length));
  return { shown, mine: mine.length - first.length + Math.max(0, unseen), other: others.length - (shown.length - first.length) };
}
/** Whether there is any usage to show: an empty bus has counted nothing. */
export const counted = (usage) => !!usage?.days && usage.since !== null;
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
