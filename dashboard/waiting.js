/* What waits for the owner, in the top bar of every page: how many, and one press or key for each in turn. */
import { el } from './dom.js';
import { redraw, state } from './state.js';
import { fmtN, nameOf } from './format.js';
import { thread, where } from './links.js';
import { chatTo } from './jump.js';
import { hand } from './handover.js';
import { toast } from './windows.js';
import { nextWaiting, owed } from './store.js';

const WALK = 'murmur-walk';
/** The one the walk opened last, while it is still what the address shows. */
function opened() {
  try {
    const at = JSON.parse(sessionStorage.getItem(WALK));
    return at && location.pathname === thread(at.threadId, at.id) ? at : null;
  } catch (_) { return null; }
}
const short = (text) => (text.length > 50 ? text.slice(0, 49) + '\u2026' : text);
export function paintWaiting() {
  const list = owed();
  const m = nextWaiting(list, opened());
  el.waitPill.hidden = !m;
  if (!m) return;
  // The inbox counts all of them, also where it lists fewer.
  const all = state.inbox.unreadTotal;
  el.waitPill.setAttribute('href', thread(m.threadId, m.id));
  el.waitPill.dataset.tip = nameOf(m.sender) + ': ' + short(m.firstLine || '') + ' \u00b7 ' + (list.indexOf(m) + 1) + ' of ' + all;
  el.waitN.textContent = fmtN(all);
}
/** To the next one, in its thread, with the box answering it. `typing`: the box takes the keys, as after a click with a mouse. */
export function openNext(typing = false) {
  const m = nextWaiting(owed(), opened());
  if (!m) { toast('Nothing waiting on you.', 'info'); return; }
  try { sessionStorage.setItem(WALK, JSON.stringify({ id: m.id, createdAt: m.createdAt, threadId: m.threadId })); } catch (_) { /* private mode */ }
  // Who draws the conversation is told: this document, or the one that comes.
  const answer = { id: m.id, typing };
  if (where().page === 'chat') redraw('answer', answer); else hand({ answer });
  chatTo(thread(m.threadId, m.id));
  paintWaiting();
}
