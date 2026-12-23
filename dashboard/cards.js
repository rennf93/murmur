/* One thread's messages: the cards, delivery marks, live arrivals, where the owner left off. */
import { $, el, h, icon, nearBottom, reduced } from './dom.js';
import { onRedraw, state } from './state.js';
import { DATE_SHORT, nameOf, now, plural, timeEl } from './format.js';
import { api } from './api.js';
import { announce, copyText, toast } from './windows.js';
import { kept } from './nav.js';
import { isMsgRef, openMessage, openRef, openThread, viewShown } from './jump.js';
import { bodyBlock, inline } from './body.js';
import { avatar, personItem, plusBtn } from './people.js';
import { isWaiting, markDone, threadCount } from './store.js';
import { loadInfoSoon, paintHead, repaintHeadFull } from './thread-head.js';

/* Where the owner left off: one line before the first message since then that is not theirs. */
export async function visit() {
  try {
    const { since } = await api('/api/visit', { method: 'POST', body: {} });
    if (since !== state.since) { state.since = since; placeSince(); }
  } catch (_) { /* the next one tries again */ }
}
function sinceLabel(ts) {
  const day = (d) => new Date(d).toDateString();
  const when = day(ts) === day(now()) ? '' : day(ts) === day(now() - 86400000) ? 'yesterday ' : DATE_SHORT.format(ts) + ' ';
  return 'New since ' + when + new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
function placeSince() {
  const t = state.thread;
  if (!t || $('#tv-col .since', el.view) || !state.since) return;
  const m = t.messages.find((x) => x.createdAt > state.since && x.sender !== state.owner);
  const c = m && $('#m-' + m.id, el.view);
  if (c) c.before(h('div', { class: 'since', role: 'separator', 'aria-label': sinceLabel(state.since) }, h('span', { text: sinceLabel(state.since) })));
}
export function renderCards() {
  const t = state.thread;
  const col = $('#tv-col', el.view);
  const kids = [];
  if (t.mode === 'around') {
    kids.push(h('div', { class: 'banner' }, 'Showing messages around your search result.', h('button', { type: 'button', class: 'btn btn-outline btn-s', onclick: () => openThread(t.id), text: 'Show latest' })));
  }
  if (t.hasEarlier) {
    const n = t.mode === 'latest' ? t.omitted : 0;
    kids.push(h('button', { type: 'button', class: 'btn btn-outline btn-s earlier', onclick: showEarlier }, icon('down', 's'), n ? 'Show ' + plural(n, 'earlier message', 'earlier messages') : 'Show earlier messages'));
  }
  for (const m of t.messages) kids.push(card(m));
  col.replaceChildren(...kids);
  placeSince();
  // A code block that scrolls sideways takes focus so the keyboard can scroll it; one that fits stays out of the tab order.
  requestAnimationFrame(() => col.querySelectorAll('pre').forEach((pre) => { if (pre.scrollWidth > pre.clientWidth) pre.tabIndex = 0; else pre.removeAttribute('tabindex'); }));
}
async function showEarlier(ev) {
  const t = state.thread;
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    const data = await api('/api/thread?threadId=' + t.id + '&full=1&around=' + t.topSeq + '&radius=50');
    if (!state.thread || state.thread.id !== t.id) return;
    const have = new Set(t.messages.map((m) => m.id));
    const fresh = data.messages.filter((m) => !have.has(m.id));
    t.messages = fresh.concat(t.messages).sort((a, b) => a.seq - b.seq);
    t.topSeq = t.messages[0].seq;
    t.omitted = Math.max(0, t.omitted - fresh.length);
    t.hasEarlier = fresh.length > 0 && (t.mode === 'latest' ? t.omitted > 0 : t.topSeq > 0);
    const scroll = $('.tv-scroll', el.view);
    const before = scroll.scrollHeight - scroll.scrollTop;
    renderCards();
    scroll.scrollTop = scroll.scrollHeight - before;
  } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
}
const DELIV = { queued: ['clock', 'Queued'], sent: ['arrow', 'Sent'], delivered: ['check', 'Delivered'], acknowledged: ['check2', 'Acknowledged'], replied: ['reply', 'Replied'], unknown: ['clock', 'Updating'] };
function delivRow(dels) {
  return h('div', { class: 'deliv' },
    dels.slice(0, 8).map((d) => {
      const info = DELIV[d.state] || ['clock', d.state];
      return h('span', { class: 'dchip ' + d.state, 'data-r': d.recipient, title: nameOf(d.recipient) + ': ' + info[1].toLowerCase() }, avatar(d.recipient, 's'), icon(info[0], 'xs'), h('span', { class: 'sr-only', text: nameOf(d.recipient) + ' ' + info[1].toLowerCase() }));
    }),
    dels.length > 8 ? plusBtn(dels.length - 8, 'Recipients', () => dels.map((d) => Object.assign(personItem(d.recipient), { sub: (DELIV[d.state] || ['', d.state])[1] })), 'dchip more') : null);
}
function actButtons(m) {
  if (!isWaiting(m)) return [h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Reply to m' + m.id, onclick: () => openReply(m) }, icon('reply', 's'), 'Reply')];
  return [
    h('button', { type: 'button', class: 'btn btn-outline btn-s approve', 'aria-label': 'Approve m' + m.id, onclick: () => openReply(m, { verdict: 'agree', prefill: 'AGREE ' }) }, icon('check', 's'), 'Approve'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Reject m' + m.id, onclick: () => openReply(m, { verdict: 'disagree', prefill: 'DISAGREE ' }) }, icon('x', 's'), 'Reject'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Answer m' + m.id, onclick: () => openReply(m) }, icon('reply', 's'), 'Answer'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Mark done, m' + m.id, onclick: async () => {
      try { await markDone([m.id]); const b = $('#m-' + m.id + ' .msg-acts button', el.view); if (b) b.focus(); } catch (e) { toast(e.message, 'err'); }
    } }, icon('check2', 's'), 'Mark done'),
  ];
}
/** Repaint one card's delivery chips and action row in place. */
function paintFoot(m) {
  const c = $('#m-' + m.id, el.view);
  if (!c) return;
  c.classList.toggle('waiting', isWaiting(m));
  const dv = $('.deliv', c);
  if (dv) {
    const next = delivRow(m.deliveries || []);
    const was = new Map([...dv.querySelectorAll('[data-r]')].map((n) => [n.dataset.r, n.className]));
    next.querySelectorAll('[data-r]').forEach((n) => { if (was.has(n.dataset.r) && was.get(n.dataset.r) !== n.className) n.classList.add('turn'); });
    dv.replaceWith(next);
  }
  const acts = $('.msg-acts', c);
  if (!acts) return;
  const held = acts.contains(document.activeElement);
  acts.replaceChildren(...actButtons(m));
  if (held) acts.firstChild.focus({ preventScroll: true });
  paintHead();
}
function card(m) {
  const you = m.sender === state.owner;
  const dels = m.deliveries || [];
  const grps = m.groups || [];
  const meta = [
    m.kind ? h('span', { class: 'badge k-' + m.kind, text: m.kind }) : null,
    m.verdict ? h('span', { class: 'badge v-' + m.verdict, text: m.verdict }) : null,
    m.inReplyTo ? h('button', { type: 'button', class: 'msg-reply', title: 'Jump to the message this replies to', onclick: () => openMessage(m.inReplyTo) }, icon('reply', 'xs'), 'reply to m' + m.inReplyTo) : null,
  ].filter(Boolean);
  return h('article', { class: 'msg' + (isWaiting(m) ? ' waiting' : ''), id: 'm-' + m.id, 'data-id': m.id, 'data-seq': m.seq, 'aria-label': 'Message m' + m.id + ' from ' + nameOf(m.sender) },
    h('div', { class: 'msg-head' },
      avatar(m.sender, 'm'),
      h('div', { class: 'msg-who' },
        h('div', { class: 'msg-l1' }, h('span', { class: 'msg-name' + (you ? ' you' : ''), title: m.sender, text: nameOf(m.sender) }), timeEl(m.createdAt, 'msg-time')),
        meta.length ? h('div', { class: 'msg-meta' }, meta) : null),
      h('button', { type: 'button', class: 'idchip', tip: 'Copy message id', 'aria-label': 'Copy message id m' + m.id, onclick: () => copyText('m' + m.id) }, 'm' + m.id)),
    h('div', { class: 'msg-body' }, bodyBlock(String(m.body == null ? '' : m.body))),
    m.truncated ? h('p', { class: 'note', text: 'Agents were sent the first 4,000 characters.' }) : null,
    m.supersedes ? h('p', { class: 'note' }, 'Supersedes ', inline('m' + m.supersedes)) : null,
    m.references && m.references.length ? h('div', { class: 'msg-refs' }, m.references.slice(0, 6).map((r) => (isMsgRef(r) ? h('button', { type: 'button', class: 'badge mono', title: 'Open message ' + r, onclick: () => openRef(r), text: r }) : h('span', { class: 'badge mono', title: r, text: r }))),
      m.references.length > 6 ? plusBtn(m.references.length - 6, 'References', () => m.references.map((r) => ({ label: r, mono: true, run: () => openRef(r) })), 'badge') : null) : null,
    h('div', { class: 'msg-foot' },
      grps.length || dels.length ? h('div', { class: 'foot-to' }, h('span', { class: 'foot-lbl', text: 'To' }), grps.map((g) => h('span', { class: 'badge grp', title: 'Addressed to the group ' + g, text: '@' + g })), delivRow(dels)) : null,
      h('div', { class: 'msg-acts' }, actButtons(m))));
}
function openReply(m, o) {
  if (state.dock) state.dock.reply(m, o);
}
export function replyToLast() {
  const t = state.thread;
  if (!t || !t.messages.length) return;
  openReply(t.messages[t.messages.length - 1]);
}
export function approveNewest() {
  const t = state.thread;
  const m = t && t.messages.slice().reverse().find(isWaiting);
  if (!m) { toast('Nothing waiting on you in this thread.', 'info'); return; }
  openReply(m, { verdict: 'agree', prefill: 'AGREE ' });
}
/** Fetch the newest window and append anything not yet shown. */
export async function syncThread() {
  const t = state.thread;
  if (!t || t.mode !== 'latest') return;
  try {
    const data = await api('/api/thread?threadId=' + t.id + '&full=1');
    if (!state.thread || state.thread.id !== t.id) return;
    const have = new Set(state.thread.messages.map((m) => m.id));
    data.messages.slice().sort((a, b) => a.seq - b.seq).filter((m) => !have.has(m.id)).forEach((m) => appendLive(m));
  } catch (_) { /* SSE will catch up */ }
}
let delivTimer = 0;
function refreshDeliveriesSoon() {
  clearTimeout(delivTimer);
  delivTimer = setTimeout(refreshDeliveries, 1500);
}
/** Re-read the open window and repaint each card's delivery chips in place. */
export async function refreshDeliveries() {
  const t = state.thread;
  if (!t || t.mode !== 'latest') return;
  try {
    const data = await api('/api/thread?threadId=' + t.id + '&full=1');
    if (!state.thread || state.thread.id !== t.id) return;
    for (const fresh of data.messages) {
      const known = t.messages.find((x) => x.id === fresh.id);
      if (!known || !$('#m-' + fresh.id, el.view)) continue;
      known.deliveries = fresh.deliveries || [];
      paintFoot(known);
    }
  } catch (_) { /* the next live message tries again */ }
}
/** The stream carries what agents were sent; a cut message is read whole before it is shown. */
export async function showLive(m) {
  if (m.truncated) {
    try {
      const r = await api('/api/thread?threadId=' + m.threadId + '&full=1&around=' + m.seq + '&radius=0');
      const whole = r.messages.find((x) => x.id === m.id);
      if (whole) m.body = whole.body;
    } catch (_) { /* what was sent is better than nothing */ }
  }
  appendLive(m);
}
function appendLive(m) {
  const t = state.thread;
  // The stream replays old messages when the dashboard starts: what is above the window belongs to "Show earlier".
  if (!t || t.mode !== 'latest' || m.threadId !== t.id || m.seq < t.topSeq || t.messages.some((x) => x.id === m.id)) return;
  // Any new message reopens and unarchives a thread; the server's own resolve notice is the one exception.
  // A notice older than the thread's last change of state says nothing new.
  const late = m.createdAt <= (t.stateAt || 0);
  if (m.kind === 'status' && /^Resolved this thread/.test(m.body || m.firstLine || '')) { if (!late) { t.state = 'resolved'; t.stateBy = m.sender; t.stateAt = m.createdAt; repaintHeadFull(); } }
  else if (!late && (t.state === 'resolved' || t.archived)) { t.state = 'open'; t.archived = false; repaintHeadFull(); }
  // The live feed carries recipients but not their states: show them as updating, then read the real ones.
  if (!m.deliveries) { m.deliveries = (m.recipients || []).map((r) => ({ recipient: r, state: 'unknown' })); refreshDeliveriesSoon(); }
  const scroll = $('.tv-scroll', el.view);
  const col = $('#tv-col', el.view);
  if (!scroll || !col) return;
  const stick = viewShown() ? nearBottom(scroll) : !!(kept.find((k) => k.node === scroll) || {}).bottom;
  t.messages.push(m);
  t.messages.sort((a, b) => a.seq - b.seq);
  t.latestSeq = Math.max(t.latestSeq, m.seq);
  const c = card(m);
  c.classList.add('flash');
  col.insertBefore(c, [...col.querySelectorAll('.msg')].find((n) => Number(n.dataset.seq) > m.seq) || null);
  placeSince();
  loadInfoSoon();
  paintHead();
  const cnt = $('#tv-count', el.view);
  if (cnt) cnt.textContent = plural(threadCount(t), 'message', 'messages');
  if (stick) scroll.scrollTo({ top: scroll.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
  else { $('#newpill', el.view).hidden = false; announce('New messages in this thread'); }
}
onRedraw('foot', paintFoot);
onRedraw('thread', syncThread);
onRedraw('deliveries', refreshDeliveries);
