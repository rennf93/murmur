/* The search page: words and filters in the address, the hits below them. */
import { debounce, empty, h, icon, skRow } from '../dom.js';
import { state } from '../state.js';
import { KINDS, nameOf } from '../format.js';
import { api } from '../api.js';
import { ROOT, askFor, asked, withAsked } from '../links.js';
import { openMenu } from '../windows.js';
import { downloadBtn } from '../download.js';
import { draw, failure, load, restartNote } from '../rows.js';
import { PAGE_HITS, SINCE, asWords, filtered, readView, searchPath, takeFilters, viewParams } from '../search-query.js';
import { beside, results } from '../search-results.js';
import { beyond } from '../commit-search.js';
import { start } from '../frame.js';

const WIDE = window.matchMedia('(min-width: 1024px)');
const SINCE_LABEL = { '': 'Any time', day: 'Past day', week: 'Past week', month: 'Past month' };

let view = null;
let found = null; // the last answer, shown dimmed until the next is in
let threads = []; // whose name or first line matches
let failed = null;
let busy = false;
let seq = 0;
let drawn = 0;
let ui = null;

/** The next hits, after those already shown. The set is live: a hit can come twice, and the first page's total stays. */
function appended(old, next) {
  const shown = new Set(old.hits.map((m) => m.id));
  return {
    ...next,
    total: old.total,
    end: next.total,
    // How far the broker has been asked: a page of repeats must not be asked for again.
    read: (old.read ?? old.hits.length) + next.hits.length,
    hits: old.hits.concat(next.hits.filter((m) => !shown.has(m.id))),
    threads: { ...old.threads, ...next.threads },
  };
}
async function ask(offset) {
  const mine = ++seq;
  const path = searchPath(view, offset, Date.now());
  askFor(viewParams(view));
  busy = !!path;
  failed = null;
  if (!path) { found = null; threads = []; }
  paint();
  if (!path) return;
  const words = asWords(view.q).replace(/\*$/, '');
  try {
    const byName = words ? api('/api/threads?limit=6&text=' + encodeURIComponent(words)) : [];
    const [data, named] = await Promise.all([api(path), byName]);
    if (mine !== seq) return;
    // From all words to some of them, or back, is another set: from its start.
    if (offset && found && data.any !== found.any) return ask(0);
    found = offset && found ? appended(found, data) : data;
    threads = data.total === undefined ? [] : named;
  } catch (e) {
    if (mine !== seq) return;
    failed = e;
  }
  busy = false;
  paint();
}
const change = (patch) => { Object.assign(view, patch); ask(0); };
async function more() {
  const at = found.hits.length;
  await ask(found.read ?? at);
  // The first of the new ones takes the focus: the button moved down under them.
  ui.body.querySelector('[data-k="hit:' + found.hits[at]?.id + '"]')?.focus();
}
const chip = (key, text, on, tip, onclick) => h('button', { type: 'button', class: 'chip' + (on ? ' on' : ''),
  'data-k': key, tip, onclick }, text);
const menu = (key, text, on, label, tip, items) => {
  const node = chip(key, text, on, tip, (e) => openMenu(e.currentTarget, items(), { label }));
  node.setAttribute('aria-haspopup', 'menu');
  node.setAttribute('aria-expanded', 'false');
  return node;
};
const toggled = (k) => (view.kinds.includes(k)
  ? view.kinds.filter((x) => x !== k)
  : KINDS.filter((x) => x === k || view.kinds.includes(x)));
const pick = (key, value, label) => ({ label, checked: view[key] === value, run: () => change({ [key]: value }) });
const CLEAR = { kinds: [], from: '', group: '', thread: 0, since: '', current: false };
function senders() {
  const handles = state.peers.map((p) => p.handle).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  return [pick('from', '', 'Anyone'), ...handles.map((hd) => pick('from', hd, nameOf(hd)))];
}
const kindItems = () => KINDS.map((k) => ({
  label: k,
  many: true,
  checked: view.kinds.includes(k),
  run: () => change({ kinds: toggled(k) }),
}));
const groupItems = () => [
  pick('group', '', 'Any group'),
  ...state.groups.map((g) => pick('group', g.name, '@' + g.name)),
];
const sinceItems = () => ['', ...Object.keys(SINCE)].map((s) => pick('since', s, SINCE_LABEL[s]));
const sortItems = () => [pick('sort', '', 'Best match'), pick('sort', 'new', 'Newest first')];
function threadChip() {
  const title = found?.threads?.[view.thread]?.title || 't' + view.thread;
  return h('button', { type: 'button', class: 'chip on sr-thread-chip', 'data-k': 'thread',
    'aria-label': 'Remove the thread ' + title, tip: 'Search every thread again', onclick: () => change({ thread: 0 }) },
    h('span', { class: 'cut', text: 'In ' + title }),
    icon('x', 'xs'));
}
function chips() {
  const current = h('button', { type: 'button', class: 'chip', 'data-k': 'current',
    'aria-pressed': String(view.current), tip: 'Hide decisions that were replaced',
    text: 'Current decisions only', onclick: () => change({ current: !view.current }) });
  const clear = h('button', { type: 'button', class: 'text-btn', 'data-k': 'clear', text: 'Clear all', tip: 'Remove every filter',
    onclick: () => change(CLEAR) });
  return [
    menu('kinds', view.kinds.join(', ') || 'Any kind', view.kinds.length, 'Kinds', 'Filter by kind of message', kindItems),
    menu('from', view.from ? 'From ' + nameOf(view.from) : 'From anyone', view.from, 'Sender', 'Filter by who wrote it', senders),
    menu('group', view.group ? '@' + view.group : 'Any group', view.group, 'Group', 'Filter by group', groupItems),
    menu('since', SINCE_LABEL[view.since], view.since, 'Period', 'Filter by when it was sent', sinceItems),
    menu('sort', view.sort ? 'Newest first' : 'Best match', view.sort, 'Order', 'Change the order', sortItems),
    current,
    view.thread ? threadChip() : null,
    filtered(view) || view.current ? clear : null,
  ];
}
const example = (label, tip, params) => h('a', { class: 'btn btn-outline', tip, href: withAsked(ROOT + 'search', params),
  text: label });
function intro() {
  return h('div', { class: 'panel sr-start' }, h('div', { class: 'panel-b' },
    h('p', { class: 'none', text: 'Search every message by its words, a reference or a name. '
      + 'from:, in: and kind: narrow it down.' }),
    h('div', { class: 'sr-examples' },
      example('Latest decisions', 'Current ones, newest first', { kinds: 'decision', current: '1', sort: 'new' }),
      example('Questions of this week', 'Asked in the last seven days', { kinds: 'question', since: 'week', sort: 'new' }),
      state.owner ? example('What you wrote', 'Your messages, newest first', { from: state.owner, sort: 'new' }) : null)));
}
function filtersSaid() {
  return [
    view.kinds.join(', '),
    view.from && 'from ' + nameOf(view.from),
    view.group && '@' + view.group,
    view.thread && 'one thread',
    view.since && SINCE_LABEL[view.since].toLowerCase(),
    view.current && 'current decisions only',
  ].filter(Boolean).join(', ');
}
function nothing() {
  const said = filtersSaid();
  const hint = said ? 'Filters on: ' + said + '.' : 'Try fewer or different words.';
  const action = said ? { label: 'Clear filters', tip: 'Search again without them', run: () => change(CLEAR) } : null;
  return h('div', { class: 'panel sr-none' }, empty('search', 'Nothing found', hint, action));
}
function content() {
  if (failed && !found) return failure(failed, () => ask(0));
  if (searchPath(view, 0, 0) === null) return intro();
  if (!found) return h('div', { class: 'panel' }, skRow(), skRow(), skRow());
  if (found.total === undefined) return restartNote();
  const main = found.total ? results(found, more, view.q) : [nothing()];
  return h('div', { class: 'two sr-two' }, h('div', { class: 'sr-main' }, beyond(view.q), main),
    h('aside', { class: 'sr-side', 'aria-label': 'Also matching' }, beside(found, threads, view.q, WIDE.matches)));
}
/** Every hit of the words and filters as they stand, in the page's order. */
function readHits(read, ctx) {
  const q = asWords(view.q);
  return read.search(ctx, { query: q, kinds: view.kinds.length ? view.kinds : undefined, sender: view.from, group: view.group,
    threadId: view.thread || undefined, sinceMs: view.since ? Date.now() - SINCE[view.since] : undefined, current: view.current,
    sort: view.sort || undefined }, view.q.trim(), filtersSaid());
}

function paint() {
  ui.save.hidden = !found?.total || searchPath(view, 0, 0) === null;
  draw(ui.chips, String(++drawn), chips);
  ui.body.classList.toggle('stale', busy && !!found);
  ui.note.textContent = failed && found ? 'murmur cannot be reached. These are the last results.' : '';
  // An answer on its way redraws nothing: the results stay as they are, only dimmed.
  if (!busy || !found) draw(ui.body, String(drawn), content);
}
function typed(finished) {
  const took = takeFilters(ui.field.value, finished);
  if (took.rest !== ui.field.value) ui.field.value = took.rest;
  view.q = took.rest;
  view.kinds = KINDS.filter((k) => view.kinds.includes(k) || took.kinds.includes(k));
  if (took.from) view.from = took.from;
  if (took.group) view.group = took.group;
}
const later = debounce(() => ask(0), 200);
function build(main) {
  const field = h('input', {
    type: 'search',
    class: 'sr-field',
    'aria-label': 'Search messages',
    placeholder: 'Words, a reference or a name',
    autocomplete: 'off',
    spellcheck: 'false',
    oninput: () => { typed(false); later(); },
    onkeydown: (e) => { if (e.key === 'Enter') { typed(true); ask(0); } },
  });
  ui = {
    field,
    chips: h('div', { class: 'chips', role: 'group', 'aria-label': 'Filters' }),
    note: h('p', { class: 'muted', role: 'status' }),
    body: h('div', { class: 'sr-body-all' }),
  };
  ui.save = downloadBtn('the search', ['html', 'csv', 'json'], readHits);
  const bar = h('div', { class: 'sr-row' }, h('div', { class: 'sr-bar' }, icon('search'), field), ui.save);
  main.replaceChildren(h('div', { class: 'page-in' }, bar, ui.chips, ui.note, ui.body));
  WIDE.addEventListener('change', () => paint());
}

start({
  id: 'search',
  every: 4000,
  asks: ['status', 'inbox', 'groups'],
  async open(main) {
    view = readView(asked());
    if (!ui) build(main);
    ui.field.value = view.q;
    if (!view.q) ui.field.focus();
    paint();
    await load(main);
    return ask(0);
  },
  refresh() { if (failed) ask(0); },
});
