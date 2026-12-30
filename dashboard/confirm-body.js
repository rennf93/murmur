/* A confirm window with content of its own (a review's decisions, a memory's): what the plain question does not need. */
import { el } from './dom.js';

// Where the last press was: the window's button must not lie under that finger.
let pressed = null;
globalThis.document?.addEventListener?.('pointerdown', (e) => { pressed = { x: e.clientX, y: e.clientY }; }, true);

function clearOfFinger(ok, dialog) {
  const r = ok.getBoundingClientRect();
  if (!pressed || pressed.x < r.left - 8 || pressed.x > r.right + 8 || pressed.y < r.top - 8 || pressed.y > r.bottom + 8) return;
  const up = r.bottom - pressed.y + 16;
  dialog.style.translate = '0 ' + (dialog.getBoundingClientRect().top >= up ? -up : pressed.y - r.top + 16) + 'px';
}

let added = null;
/**
 * With `o.body`, a node shown below the text: the button is red only with `o.danger`, takes no press in its first 400 ms,
 * and waits for a `[required]` field in the body to be filled, which then has the focus. Without it the window stays as it was.
 */
export function dress(o) {
  const ok = el.confirmOk;
  const since = Date.now();
  const field = o.body?.querySelector('[required]') ?? null;
  const empty = () => !!field && !field.value.trim();
  const red = !o.body || !!o.danger;
  added?.remove();
  added = o.body || null;
  if (added) el.confirmText.after(added);
  ok.classList.toggle('btn-danger', red);
  ok.classList.toggle('btn-primary', !red);
  field?.addEventListener('input', () => { ok.disabled = empty(); });
  return {
    field,
    empty,
    tooSoon: () => !!o.body && Date.now() - since < 400,
    place() {
      const dialog = ok.closest?.('.dialog');
      if (!dialog) return;
      dialog.style.translate = '';
      if (o.body) clearOfFinger(ok, dialog);
    },
  };
}
