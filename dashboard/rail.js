/* The count on the Chat entry of the rail, in the tab title and on the tab icon. */
import { $, el, h } from './dom.js';
import { fmtN } from './format.js';
import { ROOT } from './links.js';

let count = 0;
export function setCount(n) {
  const link = $('.r-chat', el.rail);
  if (count === n) return;
  count = n;
  const old = $('.rb', link);
  if (old) old.remove();
  if (n) link.append(h('span', { class: 'rb', text: fmtN(n) }));
  document.title = n ? '(' + n + ') murmur' : 'murmur';
  el.favicon.href = ROOT + (n ? 'logo-dot.svg' : 'logo.svg');
}
