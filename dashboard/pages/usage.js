/* Usage: its parts are not built yet. */
import { h } from '../dom.js';
import { onRedraw, state } from '../state.js';
import { restartNote, skeleton } from '../rows.js';
import { start } from '../frame.js';

let body = null;
const paint = () => body?.replaceChildren(state.health?.version === null ? restartNote() : skeleton());
onRedraw('health', paint);
start({
  id: 'usage',
  open(host) {
    body = h('div');
    host.replaceChildren(h('div', { class: 'page-in' },
      h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'What your sessions spend, and what murmur spares them.' }))), body));
    paint();
  },
  refresh() {},
});
