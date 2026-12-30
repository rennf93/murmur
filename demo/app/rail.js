/* The count on the Chat entry of the rail, in the tab title and on the tab icon, and the one on Health; the page's name
   beside it. On a phone the entries that do not fit are under More. */
import { $, el, h } from './dom.js';
import { fmtN, plural } from './format.js';
import { GO, withGo } from './keymap.js';
import { ROOT, entire, health, map, search, settings, usage } from './links.js';
import { openMenu } from './windows.js';

let count = 0;
// The HTML piece names the page; a group's and a session's own script names it after the one shown.
let name = document.title.replace(/ - murmur$/, '');
const paintTitle = () => { document.title = (count ? '(' + count + ') ' : '') + name + ' - murmur'; };
/** The heading of the page, and in the tab's title what follows the count: the heading and the part of it shown. */
export function setPageName(heading, part = '') {
  el.pageTitle.textContent = heading;
  name = heading + part;
  paintTitle();
}
export function setCount(n) {
  const link = $('.r-chat', el.rail);
  if (count === n) return;
  count = n;
  const old = $('.rb', link);
  if (old) old.remove();
  if (n) link.append(h('span', { class: 'rb', tip: plural(n, 'message', 'messages') + ' waiting on you', text: fmtN(n) }));
  paintTitle();
  el.favicon.href = ROOT + (n ? 'logo-dot.svg' : 'logo.svg');
}
/** Red, on Health and on More, which holds it on a phone. Not part of the tab title. */
export function setProblems(n) {
  for (const link of [$('.r-health', el.rail), $('.r-more', el.rail)]) {
    $('.rb', link)?.remove();
    if (n) link.append(h('span', { class: 'rb bad', tip: plural(n, 'problem', 'problems') + ' listed on Health', text: fmtN(n) }));
  }
}
const ABOUT = { overview: 'What needs you and what happens now', map: 'Who talks with whom', chat: 'Read and answer threads',
  groups: 'Your groups and their threads', sessions: 'Every agent on the bus and what it does', usage: 'Tokens used, and what murmur left out',
  entire: 'Open reviews on Entire, and what needs you there',
  health: 'Who waits on whom, machines, refused messages', settings: 'Theme, profile, access and version' };
/** Each entry of the rail says what its page answers, and its key. */
export function tipRail() {
  for (const [id, says] of Object.entries(ABOUT)) {
    const link = $('.r-' + id, el.rail);
    if (link) link.dataset.tip = GO[id] ? withGo(says, GO[id]) : says;
  }
  $('.r-more', el.rail).dataset.tip = 'Map, Search, ' + ($('.r-entire', el.rail) ? 'Entire, ' : '') + 'Usage, Health and Settings';
}
export function wireMore() {
  $('.r-more', el.rail).addEventListener('click', (e) => openMenu(e.currentTarget, [
    { label: 'Map', tip: ABOUT.map, icon: 'map', href: map() },
    { label: 'Search', tip: 'Find any message by its words', icon: 'search', href: search() },
    ...($('.r-entire', el.rail) ? [{ label: 'Entire', tip: ABOUT.entire, icon: 'branch', href: entire() }] : []),
    { label: 'Usage', tip: ABOUT.usage, icon: 'chart', href: usage() },
    { label: 'Health', tip: ABOUT.health, icon: 'pulse', href: health() },
    { label: 'Settings', tip: ABOUT.settings, icon: 'gear', href: settings() },
  ], { label: 'More pages' }));
}
