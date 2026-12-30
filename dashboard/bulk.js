/* Actions on threads: resolve and archive, mark done. */
import { redraw, state } from './state.js';
import { plural } from './format.js';
import { where } from './links.js';
import { listSeen } from './nav.js';
import { toast } from './windows.js';
import { loadInbox, markDone, refreshSoon, threadUpdate } from './store.js';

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
      if (n) redraw('unpick');
      return;
    }
    const res = await Promise.allSettled(ids.map((id) => threadUpdate(id, PATCH[action], { quiet: true })));
    const ok = res.filter((r) => r.status === 'fulfilled').length;
    const bad = res.find((r) => r.status === 'rejected');
    const word = { resolve: 'Resolved', reopen: 'Reopened', archive: 'Archived', unarchive: 'Unarchived' }[action];
    if (ok) toast(word + ' ' + plural(ok, 'thread', 'threads'));
    if (bad) toast(bad.reason.message, 'err');
    if (ok && [...state.picked].every((x) => ids.includes(x))) redraw('unpick', true);
    redraw('list');
    if (state.thread && ids.includes(state.thread.id)) { redraw('thread-head'); setTimeout(() => { redraw('thread'); redraw('deliveries'); }, 400); }
    loadInbox().catch(() => {});
    refreshSoon();
  } catch (e) { toast(e.message, 'err'); }
}
/** Threads an action key applies to: the selection, else the focused row, else the open thread, else the selected row. */
export function targetThreads() {
  // Off Chat, or with the list not shown, the selection is out of sight: only the thread on screen.
  if (where().page !== 'chat' || !listSeen()) return state.thread ? [state.thread.id] : [];
  if (state.picked.size) return [...state.picked];
  const f = document.activeElement && document.activeElement.closest && document.activeElement.closest('#threadlist-wrap [data-id]');
  if (f) return [Number(f.dataset.id)];
  return state.thread ? [state.thread.id] : [];
}
export async function markDoneUi(ids) {
  try { await markDone(ids); redraw('row-act-off'); } catch (e) { toast(e.message, 'err'); }
}
