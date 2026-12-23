/* The panes, the people drawer and where the reader was. */
import { $, el, nearBottom } from './dom.js';
import { state } from './state.js';
import { setPane } from './store.js';

export function showPane(p) {
  setPane(p);
  el.app.dataset.pane = p;
}
export const mqNarrow = window.matchMedia('(max-width: 1023.98px)');
export function syncSide() { el.side.inert = el.side.hidden || (mqNarrow.matches && !el.app.classList.contains('nav-open')); }
export function openNav() { el.app.classList.add('nav-open'); el.menuBtn.setAttribute('aria-expanded', 'true'); syncSide(); el.peerFilter.focus(); }
export function closeNav() { el.app.classList.remove('nav-open'); el.menuBtn.setAttribute('aria-expanded', 'false'); syncSide(); }
export let at = null;
try { at = JSON.parse(sessionStorage.getItem('murmur-at')); } catch (_) { /* nothing kept */ }
export function keepAt() {
  const wrap = $('#threadlist-wrap');
  const s = wrap ? $('.tv-scroll', el.view) : el.main;
  const kept = { address: location.pathname, view: state.view, list: wrap ? wrap.scrollTop : 0, top: s ? s.scrollTop : 0,
    bottom: !!s && !!wrap && nearBottom(s) };
  try { sessionStorage.setItem('murmur-at', JSON.stringify(kept)); } catch (_) { /* private mode */ }
}
/** Once, when what was on screen has loaded: the reader goes back to their place in it. */
export function restoreAt(scroll) {
  if (!at || at.address !== location.pathname) return;
  if (!at.bottom) scroll.scrollTop = at.top;
  at.address = null;
}
