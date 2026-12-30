/* What waits for the owner, in the top bar of every page: how many, and one press or key for each in turn. */
import { $, el, elsewhere, h, icon } from './dom.js';
import { redraw, state } from './state.js';
import { fmtN, nameOf } from './format.js';
import { thread, where } from './links.js';
import { chatTo } from './jump.js';
import { hand } from './handover.js';
import { toast } from './windows.js';
import { nextWaiting, owed } from './store.js';

const WALK = 'murmur-walk';
/** The one the walk opened last: its place in this tab, wherever the reader went since. */
function opened() {
  try { return JSON.parse(sessionStorage.getItem(WALK)); } catch (_) { return null; }
}
/** The same, only while the address still shows it: the keys then belong to that message. */
export function walked() {
  const at = opened();
  return at && location.pathname === thread(at.threadId, at.id) ? at : null;
}
const short = (text) => (text.length > 50 ? text.slice(0, 49) + '\u2026' : text);
/** The next one, of one thread only where `threadId` says so. */
const nextOf = (threadId) => nextWaiting(owed().filter((m) => !threadId || m.threadId === threadId), opened());
export function paintWaiting() {
  const list = owed();
  const m = nextWaiting(list, opened());
  // The one of the top bar, and on a phone the one in the head of the conversation that covers it.
  for (const pill of [el.waitPill, $('.wait-pill', el.view)].filter(Boolean)) {
    pill.hidden = !m;
    if (!m) continue;
    // The inbox counts all of them, also where it lists fewer.
    const all = state.inbox.unreadTotal;
    pill.setAttribute('href', thread(m.threadId, m.id));
    pill.dataset.tip = nameOf(m.sender) + ': ' + short(m.firstLine) + ' \u00b7 ' + (list.indexOf(m) + 1) + ' of ' + all;
    $('.num', pill).textContent = fmtN(all);
  }
}
/* A link to the next one, so a new tab works; a plain press takes the walk on. With a mouse the next press is a click too, so the
   letters are for the box; with a finger the keyboard would cover the message. */
function press(e, threadId) {
  if (elsewhere(e)) return;
  e.preventDefault();
  openNext(e.detail > 0 && !window.matchMedia('(pointer: coarse)').matches, threadId);
}
/** What makes the count of one thread lead to the next of its messages. In a row of the list, a link itself, the row leads there while the
    pointer is on the count, so a new tab opens the message too. One the inbox does not list leaves the link as it is. */
export function toWaiting(threadId) {
  const aim = (e) => {
    const m = nextOf(threadId);
    if (m) e.currentTarget.closest('a').setAttribute('href', thread(threadId, m.id));
  };
  return { onpointerenter: aim, onfocus: aim, onclick: (e) => { if (nextOf(threadId)) press(e, threadId); } };
}
export function wirePill(pill) {
  pill.addEventListener('click', (e) => press(e));
  // The address may have changed since it was painted: its tooltip says where the press goes now.
  for (const type of ['pointerenter', 'focus']) pill.addEventListener(type, paintWaiting);
}
/** The pill for the head of a conversation: a phone shows no top bar over it. */
export function phonePill() {
  const pill = h('a', { class: 'wait-pill on-phone', hidden: true }, icon('inbox', 's'), h('span', { class: 'num' }),
    h('span', { class: 'sr-only', text: ' waiting' }));
  wirePill(pill);
  return pill;
}
/** To the next one, in its thread, with the box answering it. `typing`: the box takes the keys, as after a click with a mouse.
    `threadId`: only what waits in that thread. */
export function openNext(typing = false, threadId = null) {
  const m = nextOf(threadId);
  if (!m) { toast('Nothing waiting on you.', 'info'); return; }
  try { sessionStorage.setItem(WALK, JSON.stringify({ id: m.id, createdAt: m.createdAt, threadId: m.threadId })); } catch (_) { /* private mode */ }
  // Who draws the conversation is told: this document, or the one that comes.
  const answer = { id: m.id, typing };
  if (where().page === 'chat') redraw('answer', answer); else hand({ answer });
  chatTo(thread(m.threadId, m.id));
  paintWaiting();
}
