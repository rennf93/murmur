/* Avatars, stacks of them and the list behind a "+N". */
import { h, icon } from './dom.js';
import { state } from './state.js';
import { GROUP_SAYS, SESSION_SAYS, initials, nameOf, nameTip, peerOf, presWord } from './format.js';
import { closePop, openPopover } from './windows.js';
import { group, session } from './links.js';

/** The page of a session; null for the owner, and for a handle nobody has. */
const pageOf = (handle) => { const p = peerOf(handle); return p && !p.isOwner ? session(handle) : null; };
/** A name that leads to its session's page, where it has one. */
export function nameLink(handle, cls, attrs) {
  const href = pageOf(handle);
  return h(href ? 'a' : 'span', { class: (cls || '') + (href ? ' who-link' : ''), href, tip: nameTip(handle) || (href && SESSION_SAYS),
    text: nameOf(handle), ...attrs });
}
/** Its picture, leading there too: the name beside it is the one the keyboard and a screen reader get. */
export function faceLink(handle, size) {
  const href = pageOf(handle);
  return href ? h('a', { class: 'face-link', href, tabindex: '-1', 'aria-hidden': 'true', tip: SESSION_SAYS }, avatar(handle, size))
    : avatar(handle, size);
}
/** What the group is for, then what a press does. */
export const groupTip = (name, says = GROUP_SAYS) => [state.groups.find((g) => g.name === name)?.description, says].filter(Boolean).join(' \u00b7 ');
export function groupBadge(name, says) {
  const node = h('a', { class: 'badge grp', href: group(name), tip: groupTip(name, says), text: '@' + name });
  // The groups may come after the badge, or be described while it stands.
  for (const type of ['pointerenter', 'focus']) node.addEventListener(type, () => { node.dataset.tip = groupTip(name, says); });
  return node;
}
export function avatar(handle, size, presence) {
  const p = peerOf(handle);
  const you = p && p.isOwner;
  const ini = you && !(p.display) ? 'Me' : initials(handle);
  // Small avatars hide the second letter in CSS (.a2) so the initial stays at 11px or more.
  return h('span', { class: 'av' + (size ? ' ' + size : '') + (you ? ' you' : ''), 'aria-hidden': 'true', tip: nameOf(handle) },
    h('span', { class: 'ini' }, ini[0], ini.length > 1 ? h('span', { class: 'a2', text: ini.slice(1) }) : null),
    presence ? h('i', { class: 'pd ' + presence + (p?.stopped ? ' stopped' : '') }) : null);
}
/** The whole list behind a "+N". An item: { label, sub, av, dot, mono, href or run }. */
export function showList(anchor, title, items) {
  openPopover(anchor, [h('h2', { text: title }), items.map((it) => h(it.href ? 'a' : it.run ? 'button' : 'div',
    { href: it.href || null, type: it.run ? 'button' : null, class: 'ti', onclick: it.href || it.run ? () => { closePop(true); if (it.run) it.run(); } : null,
      tip: it.tip },
    it.av || null, it.dot ? h('i', { class: 'mdot k-' + it.dot }) : null, h('b', { class: it.mono ? 'mono' : null, text: it.label }),
    it.sub ? h('small', { text: it.sub }) : null))], { label: title, cls: 'tv-pop' });
}
/* In a list row it cannot be a button (a row holds no controls): it takes focus from the row's arrow keys instead. */
export function plusBtn(n, title, items, cls, inRow) {
  const say = n + ' more, show all ' + title.toLowerCase();
  const onclick = (e) => { e.preventDefault(); e.stopPropagation(); showList(e.currentTarget, title, items()); };
  const cl = 'plus num' + (cls ? ' ' + cls : '');
  return inRow
    ? h('span', { class: cl, tabindex: '-1', tip: say, onclick }, h('span', { 'aria-hidden': 'true', text: '+' + n }),
      h('span', { class: 'sr-only', text: say }))
    : h('button', { type: 'button', class: cl, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': say, tip: say, text: '+' + n, onclick });
}
export const plusId = (node, id) => { const b = node.querySelector('.plus'); if (b) b.id = id; return node; };
export const personItem = (hd) => {
  const p = peerOf(hd);
  return { av: avatar(hd, 's'), label: nameOf(hd), sub: p && !p.isOwner ? presWord(p) : '',
    href: p && !p.isOwner ? session(hd) : null, tip: p && !p.isOwner ? SESSION_SAYS : null };
};
export const groupItem = (g) => ({ av: groupAv('s'), label: '@' + g, href: group(g), tip: groupTip(g) });
export function stack(handles, max, inRow) {
  const owner = state.owner;
  const sorted = handles.filter((x) => x !== owner).concat(handles.filter((x) => x === owner));
  return h('span', { class: 'stack' },
    sorted.slice(0, max).map((x) => avatar(x)),
    sorted.length > max ? plusBtn(sorted.length - max, 'Participants', () => sorted.map(personItem), 'more', inRow) : null,
    h('span', { class: 'sr-only', text: 'With ' + sorted.map(nameOf).join(', ') }));
}
export function groupAv(cls) { return h('span', { class: 'av gi' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true' }, icon('users', 'xs')); }
