/* What the group and session pages share. */
import { group, visit } from './links.js';
import { brokerAway } from './api.js';
import { elsewhere, empty, h, radioGroup, reduced, skRow } from './dom.js';
import { prefs, setLayout } from './prefs.js';
import { state } from './state.js';
import { loadGroups, loadStatus, takeStart } from './store.js';
import { copyBtn } from './windows.js';

export const OLD = 'Restart the broker to use this.';
/** In the place of a page an older broker cannot fill; a command only where there is one to run. */
export const restartNote = (text = OLD, command = null) => h('div', { class: 'panel' }, h('div', { class: 'panel-b' }, h('p', { text }),
  command && h('div', { class: 'set-ctl' }, h('code', { class: 'set-code', text: command }),
    copyBtn('command', command))));
/** The row beside its links and controls: a click opens, Cmd-click and middle click open a tab, and selected text stays. */
export function rowLink(row, address, before) {
  const open = (e) => {
    if (e.target.closest('a, button, input')) return;
    const tab = e.type === 'auxclick' ? e.button === 1 : e.metaKey || e.ctrlKey;
    if (tab) window.open(address, '_blank', 'noopener');
    else if (!elsewhere(e) && !String(getSelection())) { if (before) before(); visit(address); }
  };
  row.addEventListener('click', open);
  row.addEventListener('auxclick', open);
  row.dataset.go = address;
  return row;
}
/** The most characters of a purpose or a description, and of a note: the broker refuses more. */
export const LINE = 160;
export const NOTE = 500;
export const groupOf = (name) => state.groups.find((g) => g.name === name);
export const clean = (v) => v.trim().replace(/^@/, '');
export const href = group;
export const note = (text) => h('p', { class: 'note-l', text });
/** The one line that stands where a list or a table has nothing: in the middle of the room there is. */
export const none = (text, action) => h('p', { class: 'none', text }, action);
/* Who starts threads in a group: the setting's choices and the words of a group only the owner starts them in. */
const STARTS = [{ label: 'Everyone in it', value: 'all', tip: 'Any member opens new threads' },
  { label: 'Only you', value: 'owner', tip: 'Members can reply, not open threads' }];
export const whoStarts = (value, onPick) => radioGroup(STARTS, value, onPick, 'Who starts threads');
export const WHO_SAYS = { all: 'Members and you start threads.', owner: 'Members reply and write in your threads, and cannot start one.' };
export const youStart = (g) => (g.starters ? ' \u00b7 you start threads' : '');
/** Table or cards: a taste of this browser, not part of an address. The content fades over, the switch keeps the focus. */
export function layoutSwitch(page, content, paint) {
  return radioGroup([{ label: 'Table', value: 'table', tip: 'One line for each' }, { label: 'Cards', value: 'cards', tip: 'One card for each' }],
    prefs.layout[page], (as) => {
    if (as === prefs.layout[page]) return;
    setLayout(page, as);
    paint();
    if (!reduced) content.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }, 'Show as', 'seg2');
}
/** A tile that leads to its panel: its name is the link, and the link covers the tile. */
export const tileLink = (label, href, go) => h('a', { class: 'kpi-go', href, 'data-k': 'go:' + label, text: label, tip: 'Go to the list this counts',
  onclick: (e) => {
  if (elsewhere(e)) return;
  e.preventDefault();
  go();
} });
/** A tile's number leads where its name does; the keyboard and a screen reader have the name. */
export const tileNum = (href, go, value) => h('a', { class: 'kpi-num', href, tabindex: '-1', tip: 'Go to the list this counts', onclick: (e) => {
  if (elsewhere(e)) return;
  e.preventDefault();
  go();
} }, value);
/** Where a tile leads: the panel's heading takes the focus and the wash of a linked message. */
export function landAt(heading) {
  heading.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  heading.focus({ preventScroll: true });
  heading.classList.remove('flash');
  void heading.offsetWidth;
  heading.classList.add('flash');
}
export const skeleton = () => h('div', { class: 'panel' }, skRow(), skRow(), skRow());
/** As wide as its column; the tooltip shows the whole text when it is cut. */
export const clip = (text) => h('span', { class: 'clip', text });
export const muted = (text) => h('span', { class: 'muted', text });
/** A value kept to its column; the whole of it in the tooltip and to a screen reader. */
export const cut = (text, whole = text) => h('span', { class: 'cut', tip: whole === text ? null : whole, text });
/** The one known as `name` and made at `born`, under the name it has now. Two made in one millisecond are told apart by name only. */
export function follow(list, key, name, born) {
  const named = list.find((x) => x[key] === name);
  if (!born || (named && named.createdAt === born)) return named;
  const made = list.filter((x) => x.createdAt === born);
  return made.length === 1 ? made[0] : named;
}
/** A session and a group may share a name. Says what a bare name means then; isGroup: the one being named. */
export function twin(name, isGroup) {
  const other = isGroup ? state.peers.some((p) => p.handle === name) : !!groupOf(name);
  return other ? 'A ' + (isGroup ? 'session' : 'group') + ' is called ' + name + ' too: ' + name + ' means the session, @' + name + ' the group.' : '';
}
/** Rebuilds only what changed, and the control that had focus keeps it, or the one that took its place. */
export function draw(node, sig, make) {
  if (node.dataset.sig === sig) return;
  node.dataset.sig = sig;
  const had = node.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  // Rows: keys are "kind:name", and a row that went away leaves its place to the next one.
  const kind = had && had.includes(':') ? had.slice(0, had.indexOf(':') + 1) : null;
  const kin = () => [...node.querySelectorAll('[data-k^="' + kind + '"]')];
  const at = kind ? kin().indexOf(document.activeElement) : -1;
  node.replaceChildren(...[make()].flat(Infinity).filter(Boolean));
  let back = had && node.querySelector('[data-k="' + CSS.escape(had) + '"]');
  if (!back && at >= 0) back = kin()[Math.min(at, kin().length - 1)];
  if (back) back.focus({ preventScroll: true });
}
export const failure = (e, retry) => empty('alert', brokerAway(e) ? 'The broker is not running' : 'Could not load this',
  brokerAway(e) ? 'This page fills in when it is back.' : e.message, { label: 'Try again', run: retry, tip: 'Load this page again' });
/** Groups and their members' state. What was loaded before stays, dimmed, while the broker is away. */
export let loaded = false;
export async function load(host) {
  try {
    await (takeStart() || Promise.all([loadStatus(), loadGroups()]));
    loaded = true;
    host.classList.remove('away');
    return null;
  } catch (e) {
    host.classList.toggle('away', loaded);
    return e;
  }
}
export const STATE_WORD = { busy: 'Working', idle: 'Idle', online: 'Online', offline: 'Offline', 'presumed-offline': 'Offline' };
export const stateWord = (p) => (p.stopped ? 'Stopped' : STATE_WORD[p.presence] || p.presence);
export const CAP = 200; // waiting messages at which the broker refuses more
export function meter(p, words) {
  const open = p.unanswered ?? p.unread ?? 0;
  if ((p.backlog || 0) < 100) return open ? h('span', { class: 'num', tip: 'Messages it has not answered', text: String(open) }) : muted('0');
  return h('span', { class: 'meter hot', tip: p.backlog + ' of ' + CAP + ' messages waiting; at ' + CAP + ' new ones are refused' },
    h('i', { 'aria-hidden': 'true' }, h('b', { style: { width: Math.min(100, (p.backlog / CAP) * 100) + '%' } })),
    h('span', { class: 'num', text: words || p.backlog + ' waiting' }), words ? null : h('span', { class: 'sr-only', text: ', the limit is ' + CAP }));
}
