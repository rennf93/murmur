/* Where the points of the map stand: what belongs together is near, nothing lies on anything else, and the same
   data gives the same picture. */

export const MAX_POINTS = 300;
const REPEL = 1500; // how hard two points push each other away
const HOME = 0.035; // the pull to the middle, which keeps loose parts in sight
const DRAG = 0.6; // what is left of a speed after a step
const COOL = 0.0228; // 300 steps from hot to still
const STILL = 0.001;
const GAP = 14; // free room around a point
const BUDGET = 1200000; // pairs of points looked at in one frame: well under 60 ms of work

/** 0 to 1 out of a name, the same every time. */
function chance(text) {
  let n = 2166136261;
  for (const c of text) n = Math.imul(n ^ c.codePointAt(0), 16777619);
  return (n >>> 0) / 4294967296;
}
/** Points without a place get one: beside what they belong to, or around the middle. */
export function place(points, lines) {
  const near = new Map();
  for (const { a, b } of lines) {
    if (b.x !== undefined && a.x === undefined) near.set(a, b);
    if (a.x !== undefined && b.x === undefined) near.set(b, a);
  }
  for (const p of points) {
    if (p.x !== undefined) continue;
    const angle = chance(p.id) * 2 * Math.PI;
    const from = near.get(p);
    const far = from ? from.r + p.r + GAP : 60 + 240 * chance(p.id + ' ');
    const x = (from ? from.x : 0) + far * Math.cos(angle);
    const y = (from ? from.y : 0) + far * Math.sin(angle);
    Object.assign(p, { x, y, vx: 0, vy: 0 });
  }
}
function apart(points, heat) {
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    for (let j = i + 1; j < points.length; j++) {
      const q = points[j];
      let dx = q.x - p.x;
      const dy = q.y - p.y;
      if (!dx && !dy) dx = 0.01;
      const far = Math.hypot(dx, dy);
      const room = p.r + q.r + GAP;
      // Two points put almost on one spot would otherwise throw each other out of the picture.
      const near = Math.max(far, room / 2);
      // Inside the free room the push no longer cools down: no two points end up on each other.
      const push = (REPEL * p.weight * q.weight * heat) / (near * near) + (far < room ? (room - far) * 0.25 : 0);
      const ux = (dx / far) * push;
      const uy = (dy / far) * push;
      p.vx -= ux * (q.weight / (p.weight + q.weight)) * 2; p.vy -= uy * (q.weight / (p.weight + q.weight)) * 2;
      q.vx += ux * (p.weight / (p.weight + q.weight)) * 2; q.vy += uy * (p.weight / (p.weight + q.weight)) * 2;
    }
  }
}
function together(lines, heat) {
  for (const { a, b, length, pull } of lines) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const far = Math.hypot(dx, dy) || 0.01;
    const move = ((far - length) / far) * pull * heat;
    const share = b.weight / (a.weight + b.weight);
    a.vx += dx * move * share; a.vy += dy * move * share;
    b.vx -= dx * move * (1 - share); b.vy -= dy * move * (1 - share);
  }
}
/** One step at this heat (1 to 0). `wide` is width by height of the picture. A held point stays where it is. */
export function step(points, lines, heat, wide = 1.5) {
  apart(points, heat);
  together(lines, heat);
  // The pull to the middle follows the shape of the box: stronger along its short side.
  const lean = wide ** 1.5;
  for (const p of points) {
    p.vx = (p.vx - (p.x * HOME * heat) / lean) * DRAG;
    p.vy = (p.vy - p.y * HOME * lean * heat) * DRAG;
    if (p.held) { p.vx = 0; p.vy = 0; continue; }
    p.x += p.vx;
    p.y += p.vy;
  }
}
/** How many steps fit into one frame with this many points. */
export const stepsAFrame = (n) => Math.max(1, Math.floor(BUDGET / Math.max(1, (n * (n - 1)) / 2)));
/** Up to `steps` steps from this heat; the heat that is left, 0 once the points are still. */
export function run(points, lines, heat, wide, steps) {
  for (let i = 0; i < steps && heat > STILL; i++, heat *= 1 - COOL) step(points, lines, heat, wide);
  return heat > STILL ? heat : 0;
}
/** Moves apart what still lies on something else; a held point stays. */
export function separate(points) {
  for (let pass = 0, hit = true; hit && pass < 50; pass++) {
    hit = false;
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) hit = shove(points[i], points[j]) || hit;
    }
  }
}
function shove(p, q) {
  const dx = q.x - p.x || 0.01;
  const dy = q.y - p.y;
  const far = Math.hypot(dx, dy);
  const short = p.r + q.r + 4 - far;
  if (short <= 0.01 || (p.held && q.held)) return false;
  const move = (short + 0.01) / far / (p.held || q.held ? 1 : 2);
  if (!p.held) { p.x -= dx * move; p.y -= dy * move; }
  if (!q.held) { q.x += dx * move; q.y += dy * move; }
  return true;
}
/** The finished picture at once. */
export function settle(points, lines, wide) {
  place(points, lines);
  run(points, lines, 1, wide, Infinity);
  separate(points);
}
/** How to show these points in a box: distances stretch up to three times to fill it; `x`, `y` are its middle. */
export function fit(points, width, height, pad = 48) {
  if (!points.length) return { k: 1, x: 0, y: 0 };
  const left = Math.min(...points.map((p) => p.x - p.r));
  const right = Math.max(...points.map((p) => p.x + p.r));
  const top = Math.min(...points.map((p) => p.y - p.r));
  const bottom = Math.max(...points.map((p) => p.y + p.r));
  const across = Math.max(1, width - 2 * pad) / (right - left || 1);
  const down = Math.max(1, height - 2 * pad) / (bottom - top || 1);
  const k = Math.min(3, across, down);
  return { k, x: (left + right) / 2, y: (top + bottom) / 2 };
}
