/* The message box, in the thread dock and in the New message window, and its drafts. */
import { autogrow, el, h, icon, signedOut } from './dom.js';
import { prefs } from './prefs.js';
import { state } from './state.js';
import { isArchived, isGroupName, nameOf } from './format.js';
import { KEPT, UNSURE, api } from './api.js';
import { clearDock, closeLayer, copyText } from './windows.js';
import { avatar, groupAv } from './people.js';
import { makePicker, nextUid } from './picker.js';
import { isSendKey } from './box-tools.js';

/* a reply is written in the message box at the foot of the thread */
export const KEYWORD = { agree: 'AGREE', disagree: 'DISAGREE', info: 'INFO', choice: 'CHOICE' };
export const BARE = /^\s*(AGREE|DISAGREE|INFO|CHOICE)?\s*$/i;
/* Drafts survive a reload and die with the tab. A thread's is kept under its id. A window's is kept under 'w:...' with
   `for` ('' is New message, else the recipients it was opened for) and `at`; the newest one for a place is shown first. */
export const draftKey = (to) => 'to:' + to.map((x) => (isGroupName(x) ? '@' + x.replace(/^@/, '') : x)).sort().join();
export let drafts = {};
try { drafts = JSON.parse(sessionStorage.getItem('murmur-drafts')) || {}; } catch (_) { /* nothing kept */ }
export function keepDraft(k, d) {
  if (d) drafts[k] = d; else delete drafts[k];
  try { sessionStorage.setItem('murmur-drafts', JSON.stringify(drafts)); } catch (_) { /* private mode */ }
}
/** Signing out drops every draft, and whatever a send still under way would bring back. */
let signOuts = 0;
export function forgetDrafts() {
  signOuts++;
  if (state.dock) state.dock.restore({});
  for (const k of Object.keys(drafts)) keepDraft(k, null);
  el.toasts.querySelectorAll('.sticky').forEach((n) => n.remove());
  closeLayer(el.sheetLayer);
}
/** A failed message whose thread box holds newer text: it stays, across a reload too, until it is dismissed. */
export function unsent(k) {
  if (signedOut()) return;
  const u = drafts[k];
  const n = h('div', { class: 'toast err sticky' }, icon('alert', 's'), h('span', { text: 'Not sent in "' + u.where + '": ' + u.why }),
    h('button', { type: 'button', class: 'text-btn', onclick: () => copyText(u.body, 'the unsent text') }, 'Copy text'),
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Dismiss', onclick: () => { n.remove(); keepDraft(k, null); } }, icon('x', 's')));
  clearDock();
  el.toasts.append(n);
}
export function showKept() {
  el.toasts.querySelectorAll('.sticky').forEach((n) => n.remove());
  Object.keys(drafts).filter((k) => k.startsWith('u:')).forEach(unsent);
}
export function makeComposer(cfg) {
  const id = 'cp' + nextUid();
  // cfg.to() is who it goes to while the owner has not chosen; `chosen` once they did.
  const c = { to: cfg.to().slice(), chosen: false, kind: null, mode: null, newTopic: false };
  const replying = () => (cfg.replying ? cfg.replying() : null);
  const change = () => { if (cfg.onChange) cfg.onChange(); };
  const chips = h('span', { class: 'to-chips' });
  const toErr = h('p', { class: 'err', role: 'alert' });
  const bodyErr = h('p', { class: 'err', role: 'alert' });
  const replErr = h('p', { class: 'err', role: 'alert' });
  const notify = () => { cfg.button.disabled = !valid(); };
  const archivedLine = h('p', { class: 'hint-l archived-l', role: 'status', hidden: true });
  /** Naming an archived session brings it back: say so. */
  const note = (to) => {
    const names = to.filter(isArchived).map(nameOf);
    archivedLine.hidden = !names.length;
    archivedLine.textContent = names.length ? names.join(', ') + (names.length > 1 ? ' are archived. Sending brings them back.' : ' is archived. Sending brings it back.') : '';
  };
  const drawTo = () => {
    note(c.to);
    chips.replaceChildren(...c.to.map((hd) => h('span', { class: 'to-chip' }, isGroupName(hd) ? groupAv() : avatar(hd), nameOf(hd),
      h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(hd), onclick: () => { c.to = c.to.filter((x) => x !== hd); choose(); picker.input.focus(); } }, icon('x', 'xs')))));
    paintTopic();
    notify();
  };
  const choose = () => { c.chosen = true; drawTo(); change(); };
  /** The default moved (groups arrived, somebody joined): only the chips change, never the text or the focus. */
  const follow = () => {
    if (!c.chosen && cfg.to().join() !== c.to.join()) { c.to = cfg.to().slice(); drawTo(); } else notify();
  };
  const picker = makePicker({ chips, exclude: () => c.to, groups: true, onError: (m) => { toErr.textContent = m; },
    onPick: (v) => { if (!c.to.includes(v)) c.to.push(v); toErr.textContent = ''; choose(); },
    onBackspace: () => { if (c.to.length) { c.to.pop(); choose(); } } });
  const body = h('textarea', { id: id + '-body', rows: cfg.rows, 'aria-label': cfg.bodyLabel || 'Message', placeholder: cfg.placeholder || 'Write plainly. Blank lines make paragraphs.' });
  const dflt = () => (c.kind === 'fyi' || c.kind === 'status' ? 'notify' : prefs.mode);
  const effMode = () => c.mode || dflt();
  const refs = h('textarea', { id: id + '-refs', class: 'sm', rows: 2, 'aria-label': 'References', placeholder: 'Paths or message ids, separated by commas or new lines' });
  const repl = h('input', { id: id + '-repl', type: 'text', 'aria-label': 'Replaces decision', placeholder: 'm123', autocomplete: 'off', spellcheck: 'false' });
  const replField = h('div', { class: 'field', hidden: true }, h('label', { for: repl.id, text: 'Replaces decision' }), repl, replErr);
  // A reply takes its delivery and its place from the message it answers.
  function paintMore() {
    replField.hidden = !!replying() || !(c.kind === 'decision' || c.kind === 'pivot');
    change();
  }
  /* Addressing one group continues that group's conversation; "New topic" starts a separate thread. */
  const soloGroup = () => (!cfg.threadId && c.to.length === 1 && isGroupName(c.to[0]) ? c.to[0].replace(/^@/, '') : null);
  const topicHint = h('p', { class: 'hint-l', id: id + '-th' });
  const topicSw = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-checked': 'false', 'aria-label': 'New topic', 'aria-describedby': id + '-th' }, h('i', { class: 'sw-k' }));
  topicSw.addEventListener('click', () => { c.newTopic = !c.newTopic; paintTopic(); change(); });
  const topicField = h('div', { class: 'field topic', hidden: true }, h('div', { class: 'sw-row' }, h('span', { class: 'label', text: 'New topic' }), topicSw), topicHint);
  function paintTopic() {
    const g = soloGroup();
    topicField.hidden = !g;
    if (!g) c.newTopic = false;
    topicSw.setAttribute('aria-checked', String(c.newTopic));
    topicHint.textContent = g ? (c.newTopic ? 'Starts a separate thread for @' + g + '.' : 'Continues the @' + g + ' conversation.') : '';
  }
  function valid() {
    const r = replying();
    const text = body.value.trim();
    if (r) return !!text && !(r.verdict === 'choice' && BARE.test(text));
    if (cfg.pending && !c.chosen && cfg.pending()) return false;
    return c.to.length > 0 && text.length > 0;
  }
  async function send() {
    if (!valid()) return;
    bodyErr.textContent = ''; replErr.textContent = '';
    const r = replying();
    let text = body.value;
    if (r && r.verdict && !new RegExp('^\\s*' + KEYWORD[r.verdict], 'i').test(text)) text = KEYWORD[r.verdict] + ' ' + text;
    const payload = r ? { messageId: r.id, body: text } : { to: c.to.slice(), body: text };
    if (r && r.verdict) payload.verdict = r.verdict;
    if (c.kind) payload.kind = c.kind;
    const refList = refs.value.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);
    if (refList.length) payload.references = refList;
    if (!r) {
      if (soloGroup() && c.newTopic) payload.newThread = true;
      if (cfg.threadId) payload.threadId = cfg.threadId;
      if (c.mode) payload.mode = c.mode;
      if (!replField.hidden && repl.value.trim()) {
        const mm = /^m?(\d+)$/i.exec(repl.value.trim());
        if (!mm) { replErr.textContent = 'Use a message id like m123.'; setTimeout(() => api2.showRefs(), 0); return; } // after the click, which closes popovers
        payload.supersedes = Number(mm[1]);
      }
    }
    // The message leaves the box now; what the owner does next is a new one.
    const epoch = signOuts;
    const job = cfg.take(save());
    let res;
    try { res = await api(r ? '/api/reply' : '/api/send', { method: 'POST', body: payload }); } catch (e) {
      if (epoch === signOuts) job.fail(e.code === 'broker_down' ? KEPT : e.code === 'network' ? UNSURE : e.message);
      return;
    }
    if (epoch === signOuts) await job.done(res, payload, r);
  }
  /** What a draft keeps, and how it comes back. */
  const save = () => ({ body: body.value, kind: c.kind, mode: c.mode, refs: refs.value, repl: repl.value, newTopic: c.newTopic,
    reply: replying(), to: c.chosen ? c.to.slice() : null, error: bodyErr.textContent });
  function load(d) {
    body.value = d.body || ''; body.style.height = ''; refs.value = d.refs || ''; repl.value = d.repl || '';
    c.kind = d.kind || null; c.mode = d.mode || null; c.newTopic = !!d.newTopic;
    c.chosen = !!d.to; c.to = (d.to || cfg.to()).slice();
    bodyErr.textContent = d.error || ''; replErr.textContent = '';
    drawTo(); paintMore();
  }
  body.addEventListener('input', () => { autogrow(body, cfg.dock ? Math.round(innerHeight * 0.4) : 560); bodyErr.textContent = ''; notify(); change(); });
  for (const n of [refs, repl]) n.addEventListener('input', change);
  for (const n of [body, refs, repl]) n.addEventListener('keydown', (e) => { if (isSendKey(e)) { e.preventDefault(); send(); } });
  cfg.button.addEventListener('click', send);
  const api2 = { c, note, archivedLine, picker, toErr, bodyErr, body, topicField, send, valid, notify, follow, save, load, paintMore, refs, repl, replField, effMode, setKind: (v) => { c.kind = v; paintMore(); notify(); }, setMode: (v) => { c.mode = v; paintMore(); }, showRefs: () => {} };
  drawTo(); paintMore();
  return api2;
}
