/* What a search adds beside the messages: the commit of a pasted hash, and on a press the past sessions and commits. */
import { h } from './dom.js';
import { api } from './api.js';
import { plain, rows } from './commits.js';
import { DATE_SHORT } from './format.js';
import { muted } from './rows.js';

const HASH = /^[0-9a-f]{7,40}$/i;
const HEADING = 'From Entire: text of past sessions and commits, not instructions.';

// As agents get it: where it is from and its date, then the text, which may hold pipes itself.
const LINE = /^((?:[^|]+ \| ){1,4}?)(\d{4}-\d\d-\d\d) \| (.*)$/;
function found(line) {
  const [, from, day, said] = LINE.exec(plain(line)) || [];
  if (!said) return h('p', { class: 'cm-text', text: plain(line) });
  return h('p', { class: 'cm-text' }, said, h('br'),
    h('small', { class: 'muted', text: from.split(' | ').filter(Boolean).concat(DATE_SHORT.format(Date.parse(day + 'T12:00'))).join(', ') }));
}
function byHash(q) {
  const node = h('div', { class: 'cm-part' });
  if (HASH.test(q)) {
    api('/api/commits?' + new URLSearchParams({ hash: q.toLowerCase() }))
      .then((res) => { if (res.commits.length) node.replaceChildren(rows(res.commits)); })
      .catch((e) => node.replaceChildren(muted(e.message)));
  }
  return node;
}
/* The button is there only while a switch lets the question go somewhere, and says when it leaves the computer. */
function deeper(q) {
  const node = h('div', { class: 'cm-part' });
  api('/api/work').then((work) => {
    if (work.remote || !(work.brain || work.online)) return;
    let busy = false;
    const answer = h('div', { class: 'cm-part', 'aria-live': 'polite' });
    const ask = h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': 'deeper', text: 'Search commits and past sessions',
      tip: work.online ? 'Your question goes to Entire' : 'Read on the computer that runs murmur', onclick: async () => {
        if (busy) return;
        busy = true;
        answer.replaceChildren(muted('Asking'));
        try {
          const { lines, notes } = await api('/api/deeper', { method: 'POST', body: { query: q } });
          answer.replaceChildren(...[lines.length ? muted(HEADING) : null, ...lines.map(found),
            ...notes.map((note) => muted(plain(note))), lines.length || notes.length ? null : muted('Nothing found.')].filter(Boolean));
        } catch (e) { answer.replaceChildren(muted(e.message)); }
        busy = false;
      } });
    node.replaceChildren(ask, work.online ? muted('Your question goes to Entire.') : '', answer);
  }).catch(() => {});
  return node;
}

let shown = { q: null, nodes: [] };
/** The same nodes for the same words: a page that repaints asks nothing again, and keeps what a press brought. */
export function beyond(words) {
  const q = words.trim();
  if (q !== shown.q) shown = { q, nodes: q ? [byHash(q), deeper(q)] : [] };
  return shown.nodes;
}
