/* Desktop notifications for what waits on the owner: one for each thread, gone when nothing there waits. notices-worker.js shows them. */
import { onRedraw, state } from './state.js';
import { lsGet, lsSet, notifyOn } from './prefs.js';
import { nameOf } from './format.js';
import { loadInbox } from './store.js';
import { openThread } from './jump.js';
import { ROOT, thread } from './links.js';

const TOLD = 'murmur-told'; // the newest message id any tab has looked up to
// What the broker counts as asking too; the rest is news.
const ASKS = ['question', 'action', 'blocker'];

export const canNotify = () => !!(window.Notification && navigator.serviceWorker);
let started = null;
/* It has a scope of its own, which no page is in: the demo's pages have a worker already. */
async function start() {
  const reg = await navigator.serviceWorker.register(ROOT + 'notices-worker.js', { scope: ROOT + 'notices/' });
  if (reg.active) return reg;
  const first = reg.installing || reg.waiting;
  return new Promise((done) => { first.addEventListener('statechange', () => { if (reg.active) done(reg); }); });
}
async function say(told, upTo, waiting) {
  if (!canNotify() || window.Notification.permission !== 'granted') return;
  try {
    (await (started ??= start())).active.postMessage({ told, upTo, waiting });
  } catch (_) { /* the page works without them */ }
}
export const clearNotices = () => say(0, Infinity, []);

let last = null;
let some = false;
function notices() {
  // The list is drawn more often than the inbox is loaded; an older broker does not say up to where it knows.
  if (state.inbox === last || !state.inbox || state.inbox.upTo === undefined) return;
  last = state.inbox;
  const { upTo } = last;
  const waiting = [];
  for (const t of last.threads) {
    const m = t.messages.filter((x) => ASKS.includes(x.kind)).sort((a, b) => b.id - a.id)[0];
    if (!m) continue;
    waiting.push({ threadId: t.threadId, id: m.id, title: nameOf(m.sender) + (t.group ? ' in @' + t.group : ''), body: m.firstLine,
      url: new URL(thread(t.threadId, m.id), location.href).href });
  }
  some = waiting.length > 0;
  // A browser that never looked: what waits already is no news.
  const told = Number(lsGet(TOLD) ?? upTo);
  if (upTo >= told) lsSet(TOLD, String(upTo));
  if (notifyOn()) say(told, upTo, waiting);
}
export function watchNotices() {
  onRedraw('list', notices);
  if (canNotify()) navigator.serviceWorker.addEventListener('message', (e) => openThread(e.data.threadId, { msg: e.data.id }));
  // An answer given elsewhere sends no message, and a hidden page asks for nothing by itself.
  setInterval(() => { if (document.hidden && some && notifyOn()) loadInbox().catch(() => {}); }, 30_000);
}
