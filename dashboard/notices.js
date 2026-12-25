/* Desktop notifications for what waits on the owner: one for each thread, gone when nothing there waits. */
import { onRedraw, state } from './state.js';
import { lsGet, lsSet, notifyOn } from './prefs.js';
import { nameOf } from './format.js';
import { openThread } from './jump.js';

const TOLD = 'murmur-told'; // the highest message id handled, by any tab
const shown = new Map(); // thread id to its Notification
let told = 0;
let first = true;

function tell(threadId, group, m) {
  try {
    const n = new window.Notification(nameOf(m.sender) + (group ? ' in @' + group : ''), { body: m.firstLine, tag: 'murmur-thread-' + threadId });
    n.onclick = () => { window.focus(); openThread(threadId, { msg: m.id }); n.close(); };
    shown.set(threadId, n);
  } catch (_) { /* phones refuse the constructor */ }
}
function notices() {
  if (!state.inbox) return;
  told = Math.max(told, Number(lsGet(TOLD)) || 0);
  const saying = !first && notifyOn() && window.Notification?.permission === 'granted' && (document.hidden || !document.hasFocus());
  first = false;
  let top = told;
  const waiting = new Set();
  for (const t of state.inbox.threads) {
    waiting.add(t.threadId);
    const newest = t.messages.reduce((a, b) => (b.id > a.id ? b : a));
    if (saying && newest.id > told) tell(t.threadId, t.group, newest);
    top = Math.max(top, newest.id);
  }
  for (const [id, n] of shown) if (!waiting.has(id)) { n.close(); shown.delete(id); }
  if (top > told) { told = top; lsSet(TOLD, String(told)); }
}
export function watchNotices() {
  onRedraw('list', notices);
  // A later document could not close these.
  window.addEventListener('pagehide', () => { for (const n of shown.values()) n.close(); shown.clear(); });
}
