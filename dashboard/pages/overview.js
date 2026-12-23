/* Overview: what needs the owner. Its parts are not built yet. */
import { h } from '../dom.js';
import { skeleton } from '../rows.js';
import { start } from '../frame.js';

start({
  id: 'overview',
  open(host) {
    host.replaceChildren(h('div', { class: 'page-in' },
      h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'What needs you, and what is going on.' }))), skeleton()));
  },
  refresh() {},
});
