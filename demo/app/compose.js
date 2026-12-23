/* The New message window. */
import { autogrow, el, h } from './dom.js';
import { onRedraw, state } from './state.js';
import { fmtN, isGroupName, nameOf } from './format.js';
import { closeLayer, closePop, openLayer, toast } from './windows.js';
import { closeNav, mqNarrow } from './nav.js';
import { WENT_ON, leftOut, openThread, wentOnLink } from './jump.js';
import { where } from './links.js';
import { hand } from './handover.js';
import { nextUid } from './picker.js';
import { refreshSoon } from './store.js';
import { makeToolbar, sendButton } from './box-tools.js';
import { failHead } from './api.js';
import { composerPreset } from './group-facts.js';
import { answerNotes } from './tag-box.js';
import { draftKey, drafts, keepDraft, makeComposer } from './box.js';

export function openConversation(name) {
  const g = state.groups.find((x) => x.name === name);
  if (mqNarrow.matches) closeNav();
  if (g && g.threadId) { openThread(g.threadId); return; }
  openComposer({ to: ['@' + name], ctx: '@' + name + ' has no conversation yet. Your first message starts it.' });
}
/* new-message window */
// Nobody is gone before the groups and the people are known.
const gone = (x) => (isGroupName(x) ? state.groupsSeen && !state.groups.some((g) => '@' + g.name === x)
  : state.peers.length > 0 && !state.peers.some((p) => p.handle === x));
let opened = null; // the window that was opened last
/* The window's parts share one object, win: what was opened (o), its draft's place and owner, the box and its tools. */
const shown = (win) => el.sheetBody.contains(win.send) && el.sheetLayer.classList.contains('open');
const lock = (on) => { for (const n of el.sheetBody.children) n.inert = on; };
const dirty = ({ m, o }) => !!(m.body.value || m.refs.value || m.c.kind || m.c.mode || m.c.topic) || m.c.to.join() !== (o.to || []).join();
function changed(win) {
  if (!win.tools) return;
  win.tools.paint();
  if (win.sending) return;
  const { m } = win;
  // Once the recipients change, the draft is New message's.
  if (win.owner && draftKey(m.c.to) !== win.owner) win.owner = '';
  keepDraft(win.slot, dirty(win) ? Object.assign(m.save(), { to: m.c.to.slice(), for: win.owner, at: Date.now() }) : null);
}
// Back from the page cache: the window on screen takes what is kept for it by now, and with nothing kept it closes.
onRedraw('drafts', () => {
  const win = opened;
  if (!win || !shown(win) || win.sending) return;
  const kept = drafts[win.slot];
  if (kept) { win.owner = kept.for; win.m.load(kept); win.tools.paint(); return; }
  if (!dirty(win)) return;
  win.tools = null; // nothing of the old text is written back
  closeLayer(el.sheetLayer);
});
function sent(win, res, payload) {
  const stays = !shown(win);
  const said = [['Sent to ' + (res.everyone ? 'everyone' : fmtN((res.deliveries && res.deliveries.length) || payload.to.length))], [leftOut(res), 'info'],
    ...answerNotes(res).map((note) => [note, 'info']),
    [!stays && res.continues ? WENT_ON : '', 'info']].filter(([msg]) => msg);
  refreshSoon();
  // Outside Chat the thread is another document: the notices go along and are said there.
  if (!stays && where().page !== 'chat') hand({ notices: said }); else said.forEach(([msg, kind]) => toast(msg, kind));
  if (stays) { if (res.continues) wentOnLink(res.threadId); return; }
  win.tools = null;
  closeLayer(el.sheetLayer);
  openThread(res.threadId);
}
/** The message leaves the window: what comes of it, sent or not. */
function take(win, d) {
  const { m, slot } = win;
  const at = Date.now();
  const to = m.c.to.slice();
  const had = document.activeElement; // inert drops it
  win.sending = true;
  keepDraft(slot, null);
  closePop(false);
  lock(true);
  win.send.disabled = true;
  return {
    done: (res, payload) => sent(win, res, payload),
    fail: (why) => {
      if (shown(win)) {
        win.sending = false;
        lock(false); m.bodyErr.textContent = why; m.notify(); changed(win);
        if (document.activeElement === document.body) (el.sheetBody.contains(had) ? had : m.body).focus();
        return;
      }
      // The owner has moved on: nothing on screen changes, New message holds it.
      keepDraft(slot, Object.assign(d, { to, for: '', at, error: why }));
      toast(failHead(why) + (to.length ? ' to ' + to.map(nameOf).join(', ') : '') + ', kept under New message: ' + why, 'err');
    },
  };
}
export function openComposer(o = {}) {
  const forKey = o.to ? draftKey(o.to) : '';
  // New message also takes over a draft whose recipient is no longer there to be asked for.
  const mine = Object.keys(drafts).filter((k) => k.startsWith('w:') && (drafts[k].for === forKey || (!forKey && drafts[k].for.slice(3).split(',').some(gone))))
    .sort((a, b) => drafts[b].at - drafts[a].at);
  const slot = mine[0] || 'w:' + Date.now() + '.' + nextUid();
  const kept = drafts[slot] || {};
  const win = { o, slot, owner: kept.for || forKey, send: sendButton(), tools: null, sending: false, m: null };
  const m = makeComposer({
    to: () => o.to || [], rows: 5, button: win.send, onChange: () => changed(win), placeholder: 'Start with the headline. Blank lines make paragraphs.',
    take: (d) => take(win, d),
  });
  win.m = m;
  opened = win;
  m.picker.input.placeholder = 'People or groups';
  m.body.classList.add('cm-ta');
  // Who asks for a new thread, or for the conversation, decides over what a draft kept.
  m.load(Object.assign({}, kept, { to: kept.to || o.to }, composerPreset(o.newThread)));
  win.tools = makeToolbar(m, win.send, () => changed(win));
  win.tools.paint();
  el.sheetBody.replaceChildren(...[
    o.ctx ? h('p', { class: 'sheet-ctx', text: o.ctx }) : null,
    h('div', { class: 'cm-to' }, h('label', { class: 'to-lbl', for: m.picker.input.id, text: 'To' }), m.picker.el),
    m.toErr, m.archivedLine, m.topicField, m.body, m.tagList, m.tagLine, m.bodyErr, win.tools.el].filter(Boolean));
  for (const n of el.sheetBody.children) n.inert = false;
  const named = o.newThread && !m.topicField.hidden && !m.topicIn.parentElement.hidden;
  openLayer(el.sheetLayer, named ? m.topicIn : m.c.to.length ? m.body : m.picker.input);
  if (m.body.value) autogrow(m.body, 560);
}
