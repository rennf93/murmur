/* One conversation of the thread, beside the column or over it: its messages, its reply box, its address. Every way in is an
   address, so reload, Back, a copied link and a search hit land in the same place. */
import { $, el, elsewhere, h, icon, nearBottom, reduced, skCard } from './dom.js';
import { asked, thread, where } from './links.js';
import { onRedraw, state } from './state.js';
import { plural } from './format.js';
import { api } from './api.js';
import { layers, openedPop, toast } from './windows.js';
import { chatTo, scrollToMsg } from './jump.js';
import { paintFolds } from './nav.js';
import { setConversation, isWaiting } from './store.js';
import { handed } from './handover.js';
import { addressOf, card, fit, folded, linkTalk, sinceLine, takeFresh } from './cards.js';
import { buildDock } from './dock.js';
import { edge } from './edge.js';
import { paintWaiting, phonePill } from './waiting.js';
import { replyTarget, saysTo, wantedOf } from './roots.js';

const wanted = () => wantedOf(where().page, where().args, asked());
/** On a phone it is the whole screen: what it covers takes no key and no reader. */
const COVERS = window.matchMedia('(max-width: 767.98px)');
/* What the click that opened it asked for, until the messages are there: the message to answer, and who focused what. */
let pending = null;
/** The message the walk through what waits sent the reader to, and whether the box takes the keys: it answers it, once. */
let toAnswer = handed.answer ?? null;
let seq = 0;

/** To an address of this thread. A second conversation takes the place of the first, so one Back leaves them all. */
function go(address) {
  const conv = !!history.state?.conv;
  // One that a link opened cold has no thread behind it to go back to: the next one takes its place and stays cold.
  const replace = conv || !!state.thread.conv;
  if (where().page === 'chat') { chatTo(address, { conv: true, replace }); return; }
  history[replace ? 'replaceState' : 'pushState']({ ...history.state, conv: conv || !replace }, '', address);
  route();
}
export function open(root, o = {}) {
  pending = { root, ...o };
  go(addressOf(state.thread.id, o.m ? { m: o.m } : { c: root }));
}
/** Back: where it was opened from, or for an address that was opened cold, the thread without it. */
export function back() {
  if (history.state?.conv) { history.back(); return; }
  const address = addressOf(state.thread.id);
  if (where().page === 'chat') { chatTo(address, { replace: true }); return; }
  history.replaceState(history.state, '', address);
  route();
}
function reply(m, o) {
  const t = state.thread;
  if (t.conv?.dock && t.conv.messages.some((x) => x.id === m.id)) t.conv.dock.reply(t.conv.messages.find((x) => x.id === m.id), o);
  else open(m.id, { reply: m.id, o });
}

function shut() {
  const t = state.thread;
  const panel = $('#tv-conv', el.view);
  seq++;
  if (!panel) return;
  const root = t?.conv?.root;
  const held = panel.contains(document.activeElement) || document.activeElement === document.body;
  if (t) setConversation(t, null);
  panel.remove();
  const tv = $('.tv', el.view);
  if (tv) tv.inert = false;
  paintFolds();
  const row = root && $('#m-' + root, el.view);
  if (held && row) ($('.replies', row) || $('.msg-acts button', row))?.focus({ preventScroll: true });
}
function frame(t) {
  const col = h('div', { class: 'conv-col', id: 'conv-col' }, skCard());
  const scroll = h('div', { class: 'conv-scroll' }, col);
  const pill = h('button', { type: 'button', class: 'newpill', id: 'convpill', hidden: true, tip: 'Go to the newest message', onclick: () => {
    scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
    pill.hidden = true;
  } }, icon('down2', 's'), 'New messages');
  scroll.addEventListener('scroll', () => { if (nearBottom(scroll)) pill.hidden = true; }, { passive: true });
  const away = h('a', { href: addressOf(t.id), class: 'icon-btn sm conv-back', 'aria-label': 'Close the conversation', tip: 'Close ( Esc )',
    onclick: (e) => { if (elsewhere(e)) return; e.preventDefault(); back(); } }, icon('left', 's conv-left'), icon('x', 's conv-x'));
  const panel = h('aside', { class: 'tv-conv', id: 'tv-conv', 'aria-labelledby': 'conv-title' },
    h('div', { class: 'conv-head' }, away, h('h2', { id: 'conv-title', tabindex: '-1', text: 'Conversation' }), phonePill()),
    h('div', { class: 'conv-body' }, scroll, pill));
  panel.append(edge('conv', panel));
  return panel;
}
const countLine = (n) => h('div', { class: 'day', id: 'conv-count', role: 'separator' }, h('span', { text: plural(n, 'reply', 'replies') }));
const talkCard = ({ shown, before }, i) => card(shown[i], { inTalk: true, to: saysTo(shown, i), before: before.get(shown[i].id) });
function draw(t) {
  const col = $('#conv-col', el.view);
  const list = t.conv.messages;
  const talk = folded(list);
  col.replaceChildren(talkCard(talk, 0), countLine(list.length - 1), ...talk.shown.slice(1).map((_, i) => talkCard(talk, i + 1)));
  sinceLine(col, talk.shown.slice(1), 'c-');
  fit(col);
}
/** Its box answers somebody from the start, and follows what arrives while nothing was chosen or typed. */
function aim(t) {
  const m = replyTarget(t.conv.messages, state.owner, isWaiting);
  if (m) t.conv.dock.aim(m);
}
const covered = () => { const tv = $('.tv', el.view); if (tv) tv.inert = COVERS.matches && !!$('#tv-conv', el.view); };
/** What is out of sight has a guessed height until it is drawn: goes there again while the rows around it get theirs. */
function settle(go, frames = 4) {
  go();
  if (frames) requestAnimationFrame(() => settle(go, frames - 1));
}
/** The message asked for, else what waits, else the newest. */
function land(t, at) {
  const scroll = $('.conv-scroll', el.view);
  const list = t.conv.messages;
  const id = at || list.find((m) => isWaiting(m))?.id;
  const node = id && $('#c-' + id, el.view);
  settle(() => {
    if (!node) scroll.scrollTop = scroll.scrollHeight;
    else node.scrollIntoView({ block: id === list[0].id ? 'start' : 'center' });
  });
  if (!at) return;
  // What is folded inside a question opens.
  node.open = true;
  node.classList.add('hit', 'flash');
}
async function show(t, root, at) {
  const asks = pending && (pending.root === root) ? pending : null;
  pending = null;
  if (t.conv?.root === root && $('#tv-conv', el.view)) {
    if (at) land(t, at);
    answer(t, asks);
    return;
  }
  shut();
  const mine = ++seq;
  setConversation(t, { root, messages: [], dock: null });
  el.view.append(frame(t));
  paintWaiting();
  covered();
  try {
    const data = await api('/api/thread?threadId=' + t.id + '&root=' + root);
    if (mine !== seq || state.thread !== t) return;
    // An address may name a reply.
    root = data.messages[0].id;
    for (const m of data.messages) t.roots.set(m.id, root);
    setConversation(t, { root, messages: data.messages, dock: null });
    const dock = buildDock(t, { root });
    $('#tv-conv', el.view).append(dock.node);
    setConversation(t, { root, messages: data.messages, dock: dock.handle });
    draw(t);
    aim(t);
    paintFolds();
    requestAnimationFrame(() => { if (mine === seq) { land(t, at); answer(t, asks); } });
  } catch (e) {
    if (mine !== seq) return;
    $('#conv-col', el.view).replaceChildren(h('p', { class: 'note', role: 'alert', text: 'Could not open the conversation: ' + e.message }),
      h('button', { type: 'button', class: 'btn btn-outline btn-s', text: 'Try again', onclick: () => { shut(); show(t, root, at); } }));
  }
}
/** The focus of who asked: the box, filled where a button said with what, else the title. */
function answer(t, asks) {
  if (!asks) return;
  const m = asks.reply && t.conv.messages.find((x) => x.id === asks.reply);
  if (m) t.conv.dock.reply(m, asks.o);
  else if (COVERS.matches) $('#conv-title', el.view)?.focus({ preventScroll: true });
  else $('#tv-conv .dock-ta', el.view)?.focus({ preventScroll: true });
}

/** Shows what the address asks for beside the column. */
export async function route() {
  const t = state.thread;
  if (!t) return;
  const { m, c } = wanted();
  if (c) { await show(t, c, null); return; }
  if (!m) { shut(); return; }
  // A message with a row of its own is shown in the column.
  if (t.messages.some((x) => x.id === m)) {
    shut();
    scrollToMsg(m, true, 'instant');
    // A search result far up stays marked.
    if (t.mode === 'around') $('#m-' + m, el.view).classList.add('hit');
    if (answers(m, m)) await show(t, m, null);
    return;
  }
  let data;
  try { data = await api('/api/thread?threadId=' + t.id + '&root=' + m); } catch (e) {
    shut();
    // A reference knows only the message: its link names the thread it stands in, and goes on from there.
    const at = e.code === 'bad_request' ? await api('/api/thread?messageId=' + m).catch(() => null) : null;
    if (state.thread !== t || wanted().m !== m) return;
    if (at && at.threadId !== t.id) chatTo(thread(at.threadId, m), { replace: true });
    else toast(e.code === 'bad_request' ? 'm' + m + ' is not in t' + t.id + '.' : e.message, 'info');
    return;
  }
  if (state.thread !== t || wanted().m !== m) return;
  const root = data.messages[0].id;
  const part = data.messages[0].threadId;
  // A starting message of an earlier part of a full thread has its row there.
  if (root === m && part !== t.id && where().page === 'chat') { chatTo(thread(part, m), { replace: true }); return; }
  if ($('#m-' + root, el.view)) scrollToMsg(root, false, 'instant');
  // A starting message older than the loaded rows: the thread is read around it.
  if (root === m && part === t.id) { shut(); await reload(t); return; }
  answers(m, root);
  await show(t, root, m);
}
/** Asks the conversation of `root` to answer `m`, where the walk asked for it. After the key the box does not take the next ones: `w` goes on. */
function answers(m, root) {
  if (m !== toAnswer?.id) return false;
  pending = { root, reply: m, o: { quiet: !toAnswer.typing } };
  toAnswer = null;
  return true;
}
onRedraw('answer', (it) => {
  toAnswer = it;
  if (wanted().m === it.id) route();
});
let reload;
/** How the column is read again around a message, handed in by the thread view. */
export function linkReload(fn) { reload = fn; }

async function sync() {
  const t = state.thread;
  if (!t?.conv?.dock) return;
  const { root } = t.conv;
  const data = await api('/api/thread?threadId=' + t.id + '&root=' + root);
  if (state.thread !== t || t.conv?.root !== root) return;
  let gave = false;
  for (const fresh of data.messages) {
    const known = t.conv.messages.find((x) => x.id === fresh.id);
    if (known?.joins && !fresh.joins) { release(known); gave = true; }
    if (known) takeFresh(known, fresh);
    else add(root, fresh);
  }
  if (gave) aim(t); // once every message has what became of it
}
/** Puts cards into the conversation in place of `gone`: what is on screen stays where it was. */
function inPlace(scroll, col, gone, put) {
  const seen = (n) => n !== gone && n.id !== 'conv-count' && n.getBoundingClientRect().bottom > scroll.getBoundingClientRect().top;
  const anchor = !gone || nearBottom(scroll) ? null : [...col.children].find(seen);
  const top = anchor?.getBoundingClientRect().top;
  gone?.remove();
  put();
  if (anchor) settle(() => { scroll.scrollTop += anchor.getBoundingClientRect().top - top; }); // the new card's height is a guess until drawn
}
/** A question was closed unread: what it held gets its own card again. */
function release(question) {
  const t = state.thread;
  const id = question.joins;
  delete question.joins;
  const col = $('#conv-col', el.view);
  const fold = $('#c-' + id, col);
  if (!fold) return;
  const held = fold.contains(document.activeElement);
  const talk = folded(t.conv.messages);
  const node = talkCard(talk, talk.shown.findIndex((m) => m.id === id));
  inPlace($('.conv-scroll', el.view), col, fold, () => col.insertBefore(node, $('#c-' + question.id, col)));
  if (held) $('button', node)?.focus({ preventScroll: true });
  fit(node);
}
/** One more reply in the open conversation. */
function add(root, m) {
  const t = state.thread;
  if (t?.conv?.root !== root || !t.conv.dock || t.conv.messages.some((x) => x.id === m.id)) return;
  const scroll = $('.conv-scroll', el.view);
  const stick = nearBottom(scroll);
  const list = [...t.conv.messages, m].sort((a, b) => a.id - b.id);
  setConversation(t, { ...t.conv, messages: list });
  const talk = folded(list);
  const at = talk.shown.indexOf(m);
  const node = talkCard(talk, at);
  node.classList.add('flash');
  const col = $('#conv-col', el.view);
  // A question takes the card of what was sent before it: what is on screen stays where it was, and so does the focus.
  const gone = talk.before.has(m.id) ? $('#c-' + m.joins, el.view) : null;
  const held = gone?.contains(document.activeElement);
  const next = talk.shown[at + 1];
  inPlace(scroll, col, gone, () => {
    col.insertBefore(node, next ? $('#c-' + next.id, el.view) : null);
    $('#conv-count', el.view).replaceWith(countLine(list.length - 1));
  });
  if (held) $('summary', node).focus({ preventScroll: true });
  fit(node);
  aim(t);
  if (stick) scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
  else $('#convpill', el.view).hidden = false;
}

linkTalk({ open, reply, add, sync });
onRedraw('talk', () => { if (state.thread?.conv?.dock) draw(state.thread); });
COVERS.addEventListener?.('change', covered);
document.addEventListener('keydown', (e) => {
  const panel = state.thread?.conv && $('#tv-conv', el.view);
  if (e.key !== 'Escape' || e.defaultPrevented || openedPop || layers.length || !panel?.getClientRects().length) return;
  e.preventDefault();
  back();
});
// Chat hands its own addresses on; a page that borrows the view has only this.
window.addEventListener('popstate', () => { if (where().page !== 'chat') route(); });
