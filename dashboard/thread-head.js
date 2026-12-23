/* One thread's header and details. */
import { $, debounce, el, elsewhere, h, icon } from './dom.js';
import { onRedraw, redraw, state } from './state.js';
import { ago, fmtN, nameOf, plural, subjectParts } from './format.js';
import { api } from './api.js';
import { closePop, copyText, openMenu, openPopover, openedPop, toast } from './windows.js';
import { chat, group, thread, where } from './links.js';
import { headGroups } from './group-facts.js';
import { atMostEvery } from './pace.js';
import { chatTo, openMessage, openRef } from './jump.js';
import { groupItem, personItem, plusBtn, plusId, stack } from './people.js';
import {
  groupOfThread, markDone, oldBroker, setChainEnd, setContinuedBy, setThreadInfo, statusKnown, threadCount, threadParticipants, threadSubject,
  refreshSoon, threadUpdate, threadWaitingIds
} from './store.js';
import { bulkApply, markDoneUi } from './bulk.js';

/** A thread's facts and its first message. */
const headOf = (id) => api('/api/thread?threadId=' + id + '&around=0&radius=0');
/** A link with the other thread's title, in the title's own style. */
function threadLink(id) {
  const a = h('a', { href: thread(id) });
  const paint = (name, first) => {
    const sp = subjectParts(name, first);
    a.title = sp.full;
    a.replaceChildren(...[sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null, sp.text || 'Thread t' + id].filter(Boolean));
  };
  const known = state.index.get(id);
  if (known) paint(known.name, known.first);
  else { paint(null, 'Thread t' + id); headOf(id).then((d) => paint(d.name, d.messages[0] && d.messages[0].firstLine), () => {}); }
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
function groupBadges(own, sent) {
  const badge = (name) => h('a', { class: 'badge grp', href: group(name), text: '@' + name });
  const more = sent.length > 1
    ? Object.assign(plusBtn(sent.length - 1, 'Groups', () => sent.map(groupItem), 'badge'), { id: 'tv-plus-groups' }) : null;
  if (own === undefined) return sent.length ? [badge(sent[0]), more] : null;
  return [own ? badge(own) : state.groups.length ? h('span', { class: 'no-group', text: 'No group' }) : null,
    sent.length ? h('span', { class: 'sent-to' }, 'Sent to ', badge(sent[0]), more) : null];
}
/* A move made elsewhere sends no message, so the open thread is asked where it stands. */
export const followGroup = atMostEvery(8000, async () => {
  const t = state.thread;
  if (!t || t.group === undefined || document.hidden) return;
  const now = await api('/api/thread?threadId=' + t.id + '&around=0&radius=0').catch(() => null);
  if (!now || state.thread !== t || (now.group === t.group && now.parent === t.parent)) return;
  Object.assign(t, { group: now.group, parent: now.parent });
  repaintHeadFull();
});
/** Where the thread belongs and what it grew out of, each a link. An older broker says neither. */
function groupLines(t, g) {
  const link = (name) => h('a', { href: group(name), text: '@' + name });
  return [
    g ? h('p', { class: 'tv-sub' }, icon('users', 'xs'), 'Conversation of ', link(g.name)) : null,
    linkLine('Grew out of', t.parent),
  ];
}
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
function actions(t) {
  return [
    { label: 'Rename', icon: 'pencil', run: startRename },
    { label: t.archived ? 'Unarchive' : 'Archive', icon: 'archive', kbd: 'Shift E', run: () => bulkApply(t.archived ? 'unarchive' : 'archive', [t.id]) },
    { label: 'Mark all done', icon: 'check2', disabled: !threadWaitingIds(t).length, run: () => markDoneUi(threadWaitingIds(t)) },
    t.group === undefined ? null : { label: 'Move to a group', icon: 'users', run: () => chooseGroup(t) },
    { sep: true },
    { label: 'Copy link', icon: 'link', run: () => copyText(location.origin + thread(t.id), 'link') },
    { label: 'Copy thread id', icon: 'copy', run: () => copyText('t' + t.id) },
  ].filter(Boolean);
}
export function buildHead(t) {
  const parts = threadParticipants(t);
  const g = groupOfThread(t.id);
  const sp = subjectParts(t.name, threadSubject(t));
  const resolved = t.state === 'resolved';
  const { own, sent } = headGroups(t.group, g ? [g.name] : (state.tgroups.get(t.id) || []));
  return h('div', { class: 'tv-head' },
    h('a', { href: chat(), class: 'icon-btn back-btn', 'aria-label': 'Back to threads', onclick: (e) => {
      if (elsewhere(e)) return;
      e.preventDefault();
      if (history.state && history.state.list) history.back(); else chatTo(chat(), { replace: true });
    } }, icon('left')),
    h('div', { class: 'tv-head-main' },
      h('div', { class: 'tv-title', id: 'tv-titlebox' },
        h('h2', { id: 'tv-title', title: sp.full }, sp.prefix ? h('span', { class: 'pfx', text: sp.prefix }) : null,
          h('span', { class: 'tv-t', title: sp.full, onclick: startRename, text: sp.text || 'Thread t' + t.id })),
        h('button', { type: 'button', class: 'icon-btn sm tv-edit', id: 'tv-edit', 'aria-label': 'Rename thread', onclick: startRename }, icon('pencil', 's'))),
      groupLines(t, g),
      linkLine('Goes on from', t.continues),
      linkLine('Goes on in', t.continuedBy),
      resolved ? h('p', { class: 'tv-sub ok' }, icon('ccheck', 'xs'),
        'Resolved' + (t.stateBy ? ' by ' + nameOf(t.stateBy) : '') + (t.stateAt ? ', ' + ago(t.stateAt) : '')) : null,
      h('div', { class: 'tv-meta' },
        // An announcement would be a row of everyone.
        t.messages.some((m) => m.everyone) ? h('span', { class: 'who', text: 'To everyone' }) : [plusId(stack(parts, 6), 'tv-plus-people'),
        h('span', { class: 'who' },
          h('span', { class: 'names', title: parts.map(nameOf).join(', '), text: parts.slice(0, 3).map(nameOf).join(', ') }),
          parts.length > 3 ? Object.assign(plusBtn(parts.length - 3, 'Participants', () => parts.map(personItem), 'names-more'), { id: 'tv-plus-names' })
            : null)],
        h('span', { class: 'num', id: 'tv-count', text: plural(threadCount(t), 'message', 'messages') }),
        h('button', { type: 'button', class: 'idchip', tip: 'Copy thread id', 'aria-label': 'Copy thread id t' + t.id, onclick: () => copyText('t' + t.id) },
          't' + t.id),
        groupBadges(own, sent),
        t.archived ? h('span', { class: 'badge', text: 'Archived' }) : null,
        h('span', { class: 'wait-slot', id: 'tv-wait' }))),
    h('div', { class: 'tv-actions' },
      h('span', { class: 'wait-slot', id: 'tv-done' }),
      h('button', { type: 'button', class: 'icon-btn sm info-btn', id: 'tv-info-btn', 'aria-label': 'Thread details', 'aria-haspopup': 'dialog',
        'aria-expanded': 'false', onclick: (e) => openPopover(e.currentTarget, infoNodes(state.thread),
          { label: 'Thread details', cls: 'tv-pop', align: 'end' }) }, icon('info')),
      h('button', { type: 'button', class: 'btn btn-outline btn-s', id: 'tv-resolve', onclick: () => bulkApply(resolved ? 'reopen' : 'resolve', [t.id]) },
        icon(resolved ? 'undo' : 'ccheck', 's'), h('span', { class: 'btn-text', text: resolved ? 'Reopen' : 'Resolve' })),
      h('button', { type: 'button', class: 'icon-btn sm', id: 'tv-more', 'aria-label': 'More thread actions', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        onclick: (e) => openMenu(e.currentTarget, actions(t), { align: 'end', label: 'Thread actions' }) }, icon('dots'))));
}
export function repaintHeadFull() {
  const t = state.thread;
  const old = $('.tv-head', el.view);
  if (!t || !old || (old.querySelector('#tv-titlebox') || {}).dataset?.editing) return;
  const hadFocus = old.contains(document.activeElement) ? document.activeElement.id : null;
  const head = buildHead(t);
  old.replaceWith(head);
  paintHead();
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
  if (!t || !box || box.dataset.editing) return;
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
export function infoNodes(t) {
  const info = t.info || {};
  const people = threadParticipants(t).map(personItem);
  const decided = info.decided && [h('h2', { text: 'Decided here' }), info.decided.length
    ? info.decided.map((d) => h('a', { href: thread(t.id, d.id), class: 'ti two-l', onclick: (e) => {
      if (elsewhere(e)) return;
      e.preventDefault();
      closePop(false);
      openMessage(d.id);
    } }, h('b', { text: d.firstLine }), h('small', { text: 'm' + d.id + ', ' + nameOf(d.sender) })))
    : h('p', { class: 'ti-none', text: 'No decisions yet.' })];
  const files = info.mentions && info.mentions.length ? [h('h2', { text: 'Files and messages' }),
    h('div', { class: 'ti-refs' }, info.mentions.map((r) => h('button', { type: 'button', class: 'badge mono', title: r,
      onclick: () => openRef(r), text: r })))] : null;
  return [h('h2', { text: 'People' }), people.map((it) => h(it.run ? 'button' : 'div', { type: it.run ? 'button' : null, class: 'ti', onclick: it.run }, it.av,
    h('b', { title: it.label, text: it.label }), h('small', { text: it.sub }))), decided, files].filter(Boolean).flat(Infinity);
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
    setThreadInfo(t, { decided: found.hits || [], mentions: view.mentions });
    const host = $('#tv-info', el.view);
    if (host) host.replaceChildren(...infoNodes(t));
  } catch (_) { /* the next message tries again */ }
}
export const loadInfoSoon = debounce(loadInfo, 1500);
export function paintHead() {
  const t = state.thread;
  const pillSlot = $('#tv-wait', el.view);
  const actSlot = $('#tv-done', el.view);
  if (!t || !pillSlot || !actSlot) return;
  const ids = threadWaitingIds(t);
  pillSlot.replaceChildren(ids.length ? h('span', { class: 'badge waiting num', title: plural(ids.length, 'message', 'messages') + ' waiting on you',
    text: 'Waiting on you: ' + fmtN(ids.length) }) : '');
  const had = actSlot.contains(document.activeElement);
  actSlot.dataset.n = String(ids.length);
  actSlot.replaceChildren(ids.length ? h('button', { type: 'button', class: 'btn btn-outline btn-s', id: 'tv-done-btn',
    onclick: () => markDone(threadWaitingIds(t)) }, icon('check2', 's'), h('span', { class: 'btn-text', text: 'Mark done' })) : '');
  if (had && !ids.length) { const d = $('.dock textarea', el.view); if (d) d.focus(); }
  if (state.dock) state.dock.paint();
}
onRedraw('head', paintHead);
onRedraw('thread-head', repaintHeadFull);
