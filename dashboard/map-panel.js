/* Beside the picture: the same things as a list, for reading, the keyboard and a screen reader. */
import { h } from './dom.js';
import { state } from './state.js';
import { GROUP_SAYS, PRES_WORD, SESSION_SAYS, folderOf, machineOf, nameOf, peerOf, plural, rel, subjectParts } from './format.js';
import { chat, group, session, thread, withAsked } from './links.js';
import { avatar, groupAv } from './people.js';
import { openComposer } from './compose.js';
import { TABLE, downloadBtn } from './download.js';
import { none } from './rows.js';
import { talksWith, threadId } from './map-graph.js';

const headed = (title, extra, ...kids) => h('section', { class: 'panel', 'aria-label': title }, h('div', { class: 'panel-h' },
  h('h2', { text: title }), extra ? [h('span', { class: 'spacer' }), extra] : null), ...kids);
const panel = (title, ...kids) => headed(title, null, ...kids);
const list = (items, empty) => (items.length ? h('ul', { class: 'mp-list' }, items) : none(empty));
const pick = (on, id, face, name, sub) => h('li', null,
  h('button', { type: 'button', class: 'mp-row', 'data-k': 'pick:' + id, tip: 'Show it on the map', onclick: () => on(id) },
    face,
    h('span', { class: 'mp-row-t', text: name }),
    sub ? h('small', { text: sub }) : null));
const link = (label, href, primary, tip) => {
  const cls = 'btn ' + (primary ? 'btn-primary' : 'btn-outline') + ' btn-s';
  return h('a', { class: cls, href, tip, 'data-k': 'go:' + label, text: label });
};
const face = (handle) => avatar(handle, 's', peerOf(handle)?.isOwner ? null : peerOf(handle)?.presence);
const messages = (n) => plural(n, 'message', 'messages');
function threadRow(t) {
  const title = subjectParts(null, t.title).full || threadId(t.threadId);
  const state = t.state === 'resolved' ? 'resolved' : t.archived ? 'archived' : 'open';
  return h('li', null, h('a', { class: 'mp-row', href: thread(t.threadId), 'data-k': 'thread:' + t.threadId, tip: 'Open this thread' },
    h('span', { class: 'mp-row-t', text: title }),
    h('small', { text: state + ', ' + rel(t.at) })));
}
const newest = (shown, total) => 'The newest ' + shown + ' of ' + plural(total, 'thread', 'threads') + '.';
function threadsPanel(threads, total, all) {
  const more = total > threads.length;
  const foot = more || all ? h('div', { class: 'panel-b' },
    more ? h('p', { class: 'muted', text: newest(threads.length, total) }) : null,
    h('a', { class: 'lk', href: all || withAsked(chat(), { list: 'threads' }), 'data-k': 'all', tip: 'List them in Chat',
      text: all ? 'All its threads' : 'All threads in Chat' })) : null;
  return panel('Threads (' + total + ')', list(threads.map(threadRow), 'No threads in this period.'), foot);
}
function overview({ data, threads, on, read }) {
  const sent = data.sessions.reduce((n, s) => n + s.sent, 0);
  const sessions = [...data.sessions].sort((a, b) => b.sent - a.sent || a.handle.localeCompare(b.handle));
  const here = new Set(sessions.map((s) => s.handle));
  const groups = state.groups.filter((g) => g.members.some((m) => here.has(m)));
  const totals = [
    plural(sessions.length, 'session', 'sessions'),
    messages(sent),
    plural(data.threadsTotal, 'thread', 'threads'),
  ];
  const sessionRows = sessions.map((s) => pick(on, s.handle, face(s.handle), nameOf(s.handle),
    messages(s.sent) + ', ' + plural(s.threads, 'thread', 'threads')));
  const groupRows = groups.map((g) => pick(on, '@' + g.name, groupAv('s'), '@' + g.name,
    plural(g.members.length, 'member', 'members')));
  return [
    h('p', { class: 'mp-total', text: totals.join(', ') }),
    threads && data.threadsTotal > data.threads.length ? h('p', { class: 'muted', text: newest(data.threads.length, data.threadsTotal) }) : null,
    headed('Sessions', downloadBtn('map pairs', TABLE, read), list(sessionRows, 'Nobody wrote in this period.')),
    groups.length ? panel('Groups', list(groupRows, '')) : null,
  ];
}
function sessionPanels({ data, focus, chosen, on }) {
  const p = peerOf(chosen.id);
  if (!p && !data.sessions.some((s) => s.handle === chosen.id)) {
    return [panel(chosen.id, none('There is no session of this name.'))];
  }
  const groups = state.groups.filter((g) => g.members.includes(chosen.id));
  const where = [folderOf(p?.cwd), machineOf(p?.machine)].filter(Boolean).join(' on ');
  const about = [p && !p.isOwner ? PRES_WORD[p.presence] : '', where].filter(Boolean).join(', ');
  const message = h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': 'message',
    tip: 'Write to it', text: 'Message', onclick: () => openComposer({ to: [chosen.id] }) });
  const talks = talksWith(data, chosen.id).map((t) => pick(on, t.handle, face(t.handle), nameOf(t.handle),
    messages(t.count) + ', ' + plural(t.threads, 'thread', 'threads')));
  const groupRows = groups.map((g) => pick(on, '@' + g.name, groupAv('s'), '@' + g.name));
  const all = withAsked(chat(), { list: 'threads', with: chosen.id });
  return [
    h('section', { class: 'panel' }, h('div', { class: 'panel-b' },
      h('div', { class: 'mp-who' },
        avatar(chosen.id, 'l', p?.isOwner ? null : p?.presence),
        h('div', null, h('h2', { text: nameOf(chosen.id) }), h('p', { class: 'muted', text: about }))),
      p?.isOwner ? null : h('div', { class: 'set-ctl' },
        link('Open session', session(chosen.id), true, SESSION_SAYS), message))),
    panel('Talks with', list(talks, 'Nobody in this period.')),
    groups.length ? panel('Groups', list(groupRows, '')) : null,
    focus ? threadsPanel(focus.threads, focus.threadsTotal, all) : null,
  ];
}
function groupPanels({ focus, chosen, on }) {
  const g = state.groups.find((x) => x.name === chosen.name);
  if (!g) return [panel(chosen.id, none('There is no group of this name.'))];
  return [
    h('section', { class: 'panel' }, h('div', { class: 'panel-b' }, h('div', { class: 'mp-who' }, groupAv('l'),
      h('h2', { text: chosen.id })),
      h('div', { class: 'set-ctl' }, link('Open group', group(g.name), true, GROUP_SAYS)))),
    panel('Members', list(g.members.map((m) => pick(on, m, face(m), nameOf(m))), 'No members yet.')),
    focus ? threadsPanel(focus.threads, focus.threadsTotal) : null,
  ];
}
function threadPanels({ data, chosen, on }) {
  const t = data.threads.find((x) => x.threadId === chosen.thread);
  const open = h('div', { class: 'set-ctl' }, link('Open thread', thread(chosen.thread), true));
  if (!t) {
    const gone = h('p', { text: 'Not among the threads of this period shown here.' });
    return [panel(chosen.id, h('div', { class: 'panel-b' }, gone, open))];
  }
  const about = messages(t.messages) + ', ' + plural(t.participants.length, 'person', 'people');
  return [
    h('section', { class: 'panel' }, h('div', { class: 'panel-b' },
      h('h2', { text: subjectParts(null, t.title).full || chosen.id }),
      h('p', { class: 'muted', text: about }),
      open)),
    t.group ? panel('Group', list([pick(on, '@' + t.group, groupAv('s'), '@' + t.group)], '')) : null,
    panel('People', list(t.participants.map((m) => pick(on, m, face(m), nameOf(m))), '')),
  ];
}
/** `ctx`: { data: the period, focus: the chosen one's threads or null, chosen, threads: they are drawn, on(id), read: the pairs }. */
export function panelFor(ctx) {
  const kinds = { session: sessionPanels, group: groupPanels, thread: threadPanels };
  return ctx.chosen ? kinds[ctx.chosen.kind](ctx) : overview(ctx);
}
