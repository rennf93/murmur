/* The count on the Chat entry of the rail, in the tab title and on the tab icon, and the one on Health; the page's name
   beside it. On a phone the entries that do not fit are under More. */
import { $, el, h } from './dom.js';
import { fmtN, plural } from './format.js';
import { ROOT, health, map, search, settings, usage } from './links.js';
import { openMenu } from './windows.js';

let count = 0;
// The HTML piece names the page; a group's and a session's own script names it after the one shown.
let name = document.title.replace(/ - murmur$/, '');
const paintTitle = () => { document.title = (count ? '(' + count + ') ' : '') + name + ' - murmur'; };
/** The heading of the page, and in the tab's title what follows the count: the heading and the part of it shown. */
export function setPageName(heading, part = '') {
  el.title.textContent = heading;
  el.title.title = heading;
  name = heading + part;
  paintTitle();
}
export function setCount(n) {
  const link = $('.r-chat', el.rail);
  if (count === n) return;
  count = n;
  const old = $('.rb', link);
  if (old) old.remove();
  if (n) link.append(h('span', { class: 'rb', text: fmtN(n) }));
  paintTitle();
  el.favicon.href = ROOT + (n ? 'logo-dot.svg' : 'logo.svg');
}
/** Red, on Health and on More, which holds it on a phone. Not part of the tab title. */
export function setProblems(n) {
  for (const link of [$('.r-health', el.rail), $('.r-more', el.rail)]) {
    $('.rb', link)?.remove();
    if (n) link.append(h('span', { class: 'rb bad', title: plural(n, 'problem', 'problems'), text: fmtN(n) }));
  }
}
export function wireMore() {
  $('.r-more', el.rail).addEventListener('click', (e) => openMenu(e.currentTarget, [
    { label: 'Map', icon: 'map', href: map() },
    { label: 'Search', icon: 'search', href: search() },
    { label: 'Usage', icon: 'chart', href: usage() },
    { label: 'Health', icon: 'pulse', href: health() },
    { label: 'Settings', icon: 'gear', href: settings() },
  ], { label: 'More pages' }));
}
