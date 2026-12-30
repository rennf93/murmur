/* Requests to the server and their errors, and the key they carry. */
import { ROOT } from './links.js';
import { lsGet } from './prefs.js';
import { held } from './calm.js';

// The key is this browser's: localStorage, or only this tab's memory where that is refused.
export const KEY = 'murmur-key';
export let key = lsGet(KEY) || '';
class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export async function api(path, opts = {}) {
  const used = key;
  let res;
  try {
    res = await fetch(ROOT + path.slice(1), {
      method: opts.method || 'GET',
      headers: Object.assign(opts.open ? {} : { Authorization: 'Bearer ' + used }, opts.body ? { 'Content-Type': 'application/json' } : {},
        opts.raw ? { 'Content-Type': 'application/octet-stream' } : {}),
      body: opts.raw || (opts.body ? JSON.stringify(opts.body) : undefined),
      cache: 'no-store',
      keepalive: !!opts.keepalive,
      signal: opts.signal,
    });
  } catch (e) {
    // Stopping a request is not a lost connection.
    if (opts.signal?.aborted) throw e;
    setConn('offline');
    throw new ApiError(0, 'network', 'Cannot reach the dashboard server.');
  }
  if (res.status === 401 && !opts.open) { lostKey(used); throw new ApiError(401, 'unauthorized', 'This browser is signed out.'); }
  if (opts.bytes && res.ok) return res.arrayBuffer();
  let data = null;
  try { data = await res.json(); } catch (_) { /* empty body */ }
  if (held) await held;
  // Stopped while the answer came in: half of it must not pass for an empty one.
  opts.signal?.throwIfAborted();
  if (!res.ok) {
    const e = data && data.error;
    if (e && brokerAway(e)) setConn('retry');
    throw new ApiError(res.status, (e && e.code) || 'error', (e && e.message) || 'Request failed (' + res.status + ').');
  }
  return data;
}
/** Down, or dropped in the middle of a request (which it may have carried out). */
export const brokerAway = (e) => e.code === 'broker_down' || e.code === 'broker_closed';
export const KEPT = 'The broker is not running. Your message is still here.';
// No answer at all: a lost connection, or the page reloaded under the send.
export const UNSURE = 'No answer came back, so it may have arrived. Look in the thread before sending again.';
/** How a notice about a send that failed begins, by its reason. */
export const failHead = (why) => (why === UNSURE ? 'Not confirmed' : 'Not sent');
let setConn;
let lostKey;
/** The connection pill and the sign-in screen are above this module: they are handed in. */
export function onTrouble(conn, lost) { setConn = conn; lostKey = lost; }
/** An importer cannot assign `key`. */
export function setKey(k) { key = k; }
