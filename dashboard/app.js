/* murmur dashboard. Plain ES modules, no build step; theme.js runs first.
   Sections: sign in, data loading, render (people, list, thread),
   layers (palette, composer, shortcuts), live, boot.
   Security: agent text only ever reaches the DOM through textContent / text nodes. */

import { $, MOD, el, h, hydrateIcons, icon, rolls, signedOut, skPeer, typing } from './dom.js';
import { lsGet, lsSet, prefs } from './prefs.js';
import { onRedraw, state } from './state.js';
import { PRES_WORD, clientName, fmtN, folderOf, isLive, machineOf, peerSince, plural, refreshTimes, timeEl } from './format.js';
import { KEY, api, key, onTrouble, setKey } from './api.js';
import { closeLayer, closePop, hideTip, layers, menuKeys, moved, openKeys, openedPop, toast, trapTab, wireTips } from './windows.js';
import { watchScrollbars } from './scrollbars.js';
import { clickThrough, paintTheme, toggleTheme } from './looks.js';
import { PAGES, at, chatHash, chatPage, closeNav, go, keepAt, mqNarrow, openNav, page, refreshPage, route, showPane, syncSide, wire } from './nav.js';
import { scrollToMsg, viewShown, openMessage, openThread } from './jump.js';
import { linkRefs } from './body.js';
import { avatar } from './people.js';
import { loadSettings, loadStatus, refreshSoon, reloadAll } from './store.js';
import { connectSSE, es, retryTimer, setConn } from './stream.js';
import { showKept } from './box.js';
import { allIn, bulkApply, clearPicks, hideRowAct, markDoneUi, targetThreads, togglePick } from './bulk.js';
import { fitRows, goView, goWaiting, listKeys, markOpenRow, renderList, setView, stepThread } from './threads.js';
import { approveNewest, refreshDeliveries, replyToLast, syncThread, visit } from './cards.js';
import { closeThread, keysHeld, loadThread, viewEmpty } from './thread.js';
import { openComposer } from './compose.js';
import { buildPalFilters, buildPalette, findThreads, openPalette, pal, palFilterVis, palKeys } from './palette.js';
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
/* ---------- thread view ---------- */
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
  window.addEventListener('popstate', () => { moved(); });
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
onRedraw('people', renderPeers);
PAGES.push(chatPage, groupsPage, groupPage, sessionsPage, sessionPage, settings);
wire(openChat, paintRail);
linkRefs(openMessage, openThread);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

/* The browser checks ask the server through this. */
export { api };
