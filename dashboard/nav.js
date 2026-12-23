/* The address: going somewhere, the shown page, the panes, where the reader was. */
import { $, el, h, nearBottom, reduced, signedOut } from './dom.js';
import { lsGet, lsSet } from './prefs.js';
import { onRedraw, state } from './state.js';
import { key } from './api.js';
import { closePop, hideTip, moved, tipEl, toast } from './windows.js';
import { lands } from './looks.js';
import { setPane } from './store.js';

export function showPane(p) {
  setPane(p);
  el.app.dataset.pane = p;
}
export const mqNarrow = window.matchMedia('(max-width: 1023.98px)');
export function syncSide() { el.side.inert = el.side.hidden || (mqNarrow.matches && !el.app.classList.contains('nav-open')); }
export function openNav() { el.app.classList.add('nav-open'); el.menuBtn.setAttribute('aria-expanded', 'true'); syncSide(); el.peerFilter.focus(); }
export function closeNav() { el.app.classList.remove('nav-open'); el.menuBtn.setAttribute('aria-expanded', 'false'); syncSide(); }
export const chatPage = { id: 'chat', label: 'Chat', icon: 'message', key: 'c', title: () => (state.view === 'waiting' ? 'Waiting on you' : 'All threads'),
  open: null, refresh: () => {} };
// A page with a parent has no rail entry of its own: the parent's stands for it. The start fills the list.
export const PAGES = [];
let paintRail;
/** The chat page's address handler and the rail are above the router: handed in. */
export function wire(openChat, rail) { chatPage.open = openChat; paintRail = rail; }
export let page = null;
export let chatHash = '#/chat';
export let kept = []; // scroll positions of the chat page while another one is shown
let turning = null;
/** The only way to change page. */
export function go(hash, { replace = false } = {}) {
  if (hash !== location.hash) {
    if (!replace) moved();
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
export function route() {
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
export function refreshPage() { if (page && key && !signedOut()) page.refresh(); }
onRedraw('page', refreshPage);
export let at = null;
/** The thread view keeps the place for the way back: an importer cannot assign it. */
export function setAt(place) { at = place; }
try { at = JSON.parse(sessionStorage.getItem('murmur-at')); } catch (_) { /* nothing kept */ }
export function keepAt() {
  if (!page) return;
  const s = page === chatPage ? $('.tv-scroll', el.view) : page.host;
  const kept = { hash: location.hash, view: state.view, list: $('#threadlist-wrap').scrollTop, top: s ? s.scrollTop : 0,
    bottom: !!s && page === chatPage && nearBottom(s) };
  try { sessionStorage.setItem('murmur-at', JSON.stringify(kept)); } catch (_) { /* private mode */ }
}
/** Once, when what was on screen has loaded: the reader goes back to their place in it. */
export function restoreAt(scroll) {
  if (!at || at.hash !== location.hash) return;
  if (!at.bottom) scroll.scrollTop = at.top;
  at.hash = null;
}
