/* What lies over the page: layers, confirm windows, once, menus, popovers, tooltips, notices. */
import { $, MOD, el, h, icon, reduced, signedOut } from './dom.js';

/** Onto the clipboard, with a notice; the button pressed, if there is one, turns into a check for a moment. */
export function copyText(text, label, btn) {
  const done = () => {
    toast('Copied ' + (label || text));
    if (!btn) return;
    btn.classList.add('done');
    setTimeout(() => btn.classList.remove('done'), 1600);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => toast('Copy failed', 'err'));
  else {
    const was = document.activeElement;
    const ta = h('textarea', { 'aria-hidden': 'true' }); ta.value = text; document.body.append(ta); ta.select();
    try { if (!document.execCommand('copy')) throw new Error('refused'); done(); } catch (_) { toast('Copy failed', 'err'); }
    ta.remove();
    if (was && was.focus) was.focus();
  }
}
/** The copy button, the same everywhere. value: the text, or what makes it when pressed. */
export const copyBtn = (what, value) => h('button', { type: 'button', class: 'icon-btn sm copy', 'data-k': 'copy-' + what, 'aria-label': 'Copy ' + what,
  onclick: (e) => copyText(typeof value === 'function' ? value() : value, what, e.currentTarget) }, icon('copy', 's'), icon('check', 's'));
export function toast(msg, kind, action) {
  if (signedOut()) return;
  const t = h('div', { class: 'toast' + (kind === 'err' ? ' err' : '') }, icon(kind === 'err' ? 'alert' : kind === 'info' ? 'message' : 'check', 's'),
    h('span', { text: msg }),
    action ? h(action.href ? 'a' : 'button', { href: action.href || null, type: action.href ? null : 'button', class: 'toast-act',
      onclick: () => { t.remove(); if (action.run) action.run(); }, text: action.label }) : null);
  clearDock();
  el.toasts.append(t);
  const passing = el.toasts.querySelectorAll('.toast:not(.sticky)');
  if (passing.length > 2) passing[0].remove();
  setTimeout(() => t.remove(), kind === 'err' || action ? 8000 : 3500);
}
/** How far from the bottom a notice has to stay to clear the message box. */
export function clearDock() {
  const dock = $('.dock', el.view);
  const top = dock && dock.offsetParent ? dock.getBoundingClientRect().top : 0;
  if (top) el.toasts.style.setProperty('--dock', Math.round(window.innerHeight - top + 8) + 'px'); else el.toasts.style.removeProperty('--dock');
}
export function announce(msg) { el.live.textContent = ''; setTimeout(() => { el.live.textContent = msg; }, 30); }
export let openedPop = null;
/** On screen and able to take the focus. */
const shows = (n) => !!n && document.contains(n) && !n.closest('[inert], [hidden]') && n.getClientRects().length > 0;
/** The control focus goes back to: itself, the same one painted again since, else the page's first action. */
function comeBack(node) {
  const k = node && node.dataset && node.dataset.k;
  const first = (sel) => [...el.main.querySelectorAll(sel)].find(shows);
  const to = shows(node) ? node : (k && first('[data-k="' + CSS.escape(k) + '"]')) || first('.ph .btn-primary') || el.main;
  to.focus({ preventScroll: true });
}
/** True while the owner is still where this was asked: the same page, the same window. */
export const here = (node) => node.isConnected && !node.closest('[hidden], .layer:not(.open)');
/** One at a time: a second press while the first is being answered does nothing. */
export function once(fn) {
  let busy = false;
  return async (...args) => {
    if (busy) return;
    busy = true;
    try { return await fn(...args); } finally { busy = false; }
  };
}
export function closePop(restore) {
  const p = openedPop;
  if (!p) return;
  openedPop = null;
  document.removeEventListener('mousedown', p.outside, true);
  window.removeEventListener('resize', p.away);
  if (p.anchor.tagName === 'BUTTON') p.anchor.setAttribute('aria-expanded', 'false');
  p.node.classList.add('out');
  setTimeout(() => p.node.remove(), reduced ? 0 : 90);
  if (restore) comeBack(p.anchor);
  if (p.onClose) p.onClose();
}
function placePop(node, anchor, align) {
  node.style.visibility = 'hidden';
  (anchor.closest('.layer') || el.main || document.body).append(node);
  const r = anchor.getBoundingClientRect();
  const w = node.offsetWidth;
  const hh = node.offsetHeight;
  let top = r.bottom + 6;
  let side = 'bottom';
  if (top + hh > innerHeight - 8) { if (r.top - 6 - hh > 8) { top = r.top - 6 - hh; side = 'top'; } else top = Math.max(8, innerHeight - 8 - hh); }
  const left = Math.max(8, Math.min(align === 'end' ? r.right - w : r.left, innerWidth - w - 8));
  Object.assign(node.style, { top: top + 'px', left: left + 'px', transformOrigin: (side === 'top' ? 'bottom ' : 'top ') + (align === 'end' ? 'right' : 'left'),
    visibility: '' });
  node.dataset.side = side;
}
/** Show `node` next to `anchor`. One at a time; outside click, Esc, resize close it and focus goes back. */
function openPop(node, anchor, o = {}) {
  if (openedPop && openedPop.anchor === anchor) { closePop(true); return null; }
  closePop(false);
  placePop(node, anchor, o.align);
  if (anchor.tagName === 'BUTTON') anchor.setAttribute('aria-expanded', 'true');
  const outside = (e) => { if (!node.contains(e.target) && !anchor.contains(e.target)) closePop(false); };
  const away = () => closePop(false);
  document.addEventListener('mousedown', outside, true);
  window.addEventListener('resize', away);
  openedPop = { node, anchor, outside, away, onClose: o.onClose, menu: !!o.menu };
  return node;
}
/** items: { label, sub, icon, dot, checked (radio, or with many one of several), danger, disabled, kbd, href or run } or { sep: true } */
export function openMenu(anchor, items, o = {}) {
  const node = h('div', { class: 'menu', role: 'menu', 'aria-label': o.label || null });
  items.forEach((it) => {
    if (it.sep) { node.append(h('div', { class: 'menu-sep', role: 'separator' })); return; }
    const radio = it.checked != null;
    const link = it.href && !it.disabled;
    node.append(h(link ? 'a' : 'button', { href: link ? it.href : null, type: link ? null : 'button', class: 'mi' + (it.danger ? ' danger' : ''),
      role: radio ? (it.many ? 'menuitemcheckbox' : 'menuitemradio') : 'menuitem', tabindex: '-1',
      'aria-checked': radio ? String(!!it.checked) : null, disabled: it.disabled || null,
      onclick: () => { closePop(true); if (it.run) it.run(); } },
      it.dot ? h('i', { class: 'mdot k-' + it.dot }) : it.icon ? icon(it.icon, 's') : null,
      h('span', { class: 'mi-t' }, h('span', { class: 'mi-l', text: it.label }), it.sub ? h('span', { class: 'mi-s', text: it.sub }) : null),
      it.kbd ? h('kbd', { text: it.kbd }) : null,
      it.checked ? icon('check', 's mi-ck') : null));
  });
  if (!openPop(node, anchor, { align: o.align, menu: true })) return;
  const live = [...node.querySelectorAll('.mi:not(:disabled)')];
  (node.querySelector('[aria-checked="true"]') || live[0] || node).focus({ preventScroll: true });
}
let taBuf = '';
let taTimer = 0;
/** Keys for the open menu (arrows, Home/End, type-ahead, Esc, Tab). Returns true when consumed. */
export function menuKeys(e) {
  const p = openedPop;
  if (!p) return false;
  if (e.key === 'Escape') { e.preventDefault(); closePop(true); return true; }
  if (!p.menu) return false;
  const live = [...p.node.querySelectorAll('.mi:not(:disabled)')];
  const i = live.indexOf(document.activeElement);
  let n = null;
  if (e.key === 'ArrowDown') n = live[(i + 1) % live.length];
  else if (e.key === 'ArrowUp') n = live[(i - 1 + live.length) % live.length];
  else if (e.key === 'Home') n = live[0];
  else if (e.key === 'End') n = live[live.length - 1];
  else if (e.key === ' ' && i >= 0 && live[i].href) { e.preventDefault(); live[i].click(); return true; }
  else if (e.key === 'Tab') { closePop(false); return false; }
  else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && e.key !== ' ') {
    taBuf += e.key.toLowerCase();
    clearTimeout(taTimer); taTimer = setTimeout(() => { taBuf = ''; }, 600);
    const from = taBuf.length === 1 ? i + 1 : i;
    n = live.slice(from).concat(live.slice(0, from)).find((b) => b.textContent.trim().toLowerCase().startsWith(taBuf)) || null;
  } else return false;
  e.preventDefault();
  if (n) n.focus({ preventScroll: true });
  return true;
}
/** A free-form popover (role=dialog) holding arbitrary controls. */
export function openPopover(anchor, kids, o = {}) {
  const node = h('div', { class: 'menu pop' + (o.cls ? ' ' + o.cls : ''), role: 'dialog', tabindex: '-1', 'aria-label': o.label }, kids);
  if (!openPop(node, anchor, o)) return;
  // A list is read first: focus starts on the panel, Tab goes into it.
  ((o.cls !== 'tv-pop' && node.querySelector('textarea, input, button')) || node).focus({ preventScroll: true });
}
/* Tooltip: icon buttons carry data-tip (or just an aria-label); shown on hover after a beat and at once on keyboard focus. */
const tipEl = h('div', { class: 'tip', role: 'tooltip', id: 'tip', hidden: true });
let tipFor = null;
let tipTimer = 0;
const tipText = (n) => n.dataset.tip || (n.classList.contains('icon-btn') ? n.getAttribute('aria-label') : null);
function showTip(n) {
  const t = tipText(n);
  if (!t || (openedPop && openedPop.anchor === n)) return;
  tipFor = n;
  // Put there each time: a page that redraws its whole area takes the tooltip with it. Inside the main landmark, it never counts as stray page content.
  el.main.append(tipEl);
  tipEl.textContent = t;
  tipEl.hidden = false;
  const r = n.getBoundingClientRect();
  const w = tipEl.offsetWidth;
  const below = r.top < 44;
  Object.assign(tipEl.style, { left: Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8)) + 'px',
    top: (below ? r.bottom + 6 : r.top - tipEl.offsetHeight - 6) + 'px', transformOrigin: below ? 'top center' : 'bottom center' });
  tipEl.classList.remove('in'); void tipEl.offsetWidth; tipEl.classList.add('in');
  n.setAttribute('aria-describedby', 'tip');
}
export function hideTip() {
  clearTimeout(tipTimer);
  if (tipFor) tipFor.removeAttribute('aria-describedby');
  tipFor = null;
  tipEl.hidden = true;
}
export function wireTips() {
  const target = (e) => e.target.closest && e.target.closest('[data-tip], .icon-btn[aria-label]');
  document.addEventListener('mouseover', (e) => {
    const n = target(e);
    if (!n || n === tipFor) return;
    hideTip();
    tipTimer = setTimeout(() => showTip(n), 350);
  });
  document.addEventListener('mouseout', (e) => { const n = target(e); if (n && !n.contains(e.relatedTarget)) hideTip(); });
  document.addEventListener('focusin', (e) => { const n = target(e); if (n && n.matches(':focus-visible')) showTip(n); else hideTip(); });
  document.addEventListener('focusout', hideTip);
  document.addEventListener('mousedown', hideTip, true);
  document.addEventListener('scroll', hideTip, true);
  // Any single-line value cut with an ellipsis (names, paths, subjects) shows its full text as a native title on hover.
  document.addEventListener('mouseover', (e) => {
    if (!e.target.closest || e.target.closest('[title], [data-tip]')) return;
    for (let n = e.target, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
      if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).textOverflow === 'ellipsis') { n.title = n.textContent.trim(); return; }
    }
  });
}
export const layers = [];
let moves = 0; // how often the owner went somewhere
export function moved() { moves++; }
export function openLayer(layer, focusEl, onClose) {
  if (layers.some((l) => l.el === layer)) return;
  closePop(false); hideTip();
  layer.hidden = false;
  void layer.offsetWidth;
  layer.classList.add('open');
  layers.push({ el: layer, opener: document.activeElement, onClose });
  if (focusEl) focusEl.focus();
}
export function closeLayer(layer) {
  const i = layers.findIndex((l) => l.el === layer);
  if (i < 0) return;
  const [l] = layers.splice(i, 1);
  layer.classList.remove('open');
  setTimeout(() => { if (!layers.some((x) => x.el === layer)) layer.hidden = true; }, reduced ? 0 : 260);
  if (l.opener && l.opener !== document.body) comeBack(l.opener);
  if (l.onClose) l.onClose();
}
export function trapTab(e, layer) {
  const f = [...layer.querySelectorAll('button:not([disabled]), input, textarea, [tabindex="0"]')].filter((n) => !n.closest('[hidden]')
    && n.offsetParent !== null);
  if (!f.length) return;
  const first = f[0];
  const last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}
/* confirm dialog (destructive actions) */
export function confirmDialog(o) {
  return new Promise((resolve) => {
    let ok = false;
    let open = true;
    const show = (x) => {
      el.confirmTitle.textContent = x.title;
      el.confirmText.textContent = x.text;
      el.confirmOk.textContent = x.confirmLabel || 'Confirm';
      el.confirmOk.disabled = !!x.off;
    };
    show(o);
    el.confirmOk.onclick = async () => {
      if (o.check) {
        el.confirmOk.disabled = true;
        let now;
        try { now = await o.check(); } catch (e) { toast(e.message, 'err'); el.confirmOk.disabled = false; return; }
        if (!open) return;
        if (now) { show(now); el.confirmCancel.focus(); return; }
        el.confirmOk.disabled = false;
      }
      ok = true; closeLayer(el.confirmLayer);
    };
    el.confirmCancel.onclick = () => closeLayer(el.confirmLayer);
    openLayer(el.confirmLayer, el.confirmCancel, () => { open = false; resolve(ok); });
  });
}
/**
 * The window before what cannot be undone. read() says what it would do now:
 * { id, title, text, confirmLabel, off }. It is read again on the press; if it is
 * not what the window said, the window stays and shows that instead. Resolves to
 * what was agreed to, or null.
 */
export async function confirmFresh(read) {
  return (await ask(read)) || null;
}
// One at a time, from the press until the window closes: two confirm windows would share one set of buttons.
const ask = once(async (read) => {
  const said = (x) => JSON.stringify([x.id, x.title, x.text, x.off]);
  const at = moves;
  const open = layers.length;
  let seen = await read();
  // The owner has gone elsewhere or opened something else: no window over that.
  if (at !== moves || layers.length > open) return null;
  const ok = await confirmDialog(Object.assign({}, seen, {
    check: async () => {
      const now = await read();
      if (said(now) === said(seen)) return null;
      seen = now;
      return Object.assign({}, now, { text: now.text + ' This changed while the window was open.' });
    },
  }));
  return ok ? seen : null;
});
/* shortcuts dialog */
const KEYS = [
  [['j', 'k'], 'Next and previous thread'], [['Enter'], 'Open the focused thread'], [['x'], 'Select or deselect a thread'],
  [['Shift', 'Click'], 'Select a range of threads'], [[MOD, 'Click'], 'Open a thread or a page in a new tab'],
  [['Shift', 'R'], 'Resolve the selected or open thread'], [['Shift', 'E'], 'Archive the selected or open thread'],
  [['['], 'Hide or show the thread list'], [[']'], 'Hide or show the thread details'],
  [['r'], 'Reply to the last message'], [['c'], 'New message'], [['e'], 'Mark the open thread done'], [['a'], 'Approve the newest waiting message'],
  [['g', 'o'], 'Overview'], [['g', 'm'], 'Map'], [['g', 'f'], 'Search'], [['g', 'c'], 'Chat'], [['g', 'r'], 'Groups'],
  [['g', 's'], 'Sessions'], [['g', 'u'], 'Usage'],
  [['g', 'h'], 'Health'], [['g', 'w'], 'Waiting on you'], [['g', 'a'], 'All threads'],
  [[MOD, 'K'], 'Search and commands'], [['/'], 'Search and commands'], [['?'], 'This dialog'], [['Esc'], 'Close the top layer'],
];
export function openKeys() {
  el.keysList.replaceChildren(...KEYS.flatMap(([ks, d]) => [h('dt', null, ks.map((k) => h('kbd', { text: k }))), h('dd', { text: d })]));
  openLayer(el.keysLayer, el.keysClose);
}
