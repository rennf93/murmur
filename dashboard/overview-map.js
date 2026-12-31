/* "Right now" of Overview: the live sessions as a list, machine by machine, and arcs beside it for who talked to whom in
   the last hour. */
import { cutName, h, px, reduced } from './dom.js';
import { state } from './state.js';
import { ago, folderOf, isLive, machineOf, nameOf, now, peerSince, plural, rel, timeEl } from './format.js';
import { map, session, thread, withAsked } from './links.js';
import { avatar, nameLink, showList } from './people.js';
import { draw, none, stateWord } from './rows.js';

const SHOWN = 14;
const ARCS = 12;
const TRIPS = 4;
const JUST = 5 * 60 * 1000;

/** What is on screen, what is pointed at, and the arc a click keeps lit: all of it outlives a repaint. */
let view = null;
let hover = null;
let pinned = null;
let drawnIn = false;

const keyOf = (a, b) => [a, b].sort().join('\n');
const width = (count) => (count >= 20 ? 3.5 : count >= 8 ? 2.5 : 1.5);
const fresh = (pair) => pair.at !== undefined && now() - pair.at <= JUST;
const word = (p) => stateWord(p).toLowerCase();
/** Since when it works or waits, from a minute on: under that the time would read "now", which after the word says nothing. */
function timed(p) {
  const since = p.presence === 'busy' || p.presence === 'idle' ? peerSince(p) : null;
  return since === null || now() - since < 60000 ? null : since;
}
const stateText = (p) => word(p) + (timed(p) === null ? '' : ' ' + rel(timed(p)));
const otherEnd = (pair, who) => (pair.a === who ? pair.b : pair.a);
const livePeers = () => state.peers.filter((p) => !p.isOwner && isLive(p))
  .sort((a, b) => (a.lastActivityAgeMs ?? Infinity) - (b.lastActivityAgeMs ?? Infinity) || a.handle.localeCompare(b.handle));
/** Both ends of the busiest pairs that fit come first, then who is at work, then the most recent; in the list by folder and
    name, so activity moves no row. */
function choose(live, pairs, owner) {
  const lined = new Set();
  for (const { a, b } of pairs.slice(0, ARCS)) {
    const more = [a, b].filter((x) => x !== owner && !lined.has(x));
    if (lined.size + more.length <= SHOWN) more.forEach((x) => lined.add(x));
  }
  const first = (p) => (lined.has(p.handle) ? 0 : p.presence === 'busy' ? 1 : 2);
  const ordered = live.slice().sort((a, b) => first(a) - first(b));
  return { shown: ordered.slice(0, SHOWN), rest: ordered.slice(SHOWN) };
}
function machines(shown) {
  const by = new Map();
  const place = (p) => folderOf(p.cwd) + '\n' + p.handle;
  for (const p of shown.slice().sort((a, b) => place(a).localeCompare(place(b)))) {
    const zone = machineOf(p.machine) || 'unknown machine';
    by.set(zone, (by.get(zone) || []).concat(p));
  }
  return [...by].sort(([a], [b]) => a.localeCompare(b));
}
/** The lowest free lane of each span among those it touches, short ones first. */
export function lanes(spans) {
  const lane = [];
  const order = spans.map((_, i) => i).sort((i, j) => (spans[i][1] - spans[i][0]) - (spans[j][1] - spans[j][0]));
  for (const i of order) {
    const [lo, hi] = spans[i];
    let l = 0;
    while (spans.some(([a, b], j) => lane[j] === l && a <= hi && lo <= b)) l++;
    lane[i] = l;
  }
  return lane;
}

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, ...kids) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  n.append(...kids);
  return n;
}

function point(to) { hover = to; light(); }
function pin(key) { pinned = pinned === key ? null : key; hover = null; light(); }
document.addEventListener('click', (e) => { if (pinned && !e.target.closest?.('.arc')) { pinned = null; light(); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (pinned || hover)) { pinned = null; point(null); } });

function makeRow(p) {
  const who = p.handle;
  const av = avatar(who, '', p.isOwner ? null : p.presence);
  const st = h('span', { class: 'st', 'aria-hidden': 'true' });
  const sr = h('span', { class: 'sr-only' });
  // A press focuses the row under the pointer: that stays the pointer's choice.
  const node = h('a', { class: 'talk-r', href: withAsked(map(who), { period: 'hour' }), 'data-k': who, tip: 'Open the map around it',
    onpointerenter: () => point({ who }),
    onfocus: () => { if (hover?.who !== who) point({ who, keys: true }); } },
    av, cutName(nameOf(who)), h('span', { class: 'where', text: folderOf(p.cwd) }), st, sr);
  return { node, av, st, sr };
}
function makeArc({ a, b }) {
  const key = keyOf(a, b);
  const line = svg('path', { class: 'line' });
  const hit = svg('path', { class: 'hit' });
  const ends = [svg('circle', { class: 'port', cx: 4, r: 3.5 }), svg('circle', { class: 'port', cx: 4, r: 3.5 })];
  const g = svg('g', { class: 'arc' }, line, hit, ...ends);
  hit.addEventListener('pointerenter', () => point({ pair: key }));
  g.addEventListener('click', () => pin(key));
  return { key, a, b, g, line, hit, ends, num: h('span', { class: 'arc-n num', 'aria-hidden': 'true' }), lane: 0 };
}
function build(host, zones, rest, drawn, owner) {
  const rows = new Map();
  const row = (p) => { const r = makeRow(p); rows.set(p.handle, r); return r.node; };
  const list = [owner ? row(owner) : null, zones.flatMap(([zone, mine]) => [
    h('div', { class: 'talk-m' }, zone, h('span', { class: 'num', tip: 'Live sessions on this machine', text: String(mine.length) })), ...mine.map(row)]),
  rest.length ? h('button', { type: 'button', class: 'talk-r talk-more', 'data-k': 'more', tip: 'List the other live sessions',
    onclick: (e) => showList(e.currentTarget, 'Also live',
    rest.map(({ handle }) => ({ label: nameOf(handle), sub: stateText(state.peerMap.get(handle)), href: session(handle) }))) },
  rest.length + ' more') : null];
  const order = [...rows.keys()];
  const arcs = drawn.map(makeArc);
  const spans = arcs.map((x) => [order.indexOf(x.a), order.indexOf(x.b)].sort((i, j) => i - j));
  lanes(spans).forEach((lane, i) => Object.assign(arcs[i], { lane, span: spans[i], top: order[spans[i][0]], bottom: order[spans[i][1]] }));
  const gutter = h('div', { class: 'talk-g', 'aria-hidden': 'true' }, svg('svg', {}, ...arcs.map((x) => x.g)), arcs.map((x) => x.num));
  // On the rows only: the caption's button is replaced as its words change, and a browser reports that as focus lost.
  const talk = h('div', { class: 'talk' + (arcs.length ? '' : ' quiet'), onpointerleave: () => point(null),
    onfocusout: (e) => { if (!box.contains(e.relatedTarget)) point(null); } }, h('div', { class: 'talk-l' }, list), gutter);
  // The same one through a rebuild, so that Open is there to take the focus back.
  const cap = view?.cap ?? h('div', { class: 'talk-c' });
  const box = h('div', { class: 'talk-box' }, talk, cap);
  view = { host, box, talk, gutter, cap, rows, arcs, all: [] };
  watch?.disconnect();
  watch?.observe(talk);
  return box;
}

/** Counts in the order given, each at the point of its arc nearest the middle where it covers no earlier one. */
function seatCounts(order) {
  const taken = [];
  let total = 0;
  let stuck = null;
  const spots = order.map((c) => {
    let best = null;
    for (const at of c.points) {
      const over = taken.reduce((sum, o) => sum + Math.max(0, c.half + o.half + 1 - Math.abs(o.x - at.x)) * Math.max(0, px(18) + 1 - Math.abs(o.y - at.y)), 0);
      if (!best || over < best.over) best = { x: at.x, y: at.y, half: c.half, over };
      if (!over) break;
    }
    taken.push(best);
    total += best.over;
    if (best.over && !stuck) stuck = c;
    return { num: c.num, x: best.x, y: best.y };
  });
  return { spots, total, stuck };
}
/** Arcs end at the middle of their rows; a count that would sit on another moves along its arc. */
function place() {
  const w = view?.gutter.clientWidth;
  if (!w || !view.arcs.length) return;
  const middle = (who) => { const n = view.rows.get(who).node; return n.offsetTop + n.offsetHeight / 2; };
  const lanesUsed = Math.max(...view.arcs.map((x) => x.lane)) + 1;
  const step = Math.min(26, (w - 44) / Math.max(1, lanesUsed - 1));
  let order = view.arcs.slice().sort((p, q) => (p.span[1] - p.span[0]) - (q.span[1] - q.span[0])).map((x) => {
    const y = middle(x.top);
    const z = middle(x.bottom);
    const k = (22 + x.lane * step) * 1.333;
    const d = 'M4 ' + y + ' C' + (4 + k) + ' ' + y + ' ' + (4 + k) + ' ' + z + ' 4 ' + z;
    x.line.setAttribute('d', d);
    x.hit.setAttribute('d', d);
    x.ends[0].setAttribute('cy', y);
    x.ends[1].setAttribute('cy', z);
    const length = x.line.getTotalLength();
    const points = Array.from({ length: 45 }, (_, i) => x.line.getPointAtLength(length * (0.5 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.02)));
    const half = x.num.offsetWidth / 2;
    // A count stays 10 px clear of the end points, which stand at 4.
    const clear = points.filter((p) => p.x - half >= 14);
    return { num: x.num, half, points: clear.length ? clear : [{ x: 14 + half, y: points[0].y }] };
  });
  // The one that found no free place goes first in the next try.
  let best = seatCounts(order);
  for (let i = 0, last = best; i < 60 && last.stuck; i++) {
    order = [last.stuck, ...order.filter((c) => c !== last.stuck)];
    last = seatCounts(order);
    if (last.total < best.total) best = last;
  }
  for (const { num, x, y } of best.spots) {
    num.style.left = x + 'px';
    num.style.top = y + 'px';
  }
}
const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
/** Once per page: the arcs draw in one after another and their counts pop. */
function intro() {
  if (drawnIn || !view.arcs.length || reduced || document.hidden) return;
  drawnIn = true;
  view.arcs.forEach((x, i) => {
    const length = x.line.getTotalLength();
    x.line.animate([{ strokeDasharray: length, strokeDashoffset: length }, { strokeDasharray: length, strokeDashoffset: 0 }],
      { duration: 520, delay: i * 60, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'backwards' });
    x.num.animate([{ opacity: 0, transform: 'translate(-50%, -50%) scale(0.6)' }, {}], { duration: 260, delay: 300 + i * 60, fill: 'backwards' });
  });
}

/** What the rows and arcs say, written into the nodes that stand: a streak on its way is not torn down. */
function fill() {
  for (const [who, r] of view.rows) {
    const p = state.peerMap.get(who);
    const talked = view.all.filter((x) => x.a === who || x.b === who).map((x) => nameOf(otherEnd(x, who)) + ' ' + x.count).join(', ');
    let said = talked ? 'talked with ' + talked : 'no messages in the last hour';
    if (!p.isOwner) {
      const since = timed(p);
      r.node.dataset.presence = p.presence;
      r.av.lastChild.className = 'pd ' + p.presence + (p.stopped ? ' stopped' : '');
      r.st.replaceChildren(word(p), ...(since === null ? [] : [' ', timeEl(since)]));
      said = word(p) + ', ' + said;
    }
    r.sr.textContent = ', ' + said;
  }
  // A row has one end point, drawn once per arc: recent from any of them, so that none paints over it in grey.
  const recent = new Set(view.arcs.filter((x) => fresh(x.pair)).flatMap((x) => [x.top, x.bottom]));
  for (const x of view.arcs) {
    [x.top, x.bottom].forEach((who, i) => x.ends[i].classList.toggle('now', recent.has(who)));
    x.g.classList.toggle('now', fresh(x.pair));
    x.num.classList.toggle('now', fresh(x.pair));
    x.line.setAttribute('stroke-width', width(x.pair.count));
    x.num.textContent = String(x.pair.count);
    const said = nameOf(x.a) + ' and ' + nameOf(x.b) + ': ' + plural(x.pair.count, 'message', 'messages') + ' in the last hour';
    x.num.dataset.tip = said;
    x.hit.dataset.tip = said;
  }
}

/** What the caption says of a session, of a pair, or at rest of the busiest pair. `whole` names everyone the line may cut. */
function captionOf(sel) {
  const { all } = view;
  const who = sel?.who;
  const list = who ? all.filter((x) => x.a === who || x.b === who).sort((p, q) => q.count - p.count)
    : sel ? all.filter((x) => keyOf(x.a, x.b) === sel.pair) : all.slice(0, 1);
  const newest = list.reduce((best, x) => (!best || (x.at || 0) > (best.at || 0) ? x : best), null);
  const name = (handle) => nameLink(handle, '', { 'data-k': 'n:' + handle });
  const b = (handle) => h('b', null, name(handle));
  if (!newest) {
    const line = who ? [b(who), (who === state.owner ? ' have' : ' has') + ' not talked with anyone in the last hour.']
      : ['Nobody has talked in the last hour.'];
    return { line, whole: line.map((x) => x.textContent ?? x).join(''), small: null, newest };
  }
  const names = list.map((x) => nameOf(otherEnd(x, who)) + ' (' + x.count + ')');
  const more = names.length > 2 ? ' and ' + (names.length - 2) + ' more' : '';
  const line = who ? [b(who), ' talked with ', ...list.slice(0, 2).flatMap((x, i) => [i ? ', ' : '', name(otherEnd(x, who)), ' (' + x.count + ')']), more]
    : [b(newest.a), ' and ', b(newest.b)];
  const whole = who ? nameOf(who) + ' talked with ' + names.join(', ') : nameOf(newest.a) + ' and ' + nameOf(newest.b);
  const total = list.reduce((n, x) => n + x.count, 0);
  const small = plural(total, 'message', 'messages') + ' in the last hour' + (newest.at === undefined ? '' : ', the last ' + ago(newest.at))
    + (newest.threadId === undefined ? '' : ', in ' + (newest.subject || '(no subject)'));
  return { line, whole, small, newest };
}
/** Open is not there while the pointer chooses: on the way to it the pointer crosses other rows. Its room stays, and so does Open while it has the focus. */
function caption(sel) {
  const { line, whole, small, newest } = captionOf(sel);
  const to = newest?.threadId === undefined ? null : thread(newest.threadId, newest.messageId);
  const away = !!hover && !hover.keys && !view.cap.contains(document.activeElement);
  draw(view.cap, JSON.stringify([whole, small, to, away]), () => [
    h('div', null, h('p', { tip: whole === line.map((x) => x.textContent ?? x).join('') ? null : whole }, line), small ? h('small', { text: small }) : null),
    // From a row chosen by keyboard, focus here goes back to what was chosen at rest: it opens what its caption says from then on.
    to ? h('a', { class: 'btn btn-outline btn-s' + (away ? ' gone' : ''), href: to, 'data-k': 'open', tip: 'Read the newest message', text: 'Open',
      onfocus: () => { if (hover?.keys) point(null); } }) : null]);
}
function light() {
  if (!view) return;
  if (pinned && !view.arcs.some((x) => x.key === pinned)) pinned = null;
  const sel = hover || (pinned ? { pair: pinned } : null);
  const names = new Set(sel?.who ? [sel.who] : []);
  view.talk.classList.toggle('sel', !!sel);
  for (const x of view.arcs) {
    const hot = !!sel && (sel.who ? x.a === sel.who || x.b === sel.who : x.key === sel.pair);
    x.g.classList.toggle('hot', hot);
    x.num.classList.toggle('hot', hot);
    if (hot) { names.add(x.a); names.add(x.b); }
  }
  for (const [who, r] of view.rows) {
    r.node.classList.toggle('hot', names.has(who));
    r.node.classList.toggle('self', who === sel?.who);
  }
  caption(sel);
}

/** The sessions of "Right now" as they stand on screen: the owner, machine by machine, then those behind "more". */
export function rightNow(pairs) {
  const live = livePeers();
  if (!live.length) return [];
  const owner = state.owner ? state.peerMap.get(state.owner) : null;
  const { shown, rest } = choose(live, pairs, owner?.handle);
  return [...(owner ? [owner] : []), ...machines(shown).flatMap(([, mine]) => mine), ...rest].map((p) => p.handle);
}

/** Fills the panel body. */
export function paintMap(host, pairs) {
  const live = livePeers();
  if (!live.length) {
    view = null;
    draw(host, 'nobody', () => none('Nobody is live right now.'));
    return;
  }
  const owner = state.owner ? state.peerMap.get(state.owner) : null;
  const known = new Set(live.map((p) => p.handle).concat(owner ? [owner.handle] : []));
  const all = pairs.filter((x) => known.has(x.a) && known.has(x.b));
  const { shown, rest } = choose(live, all, owner?.handle);
  const seen = new Set(shown.map((p) => p.handle).concat(owner ? [owner.handle] : []));
  const drawn = all.filter((x) => seen.has(x.a) && seen.has(x.b)).slice(0, ARCS);
  const zones = machines(shown);
  const sig = JSON.stringify([owner?.handle, zones.map(([zone, mine]) => [zone, mine.map((p) => [p.handle, nameOf(p.handle), folderOf(p.cwd)])]),
    rest.map((p) => [p.handle, p.presence]), drawn.map((x) => keyOf(x.a, x.b))]);
  draw(host, sig, () => build(host, zones, rest, drawn, owner));
  view.all = all;
  view.arcs.forEach((x) => { x.pair = drawn.find((y) => keyOf(y.a, y.b) === x.key); });
  fill();
  light();
  place();
  intro();
}

const trips = new Set();
/** A bright streak from sender to receiver, then the receiver's row flashes and the count goes up. */
function journey(x, to, id) {
  const at = view;
  trips.add(x.key);
  const length = x.line.getTotalLength();
  const streak = svg('path', { class: 'streak', d: x.line.getAttribute('d'), 'stroke-dasharray': '26 ' + (length + 26) });
  x.g.append(streak);
  const ends = [{ strokeDashoffset: 26 }, { strokeDashoffset: -length }];
  const done = () => { streak.remove(); trips.delete(x.key); };
  streak.animate(to === x.bottom ? ends : ends.reverse(), { duration: 800, easing: 'cubic-bezier(0.5, 0, 0.2, 1)' }).finished.then(() => {
    done();
    if (view !== at) return;
    // The answer to a health request may have counted it already.
    if (!(id <= x.pair.messageId)) {
      x.pair.count += 1;
      if (x.pair.at !== undefined) x.pair.at = now();
      fill();
      light();
      x.num.animate([{ transform: 'translate(-50%, -50%) scale(1.25)' }, {}], { duration: 300 });
    }
    const row = at.rows.get(to).node;
    row.classList.remove('got');
    void row.offsetWidth;
    row.classList.add('got');
  }, done);
}
/** A message from the live stream runs along its arc. Nothing runs for a hidden tab or with reduced motion. */
export function travel(m) {
  // The stream opens with the last messages of the past: those do not travel.
  if (!view || reduced || document.hidden || now() - m.createdAt > 15000) return;
  for (const to of m.recipients || []) {
    const x = view.arcs.find((y) => y.key === keyOf(m.sender, to));
    if (x && !trips.has(x.key) && trips.size < TRIPS) journey(x, to, m.id);
  }
}
