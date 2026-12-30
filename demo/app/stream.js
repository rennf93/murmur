/* The live stream and the connection pill. */
import { el } from './dom.js';
import { redraw, state } from './state.js';
import { KEPT, api, key } from './api.js';
import { ROOT } from './links.js';
import { whenCalm } from './calm.js';
import { noteMessage, reloadAll, setStale, streamRound, threadCount } from './store.js';
import { relink } from './thread-head.js';
import { refreshDeliveries, showEdit, showLive, syncThread } from './cards.js';

export let es = null;
export let retryTimer = null;
export function setConn(s) {
  const labels = { live: 'Live', retry: 'Reconnecting', offline: 'Offline', connecting: 'Connecting' };
  const says = { live: 'This page follows the bus as it happens', retry: 'Lost the broker, trying again',
    offline: 'The broker cannot be reached', connecting: 'Reaching the broker' };
  el.conn.dataset.tip = says[s] || s;
  el.conn.dataset.state = s;
  el.connText.textContent = labels[s] || s;
}
// The stream is back, so "the broker is not running" is no longer true; the typed text stays.
const dropKept = () => document.querySelectorAll('.err').forEach((n) => { if (n.textContent === KEPT) n.textContent = ''; });
export function closeStream() {
  if (es) es.close();
  clearTimeout(retryTimer);
}
export function connectSSE() {
  closeStream();
  if (!state.stale) setConn('connecting');
  es = new EventSource(ROOT + 'api/stream?t=' + encodeURIComponent(key));
  es.onopen = () => { setConn('live'); if (state.stale) { setStale(false); dropKept(); reloadAll(); syncThread(); refreshDeliveries(); redraw('page'); } };
  const on = (type, fn) => es.addEventListener(type, (ev) => whenCalm(() => fn(ev)));
  on('message', (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (_) { return; }
    noteMessage(m);
    redraw('message', m);
    const open = state.thread;
    if (open && m.threadId === open.id) showLive(m);
    else if (open && m.seq === 0 && threadCount(open) >= 500) relink(open);
    streamRound();
  });
  // Not redrawn as a message: the map and the overview count and animate those.
  on('change', (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (_) { return; }
    noteMessage(m);
    redraw('edited', m.id);
    if (state.thread && m.threadId === state.thread.id) showEdit(m);
    streamRound();
  });
  on('entire', (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (_) { return; }
    redraw('entire', m.part);
  });
  es.onerror = () => {
    setStale(true);
    setConn('retry');
    api('/api/status').catch(() => {}); // a 401 asks for a code, an unreachable server says Offline
    if (es.readyState === EventSource.CLOSED) { clearTimeout(retryTimer); retryTimer = setTimeout(connectSSE, 3000); }
  };
}
