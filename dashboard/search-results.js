/* The hits of a search, thread by thread, and what else matches beside them. */
import { h } from './dom.js';
import { state } from './state.js';
import { GROUP_SAYS, KIND_SAYS, SESSION_SAYS, STATE_SAYS, nameOf, peerOf, plural, rel, subjectParts, timeEl } from './format.js';
import { group, search, session, thread } from './links.js';
import { avatar, groupAv } from './people.js';
import { marked } from './search-query.js';
import { openMessage } from './jump.js';
import { givenName } from './thread-name.js';

const SIDE = 6;
const REFS = 8;

const refLink = (ref, extra) => h('a', { class: 'badge mono', href: search(ref), tip: 'Search for ' + ref },
  h('span', { class: 'cut', text: ref }), extra);

/** A decision that no longer holds says so, and leads to the one that took its place. */
const replaced = (m) => (m.supersededBy ? h('button', { type: 'button', class: 'badge waiting sr-old',
  'data-k': 'old:' + m.id, tip: 'Open the newer message, m' + m.supersededBy, text: 'Replaced',
  onclick: () => openMessage(m.supersededBy) }) : null);
function hitRow(m) {
  return h('li', { class: 'sr-hit' },
    h('a', { class: 'sr-open', href: thread(m.threadId, m.id), 'data-k': 'hit:' + m.id, tip: 'Open this message in its thread' },
      avatar(m.sender, ''),
      h('span', { class: 'sr-body' },
        h('span', { class: 'sr-by' },
          h('b', { text: nameOf(m.sender) }),
          m.kind ? h('span', { class: 'badge k-' + m.kind, tip: KIND_SAYS[m.kind], text: m.kind }) : null,
          timeEl(m.createdAt)),
        h('span', { class: 'sr-text' }, marked(m.snippet)))),
    m.supersededBy || m.references?.length ? h('div', { class: 'sr-refs' }, replaced(m),
      (m.references || []).map((r) => refLink(r))) : null);
}
/** The threads of the hits, in the order of each one's best hit. */
export function byThread(hits) {
  const threads = new Map();
  for (const m of hits) {
    if (!threads.has(m.threadId)) threads.set(m.threadId, []);
    threads.get(m.threadId).push(m);
  }
  return [...threads];
}
/** The title with the searched words marked, when it holds them all: then it is why the thread is here. */
function titleSays(title, words) {
  const asked = words.replace(/[*"]/g, ' ').toLowerCase().split(/\s+/).filter(Boolean);
  if (!asked.length || !asked.every((w) => title.toLowerCase().includes(w))) return [title];
  const any = asked.sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return title.split(new RegExp('(' + any + ')', 'i')).map((part, i) => (i % 2 ? h('mark', { text: part }) : part));
}
function threadPanel(id, words, hits, meta = {}) {
  const title = meta.title || 't' + id;
  return h('section', { class: 'panel sr-thread', 'aria-label': (meta.title ? title + ', ' : '') + 't' + id },
    h('div', { class: 'panel-h' },
      h('h2', null, h('a', { href: thread(id), 'data-k': 'thread:' + id, tip: 'Open this thread' }, titleSays(title, words))),
      meta.group ? h('a', { class: 'badge grp', href: group(meta.group), tip: GROUP_SAYS, text: '@' + meta.group }) : null,
      meta.state === 'resolved' ? h('span', { class: 'badge ok', tip: STATE_SAYS.resolved, text: 'Resolved' }) : null,
      meta.archived ? h('span', { class: 'badge', tip: STATE_SAYS.archived, text: 'Archived' }) : null,
      h('span', { class: 'spacer' }),
      h('span', { class: 'muted num', tip: 'Messages found in this thread', text: plural(hits.length, 'hit', 'hits') })),
    h('ul', { class: 'sr-hits' }, hits.map(hitRow)));
}
/** `found`: { hits, total, any, threads }. `more` loads the next ones. */
export function results(found, more, words = '') {
  return [
    h('p', { class: 'sr-count', text: plural(found.total, 'message', 'messages') }),
    found.any ? h('p', { class: 'muted', text: 'No message has all these words. These have some of them.' }) : null,
    byThread(found.hits).map(([id, hits]) => threadPanel(id, words, hits, found.threads[id])),
    (found.read ?? found.hits.length) < (found.end ?? found.total) ? h('button', { type: 'button', class: 'btn btn-outline sr-more', 'data-k': 'more',
      text: 'Show more', tip: 'Load the next matches',
      onclick: more }) : null,
  ];
}
function usedRefs(hits) {
  const count = new Map();
  for (const m of hits) for (const r of m.references || []) count.set(r, (count.get(r) || 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, REFS);
}
/** Groups and sessions whose name has every typed word. */
export function namesLike(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text) => words.length > 0 && words.every((w) => text.toLowerCase().includes(w.replace(/^@/, '')));
  return {
    groups: state.groups.filter((g) => has(g.name)).slice(0, SIDE),
    sessions: state.peers.filter((p) => !p.isOwner && has(p.handle + ' ' + (p.display || ''))).slice(0, SIDE),
  };
}
const entry = (href, face, name, sub, tip) => h('li', null,
  h('a', { class: 'sr-side-a', href, tip, 'data-k': 'side:' + href },
    face,
    h('span', { class: 'sr-side-t', text: name }),
    sub ? h('small', { text: sub }) : null));
/** One panel per kind of match; on a small screen each folds to its first line. */
export function beside(found, threads, q, open) {
  const names = namesLike(q);
  const threadRows = threads.map((t) => entry(thread(t.threadId), null,
    subjectParts(givenName(t), t.first).full || 't' + t.threadId, t.lastAt ? rel(t.lastAt) : '', 'Open this thread'));
  const groupRows = names.groups.map((g) => entry(group(g.name), groupAv('s'), '@' + g.name,
    plural(g.members.length, 'member', 'members'), GROUP_SAYS));
  const sessionRows = names.sessions.map((p) => entry(session(p.handle),
    avatar(p.handle, 's', peerOf(p.handle)?.presence), nameOf(p.handle), undefined, SESSION_SAYS));
  const lists = [['Threads', threadRows], ['Groups', groupRows], ['Sessions', sessionRows]];
  const refs = usedRefs(found?.hits || []);
  return [
    ...lists.filter(([, items]) => items.length).map(([label, items]) => fold(label, items.length, open,
      h('ul', null, items))),
    refs.length ? fold('References', refs.length, open, h('div', { class: 'sr-refs' },
      refs.map(([ref, n]) => refLink(ref, h('span', { class: 'num', tip: 'Hits that name it', text: String(n) }))))) : null,
  ];
}
const fold = (label, n, open, body) => h('details', { class: 'panel sr-fold', open: open || null },
  h('summary', { 'data-k': 'fold:' + label },
    h('h2', { text: label }),
    h('span', { class: 'muted num', tip: label + ' listed', text: String(n) })),
  body);
