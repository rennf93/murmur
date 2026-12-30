/* The keyboard shortcuts. */
import { $, el, focusedRow, rowThread, signedOut, typing } from './dom.js';
import { redraw, state } from './state.js';
import { closeLayer, layers, menuKeys, openKeys, openedPop, toast, trapTab } from './windows.js';
import { listSeen, toggleInfo, toggleList } from './nav.js';
import { where } from './links.js';
import { GO, KEY } from './keymap.js';
import { PLACES, goPlace, goView, viewShown } from './jump.js';
import { allIn, bulkApply, markDoneUi, targetThreads } from './bulk.js';
import { approveNewest, replyToLast } from './cards.js';
import { keysHeld } from './thread.js';
import { openComposer } from './compose.js';
import { openPalette } from './palette.js';
import { openNext, walked } from './waiting.js';
import { canPin, listed, pinThread } from './pins.js';

const ANYWHERE = [KEY.compose, KEY.waiting, KEY.go, KEY.help, KEY.search];
const ON_A_THREAD = [KEY.reply, KEY.approve, KEY.pin, KEY.done, KEY.resolve, KEY.archive, KEY.info];
let gPending = false;
let gTimer = null;
/** The thread of the pinned message's row that has the focus: a key acts on it, never on the open one. */
const onPinned = () => Number(focusedRow()?.dataset.pinThread) || null;
function markOpenDone() {
  // The open thread is what the owner is reading; a focused row only counts when nothing is open.
  const f = focusedRow();
  const id = onPinned() ?? (state.thread ? state.thread.id : f ? rowThread(f) : null);
  const ent = id != null && state.inbox && state.inbox.threads.find((x) => x.threadId === id);
  // Where the walk stands, its message alone.
  const at = state.thread?.id === id && walked();
  const ids = ((ent && ent.messages) || []).map((m) => m.id).filter((m) => !at || m === at.id);
  if (ids.length) markDoneUi(ids); else toast(at ? 'This message no longer waits on you.' : 'Nothing waiting on you in this thread.', 'info');
}
/** A letter typed where the walk stands is the start of the answer: it goes to the box, which the browser then writes it in. */
function intoBox(e) {
  if (e.key.length !== 1 || e.key === ' ' || Object.values(KEY).includes(e.key) || !walked()) return false;
  const box = $('#tv-conv .dock-ta', el.view);
  box?.focus();
  return !!box;
}
/** R and E on the picked threads, or the one at hand: resolve or archive, and back again. */
function resolveOrArchive(e) {
  const ids = targetThreads();
  if (!ids.length) return;
  e.preventDefault();
  const { resolved, archived } = allIn(ids);
  if (e.key === KEY.resolve) bulkApply(resolved ? 'reopen' : 'resolve', ids); else bulkApply(archived ? 'unarchive' : 'archive', ids);
}
export function onKey(e) {
  if (signedOut()) return;
  if (openedPop && menuKeys(e)) return;
  const top = layers[layers.length - 1];
  if (e.key === 'Escape') {
    if (top) { e.preventDefault(); closeLayer(top.el); }
    else if (state.picked.size && !typing(e.target)) redraw('unpick');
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
    if (e.key === GO.waiting) { e.preventDefault(); goView('waiting'); return; }
    if (e.key === GO.all) { e.preventDefault(); goView('all'); return; }
    const to = PLACES.find((x) => x.key === e.key && x.here?.() !== false);
    if (to) { e.preventDefault(); goPlace(to); return; }
  }
  if (intoBox(e)) return;
  // These answer in the open thread, which is not the one of that row.
  if ((e.key === KEY.reply || e.key === KEY.approve) && onPinned()) return;
  // The keys that act on a thread belong to the chat page: elsewhere it is not on screen.
  // A conversation lent to another page takes the keys of one thread, not those of the list.
  if (where().page !== 'chat' && !ANYWHERE.includes(e.key) && !(viewShown() && ON_A_THREAD.includes(e.key))) return;
  switch (e.key) {
    case KEY.next: redraw('step', 1); break;
    case KEY.prev: redraw('step', -1); break;
    case KEY.reply: e.preventDefault(); replyToLast(); break;
    case KEY.waiting: e.preventDefault(); openNext(); break;
    case KEY.compose: e.preventDefault(); openComposer(); break;
    case KEY.done: markOpenDone(); break;
    case KEY.approve: e.preventDefault(); approveNewest(); break;
    case KEY.pin: {
      const t = onPinned() ? listed(onPinned()) : state.thread;
      if (t && canPin()) pinThread(t);
      break;
    }
    case KEY.pick: if (listSeen()) redraw('pick', e); break;
    case KEY.list: if (where().page === 'chat') toggleList(); break;
    case KEY.info: toggleInfo(); break;
    case KEY.resolve: case KEY.archive: resolveOrArchive(e); break;
    case KEY.go: gPending = true; gTimer = setTimeout(() => { gPending = false; }, 1000); break;
    case KEY.help: e.preventDefault(); openKeys(); break;
    case KEY.search: e.preventDefault(); openPalette(); break;
    default:
  }
}
