/* Desktop notifications for what waits on the owner: one for each conversation, gone when nothing there waits. notices-worker.js shows them. */
import { onRedraw, state } from './state.js';
import { lsGet, lsSet, notifyOn } from './prefs.js';
import { nameOf } from './format.js';
import { loadInbox } from './store.js';
import { openThread } from './jump.js';
import { key } from './api.js';
import { ROOT, thread } from './links.js';

/* Up to which message id this browser was told, on which bus: a new one at the same address counts from 1 again.
   A key is good for one bus, so its first characters name it. */
const TOLD = 'murmur-told';
const bus = () => key.slice(0, 8);
function toldUpTo() {
  const [of, id] = (lsGet(TOLD) || '').split(' ');
  return of === bus() ? Number(id) : null;
}
function mark(id) { if (id > (toldUpTo() ?? -1)) lsSet(TOLD, bus() + ' ' + id); }

export const canNotify = () => !!(window.Notification && navigator.serviceWorker);
let started = null;
/* It has a scope of its own, which no page is in: the demo's pages have a worker already. */
async function start() {
  const reg = await navigator.serviceWorker.register(ROOT + 'notices-worker.js', { scope: ROOT + 'notices/' });
  if (reg.active) return reg;
  const first = reg.installing || reg.waiting;
  return new Promise((done) => { first.addEventListener('statechange', () => { if (reg.active) done(reg); }); });
}
/* Done once the worker has drawn, or where nothing can be shown. */
async function say(told, upTo, waiting) {
  if (!canNotify() || window.Notification.permission !== 'granted') return;
  const { active } = await (started ??= start().catch((e) => { started = null; throw e; }));
  const { port1, port2 } = new MessageChannel();
  await new Promise((done) => { port1.onmessage = done; active.postMessage({ told, upTo, waiting }, [port2]); });
}
const without = () => { /* the page works without them */ };
export const clearNotices = () => say(0, Infinity, []).catch(without);

let last = null;
let some = false;
function notices() {
  // The list is drawn more often than the inbox is loaded; an older broker does not say what waits.
  if (state.inbox === last || !state.inbox || !state.inbox.waits) return;
  last = state.inbox;
  const { upTo, waits } = last;
  const waiting = [];
  // By what waits, not by thread: a channel holds several conversations, and each asks for itself.
  for (const w of waits) {
    const t = last.threads.find((x) => x.messages.some((m) => m.id === w.id));
    if (!t) continue;
    const m = t.messages.find((x) => x.id === w.id);
    waiting.push({ conversation: w.conversation, threadId: t.threadId, id: m.id,
      title: nameOf(m.sender) + (t.group ? ' in @' + t.group : ''), body: m.firstLine,
      url: new URL(thread(t.threadId, m.id), location.href).href });
  }
  some = waiting.length > 0;
  // A browser that never looked: what waits already is no news.
  if (toldUpTo() === null || !notifyOn()) mark(upTo);
  // Marked only once shown: a page that is left before that leaves it to the next.
  if (notifyOn()) say(toldUpTo() ?? upTo, upTo, waiting).then(() => mark(upTo), without);
}
/* A hidden page's timers can stand still for a minute on a busy computer, the stream does not: what may change what waits asks at once. */
let asking = false;
let again = false;
async function askNow({ sender, recipients }) {
  if (!document.hidden || !notifyOn() || ![sender, ...recipients].includes(state.owner)) return;
  again = asking;
  if (asking) return;
  asking = true;
  do {
    again = false;
    await loadInbox().catch(() => {});
  } while (again);
  asking = false;
}
export function watchNotices() {
  onRedraw('list', notices);
  onRedraw('message', askNow);
  if (canNotify()) navigator.serviceWorker.addEventListener('message', (e) => openThread(e.data.threadId, { msg: e.data.id }));
  // An answer given elsewhere sends no message, and a hidden page asks for nothing by itself.
  setInterval(() => { if (document.hidden && some && notifyOn()) loadInbox().catch(() => {}); }, 30_000);
}
