/* The message box docked at the foot of a thread, and replying in it. */
import { $, autogrow, el, h, icon, radioGroup } from './dom.js';
import { redraw, state } from './state.js';
import { VERDICTS, VERDICT_SAYS, fmtN, isArchived, isGroupName, nameOf, subjectParts } from './format.js';
import { api, failHead } from './api.js';
import { clearDock, openedPop, toast } from './windows.js';
import { where } from './links.js';
import { WENT_ON, leftOutNotice, openThread, viewShown, wentOnLink } from './jump.js';
import { avatar, groupAv } from './people.js';
import { nextUid } from './picker.js';
import {
  groupOfThread, isWaiting, loadGroups, markDone, noteMessage, outOf, refreshSoon, setDock, setFocusBox, showLatest, threadParticipants, threadSubject
} from './store.js';
import { makeToolbar, sendButton } from './box-tools.js';
import { asGroup } from './tags.js';
import { answerNotes } from './tag-box.js';
import { BARE, KEYWORD, drafts, keepDraft, makeComposer, unsent } from './box.js';
import { paintHead } from './thread-head.js';
import { refreshDeliveries, renderCards, syncThread } from './cards.js';
import { givenName } from './thread-name.js';

/* docked message box at the foot of the thread view: one surface, recipients on a quiet line above the text,
   a toolbar of popover menus below it. A reply uses the same box, with a line that says what it answers.
   Its parts share one object, dk, made in buildDock. */
const occupied = (d) => !!(d && (d.body || d.refs || d.kind || d.mode || d.reply || d.to));
const msgOf = (dk) => dk.t.messages.find((x) => x.id === dk.reply.id);
const waiting = (dk) => { const msg = msgOf(dk); return msg ? isWaiting(msg) : dk.reply.waiting; };
const save = (dk) => { const d = dk.m.save(); keepDraft(dk.t.id, occupied(d) ? d : null); };
// A continued thread's box stays addressed to the group that went on.
const boxGroup = (t) => groupOfThread(t.chainEnd || t.id);
/** Whom a thread's box is about: its participants, but only who wrote where it began with an announcement to everyone. */
const peopleOf = (t) => (t.writers ? [...new Set([...t.writers, ...t.messages.map((m) => m.sender)])] : threadParticipants(t));
function paint(dk) {
  if (!dk.tools) return;
  const { t, m, toSum, reply } = dk;
  m.follow();
  dk.waitLine.hidden = !dk.late || !!(reply || m.c.chosen || state.groupsSeen);
  const g = boxGroup(t);
  m.body.placeholder = g ? 'Message @' + g.name : 'Reply in this thread';
  dk.tools.paint();
  dk.tools.modeBtn.hidden = !!reply;
  const label = reply ? (waiting(dk) ? 'Send and mark done' : 'Send reply') : 'Send';
  dk.send.lastChild.textContent = label;
  const to = reply ? reply.to || [reply.sender] : m.c.to;
  m.note(to);
  const names = to.map(nameOf);
  const gone = to.length || m.c.chosen ? [] : peopleOf(t).filter(isArchived).map(nameOf);
  const none = reply ? 'Nobody is waiting for it. It stays in the thread.'
    : gone.length ? gone.join(', ') + (gone.length > 1 ? ' are' : ' is') + ' archived. Add a recipient.' : 'Add recipients';
  toSum.disabled = !!reply;
  toSum.dataset.tip = names.length > 3 ? names.join(', ') : 'Choose who gets this';
  toSum.replaceChildren(...[h('span', { class: 'to-lbl', text: 'To' }),
    to.length ? h('span', { class: 'stack' }, to.slice(0, 3).map((x) => (isGroupName(x) ? groupAv('s') : avatar(x)))) : null,
    h('span', { class: 'to-names' + (to.length ? '' : ' muted'),
      text: !to.length ? none : reply ? names.join(', ') : names.slice(0, 3).join(', ') + (names.length > 3 ? ' +' + (names.length - 3) : '') }),
    reply ? null : icon('down', 'xs'), reply ? null : h('span', { class: 'sr-only', text: ', edit recipients' })].filter(Boolean));
  if (reply ? dk.toOpen : !to.length && !dk.toOpen && m.c.chosen) setTo(dk, !reply);
}
function recipientsOf(t) {
  const g = boxGroup(t);
  if (g) return ['@' + g.name];
  const out = outOf(t);
  const live = (list) => list.filter((x) => x !== state.owner && !isArchived(x) && !out.includes(x));
  return asGroup(live(peopleOf(t)), t.group, live(state.groups.find((x) => x.name === t.group)?.members || []));
}
function composer(dk) {
  const { t } = dk;
  return makeComposer({
    dock: true, button: dk.send, threadId: t.id, rows: 1, bodyLabel: 'Reply in this thread',
    to: () => recipientsOf(t),
    // A thread may be a group's conversation: nothing goes to single participants before the groups are known.
    pending: () => !state.groupsSeen || !!(t.continuedBy && !t.chainEnd),
    replying: () => dk.reply,
    team: () => t.group || (boxGroup(t) || {}).name || null,
    people: () => threadParticipants(t),
    out: () => outOf(t),
    onChange: () => { if (dk.tools) { paint(dk); save(dk); } },
    take: (d) => {
      restore(dk, {});
      const at = $('.tv-scroll', el.view).scrollTop;
      return { done: (res, payload, r) => done(dk, res, payload, r, at), fail: (why) => giveBack(dk, d, why) };
    },
  });
}
/** Puts a draft in the box, reply line and all. */
function restore(dk, d) {
  dk.reply = d.reply || null;
  if (dk.reply) showReply(dk); else dk.quote.hidden = true;
  const { m } = dk;
  m.load(d);
  if (m.body.value) requestAnimationFrame(() => autogrow(m.body, Math.round(innerHeight * 0.4)));
}
/** A failed send goes back to this thread's box, wherever the owner is, unless something newer is there. */
function giveBack(dk, d, why) {
  const { t } = dk;
  const box = state.dock && state.dock.id === t.id ? state.dock : null;
  if (box ? box.touched() : occupied(drafts[t.id])) {
    const k = 'u:' + Date.now() + '.' + nextUid();
    keepDraft(k, { body: d.body, why, where: subjectParts(givenName(t), threadSubject(t)).text || 't' + t.id });
    unsent(k);
    return;
  }
  const back = Object.assign(d, { error: why });
  keepDraft(t.id, back);
  if (box) box.restore(back);
  if (!box || !viewShown()) toast(failHead(why) + ': ' + why, 'err');
}
async function done(dk, res, payload, r, at) {
  const { t } = dk;
  const msg = r && t.messages.find((x) => x.id === r.id);
  const owed = !!r && (msg ? isWaiting(msg) : r.waiting);
  if (!r) toast('Sent to ' + (res.everyone ? 'everyone' : fmtN((res.deliveries && res.deliveries.length) || payload.to.length)));
  else if (!owed) toast('Reply sent');
  else try {
    await markDone([r.id], { quiet: true, lenient: true });
    toast('Replied and marked done');
  } catch (e) { toast('Replied, but could not mark done: ' + e.message, 'err'); }
  for (const note of answerNotes(res)) toast(note, 'info');
  leftOutNotice(res);
  refreshSoon();
  // A reply stays with its question, so only a send of its own can have landed elsewhere.
  if (!r && res.continues && res.threadId !== t.id) return wentOn(dk, res.threadId, at);
  const now = state.thread;
  if (!now || now.id !== t.id) return;
  const sc = $('.tv-scroll', el.view);
  // The thread goes to its end only for an owner who is there and has not scrolled since the press.
  const stayed = () => viewShown() && state.thread === now && sc.scrollTop === at;
  if (now.mode !== 'latest') {
    // Opened by a message link: only the messages are replaced, never the page or the box.
    if (!stayed() || openedPop || sc.contains(document.activeElement)) return;
    const data = await api('/api/thread?threadId=' + t.id + '&full=1').catch(() => null);
    if (!data || !stayed()) return;
    const messages = data.messages.slice().sort((a, b) => a.seq - b.seq);
    showLatest(now, messages, data);
    messages.forEach(noteMessage);
    renderCards();
    paintHead();
  } else {
    await syncThread();
    refreshDeliveries();
    if (!stayed()) return;
  }
  sc.scrollTop = sc.scrollHeight;
}
/** The thread was full. The owner who is still waiting here goes along; a busy one, or one who moved on, gets a link. */
async function wentOn(dk, to, at) {
  const { t, m } = dk;
  if (viewShown() && state.sel === to) return toast(WENT_ON, 'info'); // the stream showed it before the answer
  const sc = $('.tv-scroll', el.view);
  const waiting = viewShown() && state.thread === t && state.sel === t.id && sc && sc.scrollTop === at && !m.body.value && !$('.layer.open');
  if (!waiting) return wentOnLink(to);
  toast(WENT_ON, 'info');
  setFocusBox(to);
  if (where().page === 'chat') return openThread(to);
  await loadGroups();
  redraw('page');
}
function recipientsLine(dk) {
  const { t, m } = dk;
  const editorId = 'dk-to-' + t.id;
  const toSum = h('button', { type: 'button', class: 'to-sum', 'aria-expanded': 'false', 'aria-controls': editorId });
  const editor = h('div', { class: 'collapse' }, h('div', { class: 'collapse-in', id: editorId }, m.picker.el, m.toErr));
  dk.toSum = toSum;
  dk.editor = editor;
  toSum.addEventListener('click', () => setTo(dk, !dk.toOpen));
  editor.firstChild.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dk.toOpen) { e.stopPropagation(); setTo(dk, false); toSum.focus(); } });
}
function setTo(dk, open) {
  const { m, toSum, editor } = dk;
  dk.toOpen = open;
  toSum.setAttribute('aria-expanded', String(open));
  editor.classList.toggle('open', open);
  editor.firstChild.inert = !open;
  if (open) setTimeout(() => m.picker.input.focus({ preventScroll: true }), 30);
}

/* the reply line */
function replyLine(dk) {
  dk.qLabel = h('span', { class: 'q-label' });
  dk.qVerdicts = h('div', { class: 'q-verdicts' });
  dk.quote = h('div', { class: 'quote', hidden: true }, dk.qLabel, dk.qVerdicts,
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Stop replying', onclick: () => dropReply(dk, false) }, icon('x', 's')));
}
function setVerdict(dk, v) {
  const { m, reply } = dk;
  reply.verdict = v;
  if (BARE.test(m.body.value)) { m.body.value = reply.prefill = v ? KEYWORD[v] + ' ' : ''; }
  m.notify(); save(dk);
}
function showReply(dk) {
  const { reply, quote, qLabel, qVerdicts } = dk;
  quote.hidden = false;
  qLabel.textContent = 'Replying to ' + nameOf(reply.sender) + ', m' + reply.id;
  const opts = [{ value: null, label: 'No verdict', tip: 'Reply without saying yes or no' }]
    .concat(VERDICTS.filter((v) => v !== 'choice' || reply.canChoice).map((v) => ({ value: v, label: v, tip: VERDICT_SAYS[v] })));
  qVerdicts.replaceChildren(radioGroup(opts, reply.verdict, (v) => setVerdict(dk, v), 'Verdict'));
}
async function askWho(dk) {
  const r = dk.reply;
  try {
    const res = await api('/api/thread?threadId=' + dk.t.id + '&messageId=' + r.id);
    // An older broker does not say who: the sender it is.
    r.to = res.replyTo || [r.sender];
    if (dk.reply === r) { paint(dk); save(dk); }
  } catch (_) { /* the sender stays */ }
}
function setReply(dk, msg, o = {}) {
  const { m } = dk;
  // Text the owner typed stays; an empty box or an untouched prefilled word takes the new one.
  const untouched = !m.body.value || (!!dk.reply && m.body.value === dk.reply.prefill);
  const text = String(msg.body || '');
  dk.reply = { id: msg.id, sender: msg.sender, waiting: isWaiting(msg),
    canChoice: msg.kind === 'question' || /^\s*CHOICE\b/i.test(text) || /CHOICE\s*</.test(text), verdict: o.verdict || null,
    prefill: untouched ? o.prefill || '' : '', to: null };
  if (untouched) m.body.value = dk.reply.prefill;
  setTo(dk, false); showReply(dk); m.paintMore(); m.notify();
  autogrow(m.body, Math.round(innerHeight * 0.4));
  askWho(dk);
  const c = $('#m-' + msg.id, el.view);
  if (c) c.scrollIntoView({ block: 'nearest' });
  m.body.focus();
  m.body.setSelectionRange(m.body.value.length, m.body.value.length);
}
/** Escape or X: the box writes to the thread again, with the typed text kept. */
function dropReply(dk, toMessage) {
  const { m } = dk;
  const was = dk.reply;
  if (!was) return;
  dk.reply = null; dk.quote.hidden = true;
  if (m.body.value === was.prefill) m.body.value = '';
  m.paintMore(); m.notify(); autogrow(m.body, Math.round(innerHeight * 0.4));
  const b = toMessage && $('#m-' + was.id + ' .msg-acts button', el.view);
  (b || m.body).focus();
}
/** What the rest of the page may ask of the box on screen. */
function handle(dk) {
  const { t, m } = dk;
  // An open recipient list counts as touched: a failed message must not change the names under it.
  return { id: t.id, reply: (msg, o) => setReply(dk, msg, o), paint: () => paint(dk), touched: () => dk.toOpen || occupied(m.save()),
    chosen: () => m.c.chosen || !!dk.reply, restore: (d) => { restore(dk, d); paint(dk); } };
}

export function buildDock(t) {
  const send = sendButton();
  const kept = drafts[t.id] || {};
  const dk = { t, send, reply: kept.reply || null, toOpen: false, tools: null, late: false };
  replyLine(dk);
  dk.waitLine = h('p', { class: 'wait-line', role: 'status', hidden: true, text: 'Send is off until the groups have loaded.' });
  // Why Send is off, only once it has been off for a second.
  if (!state.groupsSeen) setTimeout(() => { dk.late = true; paint(dk); }, 1000);
  const m = composer(dk);
  dk.m = m;
  m.body.classList.add('dock-ta', 'grow');
  recipientsLine(dk);
  for (const n of [m.body, dk.quote]) n.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dk.reply) { e.preventDefault(); e.stopPropagation(); dropReply(dk, true); }
  });

  dk.tools = makeToolbar(m, send, () => paint(dk));
  restore(dk, kept);
  if (dk.reply) askWho(dk);
  setTo(dk, !dk.reply && m.c.to.length === 0);
  paint(dk);
  setDock(handle(dk));
  const node = h('div', { class: 'dock' }, h('div', { class: 'dock-in' },
    h('div', { class: 'dock-surface' },
      dk.quote, h('div', { class: 'dock-to' }, dk.toSum), dk.editor,
      m.archivedLine, m.body, m.tagList, m.tagLine, m.bodyErr, dk.waitLine, dk.tools.el)));
  new ResizeObserver(clearDock).observe(node);
  return node;
}
