/* The geometry of the tree as roots: which side a thread hangs on, how high, and the curve of its strand. No DOM. */

/** Lanes of a bundle: this far apart, at most this wide on each side. */
const STEP = 4;
const WIDTH = 48;
const at = (n) => Math.round(n * 10) / 10;

/** Which side each hangs on, -1 or 1. Kept once given, so a refresh moves nothing across; a new one goes to the shorter side. */
export function sidesOf(items, kept) {
  const high = { '-1': 0, 1: 0 };
  for (const it of items) if (kept.has(it.key)) high[kept.get(it.key)] += it.h;
  for (const it of items) {
    if (kept.has(it.key)) continue;
    const side = high[-1] <= high[1] ? -1 : 1;
    kept.set(it.key, side);
    high[side] += it.h;
  }
  return kept;
}

/** The top of each, one below the other on its side; the right side starts lower, so that they peel off by turns. */
export function place(items, { start, stagger, gap }) {
  const next = { '-1': start, 1: start + stagger };
  const tops = new Map();
  let height = 0;
  for (const { key, h, side } of items) {
    tops.set(key, next[side]);
    height = Math.max(height, next[side] + h);
    next[side] += h + gap;
  }
  return { tops, height };
}

/** How far from the middle of its bundle each of `count` strands runs. The first to leave is the outermost, so none cross.
    In a crowd neighbours share a lane until they leave: closer together they would read as one grey bar. */
export function lanes(count, width = WIDTH, step = STEP) {
  const apart = Math.min(count, Math.floor(width / step));
  return Array.from({ length: count }, (_, i) => Math.ceil(((count - i) * apart) / count) * step);
}

/** A strand: out of `from`, gathered into its lane within `neck`, straight down, and round into `to` within `turn`. */
export function strand(from, lane, to, { neck, turn }) {
  const room = to.y - from.y;
  const n = Math.min(neck, room / 2);
  const t = Math.min(turn, room - n);
  const down = to.y - t;
  return 'M' + at(from.x) + ' ' + at(from.y)
    + 'C' + at(from.x) + ' ' + at(from.y + n * 0.7) + ' ' + at(lane) + ' ' + at(from.y + n * 0.3) + ' ' + at(lane) + ' ' + at(from.y + n)
    + 'L' + at(lane) + ' ' + at(down)
    + 'C' + at(lane) + ' ' + at(down + t * 0.6) + ' ' + at(lane + (to.x - lane) * 0.4) + ' ' + at(to.y) + ' ' + at(to.x) + ' ' + at(to.y);
}

const hash = (text) => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);

/** The loose ends under a shut point: a strand for each thread, at most 14, `k` times as big, the same every time for the same data. */
export function tassel(from, key, count, k = 1) {
  const n = Math.min(count, 14);
  // Few ends hang further apart, so that two still read as two.
  const apart = Math.min(9, 56 / n) * k;
  return Array.from({ length: n }, (_, i) => {
    const seed = hash(key + ':' + i);
    const x = from.x + (i - (n - 1) / 2) * apart;
    const long = (40 + (seed % 46)) * k;
    const sway = ((seed >>> 8) % 13 - 6) * k;
    return 'M' + at(from.x) + ' ' + at(from.y)
      + 'C' + at(from.x) + ' ' + at(from.y + long * 0.45) + ' ' + at(x - sway) + ' ' + at(from.y + long * 0.55) + ' '
      + at(x + sway / 2) + ' ' + at(from.y + long);
  });
}
