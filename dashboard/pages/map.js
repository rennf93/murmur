/* The map: who talks with whom. The address names what is chosen, the words after `?` how it is shown. */
import { debounce, elsewhere, h, radioGroup, typing } from '../dom.js';
import { lsGet, lsSet } from '../prefs.js';
import { state, onRedraw } from '../state.js';
import { nameOf, peerOf, plural } from '../format.js';
import { api } from '../api.js';
import { ALL, MAP_SAYS, PICTURE, downloadBtn } from '../download.js';
import { edge } from '../edge.js';
import { askFor, asked, map, where, withAsked } from '../links.js';
import { draw, failure, load, none, restartNote, skeleton } from '../rows.js';
import { DURING, PERIODS, around, buildGraph, chosenFrom, namedAround, threadId } from '../map-graph.js';
import { mapView } from '../map-view.js';
import { legend } from '../map-draw.js';
import { panelFor } from '../map-panel.js';
import { pageOf, treeView } from '../tree-rows.js';
import { start } from '../frame.js';

let ui = null;
let view = null; // { as: tree or map, period, threads, groups, q }
let chosen = null;
let data = null;
let focus = null; // the chosen session's or group's own threads
let graph = { points: [], lines: [] };
let failed = null;
let seq = 0;
let drawn = 0;

const KEPT = 'murmur-map-view';
const asView = (v) => (v === 'map' || v === 'tree' ? v : null);
const readView = (a) => ({
  as: asView(a.view) ?? asView(lsGet(KEPT)) ?? 'tree',
  period: a.period && Object.hasOwn(PERIODS, a.period) ? a.period : '',
  threads: a.threads === '1',
  groups: a.groups !== '0',
  q: a.q || '',
});
const viewParams = () => ({
  view: view.as === 'map' ? 'map' : null,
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
  // The tree asks for the longer list and lights the chosen one's threads itself.
  const narrow = hasOwn && view.as === 'map' ? '&' + chosen.kind + '=' + encodeURIComponent(chosen.name) : '';
  try {
    const at = view.as === 'tree' ? '/api/map?tree=1&since=' + since() : base;
    const [all, own] = await Promise.all([api(at), narrow ? api(base + narrow) : null]);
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
/** What is chosen, as the picture knows it: the direct channels and no team are the tree's own. */
const onMap = () => (chosen?.id.startsWith(':') ? null : chosen);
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
    id: onMap()?.id ?? null,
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
  const panels = panelFor({ data, focus, chosen: onMap(), threads: view.threads, on: chooseRow });
  const title = onMap() && panels[0].querySelector('h2');
  title?.setAttribute('tabindex', '-1');
  title?.setAttribute('data-k', 'title');
  return panels;
}
function stageNote() {
  if (!data) return failed ? failure(failed, count) : null;
  if (data.pairs === null) return restartNote();
  return nobody() ? none('Nobody wrote in this period.') : null;
}
function paintTree(note) {
  const t = ui.trees;
  const any = !note && data && t.view.paint(data.threads, { q: view.q, chosen });
  const said = note || (data && !any ? none('Nothing in this period matches.') : null);
  draw(t.note, said ? said.textContent : data ? '' : 'wait', () => said || (data ? null : skeleton()));
  const cut = !note && data && data.threadsTotal > data.threads.length;
  t.cut.hidden = !cut;
  if (cut) t.cut.textContent = 'The newest ' + data.threads.length + ' of ' + plural(data.threadsTotal, 'thread', 'threads') + '.';
  t.box.hidden = !any;
  const open = any && t.view.opened();
  t.go.hidden = !open;
  if (open) {
    const page = pageOf(open);
    t.go.setAttribute('href', page.href);
    t.go.textContent = page.text;
    t.go.dataset.tip = page.tip;
  }
  // A group that is chosen is the open one, and no filter.
  const only = chosen?.kind === 'session' || chosen?.kind === 'thread';
  const name = only && (chosen.kind === 'session' ? nameOf(chosen.name) : chosen.id);
  t.lit.hidden = !only || !!note;
  t.lit.textContent = (chosen?.kind === 'thread' ? 'Only ' : 'Only threads of ') + name + ' \u00d7';
}
/** Tree or picture: what was read for one is not what the other shows. */
function show(as) {
  view.as = as;
  lsSet(KEPT, as);
  sayAs();
  data = null;
  focus = null;
  askFor(viewParams());
  paint();
  count();
}
function paint() {
  // A broker that does not count pairs: nothing to save.
  ui.save.hidden = view.as === 'tree' || data?.pairs === null;
  ui.saveTree.hidden = view.as !== 'tree' || data?.pairs === null;
  const note = stageNote();
  draw(ui.note, note ? note.textContent : '', () => note);
  ui.root.classList.toggle('away', !!(failed && data));
  const tree = view.as === 'tree';
  ui.grid.hidden = tree;
  ui.trees.hidden = !tree;
  for (const chip of ui.chips) chip.hidden = tree;
  if (tree) {
    paintTree(note);
    return;
  }
  if (note) ui.camera.set({ points: [], lines: [] }, choice());
  else if (data?.pairs) {
    // A name nobody has adds no point.
    const known = chosen?.kind === 'session' && !peerOf(chosen.name) ? null : onMap();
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
  if (view.as === 'tree') {
    change({});
    ui.trees.view.goToFound();
    return;
  }
  const [first] = found() || [];
  if (first) choose(first);
}
const AS_OPTIONS = [
  { label: 'Tree', value: 'tree', tip: 'Teams, their threads and what grew out of what' },
  { label: 'Map', value: 'map', tip: 'Who talks with whom, as a picture' },
];
/** Links, so a view can open in a tab of its own. */
const asLink = ({ label, value, tip }) => h('a', { href: withAsked(where().args.length ? map(where().args.join('/')) : map(), { view: value }),
  'data-k': value, 'aria-current': value === view.as ? 'page' : null, tip, text: label, onclick: (e) => {
    if (elsewhere(e)) return;
    e.preventDefault();
    if (value !== view.as) show(value);
  } });
const sayAs = () => {
  for (const a of ui.as.children) if (a.dataset.k === view.as) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
};
const PERIOD_OPTIONS = [
  { label: 'Hour', value: 'hour', tip: 'Messages of the last hour' },
  { label: 'Day', value: '', tip: 'Messages of the last day' },
  { label: 'Week', value: 'week', tip: 'Messages of the last week' },
  { label: 'All', value: 'all', tip: 'Every stored message' },
];
const periodSaid = () => ({ hour: 'last hour', '': 'last day', week: 'last week' })[view.period];
const readTree = (read, ctx) => read.tree(ctx, since(), periodSaid());
/** An export holds the tables of the period shown, and a picture of it the drawing as it stands; the HTML has both. */
async function readMap(read, ctx, as) {
  const narrowed = periodSaid();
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
  // The tree is no drawing: its export is the list of its threads.
  ui.saveTree = downloadBtn('the tree', ALL, readTree);
  ui.as = h('nav', { class: 'seg mp-as', 'aria-label': 'Tree or map' }, AS_OPTIONS.map(asLink));
  return h('div', { class: 'mp-bar' }, ui.as, ui.period, ui.chips, ui.field, ui.save, ui.saveTree);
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
  ui = { root, about, note, side: h('div', { class: 'mp-side', id: 'mp-side' }), camera: null };
  // The handle is beside the list, which is drawn anew.
  ui.grid = h('div', { class: 'mp-grid' }, h('div', { class: 'mp-stage' }, frame), h('div', { class: 'mp-aside' }, ui.side, edge('map', ui.side)));
  const tree = { note: h('div'), cut: h('p', { class: 'muted', hidden: true }), view: treeView({ choose }),
    go: h('a', { class: 'btn btn-outline btn-s tr-go', hidden: true }),
    lit: h('button', { type: 'button', class: 'chip on tr-clear', hidden: true, tip: 'Show all the threads again', onclick: () => choose(null) }) };
  tree.box = h('div', { class: 'panel tr-box' }, tree.view.el);
  const above = h('div', { class: 'tr-above' }, tree.lit, tree.go);
  ui.trees = Object.assign(h('div', { class: 'tr-page' }, above, tree.note, tree.cut, tree.box), tree);
  root.append(controls(), ui.grid, ui.trees);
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
  sayAs();
  for (const chip of ui.chips) chip.setAttribute('aria-pressed', String(view[chip.dataset.k]));
}
window.addEventListener('popstate', () => {
  const was = view.as;
  fromAddress();
  // What was read for one view is not what the other shows.
  if (view.as !== was) data = null;
  focus = null;
  showControls();
  paint();
  count();
});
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
    askFor(viewParams());
    if (!ui) build(main);
    paint();
    await load(main);
    return count();
  },
  refresh() { if (!document.hidden) count(); },
});
