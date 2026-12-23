/* murmur dashboard. Plain ES modules, no build step; theme.js runs first.
   Sections: sign in, data loading, render (people, list, thread),
   layers (palette, composer, shortcuts), live, boot.
   Security: agent text only ever reaches the DOM through textContent / text nodes. */

import {
  $, MOD, autogrow, debounce, el, empty, h, hydrateIcons, icon, nearBottom, radioGroup, reduced, rolls, signedOut, sk, skCard, skPeer, skRow, typing,
} from './dom.js';
import { lsGet, lsSet, prefs, themePref } from './prefs.js';
import { state } from './state.js';
import {
  DATE_SHORT, KINDS, PRES_ORDER, PRES_WORD, VERDICTS, ago, clientName, fmtN, folderOf, initials, isArchived, isGroupName, isLive, machineOf, nameOf, now,
  peerOf, peerSince, plural, refreshTimes, rel, subjectParts, timeEl,
} from './format.js';
import { KEPT, KEY, UNSURE, api, key, onTrouble, setKey } from './api.js';
import { bodyBlock, inline, linkRefs } from './body.js';
import settings from './settings.js';
import { groupPage, groupsPage, newGroup } from './groups.js';
import { cleanUp, sessionPage, sessionsPage } from './sessions.js';

/* ---------- state ---------- */
// Only #code= is a sign-in code; it leaves the address bar (and so history) at once. Other hashes stay.
function takeCode() {
  if (!location.hash.startsWith('#code=')) return '';
  const code = location.hash.slice(6);
  history.replaceState(history.state, '', location.pathname + location.search);
  return code;
}
const linkCode = takeCode();
let es = null;
let retryTimer = null;

/* ---------- sign in ---------- */
/** A 401 for the key in use: take the one another tab stored since, or ask for a code. */
export function lostKey(used) {
  if (used !== key) return; // an answer to an older key
  const stored = lsGet(KEY);
  if (stored && stored !== used) { signedIn(stored); return; }
  lsSet(KEY, null);
  setKey('');
  showSignin();
}
/** Everything but the sign-in page and the notices is out of reach while signed out. */
function setBehind(on) {
  for (const n of document.body.children) if (n !== el.signin && n !== el.toasts && n !== el.live) n.inert = on;
}
function showSignin() {
  if (es) es.close();
  clearTimeout(retryTimer);
  if (signedOut()) return;
  closePop(false); hideTip();
  // The message sheet and the reply boxes stay as they are, so typed text is there after signing in.
  closeLayer(el.confirmLayer);
  // Nothing of a thread may show here: no notice, no count in the tab. Kept notices come back with the sign-in.
  el.toasts.replaceChildren();
  for (const p of PAGES) setCount(p.id, 0);
  el.signinTitle.textContent = 'Sign in to murmur on ' + location.hostname;
  el.signinCode.value = '';
  signinError('');
  el.signin.hidden = false;
  setBehind(true);
  el.signinCode.focus();
  // With another hash in the address the browser moves focus to that target once the page has loaded.
  if (document.readyState !== 'complete') window.addEventListener('load', () => setTimeout(() => el.signinCode.focus()), { once: true });
}
function signinError(msg) {
  el.signinErr.textContent = msg;
  if (msg) el.signinCode.setAttribute('aria-invalid', 'true'); else el.signinCode.removeAttribute('aria-invalid');
}
let trading = false;
async function trade(code) {
  if (trading) return; // a second submit would spend a used code and ask again
  trading = true;
  try {
    signedIn((await api('/api/signin', { method: 'POST', body: { code }, open: true })).key);
  } catch (e) {
    if (!key) { // unless another tab signed this one in meanwhile
      showSignin();
      signinError(e.status === 401 ? 'That code is wrong or has expired.' : e.status === 429 ? 'Too many tries. Wait a second and try again.' : e.message);
      el.signinCode.select();
    }
  }
  trading = false;
}
function signedIn(k) {
  setKey(k);
  lsSet(KEY, k);
  el.signin.hidden = true;
  setBehind(false);
  const loaded = start();
  route();
  refreshPage();
  const top = layers[layers.length - 1];
  if (top) { const f = $('textarea, input, button', top.el); if (f) f.focus(); return; }
  // A reply that is on screen keeps the person in its thread; opening the thread again would drop the text.
  const reply = viewShown() && $('.quote:not([hidden]) ~ .dock-ta', el.view);
  if (reply && reply.offsetParent) { reply.focus(); return; }
  if (page !== chatPage) { page.host.focus(); return; }
  const wrap = $('#threadlist-wrap');
  wrap.focus();
  loaded.then(() => {
    const row = $('[role="option"][tabindex="0"]', el.list);
    if (row && document.activeElement === wrap) row.focus();
  });
}
/** At load, and when a code arrives in the address: a stored key that still works wins over the code. */
async function enter(code) {
  if (code && key) {
    try { await api('/api/access'); } catch (_) { /* a 401 has dropped the key */ }
  }
  if (code && !key) { await trade(code); return; }
  if (key) { start(); route(); } else showSignin();
}
function start() {
  state.stale = false;
  connectSSE();
  loadSettings().catch(() => {});
  // A thread left open behind the sign-in page has missed messages and delivery marks.
  syncThread();
  refreshDeliveries();
  visit();
  // Only a sign-in the server has just accepted brings the kept notices out.
  api('/api/access').then(showKept, () => {});
  return reloadAll().then(() => { if (at && at.list != null) { $('#threadlist-wrap').scrollTop = at.list; at.list = null; } });
}

/* ---------- format ---------- */
function avatar(handle, size, presence) {
  const p = peerOf(handle);
  const you = p && p.isOwner;
  const ini = you && !(p.display) ? 'Me' : initials(handle);
  // Small avatars hide the second letter in CSS (.a2) so the initial stays at 11px or more.
  return h('span', { class: 'av' + (size ? ' ' + size : '') + (you ? ' you' : ''), 'aria-hidden': 'true', title: nameOf(handle) },
    h('span', { class: 'ini' }, ini[0], ini.length > 1 ? h('span', { class: 'a2', text: ini.slice(1) }) : null),
    presence ? h('i', { class: 'pd ' + presence }) : null);
}
/** The whole list behind a "+N". An item: { label, sub, av, dot, mono, run }. */
function showList(anchor, title, items) {
  openPopover(anchor, [h('h2', { text: title }), items.map((it) => h(it.run ? 'button' : 'div', { type: it.run ? 'button' : null, class: 'ti', onclick: it.run ? () => { closePop(true); it.run(); } : null },
    it.av || null, it.dot ? h('i', { class: 'mdot k-' + it.dot }) : null, h('b', { class: it.mono ? 'mono' : null, title: it.label, text: it.label }), it.sub ? h('small', { text: it.sub }) : null))], { label: title, cls: 'tv-pop' });
}
/* In a list row it cannot be a button (a row holds no controls): it takes focus from the row's arrow keys instead. */
function plusBtn(n, title, items, cls, inRow) {
  const say = n + ' more, show all ' + title.toLowerCase();
  const onclick = (e) => { e.stopPropagation(); showList(e.currentTarget, title, items()); };
  const cl = 'plus num' + (cls ? ' ' + cls : '');
  return inRow
    ? h('span', { class: cl, tabindex: '-1', title: say, onclick }, h('span', { 'aria-hidden': 'true', text: '+' + n }), h('span', { class: 'sr-only', text: say }))
    : h('button', { type: 'button', class: cl, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': say, text: '+' + n, onclick });
}
const plusId = (node, id) => { const b = node.querySelector('.plus'); if (b) b.id = id; return node; };
const personItem = (hd) => {
  const p = peerOf(hd);
  return { av: avatar(hd, 's'), label: nameOf(hd), sub: p && !p.isOwner ? PRES_WORD[p.presence] : '', run: p && !p.isOwner ? () => go('#/session/' + hd) : null };
};
const groupItem = (g) => ({ av: groupAv('s'), label: '@' + g, run: () => go('#/group/' + g) });
function stack(handles, max, inRow) {
  const owner = state.owner;
  const sorted = handles.filter((x) => x !== owner).concat(handles.filter((x) => x === owner));
  return h('span', { class: 'stack' },
    sorted.slice(0, max).map((x) => avatar(x)),
    sorted.length > max ? plusBtn(sorted.length - max, 'Participants', () => sorted.map(personItem), 'more', inRow) : null,
    h('span', { class: 'sr-only', text: 'With ' + sorted.map(nameOf).join(', ') }));
}
export function copyText(text, label) {
  const done = () => toast('Copied ' + (label || text));
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => toast('Copy failed', 'err'));
  else {
    const was = document.activeElement;
    const ta = h('textarea', { 'aria-hidden': 'true' }); ta.value = text; document.body.append(ta); ta.select();
    try { if (!document.execCommand('copy')) throw new Error('refused'); done(); } catch (_) { toast('Copy failed', 'err'); }
    ta.remove();
    if (was && was.focus) was.focus();
  }
}
export function toast(msg, kind, action) {
  if (signedOut()) return;
  const t = h('div', { class: 'toast' + (kind === 'err' ? ' err' : '') }, icon(kind === 'err' ? 'alert' : kind === 'info' ? 'message' : 'check', 's'), h('span', { text: msg }),
    action ? h('button', { type: 'button', class: 'toast-act', onclick: () => { t.remove(); action.run(); }, text: action.label }) : null);
  clearDock();
  el.toasts.append(t);
  const passing = el.toasts.querySelectorAll('.toast:not(.sticky)');
  if (passing.length > 2) passing[0].remove();
  setTimeout(() => t.remove(), kind === 'err' || action ? 8000 : 3500);
}
/** How far from the bottom a notice has to stay to clear the message box. */
function clearDock() {
  const dock = $('.dock', el.view);
  const top = dock && dock.offsetParent ? dock.getBoundingClientRect().top : 0;
  if (top) el.toasts.style.setProperty('--dock', Math.round(window.innerHeight - top + 8) + 'px'); else el.toasts.style.removeProperty('--dock');
}
export function announce(msg) { el.live.textContent = ''; setTimeout(() => { el.live.textContent = msg; }, 30); }

/* ---------- connection pill ---------- */
function setConn(s) {
  const labels = { live: 'Live', retry: 'Reconnecting', offline: 'Offline', connecting: 'Connecting' };
  el.conn.dataset.state = s;
  el.connText.textContent = labels[s] || s;
}

/* ---------- data loading ---------- */
export async function loadStatus() {
  const s = await api('/api/status');
  state.skew = s.now - Date.now();
  state.peers = s.peers;
  state.peerMap = new Map(s.peers.map((p) => [p.handle, p]));
  const owner = s.peers.find((p) => p.isOwner);
  state.owner = owner ? owner.handle : null;
  state.loading.peers = false;
  haveStatus = true;
  gotStatus();
  renderPeers();
  if (state.dock) state.dock.paint();
}
/** Remember what the live feed and the inbox tell us about threads: the latest line and the groups addressed. */
function noteMessage(m) {
  const cur = state.latest.get(m.threadId);
  if (!cur || m.createdAt >= cur.at) state.latest.set(m.threadId, { sender: m.sender, text: m.firstLine || '', at: m.createdAt });
  if (m.groups && m.groups.length && m.seq === 0) state.tgroups.set(m.threadId, m.groups.slice());
}
async function loadInbox() {
  state.inbox = await api('/api/inbox');
  state.inbox.threads.forEach((t) => (t.messages || []).forEach(noteMessage));
  renderPeers();
  renderList();
  if (state.thread) paintHead();
}
let groupsAgain = 0;
async function loadGroups() {
  try { state.groups = await api('/api/groups'); } catch (e) {
    // Send waits for them, so they are asked for until they come.
    if (!state.groupsSeen && e.status !== 401) { clearTimeout(groupsAgain); groupsAgain = setTimeout(() => loadGroups().catch(() => {}), 3000); }
    throw e;
  }
  state.groupsSeen = true;
  renderPeers();
  if (state.thread) repaintHeadFull();
  if (state.dock) state.dock.paint();
}
export async function loadSettings() {
  state.settings = await api('/api/settings');
  return state.settings;
}
/* A broker of 0.6.0 ignores what it does not know. It is told apart by its status: no peer has "unanswered". */
let gotStatus;
const statusKnown = new Promise((done) => { gotStatus = done; });
let haveStatus = false;
const oldBroker = () => haveStatus && !state.peers.some((p) => p.unanswered !== undefined);
function filterQS() {
  let qs = state.tfilter === 'all' ? '' : '&filter=' + state.tfilter;
  if (state.view === 'all') {
    if (state.person) qs += '&participant=' + encodeURIComponent(state.person);
    if (state.kinds.size) qs += '&kinds=' + [...state.kinds].sort().join(',');
  }
  return qs;
}
/** The query the rows in state.threads answer. */
let listQS = '';
/** After a change of person, kinds or view: the loaded rows stay, filtered here, until the broker's page arrives. */
function refilter() {
  state.listFailed = false;
  if (filterQS() !== listQS) loadThreads().catch(listError);
  renderList();
}
function listError(e) { toast(e.message, 'err'); state.listFailed = true; state.loading.list = false; renderList(); }
const cmpOlder = (a, b) => a.lastAt < b.lastAt || (a.lastAt === b.lastAt && a.threadId < b.threadId);
const PAGE = 30;
async function loadThreads() {
  const qs = filterQS();
  const fp = await api('/api/threads?limit=' + PAGE + qs);
  if (qs !== filterQS()) return;
  // An old broker answers every query with the same rows, so what is loaded stays.
  const same = qs === listQS || (oldBroker() && state.threads.length > 0);
  listQS = qs;
  state.listFailed = false;
  let tail = [];
  let more = fp.length === PAGE;
  if (same && fp.length === PAGE) {
    const last = fp[fp.length - 1];
    // A thread that moved up into the fresh first page must not stay in the tail too.
    const fresh = new Set(fp.map((t) => t.threadId));
    tail = state.threads.filter((t) => !fresh.has(t.threadId) && cmpOlder(t, last));
    if (tail.length) more = state.hasMore;
  }
  state.threads = fp.concat(tail);
  state.hasMore = more;
  state.threads.forEach((t) => state.index.set(t.threadId, t));
  state.loading.list = false;
  state.offline = false;
  renderList();
}
async function loadOlder() {
  const last = state.threads[state.threads.length - 1];
  if (!last) return;
  const qs = filterQS();
  const btn = $('button', el.listMore);
  if (btn) { btn.disabled = true; btn.textContent = 'Loading...'; }
  try {
    const page = await api('/api/threads?limit=' + PAGE + qs + '&beforeAt=' + last.lastAt + '&beforeId=' + last.threadId);
    if (qs !== filterQS()) return;
    const seen = new Set(state.threads.map((t) => t.threadId));
    for (const t of page) if (!seen.has(t.threadId)) { state.threads.push(t); state.index.set(t.threadId, t); }
    state.hasMore = page.length === PAGE;
  } catch (e) { toast(e.message, 'err'); }
  renderList();
}
async function reloadAll() {
  const results = await Promise.allSettled([loadStatus(), loadThreads(), loadInbox(), loadGroups()]);
  const failed = results.find((r) => r.status === 'rejected');
  if (failed && failed.reason.code === 'broker_down') {
    // What is on screen stays; the sidebar is drawn anyway, so Settings can be opened.
    state.loading.peers = false; renderPeers();
  } else if (failed && failed.reason.status !== 401) {
    state.offline = true; state.loading.list = false; state.loading.peers = false;
    renderList(); renderPeers();
  }
}
const refreshSoon = debounce(() => { Promise.allSettled([loadStatus(), loadThreads(), loadInbox(), loadGroups()]); refreshPage(); }, 500);

/* ---------- people sidebar ---------- */
function peerRow(p) {
  const you = p.isOwner;
  const unread = you && state.inbox ? state.inbox.unreadTotal : (p.unanswered ?? p.unread);
  const since = peerSince(p);
  const place = [folderOf(p.cwd), machineOf(p.machine)].filter(Boolean).join(' \u00b7 ');
  const full = (you ? 'You (' + p.handle + ')' : (p.display ? p.display + ' (' + p.handle + ')' : p.handle)) + (p.cwd ? '\n' + p.cwd : '') + (p.machine ? '\n' + p.machine : '');
  const subTxt = you ? (p.display || 'Owner') : (place || clientName(p.client) || PRES_WORD[p.presence] || p.presence);
  const tip = you ? plural(unread, 'message', 'messages') + ' waiting on you' : plural(unread, 'message', 'messages') + ' they have not answered';
  return h('button', { type: 'button', class: 'peer' + (isLive(p) ? '' : ' off') + (!you && state.person === p.handle ? ' on' : ''), title: full, 'data-handle': p.handle, onclick: () => (you ? goWaiting() : go('#/session/' + p.handle)) },
    avatar(p.handle, '', p.presence),
    h('span', { class: 'peer-text' },
      h('span', { class: 'peer-l' }, h('span', { class: 'peer-name', text: you ? 'You' : (p.display || p.handle) }), !you && since != null ? timeEl(since, 'peer-time', true) : null),
      h('span', { class: 'peer-l' }, h('span', { class: 'peer-sub', text: subTxt }),
        unread > 0 ? rolls(h('span', { class: 'count num' + (you ? ' you' : ''), title: tip }, fmtN(unread), h('span', { class: 'sr-only', text: you ? ' waiting on you' : ' unanswered' })), 'peer:' + p.handle) : null)),
    h('span', { class: 'sr-only', text: you ? '' : PRES_WORD[p.presence] || p.presence }));
}
function groupRow(g) {
  const n = g.members.length;
  return h('div', { class: 'peer-wrap' },
    h('button', { type: 'button', class: 'peer grp', title: g.name + ' (' + plural(n, 'member', 'members') + ')', 'data-group': g.name, onclick: () => go('#/group/' + g.name) },
      h('span', { class: 'av gi', 'aria-hidden': 'true' }, icon('users', 's')),
      h('span', { class: 'peer-text' },
        h('span', { class: 'peer-l' }, h('span', { class: 'peer-name', text: g.name })),
        h('span', { class: 'peer-l' }, h('span', { class: 'peer-sub num', text: plural(n, 'member', 'members') }), h('span', { class: 'stack mini', 'aria-hidden': 'true' }, g.members.slice(0, 3).map((x) => avatar(x)))))),
    h('button', { type: 'button', class: 'icon-btn sm peer-more', 'aria-label': 'Members of ' + g.name, onclick: () => go('#/group/' + g.name + '/members') }, icon('dots', 's')));
}
export function renderPeers() {
  const host = el.people;
  if (state.loading.peers) { host.replaceChildren(skPeer(), skPeer(), skPeer(), skPeer(), skPeer()); return; }
  const q = state.peerQ.trim().toLowerCase();
  const match = (p) => !q || (p.handle + ' ' + (p.display || '') + ' ' + (p.role || '') + ' ' + (p.client || '') + ' ' + clientName(p.client)).toLowerCase().includes(q);
  const ps = state.peers.filter(match);
  const gs = state.groups.filter((g) => !q || g.name.toLowerCase().includes(q));
  const byActivity = (a, b) => (a.lastActivityAgeMs ?? Infinity) - (b.lastActivityAgeMs ?? Infinity) || a.handle.localeCompare(b.handle);
  const owner = ps.find((p) => p.isOwner);
  const rest = ps.filter((p) => !p.isOwner && !p.archived);
  const archived = state.peers.filter((p) => p.archived).length;
  const working = rest.filter((p) => p.presence === 'busy').sort(byActivity);
  const waiting = rest.filter((p) => p.presence === 'idle' || p.presence === 'online').sort(byActivity);
  const off = rest.filter((p) => !isLive(p)).sort(byActivity);
  const group = (label, list) => (list.length ? h('div', { class: 'group', role: 'group', 'aria-label': label },
    h('div', { class: 'group-label' }, label, h('span', { class: 'num', text: fmtN(list.length) })), list.map(peerRow)) : null);
  const offOpen = state.offlineOpen || (q && off.length > 0);
  const cleanBtn = () => h('button', { type: 'button', class: 'text-btn', id: 'cleanup-btn', tip: 'Archive what has been away, remove unused names', onclick: cleanUp, text: 'Clean up' });
  const parts = [
    owner ? h('div', { class: 'group', role: 'group', 'aria-label': 'You' }, peerRow(owner)) : null,
    group('Working', working),
    group('Idle', waiting),
    h('div', { class: 'group', role: 'group', 'aria-label': 'Groups' },
      h('div', { class: 'group-label' }, 'Groups', h('span', { class: 'num', text: fmtN(gs.length) }),
        h('button', { type: 'button', class: 'mini-btn', id: 'new-group-btn', 'aria-label': 'New group', tip: 'New group', 'aria-haspopup': 'dialog', onclick: () => { go('#/groups'); newGroup(); } }, icon('plus', 'xs'))),
      gs.length ? gs.map(groupRow) : h('p', { class: 'group-empty', text: q ? 'No group matches.' : 'No groups yet. Make one to message several people at once.' })),
    off.length ? h('div', { class: 'group' },
      h('div', { class: 'disclose-row' },
        h('button', { type: 'button', class: 'disclose', 'aria-expanded': String(!!offOpen), 'aria-controls': 'offline-list', onclick: () => { state.offlineOpen = !state.offlineOpen; state.offlineAnim = true; renderPeers(); } },
          icon('right', 'xs'), 'Offline (' + fmtN(off.length) + ')'),
        cleanBtn()),
      h('div', { id: 'offline-list', class: state.offlineAnim ? 'fade-in' : null, hidden: !offOpen }, offOpen ? off.map(peerRow) : null)) : null,
    // With no offline row the button stands here: unused names still need a way out.
    archived ? h('div', { class: 'disclose-row' }, h('a', { class: 'peer-arch', id: 'archived-link', href: '#/sessions/archived' }, 'Archived (' + fmtN(archived) + ')'), off.length ? null : cleanBtn()) : null,
    !ps.length && !gs.length ? h('p', { class: 'empty-l', style: { padding: '24px 10px', textAlign: 'center', margin: '0 auto' }, text: state.peerQ.trim() ? 'Nobody matches "' + state.peerQ.trim() + '".' : 'No one to show yet.' }) : null,
  ];
  state.offlineAnim = false; // the fade plays only when the user opens the list, not on every 10 s refresh
  const ae = document.activeElement;
  const keep = ae && host.contains(ae) ? (ae.dataset.handle ? 'h:' + ae.dataset.handle : ae.dataset.group ? 'g:' + ae.dataset.group : ae.id || (ae.classList.contains('disclose') ? '__d' : null)) : null;
  host.replaceChildren(...parts.filter(Boolean));
  if (keep) {
    const t = keep === '__d' ? $('.disclose', host) : keep.startsWith('h:') ? host.querySelector('[data-handle="' + CSS.escape(keep.slice(2)) + '"]') : keep.startsWith('g:') ? host.querySelector('[data-group="' + CSS.escape(keep.slice(2)) + '"]') : document.getElementById(keep);
    if (t) t.focus({ preventScroll: true });
  }
  const live = state.peers.filter(isLive).length;
  const busy = state.peers.filter((p) => p.presence === 'busy').length;
  const footKeep = document.activeElement && el.sideFoot.contains(document.activeElement) ? (document.activeElement.id || 'k') : null;
  el.sideFoot.replaceChildren(
    h('span', null, h('b', { class: 'num', text: fmtN(live) }), ' live'),
    h('span', null, h('b', { class: 'num', text: fmtN(busy) }), ' working'),
    h('button', { type: 'button', class: 'foot-btn', tip: 'Keyboard shortcuts', onclick: openKeys }, icon('keyboard', 'xs'), h('span', { text: 'Shortcuts' })));
  if (footKeep) { const f = footKeep === 'k' ? $('.foot-btn', el.sideFoot) : document.getElementById(footKeep); if (f) f.focus({ preventScroll: true }); }
}
function goWaiting() {
  state.person = null; state.kinds.clear();
  goView('waiting'); renderPeers();
  if (mqNarrow.matches) closeNav();
}
function setPerson(handle) {
  state.person = handle;
  if (page !== chatPage) go(chatHash);
  renderPeers();
  if (handle && state.view === 'waiting') setView('all'); else refilter();
  if (mqNarrow.matches) closeNav();
}
function openConversation(name) {
  const g = state.groups.find((x) => x.name === name);
  if (mqNarrow.matches) closeNav();
  if (g && g.threadId) { openThread(g.threadId); return; }
  openComposer({ to: ['@' + name], ctx: '@' + name + ' has no conversation yet. Your first message starts it.' });
}
/* ---------- thread list ---------- */
const metaOf = (t) => ({ name: (t && t.name) || null, tstate: t && t.state === 'resolved' ? 'resolved' : 'open', archived: !!(t && t.archived) });
function previewOf(id, count) {
  const e = state.index.get(id);
  const l = e && e.latest ? { sender: e.latest.sender, text: e.latest.firstLine } : state.latest.get(id);
  return l && count > 1 && l.text ? nameOf(l.sender) + ': ' + l.text : '';
}
function waitingRows() {
  if (!state.inbox) return [];
  return state.inbox.threads.map((t) => {
    const known = state.index.get(t.threadId);
    const msgs = t.messages || [];
    const last = msgs.reduce((a, m) => Math.max(a, m.createdAt), 0);
    const senders = [...new Set(msgs.map((m) => m.sender))];
    const oldest = msgs.slice().sort((a, b) => a.seq - b.seq)[0];
    const count = known ? known.messages : msgs.length;
    return Object.assign({
      id: t.threadId,
      subject: known ? known.first : (oldest ? oldest.firstLine : ''),
      participants: known ? known.participants : senders,
      count,
      lastAt: known ? Math.max(known.lastAt, last) : last,
      kinds: known ? known.kinds : [...new Set(msgs.map((m) => m.kind).filter(Boolean))],
      pending: t.unread,
      preview: previewOf(t.threadId, count),
      groups: (known && known.groups && known.groups.length ? known.groups : state.tgroups.get(t.threadId)) || [],
    }, metaOf(known));
  }).sort((a, b) => b.lastAt - a.lastAt);
}
const passes = (r) => { const f = state.tfilter; return f === 'all' || (f === 'archived' ? r.archived : f === 'unarchived' ? !r.archived : !r.archived && r.tstate === f); };
const allRows = () => state.threads.map((t) => Object.assign({ id: t.threadId, subject: t.first, participants: t.participants, count: t.messages, lastAt: t.lastAt, kinds: t.kinds, pending: t.pending, preview: previewOf(t.threadId, t.messages), groups: (t.groups && t.groups.length ? t.groups : state.tgroups.get(t.threadId)) || [] }, metaOf(t))).filter(passes);
function baseRows() {
  const rows = state.view === 'waiting' ? waitingRows() : allRows();
  return state.person ? rows.filter((r) => r.participants.includes(state.person)) : rows;
}
function currentRows() {
  const rows = baseRows();
  return state.kinds.size ? rows.filter((r) => r.kinds.some((k) => state.kinds.has(k))) : rows;
}
function rowEl(r, tabbable, idx) {
  const picked = state.picked.has(r.id);
  const sp = subjectParts(r.name, r.subject);
  const extra = (r.groups.length ? 1 : 0) + (r.tstate === 'resolved' ? 1 : 0) + (r.archived ? 1 : 0);
  // A waiting count and a group leave no room for a kind: it goes behind the "+N".
  const shown = r.kinds.slice(0, r.pending && r.groups.length ? 0 : extra ? 1 : 2);
  const hidden = Math.max(0, r.groups.length - 1) + r.kinds.length - shown.length;
  const labels = () => r.groups.map(groupItem).concat(r.kinds.map((k) => ({ dot: k, label: k })));
  const fresh = state.fresh.has(r.id);
  const node = h('div', { class: 'row' + (r.pending ? ' pend' : '') + (picked ? ' picked' : '') + (fresh ? ' ins' : '') + (state.enter && idx < 10 ? ' row-in' : ''), role: 'option', id: 'row-' + r.id, tabindex: tabbable ? '0' : '-1', 'aria-selected': String(picked), 'aria-current': r.id === state.sel ? 'true' : null, 'data-id': r.id,
    onclick: (e) => { if (e.shiftKey || e.metaKey || e.ctrlKey) { e.preventDefault(); togglePick(r.id, e.shiftKey); } else openThread(r.id); },
    onmouseenter: () => showRowAct(r.id), onfocus: () => showRowAct(r.id), style: state.enter && idx < 10 ? { animationDelay: idx * 28 + 'ms' } : null },
    h('span', { class: 'chk', 'aria-hidden': 'true', onclick: (e) => { e.stopPropagation(); togglePick(r.id, e.shiftKey); } }, icon('check', 'xs')),
    h('div', { class: 'row-top' },
      sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null,
      h('span', { class: 'row-subject', title: sp.full, text: sp.text || '(no subject)' }),
      timeEl(r.lastAt, 'row-time')),
    r.preview ? h('div', { class: 'row-prev', text: r.preview }) : null,
    h('div', { class: 'row-bot' }, stack(r.participants, 3, true), h('span', { class: 'num count-l' }, icon('message', 'xs'), fmtN(r.count), h('span', { class: 'count-w', text: r.count === 1 ? ' message' : ' messages' })),
      h('span', { class: 'tags' },
        r.pending ? rolls(h('span', { class: 'badge ink num', title: plural(r.pending, 'message', 'messages') + ' waiting on you', text: fmtN(r.pending) + ' waiting' }), 'row:' + r.id) : null,
        r.groups.length ? h('span', { class: 'badge grp', title: 'Addressed to @' + r.groups[0], text: '@' + r.groups[0] }) : null,
        r.tstate === 'resolved' ? h('span', { class: 'badge ok', title: 'Resolved' }, icon('check', 'xs'), 'Resolved') : null,
        r.archived ? h('span', { class: 'badge', title: 'Archived', text: 'Archived' }) : null,
        shown.map((k) => h('span', { class: 'badge k-' + k, title: k, text: k }))),
      Object.assign(plusBtn(hidden, 'Groups and kinds', labels, 'badge', true), { hidden: !hidden })));
  $('.plus.badge', node).dataset.n = String(hidden);
  return node;
}
/* A badge is never cut. A line too narrow gives up the word behind the count, then moves the group, then kinds, behind
   the "+N". */
function fitRow(row) {
  if (!row.clientWidth) return;
  const tags = $('.tags', row);
  const plus = $('.plus.badge', row);
  // Hover, focus and picking indent the row to 34px: fit for that, so the line never changes under the pointer.
  const room = () => tags.clientWidth - (34 - parseFloat(getComputedStyle(row).paddingLeft));
  const over = () => [...tags.children].filter((n) => !n.hidden).reduce((w, n) => w + n.offsetWidth + 4, -4) > room();
  const count = (n) => {
    const say = n + ' more, show all groups and kinds';
    plus.hidden = !n;
    plus.title = say;
    plus.firstChild.textContent = '+' + n;
    plus.lastChild.textContent = say;
  };
  let n = Number(plus.dataset.n);
  row.classList.remove('tight');
  for (const b of tags.children) b.hidden = false;
  count(n);
  if (over()) row.classList.add('tight');
  for (const b of [tags.querySelector('.grp'), ...[...tags.querySelectorAll('[class*="k-"]')].reverse()]) {
    if (!b || !over()) continue;
    b.hidden = true;
    count(++n);
  }
}
const fitRows = () => el.list.querySelectorAll('[role="option"]').forEach(fitRow);
function renderSeg() {
  const n = state.inbox ? state.inbox.unreadTotal : 0;
  setCount('chat', n);
  el.segWaitingN.textContent = n ? fmtN(n) : '';
  el.segWaitingN.classList.remove('roll');
  if (state.inbox) { void el.segWaitingN.offsetWidth; rolls(el.segWaitingN, 'seg'); }
  el.segWaiting.title = plural(n, 'message', 'messages') + ' waiting on you';
  el.segWaiting.setAttribute('aria-pressed', String(state.view === 'waiting'));
  el.segAll.setAttribute('aria-pressed', String(state.view === 'all'));
  if (page === chatPage) el.title.textContent = chatPage.title();
}
const TFILTERS = [['unarchived', 'Active', 'Everything except archived'], ['open', 'Open', 'Not resolved yet'], ['resolved', 'Resolved', 'Marked resolved'], ['archived', 'Archived', 'Hidden from the default list'], ['all', 'Everything', 'Including archived']];
function setTFilter(v) {
  if (state.tfilter === v) return;
  state.tfilter = v; state.threads = []; state.hasMore = false; state.loading.list = true; state.enter = true; state.fresh.clear(); state.seen.clear();
  clearPicks(true);
  renderList();
  loadThreads().catch(listError);
}
function renderChips() {
  const rows = baseRows();
  // Kinds seen without a kind filter, plus the chosen ones: a filtered page holds little else.
  const inRows = new Set(rows.flatMap((r) => r.kinds));
  if (!state.kinds.size) state.seenKinds = inRows;
  const present = KINDS.filter((k) => state.kinds.has(k) || (state.kinds.size ? state.seenKinds : inRows).has(k));
  const parts = [];
  if (state.view === 'all') {
    const cur = TFILTERS.find((f) => f[0] === state.tfilter);
    parts.push(h('button', { type: 'button', class: 'chip fchip' + (state.tfilter === 'unarchived' ? '' : ' on'), id: 'tfilter-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Show: ' + cur[1],
      onclick: (e) => openMenu(e.currentTarget, TFILTERS.map((f) => ({ label: f[1], sub: f[2], checked: f[0] === state.tfilter, run: () => setTFilter(f[0]) })), { label: 'Show threads' }) },
      icon('filter', 'xs'), cur[1], icon('down', 'xs')));
  }
  if (state.person) {
    parts.push(h('button', { type: 'button', class: 'chip on', 'aria-label': 'Clear filter, with ' + nameOf(state.person), onclick: () => setPerson(null) }, 'With ' + nameOf(state.person), icon('x', 'xs')));
  }
  for (const k of present) {
    parts.push(h('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.kinds.has(k)), onclick: () => { if (state.kinds.has(k)) state.kinds.delete(k); else state.kinds.add(k); refilter(); } }, h('i', { class: 'mdot k-' + k }), k));
  }
  const keepFocus = document.activeElement && el.chips.contains(document.activeElement) ? document.activeElement.id || document.activeElement.textContent : null;
  el.chips.replaceChildren(...parts);
  if (keepFocus) { const f = [...el.chips.children].find((c) => (c.id || c.textContent) === keepFocus); if (f) f.focus({ preventScroll: true }); }
}
/* Selection: aria-selected on rows is the bulk selection (listbox is multiselectable); aria-current marks the open thread. */
function paintPicks() {
  el.list.querySelectorAll('[role="option"]').forEach((o) => { const on = state.picked.has(Number(o.dataset.id)); o.setAttribute('aria-selected', String(on)); o.classList.toggle('picked', on); });
  el.list.classList.toggle('picking', state.picked.size > 0);
  renderBulk();
}
function togglePick(id, range) {
  if (range && state.anchorPick != null) {
    const ids = currentRows().map((r) => r.id);
    const a = ids.indexOf(state.anchorPick);
    const b = ids.indexOf(id);
    if (a >= 0 && b >= 0) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) state.picked.add(ids[i]);
  } else {
    if (state.picked.has(id)) state.picked.delete(id); else state.picked.add(id);
    state.anchorPick = id;
  }
  paintPicks();
}
function clearPicks(quiet) {
  if (!state.picked.size) return;
  state.picked.clear(); state.anchorPick = null;
  if (!quiet) paintPicks(); else renderBulk();
}
function pickedWaitingIds() {
  const ids = [];
  for (const id of state.picked) { const e = state.inbox && state.inbox.threads.find((x) => x.threadId === id); if (e) (e.messages || []).forEach((m) => ids.push(m.id)); }
  return ids;
}
function renderBulk() {
  const n = state.picked.size;
  const had = el.bulk.contains(document.activeElement);
  el.bulk.hidden = !n;
  el.bulk.classList.toggle('on', n > 0);
  if (!n) { el.bulk.replaceChildren(); if (had) el.list.querySelector('[tabindex="0"]')?.focus({ preventScroll: true }); return; }
  const waiting = pickedWaitingIds().length;
  const { resolved, archived } = allIn([...state.picked]);
  el.bulk.replaceChildren(
    h('span', { class: 'bulk-n num', text: fmtN(n) + ' selected' }),
    h('span', { class: 'spacer' }),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', tip: resolved ? 'Reopen' : 'Resolve', onclick: () => bulkApply(resolved ? 'reopen' : 'resolve') }, icon(resolved ? 'undo' : 'ccheck', 's'), h('span', { class: 'bt', text: resolved ? 'Reopen' : 'Resolve' })),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', tip: archived ? 'Unarchive' : 'Archive', onclick: () => bulkApply(archived ? 'unarchive' : 'archive') }, icon('archive', 's'), h('span', { class: 'bt', text: archived ? 'Unarchive' : 'Archive' })),
    waiting ? h('button', { type: 'button', class: 'btn btn-ghost btn-s', tip: 'Mark done', onclick: () => bulkApply('done') }, icon('check2', 's'), h('span', { class: 'bt', text: 'Done' })) : '',
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Clear selection', onclick: () => clearPicks() }, icon('x', 's')));
}
/** Whether every one of these threads is already resolved, and already archived: the actions then undo. */
function allIn(ids) {
  const meta = (id) => (state.thread && state.thread.id === id ? state.thread : state.index.get(id)) || {};
  return { resolved: ids.every((id) => meta(id).state === 'resolved'), archived: ids.every((id) => meta(id).archived === true) };
}
const PATCH = { resolve: { state: 'resolved' }, reopen: { state: 'open' }, archive: { archived: true }, unarchive: { archived: false } };
async function bulkApply(action, ids) {
  ids = ids || [...state.picked];
  if (!ids.length) return;
  try {
    if (action === 'done') {
      const n = await markDone(ids.flatMap((id) => { const e = state.inbox && state.inbox.threads.find((x) => x.threadId === id); return e ? (e.messages || []).map((m) => m.id) : []; }));
      if (n) clearPicks();
      return;
    }
    const res = await Promise.allSettled(ids.map((id) => threadUpdate(id, PATCH[action], { quiet: true })));
    const ok = res.filter((r) => r.status === 'fulfilled').length;
    const bad = res.find((r) => r.status === 'rejected');
    const word = { resolve: 'Resolved', reopen: 'Reopened', archive: 'Archived', unarchive: 'Unarchived' }[action];
    if (ok) toast(word + ' ' + plural(ok, 'thread', 'threads'));
    if (bad) toast(bad.reason.message, 'err');
    if (ok && [...state.picked].every((x) => ids.includes(x))) clearPicks(true);
    renderList();
    if (state.thread && ids.includes(state.thread.id)) { repaintHeadFull(); setTimeout(() => { syncThread(); refreshDeliveries(); }, 400); }
    loadInbox().catch(() => {});
    refreshSoon();
  } catch (e) { toast(e.message, 'err'); }
}
/** Threads an action key applies to: the selection, else the focused row, else the open thread, else the selected row. */
function targetThreads() {
  // Off Chat the selection is out of sight: only the thread on screen.
  if (page !== chatPage) return state.thread ? [state.thread.id] : [];
  if (state.picked.size) return [...state.picked];
  const f = document.activeElement && document.activeElement.closest && document.activeElement.closest('#threadlist [data-id]');
  if (f) return [Number(f.dataset.id)];
  return state.thread ? [state.thread.id] : [];
}
/* One floating "Mark done" per list, parked over the hovered or focused waiting row. It sits outside the
   listbox so options stay free of nested controls; Tab from a focused row lands on it. */
function showRowAct(id) {
  const row = $('[data-id="' + id + '"]', el.list);
  const entry = state.inbox && state.inbox.threads.find((t) => t.threadId === id);
  if (state.view !== 'waiting' || !row || !entry || state.picked.size) { hideRowAct(true); return; }
  clearTimeout(rowActTimer);
  el.list.querySelectorAll('.has-act').forEach((r) => r.classList.remove('has-act'));
  row.classList.add('has-act');
  el.rowAct.dataset.id = id;
  el.rowAct.setAttribute('aria-label', 'Mark done, thread t' + id);
  el.rowAct.style.top = row.offsetTop + 8 + 'px';
  el.rowAct.hidden = false;
}
let rowActTimer = 0;
// force: the rows are about to move, so a hovered or focused button would end up over another thread.
function hideRowAct(now, force) {
  clearTimeout(rowActTimer);
  const go = () => { if (force || (!el.rowAct.contains(document.activeElement) && !el.rowAct.matches(':hover'))) { el.rowAct.hidden = true; delete el.rowAct.dataset.id; el.list.querySelectorAll('.has-act').forEach((r) => r.classList.remove('has-act')); } };
  if (now) go(); else rowActTimer = setTimeout(go, 120);
}
function renderList() {
  hideRowAct(true, true);
  renderSeg();
  const host = el.list;
  const box = el.listState;
  const ae = document.activeElement;
  // The row, or a "+N" in it, found again after the repaint: for the focus and for an open list.
  const inRow = (n) => (n && host.contains(n) ? '[data-id="' + n.closest('[data-id]').dataset.id + '"]' + (n.classList.contains('plus') ? (n.classList.contains('badge') ? ' .plus.badge' : ' .plus.more') : '') : null);
  const focused = inRow(ae);
  const listed = openedPop && inRow(openedPop.anchor);
  el.listMore.replaceChildren();
  if (state.offline) {
    host.replaceChildren(); host.hidden = true; el.chips.replaceChildren();
    box.replaceChildren(empty('offline', 'The broker is offline', 'The dashboard is not answering. If murmur dashboard stopped, run it again.', { label: 'Try again', run: () => reloadAll() }));
    return;
  }
  const waits = state.view === 'all' && filterQS() !== listQS;
  if (state.loading.list || (state.view === 'waiting' && !state.inbox) || (waits && !state.listFailed && !currentRows().length)) {
    host.replaceChildren(); host.hidden = true; el.chips.replaceChildren();
    box.replaceChildren(skRow(), skRow(), skRow(), skRow(), skRow(), skRow());
    return;
  }
  renderChips();
  const rows = currentRows();
  for (const id of [...state.picked]) if (!rows.some((r) => r.id === id)) state.picked.delete(id);
  const prevSeen = state.seen.size > 0;
  state.fresh = new Set(prevSeen ? rows.filter((r) => !state.seen.has(r.id)).map((r) => r.id) : []);
  rows.forEach((r) => state.seen.add(r.id));
  if (!rows.length) {
    host.replaceChildren(); host.hidden = true;
    // Never "nothing matches" while there are threads the filter has not been asked about.
    const unread = state.view === 'all' && (state.hasMore || state.listFailed) && (state.person || state.kinds.size);
    const filtered = state.person || state.kinds.size;
    const f = state.tfilter;
    if (state.listFailed) box.replaceChildren(empty('alert', 'Could not load threads', 'The list is not up to date.', { label: 'Try again', run: refilter }));
    else if (unread) box.replaceChildren(empty('message', 'No match in the loaded threads', 'Older threads have not been searched yet.', { label: 'Load older threads', run: loadOlder }));
    else if (state.view === 'waiting' && !filtered) box.replaceChildren(empty('inbox', 'Nothing is waiting on you', 'Questions and replies addressed to you will show up here.', { label: 'Browse all threads', run: () => setView('all') }));
    else if (state.view === 'all' && !filtered && f !== 'unarchived') box.replaceChildren(empty('archive', 'No ' + (f === 'all' ? '' : TFILTERS.find((x) => x[0] === f)[1].toLowerCase() + ' ') + 'threads', 'Nothing matches this view yet.', { label: 'Show active threads', run: () => setTFilter('unarchived') }));
    else box.replaceChildren(empty('message', 'No threads here', filtered ? 'Nothing matches the current filters.' : 'Threads appear once agents start talking.', filtered ? { label: 'Clear filters', run: () => { state.person = null; state.kinds.clear(); renderPeers(); refilter(); } } : null));
  } else {
    box.replaceChildren(); host.hidden = false;
    const tabId = rows.some((r) => r.id === state.sel) ? state.sel : rows[0].id;
    // A thread that rose moves there: where each row was, then a transform from it.
    const was = new Map(state.enter || reduced ? [] : [...host.children].map((n) => [n.dataset.id, n.offsetTop]));
    host.replaceChildren(...rows.map((r, i) => rowEl(r, r.id === tabId, i)));
    for (const n of was.size ? host.children : []) {
      const d = was.has(n.dataset.id) ? was.get(n.dataset.id) - n.offsetTop : 0;
      if (d) n.animate([{ transform: 'translateY(' + d + 'px)' }, { transform: 'none' }], { duration: 250, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
    }
    state.enter = false;
    fitRows();
    const f = focused && $(focused, host);
    if (f) f.focus({ preventScroll: true });
    const a = listed && $(listed, host);
    if (a) openedPop.anchor = a;
  }
  host.classList.toggle('picking', state.picked.size > 0);
  renderBulk();
  if (state.view === 'all' && state.hasMore && filterQS() === listQS) {
    el.listMore.append(h('button', { type: 'button', class: 'btn btn-outline btn-s more-btn', onclick: loadOlder, text: 'Load older threads' }));
  }
}
function setView(v) {
  state.view = v; state.enter = true; state.seen.clear(); state.fresh.clear();
  clearPicks(true);
  refilter();
  announce(v === 'waiting' ? 'Waiting on you' : 'All threads');
  if (state.pane === 'view' && mqNarrow.matches) go('#/chat');
}
function goView(v) {
  if (page !== chatPage) go(mqNarrow.matches ? '#/chat' : chatHash);
  setView(v);
}
function stepThread(dir) {
  const rows = currentRows();
  if (!rows.length) return;
  const i = rows.findIndex((r) => r.id === state.sel);
  const next = rows[Math.min(rows.length - 1, Math.max(0, i < 0 ? (dir > 0 ? 0 : rows.length - 1) : i + dir))];
  // Stepping replaces the entry, so Back leaves the thread and does not walk through every one stepped over.
  openThread(next.id, { replace: /^#\/chat\/t/.test(location.hash) });
  const n = $('[data-id="' + next.id + '"]', el.list);
  if (n) n.scrollIntoView({ block: 'nearest' });
}
function listKeys(e) {
  const opt = e.target.closest('[role="option"]');
  if (!opt) return;
  // Right and Left walk from a row to its "+N" buttons and back; Enter on one opens its list, not the thread.
  const plus = [...opt.querySelectorAll('.plus:not([hidden])')];
  const at = plus.indexOf(e.target);
  if (e.key === 'ArrowRight' || (e.key === 'ArrowLeft' && at >= 0)) {
    const to = e.key === 'ArrowRight' ? plus[at + 1] : plus[at - 1] || opt;
    if (to) { e.preventDefault(); to.focus(); }
    return;
  }
  if (at >= 0 && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.target.click(); return; }
  const opts = [...el.list.querySelectorAll('[role="option"]')];
  const i = opts.indexOf(opt);
  let n = null;
  if (e.key === 'ArrowDown') n = opts[Math.min(opts.length - 1, i + 1)];
  else if (e.key === 'ArrowUp') n = opts[Math.max(0, i - 1)];
  else if (e.key === 'Home') n = opts[0];
  else if (e.key === 'End') n = opts[opts.length - 1];
  else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openThread(Number(opt.dataset.id)); return; }
  if (n) {
    e.preventDefault();
    opts.forEach((o) => o.setAttribute('tabindex', '-1'));
    n.setAttribute('tabindex', '0'); n.focus(); n.scrollIntoView({ block: 'nearest' });
  }
}

/* ---------- panes ---------- */
function showPane(p) {
  state.pane = p;
  el.app.dataset.pane = p;
}

/* ---------- thread view ---------- */
/** It is on screen: in Chat, or lent to the page that shows a conversation. */
const viewShown = () => page === chatPage || el.view.parentElement !== el.viewPane;
/** The one thread view, moved into a page while it shows a conversation; again: built anew. */
export function lendThread(slot, id, again = false) {
  if (el.view.parentElement !== slot) {
    // Where the reader was in Chat, for the way back when another thread is loaded here.
    const was = state.shown === chatHash && kept.find((k) => k.node === $('.tv-scroll', el.view));
    if (was) at = { hash: chatHash, top: was.top, bottom: was.bottom };
    slot.append(el.view);
    const s = $('.tv-scroll', el.view);
    if (s) s.scrollTop = s.scrollHeight; // a moved scroller starts at the top
  }
  return again || state.sel !== id || !state.shown ? loadThread(id) : null;
}
let keysHeld = null; // set while a box that had the focus is being replaced: the newest wait owns it
/** Until `loaded` settles nothing typed is a page shortcut; then the box that came takes the focus. */
export function holdKeys(loaded) {
  const mine = (keysHeld = {});
  Promise.resolve(loaded).finally(() => {
    if (keysHeld !== mine) return;
    keysHeld = null;
    const box = $('.dock-ta', el.view);
    if (box && box.offsetParent && document.activeElement === document.body) box.focus({ preventScroll: true });
  });
}
export function returnThread() {
  if (el.view.parentElement !== el.viewPane) el.viewPane.append(el.view);
}
function threadParticipants(t) {
  const known = state.index.get(t.id);
  if (known) return known.participants;
  const set = new Set();
  for (const m of t.messages) { set.add(m.sender); (m.deliveries || []).forEach((d) => set.add(d.recipient)); }
  return [...set];
}
function threadSubject(t) {
  const known = state.index.get(t.id);
  if (known && known.first) return known.first;
  return t.messages[0] ? t.messages[0].firstLine : 'Thread t' + t.id;
}
function threadCount(t) {
  const known = state.index.get(t.id);
  return Math.max(known ? known.messages : 0, t.messages.length + t.omitted);
}
function viewSkeleton() {
  state.dock = null;
  el.view.replaceChildren(h('div', { class: 'tv' },
    h('div', { class: 'tv-head' }, h('div', { class: 'tv-head-main' }, sk('55%', '22px'), sk('35%', '14px', { marginTop: '12px' }))),
    h('div', { class: 'tv-scroll' }, h('div', { class: 'tv-col' }, skCard(), skCard(), skCard()))));
}
function viewEmpty() {
  el.view.replaceChildren(empty('message', 'No thread selected', 'Pick a thread from the list. Press c to start a new one, or ' + MOD + ' K to search.'));
}
function openThread(id, o = {}) {
  if (Number.isFinite(id)) go('#/chat/t' + id + (o.msg ? '/m' + o.msg : ''), o);
}
function markOpenRow(id) {
  el.list.querySelectorAll('[role="option"]').forEach((r) => { const on = Number(r.dataset.id) === id; if (on) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current'); r.setAttribute('tabindex', on ? '0' : '-1'); });
}
function closeThread() {
  state.loadSeq++;
  state.sel = null; state.thread = null; state.shown = null; state.dock = null;
  markOpenRow(null);
  const first = $('[role="option"]', el.list);
  if (first) first.setAttribute('tabindex', '0');
  viewEmpty();
}
/** The chat page for an address: [], ['t214'] or ['t214', 'm6574']. */
function openChat(host, args) {
  const tm = /^t(\d+)$/.exec(args[0] || '');
  const mm = /^m(\d+)$/.exec(args[1] || '');
  if (args.length && (!tm || (args[1] && !mm) || args.length > 2)) { toast('There is no such page.', 'info'); go('#/chat', { replace: true }); return; }
  if (!tm) {
    if (!mqNarrow.matches) { if (state.sel != null) closeThread(); return; }
    const back = state.pane === 'view';
    showPane('list');
    const row = back && state.sel != null ? $('[data-id="' + state.sel + '"]', el.list) : null;
    if (row) row.focus({ preventScroll: true });
    return;
  }
  const id = Number(tm[1]);
  const msg = mm ? Number(mm[1]) : null;
  showPane('view');
  // Already there: coming back keeps the loaded messages, the scroll position and a half written reply.
  if (state.thread && state.thread.id === id && state.shown === location.hash) return;
  state.sel = id;
  markOpenRow(id);
  if (msg && state.thread && state.thread.id === id && $('#m-' + msg, el.view)) { state.shown = location.hash; scrollToMsg(msg, true, 'instant'); return; } // a link lands at once: navigating cuts a smooth scroll short
  loadThread(id, msg);
}
function loadThread(id, msg) {
  const loaded = readThread(id, msg);
  // A load that starts while keys are held takes the hold over.
  if (keysHeld) holdKeys(loaded);
  return loaded;
}
async function readThread(id, msg) {
  state.sel = id;
  state.shown = location.hash;
  state.thread = null; // no key acts on a thread that is not on screen
  viewSkeleton();
  const seq = ++state.loadSeq;
  try {
    let around = null; // a seq: the first message of a thread is 0
    if (msg) {
      try {
        const asked = await api('/api/thread?threadId=' + id + '&messageId=' + msg);
        around = asked.messages.find((x) => x.id === msg).seq;
      } catch (e) {
        if (e.code !== 'bad_request' && e.code !== 'unknown_message') throw e;
        toast('m' + msg + ' is not in t' + id + '.', 'info');
      }
    }
    const data = await api('/api/thread?threadId=' + id + '&full=1' + (around === null ? '' : '&around=' + around + '&radius=25'));
    if (seq !== state.loadSeq) return;
    const messages = data.messages.slice().sort((a, b) => a.seq - b.seq);
    const omitted = around === null ? (data.omitted || 0) : 0;
    const known = state.index.get(id);
    state.thread = Object.assign({ id, messages, latestSeq: data.latestSeq, omitted, mode: around === null ? 'latest' : 'around', topSeq: messages.length ? messages[0].seq : 0, hasEarlier: around === null ? omitted > 0 : (messages.length > 0 && messages[0].seq > 0) },
      { continues: data.continues, continuedBy: data.continuedBy, name: data.name !== undefined ? data.name : (known && known.name) || null, state: data.state || (known && known.state) || 'open', stateAt: data.stateAt || (known && known.stateAt) || null, stateBy: data.stateBy || (known && known.stateBy) || null, archived: data.archived !== undefined ? !!data.archived : !!(known && known.archived) });
    messages.forEach(noteMessage);
    renderThread();
    const scroll = $('.tv-scroll', el.view);
    const hit = around === null ? null : $('#m-' + msg, el.view);
    if (hit) { hit.classList.add('hit', 'flash'); hit.scrollIntoView({ block: 'center' }); }
    else scroll.scrollTop = scroll.scrollHeight;
    restoreAt(scroll);
    if (state.focusBox === id) $('.dock textarea', el.view)?.focus({ preventScroll: true });
    state.focusBox = null;
    if (state.thread.continuedBy) followChain(state.thread);
  } catch (e) {
    if (seq !== state.loadSeq) return;
    state.shown = null;
    state.focusBox = null;
    if (e.code === 'unknown_thread') { closeThread(); toast('Thread t' + id + ' does not exist.', 'info'); go('#/chat', { replace: true }); return; }
    el.view.replaceChildren(empty('alert', 'Could not open this thread', e.message, { label: 'Try again', run: () => loadThread(id, msg) }));
  }
}

const groupOfThread = (id) => state.groups.find((g) => g.threadId === id) || null;

/* ---------- a full thread goes on in another ---------- */
const WENT_ON = 'That thread was full. This one goes on from it.';
/** A thread's facts and its first message. */
const headOf = (id) => api('/api/thread?threadId=' + id + '&around=0&radius=0');
/** A link with the other thread's title, in the title's own style. */
function threadLink(id) {
  const a = h('a', { href: '#/chat/t' + id });
  const paint = (name, first) => {
    const sp = subjectParts(name, first);
    a.title = sp.full;
    a.replaceChildren(...[sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null, sp.text || 'Thread t' + id].filter(Boolean));
  };
  const known = state.index.get(id);
  if (known) paint(known.name, known.first);
  else { paint(null, 'Thread t' + id); headOf(id).then((d) => paint(d.name, d.messages[0] && d.messages[0].firstLine), () => {}); }
  return a;
}
const linkLine = (text, id) => (id ? h('p', { class: 'tv-sub tv-link' }, h('span', { text }), threadLink(id)) : null);
/** The last thread of the chain: the box of a continued thread writes to the group whose conversation that is. */
async function followChain(t) {
  let end = t.continuedBy;
  try { for (let next = end; next; next = (await headOf(end)).continuedBy) end = next; } catch (_) { /* the last one reached */ }
  t.chainEnd = end;
  if (state.thread !== t || !state.dock) return;
  state.dock.paint();
  if (page !== chatPage) refreshPage(); // a group's line above the box depends on it
}
/** A new thread began while a full one is open: it may be the one that goes on from it. */
async function relink(t) {
  const d = await headOf(t.id).catch(() => null);
  if (!d || !d.continuedBy || state.thread !== t) return;
  t.continuedBy = d.continuedBy;
  repaintHeadFull();
  followChain(t);
}
/** Some of a group were not reached. */
function leftOutNotice(res) {
  const names = (res.fullInbox || []).map(nameOf);
  if (names.length) toast('Not delivered to ' + names.join(', ') + (names.length > 1 ? ': their inboxes are full.' : ': its inbox is full.'), 'info');
}
const wentOnLink = (id) => toast(WENT_ON, 'info', { label: 'Open', run: () => openThread(id) });
function buildHead(t) {
  const parts = threadParticipants(t);
  const g = groupOfThread(t.id);
  const sp = subjectParts(t.name, threadSubject(t));
  const resolved = t.state === 'resolved';
  const tg = g ? [g.name] : (state.tgroups.get(t.id) || []);
  return h('div', { class: 'tv-head' },
    h('button', { type: 'button', class: 'icon-btn back-btn', 'aria-label': 'Back to threads', onclick: () => { if (history.state && history.state.list) history.back(); else go('#/chat', { replace: true }); } }, icon('left')),
    h('div', { class: 'tv-head-main' },
      h('div', { class: 'tv-title', id: 'tv-titlebox' },
        h('h2', { id: 'tv-title', title: sp.full }, sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null, h('span', { class: 'tv-t', title: sp.full, onclick: startRename, text: sp.text || 'Thread t' + t.id })),
        h('button', { type: 'button', class: 'icon-btn sm tv-edit', id: 'tv-edit', 'aria-label': 'Rename thread', onclick: startRename }, icon('pencil', 's'))),
      g ? h('p', { class: 'tv-sub' }, icon('users', 'xs'), 'Conversation of ', h('b', { text: '@' + g.name })) : null,
      linkLine('Goes on from', t.continues),
      linkLine('Goes on in', t.continuedBy),
      resolved ? h('p', { class: 'tv-sub ok' }, icon('ccheck', 'xs'), 'Resolved' + (t.stateBy ? ' by ' + nameOf(t.stateBy) : '') + (t.stateAt ? ', ' + ago(t.stateAt) : '')) : null,
      h('div', { class: 'tv-meta' },
        plusId(stack(parts, 6), 'tv-plus-people'),
        h('span', { class: 'who' },
          h('span', { class: 'names', title: parts.map(nameOf).join(', '), text: parts.slice(0, 3).map(nameOf).join(', ') }),
          parts.length > 3 ? Object.assign(plusBtn(parts.length - 3, 'Participants', () => parts.map(personItem), 'names-more'), { id: 'tv-plus-names' }) : null),
        h('span', { class: 'num', id: 'tv-count', text: plural(threadCount(t), 'message', 'messages') }),
        h('button', { type: 'button', class: 'idchip', tip: 'Copy thread id', 'aria-label': 'Copy thread id t' + t.id, onclick: () => copyText('t' + t.id) }, 't' + t.id),
        tg.length ? h('span', { class: 'badge grp', text: '@' + tg[0] }) : null,
        tg.length > 1 ? Object.assign(plusBtn(tg.length - 1, 'Groups', () => tg.map(groupItem), 'badge'), { id: 'tv-plus-groups' }) : null,
        t.archived ? h('span', { class: 'badge', text: 'Archived' }) : null,
        h('span', { class: 'wait-slot', id: 'tv-wait' }))),
    h('div', { class: 'tv-actions' },
      h('span', { class: 'wait-slot', id: 'tv-done' }),
      h('button', { type: 'button', class: 'icon-btn sm info-btn', id: 'tv-info-btn', 'aria-label': 'Thread details', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: (e) => openPopover(e.currentTarget, infoNodes(state.thread), { label: 'Thread details', cls: 'tv-pop', align: 'end' }) }, icon('info')),
      h('button', { type: 'button', class: 'btn btn-outline btn-s', id: 'tv-resolve', onclick: () => bulkApply(resolved ? 'reopen' : 'resolve', [t.id]) }, icon(resolved ? 'undo' : 'ccheck', 's'), h('span', { class: 'btn-text', text: resolved ? 'Reopen' : 'Resolve' })),
      h('button', { type: 'button', class: 'icon-btn sm', id: 'tv-more', 'aria-label': 'More thread actions', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (e) => openMenu(e.currentTarget, [
        { label: 'Rename', icon: 'pencil', run: startRename },
        { label: t.archived ? 'Unarchive' : 'Archive', icon: 'archive', kbd: 'Shift E', run: () => bulkApply(t.archived ? 'unarchive' : 'archive', [t.id]) },
        { label: 'Mark all done', icon: 'check2', disabled: !threadWaitingIds(t).length, run: () => markDoneUi(threadWaitingIds(t)) },
        { sep: true },
        { label: 'Copy link', icon: 'link', run: () => copyText(location.origin + location.pathname + '#/chat/t' + t.id, 'link') },
        { label: 'Copy thread id', icon: 'copy', run: () => copyText('t' + t.id) },
      ], { align: 'end', label: 'Thread actions' }) }, icon('dots'))));
}
function repaintHeadFull() {
  const t = state.thread;
  const old = $('.tv-head', el.view);
  if (!t || !old || (old.querySelector('#tv-titlebox') || {}).dataset?.editing) return;
  const hadFocus = old.contains(document.activeElement) ? document.activeElement.id : null;
  const head = buildHead(t);
  old.replaceWith(head);
  paintHead();
  // An open list stays tied to its button in the new header.
  if (openedPop && openedPop.anchor.id && old.contains(openedPop.anchor)) {
    openedPop.anchor = head.querySelector('#' + openedPop.anchor.id) || openedPop.anchor;
    openedPop.anchor.setAttribute('aria-expanded', 'true');
  }
  if (hadFocus) { const f = document.getElementById(hadFocus); if (f) f.focus({ preventScroll: true }); }
}
function startRename() {
  const t = state.thread;
  const box = $('#tv-titlebox', el.view);
  if (!t || !box || box.dataset.editing) return;
  box.dataset.editing = '1';
  const input = h('input', { type: 'text', class: 'tv-rename', 'aria-label': 'Thread name', maxlength: '120', placeholder: subjectParts(null, threadSubject(t)).text || 'Name this thread', autocomplete: 'off', spellcheck: 'false' });
  input.value = t.name || '';
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v !== (t.name || '')) {
      try { await threadUpdate(t.id, { name: v || null }, { quiet: true }); toast(v ? 'Thread renamed' : 'Name cleared'); renderList(); } catch (e) { toast(e.message, 'err'); }
    }
    delete box.dataset.editing;
    if (state.thread && state.thread.id === t.id) { repaintHeadFull(); const b = $('#tv-edit', el.view); if (b && save !== null) b.focus({ preventScroll: true }); }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(null));
  box.replaceChildren(input);
  input.focus();
}
function applyMeta(id, r) {
  const m = { name: r.name == null ? null : r.name, state: r.state === 'resolved' ? 'resolved' : 'open', stateAt: r.stateAt || null, stateBy: r.stateBy || null, archived: !!r.archived };
  const e = state.index.get(id);
  if (e) Object.assign(e, m);
  if (state.thread && state.thread.id === id) Object.assign(state.thread, m);
}
async function threadUpdate(id, patch, o = {}) {
  const r = await api('/api/thread-update', { method: 'POST', body: Object.assign({ threadId: id }, patch) });
  applyMeta(id, r);
  if (!o.quiet) { renderList(); repaintHeadFull(); }
  return r;
}
function renderThread() {
  const t = state.thread;
  const col = h('div', { class: 'tv-col', id: 'tv-col' });
  const scroll = h('div', { class: 'tv-scroll' }, col);
  const pill = h('button', { type: 'button', class: 'newpill', id: 'newpill', hidden: true, onclick: () => { scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' }); pill.hidden = true; } }, icon('down2', 's'), 'New messages');
  scroll.addEventListener('scroll', () => { if (nearBottom(scroll)) pill.hidden = true; }, { passive: true });
  el.view.replaceChildren(h('div', { class: 'tv' }, buildHead(t), h('div', { class: 'tv-body' }, scroll, pill), buildDock(t)),
    h('aside', { class: 'tv-info', id: 'tv-info', 'aria-label': 'Thread details', tabindex: '0' }, infoNodes(t)));
  paintHead();
  renderCards();
  loadInfo();
}
/* Details of a thread: a column on wide screens, a popover from the header elsewhere. */
function infoNodes(t) {
  const info = t.info || {};
  const people = threadParticipants(t).map(personItem);
  const decided = info.decided && [h('h2', { text: 'Decided here' }), info.decided.length
    ? info.decided.map((d) => h('button', { type: 'button', class: 'ti two-l', onclick: () => { closePop(false); openMessage(d.id); } }, h('b', { text: d.firstLine }), h('small', { text: 'm' + d.id + ', ' + nameOf(d.sender) })))
    : h('p', { class: 'ti-none', text: 'No decisions yet.' })];
  const files = info.mentions && info.mentions.length ? [h('h2', { text: 'Files and messages' }), h('div', { class: 'ti-refs' }, info.mentions.map((r) => h('button', { type: 'button', class: 'badge mono', title: r, onclick: () => openRef(r), text: r })))] : null;
  return [h('h2', { text: 'People' }), people.map((it) => h(it.run ? 'button' : 'div', { type: it.run ? 'button' : null, class: 'ti', onclick: it.run }, it.av, h('b', { title: it.label, text: it.label }), h('small', { text: it.sub }))), decided, files].filter(Boolean).flat(Infinity);
}
const isMsgRef = (r) => /^m\d+$/.test(r);
function openRef(r) { closePop(false); if (isMsgRef(r)) openMessage(Number(r.slice(1))); else copyText(r, r); }
/** The shown thread's group has a new name: the head and the box repaint their own names, nothing is rebuilt. */
export function renameThread() {
  repaintHeadFull();
  if (state.dock) state.dock.paint();
}
async function loadInfo() {
  const t = state.thread;
  if (!t) return;
  await statusKnown;
  if (state.thread !== t || oldBroker()) return; // an old broker has neither answer
  try {
    const [found, view] = await Promise.all([
      api('/api/search?threadId=' + t.id + '&kinds=decision,pivot&current=1&limit=50'),
      api('/api/thread?threadId=' + t.id + '&mentions=1'),
    ]);
    if (state.thread !== t) return;
    t.info = { decided: found.hits || [], mentions: view.mentions };
    const host = $('#tv-info', el.view);
    if (host) host.replaceChildren(...infoNodes(t));
  } catch (_) { /* the next message tries again */ }
}
const loadInfoSoon = debounce(loadInfo, 1500);
/** A message wherever it is: here, or in the thread the broker names. */
async function openMessage(id) {
  if ($('#m-' + id, el.view) && viewShown()) { scrollToMsg(id, true); return; }
  try { const r = await api('/api/thread?messageId=' + id); openThread(r.threadId, { msg: id }); } catch (e) {
    toast(e.code === 'unknown_message' ? 'm' + id + ' does not exist.' : e.message, e.code === 'unknown_message' ? 'info' : 'err');
  }
}
/* Where the owner left off: one line before the first message since then that is not theirs. */
async function visit() {
  try {
    const { since } = await api('/api/visit', { method: 'POST', body: {} });
    if (since !== state.since) { state.since = since; placeSince(); }
  } catch (_) { /* the next one tries again */ }
}
function sinceLabel(ts) {
  const day = (d) => new Date(d).toDateString();
  const when = day(ts) === day(now()) ? '' : day(ts) === day(now() - 86400000) ? 'yesterday ' : DATE_SHORT.format(ts) + ' ';
  return 'New since ' + when + new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
function placeSince() {
  const t = state.thread;
  if (!t || $('#tv-col .since', el.view) || !state.since) return;
  const m = t.messages.find((x) => x.createdAt > state.since && x.sender !== state.owner);
  const c = m && $('#m-' + m.id, el.view);
  if (c) c.before(h('div', { class: 'since', role: 'separator', 'aria-label': sinceLabel(state.since) }, h('span', { text: sinceLabel(state.since) })));
}
function renderCards() {
  const t = state.thread;
  const col = $('#tv-col', el.view);
  const kids = [];
  if (t.mode === 'around') {
    kids.push(h('div', { class: 'banner' }, 'Showing messages around your search result.', h('button', { type: 'button', class: 'btn btn-outline btn-s', onclick: () => openThread(t.id), text: 'Show latest' })));
  }
  if (t.hasEarlier) {
    const n = t.mode === 'latest' ? t.omitted : 0;
    kids.push(h('button', { type: 'button', class: 'btn btn-outline btn-s earlier', onclick: showEarlier }, icon('down', 's'), n ? 'Show ' + plural(n, 'earlier message', 'earlier messages') : 'Show earlier messages'));
  }
  for (const m of t.messages) kids.push(card(m));
  col.replaceChildren(...kids);
  placeSince();
  // A code block that scrolls sideways takes focus so the keyboard can scroll it; one that fits stays out of the tab order.
  requestAnimationFrame(() => col.querySelectorAll('pre').forEach((pre) => { if (pre.scrollWidth > pre.clientWidth) pre.tabIndex = 0; else pre.removeAttribute('tabindex'); }));
}
async function showEarlier(ev) {
  const t = state.thread;
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    const data = await api('/api/thread?threadId=' + t.id + '&full=1&around=' + t.topSeq + '&radius=50');
    if (!state.thread || state.thread.id !== t.id) return;
    const have = new Set(t.messages.map((m) => m.id));
    const fresh = data.messages.filter((m) => !have.has(m.id));
    t.messages = fresh.concat(t.messages).sort((a, b) => a.seq - b.seq);
    t.topSeq = t.messages[0].seq;
    t.omitted = Math.max(0, t.omitted - fresh.length);
    t.hasEarlier = fresh.length > 0 && (t.mode === 'latest' ? t.omitted > 0 : t.topSeq > 0);
    const scroll = $('.tv-scroll', el.view);
    const before = scroll.scrollHeight - scroll.scrollTop;
    renderCards();
    scroll.scrollTop = scroll.scrollHeight - before;
  } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
}
const DELIV = { queued: ['clock', 'Queued'], sent: ['arrow', 'Sent'], delivered: ['check', 'Delivered'], acknowledged: ['check2', 'Acknowledged'], replied: ['reply', 'Replied'], unknown: ['clock', 'Updating'] };
function delivRow(dels) {
  return h('div', { class: 'deliv' },
    dels.slice(0, 8).map((d) => {
      const info = DELIV[d.state] || ['clock', d.state];
      return h('span', { class: 'dchip ' + d.state, 'data-r': d.recipient, title: nameOf(d.recipient) + ': ' + info[1].toLowerCase() }, avatar(d.recipient, 's'), icon(info[0], 'xs'), h('span', { class: 'sr-only', text: nameOf(d.recipient) + ' ' + info[1].toLowerCase() }));
    }),
    dels.length > 8 ? plusBtn(dels.length - 8, 'Recipients', () => dels.map((d) => Object.assign(personItem(d.recipient), { sub: (DELIV[d.state] || ['', d.state])[1] })), 'dchip more') : null);
}
/* Waiting on the owner: delivered to them and not yet acknowledged or replied to. 'unknown' is a live message
   whose states are still being read; the owner being a recipient means it is waiting. */
const WAIT_STATES = new Set(['queued', 'sent', 'delivered', 'unknown']);
const isWaiting = (m) => !!state.owner && (m.deliveries || []).some((d) => d.recipient === state.owner && WAIT_STATES.has(d.state));
function threadWaitingIds(t) {
  const ids = new Set(t.messages.filter(isWaiting).map((m) => m.id));
  const e = state.inbox && state.inbox.threads.find((x) => x.threadId === t.id);
  if (e) (e.messages || []).forEach((m) => ids.add(m.id));
  return [...ids];
}
function paintHead() {
  const t = state.thread;
  const pillSlot = $('#tv-wait', el.view);
  const actSlot = $('#tv-done', el.view);
  if (!t || !pillSlot || !actSlot) return;
  const ids = threadWaitingIds(t);
  pillSlot.replaceChildren(ids.length ? h('span', { class: 'badge waiting num', title: plural(ids.length, 'message', 'messages') + ' waiting on you', text: 'Waiting on you: ' + fmtN(ids.length) }) : '');
  const had = actSlot.contains(document.activeElement);
  actSlot.dataset.n = String(ids.length);
  actSlot.replaceChildren(ids.length ? h('button', { type: 'button', class: 'btn btn-outline btn-s', id: 'tv-done-btn', onclick: () => markDone(threadWaitingIds(t)) }, icon('check2', 's'), h('span', { class: 'btn-text', text: 'Mark done' })) : '');
  if (had && !ids.length) { const d = $('.dock textarea', el.view); if (d) d.focus(); }
  if (state.dock) state.dock.paint();
}
/** Ack message ids for the owner, patch what is on screen, refresh the queue. Returns how many were marked. */
async function markDone(ids, opts = {}) {
  if (!ids.length) return 0;
  const res = await api('/api/ack', { method: 'POST', body: { ids } });
  const acked = res && res.acknowledged ? res.acknowledged : [];
  const n = acked.length;
  // The bus only acknowledges deliveries it has handed over (sent or delivered); say so rather than claim success.
  // After a reply the delivery is already 'replied', so that path accepts an empty result.
  if (!n && !opts.lenient) throw new Error('The bus did not mark these done. They may still be queued.');
  if (n && !opts.quiet) toast('Marked ' + fmtN(n) + ' done');
  const done = new Set(acked);
  if (state.thread) {
    for (const m of state.thread.messages) {
      if (!done.has(m.id)) continue;
      (m.deliveries || []).forEach((d) => { if (d.recipient === state.owner && WAIT_STATES.has(d.state)) d.state = 'acknowledged'; });
      paintFoot(m);
    }
  }
  await loadInbox().catch(() => {});
  refreshSoon();
  return n;
}
async function markDoneUi(ids) {
  try { await markDone(ids); hideRowAct(true); } catch (e) { toast(e.message, 'err'); }
}
function actButtons(m) {
  if (!isWaiting(m)) return [h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Reply to m' + m.id, onclick: () => openReply(m) }, icon('reply', 's'), 'Reply')];
  return [
    h('button', { type: 'button', class: 'btn btn-outline btn-s approve', 'aria-label': 'Approve m' + m.id, onclick: () => openReply(m, { verdict: 'agree', prefill: 'AGREE ' }) }, icon('check', 's'), 'Approve'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Reject m' + m.id, onclick: () => openReply(m, { verdict: 'disagree', prefill: 'DISAGREE ' }) }, icon('x', 's'), 'Reject'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Answer m' + m.id, onclick: () => openReply(m) }, icon('reply', 's'), 'Answer'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Mark done, m' + m.id, onclick: async () => {
      try { await markDone([m.id]); const b = $('#m-' + m.id + ' .msg-acts button', el.view); if (b) b.focus(); } catch (e) { toast(e.message, 'err'); }
    } }, icon('check2', 's'), 'Mark done'),
  ];
}
/** Repaint one card's delivery chips and action row in place. */
function paintFoot(m) {
  const c = $('#m-' + m.id, el.view);
  if (!c) return;
  c.classList.toggle('waiting', isWaiting(m));
  const dv = $('.deliv', c);
  if (dv) {
    const next = delivRow(m.deliveries || []);
    const was = new Map([...dv.querySelectorAll('[data-r]')].map((n) => [n.dataset.r, n.className]));
    next.querySelectorAll('[data-r]').forEach((n) => { if (was.has(n.dataset.r) && was.get(n.dataset.r) !== n.className) n.classList.add('turn'); });
    dv.replaceWith(next);
  }
  const acts = $('.msg-acts', c);
  if (!acts) return;
  const held = acts.contains(document.activeElement);
  acts.replaceChildren(...actButtons(m));
  if (held) acts.firstChild.focus({ preventScroll: true });
  paintHead();
}
function card(m) {
  const you = m.sender === state.owner;
  const dels = m.deliveries || [];
  const grps = m.groups || [];
  const meta = [
    m.kind ? h('span', { class: 'badge k-' + m.kind, text: m.kind }) : null,
    m.verdict ? h('span', { class: 'badge v-' + m.verdict, text: m.verdict }) : null,
    m.inReplyTo ? h('button', { type: 'button', class: 'msg-reply', title: 'Jump to the message this replies to', onclick: () => openMessage(m.inReplyTo) }, icon('reply', 'xs'), 'reply to m' + m.inReplyTo) : null,
  ].filter(Boolean);
  return h('article', { class: 'msg' + (isWaiting(m) ? ' waiting' : ''), id: 'm-' + m.id, 'data-id': m.id, 'data-seq': m.seq, 'aria-label': 'Message m' + m.id + ' from ' + nameOf(m.sender) },
    h('div', { class: 'msg-head' },
      avatar(m.sender, 'm'),
      h('div', { class: 'msg-who' },
        h('div', { class: 'msg-l1' }, h('span', { class: 'msg-name' + (you ? ' you' : ''), title: m.sender, text: nameOf(m.sender) }), timeEl(m.createdAt, 'msg-time')),
        meta.length ? h('div', { class: 'msg-meta' }, meta) : null),
      h('button', { type: 'button', class: 'idchip', tip: 'Copy message id', 'aria-label': 'Copy message id m' + m.id, onclick: () => copyText('m' + m.id) }, 'm' + m.id)),
    h('div', { class: 'msg-body' }, bodyBlock(String(m.body == null ? '' : m.body))),
    m.truncated ? h('p', { class: 'note', text: 'Agents were sent the first 4,000 characters.' }) : null,
    m.supersedes ? h('p', { class: 'note' }, 'Supersedes ', inline('m' + m.supersedes)) : null,
    m.references && m.references.length ? h('div', { class: 'msg-refs' }, m.references.slice(0, 6).map((r) => (isMsgRef(r) ? h('button', { type: 'button', class: 'badge mono', title: 'Open message ' + r, onclick: () => openRef(r), text: r }) : h('span', { class: 'badge mono', title: r, text: r }))),
      m.references.length > 6 ? plusBtn(m.references.length - 6, 'References', () => m.references.map((r) => ({ label: r, mono: true, run: () => openRef(r) })), 'badge') : null) : null,
    h('div', { class: 'msg-foot' },
      grps.length || dels.length ? h('div', { class: 'foot-to' }, h('span', { class: 'foot-lbl', text: 'To' }), grps.map((g) => h('span', { class: 'badge grp', title: 'Addressed to the group ' + g, text: '@' + g })), delivRow(dels)) : null,
      h('div', { class: 'msg-acts' }, actButtons(m))));
}
function scrollToMsg(id, flash, at) {
  const c = $('#m-' + id, el.view);
  if (!c) { toast('m' + id + ' is not in this window of the thread.', 'info'); return; }
  c.scrollIntoView({ block: 'center', behavior: at || (reduced ? 'auto' : 'smooth') });
  if (flash) { c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1300); }
}

/* a reply is written in the message box at the foot of the thread */
const KEYWORD = { agree: 'AGREE', disagree: 'DISAGREE', info: 'INFO', choice: 'CHOICE' };
const BARE = /^\s*(AGREE|DISAGREE|INFO|CHOICE)?\s*$/i;
function openReply(m, o) {
  if (state.dock) state.dock.reply(m, o);
}
function replyToLast() {
  const t = state.thread;
  if (!t || !t.messages.length) return;
  openReply(t.messages[t.messages.length - 1]);
}
function approveNewest() {
  const t = state.thread;
  const m = t && t.messages.slice().reverse().find(isWaiting);
  if (!m) { toast('Nothing waiting on you in this thread.', 'info'); return; }
  openReply(m, { verdict: 'agree', prefill: 'AGREE ' });
}
/** Fetch the newest window and append anything not yet shown. */
async function syncThread() {
  const t = state.thread;
  if (!t || t.mode !== 'latest') return;
  try {
    const data = await api('/api/thread?threadId=' + t.id + '&full=1');
    if (!state.thread || state.thread.id !== t.id) return;
    const have = new Set(state.thread.messages.map((m) => m.id));
    data.messages.slice().sort((a, b) => a.seq - b.seq).filter((m) => !have.has(m.id)).forEach((m) => appendLive(m));
  } catch (_) { /* SSE will catch up */ }
}
let delivTimer = 0;
function refreshDeliveriesSoon() {
  clearTimeout(delivTimer);
  delivTimer = setTimeout(refreshDeliveries, 1500);
}
/** Re-read the open window and repaint each card's delivery chips in place. */
async function refreshDeliveries() {
  const t = state.thread;
  if (!t || t.mode !== 'latest') return;
  try {
    const data = await api('/api/thread?threadId=' + t.id + '&full=1');
    if (!state.thread || state.thread.id !== t.id) return;
    for (const fresh of data.messages) {
      const known = t.messages.find((x) => x.id === fresh.id);
      if (!known || !$('#m-' + fresh.id, el.view)) continue;
      known.deliveries = fresh.deliveries || [];
      paintFoot(known);
    }
  } catch (_) { /* the next live message tries again */ }
}
/** The stream carries what agents were sent; a cut message is read whole before it is shown. */
async function showLive(m) {
  if (m.truncated) {
    try {
      const r = await api('/api/thread?threadId=' + m.threadId + '&full=1&around=' + m.seq + '&radius=0');
      const whole = r.messages.find((x) => x.id === m.id);
      if (whole) m.body = whole.body;
    } catch (_) { /* what was sent is better than nothing */ }
  }
  appendLive(m);
}
function appendLive(m) {
  const t = state.thread;
  // The stream replays old messages when the dashboard starts: what is above the window belongs to "Show earlier".
  if (!t || t.mode !== 'latest' || m.threadId !== t.id || m.seq < t.topSeq || t.messages.some((x) => x.id === m.id)) return;
  // Any new message reopens and unarchives a thread; the server's own resolve notice is the one exception.
  // A notice older than the thread's last change of state says nothing new.
  const late = m.createdAt <= (t.stateAt || 0);
  if (m.kind === 'status' && /^Resolved this thread/.test(m.body || m.firstLine || '')) { if (!late) { t.state = 'resolved'; t.stateBy = m.sender; t.stateAt = m.createdAt; repaintHeadFull(); } }
  else if (!late && (t.state === 'resolved' || t.archived)) { t.state = 'open'; t.archived = false; repaintHeadFull(); }
  // The live feed carries recipients but not their states: show them as updating, then read the real ones.
  if (!m.deliveries) { m.deliveries = (m.recipients || []).map((r) => ({ recipient: r, state: 'unknown' })); refreshDeliveriesSoon(); }
  const scroll = $('.tv-scroll', el.view);
  const col = $('#tv-col', el.view);
  if (!scroll || !col) return;
  const stick = viewShown() ? nearBottom(scroll) : !!(kept.find((k) => k.node === scroll) || {}).bottom;
  t.messages.push(m);
  t.messages.sort((a, b) => a.seq - b.seq);
  t.latestSeq = Math.max(t.latestSeq, m.seq);
  const c = card(m);
  c.classList.add('flash');
  col.insertBefore(c, [...col.querySelectorAll('.msg')].find((n) => Number(n.dataset.seq) > m.seq) || null);
  placeSince();
  loadInfoSoon();
  paintHead();
  const cnt = $('#tv-count', el.view);
  if (cnt) cnt.textContent = plural(threadCount(t), 'message', 'messages');
  if (stick) scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
  else { $('#newpill', el.view).hidden = false; announce('New messages in this thread'); }
}

/* ---------- popovers, menus, tooltips ---------- */
let openedPop = null;
/** On screen and able to take the focus. */
const shows = (n) => !!n && document.contains(n) && !n.closest('[inert], [hidden]') && n.getClientRects().length > 0;
/** The control focus goes back to: itself, the same one painted again since, else the page's first action. */
function comeBack(node) {
  const k = node && node.dataset && node.dataset.k;
  const first = (sel) => [...el.main.querySelectorAll(sel)].find(shows);
  const to = shows(node) ? node : (k && first('[data-k="' + CSS.escape(k) + '"]')) || first('.ph .btn-primary') || el.main;
  to.focus({ preventScroll: true });
}
/** True while the owner is still where this was asked: the same page, the same window. */
export const here = (node) => node.isConnected && !node.closest('[hidden], .layer:not(.open)');
/** One at a time: a second press while the first is being answered does nothing. */
export function once(fn) {
  let busy = false;
  return async (...args) => {
    if (busy) return;
    busy = true;
    try { return await fn(...args); } finally { busy = false; }
  };
}
function closePop(restore) {
  const p = openedPop;
  if (!p) return;
  openedPop = null;
  document.removeEventListener('mousedown', p.outside, true);
  window.removeEventListener('resize', p.away);
  if (p.anchor.tagName === 'BUTTON') p.anchor.setAttribute('aria-expanded', 'false');
  p.node.classList.add('out');
  setTimeout(() => p.node.remove(), reduced ? 0 : 90);
  if (restore) comeBack(p.anchor);
  if (p.onClose) p.onClose();
}
function placePop(node, anchor, align) {
  node.style.visibility = 'hidden';
  (anchor.closest('.layer') || el.main || document.body).append(node);
  const r = anchor.getBoundingClientRect();
  const w = node.offsetWidth;
  const hh = node.offsetHeight;
  let top = r.bottom + 6;
  let side = 'bottom';
  if (top + hh > innerHeight - 8) { if (r.top - 6 - hh > 8) { top = r.top - 6 - hh; side = 'top'; } else top = Math.max(8, innerHeight - 8 - hh); }
  const left = Math.max(8, Math.min(align === 'end' ? r.right - w : r.left, innerWidth - w - 8));
  Object.assign(node.style, { top: top + 'px', left: left + 'px', transformOrigin: (side === 'top' ? 'bottom ' : 'top ') + (align === 'end' ? 'right' : 'left'), visibility: '' });
  node.dataset.side = side;
}
/** Show `node` next to `anchor`. One at a time; outside click, Esc, resize close it and focus goes back. */
function openPop(node, anchor, o = {}) {
  if (openedPop && openedPop.anchor === anchor) { closePop(true); return null; }
  closePop(false);
  placePop(node, anchor, o.align);
  if (anchor.tagName === 'BUTTON') anchor.setAttribute('aria-expanded', 'true');
  const outside = (e) => { if (!node.contains(e.target) && !anchor.contains(e.target)) closePop(false); };
  const away = () => closePop(false);
  document.addEventListener('mousedown', outside, true);
  window.addEventListener('resize', away);
  openedPop = { node, anchor, outside, away, onClose: o.onClose, menu: !!o.menu };
  return node;
}
/** items: { label, sub, icon, dot, checked (radio), danger, disabled, kbd, run } or { sep: true } */
function openMenu(anchor, items, o = {}) {
  const node = h('div', { class: 'menu', role: 'menu', 'aria-label': o.label || null });
  items.forEach((it) => {
    if (it.sep) { node.append(h('div', { class: 'menu-sep', role: 'separator' })); return; }
    const radio = it.checked != null;
    node.append(h('button', { type: 'button', class: 'mi' + (it.danger ? ' danger' : ''), role: radio ? 'menuitemradio' : 'menuitem', tabindex: '-1', 'aria-checked': radio ? String(!!it.checked) : null, disabled: it.disabled || null,
      onclick: () => { closePop(true); if (it.run) it.run(); } },
      it.dot ? h('i', { class: 'mdot k-' + it.dot }) : it.icon ? icon(it.icon, 's') : null,
      h('span', { class: 'mi-t' }, h('span', { class: 'mi-l', text: it.label }), it.sub ? h('span', { class: 'mi-s', text: it.sub }) : null),
      it.kbd ? h('kbd', { text: it.kbd }) : null,
      it.checked ? icon('check', 's mi-ck') : null));
  });
  if (!openPop(node, anchor, { align: o.align, menu: true })) return;
  const live = [...node.querySelectorAll('.mi:not(:disabled)')];
  (node.querySelector('[aria-checked="true"]') || live[0] || node).focus({ preventScroll: true });
}
let taBuf = '';
let taTimer = 0;
/** Keys for the open menu (arrows, Home/End, type-ahead, Esc, Tab). Returns true when consumed. */
function menuKeys(e) {
  const p = openedPop;
  if (!p) return false;
  if (e.key === 'Escape') { e.preventDefault(); closePop(true); return true; }
  if (!p.menu) return false;
  const live = [...p.node.querySelectorAll('.mi:not(:disabled)')];
  const i = live.indexOf(document.activeElement);
  let n = null;
  if (e.key === 'ArrowDown') n = live[(i + 1) % live.length];
  else if (e.key === 'ArrowUp') n = live[(i - 1 + live.length) % live.length];
  else if (e.key === 'Home') n = live[0];
  else if (e.key === 'End') n = live[live.length - 1];
  else if (e.key === 'Tab') { closePop(false); return false; }
  else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && e.key !== ' ') {
    taBuf += e.key.toLowerCase();
    clearTimeout(taTimer); taTimer = setTimeout(() => { taBuf = ''; }, 600);
    const from = taBuf.length === 1 ? i + 1 : i;
    n = live.slice(from).concat(live.slice(0, from)).find((b) => b.textContent.trim().toLowerCase().startsWith(taBuf)) || null;
  } else return false;
  e.preventDefault();
  if (n) n.focus({ preventScroll: true });
  return true;
}
/** A free-form popover (role=dialog) holding arbitrary controls. */
function openPopover(anchor, kids, o = {}) {
  const node = h('div', { class: 'menu pop' + (o.cls ? ' ' + o.cls : ''), role: 'dialog', tabindex: '-1', 'aria-label': o.label }, kids);
  if (!openPop(node, anchor, o)) return;
  // A list is read first: focus starts on the panel, Tab goes into it.
  ((o.cls !== 'tv-pop' && node.querySelector('textarea, input, button')) || node).focus({ preventScroll: true });
}
/* Tooltip: icon buttons carry data-tip (or just an aria-label); shown on hover after a beat and at once on keyboard focus. */
const tipEl = h('div', { class: 'tip', role: 'tooltip', id: 'tip', hidden: true });
let tipFor = null;
let tipTimer = 0;
const tipText = (n) => n.dataset.tip || (n.classList.contains('icon-btn') ? n.getAttribute('aria-label') : null);
function showTip(n) {
  const t = tipText(n);
  if (!t || (openedPop && openedPop.anchor === n)) return;
  tipFor = n;
  tipEl.textContent = t;
  tipEl.hidden = false;
  const r = n.getBoundingClientRect();
  const w = tipEl.offsetWidth;
  const below = r.top < 44;
  Object.assign(tipEl.style, { left: Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)) + 'px', top: (below ? r.bottom + 6 : r.top - tipEl.offsetHeight - 6) + 'px', transformOrigin: below ? 'top center' : 'bottom center' });
  tipEl.classList.remove('in'); void tipEl.offsetWidth; tipEl.classList.add('in');
  n.setAttribute('aria-describedby', 'tip');
}
function hideTip() {
  clearTimeout(tipTimer);
  if (tipFor) tipFor.removeAttribute('aria-describedby');
  tipFor = null;
  tipEl.hidden = true;
}
function wireTips() {
  el.main.append(tipEl); // inside the main landmark so a visible tip never counts as stray page content
  const target = (e) => e.target.closest && e.target.closest('[data-tip], .icon-btn[aria-label]');
  document.addEventListener('mouseover', (e) => { const n = target(e); if (!n || n === tipFor) return; hideTip(); tipTimer = setTimeout(() => showTip(n), 350); });
  document.addEventListener('mouseout', (e) => { const n = target(e); if (n && !n.contains(e.relatedTarget)) hideTip(); });
  document.addEventListener('focusin', (e) => { const n = target(e); if (n && n.matches(':focus-visible')) showTip(n); else hideTip(); });
  document.addEventListener('focusout', hideTip);
  document.addEventListener('mousedown', hideTip, true);
  document.addEventListener('scroll', hideTip, true);
  // Any single-line value cut with an ellipsis (names, paths, subjects) shows its full text as a native title on hover.
  document.addEventListener('mouseover', (e) => {
    if (!e.target.closest || e.target.closest('[title], [data-tip]')) return;
    for (let n = e.target, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).textOverflow === 'ellipsis') { n.title = n.textContent.trim(); return; }
    }
  });
}

/* ---------- radio group (kind, verdict, settings) ---------- */
const isSendKey = (e) => e.key === 'Enter' && !e.isComposing && (e.metaKey || e.ctrlKey || (prefs.send === 'enter' && !e.shiftKey && !e.altKey));
export const sendHint = () => (prefs.send === 'enter' ? 'Enter' : MOD + ' Enter');

/* ---------- layers (palette, composer sheet, shortcuts) ---------- */
const layers = [];
let moves = 0; // how often the owner went somewhere
function openLayer(layer, focusEl, onClose) {
  if (layers.some((l) => l.el === layer)) return;
  closePop(false); hideTip();
  layer.hidden = false;
  void layer.offsetWidth;
  layer.classList.add('open');
  layers.push({ el: layer, opener: document.activeElement, onClose });
  if (focusEl) focusEl.focus();
}
function closeLayer(layer) {
  const i = layers.findIndex((l) => l.el === layer);
  if (i < 0) return;
  const [l] = layers.splice(i, 1);
  layer.classList.remove('open');
  setTimeout(() => { if (!layers.some((x) => x.el === layer)) layer.hidden = true; }, reduced ? 0 : 260);
  if (l.opener && l.opener !== document.body) comeBack(l.opener);
  if (l.onClose) l.onClose();
}
function trapTab(e, layer) {
  const f = [...layer.querySelectorAll('button:not([disabled]), input, textarea, [tabindex="0"]')].filter((n) => !n.closest('[hidden]') && n.offsetParent !== null);
  if (!f.length) return;
  const first = f[0];
  const last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

/* ---------- scrollbars: drawn only while a pane scrolls, or the pointer is at its bar ---------- */
function watchScrollbars() {
  const timers = new WeakMap();
  let held = null; // the pane whose bar the pointer is on
  const hold = (node) => {
    if (node === held) return;
    if (held) held.classList.remove('at-bar');
    held = node;
    if (held) held.classList.add('at-bar');
  };
  document.addEventListener('scroll', (e) => {
    const node = e.target === document ? document.documentElement : e.target;
    node.classList.add('scrolling');
    clearTimeout(timers.get(node));
    timers.set(node, setTimeout(() => node.classList.remove('scrolling'), 1000));
  }, { capture: true, passive: true });
  const scrolls = (overflow) => overflow === 'auto' || overflow === 'scroll';
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    let node = e.target;
    for (; node instanceof Element; node = node.parentElement) {
      const down = node.scrollHeight > node.clientHeight;
      const across = node.scrollWidth > node.clientWidth;
      if (!down && !across) continue;
      const box = node.getBoundingClientRect();
      const css = getComputedStyle(node);
      if ((down && box.right - e.clientX <= 14 && scrolls(css.overflowY)) || (across && box.bottom - e.clientY <= 14 && scrolls(css.overflowX))) break;
    }
    hold(node instanceof Element ? node : null);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => hold(null));
}

/* palette */
const pal = { items: [], active: 0, mode: 'normal', hits: [], q: '', kinds: new Set(), current: false, found: [], foundFor: '' };
function markText(snippet) {
  const out = [];
  String(snippet || '').split(/(\[[^\]]*\])/).forEach((part) => {
    if (part.length > 2 && part[0] === '[' && part[part.length - 1] === ']') out.push(h('mark', { text: part.slice(1, -1) }));
    else if (part) out.push(part);
  });
  return out;
}
function openPalette() {
  pal.mode = 'normal'; pal.q = '';
  el.palInput.value = '';
  buildPalette();
  palFilterVis();
  openLayer(el.palLayer, el.palInput);
}
function paletteItems(q) {
  const ql = q.trim().toLowerCase();
  const groups = [];
  if (ql) groups.push({ label: 'Messages', items: [{ icon: 'search', title: 'Search messages for \u201c' + q.trim() + '\u201d', sub: 'Full text, across every thread', run: () => runSearch(q.trim()), keep: true }] });
  const seen = new Set();
  const all = [];
  state.threads.forEach((t) => { seen.add(t.threadId); all.push({ id: t.threadId, name: t.name, first: t.first, lastAt: t.lastAt }); });
  if (state.inbox) {
    state.inbox.threads.forEach((t) => {
      if (seen.has(t.threadId)) return;
      const k = state.index.get(t.threadId);
      const m = (t.messages || [])[0];
      seen.add(t.threadId);
      all.push({ id: t.threadId, name: k && k.name, first: k ? k.first : (m ? m.firstLine : ''), lastAt: m ? m.createdAt : 0 });
    });
  }
  const th = all.filter((t) => !ql || (t.name || '').toLowerCase().includes(ql) || (t.first || '').toLowerCase().includes(ql) || ('t' + t.id) === ql);
  // What the broker found over the whole history, after the loaded matches.
  if (ql && pal.foundFor === ql) for (const t of pal.found) if (!th.some((x) => x.id === t.threadId)) th.push({ id: t.threadId, name: t.name, first: t.first, lastAt: t.lastAt });
  if (th.length) groups.push({ label: 'Threads', items: th.slice(0, ql ? 6 : 5).map((t) => ({ icon: 'message', title: t.name || t.first || '(no subject)', right: t.lastAt ? rel(t.lastAt) : '', run: () => openThread(t.id) })) });
  const gs = ql ? state.groups.filter((g) => g.name.toLowerCase().includes(ql.replace(/^@/, ''))).slice(0, 6) : [];
  if (gs.length) groups.push({ label: 'Groups', items: gs.map((g) => ({ icon: 'users', title: '@' + g.name, right: plural(g.members.length, 'member', 'members'), run: () => go('#/group/' + g.name) })) });
  const ppl = state.peers.filter((p) => !p.isOwner && (!ql || (p.handle + ' ' + (p.display || '')).toLowerCase().includes(ql))).sort((a, b) => PRES_ORDER[a.presence] - PRES_ORDER[b.presence]).slice(0, ql ? 6 : 4);
  if (ppl.length) groups.push({ label: 'People', items: ppl.map((p) => ({ icon: 'users', title: p.display || p.handle, sub: p.display ? p.handle : null, right: PRES_WORD[p.presence], run: () => go('#/session/' + p.handle) })) });
  const acts = [
    { icon: 'plus', title: 'New message', right: 'c', run: () => openComposer() },
    { icon: 'inbox', title: 'Waiting on you', right: 'g w', run: () => goView('waiting') },
    { icon: 'message', title: 'All threads', right: 'g a', run: () => goView('all') },
    ...PAGES.filter((x) => !x.parent).map((x) => ({ icon: x.icon, title: x.label, right: x.key ? 'g ' + x.key : '', run: () => go(x === chatPage ? chatHash : '#/' + x.id) })),
    { icon: state.themeDark ? 'sun' : 'moon', title: 'Switch theme', run: toggleTheme },
    { icon: 'keyboard', title: 'Keyboard shortcuts', right: '?', run: () => setTimeout(openKeys, 270) },
  ].filter((a) => !ql || a.title.toLowerCase().includes(ql));
  if (acts.length) groups.push({ label: 'Actions', items: acts });
  return groups;
}
function buildPalette() {
  let groups;
  if (pal.mode === 'hits') {
    groups = pal.hits.length ? [{ label: 'Messages matching \u201c' + pal.q + '\u201d', items: pal.hits.map((hit) => ({ icon: 'message', title: hit.firstLine || '(no subject)', snippet: hit.snippet, right: nameOf(hit.sender) + ' \u00b7 ' + rel(hit.createdAt), run: () => openThread(hit.threadId, { msg: hit.id }) })) }] : [];
  } else groups = paletteItems(el.palInput.value);
  pal.items = [];
  const parts = [];
  let gi = 0;
  for (const g of groups) {
    const gid = 'pal-g' + (gi++);
    parts.push(h('div', { class: 'pal-group', role: 'group', 'aria-labelledby': gid },
      h('div', { class: 'pal-label', id: gid, text: g.label }),
      g.items.map((it) => {
        const idx = pal.items.length;
        pal.items.push(it);
        return h('div', { class: 'pal-item', role: 'option', id: 'pal-opt-' + idx, 'aria-selected': 'false', 'data-i': idx, onmousedown: (e) => e.preventDefault(), onmousemove: () => { if (pal.active !== idx) setPalActive(idx, false); }, onclick: () => runPalItem(idx) },
          h('span', { class: 'pal-ic' }, icon(it.icon, 's')),
          h('span', { class: 'pal-t' }, h('b', { title: it.title, text: it.title }), it.snippet ? h('small', null, markText(it.snippet)) : (it.sub ? h('small', { text: it.sub }) : null)),
          it.right ? h('span', { class: 'pal-r', text: it.right }) : null);
      })));
  }
  if (!pal.items.length) parts.push(empty('search', pal.mode === 'hits' ? 'No messages match' : 'No results', pal.mode === 'hits' ? 'Try fewer or different words.' : 'Try a person, a thread subject or a command.'));
  el.palList.replaceChildren(...parts);
  // A listbox needs options; with none, the empty message is plain content.
  el.palList.setAttribute('role', pal.items.length ? 'listbox' : 'presentation');
  el.palInput.setAttribute('aria-expanded', pal.items.length ? 'true' : 'false');
  pal.active = 0;
  setPalActive(0, false);
}
function setPalActive(i, scroll) {
  if (!pal.items.length) { el.palInput.removeAttribute('aria-activedescendant'); return; }
  i = Math.max(0, Math.min(pal.items.length - 1, i));
  pal.active = i;
  el.palList.querySelectorAll('[role="option"]').forEach((o) => o.setAttribute('aria-selected', String(Number(o.dataset.i) === i)));
  el.palInput.setAttribute('aria-activedescendant', 'pal-opt-' + i);
  if (scroll) { const n = $('#pal-opt-' + i, el.palList); if (n) n.scrollIntoView({ block: 'nearest' }); }
}
function runPalItem(i) {
  const it = pal.items[i];
  if (!it) return;
  if (it.keep) { it.run(); return; }
  closeLayer(el.palLayer);
  setTimeout(it.run, 0);
}
const findThreads = debounce(async () => {
  const ql = el.palInput.value.trim().toLowerCase();
  if (!ql) return;
  await statusKnown;
  if (oldBroker()) return; // an old broker ignores the text and would answer with any thread
  try {
    const found = await api('/api/threads?limit=6&text=' + encodeURIComponent(ql));
    if (pal.mode !== 'normal' || el.palInput.value.trim().toLowerCase() !== ql) return;
    pal.found = found; pal.foundFor = ql;
    const at = pal.items[pal.active] && pal.items[pal.active].title;
    buildPalette();
    const i = pal.items.findIndex((x) => x.title === at);
    if (i > 0) setPalActive(i, false);
  } catch (_) { /* the loaded matches stay */ }
}, 150);
/** Filters apply to searches: shown once there is text to search for or results on screen. */
function palFilterVis() { el.palFilters.hidden = !(pal.mode === 'hits' || el.palInput.value.trim()); }
function buildPalFilters() {
  const paint = () => el.palFilters.querySelectorAll('[data-k]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === '__cur' ? pal.current : pal.kinds.has(b.dataset.k))));
  const change = () => { paint(); if (pal.mode === 'hits') runSearch(el.palInput.value.trim()); };
  el.palFilters.replaceChildren(
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Kinds' }, KINDS.map((k) => h('button', { type: 'button', class: 'chip', 'data-k': k, 'aria-pressed': 'false', onclick: () => { if (pal.kinds.has(k)) pal.kinds.delete(k); else pal.kinds.add(k); change(); } }, k))),
    h('button', { type: 'button', class: 'chip cur', 'data-k': '__cur', 'aria-pressed': 'false', title: 'Hide decisions that were replaced', onclick: () => { pal.current = !pal.current; change(); } }, 'Current decisions only'),
    h('span', { class: 'f-hint' }, 'Tip: from:name limits to one sender'));
}
async function runSearch(raw) {
  if (!raw) return;
  let q = raw;
  let sender = '';
  const fm = /(?:^|\s)from:(\S+)/i.exec(q);
  if (fm) { sender = fm[1]; q = q.replace(fm[0], ' ').trim(); }
  el.palList.replaceChildren(h('div', { class: 'sk-row' }, sk('60%', '14px'), sk('80%', '12px')));
  try {
    const qs = '&limit=20' + (pal.kinds.size ? '&kinds=' + [...pal.kinds].join(',') : '') + (sender ? '&sender=' + encodeURIComponent(sender) : '') + (pal.current ? '&current=1' : '');
    const data = q ? await api('/api/search?q=' + encodeURIComponent(q) + qs) : { hits: [] };
    if (el.palInput.value.trim() !== raw) return;
    pal.mode = 'hits'; pal.hits = data.hits || []; pal.q = q || raw;
    buildPalette();
    palFilterVis();
  } catch (e) { toast(e.message, 'err'); buildPalette(); }
}
function palKeys(e) {
  if (e.key === 'ArrowDown') { e.preventDefault(); setPalActive(pal.active + 1, true); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setPalActive(pal.active - 1, true); }
  else if (e.key === 'Enter') { e.preventDefault(); runPalItem(pal.active); }
}

/* recipient picker: peers (live first) and, optionally, groups */
let uid = 0;
function groupAv(cls) { return h('span', { class: 'av gi' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true' }, icon('users', 'xs')); }
function makePicker(cfg) {
  const id = 'pk' + (++uid);
  const input = h('input', { id: id + '-in', type: 'text', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': id + '-list', 'aria-autocomplete': 'list', 'aria-label': cfg.label || null, placeholder: cfg.placeholder || 'Type a name', autocomplete: 'off', spellcheck: 'false' });
  const list = h('div', { class: 'suggest', id: id + '-list', role: 'listbox', 'aria-label': cfg.groups ? 'People and groups' : 'People', hidden: true });
  const wrap = h('div', { class: 'picker' }, h('div', { class: 'to-box' }, cfg.chips || null, input), list);
  let items = [];
  let cur = 0;
  const hide = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const find = () => {
    const q = input.value.trim().toLowerCase();
    const ex = new Set(cfg.exclude());
    const ps = state.peers.filter((p) => !p.isOwner && !p.archived && !ex.has(p.handle) && (!q || (p.handle + ' ' + (p.display || '')).toLowerCase().includes(q)))
      .sort((a, b) => PRES_ORDER[a.presence] - PRES_ORDER[b.presence]).slice(0, cfg.groups ? 6 : 8).map((p) => ({ value: p.handle, peer: p }));
    const gs = cfg.groups ? state.groups.filter((g) => !ex.has('@' + g.name) && (!q || g.name.toLowerCase().includes(q.replace(/^@/, '')))).slice(0, 3).map((g) => ({ value: '@' + g.name, group: g })) : [];
    return ps.concat(gs);
  };
  const pick = (v) => { input.value = ''; hide(); cfg.onPick(v); };
  const mark = () => {
    list.querySelectorAll('[role="option"]').forEach((o, i) => o.setAttribute('aria-selected', String(i === cur)));
    input.setAttribute('aria-activedescendant', id + '-o' + cur);
  };
  const show = () => {
    items = find(); cur = 0;
    if (!items.length) { hide(); return; }
    list.replaceChildren(...items.map((it, i) => h('div', { class: 'opt', role: 'option', id: id + '-o' + i, 'aria-selected': String(i === 0), onmousedown: (e) => { e.preventDefault(); pick(it.value); } },
      it.peer
        ? [avatar(it.peer.handle, 's', it.peer.presence), h('span', { class: 'opt-name', text: it.peer.display || it.peer.handle }), h('span', { class: 'opt-sub', text: it.peer.display ? it.peer.handle : PRES_WORD[it.peer.presence] })]
        : [groupAv('s'), h('span', { class: 'opt-name', text: it.group.name }), h('span', { class: 'opt-sub', text: 'Group \u00b7 ' + plural(it.group.members.length, 'member', 'members') })])));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    mark();
  };
  input.addEventListener('input', () => { cfg.onError(''); show(); });
  input.addEventListener('focus', show);
  input.addEventListener('blur', hide);
  input.addEventListener('keydown', (e) => {
    const open = !list.hidden;
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) show(); else { cur = (cur + 1) % items.length; mark(); } }
    else if (e.key === 'ArrowUp' && open) { e.preventDefault(); cur = (cur - 1 + items.length) % items.length; mark(); }
    else if ((e.key === 'Enter' || e.key === 'Tab' || e.key === ',') && input.value.trim()) {
      const typed = input.value.trim().toLowerCase();
      const ex = new Set(cfg.exclude());
      const exact = state.peers.find((p) => !p.isOwner && !ex.has(p.handle) && (p.handle.toLowerCase() === typed || (p.display || '').toLowerCase() === typed))
        || (cfg.groups ? state.groups.find((g) => !ex.has(g.name) && g.name.toLowerCase() === typed) : null);
      const choice = exact ? { value: exact.handle || exact.name } : (open && items[cur]);
      e.preventDefault();
      if (choice) pick(choice.value);
      else cfg.onError('No one is called "' + input.value.trim() + '".');
    } else if (e.key === 'Backspace' && !input.value && cfg.onBackspace) cfg.onBackspace();
    else if (e.key === 'Escape' && open) { e.stopPropagation(); hide(); }
  });
  return { el: wrap, input, hide };
}

/* ---------- the message box: one composer and one toolbar, in the thread dock and in the New message window ---------- */
/* Drafts survive a reload and die with the tab. A thread's is kept under its id. A window's is kept under 'w:...' with
   `for` ('' is New message, else the recipients it was opened for) and `at`; the newest one for a place is shown first. */
const draftKey = (to) => 'to:' + to.map((x) => (isGroupName(x) ? '@' + x.replace(/^@/, '') : x)).sort().join();
let drafts = {};
try { drafts = JSON.parse(sessionStorage.getItem('murmur-drafts')) || {}; } catch (_) { /* nothing kept */ }
function keepDraft(k, d) {
  if (d) drafts[k] = d; else delete drafts[k];
  try { sessionStorage.setItem('murmur-drafts', JSON.stringify(drafts)); } catch (_) { /* private mode */ }
}
/** Signing out drops every draft, and whatever a send still under way would bring back. */
let signOuts = 0;
export function forgetDrafts() {
  signOuts++;
  if (state.dock) state.dock.restore({});
  for (const k of Object.keys(drafts)) keepDraft(k, null);
  el.toasts.querySelectorAll('.sticky').forEach((n) => n.remove());
  closeLayer(el.sheetLayer);
}
/** A failed message whose thread box holds newer text: it stays, across a reload too, until it is dismissed. */
function unsent(k) {
  if (signedOut()) return;
  const u = drafts[k];
  const n = h('div', { class: 'toast err sticky' }, icon('alert', 's'), h('span', { text: 'Not sent in "' + u.where + '": ' + u.why }),
    h('button', { type: 'button', class: 'text-btn', onclick: () => copyText(u.body, 'the unsent text') }, 'Copy text'),
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Dismiss', onclick: () => { n.remove(); keepDraft(k, null); } }, icon('x', 's')));
  clearDock();
  el.toasts.append(n);
}
function showKept() {
  el.toasts.querySelectorAll('.sticky').forEach((n) => n.remove());
  Object.keys(drafts).filter((k) => k.startsWith('u:')).forEach(unsent);
}
const MODE_HINT = { push: 'Wake them now', notify: 'They see it at their next turn', silent: 'Stored, no notice' };
const MODE_ICON = { push: 'bolt', notify: 'bell', silent: 'belloff' };
const MODE_LABEL = { push: 'Push', notify: 'Notify', silent: 'Silent' };
function makeComposer(cfg) {
  const id = 'cp' + (++uid);
  // cfg.to() is who it goes to while the owner has not chosen; `chosen` once they did.
  const c = { to: cfg.to().slice(), chosen: false, kind: null, mode: null, newTopic: false };
  const replying = () => (cfg.replying ? cfg.replying() : null);
  const change = () => { if (cfg.onChange) cfg.onChange(); };
  const chips = h('span', { class: 'to-chips' });
  const toErr = h('p', { class: 'err', role: 'alert' });
  const bodyErr = h('p', { class: 'err', role: 'alert' });
  const replErr = h('p', { class: 'err', role: 'alert' });
  const notify = () => { cfg.button.disabled = !valid(); };
  const archivedLine = h('p', { class: 'hint-l archived-l', role: 'status', hidden: true });
  /** Naming an archived session brings it back: say so. */
  const note = (to) => {
    const names = to.filter(isArchived).map(nameOf);
    archivedLine.hidden = !names.length;
    archivedLine.textContent = names.length ? names.join(', ') + (names.length > 1 ? ' are archived. Sending brings them back.' : ' is archived. Sending brings it back.') : '';
  };
  const drawTo = () => {
    note(c.to);
    chips.replaceChildren(...c.to.map((hd) => h('span', { class: 'to-chip' }, isGroupName(hd) ? groupAv() : avatar(hd), nameOf(hd),
      h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(hd), onclick: () => { c.to = c.to.filter((x) => x !== hd); choose(); picker.input.focus(); } }, icon('x', 'xs')))));
    paintTopic();
    notify();
  };
  const choose = () => { c.chosen = true; drawTo(); change(); };
  /** The default moved (groups arrived, somebody joined): only the chips change, never the text or the focus. */
  const follow = () => {
    if (!c.chosen && cfg.to().join() !== c.to.join()) { c.to = cfg.to().slice(); drawTo(); } else notify();
  };
  const picker = makePicker({ chips, exclude: () => c.to, groups: true, onError: (m) => { toErr.textContent = m; },
    onPick: (v) => { if (!c.to.includes(v)) c.to.push(v); toErr.textContent = ''; choose(); },
    onBackspace: () => { if (c.to.length) { c.to.pop(); choose(); } } });
  const body = h('textarea', { id: id + '-body', rows: cfg.rows, 'aria-label': cfg.bodyLabel || 'Message', placeholder: cfg.placeholder || 'Write plainly. Blank lines make paragraphs.' });
  const dflt = () => (c.kind === 'fyi' || c.kind === 'status' ? 'notify' : prefs.mode);
  const effMode = () => c.mode || dflt();
  const refs = h('textarea', { id: id + '-refs', class: 'sm', rows: 2, 'aria-label': 'References', placeholder: 'Paths or message ids, separated by commas or new lines' });
  const repl = h('input', { id: id + '-repl', type: 'text', 'aria-label': 'Replaces decision', placeholder: 'm123', autocomplete: 'off', spellcheck: 'false' });
  const replField = h('div', { class: 'field', hidden: true }, h('label', { for: repl.id, text: 'Replaces decision' }), repl, replErr);
  // A reply takes its delivery and its place from the message it answers.
  function paintMore() {
    replField.hidden = !!replying() || !(c.kind === 'decision' || c.kind === 'pivot');
    change();
  }
  /* Addressing one group continues that group's conversation; "New topic" starts a separate thread. */
  const soloGroup = () => (!cfg.threadId && c.to.length === 1 && isGroupName(c.to[0]) ? c.to[0].replace(/^@/, '') : null);
  const topicHint = h('p', { class: 'hint-l', id: id + '-th' });
  const topicSw = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-checked': 'false', 'aria-label': 'New topic', 'aria-describedby': id + '-th' }, h('i', { class: 'sw-k' }));
  topicSw.addEventListener('click', () => { c.newTopic = !c.newTopic; paintTopic(); change(); });
  const topicField = h('div', { class: 'field topic', hidden: true }, h('div', { class: 'sw-row' }, h('span', { class: 'label', text: 'New topic' }), topicSw), topicHint);
  function paintTopic() {
    const g = soloGroup();
    topicField.hidden = !g;
    if (!g) c.newTopic = false;
    topicSw.setAttribute('aria-checked', String(c.newTopic));
    topicHint.textContent = g ? (c.newTopic ? 'Starts a separate thread for @' + g + '.' : 'Continues the @' + g + ' conversation.') : '';
  }
  function valid() {
    const r = replying();
    const text = body.value.trim();
    if (r) return !!text && !(r.verdict === 'choice' && BARE.test(text));
    if (cfg.pending && !c.chosen && cfg.pending()) return false;
    return c.to.length > 0 && text.length > 0;
  }
  async function send() {
    if (!valid()) return;
    bodyErr.textContent = ''; replErr.textContent = '';
    const r = replying();
    let text = body.value;
    if (r && r.verdict && !new RegExp('^\\s*' + KEYWORD[r.verdict], 'i').test(text)) text = KEYWORD[r.verdict] + ' ' + text;
    const payload = r ? { messageId: r.id, body: text } : { to: c.to.slice(), body: text };
    if (r && r.verdict) payload.verdict = r.verdict;
    if (c.kind) payload.kind = c.kind;
    const refList = refs.value.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);
    if (refList.length) payload.references = refList;
    if (!r) {
      if (soloGroup() && c.newTopic) payload.newThread = true;
      if (cfg.threadId) payload.threadId = cfg.threadId;
      if (c.mode) payload.mode = c.mode;
      if (!replField.hidden && repl.value.trim()) {
        const mm = /^m?(\d+)$/i.exec(repl.value.trim());
        if (!mm) { replErr.textContent = 'Use a message id like m123.'; setTimeout(() => api2.showRefs(), 0); return; } // after the click, which closes popovers
        payload.supersedes = Number(mm[1]);
      }
    }
    // The message leaves the box now; what the owner does next is a new one.
    const epoch = signOuts;
    const job = cfg.take(save());
    let res;
    try { res = await api(r ? '/api/reply' : '/api/send', { method: 'POST', body: payload }); } catch (e) {
      if (epoch === signOuts) job.fail(e.code === 'broker_down' ? KEPT : e.code === 'network' ? UNSURE : e.message);
      return;
    }
    if (epoch === signOuts) await job.done(res, payload, r);
  }
  /** What a draft keeps, and how it comes back. */
  const save = () => ({ body: body.value, kind: c.kind, mode: c.mode, refs: refs.value, repl: repl.value, newTopic: c.newTopic,
    reply: replying(), to: c.chosen ? c.to.slice() : null, error: bodyErr.textContent });
  function load(d) {
    body.value = d.body || ''; body.style.height = ''; refs.value = d.refs || ''; repl.value = d.repl || '';
    c.kind = d.kind || null; c.mode = d.mode || null; c.newTopic = !!d.newTopic;
    c.chosen = !!d.to; c.to = (d.to || cfg.to()).slice();
    bodyErr.textContent = d.error || ''; replErr.textContent = '';
    drawTo(); paintMore();
  }
  body.addEventListener('input', () => { autogrow(body, cfg.dock ? Math.round(innerHeight * 0.4) : 560); bodyErr.textContent = ''; notify(); change(); });
  for (const n of [refs, repl]) n.addEventListener('input', change);
  for (const n of [body, refs, repl]) n.addEventListener('keydown', (e) => { if (isSendKey(e)) { e.preventDefault(); send(); } });
  cfg.button.addEventListener('click', send);
  const api2 = { c, note, archivedLine, picker, toErr, bodyErr, body, topicField, send, valid, notify, follow, save, load, paintMore, refs, repl, replField, effMode, setKind: (v) => { c.kind = v; paintMore(); notify(); }, setMode: (v) => { c.mode = v; paintMore(); }, showRefs: () => {} };
  drawTo(); paintMore();
  return api2;
}
const sendButton = () => h('button', { type: 'button', class: 'send-btn', disabled: true }, icon('send', 's'), h('span', { text: 'Send' }));
/** Kind, Delivery, References, the send key and Send. */
function makeToolbar(m, send, onClose) {
  const tool = (label, popup, onclick) => h('button', { type: 'button', class: 'tb', 'aria-label': label, 'aria-haspopup': popup, 'aria-expanded': 'false', onclick });
  const kindBtn = tool('Kind', 'menu', (e) => openMenu(e.currentTarget,
    [{ label: 'No kind', dot: 'none', checked: !m.c.kind, run: () => m.setKind(null) }].concat(KINDS.map((k) => ({ label: k, dot: k, checked: m.c.kind === k, run: () => m.setKind(k) }))), { label: 'Kind' }));
  const modeBtn = tool('Delivery', 'menu', (e) => openMenu(e.currentTarget,
    ['push', 'notify', 'silent'].map((v) => ({ label: MODE_LABEL[v], sub: MODE_HINT[v], icon: MODE_ICON[v], checked: m.effMode() === v, run: () => m.setMode(v) })), { label: 'Delivery' }));
  const refsBtn = tool('References', 'dialog', (e) => openPopover(e.currentTarget, [
    h('div', { class: 'field' }, h('label', { for: m.refs.id, text: 'References' }), m.refs, h('p', { class: 'hint-l', text: 'Paths or message ids, separated by commas or new lines.' })),
    m.replField,
  ], { label: 'References', onClose }));
  m.showRefs = () => { if (refsBtn.getAttribute('aria-expanded') !== 'true') refsBtn.click(); m.repl.focus(); };
  const hint = h('span', { class: 'dock-hint' }, h('kbd', { 'data-sendkbd': '1', text: sendHint() }), h('span', { text: 'to send' }));
  const paint = () => {
    const k = m.c.kind;
    kindBtn.replaceChildren(k ? h('i', { class: 'mdot k-' + k }) : icon('tag', 's'), h('span', { class: 'tb-l', text: k || 'Kind' }));
    kindBtn.classList.toggle('on', !!k);
    kindBtn.setAttribute('aria-label', 'Kind: ' + (k || 'none'));
    const ev = m.effMode();
    modeBtn.replaceChildren(...[icon(MODE_ICON[ev], 's'), m.c.mode ? h('span', { class: 'tb-l tb-ml', text: MODE_LABEL[ev] }) : null].filter(Boolean));
    modeBtn.classList.toggle('on', !!m.c.mode);
    modeBtn.setAttribute('aria-label', 'Delivery: ' + MODE_LABEL[ev] + '. ' + MODE_HINT[ev]);
    modeBtn.dataset.tip = MODE_LABEL[ev] + ': ' + MODE_HINT[ev];
    const nrefs = m.refs.value.split(/[,\n]+/).filter((x) => x.trim()).length + (!m.replField.hidden && m.repl.value.trim() ? 1 : 0);
    refsBtn.replaceChildren(...[icon('link', 's'), nrefs ? h('span', { class: 'tb-n num', text: String(nrefs) }) : null].filter(Boolean));
    refsBtn.classList.toggle('on', nrefs > 0);
    refsBtn.setAttribute('aria-label', 'References' + (nrefs ? ': ' + nrefs : ''));
    refsBtn.dataset.tip = 'References';
  };
  return { el: h('div', { class: 'dock-bar' }, kindBtn, modeBtn, refsBtn, h('span', { class: 'spacer' }), hint, send), paint, modeBtn };
}

/* new-message window */
// Nobody is gone before the groups and the people are known.
const gone = (x) => (isGroupName(x) ? state.groupsSeen && !state.groups.some((g) => '@' + g.name === x) : state.peers.length > 0 && !state.peers.some((p) => p.handle === x));
function openComposer(o = {}) {
  const forKey = o.to ? draftKey(o.to) : '';
  // New message also takes over a draft whose recipient is no longer there to be asked for.
  const mine = Object.keys(drafts).filter((k) => k.startsWith('w:') && (drafts[k].for === forKey || (!forKey && drafts[k].for.slice(3).split(',').some(gone))))
    .sort((a, b) => drafts[b].at - drafts[a].at);
  const slot = mine[0] || 'w:' + Date.now() + '.' + (++uid);
  const kept = drafts[slot] || {};
  let owner = kept.for || forKey;
  const send = sendButton();
  const shown = () => el.sheetBody.contains(send) && el.sheetLayer.classList.contains('open');
  const lock = (on) => { for (const n of el.sheetBody.children) n.inert = on; };
  let tools = null;
  let sending = false;
  const dirty = () => !!(m.body.value || m.refs.value || m.c.kind || m.c.mode) || m.c.to.join() !== (o.to || []).join();
  const changed = () => {
    if (!tools) return;
    tools.paint();
    if (sending) return;
    // Once the recipients change, the draft is New message's.
    if (owner && draftKey(m.c.to) !== owner) owner = '';
    keepDraft(slot, dirty() ? Object.assign(m.save(), { to: m.c.to.slice(), for: owner, at: Date.now() }) : null);
  };
  const m = makeComposer({
    to: () => o.to || [], rows: 5, button: send, onChange: () => changed(), placeholder: 'Start with the headline. Blank lines make paragraphs.',
    take: (d) => {
      const at = Date.now();
      const to = m.c.to.slice();
      const had = document.activeElement; // inert drops it
      sending = true;
      keepDraft(slot, null);
      closePop(false);
      lock(true);
      send.disabled = true;
      return {
        done: (res, payload) => {
          toast('Sent to ' + fmtN((res.deliveries && res.deliveries.length) || payload.to.length));
          leftOutNotice(res);
          refreshSoon();
          if (!shown()) { if (res.continues) wentOnLink(res.threadId); return; }
          tools = null;
          closeLayer(el.sheetLayer);
          openThread(res.threadId);
          if (res.continues) toast(WENT_ON, 'info');
        },
        fail: (why) => {
          if (shown()) {
            sending = false;
            lock(false); m.bodyErr.textContent = why; m.notify(); changed();
            if (document.activeElement === document.body) (el.sheetBody.contains(had) ? had : m.body).focus();
            return;
          }
          // The owner has moved on: nothing on screen changes, New message holds it.
          keepDraft(slot, Object.assign(d, { to, for: '', at, error: why }));
          toast('Not sent to ' + to.map(nameOf).join(', ') + ', kept under New message: ' + why, 'err');
        },
      };
    },
  });
  m.picker.input.placeholder = 'People or groups';
  m.body.classList.add('cm-ta');
  m.load(Object.assign({}, kept, { to: kept.to || o.to }));
  tools = makeToolbar(m, send, () => changed());
  tools.paint();
  el.sheetBody.replaceChildren(...[
    o.ctx ? h('p', { class: 'sheet-ctx', text: o.ctx }) : null,
    h('div', { class: 'cm-to' }, h('label', { class: 'to-lbl', for: m.picker.input.id, text: 'To' }), m.picker.el),
    m.toErr, m.archivedLine, m.topicField, m.body, m.bodyErr, tools.el].filter(Boolean));
  for (const n of el.sheetBody.children) n.inert = false;
  openLayer(el.sheetLayer, m.c.to.length ? m.body : m.picker.input);
  if (m.body.value) autogrow(m.body, 560);
}

/* docked message box at the foot of the thread view: one surface, recipients on a quiet line above the text,
   a toolbar of popover menus below it. A reply uses the same box, with a line that says what it answers. */
function buildDock(t) {
  const send = sendButton();
  const kept = drafts[t.id] || {};
  let reply = kept.reply || null;
  let toOpen = false;
  let tools = null;
  const qLabel = h('span', { class: 'q-label' });
  const qVerdicts = h('div', { class: 'q-verdicts' });
  const quote = h('div', { class: 'quote', hidden: true }, qLabel, qVerdicts,
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Stop replying', onclick: () => dropReply(false) }, icon('x', 's')));
  const msgOf = () => t.messages.find((x) => x.id === reply.id);
  const waiting = () => { const msg = msgOf(); return msg ? isWaiting(msg) : reply.waiting; };
  const occupied = (d) => !!(d && (d.body || d.refs || d.kind || d.mode || d.reply || d.to));
  const waitLine = h('p', { class: 'wait-line', role: 'status', hidden: true, text: 'Send is off until the groups have loaded.' });
  const save = () => { const d = m.save(); keepDraft(t.id, occupied(d) ? d : null); };
  // A continued thread's box stays addressed to the group that went on.
  const boxGroup = () => groupOfThread(t.chainEnd || t.id);
  // Why Send is off, only once it has been off for a second.
  let late = false;
  if (!state.groupsSeen) setTimeout(() => { late = true; paint(); }, 1000);
  const paint = () => {
    if (!tools) return;
    m.follow();
    waitLine.hidden = !late || !!(reply || m.c.chosen || state.groupsSeen);
    const g = boxGroup();
    m.body.placeholder = g ? 'Message @' + g.name : 'Reply in this thread';
    tools.paint();
    tools.modeBtn.hidden = !!reply;
    const label = reply ? (waiting() ? 'Send and mark done' : 'Send reply') : 'Send';
    send.lastChild.textContent = label;
    const to = reply ? reply.to || [reply.sender] : m.c.to;
    m.note(to);
    const names = to.map(nameOf);
    const gone = to.length || m.c.chosen ? [] : threadParticipants(t).filter(isArchived).map(nameOf);
    const none = reply ? 'Nobody is waiting for it. It stays in the thread.' : gone.length ? gone.join(', ') + (gone.length > 1 ? ' are' : ' is') + ' archived. Add a recipient.' : 'Add recipients';
    toSum.disabled = !!reply;
    toSum.replaceChildren(...[h('span', { class: 'to-lbl', text: 'To' }),
      to.length ? h('span', { class: 'stack' }, to.slice(0, 3).map((x) => (isGroupName(x) ? groupAv('s') : avatar(x)))) : null,
      h('span', { class: 'to-names' + (to.length ? '' : ' muted'), title: names.join(', ') || null, text: !to.length ? none : reply ? names.join(', ') : names.slice(0, 3).join(', ') + (names.length > 3 ? ' +' + (names.length - 3) : '') }),
      reply ? null : icon('down', 'xs'), reply ? null : h('span', { class: 'sr-only', text: ', edit recipients' })].filter(Boolean));
    if (reply ? toOpen : !to.length && !toOpen && m.c.chosen) setTo(!reply);
  };
  const changed = () => { if (tools) { paint(); save(); } };
  const m = makeComposer({
    dock: true, button: send, threadId: t.id, rows: 1, bodyLabel: 'Reply in this thread',
    to: () => { const g = boxGroup(); return g ? ['@' + g.name] : threadParticipants(t).filter((x) => x !== state.owner && !isArchived(x)); },
    // A thread may be a group's conversation: nothing goes to single participants before the groups are known.
    pending: () => !state.groupsSeen || !!(t.continuedBy && !t.chainEnd),
    replying: () => reply,
    onChange: () => changed(),
    take: (d) => {
      restore({});
      const at = $('.tv-scroll', el.view).scrollTop;
      return { done: (res, payload, r) => done(res, payload, r, at), fail: (why) => giveBack(d, why) };
    },
  });
  /** Puts a draft in the box, reply line and all. */
  function restore(d) {
    reply = d.reply || null;
    if (reply) showReply(); else quote.hidden = true;
    m.load(d);
    if (m.body.value) requestAnimationFrame(() => autogrow(m.body, Math.round(innerHeight * 0.4)));
  }
  /** A failed send goes back to this thread's box, wherever the owner is, unless something newer is there. */
  function giveBack(d, why) {
    const box = state.dock && state.dock.id === t.id ? state.dock : null;
    if (box ? box.touched() : occupied(drafts[t.id])) {
      const k = 'u:' + Date.now() + '.' + (++uid);
      keepDraft(k, { body: d.body, why, where: subjectParts(t.name, threadSubject(t)).text || 't' + t.id });
      unsent(k);
      return;
    }
    const back = Object.assign(d, { error: why });
    keepDraft(t.id, back);
    if (box) box.restore(back);
    if (!box || !viewShown()) toast('Not sent: ' + why, 'err');
  }
  async function done(res, payload, r, at) {
    const msg = r && t.messages.find((x) => x.id === r.id);
    const owed = !!r && (msg ? isWaiting(msg) : r.waiting);
    if (!r) toast('Sent to ' + fmtN((res.deliveries && res.deliveries.length) || payload.to.length));
    else if (!owed) toast('Reply sent');
    else try { await markDone([r.id], { quiet: true, lenient: true }); toast('Replied and marked done'); } catch (e) { toast('Replied, but could not mark done: ' + e.message, 'err'); }
    leftOutNotice(res);
    refreshSoon();
    // A reply stays with its question, so only a send of its own can have landed elsewhere.
    if (!r && res.continues && res.threadId !== t.id) return wentOn(res.threadId, at);
    const now = state.thread;
    if (!now || now.id !== t.id) return;
    const sc = $('.tv-scroll', el.view);
    // The thread goes to its end only for an owner who is there and has not scrolled since the press.
    const stayed = () => viewShown() && state.thread === now && sc.scrollTop === at;
    if (now.mode !== 'latest') {
      // Opened by a message link: only the messages are replaced, never the page or the box.
      if (!stayed() || openedPop || sc.contains(document.activeElement)) return;
      const data = await api('/api/thread?threadId=' + t.id + '&full=1').catch(() => null);
      if (!data || !stayed()) return;
      const messages = data.messages.slice().sort((a, b) => a.seq - b.seq);
      Object.assign(now, { messages, latestSeq: data.latestSeq, omitted: data.omitted || 0, mode: 'latest', topSeq: messages.length ? messages[0].seq : 0, hasEarlier: (data.omitted || 0) > 0 });
      messages.forEach(noteMessage);
      renderCards();
      paintHead();
    } else {
      await syncThread();
      refreshDeliveries();
      if (!stayed()) return;
    }
    sc.scrollTop = sc.scrollHeight;
  }
  /** The thread was full. The owner who is still waiting here goes along; a busy one, or one who moved on, gets a link. */
  async function wentOn(to, at) {
    if (viewShown() && state.sel === to) return toast(WENT_ON, 'info'); // the stream showed it before the answer
    const sc = $('.tv-scroll', el.view);
    const waiting = viewShown() && state.thread === t && state.sel === t.id && sc && sc.scrollTop === at && !m.body.value && !$('.layer.open');
    if (!waiting) return wentOnLink(to);
    toast(WENT_ON, 'info');
    state.focusBox = to;
    if (page === chatPage) return openThread(to);
    await loadGroups();
    refreshPage();
  }
  m.body.classList.add('dock-ta', 'grow');

  const editorId = 'dk-to-' + t.id;
  const toSum = h('button', { type: 'button', class: 'to-sum', 'aria-expanded': 'false', 'aria-controls': editorId });
  const editor = h('div', { class: 'collapse' }, h('div', { class: 'collapse-in', id: editorId }, m.picker.el, m.toErr));
  const setTo = (open) => {
    toOpen = open;
    toSum.setAttribute('aria-expanded', String(open));
    editor.classList.toggle('open', open);
    editor.firstChild.inert = !open;
    if (open) setTimeout(() => m.picker.input.focus({ preventScroll: true }), 30);
  };
  toSum.addEventListener('click', () => setTo(!toOpen));
  editor.firstChild.addEventListener('keydown', (e) => { if (e.key === 'Escape' && toOpen) { e.stopPropagation(); setTo(false); toSum.focus(); } });

  /* the reply line */
  function setVerdict(v) {
    reply.verdict = v;
    if (BARE.test(m.body.value)) { m.body.value = reply.prefill = v ? KEYWORD[v] + ' ' : ''; }
    m.notify(); save();
  }
  function showReply() {
    quote.hidden = false;
    qLabel.textContent = 'Replying to ' + nameOf(reply.sender) + ', m' + reply.id;
    const opts = [{ value: null, label: 'No verdict' }].concat(VERDICTS.filter((v) => v !== 'choice' || reply.canChoice).map((v) => ({ value: v, label: v })));
    qVerdicts.replaceChildren(radioGroup(opts, reply.verdict, setVerdict, 'Verdict'));
  }
  async function askWho() {
    const r = reply;
    try {
      const res = await api('/api/thread?threadId=' + t.id + '&messageId=' + r.id);
      // An older broker does not say who: the sender it is.
      r.to = res.replyTo || [r.sender];
      if (reply === r) { paint(); save(); }
    } catch (_) { /* the sender stays */ }
  }
  function setReply(msg, o = {}) {
    // Text the owner typed stays; an empty box or an untouched prefilled word takes the new one.
    const untouched = !m.body.value || (!!reply && m.body.value === reply.prefill);
    const text = String(msg.body || '');
    reply = { id: msg.id, sender: msg.sender, waiting: isWaiting(msg), canChoice: msg.kind === 'question' || /^\s*CHOICE\b/i.test(text) || /CHOICE\s*</.test(text), verdict: o.verdict || null, prefill: untouched ? o.prefill || '' : '', to: null };
    if (untouched) m.body.value = reply.prefill;
    setTo(false); showReply(); m.paintMore(); m.notify();
    autogrow(m.body, Math.round(innerHeight * 0.4));
    askWho();
    const c = $('#m-' + msg.id, el.view);
    if (c) c.scrollIntoView({ block: 'nearest' });
    m.body.focus();
    m.body.setSelectionRange(m.body.value.length, m.body.value.length);
  }
  /** Escape or X: the box writes to the thread again, with the typed text kept. */
  function dropReply(toMessage) {
    const was = reply;
    if (!was) return;
    reply = null; quote.hidden = true;
    if (m.body.value === was.prefill) m.body.value = '';
    m.paintMore(); m.notify(); autogrow(m.body, Math.round(innerHeight * 0.4));
    const b = toMessage && $('#m-' + was.id + ' .msg-acts button', el.view);
    (b || m.body).focus();
  }
  for (const n of [m.body, quote]) n.addEventListener('keydown', (e) => { if (e.key === 'Escape' && reply) { e.preventDefault(); e.stopPropagation(); dropReply(true); } });

  tools = makeToolbar(m, send, paint);
  restore(kept);
  if (reply) askWho();
  setTo(!reply && m.c.to.length === 0);
  paint();
  // An open recipient list counts as touched: a failed message must not change the names under it.
  state.dock = { id: t.id, reply: setReply, paint, touched: () => toOpen || occupied(m.save()), chosen: () => m.c.chosen || !!reply, restore: (d) => { restore(d); paint(); } };
  const node = h('div', { class: 'dock' }, h('div', { class: 'dock-in' },
    h('div', { class: 'dock-surface' },
      quote, h('div', { class: 'dock-to' }, toSum), editor,
      m.archivedLine, m.body, m.bodyErr, waitLine, tools.el)));
  new ResizeObserver(clearDock).observe(node);
  return node;
}

/* confirm dialog (destructive actions) */
export function confirmDialog(o) {
  return new Promise((resolve) => {
    let ok = false;
    let open = true;
    const show = (x) => {
      el.confirmTitle.textContent = x.title;
      el.confirmText.textContent = x.text;
      el.confirmOk.textContent = x.confirmLabel || 'Confirm';
      el.confirmOk.disabled = !!x.off;
    };
    show(o);
    el.confirmOk.onclick = async () => {
      if (o.check) {
        el.confirmOk.disabled = true;
        let now;
        try { now = await o.check(); } catch (e) { toast(e.message, 'err'); el.confirmOk.disabled = false; return; }
        if (!open) return;
        if (now) { show(now); el.confirmCancel.focus(); return; }
        el.confirmOk.disabled = false;
      }
      ok = true; closeLayer(el.confirmLayer);
    };
    el.confirmCancel.onclick = () => closeLayer(el.confirmLayer);
    openLayer(el.confirmLayer, el.confirmCancel, () => { open = false; resolve(ok); });
  });
}
/**
 * The window before what cannot be undone. read() says what it would do now:
 * { id, title, text, confirmLabel, off }. It is read again on the press; if it is
 * not what the window said, the window stays and shows that instead. Resolves to
 * what was agreed to, or null.
 */
export async function confirmFresh(read) {
  return (await ask(read)) || null;
}
// One at a time, from the press until the window closes: two confirm windows would share one set of buttons.
const ask = once(async (read) => {
  const said = (x) => JSON.stringify([x.id, x.title, x.text, x.off]);
  const at = moves;
  const open = layers.length;
  let seen = await read();
  // The owner has gone elsewhere or opened something else: no window over that.
  if (at !== moves || layers.length > open) return null;
  const ok = await confirmDialog(Object.assign({}, seen, {
    check: async () => {
      const now = await read();
      if (said(now) === said(seen)) return null;
      seen = now;
      return Object.assign({}, now, { text: now.text + ' This changed while the window was open.' });
    },
  }));
  return ok ? seen : null;
});

/* groups */
export async function groupCall(action, name, members, more) {
  // A broker of 0.6.0 ignores the members of a create, so they are added right after.
  let r = await api('/api/groups', { method: 'POST', body: Object.assign({ action, name }, action !== 'create' && members ? { members } : {}, more) });
  if (action === 'create' && members && members.length) r = await api('/api/groups', { method: 'POST', body: { action: 'add', name, members } });
  await loadGroups();
  return r;
}

/* settings sheet */
export function setThemePref(v) {
  lsSet('murmur-theme', v === 'system' ? null : v);
  const next = v === 'system' ? (mqDark.matches ? 'dark' : 'light') : v;
  const set = () => { root.dataset.theme = next; paintTheme(); };
  if (next === root.dataset.theme) { set(); return; }
  spread(set);
}
export function paintSendHints() {
  document.querySelectorAll('[data-sendkbd]').forEach((k) => { k.textContent = sendHint(); });
}
/* shortcuts dialog */
const KEYS = [
  [['j', 'k'], 'Next and previous thread'], [['Enter'], 'Open the focused thread'], [['x'], 'Select or deselect a thread'], [['Shift', 'R'], 'Resolve the selected or open thread'], [['Shift', 'E'], 'Archive the selected or open thread'],
  [['r'], 'Reply to the last message'], [['c'], 'New message'], [['e'], 'Mark the open thread done'], [['a'], 'Approve the newest waiting message'],
  [['g', 'c'], 'Chat'], [['g', 'r'], 'Groups'], [['g', 's'], 'Sessions'], [['g', 'w'], 'Waiting on you'], [['g', 'a'], 'All threads'], [[MOD, 'K'], 'Search and commands'], [['/'], 'Search and commands'], [['?'], 'This dialog'], [['Esc'], 'Close the top layer'],
];
export function openKeys() {
  el.keysList.replaceChildren(...KEYS.flatMap(([ks, d]) => [h('dt', null, ks.map((k) => h('kbd', { text: k }))), h('dd', { text: d })]));
  openLayer(el.keysLayer, el.keysClose);
}

/* ---------- narrow sidebar ---------- */
const mqNarrow = window.matchMedia('(max-width: 1023.98px)');
function syncSide() { el.side.inert = el.side.hidden || (mqNarrow.matches && !el.app.classList.contains('nav-open')); }
function openNav() { el.app.classList.add('nav-open'); el.menuBtn.setAttribute('aria-expanded', 'true'); syncSide(); el.peerFilter.focus(); }
function closeNav() { el.app.classList.remove('nav-open'); el.menuBtn.setAttribute('aria-expanded', 'false'); syncSide(); }

/* ---------- theme ---------- */
function paintTheme() {
  const dark = root.dataset.theme === 'dark';
  state.themeDark = dark;
  el.themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon'));
  el.themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  const tp = $('[role="radiogroup"][aria-label="Theme"]');
  if (tp && tp.set) tp.set(themePref());
}
/* While a view transition runs Chrome hands every click to the root: end it and press what was under the pointer. */
let moving = null;
function lands(t) {
  moving = t;
  t.finished.catch(() => {}).then(() => { if (moving === t) moving = null; });
}
function clickThrough(e) {
  const t = moving;
  if (!t || e.target !== root) return;
  t.skipTransition();
  t.finished.catch(() => {}).then(() => {
    const at = document.elementFromPoint(e.clientX, e.clientY);
    const hit = at && at.closest('button, a[href], input, textarea, [role="option"]');
    if (hit) { hit.focus(); hit.click(); }
  });
}
/** A change of theme spreads from the control that asked for it. */
function spread(change) {
  if (reduced || !document.startViewTransition || root.classList.contains('theme-wave')) { change(); return; }
  const at = (document.activeElement && document.activeElement !== document.body && document.activeElement.offsetParent ? document.activeElement : el.themeBtn).getBoundingClientRect();
  root.style.setProperty('--tx', (at.left + at.width / 2) + 'px');
  root.style.setProperty('--ty', (at.top + at.height / 2) + 'px');
  root.classList.add('theme-wave');
  const t = document.startViewTransition(change);
  lands(t);
  t.ready.catch(() => {});
  t.finished.catch(() => {}).then(() => root.classList.remove('theme-wave'));
}
function toggleTheme() {
  spread(() => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('murmur-theme', root.dataset.theme); } catch (_) { /* ignore */ }
    paintTheme();
  });
}

/* ---------- live stream ---------- */
// The stream is back, so "the broker is not running" is no longer true; the typed text stays.
const dropKept = () => document.querySelectorAll('.err').forEach((n) => { if (n.textContent === KEPT) n.textContent = ''; });
function connectSSE() {
  if (es) es.close();
  clearTimeout(retryTimer);
  if (!state.stale) setConn('connecting');
  es = new EventSource('/api/stream?t=' + encodeURIComponent(key));
  es.onopen = () => { setConn('live'); if (state.stale) { state.stale = false; dropKept(); reloadAll(); syncThread(); refreshDeliveries(); refreshPage(); } };
  es.addEventListener('message', (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (_) { return; }
    noteMessage(m);
    const open = state.thread;
    if (open && m.threadId === open.id) showLive(m);
    else if (open && m.seq === 0 && threadCount(open) >= 500) relink(open);
    refreshSoon();
  });
  es.onerror = () => {
    state.stale = true;
    setConn('retry');
    api('/api/status').catch(() => {}); // a 401 asks for a code, an unreachable server says Offline
    if (es.readyState === EventSource.CLOSED) { clearTimeout(retryTimer); retryTimer = setTimeout(connectSSE, 3000); }
  };
}

/* ---------- keyboard ---------- */
let gPending = false;
let gTimer = null;
function onKey(e) {
  if (signedOut()) return;
  if (openedPop && menuKeys(e)) return;
  const top = layers[layers.length - 1];
  if (e.key === 'Escape') {
    if (top) { e.preventDefault(); closeLayer(top.el); }
    else if (state.picked.size && page === chatPage && !typing(e.target)) clearPicks();
    else if (el.app.classList.contains('nav-open')) closeNav();
    return;
  }
  if (e.key === 'Tab' && top) { trapTab(e, top.el.querySelector('[role="dialog"]') || top.el); return; }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (top && top.el === el.palLayer) closeLayer(el.palLayer); else if (!top) openPalette();
    return;
  }
  if (keysHeld || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || top) return;
  if (gPending) {
    gPending = false; clearTimeout(gTimer);
    if (e.key === 'w') { e.preventDefault(); goView('waiting'); return; }
    if (e.key === 'a') { e.preventDefault(); goView('all'); return; }
    const to = PAGES.find((x) => x.key === e.key);
    if (to) { e.preventDefault(); go(to === chatPage ? chatHash : '#/' + to.id); return; }
  }
  // The keys that act on a thread belong to the chat page: elsewhere it is not on screen.
  // A conversation lent to another page takes the keys of one thread, not those of the list.
  if (page !== chatPage && !['c', 'g', '?', '/'].includes(e.key) && !(viewShown() && ['r', 'a', 'e', 'R', 'E'].includes(e.key))) return;
  switch (e.key) {
    case 'j': stepThread(1); break;
    case 'k': stepThread(-1); break;
    case 'r': e.preventDefault(); replyToLast(); break;
    case 'c': e.preventDefault(); openComposer(); break;
    case 'e': {
      // The open thread is what the owner is reading; a focused row only counts when nothing is open.
      const f = document.activeElement && document.activeElement.closest && document.activeElement.closest('#threadlist [data-id]');
      const id = state.thread ? state.thread.id : f ? Number(f.dataset.id) : null;
      const ent = id != null && state.inbox && state.inbox.threads.find((x) => x.threadId === id);
      if (ent) markDoneUi((ent.messages || []).map((m) => m.id)); else toast('Nothing waiting on you in this thread.', 'info');
      break;
    }
    case 'a': e.preventDefault(); approveNewest(); break;
    case 'x': {
      const f = document.activeElement && document.activeElement.closest && document.activeElement.closest('#threadlist [data-id]');
      const id = f ? Number(f.dataset.id) : state.sel;
      if (id != null) { e.preventDefault(); togglePick(id, false); }
      break;
    }
    case 'R': case 'E': {
      const ids = targetThreads();
      if (!ids.length) break;
      e.preventDefault();
      const { resolved, archived } = allIn(ids);
      if (e.key === 'R') bulkApply(resolved ? 'reopen' : 'resolve', ids); else bulkApply(archived ? 'unarchive' : 'archive', ids);
      break;
    }
    case 'g': gPending = true; gTimer = setTimeout(() => { gPending = false; }, 1000); break;
    case '?': e.preventDefault(); openKeys(); break;
    case '/': e.preventDefault(); openPalette(); break;
    default:
  }
}

/* ---------- pages and links ---------- */
const chatPage = { id: 'chat', label: 'Chat', icon: 'message', key: 'c', title: () => (state.view === 'waiting' ? 'Waiting on you' : 'All threads'), open: openChat, refresh: () => {} };
// A page with a parent has no rail entry of its own: the parent's stands for it.
const PAGES = [chatPage, groupsPage, groupPage, sessionsPage, sessionPage, settings];
let page = null;
let chatHash = '#/chat';
let kept = []; // scroll positions of the chat page while another one is shown
let turning = null;

/** The only way to change page. */
export function go(hash, { replace = false } = {}) {
  if (hash !== location.hash) {
    if (!replace) moves++;
    // The plain address stays clean until the first change, which needs a way back to it.
    if (page && !location.hash.startsWith('#/')) history.replaceState(history.state, '', '#/' + page.id);
    const st = replace ? history.state : { list: location.hash === '#/chat' };
    history[replace ? 'replaceState' : 'pushState'](st, '', hash);
  }
  route();
}
/** The page and arguments of the address. An address that names no page leaves the shown (or last used) one. */
function parseHash() {
  const m = /^#\/([^/]*)\/?(.*)$/.exec(location.hash);
  const p = m ? PAGES.find((x) => x.id === m[1]) : page || PAGES.find((x) => x.id === lsGet('murmur-page')) || chatPage;
  return { p, args: m && m[2] ? m[2].split('/') : [] };
}
function route() {
  // signing in routes again; other hashes (a sign-in code) are not addresses
  if (signedOut() || (page && location.hash && !location.hash.startsWith('#/'))) return;
  const { p } = parseHash();
  if (p === page) { apply(); return; }
  // A second change skips the first, and apply reads the address, so the last one wins.
  if (turning) turning.skipTransition();
  if (reduced || !document.startViewTransition || !page) { apply(); return; }
  root.classList.add('paging');
  const t = document.startViewTransition(apply);
  turning = t;
  lands(t);
  t.ready.catch(() => {});
  t.finished.catch(() => {}).then(() => { if (turning === t) { turning = null; root.classList.remove('paging'); } });
}
function apply() {
  const { p, args } = parseHash();
  if (!p) { toast('There is no such page.', 'info'); go('#/chat', { replace: true }); return; }
  if (p !== page) showPage(p);
  if (p === chatPage) chatHash = /^#\/chat/.test(location.hash) ? location.hash : chatHash;
  const opened = p.open(p.host, args);
  if (p !== chatPage) Promise.resolve(opened).then(() => restoreAt(p.host));
  if (page === p) el.title.replaceChildren(p.title(args));
}
const scrollers = () => (page === chatPage ? [$('#threadlist-wrap'), $('.tv-scroll', el.view), el.people] : [page.host]).filter(Boolean);
const positions = new Map();
function showPage(p) {
  if (page) {
    positions.set(page, scrollers().map((node) => ({ node, top: node.scrollTop, bottom: nearBottom(node) })));
    if (page === chatPage) kept = positions.get(page);
    if (page.leave) page.leave();
  }
  closePop(false); hideTip();
  const chat = p === chatPage;
  if (!chat && !p.host) { p.host = h('main', { class: 'page', id: 'page-' + p.id, tabindex: '-1' }); el.chatMain.after(p.host); }
  for (const x of PAGES) if (x !== chatPage && x.host) x.host.hidden = x.host.inert = x !== p;
  el.chatMain.hidden = el.chatMain.inert = !chat;
  el.side.hidden = !chat;
  el.app.classList.toggle('solo', !chat);
  page = p;
  closeNav();
  el.main = chat ? el.chatMain : p.host;
  el.main.append(tipEl);
  // The pill sits in the sidebar, and in the header where there is none.
  if (chat) el.brand.append(el.conn); else el.themeBtn.before(el.conn);
  el.skip.textContent = chat ? 'Skip to threads' : 'Skip to content';
  paintRail();
  lsSet('murmur-page', p.parent || p.id);
  for (const k of positions.get(p) || []) k.node.scrollTop = k.bottom && chat && k.node.classList.contains('tv-scroll') ? k.node.scrollHeight : k.top;
}
function refreshPage() { if (page && key && !signedOut()) page.refresh(); }

/* rail: one link per page, the last one at the bottom */
const counts = new Map();
function buildRail() {
  el.railOn = h('i', { class: 'rail-on', 'aria-hidden': 'true' });
  for (const p of PAGES.filter((x) => !x.parent)) {
    p.link = h('a', { href: '#/' + p.id, class: 'r-' + p.id }, icon(p.icon), h('span', { text: p.label }));
    p.link.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
      e.preventDefault();
      // Chat opens where it was left; a second click on it, when it is shown, goes to the list.
      go(p === chatPage && page !== chatPage ? chatHash : '#/' + p.id);
    });
    if (p === settings) el.rail.append(h('span', { class: 'sp' }));
    el.rail.append(p.link);
  }
}
function paintRail() {
  const on = page.parent || page.id;
  for (const p of PAGES.filter((x) => !x.parent)) {
    if (p.id === on) { p.link.setAttribute('aria-current', 'page'); p.link.prepend(el.railOn); } else p.link.removeAttribute('aria-current');
  }
}
/** The number on a rail entry, also in the tab title, with a dot on the tab icon. */
export function setCount(id, n, bad = false) {
  const p = PAGES.find((x) => x.id === id);
  if (!p || !p.link || counts.get(id) === n) return;
  counts.set(id, n);
  const old = $('.rb', p.link);
  if (old) old.remove();
  if (n) p.link.append(h('span', { class: 'rb' + (bad ? ' bad' : ''), text: fmtN(n) }));
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  document.title = total ? '(' + total + ') murmur' : 'murmur';
  el.favicon.href = total ? 'logo-dot.svg' : 'logo.svg';
}

/* ---------- where the reader was, across a reload ---------- */
let at = null;
try { at = JSON.parse(sessionStorage.getItem('murmur-at')); } catch (_) { /* nothing kept */ }
function keepAt() {
  if (!page) return;
  const s = page === chatPage ? $('.tv-scroll', el.view) : page.host;
  const kept = { hash: location.hash, view: state.view, list: $('#threadlist-wrap').scrollTop, top: s ? s.scrollTop : 0, bottom: !!s && page === chatPage && nearBottom(s) };
  try { sessionStorage.setItem('murmur-at', JSON.stringify(kept)); } catch (_) { /* private mode */ }
}
/** Once, when what was on screen has loaded: the reader goes back to their place in it. */
function restoreAt(scroll) {
  if (!at || at.hash !== location.hash) return;
  if (!at.bottom) scroll.scrollTop = at.top;
  at.hash = null;
}

/* ---------- boot ---------- */
function boot() {
  for (const id of ['rail', 'favicon', 'skip', 'app', 'side', 'people', 'peer-filter', 'side-foot', 'conn', 'conn-text', 'menu-btn', 'page-title', 'cmdk-btn', 'cmdk-kbd', 'theme-btn', 'new-btn',
    'seg-waiting', 'seg-waiting-n', 'seg-all', 'chips', 'threadlist', 'list-state', 'list-more', 'view', 'palette-layer', 'pal-input', 'pal-list',
    'sheet-layer', 'sheet-title', 'sheet-body', 'sheet-close', 'pal-filters', 'row-act',
    'confirm-layer', 'confirm-title', 'confirm-text', 'confirm-cancel', 'confirm-ok',
    'keys-layer', 'keys-list', 'keys-close', 'toasts', 'live', 'signin', 'signin-form', 'signin-title', 'signin-code', 'signin-err', 'scrim', 'bulk', 'main']) {
    el[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  }
  el.title = el.pageTitle; el.list = el.threadlist; el.palLayer = el.paletteLayer;
  el.chatMain = el.main;
  el.viewPane = el.view.parentElement;
  el.brand = el.conn.parentElement;
  chatPage.host = el.chatMain;
  buildRail();
  if (at && at.view === 'all') state.view = 'all';
  hydrateIcons(document);
  el.cmdkKbd.textContent = MOD + ' K';
  // A centered window follows what is visible, so it stays above a phone's keyboard.
  const vv = window.visualViewport;
  const fit = () => { root.style.setProperty('--vv-top', vv.offsetTop + 'px'); root.style.setProperty('--vv-h', vv.height + 'px'); };
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
  state.offlineOpen = prefs.offline;
  wireTips();
  paintTheme();

  el.themeBtn.addEventListener('click', toggleTheme);
  document.addEventListener('click', clickThrough);
  mqDark.addEventListener('change', (e) => {
    let s = null;
    try { s = localStorage.getItem('murmur-theme'); } catch (_) { /* ignore */ }
    if (!s) { root.dataset.theme = e.matches ? 'dark' : 'light'; paintTheme(); }
  });
  el.menuBtn.addEventListener('click', () => (el.app.classList.contains('nav-open') ? closeNav() : openNav()));
  el.scrim.addEventListener('click', closeNav);
  mqNarrow.addEventListener('change', closeNav);
  new ResizeObserver(fitRows).observe(el.list);
  syncSide();
  el.peerFilter.addEventListener('input', () => { state.peerQ = el.peerFilter.value; renderPeers(); });
  el.peerFilter.addEventListener('keydown', (e) => { if (e.key === 'Escape' && el.peerFilter.value) { e.stopPropagation(); el.peerFilter.value = ''; state.peerQ = ''; renderPeers(); } });
  el.segWaiting.addEventListener('click', () => setView('waiting'));
  el.segAll.addEventListener('click', () => setView('all'));
  el.list.addEventListener('keydown', listKeys);
  el.cmdkBtn.addEventListener('click', openPalette);
  el.newBtn.addEventListener('click', () => openComposer());
  window.addEventListener('popstate', () => { moves++; });
  window.addEventListener('popstate', route);
  window.addEventListener('pagehide', keepAt);
  // The skip link moves focus and leaves the address alone, which names the page.
  el.skip.addEventListener('click', (e) => { e.preventDefault(); (page === chatPage ? $('#threadlist-wrap') : el.main).focus(); });
  document.addEventListener('keydown', onKey);
  watchScrollbars();

  for (const layer of [el.paletteLayer, el.sheetLayer, el.keysLayer, el.confirmLayer]) {
    layer.addEventListener('click', (e) => { if (e.target.hasAttribute('data-close')) closeLayer(layer); });
  }
  el.keysClose.addEventListener('click', () => closeLayer(el.keysLayer));
  el.sheetClose.addEventListener('click', () => closeLayer(el.sheetLayer));
  el.palInput.addEventListener('input', () => { pal.mode = 'normal'; buildPalette(); palFilterVis(); findThreads(); });
  el.palInput.addEventListener('keydown', palKeys);
  el.rowAct.addEventListener('click', () => {
    const id = Number(el.rowAct.dataset.id);
    const ent = state.inbox && state.inbox.threads.find((x) => x.threadId === id);
    if (ent) { const row = $('[data-id="' + id + '"]', el.list); markDoneUi((ent.messages || []).map((m) => m.id)); if (row) row.focus({ preventScroll: true }); }
  });
  el.rowAct.addEventListener('mouseleave', () => hideRowAct());
  el.rowAct.addEventListener('focusout', () => hideRowAct());
  el.list.addEventListener('mouseleave', () => hideRowAct());
  el.list.addEventListener('focusout', () => hideRowAct());
  buildPalFilters();

  el.signinForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = el.signinCode.value.trim();
    signinError(''); // cleared first, so the same message is read out again
    if (code) trade(code); else el.signinCode.focus();
  });
  el.signinCode.addEventListener('input', () => signinError(''));
  // Another tab of this browser signed in.
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY || !e.newValue || e.newValue === key) return;
    if (signedOut()) signedIn(e.newValue); else setKey(e.newValue);
  });
  window.addEventListener('hashchange', () => { const code = takeCode(); if (code) enter(code); });

  renderPeers();
  renderList();
  viewEmpty();
  showPane('list');
  setInterval(refreshTimes, 30000);
  setInterval(() => { if (key && !document.hidden) { loadStatus().catch(() => {}); refreshPage(); } }, 10000);
  setInterval(() => { if (key && !document.hidden) visit(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshTimes(); if (key) { refreshSoon(); visit(); } } });
  enter(linkCode);
}
onTrouble(setConn, lostKey);
linkRefs(openMessage, openThread);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

/* What the page files use beside their own imports above. */
export {
  api, avatar, closeLayer, groupAv, loadGroups, makePicker, openComposer, openConversation, openLayer, openMenu, openMessage, personItem, setPerson, showList, stack,
};
