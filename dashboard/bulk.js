/* Actions on rows and threads: the selection, resolve and archive, mark done. */
import { $, el, h, icon } from './dom.js';
import { redraw, state } from './state.js';
import { fmtN, plural } from './format.js';
import { toast } from './windows.js';
import { chatPage, page } from './nav.js';
import { clearPicked, loadInbox, markDone, pickThreads, refreshSoon, threadUpdate, unpickThread } from './store.js';
import { currentRows } from './list-rows.js';

/* Selection: aria-selected on rows is the bulk selection (listbox is multiselectable); aria-current marks the open thread. */
function paintPicks() {
  el.list.querySelectorAll('[role="option"]').forEach((o) => {
    const on = state.picked.has(Number(o.dataset.id));
    o.setAttribute('aria-selected', String(on));
    o.classList.toggle('picked', on);
  });
  el.list.classList.toggle('picking', state.picked.size > 0);
  renderBulk();
}
let anchorPick = null;
export function togglePick(id, range) {
  if (range && anchorPick != null) {
    const ids = currentRows().map((r) => r.id);
    const a = ids.indexOf(anchorPick);
    const b = ids.indexOf(id);
    if (a >= 0 && b >= 0) pickThreads(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
  } else {
    if (state.picked.has(id)) unpickThread(id); else pickThreads([id]);
    anchorPick = id;
  }
  paintPicks();
}
export function clearPicks(quiet) {
  if (!state.picked.size) return;
  clearPicked(); anchorPick = null;
  if (!quiet) paintPicks(); else renderBulk();
}
function pickedWaitingIds() {
  const ids = [];
  for (const id of state.picked) {
    const e = state.inbox && state.inbox.threads.find((x) => x.threadId === id);
    if (e) (e.messages || []).forEach((m) => ids.push(m.id));
  }
  return ids;
}
export function renderBulk() {
  const n = state.picked.size;
  const had = el.bulk.contains(document.activeElement);
  el.bulk.hidden = !n;
  el.bulk.classList.toggle('on', n > 0);
  if (!n) { el.bulk.replaceChildren(); if (had) el.list.querySelector('[tabindex="0"]')?.focus({ preventScroll: true }); return; }
  const waiting = pickedWaitingIds().length;
  const { resolved, archived } = allIn([...state.picked]);
  el.bulk.replaceChildren(
    h('span', { class: 'bulk-n num', text: fmtN(n) + ' selected' }),
    h('span', { class: 'spacer' }),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', tip: resolved ? 'Reopen' : 'Resolve',
      onclick: () => bulkApply(resolved ? 'reopen' : 'resolve') }, icon(resolved ? 'undo' : 'ccheck', 's'),
      h('span', { class: 'bt', text: resolved ? 'Reopen' : 'Resolve' })),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', tip: archived ? 'Unarchive' : 'Archive',
      onclick: () => bulkApply(archived ? 'unarchive' : 'archive') }, icon('archive', 's'),
      h('span', { class: 'bt', text: archived ? 'Unarchive' : 'Archive' })),
    waiting ? h('button', { type: 'button', class: 'btn btn-ghost btn-s', tip: 'Mark done', onclick: () => bulkApply('done') }, icon('check2', 's'),
      h('span', { class: 'bt', text: 'Done' })) : '',
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Clear selection', onclick: () => clearPicks() }, icon('x', 's')));
}
/** Whether every one of these threads is already resolved, and already archived: the actions then undo. */
export function allIn(ids) {
  const meta = (id) => (state.thread && state.thread.id === id ? state.thread : state.index.get(id)) || {};
  return { resolved: ids.every((id) => meta(id).state === 'resolved'), archived: ids.every((id) => meta(id).archived === true) };
}
const PATCH = { resolve: { state: 'resolved' }, reopen: { state: 'open' }, archive: { archived: true }, unarchive: { archived: false } };
export async function bulkApply(action, ids) {
  ids = ids || [...state.picked];
  if (!ids.length) return;
  try {
    if (action === 'done') {
      const n = await markDone(ids.flatMap((id) => {
        const e = state.inbox && state.inbox.threads.find((x) => x.threadId === id);
        return e ? (e.messages || []).map((m) => m.id) : [];
      }));
      if (n) clearPicks();
      return;
    }
    const res = await Promise.allSettled(ids.map((id) => threadUpdate(id, PATCH[action], { quiet: true })));
    const ok = res.filter((r) => r.status === 'fulfilled').length;
    const bad = res.find((r) => r.status === 'rejected');
    const word = { resolve: 'Resolved', reopen: 'Reopened', archive: 'Archived', unarchive: 'Unarchived' }[action];
    if (ok) toast(word + ' ' + plural(ok, 'thread', 'threads'));
    if (bad) toast(bad.reason.message, 'err');
    if (ok && [...state.picked].every((x) => ids.includes(x))) clearPicks(true);
    redraw('list');
    if (state.thread && ids.includes(state.thread.id)) { redraw('thread-head'); setTimeout(() => { redraw('thread'); redraw('deliveries'); }, 400); }
    loadInbox().catch(() => {});
    refreshSoon();
  } catch (e) { toast(e.message, 'err'); }
}
/** Threads an action key applies to: the selection, else the focused row, else the open thread, else the selected row. */
export function targetThreads() {
  // Off Chat the selection is out of sight: only the thread on screen.
  if (page !== chatPage) return state.thread ? [state.thread.id] : [];
  if (state.picked.size) return [...state.picked];
  const f = document.activeElement && document.activeElement.closest && document.activeElement.closest('#threadlist [data-id]');
  if (f) return [Number(f.dataset.id)];
  return state.thread ? [state.thread.id] : [];
}
/* One floating "Mark done" per list, parked over the hovered or focused waiting row. It sits outside the
   listbox so options stay free of nested controls; Tab from a focused row lands on it. */
export function showRowAct(id) {
  const row = $('[data-id="' + id + '"]', el.list);
  const entry = state.inbox && state.inbox.threads.find((t) => t.threadId === id);
  if (state.view !== 'waiting' || !row || !entry || state.picked.size) { hideRowAct(true); return; }
  clearTimeout(rowActTimer);
  el.list.querySelectorAll('.has-act').forEach((r) => r.classList.remove('has-act'));
  row.classList.add('has-act');
  el.rowAct.dataset.id = id;
  el.rowAct.setAttribute('aria-label', 'Mark done, thread t' + id);
  el.rowAct.style.top = row.offsetTop + 8 + 'px';
  el.rowAct.hidden = false;
}
let rowActTimer = 0;
// force: the rows are about to move, so a hovered or focused button would end up over another thread.
export function hideRowAct(now, force) {
  clearTimeout(rowActTimer);
  const go = () => {
    if (force || (!el.rowAct.contains(document.activeElement) && !el.rowAct.matches(':hover'))) {
      el.rowAct.hidden = true;
      delete el.rowAct.dataset.id;
      el.list.querySelectorAll('.has-act').forEach((r) => r.classList.remove('has-act'));
    }
  };
  if (now) go(); else rowActTimer = setTimeout(go, 120);
}
export async function markDoneUi(ids) {
  try { await markDone(ids); hideRowAct(true); } catch (e) { toast(e.message, 'err'); }
}
