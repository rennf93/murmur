/* The rail: one link per page, and the counts on them. */
import { $, el, h, icon } from './dom.js';
import { fmtN } from './format.js';
import { PAGES, chatHash, chatPage, go, page } from './nav.js';

/* rail: one link per page, the last one at the bottom */
const counts = new Map();
let settingsPage;
/** The page at the foot of the rail: handed in. */
export function atFoot(p) { settingsPage = p; }
export function buildRail() {
  el.railOn = h('i', { class: 'rail-on', 'aria-hidden': 'true' });
  for (const p of PAGES.filter((x) => !x.parent)) {
    p.link = h('a', { href: '#/' + p.id, class: 'r-' + p.id }, icon(p.icon), h('span', { text: p.label }));
    p.link.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
      e.preventDefault();
      // Chat opens where it was left; a second click on it, when it is shown, goes to the list.
      go(p === chatPage && page !== chatPage ? chatHash : '#/' + p.id);
    });
    if (p === settingsPage) el.rail.append(h('span', { class: 'sp' }));
    el.rail.append(p.link);
  }
}
export function paintRail() {
  const on = page.parent || page.id;
  for (const p of PAGES.filter((x) => !x.parent)) {
    if (p.id === on) { p.link.setAttribute('aria-current', 'page'); p.link.prepend(el.railOn); } else p.link.removeAttribute('aria-current');
  }
}
/** The number on a rail entry, also in the tab title, with a dot on the tab icon. */
export function setCount(id, n, bad = false) {
  const p = PAGES.find((x) => x.id === id);
  if (!p || !p.link || counts.get(id) === n) return;
  counts.set(id, n);
  const old = $('.rb', p.link);
  if (old) old.remove();
  if (n) p.link.append(h('span', { class: 'rb' + (bad ? ' bad' : ''), text: fmtN(n) }));
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  document.title = total ? '(' + total + ') murmur' : 'murmur';
  el.favicon.href = total ? 'logo-dot.svg' : 'logo.svg';
}
