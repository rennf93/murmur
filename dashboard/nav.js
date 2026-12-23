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
const stored = (name) => { try { return JSON.parse(sessionStorage.getItem(name)); } catch (_) { return null; } };
const store = (name, value) => { try { sessionStorage.setItem(name, JSON.stringify(value)); } catch (_) { /* private mode */ } };
const LIST = 'murmur-list';
const AT = 'murmur-at';
/** The list as this tab left it: { view, tfilter, kinds, person, scroll }, or null. */
export const keptList = stored(LIST);
const places = () => { const all = stored(AT); return Array.isArray(all) ? all : []; };
// Back, Forward and reload land where the reader was; a link that is followed starts at the top.
let returning = ['back_forward', 'reload'].includes(performance.getEntriesByType('navigation')[0]?.type);
export function setReturning(v) { returning = v; }
function keepList(wrap) {
  // A hidden list reads as scrolled to the top.
  const scroll = wrap.getClientRects().length ? wrap.scrollTop : stored(LIST)?.scroll || 0;
  store(LIST, { view: state.view, tfilter: state.tfilter, kinds: [...state.kinds], person: state.person, scroll });
}
/** The place in what is on screen, under its address: the last 20 are kept. */
export function keepAt() {
  const wrap = $('#threadlist-wrap');
  if (wrap) keepList(wrap);
  const s = $('.tv-scroll', el.view);
  let place = null;
  // By the address of the thread shown: after Back the location is already the next one.
  if (s && state.shown && s.getClientRects().length) place = { address: state.shown, top: s.scrollTop, bottom: nearBottom(s) };
  else if (!wrap) place = { address: location.pathname, top: el.main.scrollTop };
  if (place) store(AT, places().filter((p) => p.address !== place.address).concat(place).slice(-20));
}
/** When what was on screen has loaded: the reader goes back to their place in it. */
export function restoreAt(scroll) {
  if (!returning) return;
  const place = places().find((p) => p.address === location.pathname);
  if (place && !place.bottom) scroll.scrollTop = place.top;
}
