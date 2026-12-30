/* A handle on the edge of a side panel: a drag gives any width, a click wide and back, and it has the keys of a separator. */
import { h, px } from './dom.js';
import { lsGet, lsSet } from './prefs.js';

// In rem, as the clamps of app.css that hold them. keep: what stays for the messages. vw: a share of the window.
// side: 1 where the handle is at the panel's right, -1 at its left. No kept width is the usual one, which CSS says.
export const PANELS = {
  list: { label: 'Width of the thread list', side: 1, least: 15, most: 40, vw: 36 },
  info: { label: 'Width of the details', side: -1, least: 15, most: 40, keep: 24 },
  conv: { label: 'Width of the conversation', side: -1, least: 22, most: 60, keep: 24 },
  map: { label: 'Width of the list beside the map', side: -1, least: 18, most: 40, vw: 45 },
};
/** A pointer that moved less than this many px pressed, and did not drag. */
const PRESS = 4;
const round = (rem) => Math.round(rem * 100) / 100;
/** The most it is shown at now; window and room in rem. A panel that lies over the messages keeps nothing for them. */
export function mostNow(p, windowRem, roomRem, over) {
  const room = p.vw ? (windowRem * p.vw) / 100 : roomRem - (over ? 0 : p.keep);
  return Math.max(p.least, Math.min(p.most, room));
}
export const within = (width, p, most) => round(Math.min(most, Math.max(p.least, width)));
/** A click: from the usual width to the widest, from any other back to the usual one. */
export const pressed = (kept, p) => (kept === null ? p.most : null);
/** What a key asks for: a width, 'press', or null for a key that is not the handle's. */
export function keyed(key, shift, now, p, most) {
  if (key === 'Enter') return 'press';
  const step = (shift ? 4 : 1) * p.side;
  const to = { ArrowRight: now + step, ArrowLeft: now - step, Home: p.least, End: most }[key];
  return to === undefined ? null : within(to, p, most);
}

/** The pointer's part: a drag sets the width, a press without one flips it. */
function dragging(node, p, { width, most, kept, show, keep }) {
  let drag = null;
  const done = () => {
    drag = null;
    delete document.documentElement.dataset.edging;
    removeEventListener('keydown', escape, true);
  };
  const back = () => {
    if (!drag) return;
    show(drag.was);
    done();
  };
  // Ahead of the page: Escape would close what is under the pointer too.
  const escape = (e) => {
    if (e.key !== 'Escape' || !drag) return;
    e.preventDefault();
    e.stopPropagation();
    back();
  };
  node.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    e.preventDefault();
    node.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, from: width(), was: kept(), to: null };
    addEventListener('keydown', escape, true);
  });
  node.addEventListener('pointermove', (e) => {
    if (!drag || (drag.to === null && Math.abs(e.clientX - drag.x) < PRESS)) return;
    document.documentElement.dataset.edging = '';
    drag.to = within(drag.from + (p.side * (e.clientX - drag.x)) / px(16), p, most());
    show(drag.to);
  });
  node.addEventListener('pointerup', () => {
    if (!drag) return;
    keep(drag.to ?? pressed(drag.was, p));
    done();
  });
  // Also when it is cut off without a pointerup or pointercancel; after a pointerup there is nothing left to take back.
  node.addEventListener('lostpointercapture', back);
}

export function edge(name, panel) {
  const p = PANELS[name];
  const store = 'murmur-w-' + name;
  const node = h('span', { class: 'edge edge-' + name, role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': p.label,
    'aria-controls': panel.id });
  const rem = () => px(16);
  const width = () => panel.getBoundingClientRect().width / rem();
  const most = () => mostNow(p, innerWidth / rem(), (panel.closest('.tv-host')?.getBoundingClientRect().width ?? innerWidth) / rem(),
    !window.matchMedia('(min-width: 1280px)').matches);
  const kept = () => {
    const found = Number(lsGet(store) || NaN);
    return Number.isFinite(found) ? found : null;
  };
  const show = (to) => {
    const { style } = document.documentElement;
    if (to === null) style.removeProperty('--w-' + name); else style.setProperty('--w-' + name, to + 'rem');
  };
  const keep = (to) => { show(to); lsSet(store, to); };
  // Folds, the window and the drag itself change the width: what is said follows what is drawn.
  const say = () => {
    for (const [key, value] of [['min', p.least], ['max', most()], ['now', width()]]) node.setAttribute('aria-value' + key, String(Math.round(value)));
  };
  new ResizeObserver(say).observe(panel);
  // A wider window raises the most without changing the panel.
  const follow = () => { if (node.isConnected) say(); else window.removeEventListener('resize', follow); };
  window.addEventListener('resize', follow);

  dragging(node, p, { width, most, kept, show, keep });
  node.addEventListener('keydown', (e) => {
    const to = keyed(e.key, e.shiftKey, width(), p, most());
    if (to === null) return;
    e.preventDefault();
    // At a limit of a small window a key changes nothing on screen: the wider choice that is kept stays.
    if (to === 'press') keep(pressed(kept(), p)); else if (Math.abs(to - width()) >= 0.1) keep(to);
  });
  return node;
}
