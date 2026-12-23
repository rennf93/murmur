/* Scrollbars are drawn only while a pane scrolls, or the pointer is at its bar. */

export function watchScrollbars() {
  const timers = new WeakMap();
  let held = null; // the pane whose bar the pointer is on
  const hold = (node) => {
    if (node === held) return;
    if (held) held.classList.remove('at-bar');
    held = node;
    if (held) held.classList.add('at-bar');
  };
  document.addEventListener('scroll', (e) => {
    const node = e.target === document ? document.documentElement : e.target;
    node.classList.add('scrolling');
    clearTimeout(timers.get(node));
    timers.set(node, setTimeout(() => node.classList.remove('scrolling'), 1000));
  }, { capture: true, passive: true });
  const scrolls = (overflow) => overflow === 'auto' || overflow === 'scroll';
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    let node = e.target;
    for (; node instanceof Element; node = node.parentElement) {
      const down = node.scrollHeight > node.clientHeight;
      const across = node.scrollWidth > node.clientWidth;
      if (!down && !across) continue;
      const box = node.getBoundingClientRect();
      const css = getComputedStyle(node);
      if ((down && box.right - e.clientX <= 14 && scrolls(css.overflowY)) || (across && box.bottom - e.clientY <= 14 && scrolls(css.overflowX))) break;
    }
    hold(node instanceof Element ? node : null);
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => hold(null));
}
