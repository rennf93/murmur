/* One thread's header and details. */
import { $, cutName, debounce, el, elsewhere, h, icon } from './dom.js';
import { onRedraw, redraw, state } from './state.js';
import {
  COUNT_SAYS, GROUP_SAYS, STATE_SAYS, WAITING_SAYS, ago, fmtN, nameOf, peerOf, plural, subjectParts
} from './format.js';
import { KEY, withKey } from './keymap.js';
import { api } from './api.js';
import { PAGE, TABLE, downloadBtn, exportItem } from './download.js';
import { closePop, copyText, once, openMenu, openPopover, openedPop, toast } from './windows.js';
import { chat, group, search, thread, where, withAsked } from './links.js';
import { headGroups } from './group-facts.js';
import { atMostEvery } from './pace.js';
import { chatTo, openMessage, openRef, refTip } from './jump.js';
import { avatar, groupBadge, groupItem, groupTip, personItem, plusBtn, plusId, stack } from './people.js';
import { detailsSeen, listButton, paintFolds, toggleInfo } from './nav.js';
import { foldSection, prefs } from './prefs.js';
import {
  groupOfThread, markDone, oldBroker, outOf, setChainEnd, setContinuedBy, setThreadInfo, statusKnown, threadCount, threadParticipants, threadSubject,
  refreshSoon, threadUpdate, threadWaitingIds
} from './store.js';
import { bulkApply, markDoneUi } from './bulk.js';
import { OLD, none } from './rows.js';
import { givenName, titleFacts } from './thread-name.js';
import { commitsFold } from './commits.js';
import { openHandoff } from './handoff-window.js';
import { channelName } from './list-rows.js';
import { aboutLines, editAbout } from './channel.js';
import { canPin, pinThread, threadPinned } from './pins.js';
import { SHOWN, saveFile, showPicture } from './attached.js';
import { toWaiting } from './waiting.js';
import { sizeText } from './export-files.js';

/** A thread's facts and its first message. */
const headOf = (id) => api('/api/thread?threadId=' + id + '&around=0&radius=0');
/** A link with the other thread's title, in the title's own style. */
function threadLink(id) {
  const a = h('a', { href: thread(id), tip: 'Open that thread' });
  const paint = (name, first) => {
    const sp = subjectParts(name, first);
    a.replaceChildren(...[sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null, sp.text || 'Thread t' + id].filter(Boolean));
  };
  const known = state.index.get(id);
  if (known) paint(givenName(known), known.first);
  else { paint(null, 'Thread t' + id); headOf(id).then((d) => paint(givenName(d), d.messages[0] && d.messages[0].firstLine), () => {}); }
  return a;
}
const linkLine = (text, id) => (id ? h('p', { class: 'tv-sub tv-link' }, h('span', { text }), threadLink(id)) : null);
/** The last thread of the chain: the box of a continued thread writes to the group whose conversation that is. */
export async function followChain(t) {
  let end = t.continuedBy;
  try { for (let next = end; next; next = (await headOf(end)).continuedBy) end = next; } catch (_) { /* the last one reached */ }
  setChainEnd(t, end);
  if (state.thread !== t || !state.dock) return;
  state.dock.paint();
  if (where().page !== 'chat') redraw('page'); // a group's line above the box depends on it
}
/** A new thread began while a full one is open: it may be the one that goes on from it. */
export async function relink(t) {
  const d = await headOf(t.id).catch(() => null);
  if (!d || !d.continuedBy || state.thread !== t) return;
  setContinuedBy(t, d.continuedBy);
  repaintHeadFull();
  followChain(t);
}
/** The thread's own group, "No group" where it would stand, and apart from it the other groups it was sent to. */
function groupBadges(own, sent, theme) {
  const badge = (name) => groupBadge(name);
  const more = sent.length > 1
    ? Object.assign(plusBtn(sent.length - 1, 'Groups', () => sent.map(groupItem), 'badge'), { id: 'tv-plus-groups' }) : null;
  // Without a team, the assistant's word for what the thread is about stands where the team would.
  const about = theme && !own ? h('span', { class: 'badge', tip: 'What the assistant says it is about', tabindex: '0', text: theme }) : null;
  if (own === undefined) return sent.length ? [badge(sent[0]), more] : about;
  return [own ? badge(own) : about || (state.groups.length ? h('span', { class: 'no-group', text: 'No group' }) : null),
    sent.length ? h('span', { class: 'sent-to' }, 'Sent to ', badge(sent[0]), more) : null];
}
/* A move or a new name made elsewhere sends no message, and who leaves says only that, so the open thread is asked where it stands. */
export const followGroup = atMostEvery(8000, async () => {
  const t = state.thread;
  if (!t || t.group === undefined || document.hidden) return;
  const now = await api('/api/thread?threadId=' + t.id + '&around=0&radius=0').catch(() => null);
  if (!now || state.thread !== t) return;
  const same = ['name', 'title', 'undo', 'theme', 'group', 'parent'].every((k) => now[k] === t[k])
    && ['purpose', 'note'].every((k) => (now[k] || null) === (t[k] || null));
  if (same && String(outOf(now)) === String(outOf(t))) return;
  Object.assign(t, { name: now.name, group: now.group, parent: now.parent, left: now.left, purpose: now.purpose || null, note: now.note || null },
    titleFacts(now));
  repaintHeadFull();
});
async function moveTo(t, name) {
  try {
    await threadUpdate(t.id, { group: name });
    toast(name ? 'Moved to @' + name : 'Taken out of its group');
    refreshSoon();
  } catch (e) { toast(e.message, 'err'); }
}
function chooseGroup(t) {
  const item = (label, name) => ({ label, checked: (t.group || null) === name, run: () => moveTo(t, name) });
  const choices = [item('No group', null), ...state.groups.map((g) => item('@' + g.name, g.name))];
  openMenu($('#tv-more', el.view), choices, { align: 'end', label: 'Move to a group' });
}
const UNDO_SAYS = 'Take back what the assistant did here';
async function undoTitle(t) {
  try {
    const got = await api('/api/assistant/undo', { method: 'POST', body: { change: t.undo } });
    toast(got.undone ? 'Taken back' : 'Nothing to take back');
    const now = await headOf(t.id);
    Object.assign(t, { name: now.name, group: now.group }, titleFacts(now));
    const known = state.index.get(t.id);
    if (known) Object.assign(known, { name: now.name, group: now.group }, titleFacts(now));
    if (state.thread === t) repaintHeadFull();
    redraw('list');
    refreshSoon();
  } catch (e) { toast(e.message, 'err'); }
}
function actions(t) {
  return [
    // A channel is named after the two in it, and holds no one else.
    t.direct ? null : { label: 'Rename', icon: 'pencil', run: startRename },
    t.purpose || t.note ? null : { label: 'Add a purpose', icon: 'pencil', run: () => editAbout(t) },
    t.undo ? { label: 'Undo the assistant', icon: 'undo', run: () => undoTitle(t) } : null,
    canPin() ? { label: threadPinned(t) ? 'Unpin' : 'Pin', icon: 'pin', kbd: KEY.pin, tip: 'On top of the thread list', run: () => pinThread(t) } : null,
    { label: t.archived ? 'Unarchive' : 'Archive', icon: 'archive', kbd: 'Shift E', run: () => bulkApply(t.archived ? 'unarchive' : 'archive', [t.id]) },
    { label: 'Mark all done', icon: 'check2', disabled: !threadWaitingIds(t).length, run: () => markDoneUi(threadWaitingIds(t)) },
    t.direct ? null : { label: 'People', icon: 'userplus', run: () => showPeople(t) },
    t.direct || t.group === undefined ? null : { label: 'Move to a group', icon: 'users', run: () => chooseGroup(t) },
    { sep: true },
    { label: 'Handoff', icon: 'arrow', tip: 'One page a new session goes on from', run: () => openHandoff({ thread: t.id }) },
    exportItem('thread t' + t.id, () => $('#tv-more', el.view), PAGE, (read, ctx) => read.thread(ctx, String(t.id))),
    { label: 'Search this thread', icon: 'search', href: withAsked(search(), { thread: t.id }) },
    { label: 'Copy link', icon: 'link', run: () => copyText(location.origin + thread(t.id), 'link') },
    { label: 'Copy thread id', icon: 'copy', run: () => copyText('t' + t.id) },
  ].filter(Boolean);
}
const detailsButton = () => h('button', { type: 'button', class: 'icon-btn sm info-btn', id: 'tv-info-btn', 'aria-label': 'Thread details',
  tip: withKey('Hide or show the details', KEY.info), onclick: (e) => {
    if (window.matchMedia('(min-width: 1280px)').matches) toggleInfo();
    else openPopover(e.currentTarget, infoNodes(state.thread, true), { label: 'Thread details', cls: 'tv-pop', align: 'end' });
  } }, icon('panelr', 's'));
export function buildHead(t) {
  const sp = t.direct ? { text: channelName(t.direct) } : subjectParts(givenName(t), threadSubject(t));
  const resolved = t.state === 'resolved';
  const g = groupOfThread(t.id);
  const { own, sent } = headGroups(t.group, g ? [g.name] : (state.tgroups.get(t.id) || []));
  return h('div', { class: 'tv-head' },
    listButton(),
    h('a', { href: chat(), class: 'icon-btn back-btn', id: 'tv-back-btn', 'aria-label': 'Back to threads', onclick: (e) => {
      if (elsewhere(e)) return;
      e.preventDefault();
      if (history.state && history.state.list) history.back(); else chatTo(chat(), { replace: true });
    } }, icon('left')),
    h('div', { class: 'tv-head-main' },
      h('div', { class: 'tv-title', id: 'tv-titlebox' },
        h('h2', { id: 'tv-title' }, sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null,
          t.direct ? h('span', { text: sp.text })
            : h('span', { class: 'tv-t', tip: 'Click to rename', onclick: startRename, text: sp.text || 'Thread t' + t.id })),
        t.titleBy === 'assistant'
          ? h('span', { class: 'badge', tip: 'Named by the assistant', tabindex: '0', 'aria-label': 'Named by the assistant', text: 'AI' }) : null,
        t.direct ? null
          : h('button', { type: 'button', class: 'icon-btn sm tv-edit', id: 'tv-edit', 'aria-label': 'Rename thread', onclick: startRename },
            icon('pencil', 's')),
        t.undo ? h('button', { type: 'button', class: 'icon-btn sm tv-edit', id: 'tv-undo', 'aria-label': 'Undo what the assistant did',
          tip: UNDO_SAYS, onclick: () => undoTitle(t) }, icon('undo', 's')) : null),
      t.title && t.name ? h('p', { class: 'tv-sub tv-topic', tip: 'The topic the agents use', tabindex: '0', text: t.name }) : null,
      h('div', { class: 'tv-meta' },
        // An announcement would be a row of everyone.
        t.writers ? h('span', { class: 'who', text: 'To everyone' }) : plusId(stack(threadParticipants(t), 6), 'tv-plus-people'),
        h('span', { class: 'num', id: 'tv-count', tip: COUNT_SAYS, text: plural(threadCount(t), 'message', 'messages') }),
        t.direct ? h('span', { class: 'badge', tip: 'Only you and this session', text: 'Direct channel' }) : groupBadges(own, sent, t.theme),
        resolved ? h('span', { class: 'badge ok', tip: STATE_SAYS.resolved }, icon('check', 'xs'), 'Resolved') : null,
        t.archived ? h('span', { class: 'badge', tip: STATE_SAYS.archived, text: 'Archived' }) : null,
        h('span', { class: 'wait-slot', id: 'tv-wait' })),
      aboutLines(t),
      // It says where to write: a line of its own.
      linkLine('Goes on in', t.continuedBy)),
    h('div', { class: 'tv-actions' },
      h('span', { class: 'wait-slot', id: 'tv-done' }),
      h('button', { type: 'button', class: 'btn btn-outline btn-s', id: 'tv-resolve',
        tip: withKey(resolved ? 'Open this thread again' : 'Say this thread is finished', KEY.resolve),
          onclick: () => bulkApply(resolved ? 'reopen' : 'resolve', [t.id]) },
        icon(resolved ? 'undo' : 'ccheck', 's'), h('span', { class: 'btn-text', text: resolved ? 'Reopen' : 'Resolve' })),
      h('button', { type: 'button', class: 'icon-btn sm', id: 'tv-more', 'aria-label': 'More thread actions', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        onclick: (e) => openMenu(e.currentTarget, actions(t), { align: 'end', label: 'Thread actions' }) }, icon('dots')),
      detailsButton()));
}
export function repaintHeadFull() {
  const t = state.thread;
  const old = $('.tv-head', el.view);
  if (!t || !old || (old.querySelector('#tv-titlebox') || {}).dataset?.editing) return;
  const hadFocus = old.contains(document.activeElement) ? document.activeElement.id : null;
  const head = buildHead(t);
  old.replaceWith(head);
  paintHead();
  paintFolds();
  paintInfo();
  // An open list stays tied to its button in the new header.
  if (openedPop && openedPop.anchor.id && old.contains(openedPop.anchor)) {
    openedPop.anchor = head.querySelector('#' + openedPop.anchor.id) || openedPop.anchor;
    openedPop.anchor.setAttribute('aria-expanded', 'true');
  }
  if (hadFocus) { const f = document.getElementById(hadFocus); if (f) f.focus({ preventScroll: true }); }
}
function startRename() {
  const t = state.thread;
  const box = $('#tv-titlebox', el.view);
  if (!t || t.direct || !box || box.dataset.editing) return;
  box.dataset.editing = '1';
  const input = h('input', { type: 'text', class: 'tv-rename', 'aria-label': 'Thread name', maxlength: '120',
    placeholder: subjectParts(null, threadSubject(t)).text || 'Name this thread', autocomplete: 'off', spellcheck: 'false' });
  input.value = t.name || '';
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v !== (t.name || '')) {
      try {
        await threadUpdate(t.id, { name: v || null }, { quiet: true });
        toast(v ? 'Thread renamed' : 'Name cleared');
        redraw('list');
      } catch (e) { toast(e.message, 'err'); }
    }
    delete box.dataset.editing;
    if (state.thread && state.thread.id === t.id) {
      repaintHeadFull();
      const b = $('#tv-edit', el.view);
      if (b && save !== null) b.focus({ preventScroll: true });
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(null));
  box.replaceChildren(input);
  input.focus();
}
/* Details of a thread: a column on wide screens, a popover from the header elsewhere. */
/** One part of the details, folded by its title; which are folded is remembered. */
function section(id, title, n, ...body) {
  const box = h('div', { class: 'sec-b', hidden: prefs.shut.has(id) }, body);
  const btn = h('button', { type: 'button', 'data-k': id, 'aria-expanded': String(!box.hidden), tip: 'Show or hide this part', onclick: () => {
    box.hidden = !box.hidden;
    btn.setAttribute('aria-expanded', String(!box.hidden));
    foldSection(id, box.hidden);
  } }, title, n == null ? null : h('span', { class: 'num', text: fmtN(n) }), icon('right', 'xs'));
  return h('section', { class: 'sec', 'data-sec': id }, h('h2', null, btn), box);
}
/** Where the thread belongs, what it grew out of and how it goes on. An older broker says nothing of groups. */
function about(t) {
  const row = (label, ...value) => [h('dt', { text: label }), h('dd', null, value)];
  const link = (name) => h('a', { href: group(name), 'data-k': 'g:' + name, tip: groupTip(name), text: '@' + name });
  const of = groupOfThread(t.id);
  const own = t.group ? link(t.group) : t.group === null && state.groups.length ? 'No group' : null;
  const chain = [['Grew out of', t.parent], ['Goes on from', t.continues], ['Goes on in', t.continuedBy]];
  const by = [t.stateBy && nameOf(t.stateBy), t.stateAt && ago(t.stateAt)].filter(Boolean).join(', ');
  return h('dl', { class: 'kv' },
    row('Thread', h('button', { type: 'button', class: 'idchip', 'data-k': 'tid', tip: 'Copy thread id', 'aria-label': 'Copy thread id t' + t.id,
      onclick: () => copyText('t' + t.id) }, 't' + t.id)),
    own && !t.direct ? row('Group', own) : null,
    of ? row('Conversation of', link(of.name)) : null,
    chain.map(([label, id]) => (id ? row(label, threadLink(id)) : null)),
    t.state === 'resolved' ? row(t.stateBy ? 'Resolved by' : 'Resolved', by || 'Yes') : null,
    row('Messages', fmtN(threadCount(t))));
}
function personRow(handle, sub, action) {
  const it = personItem(handle);
  const p = peerOf(handle);
  return h('div', { class: 'ti-row' }, h(it.href ? 'a' : 'div', { class: 'ti', href: it.href, tip: it.tip, 'data-k': 'p:' + handle },
    avatar(handle, 's', p && !p.isOwner ? p.presence : null), cutName(it.label), h('small', { text: sub === undefined ? it.sub : sub })), action);
}
const letOut = once(async (t, handle, left) => {
  try {
    const now = await threadUpdate(t.id, { left, handle });
    if (outOf(now).includes(handle) !== left) throw new Error(OLD);
    toast(left ? 'Removed ' + nameOf(handle) + ' from this thread' : 'Added ' + nameOf(handle) + ' back to this thread');
    refreshSoon();
  } catch (e) { toast(e.message, 'err'); }
});
/** Who is in the thread and who is out of it, each with the button that changes it. */
function peopleSection(t) {
  const people = threadParticipants(t);
  const button = (x, cls, label, left, props) => h('button', { type: 'button', class: cls, 'data-k': 'x:' + x, 'aria-label': label,
    onclick: () => letOut(t, x, left), ...props }, left ? icon('x', 's') : null);
  const removeBtn = (x) => button(x, 'icon-btn sm', 'Remove ' + nameOf(x) + ' from this thread', true);
  const backBtn = (x) => button(x, 'btn btn-outline btn-s', 'Add back ' + nameOf(x) + ' to this thread', false,
    { text: 'Add back', tip: 'Let them into this thread again' });
  // Under a heading of their own, so a long name has the room beside its button.
  const out = (title, removed) => {
    const list = (t.left || []).filter((x) => x.removed === removed);
    return list.length ? [h('p', { class: 'sec-l', text: title }), list.map((x) => personRow(x.handle, '', backBtn(x.handle)))] : null;
  };
  return section('people', 'People', people.length, people.map((x) => personRow(x, undefined, x === state.owner ? null : removeBtn(x))),
    out('Left this thread', false), out('Removed from this thread', true));
}
function showPeople(t) {
  foldSection('people', false);
  openPopover($('#tv-more', el.view), peopleSection(t), { label: 'People', cls: 'tv-pop', align: 'end' });
}
/** A row of the details that leads to one message; `k` tells two rows of the same message apart. */
const jumpRow = (t, k, tip) => (d) => h('a', { href: thread(t.id, d.id), class: 'ti two-l', 'data-k': k + d.id, tip, onclick: (e) => {
  if (elsewhere(e)) return;
  e.preventDefault();
  closePop(false);
  openMessage(d.id);
} }, h('b', { text: d.firstLine }), h('small', { text: 'm' + d.id + ', ' + nameOf(d.sender) }));
const FILES_SHOWN = 8;
let allFilesOf = null; // the thread whose files are all shown
function files(t, refs) {
  const chip = (r) => h('button', { type: 'button', class: 'badge mono', tip: refTip(r), 'data-k': 'f:' + r, onclick: () => openRef(r), text: r });
  const box = h('div', { class: 'ti-refs' }, refs.slice(0, allFilesOf === t.id ? refs.length : FILES_SHOWN).map(chip));
  const more = refs.length > box.children.length ? h('button', { type: 'button', class: 'btn btn-outline btn-s sec-more', 'data-k': 'all',
    tip: 'List every file and message', onclick: () => {
    allFilesOf = t.id;
    const first = chip(refs[FILES_SHOWN]);
    box.append(first, ...refs.slice(FILES_SHOWN + 1).map(chip));
    more.remove();
    first.focus({ preventScroll: true });
  }, text: 'Show all ' + fmtN(refs.length) }) : null;
  return [box, more];
}
/** Every file of the thread, newest first: a press shows or saves it, the link goes to its message. */
function attachedRows(t, list) {
  return list.map((f) => h('div', { class: 'ti-row' },
    h('button', { type: 'button', class: 'ti two-l', 'data-k': 'att:' + f.id + '.' + f.messageId, tip: SHOWN.has(f.type) ? 'Show it whole' : 'Download it',
      onclick: () => { closePop(false); if (SHOWN.has(f.type)) showPicture([f], 0); else saveFile(f); } },
      h('b', { text: f.name }), h('small', { class: 'num', text: sizeText(f.size) })),
    h('a', { class: 'lk', href: thread(t.id, f.messageId), 'data-k': 'atm:' + f.id + '.' + f.messageId, tip: 'Jump to its message', onclick: (e) => {
      if (elsewhere(e)) return;
      e.preventDefault();
      closePop(false);
      openMessage(f.messageId);
    } }, 'm' + f.messageId)));
}
function commitSection(t, seen) {
  const [toggle, fold] = commitsFold(t, seen);
  const save = downloadBtn('the commits of this thread', TABLE, (read, ctx) => read.commits(ctx, { thread: t.id }));
  return h('section', { class: 'sec', 'data-sec': 'commits' }, h('h2', null, toggle, save), fold);
}
export function infoNodes(t, seen = detailsSeen()) {
  const info = t.info || {};
  const pinned = (state.pins || []).flatMap((p) => (p.message?.threadId === t.id ? [p.message] : []));
  return [
    section('about', 'About', null, about(t)),
    pinned.length ? section('pinned-here', 'Pinned here', pinned.length, pinned.map(jumpRow(t, 'pin', 'Jump to this message'))) : null,
    t.direct ? null : peopleSection(t),
    info.decided ? section('decided', 'Decided here', info.decided.length,
      info.decided.length ? info.decided.map(jumpRow(t, 'd', 'Jump to this decision')) : none('No decisions yet.')) : null,
    commitSection(t, seen),
    info.attached?.length ? section('attached', 'Attached', info.attached.length, attachedRows(t, info.attached)) : null,
    info.mentions && info.mentions.length ? section('files', 'Files and messages', info.mentions.length, files(t, info.mentions)) : null,
  ].filter(Boolean);
}
function repaint(host, fill) {
  const k = host.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  fill();
  if (k) $('[data-k="' + CSS.escape(k) + '"]', host)?.focus({ preventScroll: true });
}
/** The column painted again, and the people of an open popover, with the focus where it was. */
export function paintInfo() {
  const t = state.thread;
  if (!t) return;
  const host = $('#tv-info > div', el.view);
  if (host) repaint(host, () => host.replaceChildren(...infoNodes(t)));
  const people = openedPop && $('[data-sec="people"]', openedPop.node);
  if (people) repaint(openedPop.node, () => people.replaceWith(peopleSection(t)));
}
/** The shown thread's group has a new name: the head and the box repaint their own names, nothing is rebuilt. */
export function renameThread() {
  repaintHeadFull();
  if (state.dock) state.dock.paint();
}
export async function loadInfo() {
  const t = state.thread;
  if (!t) return;
  await statusKnown;
  if (state.thread !== t || oldBroker()) return; // an old broker has neither answer
  try {
    const [found, view] = await Promise.all([
      api('/api/search?threadId=' + t.id + '&kinds=decision,pivot&current=1&limit=50'),
      api('/api/thread?threadId=' + t.id + '&mentions=1'),
    ]);
    if (state.thread !== t) return;
    setThreadInfo(t, { decided: found.hits || [], mentions: view.mentions, attached: view.attached });
    paintInfo();
  } catch (_) { /* the next message tries again */ }
}
export const loadInfoSoon = debounce(loadInfo, 1500);
export function paintHead() {
  const t = state.thread;
  const pillSlot = $('#tv-wait', el.view);
  const actSlot = $('#tv-done', el.view);
  if (!t || !pillSlot || !actSlot) return;
  const ids = threadWaitingIds(t);
  const onPill = pillSlot.contains(document.activeElement);
  const had = onPill || actSlot.contains(document.activeElement);
  // Only when others wait: the pointer or the focus may be on it.
  if (pillSlot.dataset.ids !== ids.join()) {
    pillSlot.dataset.ids = ids.join();
    pillSlot.replaceChildren(ids.length ? h('a', { class: 'badge waiting num', tip: WAITING_SAYS, href: thread(t.id, Math.min(...ids)),
      text: 'Waiting on you: ' + fmtN(ids.length), ...toWaiting(t.id) }) : '');
    if (onPill) pillSlot.firstElementChild?.focus({ preventScroll: true });
  }
  actSlot.dataset.n = String(ids.length);
  actSlot.replaceChildren(ids.length ? h('button', { type: 'button', class: 'btn btn-outline btn-s', id: 'tv-done-btn',
    tip: 'Take them all off your waiting list without an answer', onclick: () => markDone(threadWaitingIds(t)) }, icon('check2', 's'), h('span',
      { class: 'btn-text', text: 'Mark done' })) : '');
  if (had && !ids.length) { const d = $('.dock textarea', el.view); if (d) d.focus(); }
  if (state.dock) state.dock.paint();
}
onRedraw('head', () => { paintHead(); redraw('waits'); });
onRedraw('details', paintInfo);
onRedraw('pins', paintInfo);
onRedraw('thread-head', repaintHeadFull);
