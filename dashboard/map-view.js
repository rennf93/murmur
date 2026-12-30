/* The map as a thing to move about in: where the camera looks, what the pointer does, and the settling frame by
   frame. */
import { px, reduced, elsewhere } from './dom.js';
import { fit, place, run, separate, stepsAFrame } from './map-layout.js';
import { painter, svg } from './map-draw.js';

const GLIDE = 350;
const EASE_STEPS = 6; // a step or so a frame reads as motion

/** What the pointers do: a click chooses, a drag moves a point or the picture, two fingers and the wheel zoom.
    Places are in the drawing's own units, which grow with the screen. */
function pointing(root, on, view) {
  let drag = null;
  const pointers = new Map();
  const spot = (e) => {
    const r = root.getBoundingClientRect();
    return { x: (e.clientX - r.left) / view.unit(), y: (e.clientY - r.top) / view.unit() };
  };
  const idUnder = (e) => e.target.closest?.('.mp-point')?.dataset.id || null;
  const apartBy = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  function down(e) {
    if (e.button || elsewhere(e)) return; // the main button alone; with a key held the link is the browser's, not a capture
    const s = spot(e);
    pointers.set(e.pointerId, s);
    root.setPointerCapture?.(e.pointerId);
    const id = idUnder(e);
    drag = { from: s, last: s, id, point: view.point(id), far: false };
  }
  function move(e) {
    if (!pointers.has(e.pointerId)) return;
    const s = spot(e);
    const span = pointers.size === 2 ? apartBy() : 0;
    pointers.set(e.pointerId, s);
    if (span) { drag.far = true; view.zoom(apartBy() / span, s); return; }
    drag.far ||= Math.hypot(s.x - drag.from.x, s.y - drag.from.y) > 4;
    if (!drag.far) return;
    if (drag.point) view.pull(drag.point, s); else view.pan(s.x - drag.last.x, s.y - drag.last.y);
    drag.last = s;
  }
  function up(e) {
    if (!pointers.delete(e.pointerId) || pointers.size) return;
    if (drag.point) drag.point.held = false;
    // With a key held the point's own link opens a tab.
    if (!drag.far && e.type === 'pointerup' && !elsewhere(e)) on.choose(drag.id);
    drag = null;
  }
  root.addEventListener('click', (e) => { if (!elsewhere(e)) e.preventDefault(); });
  // A browser would drag the link away from the pointer that moves the point.
  root.addEventListener('dragstart', (e) => e.preventDefault());
  root.addEventListener('pointerdown', down);
  root.addEventListener('pointermove', move);
  root.addEventListener('pointerup', up);
  root.addEventListener('pointercancel', up);
  root.addEventListener('pointerover', (e) => { if (!drag && e.pointerType !== 'touch') on.hover(idUnder(e)); });
  root.addEventListener('pointerleave', () => { if (!drag) on.hover(null); });
  const wheel = (e) => {
    e.preventDefault();
    view.zoom(Math.exp(-e.deltaY * 0.0015), spot(e));
  };
  root.addEventListener('wheel', wheel, { passive: false });
  return { held: () => drag?.point };
}
/** The camera on its way, at this time: ease out. */
function between({ from, to, start }, time) {
  const t = Math.min(1, (time - start) / GLIDE);
  const e = 1 - (1 - t) ** 3;
  const mix = (key) => from[key] + (to[key] - from[key]) * e;
  return { at: { k: mix('k'), x: mix('x'), y: mix('y') }, done: t === 1 };
}
/** Who stood somewhere stands there again; returns the newcomers. */
function recall(points, known, held) {
  for (const p of points) {
    const was = known.get(p.id);
    if (was) Object.assign(p, { x: was.x, y: was.y, vx: 0, vy: 0, held: was === held });
    known.set(p.id, p);
  }
  return points.filter((p) => p.x === undefined);
}
const size = (v) => ({ w: (v.box.clientWidth || 600) / v.unit, h: (v.box.clientHeight || 400) / v.unit });
const wide = (v) => Math.min(2.6, Math.max(0.6, size(v).w / size(v).h));
const toScreen = (v, p) => ({
  x: size(v).w / 2 + (p.x - v.cam.x) * v.cam.k,
  y: size(v).h / 2 + (p.y - v.cam.y) * v.cam.k,
});
const toMap = (v, sx, sy) => ({
  x: v.cam.x + (sx - size(v).w / 2) / v.cam.k,
  y: v.cam.y + (sy - size(v).h / 2) / v.cam.k,
});
function paint(v) {
  const { w, h } = size(v);
  v.root.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  v.draw.paint({
    points: v.graph.points,
    lines: v.graph.lines,
    to: (p) => toScreen(v, p),
    scale: Math.min(1, v.cam.k),
    lit: v.lit,
    named: v.named,
    chosen: v.id,
    hub: v.hub,
    width: w,
  });
}
function target(v) {
  const { w, h } = size(v);
  return fit(v.focus ? v.graph.points.filter((p) => v.focus.has(p.id)) : v.graph.points, w, h);
}
const wake = (v) => { v.frame ||= requestAnimationFrame(() => tick(v)); };
function look(v, next, smooth) {
  v.glide = smooth && !reduced ? { from: { ...v.cam }, to: next, start: performance.now() } : null;
  if (!v.glide) v.cam = next;
  wake(v);
}
/** The points are still: nothing lies on anything, and the camera takes them in. */
function rest(v) {
  separate(v.graph.points);
  for (const p of v.graph.points) p.held = false;
  if (!v.moved) look(v, target(v), v.pace !== Infinity);
}
function tick(v) {
  v.frame = 0;
  if (v.heat) {
    v.heat = run(v.graph.points, v.graph.lines, v.heat, wide(v), Math.min(v.pace, stepsAFrame(v.graph.points.length)));
    if (!v.heat) rest(v);
  }
  if (v.glide) {
    const { at, done } = between(v.glide, performance.now());
    v.cam = at;
    if (done) v.glide = null;
  }
  // Without motion nothing is shown until it stands.
  if (!v.heat || !reduced) paint(v);
  if (v.heat || v.glide) wake(v);
}
const settling = (v, heat, pace) => Object.assign(v, { heat, pace: reduced ? Infinity : pace });
/** New data or a new choice. Who stood somewhere stays there; only the newcomers find a place. */
function show(v, next, { id, hub, lit, named, focus }, held) {
  const first = !v.known.size;
  const fresh = recall(next.points, v.known, held);
  // The chosen one leaving the picture, or coming into it, moves the camera too.
  const chose = String(id) !== String(v.id) || !focus !== !v.focus;
  Object.assign(v, { id, hub, graph: next, lit, named, focus });
  if (fresh.length) {
    place(next.points, next.lines);
    if (!first) for (const p of next.points) p.held = !fresh.includes(p);
    settling(v, first ? 1 : 0.5, first ? Infinity : EASE_STEPS);
  }
  if (chose) v.moved = false;
  if (first) v.cam = target(v);
  else if (chose) look(v, target(v), true);
  wake(v);
}
function zoom(v, factor, where = { x: size(v).w / 2, y: size(v).h / 2 }) {
  const before = toMap(v, where.x, where.y);
  const k = Math.min(8, Math.max(0.1, v.cam.k * factor));
  const x = before.x - (where.x - size(v).w / 2) / k;
  const y = before.y - (where.y - size(v).h / 2) / k;
  Object.assign(v, { moved: true, glide: null, cam: { k, x, y } });
  wake(v);
}
/** A dragged point stays under the pointer and the others give way. */
function pull(v, point, s) {
  Object.assign(point, toMap(v, s.x, s.y), { held: true });
  v.moved = true;
  settling(v, 0.3, EASE_STEPS);
  wake(v);
}
function pan(v, dx, dy) {
  v.moved = true;
  v.cam = { ...v.cam, x: v.cam.x - dx / v.cam.k, y: v.cam.y - dy / v.cam.k };
  wake(v);
}
/** `on`: { choose(id | null), hover(id | null) }. */
export function mapView(box, on) {
  const root = svg('svg', { class: 'mp-svg', 'aria-hidden': 'true' });
  box.append(root);
  // `unit`: how many px one unit of the drawing takes, so that its names and points grow with the page's text.
  // `known`: where every point ever stood, while the page is open. `focus`: the ids the camera fits, or null for all.
  // `moved`: the person moved the camera, so data no longer does.
  const v = {
    box,
    root,
    unit: px(1),
    draw: painter(root),
    known: new Map(),
    graph: { points: [], lines: [] },
    cam: { k: 1, x: 0, y: 0 },
    id: undefined,
    hub: null,
    lit: null,
    named: new Set(),
    focus: null,
    heat: 0,
    pace: Infinity,
    moved: false,
    frame: 0,
    glide: null,
  };
  const hands = pointing(root, on, {
    unit: () => v.unit,
    point: (id) => v.graph.points.find((p) => p.id === id) || null,
    zoom: (factor, where) => zoom(v, factor, where),
    pull: (point, s) => pull(v, point, s),
    pan: (dx, dy) => pan(v, dx, dy),
  });
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { v.unit = px(1); if (!v.moved) v.cam = target(v); wake(v); }).observe(box);
  }
  return {
    set: (next, choice) => show(v, next, choice, hands.held()),
    zoom: (factor) => zoom(v, factor),
    fit: () => { v.moved = false; look(v, target(v), true); },
    preview: ({ hub, lit, named }) => { Object.assign(v, { hub, lit, named }); wake(v); },
    flash: (a, b) => { if (!reduced) v.draw.flash(a, b); },
  };
}
