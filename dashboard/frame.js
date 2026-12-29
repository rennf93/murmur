/* What every document does: the elements, windows, search, sign-in, New message, the live stream, timers and keys;
   then the page. theme.js runs first. Plain ES modules, no build step.
   Security: agent text only ever reaches the DOM through textContent / text nodes. */

import { $, MOD, el, elsewhere, h, hydrateIcons, signedOut } from './dom.js';
import { lsSet, prefs } from './prefs.js';
import { onRedraw, state } from './state.js';
import { refreshTimes } from './format.js';
import { KEY, key, onTrouble, setKey } from './api.js';
import { where } from './links.js';
import { handed } from './handover.js';
import { closeLayer, toast, wireTips } from './windows.js';
import { watchScrollbars } from './scrollbars.js';
import { clickThrough, paintTheme, toggleTheme } from './looks.js';
import { keepAt, restoreAt, watchFolds } from './nav.js';
import { lastChat, openMessage } from './jump.js';
import { linkRefs } from './body.js';
import { loadStatus, problems, refreshSoon, roundRanLately, setOfflineOpen, setRound } from './store.js';
import { closeStream, setConn } from './stream.js';
import { KEY as BIND, withKey } from './keymap.js';
import { setCount, setProblems, tipRail, wireMore } from './rail.js';
import { visit } from './cards.js';
import { openComposer } from './compose.js';
import { openNext, paintWaiting } from './waiting.js';
import { buildPalFilters, buildPalette, findThreads, openPalette, palFilterVis, palKeys } from './palette.js';
import { onKey } from './keys.js';
import { watchNotices } from './notices.js';
import { enter, linkCode, lostKey, returned, signedIn, signinError, takeCode, trade } from './signin.js';

/** The page of this document: { id, parent, open(host, args), refresh(), up(), wire(), every, asks }. */
let page = null;

function grabElements() {
  for (const id of ['rail', 'favicon', 'skip', 'app', 'fold-list', 'people', 'peer-search', 'peer-filter', 'thread-search', 'thread-filter',
    'side-foot', 'wait-pill', 'wait-n', 'conn', 'conn-text', 'page-title',
    'cmdk-btn', 'cmdk-kbd', 'theme-btn', 'new-btn', 'seg-waiting', 'seg-waiting-n', 'seg-all', 'seg-people', 'chips', 'threadlist-wrap', 'threadlist',
    'list-state', 'list-more', 'view', 'palette-layer', 'pal-input', 'pal-list', 'sheet-layer', 'sheet-title', 'sheet-body', 'sheet-close', 'pal-filters',
    'row-act', 'confirm-layer', 'confirm-title', 'confirm-text', 'confirm-cancel', 'confirm-ok', 'keys-layer', 'keys-list', 'keys-close', 'toasts', 'live',
    'signin', 'signin-form', 'signin-title', 'signin-code', 'signin-err', 'bulk']) {
    // What only Chat's markup has stands detached elsewhere, so shared code can write to it unseen.
    el[id.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = document.getElementById(id) || h('div', { id });
  }
  el.view.classList.add('tv-host');
  el.list = el.threadlist; el.palLayer = el.paletteLayer;
  el.main = $('.main > main');
  el.viewPane = el.view.parentElement || h('div', null, el.view);
}
function followViewport() {
  // A centered window follows what is visible, so it stays above a phone's keyboard.
  const vv = window.visualViewport;
  const fit = () => { root.style.setProperty('--vv-top', vv.offsetTop + 'px'); root.style.setProperty('--vv-h', vv.height + 'px'); };
  if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
}
function wireRail() {
  $('[aria-current="page"]', el.rail)?.prepend(h('i', { class: 'rail-on', 'aria-hidden': 'true' }));
  // Chat opens where it was left; on Chat itself the entry goes to the list.
  if (page.id !== 'chat') $('.r-chat', el.rail).href = lastChat();
  tipRail();
}
function wireShell() {
  el.themeBtn.addEventListener('click', toggleTheme);
  // A link to the next one, so a new tab works; a plain press takes the walk on. With a mouse the next press is a click too, so the
  // letters are for the box; with a finger the keyboard would cover the message.
  el.waitPill.addEventListener('click', (e) => { if (!elsewhere(e)) { e.preventDefault(); openNext(e.detail > 0 && !window.matchMedia('(pointer: coarse)').matches); } });
  // The address may have changed since it was painted: its tooltip says where the press goes now.
  for (const type of ['pointerenter', 'focus']) el.waitPill.addEventListener(type, paintWaiting);
  document.addEventListener('click', clickThrough);
  mqDark.addEventListener('change', (e) => {
    let s = null;
    try { s = localStorage.getItem('murmur-theme'); } catch (_) { /* ignore */ }
    if (!s) { root.dataset.theme = e.matches ? 'dark' : 'light'; paintTheme(); }
  });
  watchFolds();
  el.cmdkBtn.addEventListener('click', openPalette);
  el.cmdkBtn.dataset.tip = 'Find threads, people, messages and commands';
  el.newBtn.dataset.tip = withKey('Write to sessions or groups', BIND.compose);
  el.newBtn.addEventListener('click', () => openComposer());
}
function wireDocument() {
  // The stream is closed for a page that is left, and opened again for one that comes back from the browser's page cache.
  window.addEventListener('pagehide', () => { keepAt(); closeStream(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) returned(); });
  // The skip link moves focus and leaves the address alone. Chat first brings its list back.
  el.skip.addEventListener('click', (e) => { e.preventDefault(); ($('#threadlist-wrap') || el.main).focus(); });
  document.addEventListener('keydown', onKey);
  watchScrollbars();
}
function wireLayers() {
  for (const layer of [el.paletteLayer, el.sheetLayer, el.keysLayer, el.confirmLayer]) {
    layer.addEventListener('click', (e) => { if (e.target.hasAttribute('data-close')) closeLayer(layer); });
  }
  el.keysClose.addEventListener('click', () => closeLayer(el.keysLayer));
  el.sheetClose.addEventListener('click', () => closeLayer(el.sheetLayer));
  el.palInput.addEventListener('input', () => { buildPalette(); palFilterVis(); findThreads(); });
  el.palInput.addEventListener('keydown', palKeys);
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
const refresh = () => { if (key && !signedOut()) page.refresh(); };
function startTimers() {
  setInterval(refreshTimes, 30000);
  setInterval(() => { if (key && !document.hidden) { if (!roundRanLately()) loadStatus().catch(() => {}); refresh(); } }, 10000);
  setInterval(() => { if (key && !document.hidden) visit(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshTimes(); if (key) { refreshSoon(); visit(); } } });
}
/** Hands the address to the page: at the start, and again after a sign-in. */
function open() {
  if (signedOut() || !page.open) return;
  const { args } = where();
  const opened = page.open(el.main, args);
  if (page.id !== 'chat') Promise.resolve(opened).then(() => restoreAt(el.main));
  if (page.up && !$('.top .up')) el.pageTitle.before(page.up());
}
export function start(it) {
  page = it;
  setRound(it);
  onTrouble(setConn, lostKey);
  linkRefs(openMessage);
  onRedraw('route', open);
  onRedraw('page', refresh);
  onRedraw('list', () => { setCount(state.inbox ? state.inbox.unreadTotal : 0); paintWaiting(); });
  onRedraw('health', () => setProblems(problems()));
  watchNotices();
  grabElements();
  if (page.id !== 'missing') lsSet('murmur-page', page.parent || page.id);
  hydrateIcons(document);
  el.cmdkKbd.textContent = MOD + ' K';
  followViewport();
  setOfflineOpen(prefs.offline);
  wireTips();
  paintTheme();

  wireRail();
  wireMore();
  wireShell();
  wireDocument();
  wireLayers();
  wireSignin();
  if (page.wire) page.wire();

  startTimers();
  enter(linkCode);
  if (handed.toast) toast(handed.toast);
  for (const [msg, kind] of handed.notices || []) toast(msg, kind);
}
