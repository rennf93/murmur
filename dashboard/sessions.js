/* Sessions: the table of every agent on the bus, one page per session, and what an owner can do to them. */
import { h, icon, skRow } from './dom.js';
import { state } from './state.js';
import { DATE_SHORT, clientName, machineOf, nameOf, peerOf, peerSince, plural, presenceLine, subjectParts, timeEl } from './format.js';
import { api } from './api.js';
import { announce, confirmFresh, copyText, here, once, openMenu, toast } from './windows.js';
import { go } from './nav.js';
import { avatar } from './people.js';
import { groupCall, loadGroups, loadStatus } from './store.js';
import { setPerson } from './threads.js';
import { openComposer } from './compose.js';
import { CAP, OLD, STATE_WORD, cut, draw, failure, follow, load, loaded, meter, muted, newGroup, skeleton, twin } from './groups.js';

const WARN = 150; // waiting messages from which the page says what happens at the cap
const WEEK = 7 * 24 * 3600 * 1000;
const sessions = () => state.peers.filter((p) => !p.isOwner);
const live = (p) => p.presence === 'busy' || p.presence === 'idle' || p.presence === 'online';
/** A broker of 0.6.0 sends no archive, no waiting counts and takes no changes to sessions. */
const oldBroker = () => sessions().length > 0 && sessions()[0].archived === undefined;
const link = (handle) => '#/session/' + handle;
const groupsOf = (handle) => state.groups.filter((g) => g.members.includes(handle));
const baseName = (path) => (path ? path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '');
const words = (list) => (list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]);
const post = (body) => api('/api/peer', { method: 'POST', body });
/** After a window closed or a row went away, focus never stays on the page's body. */
const landOn = (node) => { if (node && (!document.activeElement || document.activeElement === document.body || !document.activeElement.offsetParent)) node.focus({ preventScroll: true }); };

/* ---------- what an owner does to sessions ---------- */
let repaint = () => {};
async function changed() {
  try { await loadStatus(); } catch (_) { /* the next refresh says the broker is away */ }
  await repaint();
}

/** Marks the waiting messages handled. Asks first, with the numbers: there is no way back. */
export async function clearWaiting(handles) {
  const waiting = () => handles.map(peerOf).filter((p) => p && p.unread > 0);
  if (!waiting().length) { toast('Nothing is waiting for ' + (handles.length === 1 ? nameOf(handles[0]) : 'them'), 'info'); return; }
  let full = [];
  try {
    const sure = await confirmFresh(async () => {
      await loadStatus();
      full = waiting();
      const confirmLabel = 'Clear messages';
      if (!full.length) return { id: '', confirmLabel, off: true, title: 'Clear waiting messages?', text: 'Nothing is waiting any more.' };
      const n = full.reduce((sum, p) => sum + p.unread, 0);
      const one = full.length === 1;
      const who = one ? nameOf(full[0].handle) : plural(full.length, 'session', 'sessions');
      return {
        id: full.map((p) => p.handle + ':' + p.createdAt).join(),
        title: 'Clear ' + plural(n, 'waiting message', 'waiting messages') + ' for ' + who + '?',
        text: (one ? '' : words(full.map((p) => nameOf(p.handle) + ' (' + p.unread + ')')) + '. ')
          + 'They are marked handled, so ' + (one ? who + ' will not receive them' : 'these sessions will not receive them')
          + '. The messages stay in their threads and other recipients still get them. This cannot be undone.',
        confirmLabel,
      };
    });
    if (!sure) return;
    const res = await post({ action: 'clear', handles: full.map((p) => p.handle) });
    toast('Cleared ' + plural(res.cleared, 'message', 'messages'));
    await changed();
  } catch (e) { toast('Could not clear: ' + e.message, 'err'); }
}

/** True when something was done: what was selected has then been used. */
export async function archive(handles, on = true) {
  try {
    const res = await post({ action: on ? 'archive' : 'unarchive', handles });
    const done = res.handles;
    const running = on ? handles.filter((x) => !done.includes(x) && peerOf(x) && live(peerOf(x))) : [];
    const left = running.length ? ' ' + words(running.map(nameOf)) + (running.length === 1 ? ' is' : ' are') + ' running and stayed.' : '';
    if (done.length) {
      const msg = (on ? 'Archived ' : 'Unarchived ') + (done.length === 1 ? nameOf(done[0]) : plural(done.length, 'session', 'sessions')) + '.' + left;
      toast(msg, null, on ? { label: 'Undo', run: () => archive(done, false) } : null);
    } else toast(left.trim() || 'Nothing changed', 'info');
    await changed();
    return done.length > 0;
  } catch (e) { toast('Could not ' + (on ? 'archive' : 'unarchive') + ': ' + e.message, 'err'); return false; }
}

export function addToGroup(anchor, handles) {
  const open = state.groups.filter((g) => !handles.every((x) => g.members.includes(x)));
  openMenu(anchor, [...open.map((g) => ({ label: g.name, icon: 'users', run: async () => {
    try {
      await groupCall('add', g.name, handles);
      toast('Added ' + (handles.length === 1 ? nameOf(handles[0]) : plural(handles.length, 'session', 'sessions')) + ' to ' + g.name);
      repaint();
    } catch (e) { toast(e.message, 'err'); }
  } })), open.length ? { sep: true } : null, { label: 'New group', icon: 'plus', run: () => newGroup(handles) }].filter(Boolean), { label: 'Add to group' });
}

/* ---------- the table ---------- */
const view = { q: '', show: 'all', machine: null, group: null, picked: new Set(), last: null };
let opened = null; // the session last opened from the table: its avatar travels
let table = null;

const SHOWS = [['all', 'All', (p) => !p.archived], ['live', 'Live', live], ['offline', 'Offline', (p) => !live(p) && !p.archived], ['archived', 'Archived', (p) => !!p.archived]];
const ORDER = { busy: 0, idle: 1, online: 2 };
const rank = (p) => (p.archived ? 4 : ORDER[p.presence] ?? 3);
function shown() {
  const q = view.q.trim().toLowerCase();
  const inShow = SHOWS.find((s) => s[0] === view.show)[2];
  const members = view.group ? (state.groups.find((g) => g.name === view.group) || { members: [] }).members : null;
  return sessions().filter((p) => inShow(p) && (!q || [p.handle, p.display, p.cwd, p.machine].join(' ').toLowerCase().includes(q))
    && (!view.machine || machineOf(p.machine || 'Unknown') === view.machine) && (!members || members.includes(p.handle)))
    .sort((a, b) => rank(a) - rank(b) || (a.lastActivityAgeMs ?? Infinity) - (b.lastActivityAgeMs ?? Infinity) || a.handle.localeCompare(b.handle));
}
const stateCell = (p) => {
  const since = peerSince(p);
  return h('span', { class: 'pres' }, h('i', { class: 'dotp ' + p.presence }), STATE_WORD[p.presence] || p.presence, since != null ? timeEl(since, 'muted num', true) : null,
    p.archived ? h('span', { class: 'badge', text: 'Archived' }) : null);
};

function rowMenu(anchor, p) {
  openMenu(anchor, [
    { label: 'Message', icon: 'message', run: () => openComposer({ to: [p.handle] }) },
    { label: 'Rename', icon: 'pencil', disabled: oldBroker(), run: () => { opened = p.handle; go(link(p.handle) + '/rename'); } },
    { label: 'Add to group', icon: 'userplus', run: () => addToGroup(anchor, [p.handle]) },
    { label: 'Clear waiting messages', icon: 'check2', disabled: !(p.unread > 0), run: () => clearWaiting([p.handle]) },
    p.archived ? { label: 'Unarchive', icon: 'archive', run: async () => { if (await archive([p.handle], false)) landOn(table.search); } }
      : { label: 'Archive', icon: 'archive', disabled: oldBroker() || live(p), sub: live(p) ? 'Only while offline' : null, run: async () => { if (await archive([p.handle])) landOn(table.search); } },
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
  const btn = (k, ic, text, label, run) => h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': k, 'aria-label': label, onclick: (e) => run(e.currentTarget) }, icon(ic, 's'), h('span', { text }));
  draw(table.bulk, JSON.stringify([picked, hidden, archived, oldBroker()]), () => [
    h('span', { class: 'bulk-n num', text: plural(picked.length, 'selected', 'selected') + (hidden ? ', ' + hidden + ' hidden' : '') }), h('span', { class: 'spacer' }),
    btn('add', 'userplus', 'Group', 'Add to group', (a) => addToGroup(a, picked)),
    oldBroker() ? null : btn('clear', 'check2', 'Clear', 'Clear waiting messages', () => clearWaiting(picked)),
    oldBroker() ? null : btn('arch', 'archive', archived ? 'Unarchive' : 'Archive', archived ? 'Unarchive' : 'Archive', once(async () => {
      if (!(await archive(picked, !archived))) return;
      view.picked.clear();
      paintTable();
      landOn(table.search);
    })),
    h('button', { type: 'button', class: 'icon-btn sm', 'data-k': 'none', 'aria-label': 'Clear selection', onclick: () => { view.picked.clear(); paintTable(); landOn(table.search); } }, icon('x', 's')),
  ]);
}

function filterMenu(anchor, label, key, values) {
  openMenu(anchor, [{ label: 'Any ' + label, checked: !view[key], run: () => { view[key] = null; paintTable(); } },
    ...values.map((v) => ({ label: v, checked: view[key] === v, run: () => { view[key] = v; paintTable(); } }))], { label });
}

function paintTable(error) {
  if (!table) return;
  if (!loaded) {
    delete table.body.dataset.sig;
    table.body.replaceChildren(error ? failure(error, () => sessionsPage.refresh()) : h('div', null, skRow(), skRow(), skRow()));
    return;
  }
  const all = sessions();
  const list = shown();
  for (const x of view.picked) if (!all.some((p) => p.handle === x)) view.picked.delete(x);
  draw(table.chips, JSON.stringify([view.show, SHOWS.map((s) => all.filter(s[2]).length)]), () => SHOWS.map(([id, label, is]) => h('button', {
    type: 'button', class: 'chip', 'data-k': id, 'aria-pressed': String(view.show === id), onclick: () => { go(id === 'archived' ? '#/sessions/archived' : '#/sessions', { replace: true }); view.show = id; paintTable(); },
  }, label + ' ', h('span', { class: 'num', text: String(all.filter(is).length) }))));
  table.machine.firstChild.textContent = view.machine || 'Machine';
  table.group.firstChild.textContent = view.group || 'Group';
  table.old.hidden = !oldBroker();
  const sig = JSON.stringify([view.show, list.map((p) => [p.handle, p.display, p.presence, p.client, p.machine, p.cwd, p.unanswered ?? p.unread, p.unread, p.backlog, p.archived, view.picked.has(p.handle), groupsOf(p.handle).map((g) => g.name)])]);
  draw(table.body, sig, () => {
    if (!list.length) return h('p', { class: 'rows-none', text: !all.length ? 'No sessions yet. An agent shows up here once it connects.' : view.q ? 'No session matches "' + view.q.trim() + '".' : 'No ' + (view.show === 'all' ? '' : view.show + ' ') + 'sessions.' });
    const th = (text, cls) => h('th', { class: cls || null, scope: 'col' }, text);
    const cell = (label, cls, ...kids) => h('td', { 'data-l': label, class: cls || null }, kids);
    const allOn = list.every((p) => view.picked.has(p.handle));
    const rows = list.map((p) => {
      const gs = groupsOf(p.handle).map((g) => g.name);
      const av = avatar(p.handle, '', p.presence);
      if (p.handle === opened) av.classList.add('hero');
      const travel = () => { for (const x of table.body.querySelectorAll('.hero')) x.classList.remove('hero'); av.classList.add('hero'); opened = p.handle; };
      const row = h('tr', { class: view.picked.has(p.handle) ? 'on' : null },
        h('td', { class: 'pick-cell' }, h('input', { type: 'checkbox', class: 'cb', 'data-k': 'c:' + p.handle, 'aria-label': 'Select ' + nameOf(p.handle), checked: view.picked.has(p.handle), onclick: (e) => pick(p.handle, e.shiftKey) })),
        h('td', { class: 'who-cell' }, h('div', { class: 'who' }, av, h('div', null,
          h('a', { class: 'who-name', href: link(p.handle), 'data-k': p.handle, onclick: travel, title: nameOf(p.handle) }, h('span', { class: 'clip', text: nameOf(p.handle) })),
          h('small', { class: 'clip', title: p.display ? p.handle : null, text: p.display ? p.handle : clientName(p.client) || 'Unknown client' })))),
        cell('State', 's-cell', stateCell(p)),
        cell('Machine', null, p.machine ? cut(machineOf(p.machine)) : muted('Unknown')),
        cell('Folder', 'xl', p.cwd ? cut(baseName(p.cwd), p.cwd) : muted('Unknown')),
        cell('Groups', null, gs.length ? [h('a', { class: 'badge', href: '#/group/' + gs[0], title: gs[0] }, cut(gs[0])),
          gs.length > 1 ? h('button', { type: 'button', class: 'badge num', 'data-k': 'g:' + p.handle, 'aria-label': (gs.length - 1) + ' more, show all groups', text: '+' + (gs.length - 1), onclick: (e) => openMenu(e.currentTarget, gs.map((g) => ({ label: g, icon: 'users', run: () => go('#/group/' + g) })), { label: 'Groups' }) }) : null] : muted('None')),
        cell('Unanswered', 'r', meter(p)),
        h('td', { class: 'r act-cell' }, h('button', { type: 'button', class: 'icon-btn sm', 'data-k': 'm:' + p.handle, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Actions for ' + nameOf(p.handle), onclick: (e) => rowMenu(e.currentTarget, p) }, icon('dots', 's'))));
      row.addEventListener('click', (e) => { if (!e.target.closest('a, button, input')) { travel(); go(link(p.handle)); } });
      row.dataset.go = link(p.handle);
      return row;
    });
    return h('table', { class: 'tbl' }, h('thead', null, h('tr', null,
      th(h('input', { type: 'checkbox', class: 'cb', 'data-k': 'all', 'aria-label': 'Select all shown', checked: allOn, onclick: () => { for (const p of list) if (allOn) view.picked.delete(p.handle); else view.picked.add(p.handle); paintTable(); } }), 'pick-cell'),
      th('Session'), th('State'), th('Machine'), th('Folder', 'xl'), th('Groups'), th('Unanswered', 'r'), th(h('span', { class: 'sr-only', text: 'Actions' })))), h('tbody', null, rows));
  });
  bulkBar(list);
}

function buildTable(host) {
  host.classList.add('grp', 'ses');
  const search = h('input', { type: 'search', 'aria-label': 'Search sessions by name, folder or machine', placeholder: 'Name, folder or machine', autocomplete: 'off', spellcheck: 'false' });
  search.addEventListener('input', () => { view.q = search.value; paintTable(); });
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' });
  const menuBtn = (label, key, values) => h('button', { type: 'button', class: 'chip', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => filterMenu(e.currentTarget, label, key, values()) }, h('span'), icon('down', 'xs'));
  const machine = menuBtn('machine', 'machine', () => [...new Set(sessions().map((p) => machineOf(p.machine || 'Unknown')))].sort());
  const group = menuBtn('group', 'group', () => state.groups.map((g) => g.name));
  const body = h('div');
  const bulk = h('div', { class: 'bulk', role: 'region', 'aria-label': 'Bulk actions', hidden: true });
  const old = h('p', { class: 'note-l', hidden: true, text: 'Archive, clear and rename: ' + OLD });
  host.append(h('div', { class: 'page-in' },
    h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'Every agent on the bus, on every machine.' }))), old,
    h('section', { class: 'panel', 'aria-label': 'All sessions' }, h('div', { class: 'tbar' }, h('div', { class: 'side-search' }, h('span', { class: 'i-s' }, icon('search', 's')), search), chips, h('span', { class: 'spacer' }), h('div', { class: 'chips' }, machine, group)), body),
    bulk));
  table = { host, search, chips, machine, group, body, bulk, old };
}

export const sessionsPage = {
  id: 'sessions',
  label: 'Sessions',
  icon: 'screen',
  key: 's',
  title: () => 'Sessions',
  open(host, args) {
    if (!table) buildTable(host);
    view.show = args[0] === 'archived' ? 'archived' : view.show === 'archived' ? 'all' : view.show;
    repaint = paintTable;
    paintTable();
    return sessionsPage.refresh();
  },
  async refresh() {
    if (!table) return;
    const error = await load(table.host);
    paintTable(error);
  },
  leave() {},
};

/* ---------- one session ---------- */
let one = null; // what the page shows: { name, born, waiting, threads, more, editing }
let host = null;
let nodes = null;

const panel = (title) => {
  const count = h('span', { class: 'muted num' });
  const act = h('span', { class: 'panel-act' });
  const body = h('div');
  return { el: h('section', { class: 'panel', 'aria-label': title }, h('div', { class: 'panel-h' }, h('h3', { text: title }), count, h('span', { class: 'spacer' }), act), body), count, act, body };
};

async function rename(to, say, field) {
  const at = one;
  const from = at.name;
  const target = sessions().find((p) => p.handle === to);
  const merge = !!target && !live(target);
  try {
    if (merge) {
      const sure = await confirmFresh(async () => {
        await Promise.all([loadStatus(), loadGroups()]);
        const mine = peerOf(from);
        const other = sessions().find((p) => p.handle === to);
        const title = 'Merge ' + from + ' into ' + to + '?';
        const confirmLabel = 'Merge with ' + to;
        const no = (text) => ({ id: '', title, confirmLabel, text, off: true });
        if (!mine) return no('There is no session called ' + from + ' any more.');
        if (!other) return no('There is no session called ' + to + ' any more. Save again to rename.');
        if (live(other)) return no(to + ' is running now: pick another name.');
        return {
          id: mine.createdAt + ':' + other.createdAt,
          title,
          confirmLabel,
          text: from + ' takes the name ' + to + '. Its ' + plural(mine.unread || 0, 'waiting message', 'waiting messages') + ' and ' + plural(groupsOf(from).length, 'group', 'groups')
            + ' move to ' + to + ', which has ' + (other.unread || 0) + ' waiting, and the two become one session. Messages they sent each other stop waiting.'
            + (other.archived ? ' ' + to + ' is archived: the merge brings it back.' : '') + ' This cannot be undone.',
        };
      });
      if (!sure) return;
    }
    at.renaming = true;
    const res = await post(merge ? { action: 'merge', handle: from, into: to } : { action: 'rename', handle: from, to });
    await loadStatus();
    toast(merge ? 'Merged ' + from + ' into ' + res.handle : 'Renamed ' + from + ' to ' + res.handle);
    if (at !== one || !here(field)) return;
    announce('This session is now ' + res.handle);
    at.editing = null;
    go(link(res.handle), { replace: true });
    nodes.rename.focus();
  } catch (e) {
    if (at === one && here(field)) say(e.message);
    else toast('Could not ' + (merge ? 'merge ' : 'rename ') + from + ': ' + e.message, 'err');
  } finally { at.renaming = false; }
}

function editName() {
  one.editing = 'name';
  const input = h('input', { type: 'text', 'aria-label': 'New name', 'aria-describedby': 'sn-err', maxlength: '48', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  input.value = one.name;
  const err = h('p', { class: 'err', id: 'sn-err', role: 'alert' });
  const hint = h('p', { class: 'muted' });
  const save = h('button', { type: 'button', class: 'btn btn-primary btn-s', text: 'Save' });
  const done = () => { one.editing = null; nodes.name.hidden = false; nodes.form.hidden = true; nodes.form.replaceChildren(); nodes.rename.focus(); };
  const submit = once(async () => {
    const to = input.value.trim();
    if (!to || to === one.name) { done(); return; }
    await rename(to, (m) => { err.textContent = m; input.setAttribute('aria-invalid', 'true'); input.focus(); }, input);
  });
  input.addEventListener('input', () => {
    const typed = input.value.trim();
    err.textContent = ''; input.removeAttribute('aria-invalid');
    const t = sessions().find((p) => p.handle === typed && p.handle !== one.name);
    hint.textContent = !t ? (typed === one.name ? '' : twin(typed, false)) : live(t) ? t.handle + ' is a running session: pick another name.' : t.handle + ' is an offline session: saving offers to merge the two.';
    save.textContent = t && !live(t) ? 'Merge with it' : 'Save';
    save.disabled = !!t && live(t);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (!save.disabled) submit(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); }
  });
  save.addEventListener('click', submit);
  nodes.name.hidden = true;
  nodes.form.hidden = false;
  nodes.form.replaceChildren(h('div', { class: 'inline-new' }, input, save, h('button', { type: 'button', class: 'btn btn-ghost btn-s', onclick: done, text: 'Cancel' })), hint, err);
  input.focus();
  input.select();
}

function editRole(p) {
  one.editing = 'role';
  const input = h('input', { type: 'text', 'aria-label': 'Role', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: 'What it does' });
  input.value = p.role || '';
  const done = () => { one.editing = null; delete nodes.details.body.dataset.sig; paintSession(); const b = nodes.details.body.querySelector('[data-k="role"]'); if (b) b.focus(); };
  const save = once(async () => {
    const at = one;
    const name = at.name;
    try {
      await post({ action: 'role', handle: name, role: input.value });
      await loadStatus();
      toast('Role of ' + name + ' saved');
      if (at === one && here(input)) done();
    } catch (e) { toast('Could not save the role of ' + name + ': ' + e.message, 'err'); }
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } });
  nodes.details.body.querySelector('[data-role]').replaceChildren(h('div', { class: 'inline-new' }, input,
    h('button', { type: 'button', class: 'btn btn-primary btn-s', onclick: save, text: 'Save' }), h('button', { type: 'button', class: 'btn btn-ghost btn-s', onclick: done, text: 'Cancel' })));
  input.focus();
}

function paintWaiting(p) {
  const { waiting } = one;
  const count = p.unanswered ?? p.unread ?? 0;
  nodes.waiting.count.textContent = String(count);
  draw(nodes.waiting.act, String(p.unread > 0), () => (p.unread > 0 ? h('button', { type: 'button', class: 'lk', 'data-k': 'clear', onclick: async () => { await clearWaiting([one.name]); landOn(nodes.rename); }, text: 'Clear all' }) : null));
  const rows = waiting && waiting.messages;
  draw(nodes.waiting.body, JSON.stringify([p.unread, p.backlog, waiting && waiting.old, waiting && waiting.error, rows && rows.map((m) => m.id), one.more]), () => {
    const full = p.backlog >= WARN ? h('div', { class: 'panel-b full-b' }, meter(p), h('span', { class: 'num', text: ' of ' + CAP }),
      h('p', { class: 'muted', text: 'At ' + CAP + ', every message to it is refused, also one sent to a whole group it is in. Wake it, clear these, or archive it.' })) : null;
    if (!waiting) return [full, skRow(), skRow()];
    if (waiting.old) return h('p', { class: 'panel-b note-l', text: OLD });
    if (waiting.error) return [full, h('p', { class: 'panel-b muted', text: waiting.error })];
    if (!rows.length) return [full, h('p', { class: 'panel-b muted', text: p.backlog > 0 ? 'Nothing needs an answer. ' + plural(p.backlog, 'notice is', 'notices are') + ' waiting for it.' : 'Nothing is waiting for this session.' })];
    return [full, ...rows.slice(0, one.more).map((m) => h('div', { class: 'att' }, avatar(m.sender),
      h('div', { class: 'att-t' }, h('b', { title: m.firstLine, text: m.firstLine || '(no text)' }), h('small', null, nameOf(m.sender) + ', ', timeEl(m.createdAt))),
      h('a', { class: 'btn btn-outline btn-s', href: '#/chat/t' + m.threadId + '/m' + m.id, 'data-k': 'w' + m.id, 'aria-label': 'Open m' + m.id, text: 'Open' }))),
    rows.length > one.more ? h('div', { class: 'rows-foot' }, h('button', { type: 'button', class: 'text-btn', 'data-k': 'more', onclick: () => { one.more += 20; paintSession(); }, text: 'Show more' })) : null];
  });
}

function paintDetails(p) {
  if (one.editing === 'role') return;
  const old = oldBroker();
  draw(nodes.details.body, JSON.stringify([p.handle, p.display, p.role, p.client, p.cwd, p.machine, p.presence, presenceLine(p), p.createdAt, p.runs, p.sessionId]), () => {
    const kv = (k, ...v) => [h('dt', { text: k }), h('dd', null, v)];
    const copy = (value, what) => h('button', { type: 'button', class: 'icon-btn sm', 'data-k': 'copy-' + what, 'aria-label': 'Copy ' + what, onclick: () => copyText(value, what) }, icon('copy', 's'));
    return h('div', { class: 'panel-b' }, h('dl', { class: 'kv' },
      kv('Handle', h('span', { class: 'pp-path' }, h('code', { text: p.handle }), copy(p.handle, 'handle'))),
      kv('Role', h('div', { 'data-role': true }, p.role ? p.role + ' ' : null, old ? (p.role ? null : muted('None'))
        : h('button', { type: 'button', class: 'lk', 'data-k': 'role', onclick: () => editRole(p), text: p.role ? 'Change' : 'Add a role' }))),
      kv('Client', clientName(p.client) || 'Unknown'),
      // A broker that does not send it, and a name no CLI session stands on: no row.
      p.sessionId ? kv('Session ID', h('span', { class: 'pp-path' }, h('code', { text: p.sessionId }), copy(p.sessionId, 'session ID'))) : null,
      kv('Folder', p.cwd ? h('span', { class: 'pp-path' }, h('code', { title: p.cwd, text: p.cwd }), copy(p.cwd, 'folder path')) : muted('Unknown')),
      kv('Machine', p.machine ? machineOf(p.machine) : muted('Unknown')),
      kv('Status', presenceLine(p)),
      p.createdAt ? kv('First seen', DATE_SHORT.format(p.createdAt)) : null,
      p.runs ? kv('Runs', plural(p.runs, 'session', 'sessions') + ' under this name') : null));
  });
}

/** The field of the Groups panel: built once per page, so what is typed outlives a repaint. */
function newGroupField(at) {
  const input = h('input', { type: 'text', 'data-k': 'gname', 'aria-label': 'New group name', placeholder: 'New group name', maxlength: '33', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const make = h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': 'gmake', disabled: true, text: 'Create' });
  const hint = h('p', { class: 'muted' });
  const create = once(async () => {
    const name = input.value.trim().replace(/^@/, '');
    const who = at.name;
    if (!name) return;
    try {
      await groupCall(state.groups.some((g) => g.name === name) ? 'add' : 'create', name, [who]);
      toast('Added ' + nameOf(who) + ' to ' + name);
      input.value = ''; make.disabled = true; hint.textContent = '';
      if (at !== one || !here(input)) return;
      paintSession();
      input.focus();
    } catch (e) {
      toast('Could not add ' + nameOf(who) + ' to ' + name + ': ' + e.message, 'err');
      if (at === one && here(input)) input.focus();
    }
  });
  input.addEventListener('input', () => {
    const name = input.value.trim().replace(/^@/, '');
    make.disabled = !name;
    hint.textContent = twin(name, true);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); create(); } });
  make.addEventListener('click', create);
  return [h('div', { class: 'inline-new' }, input, make), hint];
}

function paintGroups(p) {
  const mine = groupsOf(p.handle).map((g) => g.name);
  const at = one;
  nodes.groups.count.textContent = String(mine.length);
  draw(nodes.groups.act, 'add', () => h('button', { type: 'button', class: 'lk', 'data-k': 'add', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => addToGroup(e.currentTarget, [one.name]), text: 'Add to group' }));
  draw(nodes.groups.body, JSON.stringify(mine), () => {
    at.field = at.field || newGroupField(at);
    return h('div', { class: 'panel-b' },
      mine.length ? h('div', { class: 'chips' }, mine.map((g, i) => h('span', { class: 'to-chip' }, h('a', { href: '#/group/' + g, 'data-k': 'g:' + g, title: g }, cut(g)),
        h('button', { type: 'button', 'data-k': 'x:' + g, 'aria-label': 'Remove from ' + g, onclick: once(async () => {
          try {
            await groupCall('remove', g, [at.name]);
            toast('Removed ' + nameOf(at.name) + ' from ' + g);
            if (at !== one || !here(nodes.groups.body)) return;
            paintSession();
            const left = nodes.groups.body.querySelectorAll('.to-chip button');
            if (left.length) left[Math.min(i, left.length - 1)].focus(); else nodes.groups.act.querySelector('button').focus();
          } catch (e) { toast('Could not remove ' + nameOf(at.name) + ' from ' + g + ': ' + e.message, 'err'); }
        }) }, icon('x', 'xs'))))) : h('p', { class: 'muted', text: 'Not in any group.' }),
      at.field);
  });
}

function paintThreads(p) {
  draw(nodes.threads.act, 'show', () => h('button', { type: 'button', class: 'lk', 'data-k': 'show', onclick: () => setPerson(one.name), text: 'Show in chat' }));
  const rows = one.threads;
  draw(nodes.threads.body, JSON.stringify(rows && rows.map((t) => [t.threadId, t.name, t.first, t.latest, t.lastAt])), () => {
    if (!rows) return [skRow(), skRow()];
    if (!rows.length) return h('p', { class: 'panel-b muted', text: 'No threads yet.' });
    return rows.map((t) => {
      const sp = subjectParts(t.name, t.first);
      return h('div', { class: 'att' }, h('span', { class: 'att-ic' }, icon('message', 's')),
        h('a', { class: 'att-t', href: '#/chat/t' + t.threadId, 'data-k': 't' + t.threadId },
          h('b', null, sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null, sp.text || '(no subject)'),
          h('small', { text: t.latest && t.latest.firstLine ? nameOf(t.latest.sender) + ': ' + t.latest.firstLine : '' })),
        timeEl(t.lastAt, 'muted num'),
        h('a', { class: 'btn btn-outline btn-s', href: '#/chat/t' + t.threadId, 'aria-label': 'Open t' + t.threadId, text: 'Open' }));
    });
  });
}

function paintSession(error) {
  if (!one) return;
  const p = loaded ? sessions().find((x) => x.handle === one.name) || (one.renaming ? null : follow(sessions(), 'handle', one.name, one.born)) : null;
  if (!p && loaded && one.renaming) return;
  // Renamed elsewhere: the same session, told by when it was made. What is open and typed stays.
  if (p && p.handle !== one.name) {
    toast(one.name + ' is now ' + p.handle, 'info');
    const input = one.editing === 'name' ? nodes.form.querySelector('input') : null;
    if (input && input.value === one.name) input.value = p.handle;
    one.name = p.handle;
    history.replaceState(history.state, '', link(p.handle));
  }
  if (!p) {
    nodes.all.hidden = true;
    nodes.gone.hidden = false;
    nodes.gone.replaceChildren(!loaded ? (error ? failure(error, () => sessionPage.refresh()) : skeleton())
      : h('div', { class: 'empty fade-in' }, h('p', { class: 'empty-t', text: 'There is no session called ' + one.name + '.' }), h('a', { class: 'lk', href: '#/sessions', text: 'All sessions' })));
    return;
  }
  one.born = p.createdAt;
  nodes.all.hidden = false;
  nodes.gone.hidden = true;
  draw(nodes.av, p.handle + p.presence, () => { const a = avatar(p.handle, 'l', p.presence); a.classList.add('hero'); return a; });
  nodes.name.textContent = nameOf(p.handle);
  const since = peerSince(p);
  draw(nodes.meta, JSON.stringify([p.presence, since && Math.round(since / 60000), p.client, p.machine, p.archived]), () => [
    STATE_WORD[p.presence] || p.presence, since != null ? [' ', timeEl(since, 'num', true)] : null,
    ' \u00b7 ' + (clientName(p.client) || 'Unknown client') + ' on ' + (p.machine ? machineOf(p.machine) : 'an unknown machine'),
    p.archived ? [' ', h('span', { class: 'badge', text: 'Archived' })] : null]);
  nodes.old.hidden = !oldBroker();
  nodes.rename.disabled = oldBroker();
  paintWaiting(p);
  paintDetails(p);
  paintGroups(p);
  paintThreads(p);
}

async function fetchMore(mine) {
  const name = mine.name;
  const [inbox, threads] = await Promise.allSettled([api('/api/inbox?handle=' + name), api('/api/threads?limit=5&participant=' + name)]);
  if (mine !== one || mine.name !== name) return;
  if (inbox.status === 'fulfilled') {
    // A broker of 0.6.0 ignores the handle and answers with the owner's own inbox: never show that here.
    const r = inbox.value;
    mine.waiting = r.handle !== name ? { old: true } : { messages: r.threads.flatMap((t) => t.messages).sort((a, b) => b.id - a.id) };
  } else if (!mine.waiting) mine.waiting = { error: inbox.reason.message };
  if (threads.status === 'fulfilled') mine.threads = threads.value;
}

function build() {
  host.classList.add('grp', 'ses');
  const av = h('span', { class: 'ph-av' });
  const name = h('h2');
  const form = h('div', { class: 'ph-form', hidden: true });
  const meta = h('p', { class: 'num' });
  const renameBtn = h('button', { type: 'button', class: 'btn btn-outline btn-s', onclick: editName }, icon('pencil', 's'), 'Rename');
  const msg = h('button', { type: 'button', class: 'btn btn-primary btn-s', onclick: () => openComposer({ to: [one.name] }) }, icon('message', 's'), 'Message');
  const more = h('button', { type: 'button', class: 'icon-btn sm', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'More actions', onclick: (e) => {
    const p = peerOf(one.name);
    openMenu(e.currentTarget, [
      { label: 'Clear waiting messages', icon: 'check2', disabled: !(p.unread > 0), run: () => clearWaiting([p.handle]) },
      p.archived ? { label: 'Unarchive', icon: 'archive', run: () => archive([p.handle], false) }
        : { label: 'Archive', icon: 'archive', disabled: oldBroker() || live(p), sub: live(p) ? 'Only while offline' : null, run: () => archive([p.handle]) },
    ], { label: 'More actions' });
  } }, icon('dots', 's'));
  const old = h('p', { class: 'note-l', hidden: true, text: 'Rename, role, archive and clear: ' + OLD });
  const waiting = panel('Unanswered');
  const details = panel('Details');
  const groups = panel('Groups');
  const threads = panel('Threads');
  const all = h('div', { class: 'ph-body wide' },
    h('div', { class: 'ph' }, av, h('div', { class: 'ph-t' }, name, form, meta), h('div', { class: 'ph-btns' }, renameBtn, msg, more)), old,
    h('div', { class: 'two' }, waiting.el, h('div', { class: 'ph-body' }, details.el, groups.el)), threads.el);
  const gone = h('div', { class: 'ph-body', hidden: true });
  host.append(h('div', { class: 'page-in' }, all, gone));
  nodes = { all, gone, av, name, form, meta, rename: renameBtn, old, waiting, details, groups, threads };
}

export const sessionPage = {
  id: 'session',
  parent: 'sessions',
  title: () => h('a', { class: 'up', href: '#/sessions', text: 'Sessions' }),
  open(node, args) {
    const name = args[0];
    if (!name) { go('#/sessions', { replace: true }); return null; }
    if (state.owner && name === state.owner) { go('#/settings', { replace: true }); return null; }
    if (!host) { host = node; build(); }
    if (!one || one.name !== name) {
      one = { name, born: 0, waiting: null, threads: null, more: 10, editing: null, renaming: false, field: null };
      nodes.form.hidden = true;
      nodes.form.replaceChildren();
      nodes.name.hidden = false;
      for (const x of [nodes.waiting, nodes.details, nodes.groups, nodes.threads]) { delete x.body.dataset.sig; delete x.act.dataset.sig; }
      host.scrollTop = 0;
    }
    repaint = () => sessionPage.refresh();
    paintSession();
    const want = args[1] === 'rename';
    return sessionPage.refresh().then(() => {
      if (!want || !one || one.name !== name) return;
      go(link(name), { replace: true });
      if (peerOf(name) && !oldBroker()) editName();
    });
  },
  async refresh() {
    if (!one) return;
    const mine = one;
    const error = await load(host);
    if (mine !== one || host.hidden) return;
    paintSession(error);
    if (error || !sessions().some((p) => p.handle === mine.name)) return;
    await fetchMore(mine);
    if (mine === one && !host.hidden) paintSession();
  },
  leave() {
    if (one && one.editing) { one.editing = null; nodes.form.hidden = true; nodes.form.replaceChildren(); nodes.name.hidden = false; delete nodes.details.body.dataset.sig; }
  },
};

/** "Clean up" in the sidebar: archive what has been away for a week, and drop names nothing refers to. */
export async function cleanUp() {
  let stale = [];
  try {
    const sure = await confirmFresh(async () => {
      await loadStatus();
      stale = oldBroker() ? [] : sessions().filter((p) => !p.archived && !live(p) && p.lastActivityAgeMs > WEEK).map((p) => p.handle).sort();
      return {
        id: stale.join(),
        title: 'Clean up offline sessions?',
        text: (stale.length ? 'Archive ' + plural(stale.length, 'session', 'sessions') + ' offline for more than 7 days. Their groups and messages stay, and each comes back by itself. ' : 'No session has been offline for more than 7 days. ')
          + 'Names that nothing refers to are removed: no session, message, delivery or group.',
        confirmLabel: 'Clean up',
      };
    });
    if (!sure) return;
    const done = stale.length ? (await post({ action: 'archive', handles: stale })).handles : [];
    const gone = await api('/api/prune', { method: 'POST', body: {} });
    const n = ((Array.isArray(gone) ? gone : gone.removed) || []).length;
    const said = [done.length ? 'Archived ' + plural(done.length, 'session', 'sessions') : '', n ? 'removed ' + plural(n, 'unused name', 'unused names') : ''].filter(Boolean).join(', ');
    toast(said || 'Nothing to clean up', null, done.length ? { label: 'Undo', run: () => archive(done, false) } : null);
    await changed();
  } catch (e) { toast('Could not clean up: ' + e.message, 'err'); }
}
