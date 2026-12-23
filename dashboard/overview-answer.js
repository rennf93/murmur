/* The answer box of Overview: the question in full over the message box of the thread, in its reply state. */
import { autogrow, h, icon, radioGroup, reduced } from './dom.js';
import { VERDICTS, nameOf } from './format.js';
import { api } from './api.js';
import { thread } from './links.js';
import { toast } from './windows.js';
import { markDone, refreshSoon } from './store.js';
import { bodyBlock } from './body.js';
import { makeToolbar, sendButton } from './box-tools.js';
import { BARE, KEYWORD, drafts, keepDraft, makeComposer } from './box.js';

/* One box at a time. Its parts share one object, an, made in makeAnswer: an.item is the inbox message. The draft is the
   thread's own, so what is begun here is in Chat too. */
const touched = (an) => !!an.m.body.value && an.m.body.value !== an.reply.prefill;
export const answerTouched = touched;
export function keepAnswer(an) {
  const d = an.m.save();
  keepDraft(an.item.threadId, touched(an) || d.refs ? d : null);
}
function paintWho(an) {
  const to = (an.reply.to || [an.reply.sender]).map(nameOf).join(', ');
  an.label.textContent = 'Replying to ' + to + ', m' + an.reply.id;
}
function paintVerdicts(an) {
  const offered = VERDICTS.filter((v) => v !== 'choice' || an.reply.canChoice);
  const opts = [{ value: null, label: 'No verdict' }].concat(offered.map((v) => ({ value: v, label: v })));
  an.verdicts.replaceChildren(radioGroup(opts, an.reply.verdict, (v) => setVerdict(an, v), 'Verdict'));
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
/** The whole question, and who a reply to it reaches. */
async function loadQuestion(an) {
  const { item } = an;
  try {
    const res = await api('/api/thread?threadId=' + item.threadId + '&messageId=' + item.id + '&full=1');
    const msg = res.messages.find((x) => x.id === item.id);
    if (!msg) return;
    const text = String(msg.body || '');
    // The row says the subject already.
    const [first, ...rest] = text.split('\n');
    const more = first.trim() === item.firstLine.trim() ? rest.join('\n').trim() : text;
    an.question.replaceChildren(...(more ? [bodyBlock(more)] : []));
    an.question.hidden = !more;
    an.reply.to = res.replyTo || null;
    an.reply.canChoice = an.reply.canChoice || /^\s*CHOICE\b/i.test(text) || /CHOICE\s*</.test(text);
    paintWho(an);
    paintVerdicts(an);
  } catch (e) { an.question.replaceChildren(h('p', { class: 'muted', text: e.message })); }
}
const takes = (an) => (d) => {
  const sent = an.reply;
  an.sending = true;
  an.m.load({});
  return {
    done: async () => {
      try { await markDone([sent.id], { quiet: true, lenient: true }); } catch (e) { toast('Replied, but could not mark done: ' + e.message, 'err'); }
      keepDraft(an.item.threadId, null);
      refreshSoon();
      an.sent();
    },
    fail: (why) => {
      an.sending = false;
      const back = Object.assign(d, { error: why });
      keepDraft(an.item.threadId, back);
      if (an.node.isConnected) an.m.load(back); else toast('Not sent: ' + why, 'err');
    },
  };
};
function composer(an) {
  const { item } = an;
  return makeComposer({
    dock: true, button: an.send, threadId: item.threadId, rows: 2, bodyLabel: 'Your answer to ' + nameOf(item.sender),
    placeholder: 'Answer ' + nameOf(item.sender),
    to: () => [item.sender],
    replying: () => an.reply,
    onChange: () => { if (an.tools) { an.tools.paint(); an.tools.modeBtn.hidden = true; keepAnswer(an); } },
    take: takes(an),
  });
}
function quick(an) {
  if (an.item.kind !== 'action') return null;
  const chip = (label, ic, v) => h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': v, onclick: () => setVerdict(an, v) },
    icon(ic, 's'), label);
  return h('div', { class: 'ans-quick' }, chip('Approve', 'check', 'agree'), chip('Reject', 'x', 'disagree'));
}
/** sent: called once the reply is out; close: Escape. */
export function makeAnswer(item, sent, close) {
  const kept = drafts[item.threadId] || {};
  const reply = { id: item.id, sender: item.sender, waiting: true, canChoice: item.kind === 'question', verdict: null, prefill: '', to: null };
  if (kept.reply && kept.reply.id === item.id) Object.assign(reply, kept.reply);
  const an = { item, reply, sent, sending: false, tools: null, send: sendButton(), question: h('div', { class: 'ans-q' }),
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
      m.archivedLine, m.body, m.bodyErr, an.tools.el),
    h('div', { class: 'ans-foot' }, quick(an), h('a', { class: 'lk', href: thread(item.threadId, item.id), text: 'Open thread' })));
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
export const answeredElsewhere = (an) => { an.gone.hidden = false; an.gone.textContent = 'This was answered in another window.'; };
