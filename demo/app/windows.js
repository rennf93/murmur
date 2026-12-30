/* What lies over the page: layers, confirm windows, once, menus, popovers, tooltips, notices. */
import { $, MOD, el, h, icon, px, reduced, signedOut } from './dom.js';
import { GO, KEY } from './keymap.js';
import { dress } from './confirm-body.js';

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
const shows = (n) => !!n && document.contains(n) && !n.closest('[inert], [hidden]') && n.getClientRects().length > 0
  && n.checkVisibility?.({ visibilityProperty: true }) !== false;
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
  hideTip();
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
  const outside = (e) => { if (![node, anchor, tipEl].some((n) => n.contains(e.target))) closePop(false); };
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
      'aria-checked': radio ? String(!!it.checked) : null, disabled: it.disabled || null, tip: it.tip,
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
/* The tooltip, one for the whole page. `tip` in h() sets its words; an icon button may leave it to its aria-label, and
   text cut with an ellipsis shows itself. */
const WAIT = 350; // before the first one
const WARM = 500; // after one closed, the next needs no wait
const HOLD = 500; // of a finger on a control
const TIPPED = '[data-tip], .icon-btn[aria-label]';
/** A tap on these does something already: a tooltip there needs the finger held. */
const ACTS = 'a[href], button, input, select, textarea, label, summary, [role=button], [role=option], [role=tab], [tabindex="0"],'
  + ' [data-go], .kpi:has(.kpi-go)';
const words = h('span');
const tipEl = h('div', { class: 'tip', role: 'tooltip', id: 'tip', hidden: true }, words);
let tipFor = null;
let tipTimer = 0;
let waiting = null; // pointed at, its tooltip not shown yet
let pointed = false; // shown by the pointer or a finger, not by keyboard focus
let shut = null; // pressed or dismissed: silent until the pointer has left it
let closedAt = -Infinity;
let byKey = false; // the last key moves the focus
let finger = null; // where a touch went down, on what
let holdTimer = 0;
let swallow = false; // the press that follows a held touch
let onTip = false; // the last press was on the tooltip
let watcher = null;
let at = null; // where the pointer was last
let still = null; // where it rested when Escape closed one
let tipBox = null; // what the tooltip stands at: the part of its control one sees

/** The line cut with an ellipsis that `from` stands in, or null. A name's link covers its row, so its own text is looked at. */
function cutLine(from) {
  const inName = from.classList.contains('who-name') && from.querySelector('.clip');
  for (let n = inName || from, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
    if (n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).textOverflow === 'ellipsis') return n.closest('.name-cut') || n;
  }
  return null;
}
// An avatar beside its own name would only say it again.
const named = (n) => !!n.classList.contains('av') && !!n.parentElement?.textContent.includes(n.dataset.tip);
const lineOf = (cut) => cut.dataset.cut || cut.textContent.trim();
const saysAll = (n, cut) => !!n.dataset.tip?.includes(lineOf(cut));
/** A name that is cut shows all of it, whatever else its tooltip says. */
function nameCut(n) {
  const cut = n.classList.contains('who-name') && cutLine(n);
  return !!cut && !saysAll(n, cut);
}
const tipText = (n) => (named(n) || nameCut(n) ? '' : n.dataset.tip) || (n.classList.contains('icon-btn') && n.getAttribute('aria-label'))
  || (cutLine(n) ? lineOf(n) : '');
/** What the pointer is at: a cut line, unless the control around it already says all of it. */
function target(e) {
  const from = e.target;
  if (!from || !from.closest) return null;
  const own = from.closest(TIPPED);
  const cut = cutLine(from);
  if (cut && (!own || (own !== cut && own.contains(cut) && !saysAll(own, cut)))) return cut.closest('.who-name') || cut;
  return own;
}
/** What one sees of a control: of a day its bar, with the number on it; of a name its words, not the cell they stand in. */
function seen(n) {
  const { left, right, top, bottom } = n.getBoundingClientRect();
  if (n.classList.contains('bar')) {
    const bar = n.querySelector('i')?.getBoundingClientRect().top ?? bottom;
    return { left, right, top: bar - (n.dataset.top ? px(16) : 0), bottom };
  }
  if (!n.classList.contains('who-name')) return { left, right, top, bottom };
  const text = document.createRange();
  text.selectNodeContents(n);
  const r = text.getBoundingClientRect();
  return { left: Math.max(left, r.left), right: Math.min(right, r.right), top, bottom };
}
/** Above its control, else below, and never past the window. In a column of pages or people it stands to the right, where it
    covers none of the others; on a phone the rail lies along the bottom. */
function placeTip() {
  const w = tipEl.offsetWidth;
  const hh = tipEl.offsetHeight;
  const entry = el.rail.offsetHeight > el.rail.offsetWidth && tipFor.closest('.rail a, .peer');
  const r = tipBox = seen(entry || tipFor);
  if (entry && r.right + 6 + w <= innerWidth - 8) {
    Object.assign(tipEl.style, { left: r.right + 6 + 'px', transformOrigin: 'left center',
      top: Math.max(8, Math.min((r.top + r.bottom - hh) / 2, innerHeight - hh - 8)) + 'px' });
    return;
  }
  const up = r.top - 6 - hh;
  const below = up < 8 && (r.bottom + 6 + hh <= innerHeight - 8 || innerHeight - r.bottom > r.top);
  Object.assign(tipEl.style, { left: Math.max(8, Math.min((r.left + r.right - w) / 2, innerWidth - w - 8)) + 'px',
    top: Math.max(0, Math.min(below ? r.bottom + 6 : up, innerHeight - hh)) + 'px', transformOrigin: below ? 'top center' : 'bottom center' });
}
/** The page changed under an open tooltip: it follows its control, or goes with it. */
function follow(records) {
  if (!tipFor || records?.every((x) => tipEl.contains(x.target))) return;
  const t = shows(tipFor) ? tipText(tipFor) : '';
  if (!t) { hideTip(); return; }
  if (!tipEl.isConnected) el.main.append(tipEl);
  if (words.textContent !== t) words.textContent = t;
  placeTip();
}
function showTip(n) {
  const t = tipText(n);
  if (!t || !shows(n) || (openedPop && openedPop.anchor === n)) return;
  hideTip();
  tipFor = n;
  // Put there each time: a page that redraws its whole area takes the tooltip with it. Inside the main landmark, it never counts as stray page content.
  el.main.append(tipEl);
  words.textContent = t;
  tipEl.hidden = false;
  // Over the columns of other days: the pointer and a press go through to them.
  tipEl.classList.toggle('through', n.classList.contains('bar'));
  placeTip();
  tipEl.classList.remove('in'); void tipEl.offsetWidth; tipEl.classList.add('in');
  n.setAttribute('aria-describedby', [n.getAttribute('aria-describedby'), 'tip'].filter(Boolean).join(' '));
  if (typeof MutationObserver !== 'function') return;
  watcher ||= new MutationObserver(follow);
  watcher.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
}
export function hideTip() {
  clearTimeout(tipTimer);
  waiting = null;
  if (!tipFor) return;
  watcher?.disconnect();
  const rest = (tipFor.getAttribute('aria-describedby') || '').split(' ').filter((x) => x && x !== 'tip').join(' ');
  if (rest) tipFor.setAttribute('aria-describedby', rest); else tipFor.removeAttribute('aria-describedby');
  tipFor = null;
  tipEl.hidden = true;
  closedAt = Date.now();
}
const within = (v, from, to) => v >= from && v <= to;
/** The pointer on its way from the control to the tooltip: across the 6 px between them, or past a corner where nothing
    else has a tooltip of its own. */
function between(e, other) {
  const a = tipBox;
  const b = tipEl.getBoundingClientRect();
  const wide = within(e.clientX, Math.min(a.left, b.left), Math.max(a.right, b.right));
  const high = within(e.clientY, Math.min(a.top, b.top), Math.max(a.bottom, b.bottom));
  if (!other) return wide && high;
  if (tipEl.classList.contains('through')) return false;
  if (b.left >= a.right) return high && within(e.clientX, a.right - 1, b.left + 1);
  const [from, to] = b.bottom <= a.top ? [b.bottom, a.top] : [a.bottom, b.top];
  return wide && within(e.clientY, from - 1, to + 1);
}
function point(e) {
  if (e.pointerType === 'touch') {
    if (finger && Math.hypot(e.clientX - finger.x, e.clientY - finger.y) > 10) lift();
    return;
  }
  // Closing it uncovers what lies under a resting pointer, and the browser says so: that is not pointing at it.
  if (still && e.clientX === still.x && e.clientY === still.y) return;
  still = null;
  at = { x: e.clientX, y: e.clientY };
  if (tipEl.contains(e.target)) { clearTimeout(tipTimer); waiting = null; return; }
  const n = target(e);
  if (shut && !shut.contains(e.target)) shut = null;
  if ((n && n === tipFor) || (tipFor && between(e, n))) return;
  if (!n || n === shut) {
    clearTimeout(tipTimer);
    waiting = null;
    if (pointed) hideTip();
    return;
  }
  if (n === waiting) return;
  clearTimeout(tipTimer);
  pointed = true;
  if (tipFor || Date.now() - closedAt < WARM) { showTip(n); return; }
  waiting = n;
  tipTimer = setTimeout(() => showTip(n), WAIT);
}
/** The pointer left the window. */
function gone(e) {
  if (e.relatedTarget || e.pointerType === 'touch') return;
  if (pointed) hideTip(); else clearTimeout(tipTimer);
  waiting = null;
  shut = null;
}
function lift() {
  clearTimeout(holdTimer);
  finger = null;
}
function press(e) {
  swallow = false;
  byKey = false;
  onTip = tipEl.contains(e.target);
  if (onTip) return;
  const n = target(e);
  hideTip();
  lift();
  if (e.pointerType !== 'touch') { shut = n; return; }
  // A link keeps the phone's own behaviour.
  if (!n || n.closest('a[href]')) return;
  finger = { n, x: e.clientX, y: e.clientY };
  holdTimer = setTimeout(() => { swallow = true; pointed = true; showTip(n); }, HOLD);
}
function release(e) {
  if (e.pointerType !== 'touch') return;
  const n = finger?.n;
  lift();
  if (n && !swallow && !n.closest(ACTS)) { pointed = true; showTip(n); }
}
function pressed(e) {
  if (tipEl.contains(e.target)) return;
  if (swallow) { swallow = false; e.preventDefault(); e.stopImmediatePropagation(); return; }
  // Enter or Space: a mouse and a finger have closed it on the way down.
  if (e.detail === 0) hideTip();
}
/** Ahead of every other listener: the first Escape closes the tooltip and nothing else. */
function keyed(e) {
  byKey = e.key === 'Tab' || e.key.startsWith('Arrow') || e.key === 'Home' || e.key === 'End';
  swallow = false;
  if (e.key !== 'Escape' || !tipFor) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  shut = tipFor;
  still = at;
  hideTip();
}
function focused(e) {
  const n = byKey && target(e);
  if (!n || !n.matches(':focus-visible')) return;
  pointed = false;
  showTip(n);
}
function blurred(e) {
  if (tipFor && !pointed && !onTip && tipFor.contains(e.target)) hideTip();
}
/** Scrolled, resized or slid aside: it stays with its control while that is in the window. */
function moveTip() {
  if (!tipFor) return;
  const r = tipFor.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) hideTip(); else placeTip();
}
export function wireTips() {
  const on = [['pointerover', point], ['pointermove', point], ['pointerout', gone], ['pointerdown', press], ['pointerup', release],
    ['pointercancel', lift], ['click', pressed], ['keydown', keyed], ['focusin', focused], ['focusout', blurred],
    ['scroll', moveTip], ['transitionend', moveTip], ['contextmenu', (e) => { if (swallow) e.preventDefault(); }]];
  for (const [type, fn] of on) document.addEventListener(type, fn, true);
  window.addEventListener('resize', moveTip);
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
  hideTip();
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
/* confirm dialog: { title, text, confirmLabel, off, check }, red; `body` and `danger`: see confirm-body.js */
export function confirmDialog(o) {
  return new Promise((resolve) => {
    let [ok, open] = [false, true];
    const own = dress(o);
    const show = (x) => {
      el.confirmTitle.textContent = x.title;
      el.confirmText.textContent = x.text || '';
      el.confirmOk.textContent = x.confirmLabel || 'Confirm';
      el.confirmOk.disabled = !!x.off || own.empty();
    };
    show(o);
    el.confirmOk.onclick = async () => {
      if (own.tooSoon()) return;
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
    openLayer(el.confirmLayer, own.field || el.confirmCancel, () => { open = false; resolve(ok); });
    own.place();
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
const go = (to) => [KEY.go, to];
const KEYS = [
  [[KEY.next, KEY.prev], 'Next and previous thread'], [['Enter'], 'Open the focused thread'], [[KEY.pick], 'Select or deselect a thread'],
  [['Shift', 'Click'], 'Select a range of threads'], [[MOD, 'Click'], 'Open a thread or a page in a new tab'],
  [['Shift', KEY.resolve], 'Resolve the selected or open thread'], [['Shift', KEY.archive], 'Archive the selected or open thread'],
  [[KEY.list], 'Hide or show the thread list'], [[KEY.info], 'Hide or show the thread details'],
  [[KEY.reply], 'Reply to the last message'], [[KEY.compose], 'New message'], [[KEY.done], 'Mark the open thread done'],
  [[KEY.pin], 'Pin the open thread, or take the pin off'], [[KEY.waiting], 'Open the next message that waits for you'],
  [[KEY.approve], 'Open the box to approve the newest waiting message'],
  [go(GO.overview), 'Overview'], [go(GO.map), 'Map'], [go(GO.search), 'Search'], [go(GO.chat), 'Chat'], [go(GO.groups), 'Groups'],
  [go(GO.sessions), 'Sessions'], [go(GO.entire), 'Entire', '.r-entire'],
  [go(GO.usage), 'Usage'], [go(GO.health), 'Health'], [go(GO.waiting), 'Waiting on you'], [go(GO.all), 'All threads'],
  [[MOD, 'K'], 'Search and commands'], [[KEY.search], 'Search and commands'], [[KEY.help], 'This dialog'], [['Esc'], 'Close the top layer'],
];
export function openKeys() {
  const shown = KEYS.filter(([, , only]) => !only || document.querySelector(only));
  el.keysList.replaceChildren(...shown.flatMap(([ks, d]) => [h('dt', null, ks.map((k) => h('kbd', { text: k }))), h('dd', { text: d })]));
  openLayer(el.keysLayer, el.keysClose);
}
