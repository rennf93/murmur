/* The roots of the tree, drawn: the first level under the open point hangs on two sides, and one SVG under the rows holds a
   strand for each row. What it takes to measure is here; the curves are in strands.js. */
import { reduced } from './dom.js';
import { lineWidth } from './map-graph.js';
import { lanes, place, sidesOf, strand, tassel } from './strands.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const WIDE = '(min-width: 1024px)';
/** The three widths of the picture's lines, narrow enough to stay apart in their lanes. */
const thick = (messages) => 0.7 + 0.45 * lineWidth(messages);

/** Where the knot of each row is, from the top left of `wrap`. */
function knots(wrap, rows) {
  const base = wrap.getBoundingClientRect();
  return new Map([...rows].map(([key, row]) => {
    const r = row.tw.getBoundingClientRect();
    return [key, { x: r.left + r.width / 2 - base.left, y: r.top + r.height / 2 - base.top }];
  }));
}

/** The first level of the open group on two sides, by measured heights; narrower it stays where the page puts it. */
function hang(open, wide, sides, k) {
  const list = [...open.group.children];
  const items = wide ? list.map((li) => ({ key: li.dataset.key, h: li.offsetHeight })) : [];
  sidesOf(items, sides);
  const placed = wide && place(items.map((it) => ({ ...it, side: sides.get(it.key) })), { start: 138 * k, stagger: 36 * k, gap: 12 * k });
  for (const li of list) {
    li.classList.toggle('tr-l', wide && sides.get(li.dataset.key) < 0);
    li.style.top = placed ? placed.tops.get(li.dataset.key) + 'px' : '';
  }
  open.group.style.height = placed ? placed.height + 8 * k + 'px' : '';
}

/** Where the points wrap, the open one goes to the last line: its strands would run through the names below it. */
function lower(rows, wide) {
  const tops = [...rows.values()].filter((r) => r.up === null);
  for (const r of tops) r.li.classList.remove('tr-low');
  const open = wide && tops.find((r) => r.open);
  if (open && tops.some((r) => r.tw.offsetTop > open.tw.offsetTop + 1)) open.li.classList.add('tr-low');
}

/** What each strand runs from and to: by parent and side, in the order they leave the bundle. */
function bundles(rows, at, sides, wide) {
  const out = new Map();
  for (const [key, row] of rows) {
    if (row.up === null) continue;
    let top = key;
    while (rows.get(rows.get(top).up).up !== null) top = rows.get(top).up;
    const side = wide ? sides.get(top) : 1;
    const first = wide && key === top;
    const id = row.up + ' ' + side;
    if (!out.has(id)) out.set(id, { up: row.up, side, first, kids: [] });
    out.get(id).kids.push(key);
  }
  for (const b of out.values()) b.kids.sort((a, c) => at.get(a).y - at.get(c).y);
  return [...out.values()];
}

/** Every strand as [key, path, classes, width]. */
function strandsOf(wrap, rows, sides, wide, k) {
  const at = knots(wrap, rows);
  const middle = wrap.clientWidth / 2;
  const open = [...rows.values()].some((r) => r.up === null && r.open);
  const out = [];
  const all = bundles(rows, at, sides, wide);
  const highest = new Map();
  for (const b of all) highest.set(b.up, Math.min(highest.get(b.up) ?? Infinity, at.get(b.kids[0]).y));
  for (const b of all) {
    const from = at.get(b.up);
    // One neck for all that hang from one point: with necks of their own they would cross.
    const neck = Math.min((b.first ? 118 : 14) * k, (highest.get(b.up) - from.y) / 2);
    // Out of the point they gather in the middle of the page; out of a knot they run just beside it.
    const offsets = b.first ? lanes(b.kids.length) : lanes(b.kids.length, 12);
    b.kids.forEach((key, i) => {
      const row = rows.get(key);
      const lane = (b.first ? middle : from.x) + b.side * offsets[i] * k;
      const bend = { neck, turn: (b.first ? 60 : 18) * k };
      const n = row.node;
      const cls = (row.warn ? ' tr-s-warn' : '') + (n.kind === 'fold' ? ' tr-s-fold' : '');
      out.push([key, strand(from, lane, at.get(key), bend), cls, (n.kind === 'thread' ? thick(n.thread.messages) : 1.2) * k]);
    });
  }
  if (open || !wide) return out;
  for (const [key, row] of rows) {
    const from = at.get(key);
    tassel({ x: from.x, y: from.y + 10 * k }, key, row.node.count, k).forEach((d, i) => out.push(['tassel ' + key + ' ' + i, d, ' tr-s-loose', 1.2 * k]));
  }
  return out;
}

/** One path for each strand, kept by its key: a new one grows, one that stays only changes what changed. */
function patch(svg, paths, strands) {
  const keys = new Set(strands.map((s) => s[0]));
  for (const [key, p] of paths) {
    if (keys.has(key)) continue;
    p.remove();
    paths.delete(key);
  }
  for (const [key, d, cls, width] of strands) {
    let p = paths.get(key);
    const made = !p;
    if (made) {
      p = document.createElementNS(SVGNS, 'path');
      paths.set(key, p);
      svg.append(p);
    }
    if (p.getAttribute('d') !== d) p.setAttribute('d', d);
    p.style.strokeWidth = width + 'px';
    const grows = !reduced && (made || p.classList.contains('tr-new'));
    p.setAttribute('class', 'tr-s' + cls + (grows ? ' tr-new' : ''));
    if (made && grows) {
      // Its length counts as 1 while it grows; after that a dash is a dash again.
      p.setAttribute('pathLength', '1');
      p.addEventListener('animationend', () => { p.classList.remove('tr-new'); p.removeAttribute('pathLength'); });
    }
  }
}

/** draw(): after the rows changed or the width did. hot(key): its strand up to the group's point stands out. */
export function roots(wrap, rows) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'tr-roots');
  svg.setAttribute('aria-hidden', 'true');
  wrap.append(svg);
  const paths = new Map();
  const sides = new Map();
  let hot = null;
  const light = () => {
    const on = new Set();
    for (let key = hot; key && rows().has(key); key = rows().get(key).up) on.add(key);
    for (const [key, p] of paths) {
      p.classList.toggle('tr-hot', on.has(key));
      // Drawn last, so that it lies on top of its bundle.
      if (on.has(key)) svg.append(p);
    }
  };
  function draw() {
    // Out of sight there is nothing to measure; the observer draws it when it shows.
    if (!wrap.offsetWidth) return;
    const wide = window.matchMedia(WIDE).matches;
    // The tree grows with its card: every distance here is at 14 px of text.
    const k = parseFloat(getComputedStyle(wrap).fontSize) / 14;
    lower(rows(), wide);
    const open = [...rows().values()].find((r) => r.up === null && r.open);
    // A thread that hung on the left may hang from another thread now, and takes nothing of its old place along.
    for (const row of rows().values()) {
      if (open && row.up === open.node.key) continue;
      row.li.classList.remove('tr-l');
      row.li.style.top = '';
    }
    if (open) hang(open, wide, sides, k);
    patch(svg, paths, strandsOf(wrap, rows(), sides, wide, k));
    light();
  }
  if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(draw)).observe(wrap);
  return { draw, hot: (key) => { hot = key; light(); } };
}
