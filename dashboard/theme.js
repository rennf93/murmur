/* Theme and density before the first paint: the one blocking script, in <head>.
   Its names (root, mqDark) are used by the page modules. */
'use strict';

const root = document.documentElement;
const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
let storedTheme = null;
let storedDensity = null;
try { storedTheme = localStorage.getItem('murmur-theme'); storedDensity = localStorage.getItem('murmur-density'); } catch (_) { /* private mode */ }
root.dataset.theme = storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : (mqDark.matches ? 'dark' : 'light');
root.dataset.density = storedDensity === 'compact' ? 'compact' : 'comfortable';
// What of Chat is folded, or it would be painted open and slide shut. nav.js keeps it from here on.
let storedList = null;
let storedInfo = null;
try { storedList = localStorage.getItem('murmur-list-open'); storedInfo = localStorage.getItem('murmur-info-open'); } catch (_) { /* private mode */ }
root.dataset.list = storedList === '0' ? 'shut' : 'open';
root.dataset.info = storedInfo === '1' || (storedInfo !== '0' && window.matchMedia('(min-width: 1600px)').matches) ? 'open' : 'shut';
// The panel widths the owner chose, in rem: app.css holds their limits, and edge.js keeps them.
for (const name of ['list', 'info', 'conv', 'map']) {
  let kept = null;
  try { kept = localStorage.getItem('murmur-w-' + name); } catch (_) { /* private mode */ }
  if (kept && Number.isFinite(Number(kept))) root.style.setProperty('--w-' + name, Number(kept) + 'rem');
}
