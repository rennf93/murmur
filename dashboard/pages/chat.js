/* Chat: the list of threads and people, and the open thread. Choosing a thread swaps it beside the list. */
import { $, debounce, el, elsewhere, signedOut } from '../dom.js';
import { onRedraw, state } from '../state.js';
import { asked, chat, where } from '../links.js';
import { handed } from '../handover.js';
import { moved } from '../windows.js';
import { keepAt, keptList, mqNarrow, returning, setReturning, showList, showPane } from '../nav.js';
import { chatTo, keepChat, lastChat } from '../jump.js';
import { refilter, selectThread, setPeerQuery, setShown, setWords } from '../store.js';
import { hideRowAct } from '../picks.js';
import { markDoneUi } from '../bulk.js';
import { fitRows, listKeys, markOpenRow, renderList, sayList, setView, showAsked, showPeople } from '../threads.js';
import { PINNED, pinsOpen, readList } from '../list-rows.js';
import { foldSection } from '../prefs.js';
import { listed, pinMessage, pinThread } from '../pins.js';
import { closeThread, loadThread, viewEmpty } from '../thread.js';
import { route } from '../conversation.js';
import { edge } from '../edge.js';
import { renderPeers } from '../sidebar.js';
import { followGroup } from '../thread-head.js';
import { start } from '../frame.js';

/** The chat page for an address: [], ['t214'] or ['t214', 'm6574']. */
function openChat(args) {
  if (signedOut()) return;
  keepChat();
  const tm = /^t(\d+)$/.exec(args[0] || '');
  if (!tm) {
    if (!mqNarrow.matches) { if (state.sel != null) closeThread(); return; }
    const back = state.pane === 'view';
    showPane('list');
    const row = back && state.sel != null ? $('[data-id="' + state.sel + '"]', el.threadlistWrap) : null;
    if (row) row.focus({ preventScroll: true });
    return;
  }
  const id = Number(tm[1]);
  showPane('view');
  // Already there: coming back keeps the loaded messages, the scroll position and a half written reply.
  if (state.thread && state.thread.id === id && state.shown === location.pathname) return;
  selectThread(id);
  markOpenRow(id);
  // The same thread keeps its column; a column read around a search hit is read again when the hit is left.
  if (state.thread?.id === id && state.shown && (state.thread.mode === 'latest' || args[1])) { setShown(location.pathname); route(); return; }
  loadThread(id);
}

function wireList() {
  const later = debounce(refilter, 200);
  const finds = [[el.peerFilter, (q) => { setPeerQuery(q); renderPeers(); sayList(); }], [el.threadFilter, (q) => { setWords(q); later(); }]];
  for (const [field, find] of finds) {
    field.addEventListener('input', () => find(field.value));
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && field.value) { e.stopPropagation(); field.value = ''; find(''); }
    });
  }
  // The tabs are links: a click shows the list here, a new browser tab follows the address.
  for (const [link, show] of [[el.segWaiting, () => setView('waiting')], [el.segAll, () => setView('all')], [el.segPeople, showPeople]]) {
    link.addEventListener('click', (e) => { if (!elsewhere(e)) { e.preventDefault(); show(); } });
  }
  // Before the link moves focus there: the list may be folded away, or behind People.
  el.skip.addEventListener('click', () => { showList(); if (state.people) setView(state.view); }, true);
  el.threadlistWrap.addEventListener('keydown', listKeys);
  el.pinHead.addEventListener('click', () => { foldSection(PINNED, pinsOpen()); renderList(); });
  new ResizeObserver(fitRows).observe(el.list);
}
function wireRowActions() {
  el.rowDone.addEventListener('click', () => {
    const id = Number(el.rowAct.dataset.id);
    const ent = state.inbox && state.inbox.threads.find((x) => x.threadId === id);
    if (ent) {
      const row = $('[data-id="' + id + '"]', el.threadlistWrap);
      markDoneUi((ent.messages || []).map((m) => m.id));
      if (row) row.focus({ preventScroll: true });
    }
  });
  el.rowPin.addEventListener('click', () => {
    const { id, pin } = el.rowAct.dataset;
    // The bar goes when the rows move: the row keeps the focus, and where it left the list the first one takes it.
    const row = $(pin ? '[data-pin="' + pin + '"]' : '[data-id="' + id + '"]', el.threadlistWrap);
    row?.focus({ preventScroll: true });
    (pin ? pinMessage(Number(pin)) : pinThread(listed(Number(id))))
      .then(() => { if (document.activeElement === document.body) $('[role="option"]', el.threadlistWrap)?.focus({ preventScroll: true }); });
  });
  for (const part of [el.rowAct, el.pinlist, el.list]) {
    part.addEventListener('mouseleave', () => hideRowAct());
    part.addEventListener('focusout', () => hideRowAct());
  }
}
/** A link to a chat address is followed inside this document. */
function followChatLink(e) {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || e.defaultPrevented || elsewhere(e) || a.target || a.origin !== location.origin) return;
  if (a.pathname !== chat() && !a.pathname.startsWith(chat() + '/')) return;
  e.preventDefault();
  chatTo(a.pathname);
}
/** The list the address asks for. A bare address reached from another page brings back the one this tab left. */
function restoreList() {
  let params = asked();
  if (!returning && !['list', 'show', 'kinds', 'with', 'words', 'q'].some((k) => params[k])) {
    params = Object.fromEntries(new URL(lastChat(), location.href).searchParams);
  }
  readList(params);
  el.peerFilter.value = state.peerQ;
  if (handed.showList) showList();
  // Another page sent the reader to a list of its own: that one starts at the top.
  let scroll = handed.showList ? 0 : keptList?.scroll;
  onRedraw('loaded', () => { if (scroll) { el.threadlistWrap.scrollTop = scroll; scroll = 0; } });
}
function wire() {
  wireList();
  wireRowActions();
  el.viewPane.append(edge('list', el.foldList));
  document.addEventListener('click', followChatLink);
  window.addEventListener('popstate', () => { keepAt(); setReturning(true); moved(); showAsked(asked()); openChat(where().args); });
  onRedraw('address', () => openChat(where().args));
  restoreList();
  renderPeers();
  renderList();
  viewEmpty();
  showPane('list');
}

start({ id: 'chat', wire, open: (host, args) => openChat(args), refresh: followGroup });
