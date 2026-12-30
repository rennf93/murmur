/* One thread: opening it, the reading place, lending the view to a page. */
import { $, MOD, el, empty, h, icon, nearBottom, reduced, sk, skCard } from './dom.js';
import { redraw, state } from './state.js';
import { api } from './api.js';
import { toast } from './windows.js';
import { listButton, paintFolds, restoreAt } from './nav.js';
import { chat } from './links.js';
import { chatTo } from './jump.js';
import { dropThread, noteMessage, openingThread, rootsState, setDock, setFocusBox, setShown, setThread } from './store.js';
import { buildHead, followChain, infoNodes, loadInfo, paintHead } from './thread-head.js';
import { findWaits, renderCards } from './cards.js';
import { buildDock } from './dock.js';
import { edge } from './edge.js';
import { linkReload, route } from './conversation.js';
import { asked, where } from './links.js';
import { wantedOf } from './roots.js';
import { titleFacts } from './thread-name.js';

/** The one thread view, moved into a page while it shows a conversation; again: built anew. */
export function lendThread(slot, id, again = false) {
  if (el.view.parentElement !== slot) {
    slot.append(el.view);
    const s = $('.tv-scroll', el.view);
    if (s) s.scrollTop = s.scrollHeight; // a moved scroller starts at the top
  }
  return again || state.sel !== id || !state.shown ? loadThread(id) : null;
}
export let keysHeld = null; // set while a box that had the focus is being replaced: the newest wait owns it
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
function viewSkeleton() {
  setDock(null);
  el.view.replaceChildren(h('div', { class: 'tv' },
    h('div', { class: 'tv-head' }, listButton(), h('div', { class: 'tv-head-main' }, sk('55%', '1.375rem'), sk('35%', '0.875rem', { marginTop: '0.75rem' }))),
    h('div', { class: 'tv-scroll' }, h('div', { class: 'tv-col' }, skCard(), skCard(), skCard()))));
  paintFolds();
}
/** What stands where no thread does: the list can still be brought back from there. */
function viewAlone(...what) {
  el.view.replaceChildren(h('div', { class: 'tv-alone' }, listButton(), empty(...what)));
  paintFolds();
}
export function viewEmpty() {
  viewAlone('message', 'No thread selected', 'Pick a thread from the list. Press c to start a new one, or ' + MOD + ' K to search.');
}
export function closeThread() {
  loadSeq++;
  dropThread();
  redraw('row', null);
  const first = $('[role="option"]', el.threadlistWrap);
  if (first) first.setAttribute('tabindex', '0');
  viewEmpty();
}
let loadSeq = 0;
export function loadThread(id) {
  const loaded = readThread(id);
  // A load that starts while keys are held takes the hold over.
  if (keysHeld) holdKeys(loaded);
  return loaded;
}
linkReload((t) => loadThread(t.id));
/** The newest rows, or those around the starting message `near` where it is older than they reach. */
async function readRows(id, near) {
  const page = (more) => api('/api/thread?threadId=' + id + '&roots=1' + more);
  const data = await page('');
  const oldest = data.roots?.[data.roots.length - 1];
  if (!near || near.threadId !== id || !oldest || near.seq >= oldest.seq) return { data, mode: 'latest' };
  return { data: await page('&before=' + (near.seq + 21)), mode: 'around' };
}
/** The starting message the address asks for, itself or through one of its replies; null for none. */
async function askedRoot(id) {
  const { m, c } = wantedOf(where().page, where().args, asked());
  if (!m && !c) return null;
  try { return (await api('/api/thread?threadId=' + id + '&root=' + (m || c))).messages[0]; } catch (e) {
    if (e.code !== 'bad_request') throw e;
    return null; // route() says it
  }
}
async function readThread(id) {
  openingThread(id, location.pathname);
  viewSkeleton();
  const seq = ++loadSeq;
  try {
    const { data, mode } = await readRows(id, await askedRoot(id));
    if (seq !== loadSeq) return;
    const known = state.index.get(id);
    setThread(Object.assign({ id, conv: null, seen: new Set(), roots: new Map(), waits: new Map() }, rootsState(data, mode),
      { writers: data.writers, direct: data.direct || null, purpose: data.purpose || null, note: data.note || null,
        earlier: data.earlier, handoff: data.handoff, group: data.group, parent: data.parent, left: data.left,
        continues: data.continues, continuedBy: data.continuedBy, name: data.name !== undefined ? data.name : (known && known.name) || null,
        state: data.state || (known && known.state) || 'open', stateAt: data.stateAt || (known && known.stateAt) || null,
        stateBy: data.stateBy || (known && known.stateBy) || null, archived: data.archived !== undefined ? !!data.archived : !!(known && known.archived) },
      titleFacts(data)));
    state.thread.messages.forEach(noteMessage);
    renderThread();
    const scroll = $('.tv-scroll', el.view);
    scroll.scrollTop = scroll.scrollHeight;
    restoreAt(scroll);
    if (state.focusBox === id) $('.dock textarea', el.view)?.focus({ preventScroll: true });
    setFocusBox(null);
    if (state.thread.continuedBy) followChain(state.thread);
    findWaits();
    await route();
  } catch (e) {
    if (seq !== loadSeq) return;
    setShown(null);
    setFocusBox(null);
    if (e.code === 'unknown_thread') { closeThread(); toast('Thread t' + id + ' does not exist.', 'info'); chatTo(chat(), { replace: true }); return; }
    viewAlone('alert', 'Could not open this thread', e.message, { label: 'Try again', run: () => loadThread(id) });
  }
}
function renderThread() {
  const t = state.thread;
  const col = h('div', { class: 'tv-col', id: 'tv-col' });
  const scroll = h('div', { class: 'tv-scroll' }, col);
  const pill = h('button', { type: 'button', class: 'newpill', id: 'newpill', hidden: true, tip: 'Go to the newest message', onclick: () => {
    // To what is new: a row that got a reply stays where it is.
    const row = document.getElementById(pill.dataset.to);
    row?.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    pill.hidden = true;
  } }, icon('down2', 's'), 'New messages');
  scroll.addEventListener('scroll', () => { if (nearBottom(scroll)) pill.hidden = true; }, { passive: true });
  const side = h('aside', { class: 'tv-info', id: 'tv-info', 'aria-label': 'Thread details' }, h('div', { tabindex: '0' }, infoNodes(t)));
  side.append(edge('info', side));
  el.view.replaceChildren(h('div', { class: 'tv' }, buildHead(t), h('div', { class: 'tv-body' }, scroll, pill), buildDock(t).node), side);
  paintHead();
  paintFolds();
  renderCards();
  loadInfo();
}
