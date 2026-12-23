/* What the group and session pages share. */
import { group, visit } from './links.js';
import { brokerAway } from './api.js';
import { elsewhere, empty, h, icon, skRow } from './dom.js';
import { state } from './state.js';
import { loadGroups, loadStatus, takeStart } from './store.js';
import { copyText } from './windows.js';

export const OLD = 'Restart the broker to use this.';
/** In the place of a page an older broker cannot fill; a command only where there is one to run. */
export const restartNote = (text = OLD, command = null) => h('div', { class: 'panel' }, h('div', { class: 'panel-b' }, h('p', { text }),
  command && h('div', { class: 'set-ctl' }, h('code', { class: 'set-code', text: command }),
    h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Copy command', onclick: () => copyText(command, 'command') }, icon('copy', 's')))));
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
export const groupOf = (name) => state.groups.find((g) => g.name === name);
export const clean = (v) => v.trim().replace(/^@/, '');
export const href = group;
export const note = (text) => h('p', { class: 'note-l', text });
export const skeleton = () => h('div', { class: 'panel' }, skRow(), skRow(), skRow());
/** As wide as its column, the whole text in the title. */
export const clip = (text) => h('span', { class: 'clip', title: text, text });
export const muted = (text) => h('span', { class: 'muted', text });
/** A value kept to its column; the whole of it in the tooltip and to a screen reader. */
export const cut = (text, title = text) => h('span', { class: 'cut', title, text });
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
  brokerAway(e) ? 'This page fills in when it is back.' : e.message, { label: 'Try again', run: retry });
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
export const CAP = 200; // waiting messages at which the broker refuses more
export function meter(p, words) {
  const open = p.unanswered ?? p.unread ?? 0;
  if ((p.backlog || 0) < 100) return open ? h('span', { class: 'num', text: String(open) }) : muted('0');
  return h('span', { class: 'meter hot', title: p.backlog + ' of ' + CAP + ' messages waiting' },
    h('i', { 'aria-hidden': 'true' }, h('b', { style: { width: Math.min(100, (p.backlog / CAP) * 100) + '%' } })),
    h('span', { class: 'num', text: words || p.backlog + ' waiting' }), words ? null : h('span', { class: 'sr-only', text: ', the limit is ' + CAP }));
}
