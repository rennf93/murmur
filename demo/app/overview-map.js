/* The map of Overview: who is live, on which machine, and who talked to whom in the last hour. A position is a place in
   a machine's grid that a session keeps, so a newcomer moves nobody. */
import { h, reduced } from './dom.js';
import { state } from './state.js';
import { isLive, machineOf, nameOf, plural } from './format.js';
import { chat, session } from './links.js';
import { avatar, showList } from './people.js';
import { draw } from './rows.js';

const SHOWN = 12;
const OWNER_Y = 30;
const TOP_Y = 104;
const ROW_H = 66;
const MIN_H = 300;
const TRIPS = 4;

/* Places survive a reload and die with the tab. */
const places = () => { try { return JSON.parse(sessionStorage.getItem('murmur-map')) || {}; } catch (_) { return {}; } };
const keepPlaces = (p) => { try { sessionStorage.setItem('murmur-map', JSON.stringify(p)); } catch (_) { /* private mode */ } };
/** The lowest free place of its machine for each newcomer, in name order. */
function seat(zone, names) {
  const kept = places();
  const mine = kept[zone] || (kept[zone] = {});
  for (const name of Object.keys(mine)) if (!names.includes(name)) delete mine[name];
  const taken = new Set(Object.values(mine));
  for (const name of names.slice().sort()) {
    if (name in mine) continue;
    let i = 0;
    while (taken.has(i)) i++;
    mine[name] = i;
    taken.add(i);
  }
  keepPlaces(kept);
  return mine;
}
const livePeers = () => state.peers.filter((p) => !p.isOwner && isLive(p))
  .sort((a, b) => (a.lastActivityAgeMs ?? Infinity) - (b.lastActivityAgeMs ?? Infinity) || a.handle.localeCompare(b.handle));
/** handle -> { p, x (percent), y (px) }, and the zones. */
function layout(shown) {
  const machines = [...new Set(shown.map((p) => machineOf(p.machine)))].sort();
  const width = 100 / (machines.length || 1);
  const cols = machines.length < 2 ? 4 : 2;
  const at = new Map();
  let rows = 1;
  machines.forEach((zone, z) => {
    const mine = shown.filter((p) => machineOf(p.machine) === zone);
    const seats = seat(zone, mine.map((p) => p.handle));
    for (const p of mine) {
      const i = seats[p.handle];
      const row = Math.floor(i / cols);
      rows = Math.max(rows, row + 1);
      at.set(p.handle, { p, x: width * z + width * ((i % cols) + 0.5) / cols, y: TOP_Y + row * ROW_H });
    }
  });
  if (state.owner && at.size) at.set(state.owner, { p: state.peerMap.get(state.owner), x: 50, y: OWNER_Y });
  return { at, zones: machines.map((name, z) => ({ name, left: width * z, width })), height: Math.max(MIN_H, TOP_Y + (rows - 1) * ROW_H + 72) };
}
const step = (count) => (count >= 20 ? 4 : count >= 8 ? 3 : count >= 3 ? 2 : 1);
/** The control point of a line, the same whichever end is named first. */
function bend(a, b) {
  const [p, q] = a.x < b.x || (a.x === b.x && a.y < b.y) ? [a, b] : [b, a];
  return { x: (p.x + q.x) / 2 + (q.y - p.y) * 0.04, y: (p.y + q.y) / 2 - (q.x - p.x) * 0.3 };
}
const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}
function lines(at, pairs, height) {
  const box = svg('svg', { viewBox: '0 0 100 ' + height, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  for (const { a, b, count } of pairs) {
    const p = at.get(a);
    const q = at.get(b);
    if (!p || !q) continue;
    const c = bend(p, q);
    const path = svg('path', { d: 'M' + p.x + ' ' + p.y + ' Q' + c.x + ' ' + c.y + ' ' + q.x + ' ' + q.y });
    path.style.strokeWidth = 0.75 + step(count) * 0.45 + 'px';
    box.append(path);
  }
  return box;
}
// The owner has no session, so there is no presence to tell.
const node = ({ p, x, y }) => h('a', { class: p.isOwner ? 'node' : 'node ' + p.presence, href: p.isOwner ? chat() : session(p.handle), 'data-k': p.handle,
  'data-n': p.handle, style: { left: x + '%', top: y + 'px' } },
  avatar(p.handle), h('span', { class: 'node-name', text: nameOf(p.handle) }),
  p.isOwner ? null : h('span', { class: 'sr-only', text: ', ' + p.presence }));
function describe(pairs) {
  const top = pairs.reduce((best, x) => (!best || x.count > best.count ? x : best), null);
  return top ? nameOf(top.a) + ' talks most with ' + nameOf(top.b) + ', ' + plural(top.count, 'message', 'messages') + ' in the last hour'
    : 'Nobody has talked in the last hour';
}
/** What the travel needs of the map on screen. */
let shownMap = null;
function more(rest) {
  return h('button', { type: 'button', class: 'chip map-more', 'data-k': 'more', onclick: (e) => showList(e.currentTarget, 'Also live',
    rest.map((p) => ({ label: nameOf(p.handle), sub: p.presence, href: session(p.handle) }))) }, '+' + rest.length);
}
/** Fills the map into its panel body; false when nobody is live, so no empty frame is shown. */
export function paintMap(host, pairs) {
  const live = livePeers();
  if (!live.length) { shownMap = null; return false; }
  const shown = live.slice(0, SHOWN);
  const { at, zones, height } = layout(shown);
  const drawn = pairs.filter((x) => at.has(x.a) && at.has(x.b));
  const sig = JSON.stringify([[...at].map(([k, v]) => [k, v.x, v.y, v.p?.presence]), drawn.map((x) => [x.a, x.b, step(x.count)]),
    describe(drawn), live.length - shown.length, zones.map((z) => z.name)]);
  draw(host, sig, () => {
    const map = h('div', { class: 'map', role: 'group', 'aria-label': describe(drawn), style: { height: height + 'px' } },
      zones.map((z) => h('span', { class: 'zone', style: { left: 'calc(' + z.left + '% + 4px)', width: 'calc(' + z.width + '% - 8px)' } },
        h('i', { text: z.name }))),
      lines(at, drawn, height), [...at.values()].filter((v) => v.p).map(node), live.length > SHOWN ? more(live.slice(SHOWN)) : null);
    return [map];
  });
  shownMap = { at, host };
  return true;
}
function ring(end) {
  if (!end) return;
  const r = h('i', { class: 'ring' });
  end.append(r);
  r.animate([{ transform: 'scale(1)', opacity: 0.7 }, { transform: 'scale(1.7)', opacity: 0 }], { duration: 600, easing: 'ease-out' })
    .finished.then(() => r.remove(), () => r.remove());
}
const trips = new Set();
function journey(map, from, to) {
  const p = shownMap.at.get(from);
  const q = shownMap.at.get(to);
  const line = [from, to].sort().join(' ');
  if (!p || !q || trips.has(line) || trips.size >= TRIPS) return;
  trips.add(line);
  const c = bend(p, q);
  const width = map.getBoundingClientRect().width;
  const frames = Array.from({ length: 17 }, (_, i) => {
    const t = i / 16;
    const at = (k) => (1 - t) ** 2 * p[k] + 2 * (1 - t) * t * c[k] + t * t * q[k];
    const end = i === 0 || i === 16;
    return { transform: 'translate(' + at('x') * width / 100 + 'px, ' + at('y') + 'px) scale(' + (end ? 0.4 : 1) + ')', opacity: end ? 0 : 1 };
  });
  const dot = h('i', { class: 'msgdot' });
  map.append(dot);
  const done = () => { dot.remove(); trips.delete(line); };
  dot.animate(frames, { duration: 700, easing: 'cubic-bezier(0.5, 0, 0.2, 1)' }).finished
    .then(() => { done(); ring(map.querySelector('[data-n="' + CSS.escape(to) + '"] .av')); }, done);
}
/** A message from the live stream runs along its lines. Nothing runs for a hidden tab or with reduced motion. */
export function travel(m) {
  const map = shownMap && shownMap.host.querySelector('.map');
  if (!map || reduced || document.hidden) return;
  for (const to of m.recipients || []) journey(map, m.sender, to);
}
