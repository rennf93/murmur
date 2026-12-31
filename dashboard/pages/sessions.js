/* Sessions: every agent on the bus, as a table or as cards. */
import { h, icon, skRow } from '../dom.js';
import { state } from '../state.js';
import {
  COMPACTED_SAYS, CONTEXT_SAYS, SHORT, STATE_SAYS, clientName, handleApart, machineOf, nameOf, nameTip, peerOf, peerSince, plural, timeEl, underName
} from '../format.js';
import { once, openMenu } from '../windows.js';
import { ALL, downloadBtn } from '../download.js';
import { asked, group, session, sessions as listAt, withAsked } from '../links.js';
import { handed } from '../handover.js';
import { prefs } from '../prefs.js';
import { avatar, groupTip } from '../people.js';
import { openComposer } from '../compose.js';
import { OLD, cut, draw, failure, layoutSwitch, load, loaded, meter, muted, none, rowLink, stateWord } from '../rows.js';
import { addToGroup, archive, clearWaiting, groupsOf, landOn, link, live, oldBroker, sessions, setRepaint } from '../session-actions.js';
import { start } from '../frame.js';

const baseName = (path) => (path ? path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '');

/* ---------- the list ---------- */
const view = { q: '', show: 'all', machine: null, group: null, sort: null, picked: new Set(), last: null };
let opened = handed.opened || null; // the session last opened from the table: its avatar travels
let table = null;

const SHOWS = [['all', 'All', (p) => !p.archived], ['live', 'Live', live], ['offline', 'Offline', (p) => !live(p) && !p.archived],
  ['archived', 'Archived', (p) => !!p.archived]];
/* The address says what is shown: /sessions/archived, or ?show=live, and the search words, machine and group. */
function readView(args) {
  const a = asked();
  view.q = a.q || '';
  view.show = args[0] === 'archived' ? 'archived' : ['live', 'offline'].includes(a.show) ? a.show : 'all';
  view.machine = a.machine ? machineOf(a.machine) : null;
  view.group = a.group || null;
  view.sort = a.sort === 'compacted' ? a.sort : null;
}
function sayView() {
  const show = view.show === 'live' || view.show === 'offline' ? view.show : null;
  history.replaceState(history.state, '', withAsked(listAt(view.show === 'archived'), { q: view.q, show, machine: view.machine, group: view.group,
    sort: view.sort }));
}
const ORDER = { busy: 0, idle: 1, online: 2 };
const rank = (p) => (p.archived ? 4 : ORDER[p.presence] ?? 3);
/** Sorted by compactions, one without a known count comes last. */
const order = (a, b) => (view.sort ? (b.compactions ?? -1) - (a.compactions ?? -1) : 0) || rank(a) - rank(b)
  || (a.lastActivityAgeMs ?? Infinity) - (b.lastActivityAgeMs ?? Infinity) || a.handle.localeCompare(b.handle);
function shown() {
  const q = view.q.trim().toLowerCase();
  const inShow = SHOWS.find((s) => s[0] === view.show)[2];
  const members = view.group ? (state.groups.find((g) => g.name === view.group) || { members: [] }).members : null;
  return sessions().filter((p) => inShow(p) && (!q || [p.handle, p.display, p.cwd, p.machine].join(' ').toLowerCase().includes(q))
    && (!view.machine || machineOf(p.machine || 'Unknown') === view.machine) && (!members || members.includes(p.handle)))
    .sort(order);
}
const SHOW_SAYS = { all: 'Every session', live: 'Sessions running now', offline: 'Sessions that are away', archived: 'Hidden sessions' };
const stateCell = (p) => {
  const since = peerSince(p);
  return h('span', { class: 'pres', tip: p.stopped }, h('i', { class: 'dotp ' + p.presence + (p.stopped ? ' stopped' : '') }), stateWord(p),
    since != null ? timeEl(since, 'muted num', true) : null,
    p.archived ? h('span', { class: 'badge', tip: STATE_SAYS.archived, text: 'Archived' }) : null);
};

function rowMenu(anchor, p) {
  openMenu(anchor, [
    { label: 'Message', icon: 'message', run: () => openComposer({ to: [p.handle] }) },
    { label: 'Rename', icon: 'pencil', disabled: oldBroker(), href: session(p.handle, true) },
    { label: 'Add to group', icon: 'userplus', run: () => addToGroup(anchor, [p.handle]) },
    { label: 'Clear waiting messages', icon: 'check2', disabled: !(p.unread > 0), run: () => clearWaiting([p.handle]) },
    p.archived ? { label: 'Unarchive', icon: 'archive', run: async () => { if (await archive([p.handle], false)) landOn(table.search); } }
      : { label: 'Archive', icon: 'archive', disabled: oldBroker() || live(p), sub: live(p) ? 'Only while offline' : null, run: async () => {
        if (await archive([p.handle])) landOn(table.search);
      } },
  ], { label: 'Actions for ' + nameOf(p.handle) });
}

function pick(handle, range) {
  const list = shown().map((p) => p.handle);
  const on = !view.picked.has(handle);
  const from = range && view.last ? list.indexOf(view.last) : -1;
  const to = list.indexOf(handle);
  for (const x of from < 0 ? [handle] : list.slice(Math.min(from, to), Math.max(from, to) + 1)) if (on) view.picked.add(x); else view.picked.delete(x);
  view.last = handle;
  paintTable();
}

function bulkBar(list) {
  const picked = [...view.picked];
  const hidden = picked.filter((x) => !list.some((p) => p.handle === x)).length;
  table.bulk.hidden = !picked.length;
  if (!picked.length) { delete table.bulk.dataset.sig; table.bulk.replaceChildren(); return; }
  const archived = picked.every((x) => peerOf(x).archived);
  const btn = (k, ic, text, label, tip, run) => h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': k, 'aria-label': label, tip,
    onclick: (e) => run(e.currentTarget) }, icon(ic, 's'), h('span', { text }));
  draw(table.bulk, JSON.stringify([picked, hidden, archived, oldBroker()]), () => [
    h('span', { class: 'bulk-n num', text: plural(picked.length, 'selected', 'selected') + (hidden ? ', ' + hidden + ' hidden' : '') }),
    h('span', { class: 'spacer' }),
    btn('add', 'userplus', 'Group', 'Add to group', 'Put the selected sessions in a group', (a) => addToGroup(a, picked)),
    oldBroker() ? null : btn('clear', 'check2', 'Clear', 'Clear waiting messages', 'Drop what waits for them', () => clearWaiting(picked)),
    oldBroker() ? null : btn('arch', 'archive', archived ? 'Unarchive' : 'Archive', archived ? 'Unarchive' : 'Archive',
      archived ? 'Show them in the lists again' : 'Hide them from the lists', once(async () => {
      if (!(await archive(picked, !archived))) return;
      view.picked.clear();
      paintTable();
      landOn(table.search);
    })),
    h('button', { type: 'button', class: 'icon-btn sm', 'data-k': 'none', 'aria-label': 'Clear selection', onclick: () => {
      view.picked.clear();
      paintTable();
      landOn(table.search);
    } }, icon('x', 's')),
  ]);
}

function filterMenu(anchor, label, key, values) {
  openMenu(anchor, [{ label: 'Any ' + label, checked: !view[key], run: () => { view[key] = null; paintTable(); } },
    ...values.map((v) => ({ label: v, checked: view[key] === v, run: () => { view[key] = v; paintTable(); } }))], { label });
}

/* One function for each piece of a session, for its row and its card. */
const pickBox = (p) => h('input', { type: 'checkbox', class: 'cb', 'data-k': 'c:' + p.handle, 'aria-label': 'Select ' + nameOf(p.handle),
  tip: 'Pick it for an action on several; Shift+Click takes a range',
  checked: view.picked.has(p.handle), onclick: (e) => pick(p.handle, e.shiftKey) });
/** The face and the name. Following the link takes the face along to the session's page. */
function whoBox(p, under, folder) {
  const av = avatar(p.handle, '', p.presence);
  if (p.handle === opened) av.classList.add('hero');
  const travel = () => { for (const x of table.body.querySelectorAll('.hero')) x.classList.remove('hero'); av.classList.add('hero'); opened = p.handle; };
  const node = h('div', { class: 'who' }, av, h('div', null,
    h('a', { class: 'who-name', href: link(p.handle), 'data-k': p.handle, onclick: travel, tip: nameTip(p.handle) },
      h('span', { class: 'clip', text: nameOf(p.handle) })),
    under ? h('small', { class: 'clip', text: under }) : null, folder));
  return { node, travel };
}
const machineText = (p) => (p.machine ? cut(machineOf(p.machine)) : muted('Unknown'));
const folderText = (p) => (p.cwd ? cut(baseName(p.cwd), p.cwd) : muted('Unknown'));
function groupBadges(p) {
  const gs = groupsOf(p.handle).map((g) => g.name);
  if (!gs.length) return muted('None');
  return [h('a', { class: 'badge', href: group(gs[0]), tip: groupTip(gs[0]) }, cut(gs[0])),
    gs.length > 1 ? h('button', { type: 'button', class: 'badge num', 'data-k': 'g:' + p.handle, 'aria-label': (gs.length - 1) + ' more, show all groups',
      tip: (gs.length - 1) + ' more, show all groups',
      text: '+' + (gs.length - 1), onclick: (e) => openMenu(e.currentTarget, gs.map((g) => ({ label: g, icon: 'users', href: group(g) })),
        { label: 'Groups' }) }) : null];
}
/** The count over the context; nothing where neither is known. */
function compactedBox(p) {
  return h('span', { class: 'cmp' },
    p.compactions ? h('span', { class: 'num', tip: COMPACTED_SAYS, text: plural(p.compactions, 'time', 'times') }) : null,
    p.context ? h('small', { class: 'muted num', tip: CONTEXT_SAYS, text: SHORT.format(p.context) + ' context' }) : null);
}
// A session goes on with the murmur it was started with, so an old one reports less until it is started again.
const notReported = () => h('span', { class: 'muted', text: 'Unknown',
  tip: 'This session has not reported it. Claude Code, Codex and Hummin do; one that was open while murmur was updated may need a restart first' });
const sortCompacted = () => {
  view.sort = view.sort ? null : 'compacted';
  paintTable();
};
const sortButton = (cls) => h('button', { type: 'button', class: cls, 'data-k': cls, 'aria-pressed': String(!!view.sort),
  tip: view.sort ? 'Back to the usual order' : 'Most compacted first', onclick: sortCompacted }, 'Compacted', view.sort ? icon('down', 'xs') : null);
const actButton = (p) => h('button', { type: 'button', class: 'icon-btn sm', 'data-k': 'm:' + p.handle, 'aria-haspopup': 'menu',
  'aria-expanded': 'false', 'aria-label': 'Actions for ' + nameOf(p.handle), onclick: (e) => rowMenu(e.currentTarget, p) }, icon('dots', 's'));

const cell = (label, cls, ...kids) => h('td', { 'data-l': label, class: cls || null }, kids);
function sessionRow(p) {
  // Where the table has no room for the folder's column, it goes before what the line under the name says.
  const who = whoBox(p, underName(p), h('small', { class: 'clip fold-mid',
    tip: [p.machine && machineOf(p.machine), p.cwd, underName(p)].filter(Boolean).join(' \u00b7 '),
    text: (p.cwd ? baseName(p.cwd) : 'Unknown folder') + ' \u00b7 ' + underName(p) }));
  const row = h('tr', { class: view.picked.has(p.handle) ? 'on' : null },
    h('td', { class: 'pick-cell' }, pickBox(p)),
    h('td', { class: 'who-cell' }, who.node, h('div', { class: 'cmp-mid' }, compactedBox(p))),
    cell('State', 's-cell', stateCell(p)),
    cell('Machine', 'machine-cell', machineText(p)),
    cell('Folder', 'xl', folderText(p)),
    cell('Groups', null, groupBadges(p)),
    cell('Unanswered', 'r', meter(p)),
    cell('Compacted', 'r cmp-cell', compactedBox(p)),
    h('td', { class: 'r act-cell' }, actButton(p)));
  return rowLink(row, link(p.handle), who.travel);
}
const fact = (label, ...value) => [h('dt', { text: label }), h('dd', null, value)];
function sessionCard(p) {
  const who = whoBox(p, handleApart(p));
  const card = h('article', { class: 'panel card-box' + (view.picked.has(p.handle) ? ' on' : '') },
    h('div', { class: 'card-h' }, who.node, pickBox(p), actButton(p)),
    h('div', null, stateCell(p)),
    h('dl', { class: 'card-facts' },
      fact('Client', clientName(p.client) || muted('Unknown')),
      fact('Machine', machineText(p)), fact('Folder', folderText(p)),
      fact('Groups', groupBadges(p)), fact('Unanswered', meter(p)),
      fact('Compacted', p.compactions || p.context ? compactedBox(p) : notReported())));
  return rowLink(card, link(p.handle), who.travel);
}
const selectAll = (list, cls) => {
  const allOn = list.every((p) => view.picked.has(p.handle));
  return h('input', { type: 'checkbox', class: cls, 'data-k': 'all', 'aria-label': 'Select all shown', checked: allOn, tip: 'Pick every session listed',
    onclick: () => {
    for (const p of list) if (allOn) view.picked.delete(p.handle); else view.picked.add(p.handle);
    paintTable();
  } });
};
const asCards = (list) => [h('label', { class: 'card-all' }, selectAll(list, 'cb'), 'Select all shown'),
  h('div', { class: 'card-grid' }, list.map(sessionCard))];
function asTable(list) {
  const th = (text, cls) => h('th', { class: cls || null, scope: 'col' }, text);
  return h('table', { class: 'tbl' }, h('thead', null, h('tr', null, th(selectAll(list, 'cb'), 'pick-cell'),
    th('Session'), th('State'), th('Machine', 'machine-cell'), th('Folder', 'xl'), th('Groups'), th('Unanswered', 'r'),
    h('th', { class: 'r cmp-cell', scope: 'col', 'aria-sort': view.sort ? 'descending' : null }, sortButton('th-sort')),
    th(h('span', { class: 'sr-only', text: 'Actions' })))), h('tbody', null, list.map(sessionRow)));
}
/** Why the list is empty, and the way out where a filter is the reason. */
function nobody(all) {
  if (!all.length) return none('No sessions yet. An agent shows up here once it connects.');
  const why = view.q ? 'No session matches "' + view.q.trim() + '".' : view.machine ? 'No session on ' + view.machine + '.'
    : view.group ? 'No session of @' + view.group + ' here.' : 'No ' + (view.show === 'all' ? '' : view.show + ' ') + 'sessions.';
  const narrowed = view.q || view.machine || view.group || view.show !== 'all';
  return none(why, narrowed ? h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': 'showall', text: 'Show all',
    tip: 'Drop the search and filters', onclick: () => {
    Object.assign(view, { q: '', show: 'all', machine: null, group: null });
    table.search.value = '';
    paintTable();
    landOn(table.search);
  } }) : null);
}
/** The table's head is not shown on a narrow screen, nor do cards have one. */
function paintSort() {
  const cards = prefs.layout.sessions === 'cards';
  draw(table.sort, JSON.stringify([view.sort, cards]), () => sortButton('chip sort-chip' + (cards ? ' on-cards' : '')));
}
function paintTable(error) {
  if (!table) return;
  if (!loaded) {
    delete table.body.dataset.sig;
    table.body.replaceChildren(error ? failure(error, () => sessionsPage.refresh()) : h('div', null, skRow(), skRow(), skRow()));
    return;
  }
  // A group that is not there is no filter. A machine stays: it may have no session, and says so.
  if (view.group && !state.groups.some((g) => g.name === view.group)) view.group = null;
  sayView();
  const all = sessions();
  const list = shown();
  for (const x of view.picked) if (!all.some((p) => p.handle === x)) view.picked.delete(x);
  paintSort();
  draw(table.chips, JSON.stringify([view.show, SHOWS.map((s) => all.filter(s[2]).length)]), () => SHOWS.map(([id, label, is]) => h('button', {
    type: 'button', class: 'chip', 'data-k': id, 'aria-pressed': String(view.show === id), tip: SHOW_SAYS[id], onclick: () => {
      view.show = id;
      paintTable();
    },
  }, label + ' ', h('span', { class: 'num', tip: 'Sessions this would show', text: String(all.filter(is).length) }))));
  table.machine.firstChild.textContent = view.machine || 'Machine';
  table.group.firstChild.textContent = view.group || 'Group';
  table.old.hidden = !oldBroker();
  table.save.hidden = oldBroker();
  const sig = JSON.stringify([prefs.layout.sessions, view.sort, view.show, view.q, view.machine, view.group, all.length, list.map((p) => [p.handle, p.display,
    p.presence, p.stopped, p.client, p.machine, p.cwd, p.unanswered ?? p.unread, p.unread, p.backlog, p.archived, p.compactions, p.context,
    view.picked.has(p.handle), groupsOf(p.handle).map((g) => g.name)])]);
  draw(table.body, sig, () => (!list.length ? nobody(all) : prefs.layout.sessions === 'cards' ? asCards(list) : asTable(list)));
  bulkBar(list);
}

/** What the list is narrowed to, as words; what was typed or a machine may be what the switch leaves out. */
const narrowed = (noPaths) => [view.show !== 'all' && view.show, view.group && '@' + view.group,
  !noPaths && view.machine && 'on ' + view.machine, !noPaths && view.q.trim() && 'matching "' + view.q.trim() + '"'].filter(Boolean).join(', ');
/** An export holds the sessions on screen, in their order. */
const readPage = (read, ctx) => read.sessions(ctx, shown().map((p) => p.handle), narrowed(ctx.noPaths));

function buildTable(host) {
  host.classList.add('grp', 'ses');
  const search = h('input', { type: 'search', 'aria-label': 'Search sessions by name, folder or machine', placeholder: 'Name, folder or machine',
    autocomplete: 'off', spellcheck: 'false' });
  search.addEventListener('input', () => { view.q = search.value; paintTable(); });
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' });
  const save = downloadBtn('the sessions', ALL, readPage);
  const menuBtn = (label, key, values) => h('button', { type: 'button', class: 'chip', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    tip: 'Show only one ' + label, onclick: (e) => filterMenu(e.currentTarget, label, key, values()) }, h('span'), icon('down', 'xs'));
  const machine = menuBtn('machine', 'machine', () => [...new Set(sessions().map((p) => machineOf(p.machine || 'Unknown')))].sort());
  const group = menuBtn('group', 'group', () => state.groups.map((g) => g.name));
  const body = h('div');
  const sort = h('span');
  const bulk = h('div', { class: 'bulk', role: 'region', 'aria-label': 'Bulk actions', hidden: true });
  const old = h('p', { class: 'note-l', hidden: true, text: 'Archive, clear and rename: ' + OLD });
  host.append(h('div', { class: 'page-in' },
    h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'Every agent on the bus, on every machine.' })),
      h('div', { class: 'ph-btns' }, layoutSwitch('sessions', body, () => paintTable()), save)), old,
    h('section', { class: 'panel', 'aria-label': 'All sessions' },
      h('div', { class: 'tbar' }, h('div', { class: 'side-search' }, h('span', { class: 'i-s' }, icon('search', 's')), search), chips,
        h('span', { class: 'spacer' }), h('div', { class: 'chips' }, sort, machine, group)), body),
    bulk));
  table = { host, search, chips, machine, group, sort, body, bulk, old, save };
}

export const sessionsPage = {
  id: 'sessions',
  every: 4000,
  asks: ['inbox'],
  open(host, args) {
    if (!table) buildTable(host);
    readView(args);
    table.search.value = view.q;
    setRepaint(paintTable);
    paintTable();
    return sessionsPage.refresh();
  },
  async refresh() {
    if (!table) return;
    const error = await load(table.host);
    paintTable(error);
  },
};

start(sessionsPage);
