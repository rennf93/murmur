/* Theme and density before the first paint: the one blocking script, in <head>.
   Its names (root, mqDark) are used by app.js and the page modules. */
'use strict';

const root = document.documentElement;
const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
let storedTheme = null;
let storedDensity = null;
try { storedTheme = localStorage.getItem('murmur-theme'); storedDensity = localStorage.getItem('murmur-density'); } catch (_) { /* private mode */ }
root.dataset.theme = storedTheme === 'light' || storedTheme === 'dark' ? storedTheme : (mqDark.matches ? 'dark' : 'light');
root.dataset.density = storedDensity === 'compact' ? 'compact' : 'comfortable';
