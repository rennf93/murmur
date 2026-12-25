/* The map: who talks with whom. The address names what is chosen, the words after `?` how it is shown. */
import { debounce, h, radioGroup, typing } from '../dom.js';
import { state, onRedraw } from '../state.js';
import { nameOf, peerOf } from '../format.js';
import { api } from '../api.js';
import { ALL, MAP_SAYS, PICTURE, downloadBtn } from '../download.js';
import { askFor, asked, map, where, withAsked } from '../links.js';
import { draw, failure, load, none, restartNote, skeleton } from '../rows.js';
import { DURING, PERIODS, around, buildGraph, chosenFrom, namedAround, threadId } from '../map-graph.js';
import { mapView } from '../map-view.js';
import { legend } from '../map-draw.js';
import { panelFor } from '../map-panel.js';
import { start } from '../frame.js';

let ui = null;
let view = null; // { period, threads, groups, q }
let chosen = null;
let data = null;
let focus = null; // the chosen session's or group's own threads
let graph = { points: [], lines: [] };
let failed = null;
let seq = 0;
let drawn = 0;

const readView = (a) => ({
  period: a.period && Object.hasOwn(PERIODS, a.period) ? a.period : '',
  threads: a.threads === '1',
  groups: a.groups !== '0',
  q: a.q || '',
});
const viewParams = () => ({
  period: view.period || null,
  threads: view.threads ? '1' : null,
  groups: view.groups ? null : '0',
  q: view.q || null,
});
const since = () => (PERIODS[view.period] ? Date.now() - PERIODS[view.period] : 0);

async function count() {
  const mine = ++seq;
  const base = '/api/map?since=' + since();
  const hasOwn = chosen?.kind === 'session' || chosen?.kind === 'group';
  const narrow = hasOwn ? '&' + chosen.kind + '=' + encodeURIComponent(chosen.name) : '';
  try {
    const [all, own] = await Promise.all([api(base), narrow ? api(base + narrow) : null]);
    if (mine !== seq) return;
    data = all;
    focus = own;
    failed = null;
  } catch (e) {
    if (mine !== seq) return;
    failed = e;
  }
  paint();
}
/** The threads that are points: all when asked for, and always those of the chosen one. */
function shownThreads() {
  const picked = chosen?.kind === 'thread' ? data.threads.filter((t) => t.threadId === chosen.thread) : [];
  const own = focus?.threads || picked;
  return view.threads ? [...own, ...data.threads] : own;
}
/** The points the typed words name. */
function found() {
  const words = view.q.toLowerCase().trim();
  if (!words) return null;
  const said = (p) => (p.kind === 'session' ? p.id + ' ' + nameOf(p.id) : p.title || p.id).toLowerCase();
  return new Set(graph.points.filter((p) => said(p).includes(words)).map((p) => p.id));
}
/** What stays lit, whose thread names show, and what the camera takes in. */
function choice(preview) {
  // What is chosen and no point lights and fades nothing.
  const picked = graph.points.some((p) => p.id === chosen?.id) ? chosen.id : null;
  const id = preview ?? picked;
  const near = id ? around(graph.lines, id) : null;
  return {
    id: chosen?.id ?? null,
    hub: id,
    lit: near ?? found(),
    named: near ? namedAround(graph.points, near) : new Set(),
    focus: picked ? around(graph.lines, picked) : null,
  };
}
const hover = (id) => { const c = choice(id); ui.camera.preview(c); };
function choose(id) {
  if ((chosen?.id ?? null) === id) return;
  history.pushState(history.state, '', withAsked(map(id), viewParams()));
  chosen = chosenFrom(id);
  focus = null;
  paint();
  count();
}
/** A row of the list: what it chose is read out from its heading. The picture leaves the focus where it is. */
function chooseRow(id) {
  choose(id);
  ui.side.querySelector('[data-k="title"]')?.focus();
}
const nobody = () => !data.pairs.length && !data.sessions.length;
function sideContent() {
  if (!data) return failed ? null : skeleton();
  if (data.pairs === null || nobody()) return null;
  const panels = panelFor({ data, focus, chosen, threads: view.threads, on: chooseRow });
  const title = chosen && panels[0].querySelector('h2');
  title?.setAttribute('tabindex', '-1');
  title?.setAttribute('data-k', 'title');
  return panels;
}
function stageNote() {
  if (!data) return failed ? failure(failed, count) : null;
  if (data.pairs === null) return restartNote();
  return nobody() ? none('Nobody wrote in this period.') : null;
}
function paint() {
  // A broker that does not count pairs: nothing to save.
  ui.save.hidden = data?.pairs === null;
  const note = stageNote();
  draw(ui.note, note ? note.textContent : '', () => note);
  ui.root.classList.toggle('away', !!(failed && data));
  if (note) ui.camera.set({ points: [], lines: [] }, choice());
  else if (data?.pairs) {
    // A name nobody has adds no point.
    const known = chosen?.kind === 'session' && !peerOf(chosen.name) ? null : chosen;
    graph = buildGraph(data, { groups: state.groups, showGroups: view.groups, threads: shownThreads(), chosen: known,
      during: DURING[view.period] });
    ui.about.textContent = graph.points.length + ' points and ' + graph.lines.length +
      ' lines. The list beside the picture names them all.';
    ui.camera.set(graph, choice());
  }
  draw(ui.side, String(++drawn), sideContent);
}
const change = (patch) => {
  Object.assign(view, patch);
  askFor(viewParams());
  if ('period' in patch) count(); else paint();
};
function toggle(key, label, value, patch) {
  const onclick = (e) => {
    change(patch());
    e.currentTarget.setAttribute('aria-pressed', String(view[key]));
  };
  return h('button', { type: 'button', class: 'chip', 'data-k': key, 'aria-pressed': String(value),
    text: label, tip: 'Draw ' + label.toLowerCase() + ' on the map, or leave them out', onclick });
}
const later = debounce(() => change({ q: ui.field.value }), 200);
function findOnEnter(e) {
  if (e.key !== 'Enter') return;
  view.q = ui.field.value;
  const [first] = found() || [];
  if (first) choose(first);
}
const PERIOD_OPTIONS = [
  { label: 'Hour', value: 'hour', tip: 'Messages of the last hour' },
  { label: 'Day', value: '', tip: 'Messages of the last day' },
  { label: 'Week', value: 'week', tip: 'Messages of the last week' },
  { label: 'All', value: 'all', tip: 'Every stored message' },
];
/** An export holds the tables of the period shown, and a picture of it the drawing as it stands; the HTML has both. */
async function readMap(read, ctx, as) {
  const narrowed = { hour: 'last hour', '': 'last day', week: 'last week' }[view.period];
  const picture = PICTURE.includes(as);
  const found = picture ? null : await read.map(ctx, since(), narrowed);
  if (!picture && as !== 'html') return found;
  const { mapPicture } = await import('../map-picture.js');
  const title = ['Map', narrowed].filter(Boolean).join(', ');
  const drawn = (name) => ({ kind: 'chart', title: name, svg: mapPicture(document.querySelector('.mp-svg'), name) });
  return picture ? { name: 'map', title, parts: [drawn(title)] } : { ...found, parts: [drawn('Drawing'), ...found.parts] };
}

function controls() {
  ui.field = h('input', {
    type: 'search',
    class: 'mp-find',
    'aria-label': 'Find on the map',
    placeholder: 'Find a session, group or thread',
    autocomplete: 'off',
    spellcheck: 'false',
    value: view.q,
    oninput: later,
    onkeydown: findOnEnter,
  });
  ui.period = radioGroup(PERIOD_OPTIONS, view.period, (v) => change({ period: v }), 'Period', 'seg2');
  ui.chips = [
    toggle('threads', 'Threads', view.threads, () => ({ threads: !view.threads })),
    toggle('groups', 'Groups', view.groups, () => ({ groups: !view.groups })),
  ];
  ui.save = downloadBtn('the map', [...ALL, ...PICTURE], readMap, { subs: MAP_SAYS });
  return h('div', { class: 'mp-bar' }, ui.period, ui.chips, ui.field, ui.save);
}
const tool = (label, text, onclick) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, text,
  onclick });
function build(main) {
  const box = h('div', { class: 'mp-box' });
  const about = h('p', { class: 'sr-only' });
  const tools = h('div', { class: 'mp-tools' },
    tool('Zoom in', '+', () => ui.camera.zoom(1.3)),
    tool('Zoom out', '\u2212', () => ui.camera.zoom(1 / 1.3)),
    h('button', { type: 'button', class: 'btn btn-outline btn-s', text: 'Fit', tip: 'Show the whole picture', onclick: () => ui.camera.fit() }));
  const note = h('div', { class: 'mp-note' });
  const frame = h('div', { class: 'panel mp-frame' }, about, box, note, tools, legend());
  const root = h('div', { class: 'page-in mp' });
  ui = { root, about, note, side: h('div', { class: 'mp-side' }), camera: null };
  root.append(controls(), h('div', { class: 'mp-grid' }, h('div', { class: 'mp-stage' }, frame), ui.side));
  main.replaceChildren(root);
  ui.camera = mapView(box, { choose, hover });
}
function fromAddress() {
  view = readView(asked());
  chosen = chosenFrom(where().args.join('/'));
}
/** After Back and Forward the controls say what the address says; none is rebuilt, so the focus stays. */
function showControls() {
  ui.field.value = view.q;
  ui.period.set(view.period);
  for (const chip of ui.chips) chip.setAttribute('aria-pressed', String(view[chip.dataset.k]));
}
window.addEventListener('popstate', () => { fromAddress(); focus = null; showControls(); paint(); count(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || !chosen || typing(e.target)) return;
  if (!document.querySelector('.layer.open, .menu')) choose(null);
});
onRedraw('message', (m) => {
  if (!ui || document.hidden || Date.now() + state.skew - m.createdAt > 15000) return;
  for (const to of m.recipients || []) ui.camera.flash(m.sender, to);
});

start({
  id: 'map',
  every: 4000,
  asks: ['status', 'inbox', 'groups'],
  async open(main) {
    fromAddress();
    if (!ui) build(main);
    paint();
    await load(main);
    return count();
  },
  refresh() { if (!document.hidden) count(); },
});
