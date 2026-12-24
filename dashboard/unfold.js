/* A row that opens in place. What is open, and what was loaded for it, outlives the next paint. */
import { h } from './dom.js';

const open = new Set();
const loaded = new Map();

/** The part that `toggle` opens. `of` is what the answer depends on: when it changes, an open row loads again. */
export function unfold(key, toggle, make, of = '') {
  const box = h('div', { class: 'collapse-in' });
  const fold = h('div', { class: 'collapse' }, box);
  const set = (on) => {
    if (on) {
      if (loaded.get(key)?.of !== of) loaded.set(key, { of, part: make() });
      box.replaceChildren(loaded.get(key).part);
    } else loaded.delete(key);
    fold.classList.toggle('open', on);
    box.inert = !on;
    toggle.setAttribute('aria-expanded', String(on));
  };
  set(open.has(key));
  toggle.addEventListener('click', () => {
    const on = !open.has(key);
    open[on ? 'add' : 'delete'](key);
    set(on);
  });
  return fold;
}
export const opening = (key, head, toggle, make, of) => h('div', { class: 'ask' }, head, unfold(key, toggle, make, of));
