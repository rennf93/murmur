/* The sign-in screen and what starts once the key works. */
import { $, el, signedOut } from './dom.js';
import { lsGet, lsSet } from './prefs.js';
import { KEY, api, key, setKey } from './api.js';
import { closeLayer, closePop, hideTip, layers } from './windows.js';
import { forgetFiles } from './attached.js';
import { viewShown } from './jump.js';
import { redraw } from './state.js';
import { loadSettings, reloadAll, setStale } from './store.js';
import { closeStream, connectSSE } from './stream.js';
import { draftsBack, resume, showKept } from './box.js';
import { refreshDeliveries, syncThread, visit } from './cards.js';
import { setCount } from './rail.js';
import { clearNotices } from './notices.js';

// Only #code= is a sign-in code; it leaves the address bar (and so history) at once. Other hashes stay.
export function takeCode() {
  if (!location.hash.startsWith('#code=')) return '';
  const code = location.hash.slice(6);
  history.replaceState(history.state, '', location.pathname + location.search);
  return code;
}
export const linkCode = takeCode();
/** A 401 for the key in use: take the one another tab stored since, or ask for a code. */
export function lostKey(used) {
  if (used !== key) return; // an answer to an older key
  const stored = lsGet(KEY);
  if (stored && stored !== used) { signedIn(stored); return; }
  lsSet(KEY, null);
  setKey('');
  showSignin();
}
/** Everything but the sign-in page and the notices is out of reach while signed out. */
function setBehind(on) {
  for (const n of document.body.children) if (n !== el.signin && n !== el.toasts && n !== el.live) n.inert = on;
}
function showSignin() {
  closeStream();
  if (signedOut()) return;
  closePop(false); hideTip();
  // The message sheet and the reply boxes stay as they are, so typed text is there after signing in.
  closeLayer(el.confirmLayer);
  // Nothing of a thread may show here: no notice, no notification, no count in the tab. Kept notices come back with the sign-in.
  el.toasts.replaceChildren();
  clearNotices();
  forgetFiles();
  setCount(0);
  el.signinTitle.textContent = 'Sign in to murmur on ' + location.hostname;
  el.signinCode.value = '';
  signinError('');
  el.signin.hidden = false;
  setBehind(true);
  el.signinCode.focus();
  // With another hash in the address the browser moves focus to that target once the page has loaded.
  if (document.readyState !== 'complete') window.addEventListener('load', () => setTimeout(() => el.signinCode.focus()), { once: true });
}
export function signinError(msg) {
  el.signinErr.textContent = msg;
  if (msg) el.signinCode.setAttribute('aria-invalid', 'true'); else el.signinCode.removeAttribute('aria-invalid');
}
let trading = false;
export async function trade(code) {
  if (trading) return; // a second submit would spend a used code and ask again
  trading = true;
  try {
    signedIn((await api('/api/signin', { method: 'POST', body: { code }, open: true })).key);
  } catch (e) {
    if (!key) { // unless another tab signed this one in meanwhile
      showSignin();
      signinError(e.status === 401 ? 'That code is wrong or has expired.' : e.status === 429 ? 'Too many tries. Wait a second and try again.' : e.message);
      el.signinCode.select();
    }
  }
  trading = false;
}
export function signedIn(k) {
  setKey(k);
  lsSet(KEY, k);
  el.signin.hidden = true;
  setBehind(false);
  const loaded = start();
  redraw('route');
  redraw('page');
  const top = layers[layers.length - 1];
  if (top) { const f = $('textarea, input, button', top.el); if (f) f.focus(); return; }
  // A reply that is on screen keeps the person in its thread; opening the thread again would drop the text.
  const reply = viewShown() && $('.quote:not([hidden]) ~ .dock-ta', el.view);
  if (reply && reply.offsetParent) { reply.focus(); return; }
  const wrap = $('#threadlist-wrap');
  if (!wrap) { el.main.focus(); return; }
  wrap.focus();
  loaded.then(() => {
    const row = $('[role="option"][tabindex="0"]', el.threadlistWrap);
    if (row && document.activeElement === wrap) row.focus();
  });
}
/** At load, and when a code arrives in the address: a stored key that still works wins over the code. */
export async function enter(code) {
  if (code && key) {
    try { await api('/api/access'); } catch (_) { /* a 401 has dropped the key */ }
  }
  if (code && !key) { await trade(code); return; }
  if (key) { start(); redraw('route'); } else showSignin();
}
// A browser that keeps nothing has its key in memory only: no key stored says nothing there.
const keeps = () => { try { localStorage.setItem('murmur-probe', ''); localStorage.removeItem('murmur-probe'); return true; } catch (_) { return false; } };
/** Back from the browser's page cache: what other pages of this tab kept is read again, and what happened meanwhile is loaded. */
export function returned() {
  draftsBack();
  const stored = lsGet(KEY);
  if (stored && stored !== key) { signedIn(stored); return; }
  if (!key) return;
  // Signed out meanwhile: covered here and now, not when a request is refused.
  if (!stored && keeps()) { lostKey(key); return; }
  start();
  redraw('page');
}
function start() {
  setStale(false);
  connectSSE();
  loadSettings().catch(() => {});
  // A thread left open behind the sign-in page has missed messages and delivery marks.
  syncThread();
  refreshDeliveries();
  visit();
  // Only a sign-in the server has just accepted sends on what was under way, and brings the kept notices out.
  api('/api/access').then(() => { resume(); showKept(); }, () => {});
  return reloadAll().then(() => redraw('loaded'));
}
