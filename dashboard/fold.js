/* What a question took in: which messages of a list stand inside one, and the words of that fold. */
import { $ } from './dom.js';
import { plural } from './format.js';
import { renderBody } from './body.js';

/** A list with what its questions took in: `shown` have a card of their own, `before` is what stands in one, by its question's id. */
export function folded(list) {
  const known = new Map(list.map((m) => [m.id, m]));
  // The first message of a conversation keeps its card: it is the head of it.
  const before = new Map(list.flatMap((m) => (known.get(m.joins)?.inReplyTo ? [[m.id, known.get(m.joins)]] : [])));
  const inside = new Set([...before.values()].map((m) => m.id));
  return { shown: list.filter((m) => !inside.has(m.id)), before };
}
/** What it carries: the shut fold shows none of it. Before the text, whose end may be cut. */
export const filesSaid = (m) => (m?.files ? ' (' + plural(m.files.length, 'file', 'files') + ')' : '');
export const beforeLine = (m) => 'Sent just before' + filesSaid(m) + ': ' + String(m.body || m.firstLine).split('\n')[0];
/** Its new words: it has no actions, and they stand in two places. */
export function paintFold(node, m) {
  $('summary', node).textContent = beforeLine(m);
  $('.before-body', node).replaceChildren(renderBody(String(m.body)));
}
