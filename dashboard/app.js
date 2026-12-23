/* murmur dashboard, the start: the pages, what the router is handed, and boot. theme.js runs first.
   Plain ES modules, no build step.
   Security: agent text only ever reaches the DOM through textContent / text nodes. */

import { $, MOD, el, hydrateIcons, signedOut } from './dom.js';
import { prefs } from './prefs.js';
import { state } from './state.js';
import { refreshTimes } from './format.js';
import { KEY, api, key, onTrouble, setKey } from './api.js';
import { closeLayer, moved, toast, wireTips } from './windows.js';
import { watchScrollbars } from './scrollbars.js';
import { clickThrough, paintTheme, toggleTheme } from './looks.js';
import { PAGES, at, chatPage, closeNav, go, keepAt, mqNarrow, openNav, page, refreshPage, route, showPane, syncSide, wire } from './nav.js';
import { scrollToMsg, openMessage, openThread } from './jump.js';
import { linkRefs } from './body.js';
import { loadStatus, refreshSoon, selectThread, setOfflineOpen, setPeerQuery, setShown, setViewName } from './store.js';
import { setConn } from './stream.js';
import { hideRowAct, markDoneUi } from './bulk.js';
import { fitRows, listKeys, markOpenRow, renderList, setView } from './threads.js';
import { visit } from './cards.js';
import { closeThread, loadThread, viewEmpty } from './thread.js';
import { openComposer } from './compose.js';
import { buildPalFilters, buildPalette, findThreads, openPalette, pal, palFilterVis, palKeys } from './palette.js';
import { atFoot, buildRail, paintRail } from './rail.js';
import { renderPeers } from './sidebar.js';
import { onKey } from './keys.js';
import { enter, linkCode, lostKey, signedIn, signinError, takeCode, trade } from './signin.js';
import settings from './settings.js';
import { groupsPage } from './groups.js';
import { groupPage } from './group.js';
import { sessionsPage } from './sessions.js';
import { sessionPage } from './session.js';

/* ---------- the chat page ---------- */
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
  selectThread(id);
  markOpenRow(id);
  // a link lands at once: navigating cuts a smooth scroll short
  if (msg && state.thread && state.thread.id === id && $('#m-' + msg, el.view)) { setShown(location.hash); scrollToMsg(msg, true, 'instant'); return; }
  loadThread(id, msg);
}

/* ---------- boot ---------- */
function grabElements() {
  for (const id of ['rail', 'favicon', 'skip', 'app', 'side', 'people', 'peer-filter', 'side-foot', 'conn', 'conn-text', 'menu-btn', 'page-title', 'cmdk-btn',
    'cmdk-kbd', 'theme-btn', 'new-btn', 'seg-waiting', 'seg-waiting-n', 'seg-all', 'chips', 'threadlist', 'list-state', 'list-more', 'view', 'palette-layer',
    'pal-input', 'pal-list', 'sheet-layer', 'sheet-title', 'sheet-body', 'sheet-close', 'pal-filters', 'row-act', 'confirm-layer', 'confirm-title',
    'confirm-text', 'confirm-cancel', 'confirm-ok', 'keys-layer', 'keys-list', 'keys-close', 'toasts', 'live', 'signin', 'signin-form', 'signin-title',
    'signin-code', 'signin-err', 'scrim', 'bulk', 'main']) {
    el[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id);
  }
  el.title = el.pageTitle; el.list = el.threadlist; el.palLayer = el.paletteLayer;
  el.chatMain = el.main;
  el.viewPane = el.view.parentElement;
  el.brand = el.conn.parentElement;
  chatPage.host = el.chatMain;
}
function followViewport() {
  // A centered window follows what is visible, so it stays above a phone's keyboard.
  const vv = window.visualViewport;
  const fit = () => { root.style.setProperty('--vv-top', vv.offsetTop + 'px'); root.style.setProperty('--vv-h', vv.height + 'px'); };
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
}
function wireShell() {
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
}
function wireList() {
  el.peerFilter.addEventListener('input', () => { setPeerQuery(el.peerFilter.value); renderPeers(); });
  el.peerFilter.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.peerFilter.value) { e.stopPropagation(); el.peerFilter.value = ''; setPeerQuery(''); renderPeers(); }
  });
  el.segWaiting.addEventListener('click', () => setView('waiting'));
  el.segAll.addEventListener('click', () => setView('all'));
  el.list.addEventListener('keydown', listKeys);
  el.cmdkBtn.addEventListener('click', openPalette);
  el.newBtn.addEventListener('click', () => openComposer());
}
function wireHistoryAndKeys() {
  window.addEventListener('popstate', () => { moved(); });
  window.addEventListener('popstate', route);
  window.addEventListener('pagehide', keepAt);
  // The skip link moves focus and leaves the address alone, which names the page.
  el.skip.addEventListener('click', (e) => { e.preventDefault(); (page === chatPage ? $('#threadlist-wrap') : el.main).focus(); });
  document.addEventListener('keydown', onKey);
  watchScrollbars();
}
function wireLayers() {
  for (const layer of [el.paletteLayer, el.sheetLayer, el.keysLayer, el.confirmLayer]) {
    layer.addEventListener('click', (e) => { if (e.target.hasAttribute('data-close')) closeLayer(layer); });
  }
  el.keysClose.addEventListener('click', () => closeLayer(el.keysLayer));
  el.sheetClose.addEventListener('click', () => closeLayer(el.sheetLayer));
  el.palInput.addEventListener('input', () => { pal.mode = 'normal'; buildPalette(); palFilterVis(); findThreads(); });
  el.palInput.addEventListener('keydown', palKeys);
}
function wireRowActions() {
  el.rowAct.addEventListener('click', () => {
    const id = Number(el.rowAct.dataset.id);
    const ent = state.inbox && state.inbox.threads.find((x) => x.threadId === id);
    if (ent) {
      const row = $('[data-id="' + id + '"]', el.list);
      markDoneUi((ent.messages || []).map((m) => m.id));
      if (row) row.focus({ preventScroll: true });
    }
  });
  el.rowAct.addEventListener('mouseleave', () => hideRowAct());
  el.rowAct.addEventListener('focusout', () => hideRowAct());
  el.list.addEventListener('mouseleave', () => hideRowAct());
  el.list.addEventListener('focusout', () => hideRowAct());
  buildPalFilters();
}
function wireSignin() {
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
}
function startTimers() {
  setInterval(refreshTimes, 30000);
  setInterval(() => { if (key && !document.hidden) { loadStatus().catch(() => {}); refreshPage(); } }, 10000);
  setInterval(() => { if (key && !document.hidden) visit(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshTimes(); if (key) { refreshSoon(); visit(); } } });
}
function boot() {
  grabElements();
  buildRail();
  if (at && at.view === 'all') setViewName('all');
  hydrateIcons(document);
  el.cmdkKbd.textContent = MOD + ' K';
  followViewport();
  setOfflineOpen(prefs.offline);
  wireTips();
  paintTheme();

  wireShell();
  wireList();
  wireHistoryAndKeys();
  wireLayers();
  wireRowActions();
  buildPalFilters();
  wireSignin();

  renderPeers();
  renderList();
  viewEmpty();
  showPane('list');
  startTimers();
  enter(linkCode);
}
onTrouble(setConn, lostKey);
PAGES.push(chatPage, groupsPage, groupPage, sessionsPage, sessionPage, settings);
wire(openChat, paintRail);
linkRefs(openMessage, openThread);
atFoot(settings);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

/* The browser checks ask the server through this. */
export { api };
