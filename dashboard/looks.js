/* The theme: the switch and how a change spreads. */
import { $, el, icon, reduced } from './dom.js';
import { lsSet, themePref } from './prefs.js';
import { setThemeDark } from './store.js';

/* settings sheet */
export function setThemePref(v) {
  lsSet('murmur-theme', v === 'system' ? null : v);
  const next = v === 'system' ? (mqDark.matches ? 'dark' : 'light') : v;
  const set = () => { root.dataset.theme = next; paintTheme(); };
  if (next === root.dataset.theme) { set(); return; }
  spread(set);
}
export function paintTheme() {
  const dark = root.dataset.theme === 'dark';
  setThemeDark(dark);
  el.themeBtn.replaceChildren(icon(dark ? 'sun' : 'moon'));
  el.themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  const tp = $('[role="radiogroup"][aria-label="Theme"]');
  if (tp && tp.set) tp.set(themePref());
}
/* While a view transition runs Chrome hands every click to the root: end it and press what was under the pointer. */
let moving = null;
export function lands(t) {
  moving = t;
  t.finished.catch(() => {}).then(() => { if (moving === t) moving = null; });
}
export function clickThrough(e) {
  const t = moving;
  if (!t || e.target !== root) return;
  t.skipTransition();
  t.finished.catch(() => {}).then(() => {
    const at = document.elementFromPoint(e.clientX, e.clientY);
    const hit = at && at.closest('button, a[href], input, textarea, [role="option"]');
    if (hit) { hit.focus(); hit.click(); }
  });
}
/** A change of theme spreads from the control that asked for it. */
function spread(change) {
  if (reduced || !document.startViewTransition || root.classList.contains('theme-wave')) { change(); return; }
  const at = (document.activeElement && document.activeElement !== document.body && document.activeElement.offsetParent ? document.activeElement
    : el.themeBtn).getBoundingClientRect();
  root.style.setProperty('--tx', (at.left + at.width / 2) + 'px');
  root.style.setProperty('--ty', (at.top + at.height / 2) + 'px');
  root.classList.add('theme-wave');
  const t = document.startViewTransition(change);
  lands(t);
  t.ready.catch(() => {});
  t.finished.catch(() => {}).then(() => root.classList.remove('theme-wave'));
}
export function toggleTheme() {
  spread(() => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('murmur-theme', root.dataset.theme); } catch (_) { /* ignore */ }
    paintTheme();
  });
}
