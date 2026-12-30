/* The thread list. */
import { $, cutName, el, empty, h, icon, px, reduced, rolls, skRow } from './dom.js';
import { onRedraw, redraw, state } from './state.js';
import { COUNT_SAYS, KINDS, KIND_SAYS, PART_SAYS, STATE_SAYS, WAITING_SAYS, fmtN, nameOf, plural, subjectParts, timeEl } from './format.js';
import { GO, withGo } from './keymap.js';
import { api } from './api.js';
import { announce, openMenu, openedPop, toast } from './windows.js';
import { mqNarrow, showList } from './nav.js';
import { chat, search, thread, visit, where, withAsked } from './links.js';
import { chatTo, keepChat, openThread } from './jump.js';
import { groupItem, groupTip, plusBtn, stack } from './people.js';
import {
  addOlder, clearFilters, filterQS, listError, listQS, loadThreads, PAGE, refilter, reloadAll, setFilter, setPeopleTab, setPersonFilter, setViewName,
  toggleKind,
  unpickThread
} from './store.js';
import {
  baseRows, currentRows, listAddress, listAsk, pinnedRows, pinsOpen, readList, rowGroups, channelName, shownRows, threadsShown
} from './list-rows.js';
import { marked } from './search-query.js';
import { clearPicks, hideRowAct, renderBulk, showRowAct, togglePick } from './picks.js';
import { toWaiting } from './waiting.js';

/* What the list showed last: which rows are new, and which kinds to offer. */
let rowsEnter = true;
const seenRows = new Set();
let freshRows = new Set();
let kindsSeen = new Set();
let answered = '';
async function loadOlder() {
  const last = state.threads[state.threads.length - 1];
  if (!last) return;
  const qs = filterQS();
  const btn = $('button', el.listMore);
  if (btn) { btn.disabled = true; btn.textContent = 'Loading...'; }
  try {
    const page = await api('/api/threads?limit=' + PAGE + qs + '&beforeAt=' + last.lastAt + '&beforeId=' + last.threadId);
    if (qs !== filterQS()) return;
    const seen = new Set(state.threads.map((t) => t.threadId));
    addOlder(page.filter((t) => !seen.has(t.threadId)), page.length === PAGE);
  } catch (e) { toast(e.message, 'err'); }
  renderList();
}
export function goWaiting() {
  clearFilters();
  setView('waiting'); redraw('people');
}
function setPerson(handle) {
  setPersonFilter(handle);
  redraw('people');
  if (handle && state.view === 'waiting') setView('all'); else refilter();
}
// Not for a finger: iOS takes a tap that brings something up as pointing, and opens nothing.
const overRow = (e) => { if (e.type === 'focus' ? e.currentTarget.matches(':focus-visible') : e.pointerType !== 'touch') showRowAct(e.currentTarget); };
function rowEl(r, tabbable, idx) {
  const picked = state.picked.has(r.id);
  const sp = r.direct ? { text: channelName(r.direct) } : subjectParts(r.name, r.subject);
  const { team, more, listed } = rowGroups(r.group, r.groups);
  const shown = r.kinds.slice(0, r.tstate === 'resolved' || r.archived ? 1 : 2);
  const hidden = more + r.kinds.length - shown.length;
  const labels = () => listed.map((g) => ({ ...groupItem(g.name), sub: g.says }))
    .concat(r.kinds.map((k) => ({ dot: k, label: k })));
  const fresh = freshRows.has(r.id);
  const address = listAddress(thread(r.id, r.hit?.id));
  const node = h('a', { href: address, draggable: 'false',
    class: 'row' + (r.pending ? ' pend' : '') + (picked ? ' picked' : '') + (fresh ? ' ins' : '') + (rowsEnter && idx < 10 ? ' row-in' : ''),
    role: 'option', id: 'row-' + r.id, tabindex: tabbable ? '0' : '-1', 'aria-selected': String(picked),
    'aria-current': r.id === state.sel ? 'true' : null, 'data-id': r.id,
    onclick: (e) => { if (e.shiftKey) { e.preventDefault(); togglePick(r.id, true); } },
    onpointerenter: overRow, onfocus: overRow, style: rowsEnter && idx < 10 ? { animationDelay: idx * 28 + 'ms' } : null },
    h('span', { class: 'chk', 'aria-hidden': 'true', onclick: (e) => { e.preventDefault(); e.stopPropagation(); togglePick(r.id, e.shiftKey); } },
      icon('check', 'xs')),
    h('div', { class: 'row-top' },
      sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null,
      h('span', { class: 'row-subject', text: sp.text || '(no subject)' }),
      r.part ? h('span', { class: 'row-part', tip: PART_SAYS, text: 'Part ' + r.part }) : null,
      timeEl(r.lastAt, 'row-time')),
    h('div', { class: 'row-mid' },
      r.hit ? h('div', { class: 'row-prev hit' }, h('span', { text: nameOf(r.hit.sender) }), h('span', null, marked(r.hit.snippet)))
        : h('div', { class: 'row-prev', text: r.preview }),
      r.direct ? h('span', { class: 'badge', tip: 'Only you and this session' }, icon('message', 'xs'), 'Direct')
        : team ? h('span', { class: 'badge grp', tip: groupTip(team, listed[0].says), text: '@' + team,
          onpointerenter: (e) => { e.currentTarget.dataset.tip = groupTip(team, listed[0].says); } }) : null),
    h('div', { class: 'row-bot' }, stack(r.participants, 3, true),
      h('span', { class: 'num count-l', tip: COUNT_SAYS }, icon('message', 'xs'), fmtN(r.count),
        h('span', { class: 'count-w', text: r.count === 1 ? ' message' : ' messages' })),
      h('span', { class: 'tags' },
        r.pending ? rolls(h('span', { class: 'badge ink num', tip: WAITING_SAYS, text: fmtN(r.pending) + ' waiting', ...toWaiting(r.id),
          onpointerleave: () => node.setAttribute('href', address) }), 'row:' + r.id) : null,
        r.tstate === 'resolved' ? h('span', { class: 'badge ok', tip: STATE_SAYS.resolved }, icon('check', 'xs'), 'Resolved') : null,
        r.archived ? h('span', { class: 'badge', tip: STATE_SAYS.archived, text: 'Archived' }) : null,
        shown.map((k) => h('span', { class: 'badge k-' + k, tip: KIND_SAYS[k], text: k }))),
      Object.assign(plusBtn(hidden, 'Groups and kinds', labels, 'badge', true), { hidden: !hidden })));
  $('.plus.badge', node).dataset.n = String(hidden);
  return node;
}
/** A pinned message: its first line, who wrote it and in which thread. It opens there. */
function messageRow(r, tabbable) {
  const { message: m } = r;
  const where = r.direct ? channelName(r.direct) : subjectParts(r.name, r.subject).text;
  return h('a', { href: listAddress(thread(m.threadId, m.id)), draggable: 'false', class: 'row row-msg', role: 'option', 'aria-selected': 'false',
    tabindex: tabbable ? '0' : '-1', 'data-pin': m.id, 'data-pin-thread': r.id, onpointerenter: overRow, onfocus: overRow },
  h('div', { class: 'row-top' }, h('span', { class: 'row-subject', text: m.firstLine || '(no text)' }), timeEl(m.createdAt, 'row-time')),
  h('div', { class: 'row-mid' }, h('div', { class: 'row-prev', text: nameOf(m.sender) + ' in ' + where })));
}
/* A badge is never cut. A line too narrow gives up the word behind the count, then moves kinds behind the "+N", then takes a line of its own. */
function fitRow(row) {
  if (!row.clientWidth) return;
  const tags = $('.tags', row);
  const plus = $('.plus.badge', row);
  const [indent, gap] = [px(34), px(4)];
  // Hover, focus and picking indent the row: fit for that, so the line never changes under the pointer.
  const room = () => tags.clientWidth - (indent - parseFloat(getComputedStyle(row).paddingLeft));
  const over = () => [...tags.children].filter((n) => !n.hidden).reduce((w, n) => w + n.offsetWidth + gap, -gap) > room();
  const count = (n) => {
    const say = n + ' more, show all groups and kinds';
    plus.hidden = !n;
    plus.dataset.tip = say;
    plus.firstChild.textContent = '+' + n;
    plus.lastChild.textContent = say;
  };
  let n = Number(plus.dataset.n);
  row.classList.remove('tight', 'tags-below');
  for (const b of tags.children) b.hidden = false;
  count(n);
  if (over()) row.classList.add('tight');
  for (const b of [...tags.querySelectorAll('[class*="k-"]')].reverse()) {
    if (!over()) break;
    b.hidden = true;
    count(++n);
  }
  row.classList.toggle('tags-below', over());
}
export const fitRows = () => el.threadlistWrap.querySelectorAll('[role="option"][data-id]').forEach(fitRow);
/** What the list shows is in the address, and the address is kept for the way back. */
export function sayList() {
  if (where().page !== 'chat') return;
  // Browsers limit how often an address may be replaced, and the list is drawn on every change.
  const to = listAddress();
  if (to !== location.pathname + location.search) history.replaceState(history.state, '', to);
  keepChat();
}
function renderSeg() {
  sayList();
  const n = state.inbox ? state.inbox.unreadTotal : 0;
  el.segWaitingN.textContent = n ? fmtN(n) : '';
  el.segWaitingN.classList.remove('roll');
  if (state.inbox) { void el.segWaitingN.offsetWidth; rolls(el.segWaitingN, 'seg'); }
  el.segWaiting.dataset.tip = withGo(plural(n, 'message', 'messages') + ' waiting on you', GO.waiting);
  el.segAll.dataset.tip = withGo('Every thread, newest first', GO.all);
  el.segPeople.dataset.tip = 'Who is on the bus';
  el.segWaiting.setAttribute('aria-label', n ? 'Waiting ' + fmtN(n) + ', on you' : 'Waiting on you');
  const tab = tabNow();
  for (const [link, is, list] of [[el.segWaiting, 'waiting', null], [el.segAll, 'all', 'threads'], [el.segPeople, 'people', 'people']]) {
    if (tab === is) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    link.setAttribute('href', withAsked(chat(), { ...listAsk(), list }));
  }
  // Both lists keep their place: the other one is only out of sight.
  el.threadlistWrap.classList.toggle('off', state.people);
  el.people.classList.toggle('off', !state.people);
  el.chips.hidden = state.people;
  el.peerSearch.hidden = !state.people;
  el.threadSearch.hidden = state.people;
  if (el.threadFilter.value !== state.words) el.threadFilter.value = state.words;
  const finds = state.view === 'waiting' ? 'Search what waits on you' : 'Search threads and messages';
  el.threadFilter.placeholder = finds;
  el.threadFilter.setAttribute('aria-label', finds);
}
const tabNow = () => (state.people ? 'people' : state.view);
function fadeFrom(was) {
  if (reduced || was === tabNow()) return;
  (state.people ? el.people : el.threadlistWrap).animate([{ opacity: 0, transform: 'translateY(4px)' }, {}], { duration: 200, easing: 'ease-out' });
}
const TFILTERS = [['unarchived', 'Active', 'Everything except archived'], ['open', 'Open', 'Not resolved yet'], ['resolved', 'Resolved', 'Marked resolved'],
  ['archived', 'Archived', 'Hidden from the default list'], ['all', 'Everything', 'Including archived']];
function setTFilter(v) {
  if (state.tfilter === v) return;
  setFilter(v); rowsEnter = true; freshRows.clear(); seenRows.clear();
  clearPicks(true);
  renderList();
  loadThreads().catch(listError);
}
const menuChip = (id, on, ic, text, label, items, title, tip) => h('button', { type: 'button', class: 'chip fchip' + (on ? ' on' : ''), id,
  'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': label, tip, onclick: (e) => openMenu(e.currentTarget, items(), { label: title }) },
  icon(ic, 'xs'), text, icon('down', 'xs'));
function tally() {
  const n = currentRows().length;
  return state.view === 'all' && state.hasMore ? fmtN(n) + '+ threads' : plural(n, 'thread', 'threads');
}
/** The line under the search: which threads, which kinds, with whom, and how many that makes. */
function renderChips() {
  const rows = baseRows();
  // Kinds seen without a kind filter, plus the chosen ones: a filtered page holds little else.
  const inRows = new Set(rows.flatMap((r) => r.kinds));
  if (!state.kinds.size) kindsSeen = inRows;
  const present = KINDS.filter((k) => state.kinds.has(k) || (state.kinds.size ? kindsSeen : inRows).has(k));
  const cur = TFILTERS.find((f) => f[0] === state.tfilter);
  const chosen = state.kinds.size > 1 ? state.kinds.size + ' kinds' : [...state.kinds][0];
  const kinds = () => (present.length ? present.map((k) => ({ label: k, dot: k, many: true, checked: state.kinds.has(k),
    run: () => { toggleKind(k); refilter(); } })) : [{ label: 'No kinds in this list', disabled: true }]);
  const parts = [
    // What waits on the owner is shown whatever its state.
    state.view === 'all' ? menuChip('tfilter-btn', state.tfilter !== 'unarchived', 'filter', cur[1], 'Show: ' + cur[1],
      () => TFILTERS.map((f) => ({ label: f[1], sub: f[2], checked: f[0] === state.tfilter, run: () => setTFilter(f[0]) })), 'Show threads',
        'Choose which threads are listed') : null,
    menuChip('kind-btn', !!state.kinds.size, 'tag', chosen || 'Any kind', chosen ? 'Kinds: ' + [...state.kinds].join(', ') : 'Any kind', kinds, 'Kinds',
      'Show only threads with these kinds'),
    state.person ? h('button', { type: 'button', class: 'chip on person', id: 'person-btn', 'aria-label': 'Clear filter, with ' + nameOf(state.person),
      tip: 'Show threads with everyone again', onclick: () => { setPerson(null); $('#kind-btn', el.chips)?.focus({ preventScroll: true }); } },
    h('span', { class: 'with', text: 'With' }), cutName(nameOf(state.person)), icon('x', 'xs')) : null,
    h('span', { class: 'tally' },
      h('span', { class: 'total num', tip: state.view === 'all' && state.hasMore ? 'Loaded so far; there are more' : 'Threads listed below', text: tally() })),
  ];
  const keepFocus = el.chips.contains(document.activeElement) ? document.activeElement.id : null;
  el.chips.replaceChildren(...parts.filter(Boolean));
  if (keepFocus) $('#' + keepFocus, el.chips)?.focus({ preventScroll: true });
}
function sayNotFound(box, filtered) {
  const more = state.view === 'waiting' ? { label: 'Search all threads', tip: 'Look beyond what waits on you', run: () => setView('all') }
    : { label: 'Open Search', tip: 'Search every message', run: () => visit(search(state.words.trim())) };
  const line = filtered || (state.view === 'all' && !['all', 'unarchived'].includes(state.tfilter)) ? 'The filters above are on, too.'
    : state.view === 'waiting' ? 'Only what waits on you was searched.'
    : 'Search also finds ' + (state.tfilter === 'all' ? '' : 'archived threads and ') + 'messages with some of the words.';
  box.replaceChildren(empty('search', 'Nothing found', line, more));
}
function sayNoRows(box) {
  // Never "nothing matches" while there are threads the filter has not been asked about.
  const unread = state.view === 'all' && (state.hasMore || state.listFailed) && (state.person || state.kinds.size);
  const filtered = state.person || state.kinds.size;
  const f = state.tfilter;
  if (state.listFailed) box.replaceChildren(empty('alert', 'Could not load threads', 'The list is not up to date.', { label: 'Try again', run: refilter }));
  else if (state.words.trim()) sayNotFound(box, filtered);
  else if (unread) box.replaceChildren(empty('message', 'No match in the loaded threads', 'Older threads have not been searched yet.',
    { label: 'Load older threads', run: loadOlder }));
  else if (state.view === 'waiting' && !filtered) box.replaceChildren(empty('inbox', 'Nothing is waiting on you',
    'Questions and replies addressed to you will show up here.', { label: 'Browse all threads', run: () => setView('all') }));
  else if (state.view === 'all' && !filtered && f !== 'unarchived') box.replaceChildren(empty('archive',
    'No ' + (f === 'all' ? '' : TFILTERS.find((x) => x[0] === f)[1].toLowerCase() + ' ') + 'threads', 'Nothing matches this view yet.',
    { label: 'Show active threads', run: () => setTFilter('unarchived') }));
  else box.replaceChildren(empty('message', 'No threads here', filtered ? 'Nothing matches the current filters.' : 'Threads appear once agents start talking.',
    filtered ? { label: 'Clear filters', run: () => { clearFilters(); redraw('people'); refilter(); } } : null));
}
/** The section on top. Its rows go by the same keys as the ones below. */
function showPinned(pins, tab) {
  const n = pinnedRows().length;
  el.pinned.hidden = !n;
  el.pinN.textContent = fmtN(n);
  el.pinHead.setAttribute('aria-expanded', String(pinsOpen()));
  el.pinlist.hidden = !pins.length;
  el.pinlist.replaceChildren(...pins.map((r) => (r.message ? messageRow(r, r === tab) : rowEl(r, r === tab, Infinity))));
}
function showRows(host, rows, tab) {
  // A thread that rose moves there: where each row was, then a transform from it.
  const was = new Map(rowsEnter || reduced ? [] : [...host.children].map((n) => [n.dataset.id, n.offsetTop]));
  host.replaceChildren(...rows.map((r, i) => rowEl(r, r === tab, i)));
  for (const n of was.size ? host.children : []) {
    const d = was.has(n.dataset.id) ? was.get(n.dataset.id) - n.offsetTop : 0;
    if (d) n.animate([{ transform: 'translateY(' + d + 'px)' }, { transform: 'none' }], { duration: 250, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
  }
  rowsEnter = false;
}
function dropRows() {
  for (const list of [el.pinlist, el.list]) list.replaceChildren();
  el.pinned.hidden = el.list.hidden = true;
}
/** The row, or a "+N" in it, found again after the repaint: for the focus and for an open list. */
function standing() {
  const inRow = (n) => {
    const row = n?.closest?.('#threadlist-wrap [role="option"]');
    return row && (row.dataset.id ? '[data-id="' + row.dataset.id + '"]' : '[data-pin="' + row.dataset.pin + '"]')
      + (n.classList.contains('plus') ? (n.classList.contains('badge') ? ' .plus.badge' : ' .plus.more') : '');
  };
  const focused = inRow(document.activeElement);
  const listed = openedPop && inRow(openedPop.anchor);
  return () => {
    const f = focused && $(focused, el.threadlistWrap);
    if (f) f.focus({ preventScroll: true });
    const a = listed && $(listed, el.threadlistWrap);
    if (a) openedPop.anchor = a;
  };
}
export function renderList() {
  // A name nobody has, out of an old or mistyped address.
  if (state.person && state.peers.length && !state.peerMap.has(state.person)) { setPersonFilter(null); refilter(); return; }
  hideRowAct(true, true);
  renderSeg();
  const box = el.listState;
  const findAgain = standing();
  el.listMore.replaceChildren();
  if (state.offline) {
    dropRows(); el.chips.replaceChildren();
    box.replaceChildren(empty('offline', 'The broker is offline', 'The dashboard is not answering. If murmur dashboard stopped, run it again.',
      { label: 'Try again', run: () => reloadAll() }));
    return;
  }
  const waits = state.view === 'all' && filterQS() !== listQS;
  if (state.loading.list || (state.view === 'waiting' && !state.inbox) || (waits && !state.listFailed && !currentRows().length)) {
    dropRows(); el.chips.replaceChildren();
    box.replaceChildren(skRow(), skRow(), skRow(), skRow(), skRow(), skRow());
    return;
  }
  renderChips();
  const rows = currentRows();
  const { pins, rest } = shownRows();
  const onScreen = new Set([...pins.filter((r) => !r.message), ...rest].map((r) => r.id));
  for (const id of [...state.picked]) if (!onScreen.has(id)) unpickThread(id);
  // Rows that answer another question are not new ones.
  const asked = state.view === 'waiting' ? 'waiting ' + state.words : listQS;
  if (answered !== asked) {
    answered = asked;
    seenRows.clear();
    if (state.words.trim()) announce(tally());
  }
  const prevSeen = seenRows.size > 0;
  freshRows = new Set(prevSeen ? rows.filter((r) => !seenRows.has(r.id)).map((r) => r.id) : []);
  rows.forEach((r) => seenRows.add(r.id));
  const all = [...pins, ...rest];
  const tab = all.find((r) => !r.message && r.id === state.sel) || all[0];
  showPinned(pins, tab);
  el.list.hidden = !rest.length;
  showRows(el.list, rest, tab);
  // Words that only a pinned one has were found.
  if (rows.length || (pins.length && state.words.trim())) box.replaceChildren(); else sayNoRows(box);
  fitRows();
  findAgain();
  el.threadlistWrap.classList.toggle('picking', state.picked.size > 0);
  renderBulk();
  if (state.view === 'all' && state.hasMore && filterQS() === listQS) {
    el.listMore.append(h('button', { type: 'button', class: 'btn btn-outline btn-s more-btn', onclick: loadOlder, text: 'Load older threads',
      tip: 'Add the threads before these to the list' }));
  }
}
/** Another tab is a step in the history: Back returns to the one before. */
function tabStep(to) {
  if (tabNow() !== to) history.pushState({ list: false }, '', location.href);
}
export function setView(v) {
  const was = tabNow();
  tabStep(v);
  setPeopleTab(false);
  setViewName(v); rowsEnter = true; seenRows.clear(); freshRows.clear();
  clearPicks(true);
  showList();
  refilter();
  fadeFrom(was);
  announce(v === 'waiting' ? 'Waiting on you' : 'All threads');
  if (state.pane === 'view' && mqNarrow.matches) chatTo(chat());
}
/** Back and Forward: the list shows what the address asks for. */
export function showAsked(params) {
  const was = tabNow();
  const before = listAddress('');
  readList(params);
  if (listAddress('') === before) return;
  rowsEnter = true; seenRows.clear(); freshRows.clear();
  clearPicks(true);
  el.peerFilter.value = state.peerQ;
  redraw('people');
  refilter();
  fadeFrom(was);
}
export function showPeople() {
  const was = tabNow();
  tabStep('people');
  setPeopleTab(true);
  clearPicks(true);
  showList();
  renderSeg();
  fadeFrom(was);
  announce('People');
}
function stepThread(dir) {
  const rows = threadsShown();
  if (!rows.length) return;
  const i = rows.findIndex((r) => r.id === state.sel);
  const next = rows[Math.min(rows.length - 1, Math.max(0, i < 0 ? (dir > 0 ? 0 : rows.length - 1) : i + dir))];
  // Stepping replaces the entry, so Back leaves the thread and does not walk through every one stepped over.
  openThread(next.id, { replace: where().args.length > 0, msg: next.hit?.id });
  const n = $('[data-id="' + next.id + '"]', el.threadlistWrap);
  if (n) n.scrollIntoView({ block: 'nearest' });
}
export function listKeys(e) {
  const opt = e.target.closest('[role="option"]');
  if (!opt) return;
  // Right and Left walk from a row to its "+N" buttons and back; Enter on one opens its list, not the thread.
  const plus = [...opt.querySelectorAll('.plus:not([hidden])')];
  const at = plus.indexOf(e.target);
  if (e.key === 'ArrowRight' || (e.key === 'ArrowLeft' && at >= 0)) {
    const to = e.key === 'ArrowRight' ? plus[at + 1] : plus[at - 1] || opt;
    if (to) { e.preventDefault(); to.focus(); }
    return;
  }
  if (at >= 0 && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.target.click(); return; }
  const opts = [...el.threadlistWrap.querySelectorAll('[role="option"]')];
  const i = opts.indexOf(opt);
  let n = null;
  if (e.key === 'ArrowDown') n = opts[Math.min(opts.length - 1, i + 1)];
  else if (e.key === 'ArrowUp') n = opts[Math.max(0, i - 1)];
  else if (e.key === 'Home') n = opts[0];
  else if (e.key === 'End') n = opts[opts.length - 1];
  // Cmd+Enter is the link's own: a new tab.
  else if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === ' ') { e.preventDefault(); opt.click(); return; }
  if (n) {
    e.preventDefault();
    opts.forEach((o) => o.setAttribute('tabindex', '-1'));
    n.setAttribute('tabindex', '0'); n.focus(); n.scrollIntoView({ block: 'nearest' });
  }
}
export function markOpenRow(id) {
  el.threadlistWrap.querySelectorAll('[role="option"]').forEach((r) => {
    const on = Number(r.dataset.id) === id;
    if (on) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current');
    r.setAttribute('tabindex', on ? '0' : '-1');
  });
}
onRedraw('list', renderList);
onRedraw('pins', renderList);
onRedraw('view', setView);
onRedraw('step', stepThread);
onRedraw('row', markOpenRow);
