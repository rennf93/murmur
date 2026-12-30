/* News waits while something is pressed: a browser makes a click only where press and release meet the same control, and news redraws controls. */
const LONGEST = 5000; // a release can get lost, for example in another window
const TEXT = 'textarea, input:not([type="checkbox"], [type="radio"])'; // a space typed there makes no click
const CLICK = 300; // how long after the release a phone may still take to make the click
/** While something is pressed, what resolves right after it. */
export let held = null;
let end;
let soon;
let last;
const news = [];
/** Runs `fn` now, or after the press that goes on. What waits keeps its order, behind the answers that came meanwhile. */
export function whenCalm(fn) { if (held || news.length) news.push(fn); else fn(); }
function bring() {
  if (held || !news.length) return;
  try { news.shift()(); } finally { bring(); }
}
function over() {
  clearTimeout(soon);
  clearTimeout(last);
  held = null;
  end();
  setTimeout(bring); // whoever asked has drawn the answer by then
}
function press() {
  clearTimeout(soon);
  if (held) return;
  held = new Promise((done) => { end = done; });
  last = setTimeout(over, LONGEST);
}
function release(ms) {
  clearTimeout(soon);
  if (held) soon = setTimeout(over, ms);
}
export function watchPresses() {
  const listen = (type, fn) => document.addEventListener(type, fn, true);
  listen('pointerdown', (e) => { if (!e.button) press(); });
  listen('keydown', (e) => { if (e.key === ' ' && !e.target.matches(TEXT)) press(); });
  listen('keyup', (e) => { if (e.key === ' ') release(CLICK); });
  for (const type of ['pointerup', 'pointercancel', 'contextmenu']) listen(type, () => release(CLICK));
  listen('click', () => release(0));
}
