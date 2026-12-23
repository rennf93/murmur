/* The thread list. */
import { $, el, empty, h, icon, reduced, rolls, skRow } from './dom.js';
import { onRedraw, redraw, state } from './state.js';
import { KINDS, fmtN, nameOf, plural, subjectParts, timeEl } from './format.js';
import { api } from './api.js';
import { announce, openMenu, openedPop, toast } from './windows.js';
import { chatHash, chatPage, closeNav, go, mqNarrow, page } from './nav.js';
import { openThread } from './jump.js';
import { groupItem, plusBtn, stack } from './people.js';
import {
  addOlder, clearFilters, filterQS, listError, listQS, loadThreads, PAGE, refilter, reloadAll, setFilter, setPersonFilter, setViewName, toggleKind,
  unpickThread
} from './store.js';
import { baseRows, currentRows } from './list-rows.js';
import { clearPicks, hideRowAct, renderBulk, showRowAct, togglePick } from './bulk.js';
import { setCount } from './rail.js';

/* What the list showed last: which rows are new, and which kinds to offer. */
let rowsEnter = true;
const seenRows = new Set();
let freshRows = new Set();
let kindsSeen = new Set();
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
  goView('waiting'); redraw('people');
  if (mqNarrow.matches) closeNav();
}
export function setPerson(handle) {
  setPersonFilter(handle);
  if (page !== chatPage) go(chatHash);
  redraw('people');
  if (handle && state.view === 'waiting') setView('all'); else refilter();
  if (mqNarrow.matches) closeNav();
}
function rowEl(r, tabbable, idx) {
  const picked = state.picked.has(r.id);
  const sp = subjectParts(r.name, r.subject);
  const extra = (r.groups.length ? 1 : 0) + (r.tstate === 'resolved' ? 1 : 0) + (r.archived ? 1 : 0);
  // A waiting count and a group leave no room for a kind: it goes behind the "+N".
  const shown = r.kinds.slice(0, r.pending && r.groups.length ? 0 : extra ? 1 : 2);
  const hidden = Math.max(0, r.groups.length - 1) + r.kinds.length - shown.length;
  const labels = () => r.groups.map(groupItem).concat(r.kinds.map((k) => ({ dot: k, label: k })));
  const fresh = freshRows.has(r.id);
  const node = h('div', { class: 'row' + (r.pending ? ' pend' : '') + (picked ? ' picked' : '') + (fresh ? ' ins' : '')
    + (rowsEnter && idx < 10 ? ' row-in' : ''), role: 'option', id: 'row-' + r.id, tabindex: tabbable ? '0' : '-1', 'aria-selected': String(picked),
    'aria-current': r.id === state.sel ? 'true' : null, 'data-id': r.id,
    onclick: (e) => { if (e.shiftKey || e.metaKey || e.ctrlKey) { e.preventDefault(); togglePick(r.id, e.shiftKey); } else openThread(r.id); },
    onmouseenter: () => showRowAct(r.id), onfocus: () => showRowAct(r.id), style: rowsEnter && idx < 10 ? { animationDelay: idx * 28 + 'ms' } : null },
    h('span', { class: 'chk', 'aria-hidden': 'true', onclick: (e) => { e.stopPropagation(); togglePick(r.id, e.shiftKey); } }, icon('check', 'xs')),
    h('div', { class: 'row-top' },
      sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null,
      h('span', { class: 'row-subject', title: sp.full, text: sp.text || '(no subject)' }),
      timeEl(r.lastAt, 'row-time')),
    r.preview ? h('div', { class: 'row-prev', text: r.preview }) : null,
    h('div', { class: 'row-bot' }, stack(r.participants, 3, true),
      h('span', { class: 'num count-l' }, icon('message', 'xs'), fmtN(r.count),
        h('span', { class: 'count-w', text: r.count === 1 ? ' message' : ' messages' })),
      h('span', { class: 'tags' },
        r.pending ? rolls(h('span', { class: 'badge ink num', title: plural(r.pending, 'message', 'messages') + ' waiting on you',
          text: fmtN(r.pending) + ' waiting' }), 'row:' + r.id) : null,
        r.groups.length ? h('span', { class: 'badge grp', title: 'Addressed to @' + r.groups[0], text: '@' + r.groups[0] }) : null,
        r.tstate === 'resolved' ? h('span', { class: 'badge ok', title: 'Resolved' }, icon('check', 'xs'), 'Resolved') : null,
        r.archived ? h('span', { class: 'badge', title: 'Archived', text: 'Archived' }) : null,
        shown.map((k) => h('span', { class: 'badge k-' + k, title: k, text: k }))),
      Object.assign(plusBtn(hidden, 'Groups and kinds', labels, 'badge', true), { hidden: !hidden })));
  $('.plus.badge', node).dataset.n = String(hidden);
  return node;
}
/* A badge is never cut. A line too narrow gives up the word behind the count, then moves the group, then kinds, behind
   the "+N". */
function fitRow(row) {
  if (!row.clientWidth) return;
  const tags = $('.tags', row);
  const plus = $('.plus.badge', row);
  // Hover, focus and picking indent the row to 34px: fit for that, so the line never changes under the pointer.
  const room = () => tags.clientWidth - (34 - parseFloat(getComputedStyle(row).paddingLeft));
  const over = () => [...tags.children].filter((n) => !n.hidden).reduce((w, n) => w + n.offsetWidth + 4, -4) > room();
  const count = (n) => {
    const say = n + ' more, show all groups and kinds';
    plus.hidden = !n;
    plus.title = say;
    plus.firstChild.textContent = '+' + n;
    plus.lastChild.textContent = say;
  };
  let n = Number(plus.dataset.n);
  row.classList.remove('tight');
  for (const b of tags.children) b.hidden = false;
  count(n);
  if (over()) row.classList.add('tight');
  for (const b of [tags.querySelector('.grp'), ...[...tags.querySelectorAll('[class*="k-"]')].reverse()]) {
    if (!b || !over()) continue;
    b.hidden = true;
    count(++n);
  }
}
export const fitRows = () => el.list.querySelectorAll('[role="option"]').forEach(fitRow);
function renderSeg() {
  const n = state.inbox ? state.inbox.unreadTotal : 0;
  setCount('chat', n);
  el.segWaitingN.textContent = n ? fmtN(n) : '';
  el.segWaitingN.classList.remove('roll');
  if (state.inbox) { void el.segWaitingN.offsetWidth; rolls(el.segWaitingN, 'seg'); }
  el.segWaiting.title = plural(n, 'message', 'messages') + ' waiting on you';
  el.segWaiting.setAttribute('aria-pressed', String(state.view === 'waiting'));
  el.segAll.setAttribute('aria-pressed', String(state.view === 'all'));
  if (page === chatPage) el.title.textContent = chatPage.title();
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
function renderChips() {
  const rows = baseRows();
  // Kinds seen without a kind filter, plus the chosen ones: a filtered page holds little else.
  const inRows = new Set(rows.flatMap((r) => r.kinds));
  if (!state.kinds.size) kindsSeen = inRows;
  const present = KINDS.filter((k) => state.kinds.has(k) || (state.kinds.size ? kindsSeen : inRows).has(k));
  const parts = [];
  if (state.view === 'all') {
    const cur = TFILTERS.find((f) => f[0] === state.tfilter);
    parts.push(h('button', { type: 'button', class: 'chip fchip' + (state.tfilter === 'unarchived' ? '' : ' on'), id: 'tfilter-btn', 'aria-haspopup': 'menu',
      'aria-expanded': 'false', 'aria-label': 'Show: ' + cur[1],
      onclick: (e) => openMenu(e.currentTarget, TFILTERS.map((f) => ({ label: f[1], sub: f[2], checked: f[0] === state.tfilter, run: () => setTFilter(f[0]) })),
        { label: 'Show threads' }) },
      icon('filter', 'xs'), cur[1], icon('down', 'xs')));
  }
  if (state.person) {
    parts.push(h('button', { type: 'button', class: 'chip on', 'aria-label': 'Clear filter, with ' + nameOf(state.person), onclick: () => setPerson(null) },
      'With ' + nameOf(state.person), icon('x', 'xs')));
  }
  for (const k of present) {
    parts.push(h('button', { type: 'button', class: 'chip', 'aria-pressed': String(state.kinds.has(k)), onclick: () => {
      toggleKind(k);
      refilter();
    } }, h('i', { class: 'mdot k-' + k }), k));
  }
  const keepFocus = document.activeElement && el.chips.contains(document.activeElement) ? document.activeElement.id || document.activeElement.textContent
    : null;
  el.chips.replaceChildren(...parts);
  if (keepFocus) { const f = [...el.chips.children].find((c) => (c.id || c.textContent) === keepFocus); if (f) f.focus({ preventScroll: true }); }
}
function sayNoRows(box) {
  // Never "nothing matches" while there are threads the filter has not been asked about.
  const unread = state.view === 'all' && (state.hasMore || state.listFailed) && (state.person || state.kinds.size);
  const filtered = state.person || state.kinds.size;
  const f = state.tfilter;
  if (state.listFailed) box.replaceChildren(empty('alert', 'Could not load threads', 'The list is not up to date.', { label: 'Try again', run: refilter }));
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
function showRows(host, rows, focused, listed) {
  const tabId = rows.some((r) => r.id === state.sel) ? state.sel : rows[0].id;
  // A thread that rose moves there: where each row was, then a transform from it.
  const was = new Map(rowsEnter || reduced ? [] : [...host.children].map((n) => [n.dataset.id, n.offsetTop]));
  host.replaceChildren(...rows.map((r, i) => rowEl(r, r.id === tabId, i)));
  for (const n of was.size ? host.children : []) {
    const d = was.has(n.dataset.id) ? was.get(n.dataset.id) - n.offsetTop : 0;
    if (d) n.animate([{ transform: 'translateY(' + d + 'px)' }, { transform: 'none' }], { duration: 250, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
  }
  rowsEnter = false;
  fitRows();
  const f = focused && $(focused, host);
  if (f) f.focus({ preventScroll: true });
  const a = listed && $(listed, host);
  if (a) openedPop.anchor = a;
}
export function renderList() {
  hideRowAct(true, true);
  renderSeg();
  const host = el.list;
  const box = el.listState;
  const ae = document.activeElement;
  // The row, or a "+N" in it, found again after the repaint: for the focus and for an open list.
  const inRow = (n) => (n && host.contains(n) ? '[data-id="' + n.closest('[data-id]').dataset.id + '"]'
    + (n.classList.contains('plus') ? (n.classList.contains('badge') ? ' .plus.badge' : ' .plus.more') : '') : null);
  const focused = inRow(ae);
  const listed = openedPop && inRow(openedPop.anchor);
  el.listMore.replaceChildren();
  if (state.offline) {
    host.replaceChildren(); host.hidden = true; el.chips.replaceChildren();
    box.replaceChildren(empty('offline', 'The broker is offline', 'The dashboard is not answering. If murmur dashboard stopped, run it again.',
      { label: 'Try again', run: () => reloadAll() }));
    return;
  }
  const waits = state.view === 'all' && filterQS() !== listQS;
  if (state.loading.list || (state.view === 'waiting' && !state.inbox) || (waits && !state.listFailed && !currentRows().length)) {
    host.replaceChildren(); host.hidden = true; el.chips.replaceChildren();
    box.replaceChildren(skRow(), skRow(), skRow(), skRow(), skRow(), skRow());
    return;
  }
  renderChips();
  const rows = currentRows();
  for (const id of [...state.picked]) if (!rows.some((r) => r.id === id)) unpickThread(id);
  const prevSeen = seenRows.size > 0;
  freshRows = new Set(prevSeen ? rows.filter((r) => !seenRows.has(r.id)).map((r) => r.id) : []);
  rows.forEach((r) => seenRows.add(r.id));
  if (!rows.length) {
    host.replaceChildren(); host.hidden = true;
    sayNoRows(box);
  } else {
    box.replaceChildren(); host.hidden = false;
    showRows(host, rows, focused, listed);
  }
  host.classList.toggle('picking', state.picked.size > 0);
  renderBulk();
  if (state.view === 'all' && state.hasMore && filterQS() === listQS) {
    el.listMore.append(h('button', { type: 'button', class: 'btn btn-outline btn-s more-btn', onclick: loadOlder, text: 'Load older threads' }));
  }
}
export function setView(v) {
  setViewName(v); rowsEnter = true; seenRows.clear(); freshRows.clear();
  clearPicks(true);
  refilter();
  announce(v === 'waiting' ? 'Waiting on you' : 'All threads');
  if (state.pane === 'view' && mqNarrow.matches) go('#/chat');
}
export function goView(v) {
  if (page !== chatPage) go(mqNarrow.matches ? '#/chat' : chatHash);
  setView(v);
}
export function stepThread(dir) {
  const rows = currentRows();
  if (!rows.length) return;
  const i = rows.findIndex((r) => r.id === state.sel);
  const next = rows[Math.min(rows.length - 1, Math.max(0, i < 0 ? (dir > 0 ? 0 : rows.length - 1) : i + dir))];
  // Stepping replaces the entry, so Back leaves the thread and does not walk through every one stepped over.
  openThread(next.id, { replace: /^#\/chat\/t/.test(location.hash) });
  const n = $('[data-id="' + next.id + '"]', el.list);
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
  const opts = [...el.list.querySelectorAll('[role="option"]')];
  const i = opts.indexOf(opt);
  let n = null;
  if (e.key === 'ArrowDown') n = opts[Math.min(opts.length - 1, i + 1)];
  else if (e.key === 'ArrowUp') n = opts[Math.max(0, i - 1)];
  else if (e.key === 'Home') n = opts[0];
  else if (e.key === 'End') n = opts[opts.length - 1];
  else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openThread(Number(opt.dataset.id)); return; }
  if (n) {
    e.preventDefault();
    opts.forEach((o) => o.setAttribute('tabindex', '-1'));
    n.setAttribute('tabindex', '0'); n.focus(); n.scrollIntoView({ block: 'nearest' });
  }
}
export function markOpenRow(id) {
  el.list.querySelectorAll('[role="option"]').forEach((r) => {
    const on = Number(r.dataset.id) === id;
    if (on) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current');
    r.setAttribute('tabindex', on ? '0' : '-1');
  });
}
onRedraw('list', renderList);
