/* The count on the Chat entry of the rail, in the tab title and on the tab icon; the page's name beside it. */
import { $, el, h } from './dom.js';
import { fmtN } from './format.js';
import { ROOT } from './links.js';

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
