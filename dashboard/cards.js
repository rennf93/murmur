/* One thread's messages: the rows of the column, their lines, delivery marks, live arrivals, where the owner left off. */
import { conversation, thread, where, withAsked } from './links.js';
import { $, el, elsewhere, h, icon, nearBottom, reduced } from './dom.js';
import { onRedraw, redraw, state } from './state.js';
import { KIND_SAYS, TIME, VERDICT_SAYS, momentOf, nameOf, plural, timeEl } from './format.js';
import { api } from './api.js';
import { announce, copyBtn, copyText, toast } from './windows.js';
import { isMsgRef, openMessage, openRef, refTip, viewShown } from './jump.js';
import { inline, renderBody } from './body.js';
import { avatar, faceLink, groupBadge, nameLink, personItem, plusBtn } from './people.js';
import {
  addEarlier, appendMessage, isWaiting, markDone, patchMessage, renameHandle, reopenThread, resolveThread, setBody, setDeliveries, threadCount
} from './store.js';
import { followGroup, loadInfoSoon, paintHead, repaintHeadFull } from './thread-head.js';
import { newDay, newRoot, saysTo, withReply } from './roots.js';
import { topBlocks } from './channel.js';
import { answerButtons, drawButtons, takeBack } from './answer-press.js';
import { pinButton } from './pins.js';
import { fileRow } from './attached.js';

/** The conversation beside the column, handed in by its module: it draws with the messages of this one. */
let talk = null;
export function linkTalk(it) { talk = it; }
/** The address of a conversation, or of a message in one, where the view stands. */
export function addressOf(id, { c, m } = {}) {
  if (where().page !== 'chat') return withAsked(location.pathname, { c, m });
  return c ? conversation(id, c) : thread(id, m);
}

let leftOffAt = null;
/* Where the owner left off: one line before the first message since then that is not theirs. */
export async function visit() {
  try {
    const { since } = await api('/api/visit', { method: 'POST', body: {} });
    if (since !== leftOffAt) { leftOffAt = since; placeSince(); }
  } catch (_) { /* the next one tries again */ }
}
/** Before the first of `list` that is new and not the owner's, unless the line stands there already. */
export function sinceLine(host, list, prefix) {
  if (!host || $('.since', host) || !leftOffAt) return;
  const m = list.find((x) => x.createdAt > leftOffAt && x.sender !== state.owner);
  const c = m && $('#' + prefix + m.id, host);
  const says = 'New since ' + momentOf(leftOffAt);
  if (c) c.before(h('div', { class: 'since', role: 'separator', 'aria-label': says }, h('span', { text: says })));
}
function placeSince() {
  const t = state.thread;
  if (!t) return;
  sinceLine($('#tv-col', el.view), folded(t.messages).shown, 'm-');
  if (t.conv) sinceLine($('#conv-col', el.view), folded(t.conv.messages).shown.slice(1), 'c-');
  for (const m of t.messages) paintReplies(m);
}

/* ---------- days ---------- */
const DAY = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'short', day: 'numeric' });
const dayLine = (m) => h('div', { class: 'day', role: 'separator', 'aria-label': DAY.format(m.createdAt) }, h('span', { text: DAY.format(m.createdAt) }));

/* ---------- the line under a row ---------- */
/** Where a reply under this row waits for the owner: at that message where it is known. A row that waits itself has its buttons. */
function waitsOf(r) {
  const known = state.thread?.waits?.get(r.id);
  return known ? { m: known } : r.replies && !isWaiting(r) && r.waitsFor.includes(state.owner) ? { c: r.id } : null;
}
function repliesLine(r) {
  const t = state.thread;
  const waits = waitsOf(r);
  if (!r.replies) return null;
  const at = waits || { c: r.id };
  const fresh = leftOffAt && r.lastReplyAt > leftOffAt && r.repliers[0] !== state.owner;
  return h('a', { class: 'replies' + (fresh ? ' fresh' : ''), tip: 'Open this conversation', href: addressOf(t.id, at),
    'data-k': 'conv:' + r.id, onclick: (e) => {
    if (elsewhere(e)) return;
    e.preventDefault();
    talk.open(r.id, { m: at.m });
  } },
    r.repliers.length ? h('span', { class: 'stack mini' }, r.repliers.slice(0, 3).map((x) => avatar(x, 's'))) : null,
    h('b', { text: plural(r.replies, 'reply', 'replies') }),
    r.lastReplyAt ? h('span', { class: 'last', 'data-at': r.lastReplyAt, text: 'last one ' + lastAt(r.lastReplyAt) }) : null,
    waits ? h('span', { class: 'badge waiting', tip: 'A reply in it waits for your answer', text: 'Waits for you' }) : null);
}
const lastAt = (ts) => (new Date(ts).toDateString() === new Date().toDateString() ? TIME.format(ts) : momentOf(ts));
/** Changes one line of one row, and nothing else moves. */
function paintReplies(r) {
  const c = $('#m-' + r.id, el.view);
  if (!c) return;
  const old = $('.replies', c);
  const next = repliesLine(r);
  if (old && next && old.isEqualNode?.(next)) return;
  const held = old && old === document.activeElement;
  if (old && next) old.replaceWith(next); else if (next) $('.msg-main', c).append(next); else old?.remove();
  if (held && next) next.focus({ preventScroll: true });
}

/* ---------- one message ---------- */
const DELIV = { queued: ['clock', 'Queued', 'waits to be sent'], sent: ['arrow', 'Sent', 'sent, not yet shown to have arrived'],
  delivered: ['check', 'Delivered', 'it reached the session'], acknowledged: ['check2', 'Acknowledged', 'seen, an answer comes later'],
  replied: ['reply', 'Replied', 'it answered'], unknown: ['clock', 'Updating', 'state not read yet'] };
function delivRow(dels) {
  return h('div', { class: 'deliv' },
    dels.slice(0, 8).map((d) => {
      const info = DELIV[d.state] || ['clock', d.state];
      return h('span', { class: 'dchip ' + d.state, 'data-r': d.recipient, tip: nameOf(d.recipient) + ': ' + (info[2] || info[1]) },
        avatar(d.recipient, 's'), icon(info[0], 'xs'), h('span', { class: 'sr-only', text: nameOf(d.recipient) + ' ' + info[1].toLowerCase() }));
    }),
    dels.length > 8 ? plusBtn(dels.length - 8, 'Recipients', () =>
      dels.map((d) => Object.assign(personItem(d.recipient), { sub: (DELIV[d.state] || ['', d.state])[1] })), 'dchip more') : null);
}
/** An answer that counts down on `m` is taken back, and the box starts with it. */
function replyTo(m, o) {
  const pressed = takeBack(m.id);
  talk.reply(m, o || pressed || undefined);
}
function actButtons(m) {
  if (!isWaiting(m)) return [h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'reply', 'aria-label': 'Reply to m' + m.id,
    tip: 'Write a reply to this message', onclick: () => replyTo(m) },
    icon('reply', 's'), 'Reply')];
  return answerButtons(m, () => replyTo(m), [
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'reply', 'aria-label': 'Answer m' + m.id, tip: 'Write your answer',
      onclick: () => replyTo(m) }, icon('reply', 's'), 'Answer'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'done', 'aria-label': 'Mark done, m' + m.id,
      tip: 'Take it off your waiting list without an answer',
      onclick: async (e) => {
        const c = e.currentTarget.closest('.msg');
        try { await markDone([m.id]); $('.msg-acts button', c)?.focus(); } catch (x) { toast(x.message, 'err'); }
      } }, icon('check2', 's'), 'Mark done'),
  ]);
}
/** The nodes of one message: its row in the column, or its place in the conversation (`c-`). */
const nodesOf = (id) => [$('#m-' + id, el.view), $('#c-' + id, el.view)].filter(Boolean);
/** Repaint one message's delivery chips and action row in place. */
function paintFoot(m) {
  for (const c of nodesOf(m.id)) {
    c.classList.toggle('waiting', isWaiting(m));
    const dv = $('.deliv', c);
    if (dv) {
      const next = delivRow(m.deliveries || []);
      const was = new Map([...dv.querySelectorAll('[data-r]')].map((n) => [n.dataset.r, n.className]));
      next.querySelectorAll('[data-r]').forEach((n) => { if (was.has(n.dataset.r) && was.get(n.dataset.r) !== n.className) n.classList.add('turn'); });
      dv.replaceWith(next);
    }
    // What is folded inside a question has no actions of its own.
    const acts = $('.msg-acts', c);
    if (acts) drawButtons(acts, actButtons(m));
  }
  if (m.replies !== undefined) paintReplies(m);
  paintHead();
}
/** A message's link names this thread; where it stands in another one, the address goes on there. */
const msgRef = (r) => h('a', { class: 'badge mono', href: thread(state.thread.id, Number(r.slice(1))), tip: 'Open message ' + r, text: r,
  onclick: (e) => { if (elsewhere(e)) return; e.preventDefault(); openRef(r); } });
const refChip = (r) => (isMsgRef(r) ? msgRef(r)
  : h('button', { type: 'button', class: 'badge mono', tip: 'Copy ' + r, onclick: () => openRef(r) }, h('span', { class: 'clip', text: r })));
const refs = (m) => (m.references && m.references.length ? h('div', { class: 'msg-refs' },
  m.references.slice(0, 6).map(refChip),
  m.references.length > 6 ? plusBtn(m.references.length - 6, 'References', () => m.references.map((r) => ({ label: r, mono: true, tip: refTip(r),
    run: () => openRef(r) })), 'badge') : null) : null);
/** The one quiet line under the text. */
function footLine(m) {
  const dels = m.deliveries || [];
  const grps = m.groups || [];
  return h('div', { class: 'msg-foot' },
    grps.length || dels.length ? h('div', { class: 'foot-to' }, h('span', { class: 'foot-lbl', text: 'To' }),
      grps.map((g) => groupBadge(g, 'Sent to the whole group')),
      // An announcement would be a row of everyone.
      m.everyone ? h('span', { class: 'foot-all', text: 'everyone' }) : delivRow(dels)) : null,
    refs(m),
    h('div', { class: 'msg-end' },
      h('div', { class: 'msg-acts' }, actButtons(m)),
      pinButton(m), copyBtn('message m' + m.id, () => m.body), idChip(m)));
}
const idChip = (m) => h('button', { type: 'button', class: 'idchip', tip: 'Copy message id', 'aria-label': 'Copy message id m' + m.id,
  onclick: () => copyText('m' + m.id) }, 'm' + m.id);
const badges = (m) => [
  m.kind ? h('span', { class: 'badge k-' + m.kind, tip: KIND_SAYS[m.kind], text: m.kind }) : null,
  m.verdict ? h('span', { class: 'badge v-' + m.verdict, tip: VERDICT_SAYS[m.verdict], text: m.verdict }) : null,
  m.owner === 'command' ? h('span', { class: 'badge',
    tip: 'Sent in your name by /murmur or a terminal, not on the dashboard. An agent can run that command too.',
    text: 'by command' + (m.via ? ' in ' + nameOf(m.via) : '') }) : null,
];
/** The words of a message. A long one in the column shows its first lines; what waits on the owner is whole. */
function bodyOf(m, clamp) {
  const text = String(m.body == null ? '' : m.body);
  const prose = renderBody(text);
  return h('div', { class: 'msg-body' + (clamp && !isWaiting(m) ? ' clamp' : '') }, prose);
}
/** `Show all` under each text that is longer than its eight lines: all are measured before any is changed. */
function fitBodies(host) {
  const long = [...host.querySelectorAll('.msg-body.clamp:not(.fitted)')].filter((n) => n.offsetParent)
    .map((n) => [n, n.firstChild.scrollHeight > n.firstChild.clientHeight + 2]);
  for (const [n, cut] of long) {
    n.classList.add('fitted');
    if (!cut) { n.classList.remove('clamp'); continue; }
    n.append(h('button', { type: 'button', class: 'toggle-more', tip: 'Show or hide the rest of this message', 'aria-expanded': 'false', onclick: (e) => {
      const open = n.classList.toggle('clamp') === false;
      e.currentTarget.setAttribute('aria-expanded', String(open));
      e.currentTarget.firstChild.textContent = open ? 'Show less' : 'Show all';
    } }, h('span', { text: 'Show all' }), icon('down', 'xs')));
  }
}
/** A code block that scrolls sideways takes focus so the keyboard can scroll it; one that fits stays out of the tab order. */
export function fit(host) {
  // Before anything scrolls to a place in it; again for what is not shown yet.
  fitBodies(host);
  requestAnimationFrame(() => {
    fitBodies(host);
    host.querySelectorAll('pre').forEach((pre) => {
      if (pre.scrollWidth > pre.clientWidth) pre.tabIndex = 0; else pre.removeAttribute('tabindex');
    });
  });
}
/** A list with what its questions took in: `shown` have a card of their own, `before` is what stands in one, by its question's id. */
export function folded(list) {
  const known = new Map(list.map((m) => [m.id, m]));
  // The first message of a conversation keeps its card: it is the head of it.
  const before = new Map(list.flatMap((m) => (known.get(m.joins)?.inReplyTo ? [[m.id, known.get(m.joins)]] : [])));
  const inside = new Set([...before.values()].map((m) => m.id));
  return { shown: list.filter((m) => !inside.has(m.id)), before };
}
/** What the session sent just before a question. It has the id its own card would have, so every link lands on it. */
const beforeFold = (m, inTalk) => h('details', { class: 'msg-before', id: (inTalk ? 'c-' : 'm-') + m.id, 'data-id': m.id,
  ontoggle: (e) => fit(e.currentTarget) },
  h('summary', { tip: 'Show or hide what was sent just before this question', text: 'Sent just before: ' + String(m.body || m.firstLine).split('\n')[0] }),
  // Not the class of a card's own text: a question asked again is written into that one.
  h('div', null, h('div', { class: 'msg-l1' }, timeEl(m.createdAt, 'msg-time'), badges(m)),
    h('div', { class: 'before-body' }, renderBody(String(m.body ?? ''))), m.files ? fileRow(m.files) : null, refs(m), idChip(m)));
/** One message. In the column (a row of roots) or in the conversation: `to` is the reply it answers, said when not right above. */
export function card(m, { inTalk = false, to = null, before = null } = {}) {
  const you = m.sender === state.owner;
  return h('article', { class: 'msg' + (isWaiting(m) ? ' waiting' : ''), id: (inTalk ? 'c-' : 'm-') + m.id, 'data-id': m.id, 'data-seq': m.seq,
    'aria-label': 'Message m' + m.id + ' from ' + nameOf(m.sender) },
    faceLink(m.sender, 'm'),
    h('div', { class: 'msg-main' },
      h('div', { class: 'msg-l1' }, nameLink(m.sender, 'msg-name' + (you ? ' you' : '')),
        timeEl(m.createdAt, 'msg-time'), badges(m),
        to ? h('a', { href: addressOf(m.threadId, { m: to }), class: 'msg-reply', tip: 'Jump to the message this replies to',
          onclick: (e) => { if (elsewhere(e)) return; e.preventDefault(); openMessage(to); } }, icon('reply', 'xs'), 'to m' + to) : null),
      before ? beforeFold(before, inTalk) : null,
      bodyOf(m, !inTalk),
      m.files ? fileRow(m.files) : null,
      m.truncated ? h('p', { class: 'note', text: 'Agents were sent the first 4,000 characters.' }) : null,
      m.supersedes ? h('p', { class: 'note' }, 'Supersedes ', inline('m' + m.supersedes)) : null,
      footLine(m),
      inTalk ? null : repliesLine(m)));
}

/* ---------- the column ---------- */
export function renderCards() {
  const t = state.thread;
  const col = $('#tv-col', el.view);
  const kids = [];
  if (t.mode === 'around') {
    kids.push(h('div', { class: 'banner' }, 'Showing messages around your search result.',
      h('a', { class: 'btn btn-outline btn-s', href: thread(t.id), text: 'Show latest' })));
  }
  // They belong to the top of the thread: not above a page that has earlier rows.
  if (!t.moreRoots) kids.push(...topBlocks(t));
  if (t.moreRoots) kids.push(h('button', { type: 'button', class: 'btn btn-outline btn-s earlier', onclick: showEarlier }, icon('down', 's'), 'Show earlier'));
  const { shown, before } = folded(t.messages);
  shown.forEach((m, i) => {
    if (newDay(shown[i - 1], m)) kids.push(dayLine(m));
    kids.push(card(m, { before: before.get(m.id) }));
  });
  col.replaceChildren(...kids);
  placeSince();
  fit(col);
}
async function showEarlier(ev) {
  const t = state.thread;
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    const data = await api('/api/thread?threadId=' + t.id + '&roots=1&before=' + t.topSeq);
    if (state.thread !== t) return;
    const have = new Set(t.messages.map((m) => m.id));
    addEarlier(t, data.roots.filter((m) => !have.has(m.id)), data.moreRoots);
    const scroll = $('.tv-scroll', el.view);
    const before = scroll.scrollHeight - scroll.scrollTop;
    renderCards();
    scroll.scrollTop = scroll.scrollHeight - before;
  } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
}
export function replyToLast() {
  const list = state.thread?.conv?.messages || state.thread?.messages;
  if (list && list.length) replyTo(list[list.length - 1]);
}
export function approveNewest() {
  const t = state.thread;
  const m = t && [...t.messages, ...(t.conv?.messages || [])].sort((a, b) => b.id - a.id).find(isWaiting);
  if (m) { replyTo(m, { verdict: 'agree', prefill: 'AGREE ' }); return; }
  // Only a reply waits, in a conversation that is not open.
  const below = t && [...(t.waits || [])].pop();
  if (below) talk.open(below[0], { m: below[1] });
  else toast('Nothing waiting on you in this thread.', 'info');
}
/** Puts a message's new words into its nodes. */
function paintBody(m, body) {
  if (m.body === body) return;
  setBody(m, body);
  for (const at of ['#m-', '#c-']) $(at + m.id + ' .msg-body', el.view)?.replaceChildren(renderBody(String(body)));
  // A page that was away hears of the new words here and nowhere else.
  redraw('edited', m.id);
  for (const c of nodesOf(m.id)) drawButtons($('.msg-acts', c), actButtons(m));
}
/** A question asked again changes its message. */
export async function showEdit(m) {
  // Only a cut one waits: the others stand before this returns.
  if (m.truncated) await readWhole(m);
  const t = state.thread;
  const known = [...t.messages, ...(t.conv?.messages || [])].filter((x) => x.id === m.id);
  for (const x of known) paintBody(x, m.body);
  if (!m.joins && known.some((x) => x.joins)) talk?.sync(); // it gave back what it took in: read again
}

/* ---------- what arrives ---------- */
/** A new conversation at the foot of the column. */
function addRow(t, m) {
  const col = $('#tv-col', el.view);
  if (!col) return;
  const before = t.messages[t.messages.length - 1];
  appendMessage(t, m);
  if (newDay(before, m)) col.append(dayLine(m));
  const c = card(m);
  c.classList.add('flash');
  col.append(c);
  fit(col);
  placeSince();
}
/** Says that something new is out of sight. */
function pill(t, node) {
  const scroll = $('.tv-scroll', el.view);
  const p = $('#newpill', el.view);
  if (!scroll || !p) return;
  const r = node.getBoundingClientRect();
  const view = scroll.getBoundingClientRect();
  if (viewShown() && r.bottom <= view.bottom && r.top >= view.top) return;
  p.dataset.to = node.id;
  p.hidden = false;
  announce('New messages in this thread');
}
/** The newest roots and the open conversation, read again: what changed is repainted where it stands. */
function takeRoots(t, data) {
  for (const fresh of (data.roots || []).slice().reverse()) {
    const known = t.messages.find((x) => x.id === fresh.id);
    if (!known) {
      if (fresh.seq > (t.messages.at(-1)?.seq ?? -1)) addRow(t, fresh);
      continue;
    }
    takeFresh(known, fresh, { replies: fresh.replies, lastReplyAt: fresh.lastReplyAt, repliers: fresh.repliers, waitsFor: fresh.waitsFor });
  }
  t.upTo = data.latestSeq;
}
async function reread() {
  const t = state.thread;
  if (!t) return;
  try {
    if (t.mode !== 'latest') { await talk?.sync(); return; }
    const data = await api('/api/thread?threadId=' + t.id + '&roots=1');
    if (state.thread !== t) return;
    const scroll = $('.tv-scroll', el.view);
    const stick = viewShown() && scroll && nearBottom(scroll);
    const rows = t.messages.length;
    takeRoots(t, data);
    if (stick && t.messages.length > rows) scroll.scrollTo({ top: scroll.scrollHeight });
    await talk?.sync();
  } catch (_) { /* the next live message tries again */ }
}
export const syncThread = reread;
export const refreshDeliveries = reread;
let delivTimer = 0;
function refreshDeliveriesSoon() {
  clearTimeout(delivTimer);
  delivTimer = setTimeout(refreshDeliveries, 1500);
}
/** Repaints a painted message of the conversation with what the broker says now. */
export function takeFresh(known, fresh, facts = {}) {
  paintBody(known, fresh.body);
  const next = { ...facts, deliveries: fresh.deliveries || [] };
  // Most of what is read again is as it was: its nodes stay.
  if (Object.keys(next).every((k) => JSON.stringify(known[k]) === JSON.stringify(next[k]))) return;
  setDeliveries(known, next.deliveries);
  patchMessage(known, facts);
  paintFoot(known);
}
/** The stream carries what agents were sent; a cut message is read whole before it is shown. */
export async function showLive(m) {
  await readWhole(m);
  await appendLive(m);
}
async function readWhole(m) {
  if (!m.truncated) return;
  try {
    const r = await api('/api/thread?threadId=' + m.threadId + '&full=1&around=' + m.seq + '&radius=0');
    const whole = r.messages.find((x) => x.id === m.id);
    if (whole) setBody(m, whole.body);
  } catch (_) { /* what was sent is better than nothing */ }
}
/** The broker's own words for who leaves a thread or is back in it: they reopen nothing. */
const WHO_IS_IN = /^(Left this thread|Removed \S+ from this thread|Added \S+ back to this thread)\.$/;
/** What a message says about the thread itself. */
function readNews(t, m) {
  // Any new message reopens and unarchives a thread; the server's own notices do not.
  // A notice older than the thread's last change of state says nothing new.
  const late = m.createdAt <= (t.stateAt || 0);
  const says = m.kind === 'status' ? m.body || m.firstLine || '' : '';
  if (WHO_IS_IN.test(says)) followGroup();
  else if (/^Resolved this thread/.test(says)) { if (!late) { resolveThread(t, m); repaintHeadFull(); } }
  else if (!late && (t.state === 'resolved' || t.archived)) { reopenThread(t); repaintHeadFull(); }
  // The thread of what a session asks its user is named after the newest question.
  if (m.kind === 'question') followGroup();
}
/** The first message of the conversation `m` is in: known from what is loaded, else asked for. */
export async function rootFor(t, m) {
  if (!m.inReplyTo) return m.id;
  if (t.messages.some((x) => x.id === m.inReplyTo)) return m.inReplyTo;
  const known = t.roots.get(m.id) ?? t.roots.get(m.inReplyTo);
  if (known) return known;
  const data = await api('/api/thread?threadId=' + t.id + '&root=' + m.id);
  for (const x of data.messages) t.roots.set(x.id, data.messages[0].id);
  return data.messages[0].id;
}
async function addReply(t, m) {
  const root = await rootFor(t, m).catch(() => null);
  if (state.thread !== t || root === null) return;
  t.roots.set(m.id, root);
  const row = t.messages.find((x) => x.id === root);
  // A read in between has counted it already.
  if (row && m.seq > t.upTo) {
    patchMessage(row, withReply(row, m, state.owner));
    paintReplies(row);
    const node = $('#m-' + root, el.view);
    if (node && m.sender !== state.owner) pill(t, node);
  }
  talk?.add(root, m);
}
async function appendLive(m) {
  const t = state.thread;
  // The stream replays old messages when the dashboard starts: what was there when the thread was read is in it.
  if (!t || t.mode !== 'latest' || m.threadId !== t.id || m.seq <= t.upTo || t.seen.has(m.id)) return;
  t.seen.add(m.id);
  readNews(t, m);
  // The live feed carries recipients but not their states: show them as updating, then read the real ones.
  if (!m.deliveries) { setDeliveries(m, (m.recipients || []).map((r) => ({ recipient: r, state: 'unknown' }))); refreshDeliveriesSoon(); }
  const scroll = $('.tv-scroll', el.view);
  if (!scroll) return;
  t.latestSeq = Math.max(t.latestSeq, m.seq);
  if (m.inReplyTo) await addReply(t, m);
  else if (!t.messages.some((x) => x.id === m.id)) {
    const stick = viewShown() && nearBottom(scroll);
    addRow(t, newRoot(m, state.owner));
    if (stick) scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
    else pill(t, $('#m-' + m.id, el.view));
  }
  loadInfoSoon();
  paintHead();
  const cnt = $('#tv-count', el.view);
  if (cnt) cnt.textContent = plural(threadCount(t), 'message', 'messages');
}
/** Which rows have a reply that waits: the inbox names the messages, and each is asked once for its conversation. */
export async function findWaits() {
  const t = state.thread;
  if (!t) return;
  const e = state.inbox?.threads.find((x) => x.threadId === t.id);
  const found = new Map();
  for (const m of (e?.messages || []).filter((x) => x.inReplyTo)) {
    const root = await rootFor(t, m).catch(() => null);
    if (root !== null) found.set(root, m.id);
  }
  if (state.thread !== t) return;
  t.waits = found;
  for (const r of t.messages) paintReplies(r);
  paintAbove(e?.messages || []);
}
/** What waits under a message older than the rows shown has no line to say so: one link at the top does. */
function paintAbove(waiting) {
  const t = state.thread;
  const col = $('#tv-col', el.view);
  if (!col) return;
  const m = waiting.find((x) => !t.messages.some((r) => r.id === (t.roots.get(x.id) ?? x.id)) && x.seq < t.topSeq);
  const old = $('#tv-above', col);
  if (old && old.dataset.m === String(m?.id)) return;
  old?.remove();
  if (m) col.prepend(h('div', { class: 'banner', id: 'tv-above', 'data-m': String(m.id) }, 'A message further up waits for you.',
    h('a', { class: 'btn btn-outline btn-s', href: addressOf(t.id, { m: m.id }), text: 'Show it' })));
}
onRedraw('renamed', (from, to) => {
  const t = state.thread;
  if (!t || !$('#tv-col', el.view)) return;
  renameHandle(t, from, to);
  renderCards();
  redraw('talk');
});
onRedraw('foot', paintFoot);
onRedraw('pressed', (id) => {
  const t = state.thread;
  const m = t && [...t.messages, ...(t.conv?.messages || [])].find((x) => x.id === id);
  if (m) paintFoot(m);
});
onRedraw('thread', syncThread);
onRedraw('deliveries', refreshDeliveries);
onRedraw('waits', findWaits);
