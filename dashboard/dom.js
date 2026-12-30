/* Elements, icons and small DOM helpers. */

export const $ = (s, r = document) => r.querySelector(s);
/** A name whose end stays readable when there is no room: it is cut before its last part. */
export function cutName(name) {
  const i = Math.max(name.lastIndexOf('-'), name.lastIndexOf(' '));
  const part = (text) => h('span', { 'aria-hidden': 'true', text });
  // A screen reader would read the two parts as two words: it gets the whole name once.
  return h('b', { class: 'name-cut', 'data-cut': name }, part(i > 0 ? name.slice(0, i) : name), i > 0 ? part(name.slice(i)) : null,
    h('span', { class: 'sr-only', text: name }));
}
/** A click that asks for a new tab or window: the link does that itself. */
export const elsewhere = (e) => !!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button);
export const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? 'Cmd' : 'Ctrl';
/** Element builder. attrs: class, text, onX handlers, style (CSSOM), everything else is an attribute. */
export function h(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'style') Object.assign(node.style, v);
      else if (k === 'tip') node.dataset.tip = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  add(node, kids);
  return node;
}
function add(node, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(node, k);
    else node.append(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
  }
}
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const typing = (t) => !!(t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]'));
const ICONS = {
  home: 'M4 13h7V4H4zM13 20h7v-9h-7zM13 4v4h7V4zM4 20h7v-4H4z',
  pulse: 'M3 12h4l3-8 4 16 3-8h4',
  map: 'M6 6.5 11 13M13 14l5-7M7.5 6h9M6 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM18 3.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM12 12.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  branch: 'M6 3v12M18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 9a9 9 0 0 1-9 9',
  chart: 'M4 20h16M7 16v-5M12 16V6M17 16v-8',
  search: 'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM21 21l-4.3-4.3',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  plus: 'M12 5v14M5 12h14',
  x: 'M18 6 6 18M6 6l12 12',
  download: 'M12 3v12M7 11l5 5 5-5M5 21h14',
  left: 'M15 18l-6-6 6-6',
  right: 'M9 18l6-6-6-6',
  down: 'M6 9l6 6 6-6',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  check: 'M20 6 9 17l-5-5',
  check2: 'M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16',
  reply: 'M9 17l-5-5 5-5M4 12h12a4 4 0 0 1 4 4v2',
  pin: 'M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.7l-1.8-.9A2 2 0 0 1 15 10.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z',
  copy: 'M8 8h12v12H8zM16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3',
  inbox: 'M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13l3.5 7v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z',
  message: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  users: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  alert: 'M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01',
  keyboard: 'M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10',
  offline: 'M2 8.8a15 15 0 0 1 4-2.7M22 8.8a15 15 0 0 0-10-3.8M5 12.9a10 10 0 0 1 5-2.6M19 12.9a10 10 0 0 0-2.4-2M8.5 16.4a5 5 0 0 1 7 0M12 20h.01M2 2l20 20',
  down2: 'M12 5v14M19 12l-7 7-7-7',
  trash: 'M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6',
  userplus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM19 8v6M22 11h-6',
  clip: 'M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6',
  send: 'M22 2 11 13M22 2l-7 20-4-9-9-4z',
  broom: 'M19 3 11 11M14 8l2 2M3 21l4-9 5 5-9 4zM7 12l5 5',
  screen: 'M3 4h18v12H3zM8 21h8M12 16v5',
  pencil: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  dots: 'M5 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM19 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
  bolt: 'M13 2 3 14h9l-1 8 10-12h-9z',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
  belloff: 'M13.7 21a2 2 0 0 1-3.4 0M18.6 13A17 17 0 0 1 18 8a6 6 0 0 0-9.3-5M6.3 6.3A6 6 0 0 0 6 8c0 7-3 9-3 9h14M2 2l20 20',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  tag: 'M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8zM7 7h.01',
  filter: 'M3 5h18l-7 8v6l-4 2v-8z',
  archive: 'M21 8v13H3V8M1 3h22v5H1zM10 12h4',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  undo: 'M3 7v6h6M3 13a9 9 0 1 0 3-7.7L3 8',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.01',
  ccheck: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  panell: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM9 4v16',
  panelr: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM15 4v16',
};
const SVGNS = 'http://www.w3.org/2000/svg';
export function icon(name, cls) {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.75');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'i' + (cls ? ' ' + cls : ''));
  const p = document.createElementNS(SVGNS, 'path');
  p.setAttribute('d', ICONS[name]);
  s.append(p);
  return s;
}
export function hydrateIcons(scope) {
  scope.querySelectorAll('[data-icon]').forEach((n) => { n.replaceChildren(icon(n.dataset.icon)); n.removeAttribute('data-icon'); n.classList.add('ic'); });
}
export const el = {};
export const signedOut = () => !el.signin.hidden;
/** A count that changed rolls into place; the first one seen never does. */
const lastNum = new Map();
export function rolls(n, k) {
  const v = n.textContent;
  if (lastNum.has(k) && lastNum.get(k) !== v) n.classList.add('roll');
  lastNum.set(k, v);
  return n;
}
export function empty(ic, title, line, action) {
  return h('div', { class: 'empty fade-in' },
    h('span', { class: 'empty-ic' }, icon(ic, 'l')),
    h('p', { class: 'empty-t', text: title }),
    line ? h('p', { class: 'empty-l', text: line }) : null,
    action ? h('button', { type: 'button', class: 'btn btn-outline btn-s', onclick: action.run, text: action.label, tip: action.tip }) : null);
}
/** What `n` px of a usual screen are on this one: sizes follow the root's font. */
export const px = (n) => (n / 16) * parseFloat(getComputedStyle(document.documentElement).fontSize);
export const sk = (w, hgt, extra) => h('div', { class: 'sk', style: Object.assign({ height: hgt, width: w }, extra || {}) });
export const skRow = () => h('div', { class: 'sk-row' }, sk('70%', '0.875rem'), sk('45%', '0.75rem'));
export const skPeer = () => h('div', { class: 'sk-peer' }, sk('1.75rem', '1.75rem', { borderRadius: '50%' }), sk('60%', '0.75rem'));
export const skCard = () => h('div', { class: 'sk-card' }, sk('30%', '0.875rem'), sk('90%', '0.75rem'), sk('75%', '0.75rem'), sk('40%', '0.75rem'));
export const nearBottom = (s) => s.scrollHeight - s.scrollTop - s.clientHeight < 140;
export function radioGroup(options, value, onChange, label, cls) {
  const wrap = h('div', { class: 'pills' + (cls ? ' ' + cls : ''), role: 'radiogroup', 'aria-label': label });
  const btns = options.map((o) => h('button', { type: 'button', class: 'pill', role: 'radio', text: o.label, tip: o.tip }));
  const paint = (v) => btns.forEach((b, i) => {
    const on = options[i].value === v;
    b.setAttribute('aria-checked', String(on));
    b.setAttribute('tabindex', on ? '0' : '-1');
  });
  btns.forEach((b, i) => {
    b.addEventListener('click', () => { paint(options[i].value); onChange(options[i].value); });
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const j = (i + d + options.length) % options.length;
      paint(options[j].value); onChange(options[j].value); btns[j].focus();
    });
  });
  wrap.append(...btns);
  paint(value);
  wrap.set = paint;
  return wrap;
}
/** Grow to fit, animating the height change (the CSS transition on .grow does the tween). */
export function autogrow(ta, max = px(320)) {
  const prev = ta.offsetHeight;
  ta.style.transition = 'none';
  ta.style.height = 'auto';
  const next = Math.min(ta.scrollHeight + 2, max);
  ta.style.height = prev + 'px';
  void ta.offsetHeight;
  ta.style.transition = '';
  ta.style.height = next + 'px';
  ta.style.overflowY = ta.scrollHeight + 2 > max ? 'auto' : 'hidden';
}
/** The list row that has the focus, or the bar over it. */
export const focusedRow = () => document.activeElement?.closest?.('#threadlist-wrap [data-id], #threadlist-wrap [data-pin-thread]') ?? null;
/** Its thread. A pinned message's row is no thread row: it carries its thread apart. */
export const rowThread = (row) => Number(row.dataset.pinThread || row.dataset.id);
