/* The answer box of Overview: the question in full over the message box of the thread, in its reply state. */
import { autogrow, h, icon, radioGroup, reduced } from './dom.js';
import { nameOf } from './format.js';
import { UNSURE, api } from './api.js';
import { state } from './state.js';
import { thread } from './links.js';
import { toast } from './windows.js';
import { loadInbox, markDone, refreshSoon } from './store.js';
import { bodyBlock } from './body.js';
import { filesSaid } from './fold.js';
import { fileRow } from './attached.js';
import { makeToolbar, sendButton } from './box-tools.js';
import { BARE, KEYWORD, drafts, keepDraft, makeComposer, unsent, verdictChoices, withAnswer } from './box.js';
import { nextUid } from './picker.js';

/* One box at a time. Its parts share one object, an, made in makeAnswer: an.item is the inbox message. The draft is the
   thread's own, so what is begun here is in Chat too. */
const touched = (an) => an.m.attach.count() > 0 || (!!an.m.body.value && an.m.body.value !== an.reply.prefill);
export const answerTouched = touched;
export function keepAnswer(an) {
  const d = an.m.save();
  keepDraft(an.key, touched(an) || d.refs ? d : null);
}
function paintWho(an) {
  const to = (an.reply.to || [an.reply.sender]).map(nameOf).join(', ');
  an.label.textContent = 'Replying to ' + to + ', m' + an.reply.id;
}
function paintVerdicts(an) {
  an.verdicts.replaceChildren(radioGroup(verdictChoices(an.reply.canChoice), an.reply.verdict, (v) => setVerdict(an, v), 'Verdict'));
}
function setVerdict(an, v) {
  const { m, reply } = an;
  reply.verdict = v;
  if (BARE.test(m.body.value)) { m.body.value = reply.prefill = v ? KEYWORD[v] + ' ' : ''; }
  paintVerdicts(an);
  m.notify();
  keepAnswer(an);
  m.body.focus();
}
/** Begins with an answer that was pressed; what the owner had typed stays. */
export function startWith(an, answer) {
  const { m, reply } = an;
  reply.verdict = answer.verdict;
  reply.canChoice ||= answer.verdict === 'choice';
  m.body.value = withAnswer(m.body.value, reply.prefill, answer.prefill);
  reply.prefill = answer.prefill;
  paintVerdicts(an);
  m.notify();
}
/** The whole question, and who a reply to it reaches. */
export async function loadQuestion(an) {
  const { item } = an;
  try {
    const res = await api('/api/thread?threadId=' + item.threadId + '&messageId=' + item.id + '&full=1');
    const msg = res.messages.find((x) => x.id === item.id);
    if (!msg) return;
    const text = String(msg.body || '');
    // The row says the subject already.
    const [first, ...rest] = text.split('\n');
    const more = first.trim() === item.firstLine.trim() ? rest.join('\n').trim() : text;
    // What the question took in is done, so it has no row here: this is the way to it.
    // Its files are counted on the link; where it cannot be read, the link stands without them.
    const held = msg.joins ? (await api('/api/thread?threadId=' + item.threadId + '&messageId=' + msg.joins).catch(() => null))
      ?.messages.find((x) => x.id === msg.joins) : null;
    const before = msg.joins ? h('p', null, h('a', { class: 'lk', href: thread(item.threadId, msg.joins), tip: 'Read what was sent just before this question',
      text: 'Sent just before' + filesSaid(held) })) : null;
    an.question.replaceChildren(...(before ? [before] : []), ...(more ? [bodyBlock(more)] : []), ...(msg.files ? [fileRow(msg.files)] : []));
    an.question.hidden = !before && !more && !msg.files;
    an.reply.to = res.replyTo || null;
    an.reply.canChoice = an.reply.canChoice || /^\s*CHOICE\b/i.test(text) || /CHOICE\s*</.test(text);
    paintWho(an);
    paintVerdicts(an);
  } catch (e) { an.question.replaceChildren(h('p', { class: 'muted', text: e.message })); }
}
/** A message of its own that stays until it is dismissed, as Chat does for a send whose box has moved on. */
function putAside(an, { body, files }, why) {
  const k = 'u:' + Date.now() + '.' + nextUid();
  keepDraft(k, { body, why, where: an.item.firstLine, files: files.map((x) => x.name) });
  unsent(k);
}
/** The answer is out. What was typed since stays: in the thread's draft, unless that one is another question's. */
function keepNewer(an) {
  if (!touched(an)) { keepDraft(an.key, null); return; }
  const d = an.m.save();
  if (an.key !== an.item.threadId) { putAside(an, d, 'typed after you sent'); keepDraft(an.key, null); return; }
  keepDraft(an.key, Object.assign(d, { reply: null }));
  toast('What you typed after sending is kept in the thread.');
}
const takes = (an) => (d) => {
  const sent = an.reply;
  an.sending = true;
  an.m.load({});
  return {
    done: async () => {
      try { await markDone([sent.id], { quiet: true, lenient: true }); } catch (e) { toast('Replied, but could not mark done: ' + e.message, 'err'); }
      keepNewer(an);
      refreshSoon();
      an.sent();
    },
    fail: (why) => {
      an.sending = false;
      an.unsure = why === UNSURE;
      // The inbox says whether it arrived: a row that leaves then says so.
      if (an.unsure) refreshSoon();
      if (touched(an)) { putAside(an, d, why); return; }
      const back = Object.assign(d, { error: why });
      keepDraft(an.key, back);
      if (an.node.isConnected) an.m.load(back); else toast('Not sent: ' + why, 'err');
    },
  };
};
/** Whether the question has left the inbox, as it does once it is answered. */
async function arrived(item) {
  try { await loadInbox(); } catch (_) { return false; }
  return !state.inbox.threads.some((t) => t.messages.some((m) => m.id === item.id));
}
function composer(an) {
  const { item } = an;
  return makeComposer({
    dock: true, button: an.send, threadId: item.threadId, rows: 2, bodyLabel: 'Your answer to ' + nameOf(item.sender),
    placeholder: 'Answer ' + nameOf(item.sender),
    to: () => [item.sender],
    replying: () => an.reply,
    onChange: () => { if (an.tools) { an.tools.paint(); an.tools.modeBtn.hidden = true; keepAnswer(an); } },
    take: takes(an),
    arrived: () => arrived(item),
  });
}
function quick(an) {
  if (an.item.kind !== 'action') return null;
  const chip = (label, ic, v) => h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': v,
    tip: 'Reply ' + v.toUpperCase() + ' when you send', onclick: () => setVerdict(an, v) },
    icon(ic, 's'), label);
  return h('div', { class: 'ans-quick' }, chip('Approve', 'check', 'agree'), chip('Reject', 'x', 'disagree'));
}
/** sent: called once the reply is out; close: Escape. */
export function makeAnswer(item, sent, close) {
  // A thread has one draft. One begun for another question stays as it is, and this box keeps its own beside it.
  const other = drafts[item.threadId]?.reply;
  const key = other && other.id !== item.id ? item.threadId + '/' + item.id : item.threadId;
  const kept = drafts[key] || {};
  const reply = { id: item.id, sender: item.sender, waiting: true, canChoice: item.kind === 'question', verdict: null, prefill: '', to: null };
  if (kept.reply && kept.reply.id === item.id) Object.assign(reply, kept.reply);
  const an = { item, key, reply, sent, sending: false, unsure: false, tools: null, send: sendButton(), question: h('div', { class: 'ans-q' }),
    label: h('span', { class: 'q-label' }), verdicts: h('div', { class: 'q-verdicts' }), gone: h('p', { class: 'note-l', role: 'status', hidden: true }) };
  const m = composer(an);
  an.m = m;
  m.load(Object.assign({}, kept, { error: kept.error || '' }));
  m.body.classList.add('dock-ta', 'grow');
  an.tools = makeToolbar(m, an.send, () => an.tools.paint());
  an.tools.paint();
  an.tools.modeBtn.hidden = true;
  an.send.lastChild.textContent = 'Send and mark done';
  an.node = h('div', { class: 'ans', onkeydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } } },
    an.question, an.gone, h('div', { class: 'dock-surface' }, h('div', { class: 'quote' }, an.label, an.verdicts),
      m.archivedLine, m.body, m.tagList, m.tagLine, m.bodyErr, m.attach.node, an.tools.el),
    h('div', { class: 'ans-foot' }, quick(an), h('a', { class: 'lk', href: thread(item.threadId, item.id), tip: 'Read the whole thread',
      text: 'Open thread' })));
  paintWho(an);
  paintVerdicts(an);
  loadQuestion(an);
  return an;
}
export function focusAnswer(an) {
  an.m.body.focus({ preventScroll: true });
  autogrow(an.m.body, Math.round(innerHeight * 0.4));
  an.node.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
}
export const answeredElsewhere = (an) => {
  an.gone.hidden = false;
  an.gone.textContent = an.unsure ? 'Your answer may have arrived.' : 'This no longer waits for you.';
};
