/* One thread: opening it, the reading place, lending the view to a page. */
import { $, MOD, el, empty, h, icon, nearBottom, reduced, sk, skCard } from './dom.js';
import { redraw, state } from './state.js';
import { api } from './api.js';
import { toast } from './windows.js';
import { restoreAt } from './nav.js';
import { chat } from './links.js';
import { chatTo } from './jump.js';
import { dropThread, noteMessage, openingThread, setDock, setFocusBox, setShown, setThread } from './store.js';
import { buildHead, followChain, infoNodes, loadInfo, paintHead } from './thread-head.js';
import { renderCards } from './cards.js';
import { buildDock } from './dock.js';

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
    h('div', { class: 'tv-head' }, h('div', { class: 'tv-head-main' }, sk('55%', '22px'), sk('35%', '14px', { marginTop: '12px' }))),
    h('div', { class: 'tv-scroll' }, h('div', { class: 'tv-col' }, skCard(), skCard(), skCard()))));
}
export function viewEmpty() {
  el.view.replaceChildren(empty('message', 'No thread selected', 'Pick a thread from the list. Press c to start a new one, or ' + MOD + ' K to search.'));
}
export function closeThread() {
  loadSeq++;
  dropThread();
  redraw('row', null);
  const first = $('[role="option"]', el.list);
  if (first) first.setAttribute('tabindex', '0');
  viewEmpty();
}
let loadSeq = 0;
/** Whether the thread's first message, loaded or not, is an announcement to everyone. */
async function beganWithEveryone(id, loaded) {
  const first = loaded.find((m) => m.seq === 0)
    || (await api('/api/thread?threadId=' + id + '&around=0&radius=0').catch(() => ({ messages: [] }))).messages[0];
  return !!first?.everyone;
}
export function loadThread(id, msg) {
  const loaded = readThread(id, msg);
  // A load that starts while keys are held takes the hold over.
  if (keysHeld) holdKeys(loaded);
  return loaded;
}
async function readThread(id, msg) {
  openingThread(id, location.pathname);
  viewSkeleton();
  const seq = ++loadSeq;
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
    const announced = await beganWithEveryone(id, data.messages);
    if (seq !== loadSeq) return;
    const messages = data.messages.slice().sort((a, b) => a.seq - b.seq);
    const omitted = around === null ? (data.omitted || 0) : 0;
    const known = state.index.get(id);
    setThread(Object.assign({ id, messages, latestSeq: data.latestSeq, omitted, mode: around === null ? 'latest' : 'around',
      topSeq: messages.length ? messages[0].seq : 0, hasEarlier: around === null ? omitted > 0 : (messages.length > 0 && messages[0].seq > 0) },
      { announced, group: data.group, parent: data.parent,
        continues: data.continues, continuedBy: data.continuedBy, name: data.name !== undefined ? data.name : (known && known.name) || null,
        state: data.state || (known && known.state) || 'open', stateAt: data.stateAt || (known && known.stateAt) || null,
        stateBy: data.stateBy || (known && known.stateBy) || null, archived: data.archived !== undefined ? !!data.archived : !!(known && known.archived) }));
    messages.forEach(noteMessage);
    renderThread();
    const scroll = $('.tv-scroll', el.view);
    const hit = around === null ? null : $('#m-' + msg, el.view);
    if (hit) { hit.classList.add('hit', 'flash'); hit.scrollIntoView({ block: 'center' }); }
    else scroll.scrollTop = scroll.scrollHeight;
    restoreAt(scroll);
    if (state.focusBox === id) $('.dock textarea', el.view)?.focus({ preventScroll: true });
    setFocusBox(null);
    if (state.thread.continuedBy) followChain(state.thread);
  } catch (e) {
    if (seq !== loadSeq) return;
    setShown(null);
    setFocusBox(null);
    if (e.code === 'unknown_thread') { closeThread(); toast('Thread t' + id + ' does not exist.', 'info'); chatTo(chat(), { replace: true }); return; }
    el.view.replaceChildren(empty('alert', 'Could not open this thread', e.message, { label: 'Try again', run: () => loadThread(id, msg) }));
  }
}
function renderThread() {
  const t = state.thread;
  const col = h('div', { class: 'tv-col', id: 'tv-col' });
  const scroll = h('div', { class: 'tv-scroll' }, col);
  const pill = h('button', { type: 'button', class: 'newpill', id: 'newpill', hidden: true, onclick: () => {
    scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
    pill.hidden = true;
  } }, icon('down2', 's'), 'New messages');
  scroll.addEventListener('scroll', () => { if (nearBottom(scroll)) pill.hidden = true; }, { passive: true });
  el.view.replaceChildren(h('div', { class: 'tv' }, buildHead(t), h('div', { class: 'tv-body' }, scroll, pill), buildDock(t)),
    h('aside', { class: 'tv-info', id: 'tv-info', 'aria-label': 'Thread details', tabindex: '0' }, infoNodes(t)));
  paintHead();
  renderCards();
  loadInfo();
}
