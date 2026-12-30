/* News waits while something is pressed: a browser makes a click only where press and release meet the same control, and news redraws controls. */
const LONGEST = 5000; // a release can get lost, for example in another window
const CLICK = 300; // how long after the release a phone may still take to make the click
/** While something is pressed, what resolves right after it. */
export let held = null;
let end;
let timer;
/** Runs `fn` now, or right after the press that goes on; what waits keeps its order. */
export const whenCalm = (fn) => (held ? held.then(fn) : fn());
function endIn(ms) {
  clearTimeout(timer);
  timer = setTimeout(() => { held = null; end(); }, ms);
}
function press() {
  held ??= new Promise((done) => { end = done; });
  endIn(LONGEST);
}
const release = (ms) => { if (held) endIn(ms); };
export function watchPresses() {
  const listen = (type, fn) => document.addEventListener(type, fn, true);
  listen('pointerdown', (e) => { if (!e.button) press(); });
  listen('keydown', (e) => { if (e.key === ' ' && !e.repeat) press(); });
  listen('keyup', (e) => { if (e.key === ' ') release(CLICK); });
  for (const type of ['pointerup', 'pointercancel', 'contextmenu']) listen(type, () => release(CLICK));
  listen('click', () => release(0));
}
