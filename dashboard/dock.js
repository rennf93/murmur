/* The message box docked at the foot of a thread, and replying in it. */
import { $, autogrow, el, h, icon, radioGroup } from './dom.js';
import { state } from './state.js';
import { VERDICTS, fmtN, isArchived, isGroupName, nameOf, subjectParts } from './format.js';
import { api } from './api.js';
import { clearDock, openedPop, toast } from './windows.js';
import { chatPage, page, refreshPage } from './nav.js';
import { WENT_ON, leftOutNotice, openThread, viewShown, wentOnLink } from './jump.js';
import { avatar, groupAv } from './people.js';
import { nextUid } from './picker.js';
import { groupOfThread, isWaiting, loadGroups, markDone, noteMessage, refreshSoon, threadParticipants, threadSubject } from './store.js';
import { makeToolbar, sendButton } from './box-tools.js';
import { BARE, KEYWORD, drafts, keepDraft, makeComposer, unsent } from './box.js';
import { paintHead } from './thread-head.js';
import { refreshDeliveries, renderCards, syncThread } from './cards.js';

/* docked message box at the foot of the thread view: one surface, recipients on a quiet line above the text,
   a toolbar of popover menus below it. A reply uses the same box, with a line that says what it answers. */
export function buildDock(t) {
  const send = sendButton();
  const kept = drafts[t.id] || {};
  let reply = kept.reply || null;
  let toOpen = false;
  let tools = null;
  const qLabel = h('span', { class: 'q-label' });
  const qVerdicts = h('div', { class: 'q-verdicts' });
  const quote = h('div', { class: 'quote', hidden: true }, qLabel, qVerdicts,
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Stop replying', onclick: () => dropReply(false) }, icon('x', 's')));
  const msgOf = () => t.messages.find((x) => x.id === reply.id);
  const waiting = () => { const msg = msgOf(); return msg ? isWaiting(msg) : reply.waiting; };
  const occupied = (d) => !!(d && (d.body || d.refs || d.kind || d.mode || d.reply || d.to));
  const waitLine = h('p', { class: 'wait-line', role: 'status', hidden: true, text: 'Send is off until the groups have loaded.' });
  const save = () => { const d = m.save(); keepDraft(t.id, occupied(d) ? d : null); };
  // A continued thread's box stays addressed to the group that went on.
  const boxGroup = () => groupOfThread(t.chainEnd || t.id);
  // Why Send is off, only once it has been off for a second.
  let late = false;
  if (!state.groupsSeen) setTimeout(() => { late = true; paint(); }, 1000);
  const paint = () => {
    if (!tools) return;
    m.follow();
    waitLine.hidden = !late || !!(reply || m.c.chosen || state.groupsSeen);
    const g = boxGroup();
    m.body.placeholder = g ? 'Message @' + g.name : 'Reply in this thread';
    tools.paint();
    tools.modeBtn.hidden = !!reply;
    const label = reply ? (waiting() ? 'Send and mark done' : 'Send reply') : 'Send';
    send.lastChild.textContent = label;
    const to = reply ? reply.to || [reply.sender] : m.c.to;
    m.note(to);
    const names = to.map(nameOf);
    const gone = to.length || m.c.chosen ? [] : threadParticipants(t).filter(isArchived).map(nameOf);
    const none = reply ? 'Nobody is waiting for it. It stays in the thread.' : gone.length ? gone.join(', ') + (gone.length > 1 ? ' are' : ' is') + ' archived. Add a recipient.' : 'Add recipients';
    toSum.disabled = !!reply;
    toSum.replaceChildren(...[h('span', { class: 'to-lbl', text: 'To' }),
      to.length ? h('span', { class: 'stack' }, to.slice(0, 3).map((x) => (isGroupName(x) ? groupAv('s') : avatar(x)))) : null,
      h('span', { class: 'to-names' + (to.length ? '' : ' muted'), title: names.join(', ') || null, text: !to.length ? none : reply ? names.join(', ') : names.slice(0, 3).join(', ') + (names.length > 3 ? ' +' + (names.length - 3) : '') }),
      reply ? null : icon('down', 'xs'), reply ? null : h('span', { class: 'sr-only', text: ', edit recipients' })].filter(Boolean));
    if (reply ? toOpen : !to.length && !toOpen && m.c.chosen) setTo(!reply);
  };
  const changed = () => { if (tools) { paint(); save(); } };
  const m = makeComposer({
    dock: true, button: send, threadId: t.id, rows: 1, bodyLabel: 'Reply in this thread',
    to: () => { const g = boxGroup(); return g ? ['@' + g.name] : threadParticipants(t).filter((x) => x !== state.owner && !isArchived(x)); },
    // A thread may be a group's conversation: nothing goes to single participants before the groups are known.
    pending: () => !state.groupsSeen || !!(t.continuedBy && !t.chainEnd),
    replying: () => reply,
    onChange: () => changed(),
    take: (d) => {
      restore({});
      const at = $('.tv-scroll', el.view).scrollTop;
      return { done: (res, payload, r) => done(res, payload, r, at), fail: (why) => giveBack(d, why) };
    },
  });
  /** Puts a draft in the box, reply line and all. */
  function restore(d) {
    reply = d.reply || null;
    if (reply) showReply(); else quote.hidden = true;
    m.load(d);
    if (m.body.value) requestAnimationFrame(() => autogrow(m.body, Math.round(innerHeight * 0.4)));
  }
  /** A failed send goes back to this thread's box, wherever the owner is, unless something newer is there. */
  function giveBack(d, why) {
    const box = state.dock && state.dock.id === t.id ? state.dock : null;
    if (box ? box.touched() : occupied(drafts[t.id])) {
      const k = 'u:' + Date.now() + '.' + nextUid();
      keepDraft(k, { body: d.body, why, where: subjectParts(t.name, threadSubject(t)).text || 't' + t.id });
      unsent(k);
      return;
    }
    const back = Object.assign(d, { error: why });
    keepDraft(t.id, back);
    if (box) box.restore(back);
    if (!box || !viewShown()) toast('Not sent: ' + why, 'err');
  }
  async function done(res, payload, r, at) {
    const msg = r && t.messages.find((x) => x.id === r.id);
    const owed = !!r && (msg ? isWaiting(msg) : r.waiting);
    if (!r) toast('Sent to ' + fmtN((res.deliveries && res.deliveries.length) || payload.to.length));
    else if (!owed) toast('Reply sent');
    else try { await markDone([r.id], { quiet: true, lenient: true }); toast('Replied and marked done'); } catch (e) { toast('Replied, but could not mark done: ' + e.message, 'err'); }
    leftOutNotice(res);
    refreshSoon();
    // A reply stays with its question, so only a send of its own can have landed elsewhere.
    if (!r && res.continues && res.threadId !== t.id) return wentOn(res.threadId, at);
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
      Object.assign(now, { messages, latestSeq: data.latestSeq, omitted: data.omitted || 0, mode: 'latest', topSeq: messages.length ? messages[0].seq : 0, hasEarlier: (data.omitted || 0) > 0 });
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
  async function wentOn(to, at) {
    if (viewShown() && state.sel === to) return toast(WENT_ON, 'info'); // the stream showed it before the answer
    const sc = $('.tv-scroll', el.view);
    const waiting = viewShown() && state.thread === t && state.sel === t.id && sc && sc.scrollTop === at && !m.body.value && !$('.layer.open');
    if (!waiting) return wentOnLink(to);
    toast(WENT_ON, 'info');
    state.focusBox = to;
    if (page === chatPage) return openThread(to);
    await loadGroups();
    refreshPage();
  }
  m.body.classList.add('dock-ta', 'grow');

  const editorId = 'dk-to-' + t.id;
  const toSum = h('button', { type: 'button', class: 'to-sum', 'aria-expanded': 'false', 'aria-controls': editorId });
  const editor = h('div', { class: 'collapse' }, h('div', { class: 'collapse-in', id: editorId }, m.picker.el, m.toErr));
  const setTo = (open) => {
    toOpen = open;
    toSum.setAttribute('aria-expanded', String(open));
    editor.classList.toggle('open', open);
    editor.firstChild.inert = !open;
    if (open) setTimeout(() => m.picker.input.focus({ preventScroll: true }), 30);
  };
  toSum.addEventListener('click', () => setTo(!toOpen));
  editor.firstChild.addEventListener('keydown', (e) => { if (e.key === 'Escape' && toOpen) { e.stopPropagation(); setTo(false); toSum.focus(); } });

  /* the reply line */
  function setVerdict(v) {
    reply.verdict = v;
    if (BARE.test(m.body.value)) { m.body.value = reply.prefill = v ? KEYWORD[v] + ' ' : ''; }
    m.notify(); save();
  }
  function showReply() {
    quote.hidden = false;
    qLabel.textContent = 'Replying to ' + nameOf(reply.sender) + ', m' + reply.id;
    const opts = [{ value: null, label: 'No verdict' }].concat(VERDICTS.filter((v) => v !== 'choice' || reply.canChoice).map((v) => ({ value: v, label: v })));
    qVerdicts.replaceChildren(radioGroup(opts, reply.verdict, setVerdict, 'Verdict'));
  }
  async function askWho() {
    const r = reply;
    try {
      const res = await api('/api/thread?threadId=' + t.id + '&messageId=' + r.id);
      // An older broker does not say who: the sender it is.
      r.to = res.replyTo || [r.sender];
      if (reply === r) { paint(); save(); }
    } catch (_) { /* the sender stays */ }
  }
  function setReply(msg, o = {}) {
    // Text the owner typed stays; an empty box or an untouched prefilled word takes the new one.
    const untouched = !m.body.value || (!!reply && m.body.value === reply.prefill);
    const text = String(msg.body || '');
    reply = { id: msg.id, sender: msg.sender, waiting: isWaiting(msg), canChoice: msg.kind === 'question' || /^\s*CHOICE\b/i.test(text) || /CHOICE\s*</.test(text), verdict: o.verdict || null, prefill: untouched ? o.prefill || '' : '', to: null };
    if (untouched) m.body.value = reply.prefill;
    setTo(false); showReply(); m.paintMore(); m.notify();
    autogrow(m.body, Math.round(innerHeight * 0.4));
    askWho();
    const c = $('#m-' + msg.id, el.view);
    if (c) c.scrollIntoView({ block: 'nearest' });
    m.body.focus();
    m.body.setSelectionRange(m.body.value.length, m.body.value.length);
  }
  /** Escape or X: the box writes to the thread again, with the typed text kept. */
  function dropReply(toMessage) {
    const was = reply;
    if (!was) return;
    reply = null; quote.hidden = true;
    if (m.body.value === was.prefill) m.body.value = '';
    m.paintMore(); m.notify(); autogrow(m.body, Math.round(innerHeight * 0.4));
    const b = toMessage && $('#m-' + was.id + ' .msg-acts button', el.view);
    (b || m.body).focus();
  }
  for (const n of [m.body, quote]) n.addEventListener('keydown', (e) => { if (e.key === 'Escape' && reply) { e.preventDefault(); e.stopPropagation(); dropReply(true); } });

  tools = makeToolbar(m, send, paint);
  restore(kept);
  if (reply) askWho();
  setTo(!reply && m.c.to.length === 0);
  paint();
  // An open recipient list counts as touched: a failed message must not change the names under it.
  state.dock = { id: t.id, reply: setReply, paint, touched: () => toOpen || occupied(m.save()), chosen: () => m.c.chosen || !!reply, restore: (d) => { restore(d); paint(); } };
  const node = h('div', { class: 'dock' }, h('div', { class: 'dock-in' },
    h('div', { class: 'dock-surface' },
      quote, h('div', { class: 'dock-to' }, toSum), editor,
      m.archivedLine, m.body, m.bodyErr, waitLine, tools.el)));
  new ResizeObserver(clearDock).observe(node);
  return node;
}
