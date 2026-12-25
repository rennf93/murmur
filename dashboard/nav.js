/* The panes, what of them is folded away, and where the reader was. */
import { $, el, h, icon, nearBottom } from './dom.js';
import { redraw, state } from './state.js';
import { setPane } from './store.js';
import { lsSet, prefs } from './prefs.js';

export function showPane(p) {
  setPane(p);
  el.app.dataset.pane = p;
}
export const mqNarrow = window.matchMedia('(max-width: 1023.98px)');
// From here up the details are a column; below it they open over the thread.
const COLUMN = '(min-width: 1280px)';
const OPEN_BY_ITSELF = '(min-width: 1600px)';
const infoOpen = () => prefs.info ?? window.matchMedia(OPEN_BY_ITSELF).matches;
/** The details stand beside the thread and are not folded away. */
export const detailsSeen = () => window.matchMedia(COLUMN).matches && infoOpen();
/** Says what is folded: to the styles, to the buttons, and to whoever tabs or listens. */
export function paintFolds() {
  const column = window.matchMedia(COLUMN).matches;
  const info = infoOpen();
  Object.assign(document.documentElement.dataset, { list: prefs.list ? 'open' : 'shut', info: info ? 'open' : 'shut' });
  el.foldList.inert = !prefs.list && !mqNarrow.matches;
  $('#tv-list-btn', el.view)?.setAttribute('aria-pressed', String(prefs.list));
  const side = $('#tv-info', el.view);
  if (side) side.inert = !info;
  const b = $('#tv-info-btn', el.view);
  if (!b) return;
  for (const a of ['aria-pressed', 'aria-haspopup', 'aria-expanded']) b.removeAttribute(a);
  if (column) b.setAttribute('aria-pressed', String(info));
  else { b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false'); }
}
let held = null; // the styles drop the focus of what they hide before the window says it changed
/** The window closed a side under the focus: it goes to what opens that side. */
function resized() {
  const at = document.activeElement === document.body ? held : document.activeElement;
  paintFolds();
  if (detailsSeen()) redraw('details');
  const narrow = mqNarrow.matches;
  // On one pane the list button goes too.
  const lost = el.foldList.contains(at) || (narrow && !!at && at === $('#tv-list-btn', el.view));
  if ((narrow ? el.app.dataset.pane === 'view' : !prefs.list) && lost) {
    $(narrow ? '.back-btn' : '#tv-list-btn', el.view)?.focus({ preventScroll: true });
  }
  if ($('#tv-info', el.view)?.contains(at) && !(window.matchMedia(COLUMN).matches && infoOpen())) {
    $('#tv-info-btn', el.view)?.focus({ preventScroll: true });
  }
}
export function watchFolds() {
  document.addEventListener('focusin', (e) => { held = e.target; });
  for (const q of [mqNarrow, window.matchMedia(COLUMN), window.matchMedia(OPEN_BY_ITSELF)]) q.addEventListener('change', resized);
  paintFolds();
}
/** The thread list is on screen: what is picked in it can be acted on. */
export const listSeen = () => !state.people && (mqNarrow.matches ? el.app.dataset.pane === 'list' : prefs.list);
/** The reader was sent to the list: it is shown, and what they chose stays as it was. */
export function showList() {
  if (prefs.list) return;
  prefs.list = true;
  paintFolds();
}
export function toggleList() {
  if (mqNarrow.matches) return; // one pane at a time there
  prefs.list = !prefs.list;
  lsSet('murmur-list-open', prefs.list ? '1' : '0');
  if (!prefs.list) {
    redraw('unpick'); // no key acts on a selection out of sight
    if (el.foldList.contains(document.activeElement)) $('#tv-list-btn', el.view)?.focus({ preventScroll: true });
  }
  paintFolds();
}
export function toggleInfo() {
  // One pane at a time, on the list: the thread whose details these are is not on screen.
  if (mqNarrow.matches && el.view.parentElement === el.viewPane && el.app.dataset.pane !== 'view') return;
  // A popover there: its own button opens and closes it.
  if (!window.matchMedia(COLUMN).matches) { $('#tv-info-btn', el.view)?.click(); return; }
  prefs.info = !infoOpen();
  lsSet('murmur-info-open', prefs.info ? '1' : '0');
  if (prefs.info) redraw('details'); // what is asked only for details on screen is asked now
  if (!prefs.info && $('#tv-info', el.view)?.contains(document.activeElement)) $('#tv-info-btn', el.view)?.focus({ preventScroll: true });
  paintFolds();
}
export const listButton = () => h('button', { type: 'button', class: 'icon-btn sm list-btn', id: 'tv-list-btn', 'aria-label': 'Thread list',
  tip: 'Hide or show the list ( [ )', 'aria-pressed': String(prefs.list), onclick: toggleList }, icon('panell', 's'));
const stored = (name) => { try { return JSON.parse(sessionStorage.getItem(name)); } catch (_) { return null; } };
const store = (name, value) => { try { sessionStorage.setItem(name, JSON.stringify(value)); } catch (_) { /* private mode */ } };
const LIST = 'murmur-list';
const AT = 'murmur-at';
/** Where this tab left the list: { scroll }, or null. What it showed is in the last chat address. */
export const keptList = stored(LIST);
const places = () => { const all = stored(AT); return Array.isArray(all) ? all : []; };
// Back, Forward and reload land where the reader was; a link that is followed starts at the top.
export let returning = ['back_forward', 'reload'].includes(performance.getEntriesByType('navigation')[0]?.type);
export function setReturning(v) { returning = v; }
function keepList(wrap) {
  // A hidden list reads as scrolled to the top.
  const scroll = wrap.getClientRects().length ? wrap.scrollTop : stored(LIST)?.scroll || 0;
  store(LIST, { scroll });
}
// A thread keeps its place under its path, a page one for each of its views.
const whole = () => location.pathname + location.search;
/** The place in what is on screen, under its address: the last 20 are kept. */
export function keepAt() {
  const wrap = $('#threadlist-wrap');
  if (wrap) keepList(wrap);
  const s = $('.tv-scroll', el.view);
  let place = null;
  // By the address of the thread shown: after Back the location is already the next one.
  if (s && state.shown && s.getClientRects().length) place = { address: state.shown, top: s.scrollTop, bottom: nearBottom(s) };
  else if (!wrap) place = { address: whole(), top: el.main.scrollTop };
  if (place) store(AT, places().filter((p) => p.address !== place.address).concat(place).slice(-20));
}
/** When what was on screen has loaded: the reader goes back to their place in it. */
export function restoreAt(scroll) {
  if (!returning) return;
  const address = scroll === el.main ? whole() : location.pathname;
  const place = places().find((p) => p.address === address);
  if (place && !place.bottom) scroll.scrollTop = place.top;
}
