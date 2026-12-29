/* The chat list's selection and its floating "Mark done". */
import { $, el, h, icon, px } from './dom.js';
import { onRedraw, state } from './state.js';
import { fmtN } from './format.js';
import { KEY, withKey } from './keymap.js';
import { allIn, bulkApply } from './bulk.js';
import { clearPicked, pickThreads, unpickThread } from './store.js';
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
    h('button', { type: 'button', class: 'btn btn-ghost btn-s',
      tip: withKey(resolved ? 'Open the selected threads again' : 'Say the selected threads are finished', KEY.resolve),
      onclick: () => bulkApply(resolved ? 'reopen' : 'resolve') }, icon(resolved ? 'undo' : 'ccheck', 's'),
      h('span', { class: 'bt', text: resolved ? 'Reopen' : 'Resolve' })),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', tip: withKey(archived ? 'Bring them back to the list' : 'Hide them from the default list',
      KEY.archive),
      onclick: () => bulkApply(archived ? 'unarchive' : 'archive') }, icon('archive', 's'),
      h('span', { class: 'bt', text: archived ? 'Unarchive' : 'Archive' })),
    waiting ? h('button', { type: 'button', class: 'btn btn-ghost btn-s', tip: 'Take their messages off your waiting list',
      onclick: () => bulkApply('done') }, icon('check2', 's'),
      h('span', { class: 'bt', text: 'Done' })) : '',
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Clear selection', onclick: () => clearPicks() }, icon('x', 's')));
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
  el.rowAct.style.top = row.offsetTop + px(8) + 'px';
  el.rowAct.hidden = false;
}
let rowActTimer = 0;
// force: the rows are about to move, so a hovered or focused button would end up over another thread.
export function hideRowAct(now, force) {
  clearTimeout(rowActTimer);
  const go = () => {
    // Its tooltip lies outside the list: the button waits as long as that one is up.
    if (!force && !el.rowAct.hidden && (el.rowAct.getAttribute('aria-describedby') || '').includes('tip')) { rowActTimer = setTimeout(go, 120); return; }
    if (force || (!el.rowAct.contains(document.activeElement) && !el.rowAct.matches(':hover'))) {
      el.rowAct.hidden = true;
      delete el.rowAct.dataset.id;
      el.list.querySelectorAll('.has-act').forEach((r) => r.classList.remove('has-act'));
    }
  };
  if (now) go(); else rowActTimer = setTimeout(go, 120);
}
function pickFocused(e) {
  const f = document.activeElement && document.activeElement.closest && document.activeElement.closest('#threadlist [data-id]');
  const id = f ? Number(f.dataset.id) : state.sel;
  if (id != null) { e.preventDefault(); togglePick(id, false); }
}
onRedraw('pick', pickFocused);
onRedraw('unpick', clearPicks);
onRedraw('row-act-off', () => hideRowAct(true));
