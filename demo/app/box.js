/* The message box, in the thread dock and in the New message window, and its drafts. */
import { autogrow, el, h, icon, px, signedOut } from './dom.js';
import { prefs } from './prefs.js';
import { redraw, state } from './state.js';
import { VERDICTS, VERDICT_SAYS, isArchived, isGroupName, nameOf } from './format.js';
import { KEPT, UNSURE, api, failHead } from './api.js';
import { clearDock, closeLayer, confirmDialog, copyText, toast } from './windows.js';
import { markDone, refreshSoon } from './store.js';
import { avatar, groupAv } from './people.js';
import { makePicker, nextUid } from './picker.js';
import { isSendKey } from './box-tools.js';
import { makeTags } from './tag-box.js';
import { forgetAttached, makeTray } from './attach.js';

/* a reply is written in the message box at the foot of the thread */
export const KEYWORD = { agree: 'AGREE', disagree: 'DISAGREE', info: 'INFO', choice: 'CHOICE' };
export const BARE = /^\s*(AGREE|DISAGREE|INFO|CHOICE)?\s*$/i;
/** The verdicts a reply can take. */
export const verdictChoices = (canChoice) => [{ value: null, label: 'No verdict', tip: 'Reply without saying yes or no' }]
  .concat(VERDICTS.filter((v) => v !== 'choice' || canChoice).map((v) => ({ value: v, label: v, tip: VERDICT_SAYS[v] })));
/** The box with a picked answer: it goes before what the owner had begun, in place of `was`, the one picked before. */
export function withAnswer(text, was, add) {
  const own = BARE.test(text) ? '' : was && text.startsWith(was) ? text.slice(was.length) : text;
  return own.startsWith(add) ? own : add + own;
}
/* Drafts survive a reload and die with the tab. A thread's is kept under its id. A window's is kept under 'w:...' with
   `for` ('' is New message, else the recipients it was opened for) and `at`; the newest one for a place is shown first. */
export const draftKey = (to) => 'to:' + to.map((x) => (isGroupName(x) ? '@' + x.replace(/^@/, '') : x)).sort().join();
export let drafts = {};
function readDrafts() {
  try { drafts = JSON.parse(sessionStorage.getItem('murmur-drafts')) || {}; } catch (_) { /* nothing kept */ }
}
readDrafts();
export function keepDraft(k, d) {
  if (d) drafts[k] = d; else delete drafts[k];
  try { sessionStorage.setItem('murmur-drafts', JSON.stringify(drafts)); } catch (_) { /* private mode */ }
}
/** Signing out drops every draft, and whatever a send still under way would bring back. */
let signOuts = 0;
// Which sign-out of this tab this document has seen.
const lastOut = () => { try { return sessionStorage.getItem('murmur-out'); } catch (_) { return null; } };
let seenOut = lastOut();
export function forgetDrafts() {
  signOuts++;
  try { sessionStorage.setItem('murmur-out', String(Date.now())); } catch (_) { /* private mode */ }
  seenOut = lastOut();
  if (state.dock) state.dock.restore({});
  for (const k of Object.keys(drafts)) keepDraft(k, null);
  forgetAttached();
  el.toasts.querySelectorAll('.sticky').forEach((n) => n.remove());
  closeLayer(el.sheetLayer);
}
/** Back from the browser's page cache: other pages of this tab have written since, or dropped everything with a sign-out. */
export function draftsBack() {
  readDrafts();
  // The box shows what is kept; writing it back from memory would undo the pages in between.
  if (state.dock) state.dock.restore(drafts[state.dock.id] || {});
  redraw('drafts');
  if (lastOut() === seenOut) return;
  seenOut = lastOut();
  signOuts++;
  forgetAttached();
  el.toasts.querySelectorAll('.sticky').forEach((n) => n.remove());
  closeLayer(el.sheetLayer);
}
/** A failed message whose thread box holds newer text: it stays, across a reload too, until it is dismissed. */
export function unsent(k) {
  if (signedOut()) return;
  const u = drafts[k];
  const again = u.files?.length ? ' Attach again: ' + u.files.join(', ') : '';
  const n = h('div', { class: 'toast err sticky' }, icon('alert', 's'), h('span', { text: failHead(u.why) + ' in "' + u.where + '": ' + u.why + again }),
    h('button', { type: 'button', class: 'text-btn', tip: 'Copy what you typed', onclick: () => copyText(u.body, 'the unsent text') }, 'Copy text'),
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Dismiss', onclick: () => { n.remove(); keepDraft(k, null); } }, icon('x', 's')));
  clearDock();
  el.toasts.append(n);
}
export function showKept() {
  el.toasts.querySelectorAll('.sticky').forEach((n) => n.remove());
  Object.keys(drafts).filter((k) => k.startsWith('u:')).forEach(unsent);
}
/* A message on its way is kept as 's:...' until its answer is in: a page that is left cannot hear it, so the next one asks
   again. The broker refuses an identical message for 60 s, so a repeat in time is sent once. */
const RESEND_MS = 45000;
const KEEPALIVE_MAX = 65536; // the browser's limit for requests that outlive their page
const LEAVING_MS = 1000;
const sending = new Set(); // the keys this document is waiting for
let flying = 0;
let holding = 0;
const askToStay = (e) => { e.preventDefault(); e.returnValue = ''; };
async function post(k, s) {
  const size = new Blob([JSON.stringify(s.payload)]).size;
  const keepalive = flying + size <= KEEPALIVE_MAX;
  sending.add(k);
  keepDraft(k, s);
  if (keepalive) flying += size; else if (!holding++) window.addEventListener('beforeunload', askToStay);
  try {
    const res = await api(s.path, { method: 'POST', body: s.payload, keepalive });
    keepDraft(k, null);
    return res;
  } catch (e) {
    // Without the page cache a page that is left has its requests fail under it. It is gone before this moment is over,
    // and the record stays for the next one.
    if (e.code === 'network') await new Promise((done) => setTimeout(done, LEAVING_MS));
    keepDraft(k, null);
    throw e;
  } finally {
    if (keepalive) flying -= size; else if (!--holding) window.removeEventListener('beforeunload', askToStay);
  }
}
const NO_ANSWER = ['network', 'broker_closed'];
const whyNot = (e) => (e.code === 'broker_down' ? KEPT : NO_ANSWER.includes(e.code) ? UNSURE : e.message);
function keepUnsent(k, s, why) {
  const u = 'u:' + k.slice(2);
  keepDraft(k, null);
  keepDraft(u, { body: s.payload.body, why, where: s.where, files: s.files });
  unsent(u);
}
// The broker refuses an identical message for a while: a repeat so refused had arrived the first time.
const hadArrived = (e) => e.code === 'duplicate';
// Neither of these says whether an earlier one did.
const stillOpen = (e) => e.code === 'rate_limited' || e.code === 'broker_down';
async function again(k, s, first = false) {
  const epoch = signOuts;
  try { await post(k, s); } catch (e) {
    if (!hadArrived(e)) { if (epoch === signOuts) keepUnsent(k, s, !first && stillOpen(e) ? UNSURE : whyNot(e)); return false; }
  }
  if (epoch !== signOuts) return false;
  if (s.owed) await markDone([s.owed], { quiet: true, lenient: true }).catch((e) => toast('Replied, but could not mark done: ' + e.message, 'err'));
  refreshSoon();
  return true;
}
/** A reply without a box, sent the same way. True once it has arrived; else what is known stays on screen. */
export const sendReply = (payload) => again('s:' + Date.now() + '.' + nextUid(),
  { path: '/api/reply', payload, at: Date.now(), where: 'reply to m' + payload.messageId, owed: payload.messageId }, true);
/** What an earlier page of this tab was still sending. */
export function resume() {
  for (const k of Object.keys(drafts).filter((x) => x.startsWith('s:') && !sending.has(x))) {
    if (Date.now() - drafts[k].at < RESEND_MS) again(k, drafts[k]); else keepUnsent(k, drafts[k], UNSURE);
  }
}
/* The parts of one message box share one object, bx, made in makeComposer.
   bx.c.to is who it goes to while the owner has not chosen (cfg.to()); c.chosen once they did. */
const replying = (bx) => (bx.cfg.replying ? bx.cfg.replying() : null);
const change = (bx) => { if (bx.cfg.onChange) bx.cfg.onChange(); };
function valid(bx) {
  const { c, cfg } = bx;
  const r = replying(bx);
  const text = bx.body.value.trim();
  if (bx.tray.why()) return false;
  const some = !!text || bx.tray.count() > 0;
  if (r) return some && !(r.verdict === 'choice' && BARE.test(text));
  if (cfg.pending && !c.chosen && cfg.pending()) return false;
  // A tag in the text may be all that says who.
  return (c.to.length > 0 || bx.tags.reach().any) && some;
}
function notify(bx) {
  bx.cfg.button.disabled = !valid(bx);
  bx.cfg.button.dataset.tip = bx.tray.why() || bx.tip;
  bx.tags.paint();
}
/** What the tags of this box are read against: the thread's group and people, and who is listed already. */
function whoFor(bx) {
  const { c, cfg } = bx;
  const r = replying(bx);
  const to = r ? r.to || [r.sender] : c.to;
  const named = to.filter(isGroupName);
  const team = cfg.team ? cfg.team() : named.length === 1 ? named[0].replace(/^@/, '') : null;
  return { team, people: cfg.people ? cfg.people() : to, to, out: outside(bx), mode: r ? null : c.mode };
}
const outside = (bx) => (bx.cfg.out ? bx.cfg.out() : []);
/** Naming a session that is archived, or out of this thread, brings it back: say so. */
function note(bx, to) {
  const say = (names, one, many) => (names.length ? [names.map(nameOf).join(', ') + (names.length > 1 ? many : one)] : []);
  const out = outside(bx);
  const lines = [...say(to.filter(isArchived), ' is archived. Sending brings it back.', ' are archived. Sending brings them back.'),
    ...say(to.filter((x) => out.includes(x)), ' is out of this thread. Sending adds it back.', ' are out of this thread. Sending adds them back.')];
  bx.archivedLine.hidden = !lines.length;
  bx.archivedLine.textContent = lines.join(' ');
}
function drawTo(bx) {
  const { c, chips } = bx;
  note(bx, c.to);
  chips.replaceChildren(...c.to.map((hd) => h('span', { class: 'to-chip' }, isGroupName(hd) ? groupAv() : avatar(hd), nameOf(hd),
    h('button', { type: 'button', 'aria-label': 'Remove ' + nameOf(hd), tip: 'Remove this recipient', onclick: () => {
      c.to = c.to.filter((x) => x !== hd);
      choose(bx);
      bx.picker.input.focus();
    } }, icon('x', 'xs')))));
  paintTopic(bx);
  notify(bx);
}
function choose(bx) { bx.c.chosen = true; drawTo(bx); change(bx); }
/** The default moved (groups arrived, somebody joined): only the chips change, never the text or the focus. */
function follow(bx) {
  const { c, cfg } = bx;
  if (!c.chosen && cfg.to().join() !== c.to.join()) { c.to = cfg.to().slice(); drawTo(bx); } else notify(bx);
}
function recipients(bx) {
  const { c } = bx;
  const chips = h('span', { class: 'to-chips' });
  const toErr = h('p', { class: 'err', role: 'alert' });
  const archivedLine = h('p', { class: 'hint-l archived-l', role: 'status', hidden: true });
  const picker = makePicker({ chips, exclude: () => c.to, groups: true, onError: (m) => { toErr.textContent = m; },
    onPick: (v) => { if (!c.to.includes(v)) c.to.push(v); toErr.textContent = ''; choose(bx); },
    onBackspace: () => { if (c.to.length) { c.to.pop(); choose(bx); } } });
  Object.assign(bx, { chips, toErr, archivedLine, picker });
}
function fields(bx) {
  const { id, cfg } = bx;
  bx.body = h('textarea', { id: id + '-body', rows: cfg.rows, 'aria-label': cfg.bodyLabel || 'Message',
    placeholder: cfg.placeholder || 'Write plainly. Blank lines make paragraphs.' });
  bx.refs = h('textarea', { id: id + '-refs', class: 'sm', rows: 2, 'aria-label': 'References',
    placeholder: 'Paths or message ids, separated by commas or new lines' });
  bx.repl = h('input', { id: id + '-repl', type: 'text', 'aria-label': 'Replaces decision', placeholder: 'm123', autocomplete: 'off', spellcheck: 'false' });
  bx.replField = h('div', { class: 'field', hidden: true }, h('label', { for: bx.repl.id, text: 'Replaces decision' }), bx.repl, bx.replErr);
}
const dflt = (c) => (c.kind === 'fyi' || c.kind === 'status' ? 'notify' : prefs.mode);
// A reply takes its delivery and its place from the message it answers.
function paintMore(bx) {
  bx.replField.hidden = !!replying(bx) || !(bx.c.kind === 'decision' || bx.c.kind === 'pivot');
  bx.tags.paint();
  change(bx);
}
/* Addressing one group continues that group's conversation; a topic names the thread to go on in instead. A broker from
   before topics gets the switch "New thread" in its place. */
const soloGroup = ({ cfg, c }) => (!cfg.threadId && c.to.length === 1 && isGroupName(c.to[0]) ? c.to[0].replace(/^@/, '') : null);
const takesTopic = (g) => (state.groups.find((x) => x.name === g) || {}).threads !== undefined;
function newTopicField(bx) {
  const { id, c } = bx;
  bx.topicHint = h('p', { class: 'hint-l', id: id + '-th' });
  bx.topicIn = h('input', { id: id + '-topic', type: 'text', maxlength: '120', placeholder: 'Optional', autocomplete: 'off', 'aria-describedby': id + '-th' });
  bx.topicIn.addEventListener('input', () => { c.topic = bx.topicIn.value; paintTopic(bx); change(bx); });
  bx.topicIn.addEventListener('keydown', (e) => { if (isSendKey(e)) { e.preventDefault(); send(bx); } });
  bx.topicSw = h('button', { type: 'button', class: 'sw', role: 'switch', 'aria-checked': 'false', 'aria-label': 'New thread', 'aria-describedby': id + '-th',
    tip: 'Start a new thread instead of adding to this one' },
    h('i', { class: 'sw-k' }));
  bx.topicSw.addEventListener('click', () => { c.newTopic = !c.newTopic; paintTopic(bx); change(bx); });
  bx.topicName = h('div', { class: 'field' }, h('label', { for: bx.topicIn.id, text: 'Topic' }), bx.topicIn);
  bx.topicRow = h('div', { class: 'sw-row' }, h('span', { class: 'label', text: 'New thread' }), bx.topicSw);
  bx.topicField = h('div', { class: 'field topic', hidden: true }, bx.topicName, bx.topicRow, bx.topicHint);
}
function topicSays(c, g, named) {
  if (named && c.topic.trim()) return 'Goes on in the thread of this name in @' + g + ', or starts it.';
  const which = c.newTopic ? 'Starts a separate thread for @' + g + '.' : 'Continues the @' + g + ' conversation.';
  return named ? which : which + ' Restart the broker to use a topic.';
}
function paintTopic(bx) {
  const { c } = bx;
  const g = soloGroup(bx);
  bx.topicField.hidden = !g;
  if (!g) { c.newTopic = false; return; }
  const named = takesTopic(g);
  bx.topicName.hidden = !named;
  bx.topicRow.hidden = named;
  bx.topicSw.setAttribute('aria-checked', String(c.newTopic));
  bx.topicHint.textContent = topicSays(c, g, named);
}
/** The thread a send to one group goes to, when not its conversation. */
function addThread(bx, payload) {
  const g = soloGroup(bx);
  if (!g) return;
  const topic = takesTopic(g) ? bx.c.topic.trim() : '';
  if (topic) payload.topic = topic;
  else if (bx.c.newTopic) payload.newThread = true;
}
/** What goes to the broker; null when a field is wrong, which is then said on screen. */
function payloadOf(bx, r) {
  const { c, cfg, refs, repl } = bx;
  let text = bx.body.value;
  const files = bx.tray.count();
  // The broker wants a text: files alone go under their names.
  if (files && BARE.test(text)) text = (text.trim() ? text.trim() + ' ' : '') + bx.tray.names();
  if (r && r.verdict && !new RegExp('^\\s*' + KEYWORD[r.verdict], 'i').test(text)) text = KEYWORD[r.verdict] + ' ' + text;
  const payload = r ? { messageId: r.id, body: text } : { to: c.to.slice(), body: text };
  if (r && r.verdict) payload.verdict = r.verdict;
  if (files) payload.files = bx.tray.ids();
  if (c.kind) payload.kind = c.kind;
  const refList = refs.value.split(/[,\n]+/).map((x) => x.trim()).filter(Boolean);
  if (refList.length) payload.references = refList;
  if (!r) {
    addThread(bx, payload);
    if (cfg.threadId) payload.threadId = cfg.threadId;
    if (c.mode) payload.mode = c.mode;
    if (!bx.replField.hidden && repl.value.trim()) {
      const mm = /^m?(\d+)$/i.exec(repl.value.trim());
      // after the click, which closes popovers
      if (!mm) { bx.replErr.textContent = 'Use a message id like m123.'; setTimeout(() => bx.api.showRefs(), 0); return null; }
      payload.supersedes = Number(mm[1]);
    }
  }
  return payload;
}
/** What looks like a key, and what may still say where it was taken, are asked about in one question. */
async function allowKeys(bx) {
  const keys = bx.tray.secrets();
  const placed = bx.tray.placed();
  if (!keys.length && !placed.length) return true;
  const like = keys.length > 1 ? ' look like they hold' : ' looks like it holds';
  const said = keys.length ? [keys.join(', ') + like + ' a key, token or password.'] : [];
  const tried = (x) => (x.place === 'failed' ? x.name + ' could not be redrawn. It' : x.name);
  said.push(...placed.map((x) => tried(x) + ' keeps what the camera wrote into it, the place included.'));
  if (placed.length) said.push(keys.length + placed.length > 1 ? 'Send them?' : 'Send it?');
  const title = !placed.length ? 'Send what looks like a key?' : keys.length ? 'Send a key, and the place too?' : 'Send the place too?';
  return confirmDialog({ title, confirmLabel: 'Send anyway', text: said.join(' ') });
}
/** The broker cleared a file that was never sent: it comes off the box, the text stays. */
function fileGone(bx, kept, e) {
  const id = Number(/\d+/.exec(e.message));
  const name = kept.files.find((x) => x.id === id)?.name;
  if (!name) return e.message;
  kept.files = kept.files.filter((x) => x.id !== id);
  bx.tray.remove(id);
  return name + ' is no longer on the broker and was taken off. Attach it again.';
}
async function send(bx) {
  if (bx.cfg.button.disabled || !valid(bx)) return;
  bx.bodyErr.textContent = ''; bx.replErr.textContent = '';
  const r = replying(bx);
  const payload = payloadOf(bx, r);
  if (!payload) return;
  if (r) redraw('settled', [r.id]);
  if ((bx.tags.reach().everyone && !await bx.tags.ask()) || !await allowKeys(bx)) return;
  // A file added while a question was up was not asked about, and is not in the message: the next press takes it.
  if (String(payload.files || []) !== String(bx.tray.ids())) return;
  // The message leaves the box now; what the owner does next is a new one.
  const epoch = signOuts;
  const kept = save(bx);
  const job = bx.cfg.take(kept);
  let res;
  const where = r ? 'reply to m' + r.id : payload.threadId ? 't' + payload.threadId : payload.to.map(nameOf).join(', ');
  const s = { path: r ? '/api/reply' : '/api/send', payload, at: Date.now(), where, owed: r && r.waiting ? r.id : null, files: kept.files.map((x) => x.name) };
  // The same message again after one that got no answer. A box that can look (cfg.arrived) does so first.
  const said = JSON.stringify(payload);
  const repeat = !!bx.cfg.arrived && bx.doubt === said;
  if (repeat && await bx.cfg.arrived()) res = {};
  else {
    try { res = await post('s:' + s.at + '.' + nextUid(), s); } catch (e) {
      if (!(repeat && hadArrived(e))) {
        if (!stillOpen(e)) bx.doubt = whyNot(e) === UNSURE ? said : null;
        if (epoch === signOuts) job.fail(e.code === 'unknown_file' ? fileGone(bx, kept, e) : whyNot(e));
        return;
      }
      res = {};
    }
  }
  if (epoch === signOuts) await job.done(res, payload, r);
}
/** What a draft keeps, and how it comes back. */
function save(bx) {
  const { c } = bx;
  return { body: bx.body.value, kind: c.kind, mode: c.mode, refs: bx.refs.value, repl: bx.repl.value, newTopic: c.newTopic, topic: c.topic,
    reply: replying(bx), files: bx.tray.save(), to: c.chosen ? c.to.slice() : null, error: bx.bodyErr.textContent };
}
function load(bx, d) {
  const { c, body } = bx;
  body.value = d.body || ''; body.style.height = ''; bx.refs.value = d.refs || ''; bx.repl.value = d.repl || '';
  c.kind = d.kind || null; c.mode = d.mode || null; c.newTopic = !!d.newTopic; c.topic = d.topic || ''; bx.topicIn.value = c.topic;
  c.chosen = !!d.to; c.to = (d.to || bx.cfg.to()).slice();
  bx.bodyErr.textContent = d.error || ''; bx.replErr.textContent = '';
  bx.tags.hide();
  bx.tray.load(d.files);
  drawTo(bx); paintMore(bx);
}
function listen(bx) {
  const { cfg, body, refs, repl } = bx;
  body.addEventListener('input', () => {
    autogrow(body, cfg.dock ? Math.round(innerHeight * 0.4) : px(560));
    bx.bodyErr.textContent = '';
    notify(bx);
    change(bx);
  });
  for (const n of [refs, repl]) n.addEventListener('input', () => change(bx));
  for (const n of [body, refs, repl]) n.addEventListener('keydown', (e) => { if (isSendKey(e)) { e.preventDefault(); send(bx); } });
  cfg.button.addEventListener('click', () => send(bx));
}
export function makeComposer(cfg) {
  const id = 'cp' + nextUid();
  const c = { to: cfg.to().slice(), chosen: false, kind: null, mode: null, newTopic: false, topic: '' };
  const bx = { cfg, id, c, bodyErr: h('p', { class: 'err', role: 'alert' }), replErr: h('p', { class: 'err', role: 'alert' }) };
  recipients(bx);
  fields(bx);
  newTopicField(bx);
  // Before the box's own listeners: the list takes its keys first.
  bx.tags = makeTags(bx.body, () => whoFor(bx));
  bx.tray = makeTray(() => { notify(bx); change(bx); });
  bx.tip = cfg.button.dataset.tip;
  bx.tray.listen(bx.body);
  listen(bx);
  const { archivedLine, picker, toErr, bodyErr, body, topicField, refs, repl, replField } = bx;
  bx.api = { c, tagList: bx.tags.list, tagLine: bx.tags.line, note: (to) => note(bx, to), archivedLine, picker, toErr, bodyErr, body, topicField,
    topicIn: bx.topicIn, attach: bx.tray, send: () => send(bx), valid: () => valid(bx),
    notify: () => notify(bx), follow: () => follow(bx), save: () => save(bx), load: (d) => load(bx, d), paintMore: () => paintMore(bx), refs, repl,
    replField, effMode: () => c.mode || dflt(c), setKind: (v) => { c.kind = v; paintMore(bx); notify(bx); }, setMode: (v) => { c.mode = v; paintMore(bx); },
    showRefs: () => {} };
  drawTo(bx); paintMore(bx);
  return bx.api;
}
