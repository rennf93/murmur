/* The tabs of one group but Settings, and the window that chooses its conversation. */
import { empty, h, icon, skRow } from './dom.js';
import { state } from './state.js';
import { DATE_FULL, DATE_SHORT, STATE_SAYS, clientName, folderOf, machineOf, nameOf, nameTip, peerOf, peerSince, plural, subjectParts,
  timeEl } from './format.js';
import { api } from './api.js';
import { openMessage } from './jump.js';
import { TABLE, downloadBtn } from './download.js';
import { here, once, toast } from './windows.js';
import { askFor, asked, session, thread } from './links.js';
import { avatar } from './people.js';
import { makePicker } from './picker.js';
import { groupCall } from './store.js';
import { followGroup, renameThread } from './thread-head.js';
import { holdKeys, lendThread, returnThread } from './thread.js';
import { openConversation } from './compose.js';
import { OLD, STATE_WORD, cut, draw, failure, follow, groupOf, layoutSwitch, meter, muted, none, note, rowLink } from './rows.js';
import { prefs } from './prefs.js';
import { closeWin, win } from './new-group.js';
import { addable } from './group-facts.js';
import { atMostEvery } from './pace.js';
import { givenName } from './thread-name.js';

const PAGE = 30;
// The page's own pace: its rounds and the 10 s timer both ask, and one answer serves them.
const FRESH_MS = 4000;

/** A broker of 0.6.0 answers groups without their detail, and ignores a search by group. */
export const oldBroker = (g) => g.lastAt === undefined;

/* The title of a thread, and how long it is, for the conversations of the table and Settings. */
export const threads = new Map();
export async function threadOf(id) {
  const known = state.index.get(id);
  if (known) return known;
  const hit = (await api('/api/threads?limit=50&text=t' + id)).find((t) => t.threadId === id);
  if (hit) threads.set(id, hit);
  return hit || null;
}
export const titleOf = (id) => {
  const t = state.index.get(id) || threads.get(id);
  return t ? givenName(t) || subjectParts(null, t.first).text || '(no subject)' : 't' + id;
};

/* ---------- windows ---------- */

/** Thirty threads of a group at a time, newest first. */
const threadsPath = (name, q, filter, last) => '/api/threads?limit=' + PAGE + '&group=' + name
  + (filter ? '&filter=' + filter : '') + (q ? '&text=' + encodeURIComponent(q) : '')
  + (last ? '&beforeAt=' + last.lastAt + '&beforeId=' + last.threadId : '');

const SHOWS = [['', 'All'], ['open', 'Open'], ['resolved', 'Resolved'], ['archived', 'Archived']];
/** The Threads tab keeps search and filter in its address. The window that chooses a conversation has no address of its own. */
function askedFinder() {
  const { q = '', show } = asked();
  return { q, filter: SHOWS.some(([v]) => v === show) ? show : '' };
}
const SHOW_SAYS = { '': 'Every thread of the group', open: 'Not resolved yet', resolved: 'Marked finished', archived: 'Hidden ones' };
function showChips(shown, choose) {
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' }, SHOWS.map(([v, label]) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(v === shown), text: label, tip: SHOW_SAYS[v],
    onclick: (e) => { for (const c of chips.children) c.setAttribute('aria-pressed', String(c === e.currentTarget)); choose(v); },
  })));
  return chips;
}

/** A search box, a list and Show more, over the threads of a group. `also` fetches what `render` needs besides. */
export function threadFinder(name, { filters, row, emptyText, searchable, render, also }) {
  const kept = filters ? askedFinder() : { q: '', filter: '' };
  let { q, filter } = kept;
  const say = () => { if (filters) askFor({ q, show: filter }); };
  say();
  let rows = null;
  let extra;
  let more = false;
  let seq = 0;
  let timer = 0;
  const list = h('div', { class: 'rows' });
  const input = h('input', { type: 'search', 'aria-label': 'Search threads', placeholder: 'Search threads', autocomplete: 'off', spellcheck: 'false' });
  input.value = q;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { q = input.value.trim(); say(); load(); }, 200); });
  const chips = filters ? showChips(filter, (v) => { filter = v; say(); load(); }) : null;
  const moreBtn = h('button', { type: 'button', class: 'text-btn', text: 'Show more', tip: 'Load older threads', onclick: async () => {
    const mine = seq;
    moreBtn.disabled = true;
    try {
      const next = await api(threadsPath(name(), q, filter, rows[rows.length - 1]));
      if (mine !== seq) return;
      rows = rows.concat(next);
      more = next.length === PAGE;
      paint();
      const first = next.length && list.querySelector('[data-k="t' + next[0].threadId + '"]');
      if (first) first.focus();
    } catch (e) { toast(e.message, 'err'); }
    moreBtn.disabled = false;
  } });
  const foot = h('div', { class: 'rows-foot' }, moreBtn);
  const paint = () => {
    foot.hidden = !more;
    moreBtn.disabled = false;
    const nothing = () => none(q ? 'No thread matches "' + q + '".' : emptyText(filter));
    const plain = () => (rows.length ? rows.map(row) : nothing());
    draw(list, JSON.stringify([rows, extra, filter, q]), () => (render ? render(rows, extra, { q, filter, nothing }) : plain()));
  };
  async function load(keep) {
    const mine = ++seq;
    try {
      const [fresh, besides] = await Promise.all([api(threadsPath(name(), q, filter, null)), also ? also() : undefined]);
      if (mine !== seq) return;
      // A refresh keeps the older pages already shown.
      const ids = new Set(fresh.map((t) => t.threadId));
      const tail = keep && rows && rows.length > PAGE && fresh.length === PAGE ? rows.slice(PAGE).filter((t) => !ids.has(t.threadId)) : [];
      rows = fresh.concat(tail);
      extra = besides;
      if (!tail.length) more = fresh.length === PAGE;
      paint();
    } catch (e) { if (mine === seq && !rows) { delete list.dataset.sig; list.replaceChildren(failure(e, () => load())); } }
  }
  list.append(skRow(), skRow(), skRow());
  foot.hidden = true;
  const bar = h('div', { class: 'tbar' }, searchable ? h('div', { class: 'side-search' }, h('span', { class: 'i-s' }, icon('search', 's')), input) : null,
    h('span', { class: 'spacer' }), chips);
  return { nodes: [bar, list, foot], input, refresh: atMostEvery(FRESH_MS, () => load(true)) };
}

export function chooseConversation(g, done) {
  const name = () => (follow(state.groups, 'name', g.name, g.createdAt) || g).name;
  const set = once(async (threadId) => {
    try {
      await groupCall('conversation', name(), null, { threadId });
      toast('Conversation of @' + name() + ' changed');
      if (here(finder.input)) { closeWin(); done(); }
    } catch (e) { toast('Could not change the conversation of @' + name() + ': ' + e.message, 'err'); }
  });
  const finder = threadFinder(name, {
    searchable: true,
    emptyText: () => 'Nothing was sent to this group yet.',
    row: (t) => h('button', { type: 'button', class: 'att pick', 'data-k': 't' + t.threadId, 'aria-current': t.threadId === g.threadId ? 'true' : null,
      tip: 'Make this the group\u2019s conversation', onclick: () => (t.threadId === g.threadId ? closeWin() : set(t.threadId)) },
      h('span', { class: 'att-t' }, h('b', { text: givenName(t) || subjectParts(null, t.first).text || '(no subject)' }),
        h('small', null, plural(t.messages, 'message', 'messages') + ', ', timeEl(t.lastAt))),
      t.threadId === g.threadId ? h('span', { class: 'badge', tip: 'The conversation now', text: 'Current' }) : null),
  });
  win('Choose the conversation', finder.nodes, finder.input);
  finder.refresh();
}

/* ---------- one group: the tabs ---------- */
/** The group whose thread was last shown here: after a rename the box must be built again. */
const lentAs = new Map();
export function conversationTab(at) {
  const el = h('div', { class: 'conv' });
  // The group's conversation moved while the box held work: the owner says when to follow.
  const said = h('span');
  const line = h('p', { class: 'hint-l moved-l', role: 'status' }, said,
    h('button', { type: 'button', class: 'lk', text: 'Show it', tip: 'Go to the new conversation', onclick: () => refresh(true) }));
  function refresh(follow = false) {
    followGroup();
    const name = at.name;
    const g = groupOf(name);
    const lent = !el.dataset.sig && !!el.firstChild && !!state.thread && state.thread.id !== g.threadId;
    // A thread name being typed is work too.
    if (lent && !follow && state.dock && state.dock.id === state.thread.id && (state.dock.touched() || el.querySelector('#tv-titlebox[data-editing]'))) {
      // A full thread's box goes on writing to the group that went on.
      const { continuedBy, chainEnd } = state.thread;
      const along = continuedBy && (!chainEnd || chainEnd === g.threadId);
      const text = 'The conversation of @' + name + ' moved on. ' + (along || state.dock.chosen() ? '' : 'This goes to the people of this thread. ');
      if (said.textContent !== text) said.textContent = text; // role=status reads every write aloud
      const dock = el.querySelector('.dock-in');
      if (dock && line.parentElement !== dock) dock.prepend(line);
      return;
    }
    line.remove();
    const typing = follow || (el.contains(document.activeElement) && document.activeElement.matches('textarea, input'));
    if (g.threadId) {
      if (el.dataset.sig) { delete el.dataset.sig; el.replaceChildren(); }
      const renamed = lentAs.has(g.threadId) && lentAs.get(g.threadId) !== name;
      lentAs.set(g.threadId, name);
      const shown = renamed && !!el.firstChild && !!state.thread && state.thread.id === g.threadId;
      const loading = lendThread(el, g.threadId, renamed && !shown);
      if (typing && loading) holdKeys(loading);
      if (shown) renameThread();
      return;
    }
    // Nothing to type into: keys stay held until the owner goes somewhere.
    if (typing) holdKeys(new Promise((done) => { for (const on of ['pointerdown', 'focusin']) document.addEventListener(on, done, { once: true }); }));
    returnThread();
    draw(el, 'none:' + name, () => empty('message', 'No conversation yet', 'Your first message to @' + name + ' starts it.',
      { label: 'Start the conversation', tip: 'Write its first message', run: () => openConversation(at.name) }));
  }
  // The line sits in the shared dock: it must not travel on into Chat.
  return { el, refresh: () => refresh(), leave: () => { line.remove(); returnThread(); } };
}

const DECISIONS_MAX = 50; // the broker's search limit
export function decisionsTab(at) {
  let q = asked().q || '';
  let seq = 0;
  let timer = 0;
  let hits = null;
  const listEl = h('div', { class: 'rows' }, skRow(), skRow(), skRow());
  const foot = h('p', { class: 'rows-foot muted', hidden: true });
  const input = h('input', { type: 'search', 'aria-label': 'Search decisions', placeholder: 'Search decisions', autocomplete: 'off', spellcheck: 'false' });
  input.value = q;
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { q = input.value.trim(); askFor({ q }); load(); }, 200); });
  const when = (ts) => h('time', { datetime: new Date(ts).toISOString(), tip: DATE_FULL.format(ts), text: DATE_SHORT.format(ts) });
  // The name, the line and the row all open the message.
  const toMsg = (m, text) => h('a', { class: 'who-link', href: thread(m.threadId, m.id), tip: 'Read it in its thread', text });
  const row = (m) => rowLink(h('div', { class: 'att' + (m.supersededBy ? ' old' : '') },
    avatar(m.sender),
    h('div', { class: 'att-t' },
      h('b', null, toMsg(m, m.firstLine)),
      h('small', null, toMsg(m, nameOf(m.sender)), ', ', when(m.createdAt), m.kind === 'pivot' ? ', pivot' : '',
        m.asked === undefined ? '' : ', asked from ' + (m.asked || 'outside'),
        m.supersededBy ? [', ', h('button', { type: 'button', class: 'lk', 'data-k': 'r' + m.id, tip: 'Open the newer message',
          onclick: () => openMessage(m.supersededBy),
          text: 'replaced by m' + m.supersededBy })] : null)),
    h('a', { class: 'btn btn-outline btn-s', href: thread(m.threadId, m.id), 'data-k': 'm' + m.id, 'aria-label': 'Open m' + m.id,
      tip: 'Read it in its thread', text: 'Open' })), thread(m.threadId, m.id));
  const paint = () => {
    foot.hidden = hits.length < DECISIONS_MAX;
    foot.textContent = 'The ' + DECISIONS_MAX + (q ? ' best matches.' : ' newest. Search to find an older one.');
    draw(listEl, JSON.stringify([q, hits]), () => (hits.length ? hits.map(row)
      : none(q ? 'No decision matches "' + q + '".' : 'No decisions yet. A message of kind decision or pivot shows up here.')));
  };
  async function load() {
    const mine = ++seq;
    try {
      const res = await api('/api/search?group=' + at.name + '&kinds=decision,pivot&limit=' + DECISIONS_MAX + '&q=' + encodeURIComponent(q));
      if (mine !== seq) return;
      hits = res.hits.slice().sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
      paint();
    } catch (e) { if (mine === seq && !hits) { delete listEl.dataset.sig; listEl.replaceChildren(failure(e, load)); } }
  }
  const stale = oldBroker(groupOf(at.name));
  const el = stale ? h('div', null, note(OLD))
    : h('section', { class: 'panel', 'aria-label': 'Decisions' },
      h('div', { class: 'tbar' }, h('div', { class: 'side-search' }, h('span', { class: 'i-s' }, icon('search', 's')), input)), listEl, foot);
  return { el, refresh: stale ? () => {} : atMostEvery(FRESH_MS, load), leave() {} };
}

/** A member's state; one that is gone says since when, and how much waits for it. */
function stateOf(p) {
  const since = peerSince(p);
  const dot = h('i', { class: 'dotp ' + p.presence });
  if (p.presence !== 'offline' || since == null) {
    return h('span', { class: 'pres' }, dot, STATE_WORD[p.presence] || p.presence, since != null ? timeEl(since, 'muted num', true) : null);
  }
  const waits = p.backlog ? [', ', h('a', { class: 'who-link', href: session(p.handle), tip: 'See what waits for it',
    text: plural(p.backlog, 'message waits', 'messages wait') })] : null;
  return h('span', { class: 'pres' }, dot, 'Offline since ' + DATE_SHORT.format(since), waits);
}
/** Under the members: who works beside them and is in no group. */
function joiners(found, name, add) {
  if (!found.length) return null;
  return [h('div', { class: 'panel-h' }, h('h2', { text: 'Running in the same folder, in no group' })),
    found.map((p) => h('div', { class: 'att' }, avatar(p.handle, '', p.presence),
      h('div', { class: 'att-t' }, h('b', null, h('a', { class: 'who-name', href: session(p.handle), 'data-k': 'p:' + p.handle, tip: nameTip(p.handle),
        text: nameOf(p.handle) })),
        h('small', { text: [folderOf(p.cwd), machineOf(p.machine)].filter(Boolean).join(' on ') })),
      h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': 'a:' + p.handle, 'aria-label': 'Add ' + nameOf(p.handle) + ' to ' + name,
        tip: 'Add it to this group', text: 'Add', onclick: once(() => add(p.handle)) })))];
}

/* One function for each piece of a member, for its row and its card. `remove` is the button that takes it out. */
const memberWho = (p) => h('div', { class: 'who' }, avatar(p.handle, '', p.presence), h('div', null,
  h('a', { class: 'who-name', 'data-k': 'p:' + p.handle, href: session(p.handle), tip: nameTip(p.handle) },
    h('span', { class: 'clip', text: nameOf(p.handle) })),
  h('small', null, h('span', { class: 'clip', text: p.display ? p.handle : clientName(p.client) || 'Unknown client' }),
    p.archived ? [' ', h('span', { class: 'badge', tip: STATE_SAYS.archived, text: 'Archived' })] : null)));
const memberMachine = (p) => (p.machine ? cut(machineOf(p.machine)) : muted('Unknown'));
const memberRow = (p, remove) => rowLink(h('tr', null, h('td', null, memberWho(p)), h('td', { 'data-l': 'State' }, stateOf(p)),
  h('td', { 'data-l': 'Machine' }, memberMachine(p)), h('td', { 'data-l': 'Unanswered', class: 'r' }, meter(p)),
  h('td', { class: 'r' }, remove)), session(p.handle));
const memberCard = (p, remove) => rowLink(h('article', { class: 'panel card-box' }, h('div', { class: 'card-h' }, memberWho(p), remove),
  h('div', null, stateOf(p)), h('dl', { class: 'card-facts' }, h('dt', { text: 'Machine' }), h('dd', null, memberMachine(p)),
    h('dt', { text: 'Unanswered' }), h('dd', null, meter(p)))), session(p.handle));
function memberList(peers, remove) {
  if (prefs.layout.members === 'cards') return h('div', { class: 'card-grid' }, peers.map((p, i) => memberCard(p, remove(p, i))));
  const th = (text, cls) => h('th', { class: cls || null, scope: 'col', text });
  return h('table', { class: 'tbl' }, h('thead', null, h('tr', null, th('Session'), th('State'), th('Machine'), th('Unanswered', 'r'),
    h('th', { scope: 'col' }, h('span', { class: 'sr-only', text: 'Actions' })))), h('tbody', null, peers.map((p, i) => memberRow(p, remove(p, i)))));
}

export function membersTab(at) {
  const err = h('p', { class: 'err', role: 'alert' });
  const picker = makePicker({ label: 'Add a session', placeholder: 'Add a session by name', exclude: () => (groupOf(at.name) || { members: [] }).members,
    onError: (m) => { err.textContent = m; },
    onPick: (hd) => change('add', hd, 'Added ' + nameOf(hd), () => picker.input.focus()) });
  async function change(action, hd, done, then) {
    err.textContent = '';
    try {
      await groupCall(action, at.name, [hd]);
      toast(done);
      if (!here(body)) return;
      paint();
      then();
    } catch (e) {
      if (here(body)) err.textContent = e.message;
      else toast('Could not ' + action + ' ' + nameOf(hd) + ': ' + e.message, 'err');
    }
  }
  const readMembers = async (read, ctx) => ({ ...read.only(await read.groups(ctx, [at.name]), 'Members'), name: '@' + at.name + ' members' });
  const body = h('div');
  const removeButton = (p, i) => h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'x:' + p.handle,
    'aria-label': 'Remove ' + nameOf(p.handle) + ' from ' + at.name, text: 'Remove', tip: 'Take it out of this group',
    onclick: once(() => change('remove', p.handle, 'Removed ' + nameOf(p.handle), () => {
      const left = body.querySelectorAll('[data-k^="x:"]');
      if (left.length) left[Math.min(i, left.length - 1)].focus(); else picker.input.focus();
    })) });
  const paint = () => {
    const name = at.name;
    const g = groupOf(name);
    if (!g) return;
    const peers = g.members.map((hd) => {
      const p = Object.assign({ handle: hd, presence: 'offline' }, peerOf(hd));
      return Object.assign(p, { archived: p.archived || (g.archived || []).includes(hd) });
    });
    const found = addable(state.peers, state.groups, g.members);
    const sig = JSON.stringify([name, prefs.layout.members, found.map((p) => [p.handle, p.display, p.presence, p.cwd]),
      peers.map((p) => [p.handle, p.display, p.presence, peerSince(p) && Math.round(peerSince(p) / 60000), p.client, p.machine,
        p.unanswered, p.backlog, p.archived])]);
    draw(body, sig, () => [peers.length ? memberList(peers, removeButton) : none('No members yet.'),
      joiners(found, name, (hd) => change('add', hd, 'Added ' + nameOf(hd), () => picker.input.focus()))]);
  };
  const stale = state.peers.length && state.peers[0].archived === undefined;
  const el = h('div', null, stale ? note('Archived and waiting counts: ' + OLD) : null,
    h('section', { class: 'panel', 'aria-label': 'Members' }, h('div', { class: 'tbar add' }, h('div', { class: 'field' }, picker.el, err),
      h('span', { class: 'spacer' }), layoutSwitch('members', body, paint),
      stale ? null : downloadBtn('the members table', TABLE, readMembers)), body));
  return { el, refresh: paint, leave() {} };
}
