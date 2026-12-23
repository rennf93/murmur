/* How often the page asks. Imports nothing, so a test can hold it. */

/** `fn` at once, then at most every `ms`: calls in between make one more at the end of the gap, so none is lost. */
export function atMostEvery(ms, fn) {
  let at = 0;
  let timer = 0;
  return () => {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; at = Date.now(); fn(); }, Math.max(0, at + ms - Date.now()));
  };
}
/** Call what it returns after every load, wherever that came from: after `ms` without one, `load` runs. */
export function notOlderThan(ms, load) {
  let timer = 0;
  const loaded = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { load().catch(() => {}).then(loaded); }, ms);
  };
  return loaded;
}
