/* Chat: the list of threads and people, and the open thread. Choosing a thread swaps it beside the list. */
import { $, el, elsewhere, signedOut } from '../dom.js';
import { onRedraw, state } from '../state.js';
import { chat, where } from '../links.js';
import { handed } from '../handover.js';
import { moved } from '../windows.js';
import { keepAt, keptList, mqNarrow, setReturning, showList, showPane } from '../nav.js';
import { chatTo, keepChat, scrollToMsg } from '../jump.js';
import { selectThread, setFilter, setPeerQuery, setPeopleTab, setPersonFilter, setShown, setViewName, toggleKind } from '../store.js';
import { hideRowAct } from '../picks.js';
import { markDoneUi } from '../bulk.js';
import { fitRows, listKeys, markOpenRow, renderList, setView, showPeople } from '../threads.js';
import { closeThread, loadThread, viewEmpty } from '../thread.js';
import { renderPeers } from '../sidebar.js';
import { followGroup } from '../thread-head.js';
import { start } from '../frame.js';

/** The chat page for an address: [], ['t214'] or ['t214', 'm6574']. */
function openChat(args) {
  if (signedOut()) return;
  keepChat();
  const tm = /^t(\d+)$/.exec(args[0] || '');
  const mm = /^m(\d+)$/.exec(args[1] || '');
  if (!tm) {
    if (!mqNarrow.matches) { if (state.sel != null) closeThread(); return; }
    const back = state.pane === 'view';
    showPane('list');
    const row = back && state.sel != null ? $('[data-id="' + state.sel + '"]', el.list) : null;
    if (row) row.focus({ preventScroll: true });
    return;
  }
  const id = Number(tm[1]);
  const msg = mm ? Number(mm[1]) : null;
  showPane('view');
  // Already there: coming back keeps the loaded messages, the scroll position and a half written reply.
  if (state.thread && state.thread.id === id && state.shown === location.pathname) return;
  selectThread(id);
  markOpenRow(id);
  // a link lands at once: navigating cuts a smooth scroll short
  if (msg && state.thread && state.thread.id === id && $('#m-' + msg, el.view)) { setShown(location.pathname); scrollToMsg(msg, true, 'instant'); return; }
  loadThread(id, msg);
}

function wireList() {
  el.peerFilter.addEventListener('input', () => { setPeerQuery(el.peerFilter.value); renderPeers(); });
  el.peerFilter.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.peerFilter.value) { e.stopPropagation(); el.peerFilter.value = ''; setPeerQuery(''); renderPeers(); }
  });
  el.segWaiting.addEventListener('click', () => setView('waiting'));
  el.segAll.addEventListener('click', () => setView('all'));
  el.segPeople.addEventListener('click', showPeople);
  // Before the link moves focus there: the list may be folded away, or behind People.
  el.skip.addEventListener('click', () => { showList(); if (state.people) setView(state.view); }, true);
  el.list.addEventListener('keydown', listKeys);
  new ResizeObserver(fitRows).observe(el.list);
}
function wireRowActions() {
  el.rowAct.addEventListener('click', () => {
    const id = Number(el.rowAct.dataset.id);
    const ent = state.inbox && state.inbox.threads.find((x) => x.threadId === id);
    if (ent) {
      const row = $('[data-id="' + id + '"]', el.list);
      markDoneUi((ent.messages || []).map((m) => m.id));
      if (row) row.focus({ preventScroll: true });
    }
  });
  el.rowAct.addEventListener('mouseleave', () => hideRowAct());
  el.rowAct.addEventListener('focusout', () => hideRowAct());
  el.list.addEventListener('mouseleave', () => hideRowAct());
  el.list.addEventListener('focusout', () => hideRowAct());
}
/** A link to a chat address is followed inside this document. */
function followChatLink(e) {
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || e.defaultPrevented || elsewhere(e) || a.target || a.origin !== location.origin) return;
  if (a.pathname !== chat() && !a.pathname.startsWith(chat() + '/')) return;
  e.preventDefault();
  chatTo(a.pathname);
}
/** The list as this tab left it: view, filter, kinds and person now, the scroll place once the rows are there. */
function restoreList() {
  if (keptList) {
    setViewName(keptList.view);
    setPeopleTab(!!keptList.people);
    setFilter(keptList.tfilter);
    keptList.kinds.forEach(toggleKind);
    setPersonFilter(keptList.person);
  }
  if (handed.view) setViewName(handed.view);
  if (handed.person) { setPersonFilter(handed.person); setViewName('all'); }
  if (handed.view || handed.person) { setPeopleTab(false); showList(); }
  // Another page sent the reader to a list of its own: that one starts at the top.
  let scroll = handed.view || handed.person ? 0 : keptList?.scroll;
  onRedraw('loaded', () => { if (scroll) { el.threadlistWrap.scrollTop = scroll; scroll = 0; } });
}
function wire() {
  wireList();
  wireRowActions();
  document.addEventListener('click', followChatLink);
  window.addEventListener('popstate', () => { keepAt(); setReturning(true); moved(); openChat(where().args); });
  onRedraw('address', () => openChat(where().args));
  restoreList();
  renderPeers();
  renderList();
  viewEmpty();
  showPane('list');
}

start({ id: 'chat', wire, open: (host, args) => openChat(args), refresh: followGroup });
