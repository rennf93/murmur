/* The keyboard shortcuts. */
import { el, signedOut, typing } from './dom.js';
import { state } from './state.js';
import { closeLayer, layers, menuKeys, openKeys, openedPop, toast, trapTab } from './windows.js';
import { PAGES, chatHash, chatPage, closeNav, go, page } from './nav.js';
import { viewShown } from './jump.js';
import { allIn, bulkApply, clearPicks, markDoneUi, targetThreads, togglePick } from './bulk.js';
import { goView, stepThread } from './threads.js';
import { approveNewest, replyToLast } from './cards.js';
import { keysHeld } from './thread.js';
import { openComposer } from './compose.js';
import { openPalette } from './palette.js';

let gPending = false;
let gTimer = null;
const focusedRow = () => document.activeElement && document.activeElement.closest && document.activeElement.closest('#threadlist [data-id]');
function markOpenDone() {
  // The open thread is what the owner is reading; a focused row only counts when nothing is open.
  const f = focusedRow();
  const id = state.thread ? state.thread.id : f ? Number(f.dataset.id) : null;
  const ent = id != null && state.inbox && state.inbox.threads.find((x) => x.threadId === id);
  if (ent) markDoneUi((ent.messages || []).map((m) => m.id)); else toast('Nothing waiting on you in this thread.', 'info');
}
function pickFocused(e) {
  const f = focusedRow();
  const id = f ? Number(f.dataset.id) : state.sel;
  if (id != null) { e.preventDefault(); togglePick(id, false); }
}
/** R and E on the picked threads, or the one at hand: resolve or archive, and back again. */
function resolveOrArchive(e) {
  const ids = targetThreads();
  if (!ids.length) return;
  e.preventDefault();
  const { resolved, archived } = allIn(ids);
  if (e.key === 'R') bulkApply(resolved ? 'reopen' : 'resolve', ids); else bulkApply(archived ? 'unarchive' : 'archive', ids);
}
export function onKey(e) {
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
    case 'e': markOpenDone(); break;
    case 'a': e.preventDefault(); approveNewest(); break;
    case 'x': pickFocused(e); break;
    case 'R': case 'E': resolveOrArchive(e); break;
    case 'g': gPending = true; gTimer = setTimeout(() => { gPending = false; }, 1000); break;
    case '?': e.preventDefault(); openKeys(); break;
    case '/': e.preventDefault(); openPalette(); break;
    default:
  }
}
