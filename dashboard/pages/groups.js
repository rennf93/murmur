/* Groups: every one of them, as a table or as cards. */
import { empty, h, icon } from '../dom.js';
import { state } from '../state.js';
import { nameOf, peerOf, plural, timeEl } from '../format.js';
import { handed } from '../handover.js';
import { PAGE, TABLE, downloadBtn } from '../download.js';
import { avatar, groupAv, personItem, showList } from '../people.js';
import { OLD, draw, failure, href, layoutSwitch, load, loaded, muted, note, rowLink, skeleton, youStart } from '../rows.js';
import { prefs } from '../prefs.js';
import { newGroup } from '../new-group.js';
import { oldBroker, threadOf, threads, titleOf } from '../group-tabs.js';
import { unsettled } from '../group-facts.js';
import { start } from '../frame.js';

/* One function for each piece of a group, for its row and its card. */
const live = (hd) => ['busy', 'idle', 'online'].includes((peerOf(hd) || {}).presence);
const liveLine = (g) => (g.members.length ? g.members.filter(live).length + ' live of ' + g.members.length : 'No members yet') + youStart(g);
const nameLink = (g) => h('a', { class: 'who-name', href: href(g.name), 'data-k': g.name }, h('span', { class: 'clip', text: g.name }));
const faces = (g, more = g.members.length - 4) => (g.members.length
  ? h('button', { type: 'button', class: 'stack-btn', 'data-k': 'm:' + g.name, 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    tip: 'List the members', onclick: (e) => showList(e.currentTarget, 'Members', g.members.map(personItem)) },
    h('span', { class: 'stack', 'aria-hidden': 'true' }, g.members.slice(0, 4).map((hd) => avatar(hd))),
    more > 0 ? h('span', { class: 'muted num', 'aria-hidden': 'true', tip: plural(more, 'more member', 'more members'), text: '+' + more }) : null,
    h('span', { class: 'sr-only', text: 'Show the ' + plural(g.members.length, 'member', 'members') + ' of ' + g.name }))
  : muted('None'));
const conversation = (g) => (g.threadId ? h('span', { class: 'clip', text: titleOf(g.threadId) }) : muted('None yet'));
/** An older broker counts neither: a dash, never a zero. */
const count = (n, stale) => (stale ? muted('-') : n === undefined ? muted('-') : n ? String(n) : muted('0'));

function groupRow(g, stale) {
  const cell = (label, cls, ...kids) => h('td', { 'data-l': label, class: cls || null }, kids);
  const row = h('tr', null,
    h('td', null, h('div', { class: 'who' }, groupAv(), h('div', null, nameLink(g), h('small', { text: liveLine(g) })))),
    cell('Members', 'm-cell', faces(g)),
    cell('Conversation', 'conv-cell', conversation(g)),
    cell('Threads', 'r', count(g.threads)),
    cell(unsettled(g).label, 'r', count(unsettled(g).n, stale)),
    cell('This week', 'r xl', count(g.week, stale)),
    cell('Last message', 'r', stale ? muted('-') : g.lastAt ? timeEl(g.lastAt) : muted('None')));
  return rowLink(row, href(g.name));
}
function groupCard(g, stale) {
  const last = g.last && [h('p', { class: 'card-last', text: nameOf(g.last.sender) + ': ' + g.last.firstLine }), timeEl(g.lastAt, 'muted num')];
  const total = (n, word) => h('span', null, h('b', { class: 'num', tip: 'Counted for this group' }, count(n, stale && word !== 'threads')), ' ' + word);
  const card = h('article', { class: 'panel card-box' },
    h('div', { class: 'card-h' }, groupAv(), nameLink(g)),
    h('div', { class: 'card-faces' }, faces(g), h('span', { class: 'muted', text: liveLine(g) })),
    g.threadId ? h('div', { class: 'card-conv' }, conversation(g)) : null,
    h('div', { class: 'card-said' }, last || muted(stale ? '-' : 'No messages yet')),
    h('div', { class: 'card-foot' }, total(g.threads, 'threads'), total(unsettled(g).n, unsettled(g).word), total(g.week, 'this week')));
  return rowLink(card, href(g.name));
}
const readPage = (read, ctx) => read.groups(ctx, state.groups.map((g) => g.name));
const readTable = async (read, ctx) => read.only(await readPage(read, ctx), 'Groups');

function asTable(gs, stale) {
  const th = (text, cls) => h('th', { class: cls || null, scope: 'col', text });
  return h('section', { class: 'panel', 'aria-label': 'All groups' }, h('div', { class: 'panel-h' }, h('h2', { text: 'All groups' }),
    h('span', { class: 'spacer' }), stale ? null : downloadBtn('groups table', TABLE, readTable)), h('table', { class: 'tbl' },
    h('thead', null, h('tr', null, th('Group'), th('Members'), th('Conversation'), th('Threads', 'r'),
      th(unsettled(gs[0]).label, 'r'), th('This week', 'r xl'), th('Last message', 'r'))),
    h('tbody', null, gs.map((g) => groupRow(g, stale)))));
}
function paintList(host, body, error) {
  if (!loaded) {
    delete body.dataset.sig;
    body.replaceChildren(error ? failure(error, () => groupsPage.refresh()) : skeleton());
    return;
  }
  const gs = state.groups;
  list.save.hidden = gs.some(oldBroker);
  const sig = JSON.stringify([prefs.layout.groups, !!error, gs,
    gs.map((g) => [g.threadId && titleOf(g.threadId), g.members.map((hd) => [live(hd), nameOf(hd)])])]);
  draw(body, sig, () => {
    if (!gs.length) return h('div', { class: 'panel' }, empty('users', 'No groups yet', 'Make one to message several sessions at once.',
      { label: 'New group', tip: 'Make a group of sessions', run: () => newGroup() }));
    const stale = gs.some(oldBroker);
    return [stale ? note(OLD) : null, prefs.layout.groups === 'cards'
      ? h('div', { class: 'card-grid bare' }, gs.map((g) => groupCard(g, stale))) : asTable(gs, stale)];
  });
}

let list = null;
export const groupsPage = {
  id: 'groups',
  every: 4000,
  asks: ['inbox', 'threads'],
  open(host) {
    if (!list) {
      host.classList.add('grp');
      const body = h('div', { class: 'ph-body' });
      const save = downloadBtn('groups', PAGE, readPage);
      host.append(h('div', { class: 'page-in' },
        h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'Teams of sessions. A message to a group reaches everyone in it.' })),
          h('div', { class: 'ph-btns' }, save, layoutSwitch('groups', body, () => paintList(host, body)),
            h('button', { type: 'button', class: 'btn btn-primary', tip: 'Make a group of sessions', onclick: () => newGroup() }, icon('plus', 's'),
              'New group'))),
        body));
      list = { host, body, save };
    }
    paintList(list.host, list.body);
    // The group shown before was deleted on its page.
    if (handed.land) { handed.land = false; list.host.querySelector('.ph .btn-primary').focus(); }
    if (handed.newGroup) { handed.newGroup = false; newGroup(); }
    return groupsPage.refresh();
  },
  async refresh() {
    if (!list) return;
    const error = await load(list.host);
    paintList(list.host, list.body, error);
    if (error) return;
    const missing = state.groups.filter((g) => g.threadId && !state.index.has(g.threadId) && !threads.has(g.threadId));
    if (!missing.length) return;
    await Promise.allSettled(missing.map((g) => threadOf(g.threadId)));
    paintList(list.host, list.body);
  },
};

start(groupsPage);
