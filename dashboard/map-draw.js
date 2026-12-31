/* The picture of the map: SVG, every name and title a text node. Points keep their size; only the distances stretch. */
import { h } from './dom.js';
import { nameOf, initials, peerOf, isLive, now, plural } from './format.js';
import { lineWidth } from './map-graph.js';
import { map } from './links.js';

const NS = 'http://www.w3.org/2000/svg';
const NAME_MAX = 24;
const CHAR = 6.6; // of a name at 12 px
const JUST = 5 * 60000;

export function svg(tag, attrs, ...kids) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (k === 'tip') node.dataset.tip = v; else node.setAttribute(k, String(v));
  node.append(...kids);
  return node;
}
const short = (text) => (text.length > NAME_MAX ? text.slice(0, NAME_MAX - 1) + '\u2026' : text);
const fullName = (p) => (p.kind === 'session' ? nameOf(p.id) : p.kind === 'group' ? p.id : p.title || p.id);

const over = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
/** Below the point, right of it, left of it, above it: where the name's box starts and where its text is set. */
function spotsFor({ x, y, r, width: w }) {
  return [
    { left: x - w / 2, top: y + r + 3, anchor: 'middle', tx: x },
    { left: x + r + 4, top: y - 8, anchor: 'start', tx: x + r + 6 },
    { left: x - r - 4 - w, top: y - 8, anchor: 'end', tx: x - r - 6 },
    { left: x - w / 2, top: y - r - 18, anchor: 'middle', tx: x },
  ];
}
/** A name takes the first of its four places that is free; with none it is left out, unless it `must` show: then it
    goes below, inside the picture. In the order given. `items`: { key, x, y, r, width, must }; `points`: every
    circle on screen. */
export function placeNames(items, points, width = Infinity) {
  const taken = [];
  const out = new Map();
  const boxOf = ({ left, top }, w) => [left, top, left + w, top + 15];
  const circle = (q) => [q.x - q.r, q.y - q.r, q.x + q.r, q.y + q.r];
  const free = (it, spot) => {
    const box = boxOf(spot, it.width);
    // A name cut at the edge reads as another name.
    if (spot.left < 0 || spot.left + it.width > width) return false;
    return !taken.some((o) => over(box, o)) && !points.some((q) => q.key !== it.key && over(box, circle(q)));
  };
  for (const it of items) {
    const spots = spotsFor(it);
    let spot = spots.find((s) => free(it, s));
    if (!spot && it.must) {
      const left = Math.max(0, Math.min(spots[0].left, width - it.width));
      spot = { ...spots[0], left, tx: left + it.width / 2 };
    }
    if (!spot) continue;
    taken.push(boxOf(spot, it.width));
    out.set(it.key, { x: spot.tx, y: spot.top + 11.5, anchor: spot.anchor });
  }
  return out;
}
function face(p) {
  if (p.kind === 'group') return svg('rect', { class: 'mp-face', rx: 5 });
  return svg('circle', { class: 'mp-face' });
}
const set = (node, attrs) => { for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); };
function makePoint(p) {
  const you = p.kind === 'session' && peerOf(p.id)?.isOwner;
  const parts = {
    halo: svg('circle', { class: 'mp-halo' }),
    face: face(p),
    ini: p.kind === 'session' ? svg('text', { class: 'mp-ini', 'text-anchor': 'middle' }) : null,
    name: svg('text', { class: 'mp-name' }),
  };
  // A link for a new tab; a plain click chooses in place. The list beside the picture is the keyboard's way.
  const g = svg('a', { class: 'mp-point mp-' + p.kind + (you ? ' you' : ''), href: map(p.id), tabindex: -1 },
    ...Object.values(parts).filter(Boolean));
  g.dataset.id = p.id;
  return { g, ...parts };
}
/** What a point says of itself when the pointer rests on it. */
export function tipOf(p) {
  const threads = p.threads === undefined ? [] : [plural(p.threads, 'thread', 'threads')];
  if (p.kind === 'group') return [p.id, plural(p.members, 'member', 'members'), ...threads].join(', ');
  return [fullName(p), plural(p.kind === 'thread' ? p.messages : p.sent, 'message', 'messages'), ...threads].join(', ') + p.during;
}
function shape(node, p, at, r) {
  set(node.halo, { cx: at.x, cy: at.y, r: r + 5 });
  if (p.kind === 'group') set(node.face, { x: at.x - r, y: at.y - r, width: 2 * r, height: 2 * r });
  else set(node.face, { cx: at.x, cy: at.y, r });
  const peer = p.kind === 'session' ? peerOf(p.id) : null;
  node.g.setAttribute('data-presence', peer && !peer.isOwner ? (isLive(peer) ? (peer.stopped ? 'stopped' : peer.presence) : 'offline') : '');
  if (node.ini) {
    const mine = peer?.isOwner && !peer.display ? 'Me' : initials(p.id);
    node.ini.textContent = r >= 9 ? mine : '';
    set(node.ini, { x: at.x, y: at.y + 4 });
  }
  node.g.dataset.tip = tipOf(p);
}
/** A line's values: who it joins, and how many messages or by what. */
export const lineTip = ({ a, b, kind, count, during }) => (kind === 'talk'
  ? fullName(a) + ' and ' + fullName(b) + ': ' + plural(count, 'message', 'messages') + during
  : b.kind === 'group' ? 'A thread of ' + fullName(b) + ': ' + fullName(a)
    : fullName(b) + (kind === 'member' ? ', member of ' : ', in the thread: ') + fullName(a));
function tie(node, l, to, lit, hub) {
  const a = to(l.a);
  const b = to(l.b);
  const width = l.kind === 'talk' ? lineWidth(l.count) : 1;
  set(node, { x1: a.x, y1: a.y, x2: b.x, y2: b.y, 'stroke-width': width });
  const faded = !!lit && !(lit.has(l.a.id) && lit.has(l.b.id));
  // Among the neighbours of what is chosen or pointed at, but not touching it.
  const aside = !faded && !!hub && l.a.id !== hub && l.b.id !== hub;
  const fresh = !aside && l.kind === 'talk' && now() - l.at <= JUST;
  const marks = [fresh && 'now', faded && 'faded', aside && 'aside'].filter(Boolean);
  node.setAttribute('class', ['mp-line', 'mp-' + l.kind, ...marks].join(' '));
  node.dataset.tip = lineTip(l);
}
function names(drawnPoints, circles, { lit, named, chosen, width }) {
  const shows = (c) => c.key === chosen
    || ((c.p.kind !== 'thread' || named.has(c.key)) && (!lit || lit.has(c.key)));
  // What is chosen first, so that its name is never the one left out.
  const first = (c) => (c.key === chosen ? 1 : 0);
  const wanted = circles.filter(shows)
    .sort((a, b) => first(b) - first(a) || b.p.sent - a.p.sent || b.r - a.r || a.key.localeCompare(b.key))
    .map((c) => {
      const text = short(fullName(c.p));
      return { ...c, text, width: text.length * CHAR + 8, must: c.key === chosen };
    });
  const spots = placeNames(wanted, circles, width);
  const text = new Map(wanted.map((c) => [c.key, c.text]));
  for (const [key, node] of drawnPoints) {
    const spot = spots.get(key);
    node.name.textContent = spot ? text.get(key) : '';
    if (spot) set(node.name, { x: spot.x, y: spot.y, 'text-anchor': spot.anchor });
  }
}
/** Draws into `root`; what stands is moved, not rebuilt, so the pointer keeps what it is on. */
export function painter(root) {
  const lines = svg('g', { class: 'mp-lines' });
  const dots = svg('g', { class: 'mp-points' });
  root.append(lines, dots);
  const drawnPoints = new Map();
  const drawnLines = new Map();
  function keep(map, parent, wanted, make) {
    for (const [key, node] of map) if (!wanted.has(key)) { (node.g || node).remove(); map.delete(key); }
    for (const [key, item] of wanted) {
      if (map.has(key)) continue;
      const node = make(item);
      map.set(key, node);
      parent.append(node.g || node);
    }
  }
  /** `scene`: { points, lines, to(point) -> {x, y}, scale, lit: a Set or null, named: ids whose thread name shows,
      chosen: the id with the halo, hub: the id whose lines stay at full strength, width }. */
  function paint(scene) {
    const { points, lines: ties, to, scale, lit, chosen, hub } = scene;
    keep(drawnPoints, dots, new Map(points.map((p) => [p.id, p])), makePoint);
    keep(drawnLines, lines, new Map(ties.map((l) => [l.key, l])), () => svg('line', {}));
    const circles = points.map((p) => ({ key: p.id, ...to(p), r: p.r * scale, p }));
    for (const c of circles) {
      const node = drawnPoints.get(c.key);
      shape(node, c.p, c, c.r);
      node.g.classList.toggle('faded', !!lit && !lit.has(c.key));
      node.g.classList.toggle('chosen', c.key === chosen);
    }
    for (const l of ties) tie(drawnLines.get(l.key), l, to, lit, hub);
    names(drawnPoints, circles, scene);
  }
  /** The line of a message that just arrived lights once. */
  function flash(a, b) {
    for (const key of ['talk ' + a + ' ' + b, 'talk ' + b + ' ' + a]) {
      drawnLines.get(key)?.animate?.([{ stroke: 'var(--accent)', strokeOpacity: 1 }, {}], { duration: 900 });
    }
  }
  return { paint, flash };
}
const key = (cls, label) => h('li', null, h('i', { class: 'mp-key mp-k-' + cls, 'aria-hidden': 'true' }), label);
export const legend = () => h('ul', { class: 'mp-legend', 'aria-label': 'Legend' },
  key('session', 'Session (size: messages sent)'),
  key('group', 'Group'),
  key('thread', 'Thread'),
  key('talk', 'Messages (width: how many)'),
  key('now', 'In the last 5 minutes'),
  key('member', 'Member of'));
