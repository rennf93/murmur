/* Theme and density before the first paint: the one blocking script, in <head>.
   Its names (root, mqDark, lsGet, lsSet, prefs) are used by app.js and the page modules. */
'use strict';

/* ---------- theme (runs before first paint; this script is in <head>) ---------- */
const root = document.documentElement;
const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
let storedTheme = null;
try { storedTheme = localStorage.getItem('murmur-theme'); } catch (_) { /* private mode */ }
root.dataset.theme = storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : (mqDark.matches ? 'dark' : 'light');
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* private mode */ } };
// Local preferences: density, composer defaults, sidebar. Theme keeps its own key above.
const prefs = {
  density: lsGet('murmur-density') === 'compact' ? 'compact' : 'comfortable',
  mode: ['push', 'notify', 'silent'].includes(lsGet('murmur-mode')) ? lsGet('murmur-mode') : 'push',
  send: lsGet('murmur-send') === 'enter' ? 'enter' : 'mod',
  offline: lsGet('murmur-offline') === '1',
};
root.dataset.density = prefs.density;
