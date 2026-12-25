/* One thread's messages: the cards, delivery marks, live arrivals, where the owner left off. */
import { thread } from './links.js';
import { $, el, elsewhere, h, icon, nearBottom, reduced } from './dom.js';
import { onRedraw, state } from './state.js';
import { KIND_SAYS, VERDICT_SAYS, momentOf, nameOf, nameTip, plural, timeEl } from './format.js';
import { api } from './api.js';
import { announce, copyBtn, copyText, toast } from './windows.js';
import { isMsgRef, openMessage, openRef, refTip, viewShown } from './jump.js';
import { bodyBlock, inline } from './body.js';
import { avatar, personItem, plusBtn } from './people.js';
import { addEarlier, appendMessage, isWaiting, markDone, renameHandle, reopenThread, resolveThread, setBody, setDeliveries, threadCount } from './store.js';
import { followGroup, loadInfoSoon, paintHead, repaintHeadFull } from './thread-head.js';

let leftOffAt = null;
/* Where the owner left off: one line before the first message since then that is not theirs. */
export async function visit() {
  try {
    const { since } = await api('/api/visit', { method: 'POST', body: {} });
    if (since !== leftOffAt) { leftOffAt = since; placeSince(); }
  } catch (_) { /* the next one tries again */ }
}
function sinceLabel(ts) {
  return 'New since ' + momentOf(ts);
}
function placeSince() {
  const t = state.thread;
  if (!t || $('#tv-col .since', el.view) || !leftOffAt) return;
  const m = t.messages.find((x) => x.createdAt > leftOffAt && x.sender !== state.owner);
  const c = m && $('#m-' + m.id, el.view);
  if (c) c.before(h('div', { class: 'since', role: 'separator', 'aria-label': sinceLabel(leftOffAt) }, h('span', { text: sinceLabel(leftOffAt) })));
}
export function renderCards() {
  const t = state.thread;
  const col = $('#tv-col', el.view);
  const kids = [];
  if (t.mode === 'around') {
    kids.push(h('div', { class: 'banner' }, 'Showing messages around your search result.',
      h('a', { class: 'btn btn-outline btn-s', href: thread(t.id), text: 'Show latest' })));
  }
  if (t.hasEarlier) {
    const n = t.mode === 'latest' ? t.omitted : 0;
    kids.push(h('button', { type: 'button', class: 'btn btn-outline btn-s earlier', onclick: showEarlier }, icon('down', 's'),
      n ? 'Show ' + plural(n, 'earlier message', 'earlier messages') : 'Show earlier messages'));
  }
  for (const m of t.messages) kids.push(card(m));
  col.replaceChildren(...kids);
  placeSince();
  // A code block that scrolls sideways takes focus so the keyboard can scroll it; one that fits stays out of the tab order.
  requestAnimationFrame(() => col.querySelectorAll('pre').forEach((pre) => {
    if (pre.scrollWidth > pre.clientWidth) pre.tabIndex = 0; else pre.removeAttribute('tabindex');
  }));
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
    addEarlier(t, fresh);
    const scroll = $('.tv-scroll', el.view);
    const before = scroll.scrollHeight - scroll.scrollTop;
    renderCards();
    scroll.scrollTop = scroll.scrollHeight - before;
  } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
}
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
function actButtons(m) {
  if (!isWaiting(m)) return [h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Reply to m' + m.id,
    tip: 'Write a reply to this message', onclick: () => openReply(m) },
    icon('reply', 's'), 'Reply')];
  return [
    h('button', { type: 'button', class: 'btn btn-outline btn-s approve', 'aria-label': 'Approve m' + m.id, tip: 'Reply AGREE: the box opens with it filled in',
      onclick: () => openReply(m, { verdict: 'agree', prefill: 'AGREE ' }) }, icon('check', 's'), 'Approve'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Reject m' + m.id, tip: 'Reply DISAGREE: the box opens with it filled in',
      onclick: () => openReply(m, { verdict: 'disagree', prefill: 'DISAGREE ' }) }, icon('x', 's'), 'Reject'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Answer m' + m.id, tip: 'Write your answer', onclick: () => openReply(m) },
      icon('reply', 's'), 'Answer'),
    h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'aria-label': 'Mark done, m' + m.id, tip: 'Take it off your waiting list without an answer',
      onclick: async () => {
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
    m.kind ? h('span', { class: 'badge k-' + m.kind, tip: KIND_SAYS[m.kind], text: m.kind }) : null,
    m.verdict ? h('span', { class: 'badge v-' + m.verdict, tip: VERDICT_SAYS[m.verdict], text: m.verdict }) : null,
    m.owner === 'command' ? h('span', { class: 'badge',
      tip: 'Sent in your name by /murmur or a terminal, not on the dashboard. An agent can run that command too.',
      text: 'by command' + (m.via ? ' in ' + nameOf(m.via) : '') }) : null,
    // A reply is stored in the thread of the message it answers, so the address is known.
    m.inReplyTo ? h('a', { href: thread(m.threadId, m.inReplyTo), class: 'msg-reply', tip: 'Jump to the message this replies to',
      onclick: (e) => { if (elsewhere(e)) return; e.preventDefault(); openMessage(m.inReplyTo); } }, icon('reply', 'xs'), 'reply to m' + m.inReplyTo) : null,
  ].filter(Boolean);
  return h('article', { class: 'msg' + (isWaiting(m) ? ' waiting' : ''), id: 'm-' + m.id, 'data-id': m.id, 'data-seq': m.seq,
    'aria-label': 'Message m' + m.id + ' from ' + nameOf(m.sender) },
    h('div', { class: 'msg-head' },
      avatar(m.sender, 'm'),
      h('div', { class: 'msg-who' },
        h('div', { class: 'msg-l1' }, h('span', { class: 'msg-name' + (you ? ' you' : ''), tip: nameTip(m.sender), text: nameOf(m.sender) }),
          timeEl(m.createdAt, 'msg-time')),
        meta.length ? h('div', { class: 'msg-meta' }, meta) : null),
      copyBtn('message m' + m.id, () => m.body),
      h('button', { type: 'button', class: 'idchip', tip: 'Copy message id', 'aria-label': 'Copy message id m' + m.id, onclick: () => copyText('m' + m.id) },
        'm' + m.id)),
    h('div', { class: 'msg-body' }, bodyBlock(String(m.body == null ? '' : m.body))),
    m.truncated ? h('p', { class: 'note', text: 'Agents were sent the first 4,000 characters.' }) : null,
    m.supersedes ? h('p', { class: 'note' }, 'Supersedes ', inline('m' + m.supersedes)) : null,
    m.references && m.references.length ? h('div', { class: 'msg-refs' },
      m.references.slice(0, 6).map((r) => (isMsgRef(r) ? h('button', { type: 'button', class: 'badge mono', tip: 'Open message ' + r,
        onclick: () => openRef(r), text: r })
          : h('button', { type: 'button', class: 'badge mono', tip: 'Copy ' + r, onclick: () => openRef(r) },
            h('span', { class: 'clip', text: r })))),
      m.references.length > 6 ? plusBtn(m.references.length - 6, 'References', () => m.references.map((r) => ({ label: r, mono: true, tip: refTip(r),
        run: () => openRef(r) })),
        'badge') : null) : null,
    h('div', { class: 'msg-foot' },
      grps.length || dels.length ? h('div', { class: 'foot-to' }, h('span', { class: 'foot-lbl', text: 'To' }),
        grps.map((g) => h('span', { class: 'badge grp', tip: 'Sent to the whole group', text: '@' + g })),
        // An announcement would be a row of everyone.
        m.everyone ? h('span', { class: 'foot-all', text: 'everyone' }) : delivRow(dels)) : null,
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
/** Puts a message's new words into its card. */
function paintBody(m, body) {
  if (m.body === body) return;
  setBody(m, body);
  const at = $('#m-' + m.id + ' .msg-body', el.view);
  if (at) at.replaceChildren(bodyBlock(String(body)));
}
/** A question asked again changes its message. */
export function showEdit(m) {
  const known = state.thread.messages.find((x) => x.id === m.id);
  if (known) paintBody(known, m.body);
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
      paintBody(known, fresh.body);
      setDeliveries(known, fresh.deliveries || []);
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
      if (whole) setBody(m, whole.body);
    } catch (_) { /* what was sent is better than nothing */ }
  }
  appendLive(m);
}
/** The broker's own words for who leaves a thread or is back in it: they reopen nothing. */
const WHO_IS_IN = /^(Left this thread|Removed \S+ from this thread|Added \S+ back to this thread)\.$/;
function appendLive(m) {
  const t = state.thread;
  // The stream replays old messages when the dashboard starts: what is above the window belongs to "Show earlier".
  if (!t || t.mode !== 'latest' || m.threadId !== t.id || m.seq < t.topSeq || t.messages.some((x) => x.id === m.id)) return;
  // Any new message reopens and unarchives a thread; the server's own notices do not.
  // A notice older than the thread's last change of state says nothing new.
  const late = m.createdAt <= (t.stateAt || 0);
  const says = m.kind === 'status' ? m.body || m.firstLine || '' : '';
  if (WHO_IS_IN.test(says)) followGroup();
  else if (/^Resolved this thread/.test(says)) { if (!late) { resolveThread(t, m); repaintHeadFull(); } }
  else if (!late && (t.state === 'resolved' || t.archived)) { reopenThread(t); repaintHeadFull(); }
  // The thread of what a session asks its user is named after the newest question.
  if (m.kind === 'question') followGroup();
  // The live feed carries recipients but not their states: show them as updating, then read the real ones.
  if (!m.deliveries) { setDeliveries(m, (m.recipients || []).map((r) => ({ recipient: r, state: 'unknown' }))); refreshDeliveriesSoon(); }
  const scroll = $('.tv-scroll', el.view);
  const col = $('#tv-col', el.view);
  if (!scroll || !col) return;
  const stick = viewShown() && nearBottom(scroll);
  appendMessage(t, m);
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
onRedraw('renamed', (from, to) => {
  const t = state.thread;
  if (!t || !$('#tv-col', el.view)) return;
  renameHandle(t, from, to);
  renderCards();
});
onRedraw('foot', paintFoot);
onRedraw('thread', syncThread);
onRedraw('deliveries', refreshDeliveries);
