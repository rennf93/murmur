/* The small "i" beside a heading or a number: what it means and what to do about it. */
import { h, icon } from './dom.js';
import { openPopover } from './windows.js';

export const why = (title, ...lines) => h('button', { type: 'button', class: 'icon-btn why', 'data-k': 'why:' + title, 'aria-label': 'About ' + title,
  'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: (e) => openPopover(e.currentTarget,
    [h('h3', { text: title }), lines.map((text) => h('p', { text }))], { label: 'About ' + title, cls: 'why-pop' }) }, icon('info', 's'));
