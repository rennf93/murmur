/* The Threads tab of one group: its conversation, its threads and what other groups asked it. */
import { h, icon } from './dom.js';
import { state } from './state.js';
import { COUNT_SAYS, STATE_SAYS, lineUnder, nameOf, plural, subjectParts, timeEl } from './format.js';
import { stack } from './people.js';
import { api } from './api.js';
import { group, thread } from './links.js';
import { OLD, groupOf, none, note } from './rows.js';
import { oldBroker, threadFinder } from './group-tabs.js';
import { arrange } from './thread-order.js';
import { givenName } from './thread-name.js';

const titleEl = (t) => {
  const sp = subjectParts(givenName(t), t.first);
  return h('b', null, sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null, sp.text || '(no subject)');
};
const whom = (handle) => (handle === state.owner ? 'you' : nameOf(handle));
const waiting = (t) => (t.waitsFor && t.waitsFor.length
  ? h('span', { class: 'badge waiting', tip: 'An answer is owed here', text: 'waits for ' + t.waitsFor.map(whom).join(', ') })
  : null);

/** What a row says besides its title. An older broker says nothing of who waits, so no row is called quiet. */
function status(t) {
  const asked = t.asks || [];
  const said = [waiting(t),
    asked.length ? h('span', { text: 'asked ' + asked.join(', ') }) : null,
    t.state === 'resolved' ? h('span', { class: 'badge ok', tip: STATE_SAYS.resolved }, icon('check', 'xs'), 'Resolved') : null,
    t.archived ? h('span', { class: 'badge', tip: STATE_SAYS.archived, text: 'Archived' }) : null].filter(Boolean);
  if (t.asked !== undefined) said.unshift(h('span', { text: 'from ' + (t.asked || 'outside') }));
  return said.length ? said : h('span', { text: t.waitsFor ? 'quiet' : '' });
}
const lastLine = (t) => (t && t.latest && t.latest.firstLine ? nameOf(t.latest.sender) + ': ' + t.latest.firstLine : '');
const row = (t, sub) => h('a', { class: 'att thread-row' + (sub ? ' sub' : ''), href: thread(t.threadId), 'data-k': 't' + t.threadId,
  tip: 'Open this thread' }, h('span', { class: 'att-t' }, titleEl(t), h('small', { text: lineUnder(givenName(t) || t.first, t.latest, t.participants) }),
    sub ? h('span', { class: 'sr-only', text: ', grew out of the thread above' }) : null),
  h('span', { class: 'thread-st' }, status(t)),
  h('span', { class: 'hide-s' }, stack(t.participants, 3)),
  h('span', { class: 'muted num', tip: COUNT_SAYS, text: String(t.messages) }),
  timeEl(t.lastAt));

/** The group's conversation stands first, whatever else moved since. */
function mainRow(name, t) {
  return h('a', { class: 'att thread-row', href: group(name, 'conversation'), 'data-k': 'main', tip: 'Open the group\u2019s own thread' },
    h('span', { class: 'att-t' }, h('b', { text: 'Main conversation' }),
      h('small', { text: t ? lastLine(t) : 'No message yet. What is sent to @' + name + ' lands here.' })),
    t ? h('span', { class: 'thread-st' }, waiting(t), h('span', { text: plural(t.messages, 'message', 'messages') })) : null,
    // Empty, so that this row's columns stand where the others' do.
    t ? [h('span', { class: 'hide-s' }), h('span', { class: 'num' })] : null,
    t ? timeEl(t.lastAt) : null);
}

export function topicsTab(at) {
  const mainId = () => (groupOf(at.name) || {}).threadId;
  /* The conversation's own entry, wherever its thread belongs, and the threads that wait, however old. */
  const also = async () => {
    const id = mainId();
    const [found, waits] = await Promise.all([
      id ? api('/api/threads?limit=50&text=t' + id) : [],
      // A broker of 0.6.0 refuses the filter; one that does not know it either leaves the list to come alone.
      oldBroker(groupOf(at.name) || {}) ? [] : api('/api/threads?limit=50&group=' + at.name + '&filter=waiting').catch(() => []),
    ]);
    return { main: found.find((t) => t.threadId === id) || null, waits };
  };
  const stale = h('div', { hidden: true }, note('Who waits, what grew out of what and what was asked: ' + OLD));
  const render = (rows, { main, waits }, { q, filter, nothing }) => {
    const older = oldBroker(groupOf(at.name) || {}) || [...rows, ...waits].some((t) => t.waitsFor === undefined);
    stale.hidden = !older;
    // A search or a filter shows what matches and nothing else.
    const narrowed = !!(q || filter);
    const { own, asked } = arrange(older || narrowed ? [] : waits, rows, narrowed ? null : mainId());
    return [narrowed ? null : mainRow(at.name, main),
      own.map(({ t, sub }) => row(t, sub)),
      own.length || asked.length ? null
        : narrowed ? nothing() : none('No other threads yet. A new thread of a member shows up here.'),
      asked.length ? [h('div', { class: 'panel-h' }, h('h2', { text: 'Asked from other groups' })), asked.map((t) => row(t, false))] : null];
  };
  const finder = threadFinder(() => at.name, { render, also, filters: true, searchable: !oldBroker(groupOf(at.name)),
    emptyText: (filter) => (filter ? 'No ' + filter + ' threads.' : 'No threads yet. What is sent to @' + at.name + ' shows up here.') });
  const el = h('div', null, oldBroker(groupOf(at.name)) ? note('Search: ' + OLD) : null, stale,
    h('section', { class: 'panel', 'aria-label': 'Threads' }, finder.nodes));
  return { el, refresh: finder.refresh, leave() {} };
}
