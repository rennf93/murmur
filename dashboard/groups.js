/* Groups: the table, one page per group with five tabs, and the windows to make a group or choose its conversation. */
import { empty, h, icon, skRow } from './dom.js';
import { state } from './state.js';
import { DATE_SHORT, clientName, nameOf, peerOf, peerSince, plural, subjectParts, timeEl } from './format.js';
import { api } from './api.js';
import { announce, closeLayer, confirmFresh, here, once, openLayer, toast } from './windows.js';
import { go } from './nav.js';
import { openMessage } from './jump.js';
import { avatar, groupAv, personItem, showList, stack } from './people.js';
import { makePicker } from './picker.js';
import { groupCall, loadGroups, loadStatus } from './store.js';
import { renameThread } from './thread-head.js';
import { holdKeys, lendThread, returnThread } from './thread.js';
import { openComposer, openConversation } from './compose.js';

export const OLD = 'Restart the broker to use this.';
const PAGE = 30;
const TABS = [['conversation', 'Conversation'], ['topics', 'Topics'], ['decisions', 'Decisions'], ['members', 'Members'], ['settings', 'Settings']];
const groupOf = (name) => state.groups.find((g) => g.name === name);
/** A broker of 0.6.0 answers groups without their detail, and ignores a search by group. */
const oldBroker = (g) => g.lastAt === undefined;
const clean = (v) => v.trim().replace(/^@/, '');
const href = (name, tab) => '#/group/' + name + (tab ? '/' + tab : '');
export const note = (text) => h('p', { class: 'note-l', text });
export const skeleton = () => h('div', { class: 'panel' }, skRow(), skRow(), skRow());
export const muted = (text) => h('span', { class: 'muted', text });
/** A value kept to its column; the whole of it in the tooltip and to a screen reader. */
export const cut = (text, title = text) => h('span', { class: 'cut', title, text });

/** The one known as `name` and made at `born`, under the name it has now. Two made in one millisecond are told apart by name only. */
export function follow(list, key, name, born) {
  const named = list.find((x) => x[key] === name);
  if (!born || (named && named.createdAt === born)) return named;
  const made = list.filter((x) => x.createdAt === born);
  return made.length === 1 ? made[0] : named;
}
/** A session and a group may share a name. Says what a bare name means then; isGroup: the one being named. */
export function twin(name, isGroup) {
  const other = isGroup ? state.peers.some((p) => p.handle === name) : !!groupOf(name);
  return other ? 'A ' + (isGroup ? 'session' : 'group') + ' is called ' + name + ' too: ' + name + ' means the session, @' + name + ' the group.' : '';
}

/** Rebuilds only what changed, and the control that had focus keeps it, or the one that took its place. */
export function draw(node, sig, make) {
  if (node.dataset.sig === sig) return;
  node.dataset.sig = sig;
  const had = node.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  // Rows: keys are "kind:name", and a row that went away leaves its place to the next one.
  const kind = had && had.includes(':') ? had.slice(0, had.indexOf(':') + 1) : null;
  const kin = () => [...node.querySelectorAll('[data-k^="' + kind + '"]')];
  const at = kind ? kin().indexOf(document.activeElement) : -1;
  node.replaceChildren(...[make()].flat(Infinity).filter(Boolean));
  let back = had && node.querySelector('[data-k="' + CSS.escape(had) + '"]');
  if (!back && at >= 0) back = kin()[Math.min(at, kin().length - 1)];
  if (back) back.focus({ preventScroll: true });
}
export const failure = (e, retry) => empty('alert', e.code === 'broker_down' ? 'The broker is not running' : 'Could not load this', e.code === 'broker_down' ? 'This page fills in when it is back.' : e.message, { label: 'Try again', run: retry });

/** Groups and their members' state. What was loaded before stays, dimmed, while the broker is away. */
export let loaded = false;
export async function load(host) {
  try {
    await Promise.all([loadStatus(), loadGroups()]);
    loaded = true;
    host.classList.remove('away');
    return null;
  } catch (e) {
    host.classList.toggle('away', loaded);
    return e;
  }
}

/* The title of a thread, and how long it is, for the conversations of the table and Settings. */
const threads = new Map();
async function threadOf(id) {
  const known = state.index.get(id);
  if (known) return known;
  const hit = (await api('/api/threads?limit=50&text=t' + id)).find((t) => t.threadId === id);
  if (hit) threads.set(id, hit);
  return hit || null;
}
const titleOf = (id) => {
  const t = state.index.get(id) || threads.get(id);
  return t ? t.name || subjectParts(null, t.first).text || '(no subject)' : 't' + id;
};

/* ---------- windows ---------- */
function win(title, body, focus) {
  const layer = document.getElementById('group-layer');
  layer.onclick = (e) => { if (e.target.closest('[data-close]')) closeLayer(layer); };
  layer.querySelector('h2').textContent = title;
  layer.querySelector('.win-body').replaceChildren(...body.filter(Boolean));
  openLayer(layer, focus);
}
const closeWin = () => closeLayer(document.getElementById('group-layer'));
let atName = null; // the group just made here: its page takes the focus to its name

export function newGroup(preset = []) {
  const members = preset.slice();
  const nameErr = h('p', { class: 'err', id: 'ng-err', role: 'alert' });
  const memberErr = h('p', { class: 'err', role: 'alert' });
  const nameIn = h('input', { id: 'ng-name', type: 'text', maxlength: '33', placeholder: 'For example reviewers', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-describedby': 'ng-err' });
  const chips = h('span', { class: 'to-chips' });
  const hint = h('p', { class: 'muted' });
  const create = h('button', { type: 'button', class: 'btn btn-primary', disabled: true, text: 'Create group' });
  const say = (text) => { nameErr.textContent = text; if (text) nameIn.setAttribute('aria-invalid', 'true'); else nameIn.removeAttribute('aria-invalid'); };
  const paint = () => {
    chips.replaceChildren(...members.map((hd) => h('span', { class: 'to-chip' }, avatar(hd), h('span', { class: 'clip', title: nameOf(hd), text: nameOf(hd) }),
      h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(hd), onclick: () => { members.splice(members.indexOf(hd), 1); paint(); picker.input.focus(); } }, icon('x', 'xs')))));
    const taken = groupOf(clean(nameIn.value));
    say(taken ? 'A group called ' + taken.name + ' already exists.' : '');
    hint.textContent = taken ? '' : twin(clean(nameIn.value), true);
    create.disabled = !clean(nameIn.value) || !!taken;
  };
  const picker = makePicker({ chips, placeholder: 'Add people', exclude: () => members, onError: (m) => { memberErr.textContent = m; },
    onPick: (hd) => { members.push(hd); memberErr.textContent = ''; paint(); }, onBackspace: () => { members.pop(); paint(); } });
  const submit = once(async () => {
    if (create.disabled) return;
    create.disabled = true;
    const name = clean(nameIn.value);
    try {
      await groupCall('create', name, members.slice());
      toast('Created group ' + name);
      if (here(nameIn)) { closeWin(); atName = name; go(href(name)); }
    } catch (e) {
      if (!here(nameIn)) { toast('Could not create group ' + name + ': ' + e.message, 'err'); return; }
      say(e.message); create.disabled = false; nameIn.focus();
    }
  });
  nameIn.addEventListener('input', paint);
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  create.addEventListener('click', submit);
  paint();
  win('New group', [
    h('div', { class: 'field' }, h('label', { for: 'ng-name', text: 'Name' }), nameIn, nameErr, hint),
    h('div', { class: 'field' }, h('label', { for: picker.input.id, text: 'Members' }), picker.el, memberErr),
    h('div', { class: 'win-foot' }, h('button', { type: 'button', class: 'btn btn-ghost', 'data-close': true, text: 'Cancel' }), create),
  ], nameIn);
}

/** Thirty threads of a group at a time, newest first. */
const threadsPath = (name, q, filter, last) => '/api/threads?limit=' + PAGE + '&group=' + name
  + (filter ? '&filter=' + filter : '') + (q ? '&text=' + encodeURIComponent(q) : '')
  + (last ? '&beforeAt=' + last.lastAt + '&beforeId=' + last.threadId : '');

/** A search box, a list and Show more, over the threads of a group. Used by Topics and by the conversation window. */
function threadFinder(name, { filters, row, emptyText, searchable }) {
  let q = '';
  let filter = '';
  let rows = null;
  let more = false;
  let seq = 0;
  let timer = 0;
  const list = h('div', { class: 'rows' });
  const input = h('input', { type: 'search', 'aria-label': 'Search topics', placeholder: 'Search topics', autocomplete: 'off', spellcheck: 'false' });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { q = input.value.trim(); load(); }, 200); });
  const chips = filters ? h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' }, [['', 'All'], ['open', 'Open'], ['resolved', 'Resolved'], ['archived', 'Archived']].map(([v, label]) => h('button', {
    type: 'button', class: 'chip', 'aria-pressed': String(v === filter), text: label,
    onclick: (e) => { filter = v; for (const c of chips.children) c.setAttribute('aria-pressed', String(c === e.currentTarget)); load(); },
  }))) : null;
  const moreBtn = h('button', { type: 'button', class: 'text-btn', text: 'Show more', onclick: async () => {
    const mine = seq;
    moreBtn.disabled = true;
    try {
      const next = await api(threadsPath(name(), q, filter, rows[rows.length - 1]));
      if (mine !== seq) return;
      const at = rows.length;
      rows = rows.concat(next);
      more = next.length === PAGE;
      paint();
      const first = list.children[at] && list.children[at].querySelector('a, button');
      if (first) first.focus();
    } catch (e) { toast(e.message, 'err'); }
    moreBtn.disabled = false;
  } });
  const foot = h('div', { class: 'rows-foot' }, moreBtn);
  const paint = () => {
    foot.hidden = !more;
    moreBtn.disabled = false;
    draw(list, JSON.stringify([rows, filter, q]), () => (rows.length ? rows.map(row) : h('p', { class: 'rows-none', text: q ? 'No topic matches "' + q + '".' : emptyText(filter) })));
  };
  async function load(keep) {
    const mine = ++seq;
    try {
      const fresh = await api(threadsPath(name(), q, filter, null));
      if (mine !== seq) return;
      // A refresh keeps the older pages already shown.
      const ids = new Set(fresh.map((t) => t.threadId));
      const tail = keep && rows && rows.length > PAGE && fresh.length === PAGE ? rows.slice(PAGE).filter((t) => !ids.has(t.threadId)) : [];
      rows = fresh.concat(tail);
      if (!tail.length) more = fresh.length === PAGE;
      paint();
    } catch (e) { if (mine === seq && !rows) { delete list.dataset.sig; list.replaceChildren(failure(e, () => load())); } }
  }
  list.append(skRow(), skRow(), skRow());
  foot.hidden = true;
  const bar = h('div', { class: 'tbar' }, searchable ? h('div', { class: 'side-search' }, h('span', { class: 'i-s' }, icon('search', 's')), input) : null, h('span', { class: 'spacer' }), chips);
  return { nodes: [bar, list, foot], input, refresh: () => load(true) };
}

function chooseConversation(g, done) {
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
    row: (t) => h('button', { type: 'button', class: 'att pick', 'data-k': 't' + t.threadId, 'aria-current': t.threadId === g.threadId ? 'true' : null, onclick: () => (t.threadId === g.threadId ? closeWin() : set(t.threadId)) },
      h('span', { class: 'att-t' }, h('b', { text: t.name || subjectParts(null, t.first).text || '(no subject)' }), h('small', null, plural(t.messages, 'message', 'messages') + ', ', timeEl(t.lastAt))),
      t.threadId === g.threadId ? h('span', { class: 'badge', text: 'Current' }) : null),
  });
  win('Choose the conversation', finder.nodes, finder.input);
  finder.refresh();
}

/* ---------- the table ---------- */
function paintList(host, body, error) {
  if (!loaded) {
    delete body.dataset.sig;
    body.replaceChildren(error ? failure(error, () => groupsPage.refresh()) : skeleton());
    return;
  }
  const gs = state.groups;
  const live = (hd) => ['busy', 'idle', 'online'].includes((peerOf(hd) || {}).presence);
  const sig = JSON.stringify([!!error, gs, gs.map((g) => [g.threadId && titleOf(g.threadId), g.members.map((hd) => [live(hd), nameOf(hd)])])]);
  draw(body, sig, () => {
    if (!gs.length) return h('div', { class: 'panel' }, empty('users', 'No groups yet', 'Make one to message several sessions at once.', { label: 'New group', run: () => newGroup() }));
    const stale = gs.some(oldBroker);
    const cell = (label, cls, ...kids) => h('td', { 'data-l': label, class: cls || null }, kids);
    const rows = gs.map((g) => {
      const row = h('tr', { 'data-go': href(g.name) },
        h('td', null, h('div', { class: 'who' }, groupAv(), h('div', null,
          h('a', { class: 'who-name', href: href(g.name), 'data-k': g.name, title: g.name }, h('span', { class: 'clip', text: g.name })),
          h('small', { text: g.members.length ? g.members.filter(live).length + ' live of ' + g.members.length : 'No members yet' })))),
        cell('Members', 'm-cell', g.members.length
          ? h('button', { type: 'button', class: 'stack-btn', 'data-k': 'm:' + g.name, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: (e) => showList(e.currentTarget, 'Members', g.members.map(personItem)) },
            h('span', { class: 'stack', 'aria-hidden': 'true' }, g.members.slice(0, 4).map((hd) => avatar(hd))),
            g.members.length > 4 ? h('span', { class: 'muted num', 'aria-hidden': 'true', text: '+' + (g.members.length - 4) }) : null,
            h('span', { class: 'sr-only', text: 'Show the ' + plural(g.members.length, 'member', 'members') + ' of ' + g.name }))
          : muted('None')),
        cell('Conversation', 'conv-cell', g.threadId ? h('span', { class: 'clip', title: titleOf(g.threadId), text: titleOf(g.threadId) }) : muted('None yet')),
        cell('Unanswered', 'r', stale ? muted('-') : g.unanswered ? String(g.unanswered) : muted('0')),
        cell('This week', 'r xl', stale ? muted('-') : g.week ? String(g.week) : muted('0')),
        cell('Last message', 'r', stale ? muted('-') : g.lastAt ? timeEl(g.lastAt) : muted('None')));
      row.addEventListener('click', (e) => { if (!e.target.closest('a, button')) go(href(g.name)); });
      return row;
    });
    const th = (text, cls) => h('th', { class: cls || null, scope: 'col', text });
    return [stale ? note(OLD) : null, h('section', { class: 'panel', 'aria-label': 'All groups' }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, th('Group'), th('Members'), th('Conversation'), th('Unanswered', 'r'), th('This week', 'r xl'), th('Last message', 'r'))),
      h('tbody', null, rows)))];
  });
}

let list = null;
let land = false; // the group shown before was deleted here
export const groupsPage = {
  id: 'groups',
  label: 'Groups',
  icon: 'users',
  key: 'r',
  title: () => 'Groups',
  open(host) {
    if (!list) {
      host.classList.add('grp');
      const body = h('div', { class: 'ph-body' });
      host.append(h('div', { class: 'page-in' },
        h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'Teams of sessions. A message to a group reaches everyone in it.' })),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => newGroup() }, icon('plus', 's'), 'New group')),
        body));
      list = { host, body };
    }
    paintList(list.host, list.body);
    if (land) { land = false; list.host.querySelector('.ph .btn-primary').focus(); }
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
  leave() {},
};

/* ---------- one group: the tabs ---------- */
/** The group whose thread was last shown here: after a rename the box must be built again. */
const lentAs = new Map();
function conversationTab(at) {
  const el = h('div', { class: 'conv' });
  // The group's conversation moved while the box held work: the owner says when to follow.
  const said = h('span');
  const line = h('p', { class: 'hint-l moved-l', role: 'status' }, said, h('button', { type: 'button', class: 'lk', text: 'Show it', onclick: () => refresh(true) }));
  function refresh(follow = false) {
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
    draw(el, 'none:' + name, () => empty('message', 'No conversation yet', 'Your first message to @' + name + ' starts it.', { label: 'Start the conversation', run: () => openConversation(at.name) }));
  }
  // The line sits in the shared dock: it must not travel on into Chat.
  return { el, refresh: () => refresh(), leave: () => { line.remove(); returnThread(); } };
}

function topicsTab(at) {
  const name = () => at.name;
  const finder = threadFinder(name, {
    filters: true,
    searchable: !oldBroker(groupOf(at.name)),
    emptyText: (filter) => (filter ? 'No ' + filter + ' topics.' : 'No topics yet. What is sent to @' + at.name + ' shows up here.'),
    row: (t) => {
      const sp = subjectParts(t.name, t.first);
      const link = '#/chat/t' + t.threadId;
      const g = groupOf(at.name);
      return h('div', { class: 'att topic-row' },
        h('a', { class: 'att-t', href: link, 'data-k': 't' + t.threadId },
          h('b', null, sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null, sp.text || '(no subject)'),
          h('small', { text: t.latest && t.latest.firstLine ? nameOf(t.latest.sender) + ': ' + t.latest.firstLine : '' })),
        g && g.threadId === t.threadId ? h('span', { class: 'badge', text: 'Conversation' }) : null,
        t.state === 'resolved' ? h('span', { class: 'badge ok' }, icon('check', 'xs'), 'Resolved') : null,
        t.archived ? h('span', { class: 'badge', text: 'Archived' }) : null,
        h('span', { class: 'hide-s' }, stack(t.participants, 3)),
        h('span', { class: 'muted num', title: plural(t.messages, 'message', 'messages'), text: String(t.messages) }),
        timeEl(t.lastAt, 'muted num'),
        h('a', { class: 'btn btn-outline btn-s', href: link, 'aria-label': 'Open t' + t.threadId, text: 'Open' }));
    },
  });
  const el = h('div', null, oldBroker(groupOf(at.name)) ? note('Search: ' + OLD) : null, h('section', { class: 'panel', 'aria-label': 'Topics' }, finder.nodes));
  return { el, refresh: finder.refresh, leave() {} };
}

const DECISIONS_MAX = 50; // the broker's search limit
function decisionsTab(at) {
  let q = '';
  let seq = 0;
  let timer = 0;
  let hits = null;
  const listEl = h('div', { class: 'rows' }, skRow(), skRow(), skRow());
  const foot = h('p', { class: 'rows-foot muted', hidden: true });
  const input = h('input', { type: 'search', 'aria-label': 'Search decisions', placeholder: 'Search decisions', autocomplete: 'off', spellcheck: 'false' });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { q = input.value.trim(); load(); }, 200); });
  const when = (ts) => h('time', { datetime: new Date(ts).toISOString(), title: new Date(ts).toLocaleString('en'), text: DATE_SHORT.format(ts) });
  const row = (m) => h('div', { class: 'att' + (m.supersededBy ? ' old' : '') },
    avatar(m.sender),
    h('div', { class: 'att-t' },
      h('b', { title: m.firstLine, text: m.firstLine }),
      h('small', null, nameOf(m.sender) + ', ', when(m.createdAt), m.kind === 'pivot' ? ', pivot' : '',
        m.supersededBy ? [', ', h('button', { type: 'button', class: 'lk', 'data-k': 'r' + m.id, onclick: () => openMessage(m.supersededBy), text: 'replaced by m' + m.supersededBy })] : null)),
    h('a', { class: 'btn btn-outline btn-s', href: '#/chat/t' + m.threadId + '/m' + m.id, 'data-k': 'm' + m.id, 'aria-label': 'Open m' + m.id, text: 'Open' }));
  const paint = () => {
    foot.hidden = hits.length < DECISIONS_MAX;
    foot.textContent = 'The ' + DECISIONS_MAX + (q ? ' best matches.' : ' newest. Search to find an older one.');
    draw(listEl, JSON.stringify([q, hits]), () => (hits.length ? hits.map(row) : h('p', { class: 'rows-none', text: q ? 'No decision matches "' + q + '".' : 'No decisions yet. A message of kind decision or pivot shows up here.' })));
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
    : h('section', { class: 'panel', 'aria-label': 'Decisions' }, h('div', { class: 'tbar' }, h('div', { class: 'side-search' }, h('span', { class: 'i-s' }, icon('search', 's')), input)), listEl, foot);
  return { el, refresh: stale ? () => {} : load, leave() {} };
}

export const STATE_WORD = { busy: 'Working', idle: 'Idle', online: 'Online', offline: 'Offline', 'presumed-offline': 'Offline' };
export const CAP = 200; // waiting messages at which the broker refuses more
export function meter(p) {
  const open = p.unanswered ?? p.unread ?? 0;
  if ((p.backlog || 0) < 100) return open ? h('span', { class: 'num', text: String(open) }) : muted('0');
  return h('span', { class: 'meter hot', title: p.backlog + ' of ' + CAP + ' messages waiting' },
    h('i', { 'aria-hidden': 'true' }, h('b', { style: { width: Math.min(100, (p.backlog / CAP) * 100) + '%' } })),
    h('span', { class: 'num', text: String(p.backlog) }), h('span', { class: 'sr-only', text: ' of ' + CAP + ' messages waiting' }));
}

function membersTab(at) {
  const err = h('p', { class: 'err', role: 'alert' });
  const picker = makePicker({ label: 'Add a session', placeholder: 'Add a session by name', exclude: () => (groupOf(at.name) || { members: [] }).members, onError: (m) => { err.textContent = m; },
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
  const body = h('div');
  const paint = () => {
    const name = at.name;
    const g = groupOf(name);
    if (!g) return;
    const peers = g.members.map((hd) => Object.assign({ handle: hd, presence: 'offline' }, peerOf(hd)));
    const sig = JSON.stringify([name, peers.map((p) => [p.handle, p.display, p.presence, peerSince(p) && Math.round(peerSince(p) / 60000), p.client, p.machine, p.unanswered, p.backlog, p.archived, (g.archived || []).includes(p.handle)])]);
    draw(body, sig, () => {
      if (!peers.length) return h('p', { class: 'rows-none', text: 'No members yet.' });
      const th = (text, cls) => h('th', { class: cls || null, scope: 'col', text });
      const rows = peers.map((p, i) => {
        const since = peerSince(p);
        const archived = p.archived || (g.archived || []).includes(p.handle);
        return h('tr', null,
          h('td', null, h('div', { class: 'who' }, avatar(p.handle, '', p.presence), h('div', null,
            h('a', { class: 'who-name', 'data-k': 'p:' + p.handle, href: '#/session/' + p.handle, title: nameOf(p.handle) }, h('span', { class: 'clip', text: nameOf(p.handle) })),
            h('small', null, h('span', { class: 'clip', title: p.display ? p.handle : null, text: p.display ? p.handle : clientName(p.client) || 'Unknown client' }), archived ? [' ', h('span', { class: 'badge', text: 'Archived' })] : null)))),
          h('td', { 'data-l': 'State' }, h('span', { class: 'pres' }, h('i', { class: 'dotp ' + p.presence }), STATE_WORD[p.presence] || p.presence, since != null ? timeEl(since, 'muted num', true) : null)),
          h('td', { 'data-l': 'Machine' }, p.machine ? cut(p.machine.replace(/\.(lan|local)$/i, '')) : muted('Unknown')),
          h('td', { 'data-l': 'Unanswered', class: 'r' }, meter(p)),
          h('td', { class: 'r' }, h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'x:' + p.handle, 'aria-label': 'Remove ' + nameOf(p.handle) + ' from ' + name, text: 'Remove',
            onclick: once(() => change('remove', p.handle, 'Removed ' + nameOf(p.handle), () => {
              const left = body.querySelectorAll('[data-k^="x:"]');
              if (left.length) left[Math.min(i, left.length - 1)].focus(); else picker.input.focus();
            })) })));
      });
      return h('table', { class: 'tbl' }, h('thead', null, h('tr', null, th('Session'), th('State'), th('Machine'), th('Unanswered', 'r'), h('th', { scope: 'col' }, h('span', { class: 'sr-only', text: 'Actions' })))), h('tbody', null, rows));
    });
  };
  const stale = state.peers.length && state.peers[0].archived === undefined;
  const el = h('div', null, stale ? note('Archived and waiting counts: ' + OLD) : null,
    h('section', { class: 'panel', 'aria-label': 'Members' }, h('div', { class: 'tbar add' }, h('div', { class: 'field' }, picker.el, err)), body));
  return { el, refresh: paint, leave() {} };
}

function settingsTab(at) {
  let was = at.name; // the name the tab last showed
  const g0 = groupOf(was);
  const stale = oldBroker(g0);
  const nameIn = h('input', { type: 'text', id: 'gs-name', 'aria-label': 'Group name', 'aria-describedby': 'gs-err', maxlength: '33', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', disabled: stale });
  nameIn.value = was;
  const hint = h('p', { class: 'muted' });
  const uses = h('span', { class: 'set-d' });
  const sayUses = () => { uses.textContent = 'Members use @' + at.name + '. Renaming updates past messages too.'; };
  sayUses();
  const err = h('p', { class: 'err', id: 'gs-err', role: 'alert' });
  const save = h('button', { type: 'button', class: 'btn btn-outline btn-s', disabled: true, text: 'Rename' });
  const rename = once(async () => {
    if (save.disabled) return;
    const to = clean(nameIn.value);
    const from = at.name;
    save.disabled = true;
    at.renaming = true;
    try {
      await groupCall('rename', from, null, { to });
      toast('Renamed to @' + to);
      if (here(nameIn)) { announce('The group is now ' + to); go(href(to, 'settings'), { replace: true }); }
    } catch (e) {
      if (!here(nameIn)) { toast('Could not rename @' + from + ': ' + e.message, 'err'); return; }
      err.textContent = e.message; nameIn.setAttribute('aria-invalid', 'true'); nameIn.focus(); save.disabled = false;
    } finally { at.renaming = false; }
  });
  nameIn.addEventListener('input', () => {
    const to = clean(nameIn.value);
    err.textContent = ''; nameIn.removeAttribute('aria-invalid'); save.disabled = !to || to === at.name;
    hint.textContent = to === at.name ? '' : twin(to, true);
  });
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rename(); } });
  save.addEventListener('click', rename);
  const current = h('span', { class: 'set-d' });
  const choose = h('button', { type: 'button', class: 'btn btn-outline btn-s', disabled: stale, 'aria-haspopup': 'dialog', text: 'Choose another', onclick: () => chooseConversation(groupOf(at.name), () => paint()) });
  const fresh = h('button', { type: 'button', class: 'btn btn-outline btn-s', disabled: true, text: 'Start a new one', onclick: once(async () => {
    const name = at.name;
    try {
      await groupCall('conversation', name, null, { threadId: null });
      toast('The next message to @' + name + ' starts a new conversation');
      if (!here(fresh)) return;
      paint();
      choose.focus();
    } catch (e) { toast('Could not start a new conversation for @' + name + ': ' + e.message, 'err'); }
  }) });
  const del = h('button', { type: 'button', class: 'btn btn-ghost btn-s btn-danger-t', onclick: once(async () => {
    const clicked = at.name;
    const born = at.born;
    let name = clicked;
    try {
      const sure = await confirmFresh(async () => {
        await loadGroups();
        const g = follow(state.groups, 'name', clicked, born);
        name = g ? g.name : clicked;
        const title = 'Delete group \u201c' + name + '\u201d?';
        const confirmLabel = 'Delete group';
        if (!g) return { id: 0, title, confirmLabel, text: 'There is no group called ' + name + ' any more.', off: true };
        return { id: g.createdAt, title, confirmLabel, text: (g.createdAt === born ? '' : 'This is another group under the same name, made since. ')
          + 'The group goes away. ' + (g.members.length ? 'Its ' + plural(g.members.length, 'member stays', 'members stay') + ' and nothing' : 'Nothing') + ' already sent changes.' };
      });
      if (!sure) return;
      await groupCall('delete', name);
      toast('Deleted group ' + name);
      if (one !== at || host.hidden) return;
      one = null;
      land = true;
      go('#/groups', { replace: true });
    } catch (e) { toast('Could not delete @' + name + ': ' + e.message, 'err'); }
  }) }, icon('trash', 's'), 'Delete group');
  async function paint() {
    const name = at.name;
    const g = groupOf(name);
    if (!g) return;
    if (name !== was) {
      // Renamed elsewhere: a name being typed stays as typed.
      if (nameIn.value === was) nameIn.value = name;
      was = name;
      save.disabled = !clean(nameIn.value) || clean(nameIn.value) === name;
      sayUses();
    }
    fresh.disabled = stale || !g.threadId;
    if (!g.threadId) { current.textContent = 'None. The next message to @' + name + ' starts one.'; return; }
    const t = await threadOf(g.threadId).catch(() => null);
    current.textContent = titleOf(g.threadId) + (t ? ', ' + plural(t.messages, 'message', 'messages') : '');
  }
  const section = (title, ...rows) => h('section', { class: 'set-sec', 'aria-label': title }, h('h3', { text: title }), h('div', { class: 'set-card' }, rows));
  const el = h('div', { class: 'gset' }, stale ? note('Renaming and the conversation: ' + OLD) : null,
    section('Group',
      h('div', { class: 'set-row full' }, h('div', { class: 'set-t' }, h('label', { class: 'set-l', for: 'gs-name', text: 'Name' }), uses),
        h('div', { class: 'field' }, h('div', { class: 'inline-new' }, nameIn, save), err, hint)),
      h('div', { class: 'set-row' }, h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: 'Current conversation' }), current), h('div', { class: 'set-ctl' }, choose, fresh))),
    section('Delete', h('div', { class: 'set-row' }, h('div', { class: 'set-t' }, h('span', { class: 'set-l', text: 'Delete this group' }), h('span', { class: 'set-d', text: 'Its members and every message stay.' })), del)));
  return { el, refresh: paint, leave() {} };
}

const MAKE = { conversation: conversationTab, topics: topicsTab, decisions: decisionsTab, members: membersTab, settings: settingsTab };

/* ---------- one group: the page ---------- */
let one = null; // what the page shows: { name, tab, born, view }
let host = null;
let nodes = null;

function build() {
  host.classList.add('grp');
  const title = h('h2', { tabindex: '-1' });
  const meta = h('p', { class: 'num' });
  const msg = h('button', { type: 'button', class: 'btn btn-outline btn-s', onclick: () => openComposer({ to: ['@' + one.name] }) }, icon('send', 's'), 'Message group');
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Group' });
  const edges = () => {
    tabs.classList.toggle('more-l', tabs.scrollLeft > 1);
    tabs.classList.toggle('more-r', tabs.scrollLeft < tabs.scrollWidth - tabs.clientWidth - 1);
  };
  tabs.addEventListener('scroll', edges, { passive: true });
  new ResizeObserver(edges).observe(tabs);
  tabs.addEventListener('keydown', (e) => {
    const all = [...tabs.children];
    const i = all.indexOf(e.target);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (i < 0 || next === undefined) return;
    e.preventDefault();
    const to = all[(next + all.length) % all.length];
    go(to.getAttribute('href'), { replace: true });
    // The tabs are built again for the new address: focus the one that is there now.
    tabs.querySelector('[data-k="' + to.dataset.k + '"]').focus();
  });
  tabs.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); e.target.click(); } });
  const head = h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, title, meta), msg);
  const panel = h('div', { class: 'tab-panel', role: 'tabpanel', id: 'group-tab' });
  const body = h('div', { class: 'ph-body' });
  host.append(h('div', { class: 'page-in' }, head, tabs, panel, body));
  nodes = { title, meta, head, tabs, panel, body };
}

function leaveView() {
  if (one && one.view) { one.view.leave(); one.view = null; }
}

/** Header, tabs and the shown tab. Called when the address changes and on every refresh. */
function paintGroup(error) {
  // Renamed elsewhere: the same group, told by when it was made, under its new name.
  const g = loaded ? follow(state.groups, 'name', one.name, one.born) : null;
  if (g && g.name !== one.name) {
    if (!one.renaming) toast('@' + one.name + ' is now @' + g.name, 'info');
    one.name = g.name;
    history.replaceState(history.state, '', href(g.name, one.tab));
  }
  if (!g) {
    leaveView();
    host.classList.remove('fill');
    nodes.head.hidden = nodes.tabs.hidden = nodes.panel.hidden = true;
    nodes.body.hidden = false;
    delete nodes.body.dataset.sig;
    nodes.body.replaceChildren(!loaded ? (error ? failure(error, () => groupPage.refresh()) : skeleton())
      : h('div', { class: 'empty fade-in' }, h('p', { class: 'empty-t', text: 'There is no group called ' + one.name + '.' }), h('a', { class: 'lk', href: '#/groups', text: 'All groups' })));
    return;
  }
  one.born = g.createdAt;
  nodes.head.hidden = nodes.tabs.hidden = nodes.panel.hidden = false;
  nodes.body.hidden = true;
  nodes.title.textContent = g.name;
  if (atName === g.name) { atName = null; nodes.title.focus({ preventScroll: true }); }
  nodes.meta.textContent = [plural(g.members.length, 'member', 'members'),
    ...(oldBroker(g) ? [] : [plural(g.week, 'message', 'messages') + ' this week', g.unanswered + ' unanswered']),
    'created ' + DATE_SHORT.format(g.createdAt)].join(' \u00b7 ');
  draw(nodes.tabs, one.tab + ':' + one.name + ':' + g.members.length, () => TABS.map(([id, label]) => h('a', {
    href: href(one.name, id), role: 'tab', 'data-k': id, 'aria-selected': String(id === one.tab), 'aria-controls': 'group-tab', tabindex: id === one.tab ? '0' : '-1',
  }, label, id === 'members' ? h('span', { class: 'num', text: ' ' + g.members.length }) : null)));
  const on = nodes.tabs.querySelector('[aria-selected="true"]');
  if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  nodes.tabs.dispatchEvent(new Event('scroll'));
  host.classList.toggle('fill', one.tab === 'conversation');
  if (!one.view) {
    one.view = MAKE[one.tab](one);
    nodes.panel.setAttribute('aria-label', TABS.find((t) => t[0] === one.tab)[1]);
    nodes.panel.replaceChildren(one.view.el);
  }
  one.view.refresh();
}

export const groupPage = {
  id: 'group',
  parent: 'groups',
  title: () => h('a', { class: 'up', href: '#/groups', text: 'Groups' }),
  open(node, args) {
    const name = args[0];
    if (!name) { go('#/groups', { replace: true }); return null; }
    if (!host) { host = node; build(); }
    const tab = TABS.some((t) => t[0] === args[1]) ? args[1] : 'conversation';
    if (!one || one.name !== name || one.tab !== tab) {
      leaveView();
      // The same group on another tab keeps what tells it apart after a rename.
      one = { name, tab, born: one && one.name === name ? one.born : 0, view: null };
      host.scrollTop = 0;
    }
    // What is known shows at once; the broker's answer follows.
    if (!loaded || groupOf(name)) paintGroup(null);
    return groupPage.refresh();
  },
  async refresh() {
    if (!one) return;
    const mine = one;
    const error = await load(host);
    if (mine === one && !host.hidden) paintGroup(error);
  },
  leave() {
    leaveView();
  },
};
