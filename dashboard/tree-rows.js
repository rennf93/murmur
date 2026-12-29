/* The tree of the map on the page: one list, a real link for every node, the arrow keys of a tree. What was drawn is kept:
   a refresh changes only what changed, and focus and open nodes stay. */
import { elsewhere, h } from './dom.js';
import { PART_SAYS, nameOf, now, plural, timeEl } from './format.js';
import { asked, chat, group, map, thread, withAsked } from './links.js';
import { buildTree, childrenOf, hitOf, light, openTop, shownOf, step } from './map-tree.js';
import { state } from './state.js';
import { roots as rootsOf } from './tree-roots.js';
import { talkStore } from './tree-talks.js';

const TOPS = ['team', 'direct', 'none'];
const listed = () => withAsked(chat(), { list: 'threads' });
/** What the address calls a group of the tree. */
const idOf = (n) => (n.kind === 'team' ? '@' + n.name : ':' + n.kind);
/** The page a group has of its own, and what its link says. */
export const pageOf = (n) => (n.kind === 'team' ? { href: group(n.name), text: 'Open the group page', tip: 'Its members, decisions and settings' }
  : n.kind === 'direct' ? { href: chat(), text: 'Open Chat', tip: 'The direct channels are read there' }
    : { href: listed(), text: 'Open the thread list', tip: 'These threads in Chat' });
const href = (n) => {
  if (TOPS.includes(n.kind)) return withAsked(map(idOf(n)), asked());
  if (n.kind === 'conv') return thread(n.thread.threadId) + '/c' + n.root.id;
  return n.thread ? thread(n.thread.threadId) : listed();
};
const named = (handles) => handles.map((x) => (x === state.owner ? 'you' : nameOf(x))).join(', ');
const waits = (handles) => ({ waits: handles.length ? 'Waits for ' + named(handles) : '', yours: handles.includes(state.owner) });
const count = (n) => (n.waiting ? n.waiting + (n.waiting === 1 ? ' waits' : ' wait') + (n.yours ? ', ' + n.yours + ' for you' : '') : '');
const badge = (text, tip) => h('span', { class: 'badge', tip, text });
const KIND_SAYS = { General: 'Opened without a topic: these people go on in it' };

/** A conversation, or the row that stands where the conversations of a thread are not all there. */
function talkSays(n) {
  if (n.kind === 'conv') {
    const r = n.root;
    return { title: r.firstLine || '(no text)', badges: [], meta: [nameOf(r.sender), plural(r.replies, 'reply', 'replies')],
      at: r.lastReplyAt ?? r.createdAt, ...waits(r.waitsFor) };
  }
  const title = n.kind === 'more' ? 'Show ' + plural(n.count, 'earlier one', 'earlier ones')
    : n.kind === 'fail' ? 'Could not load them, try again' : n.kind === 'wait' ? 'Loading\u2026' : 'Conversations';
  return { title, badges: [], meta: n.error ? [n.error] : [] };
}
/** What a node says: its title, badges, purpose and the line below; `waits` where somebody is waited for, `yours` where it is the owner. */
function saysOf(n, talks) {
  if (n.kind === 'thread') {
    const t = n.thread;
    // What the heading above it or its own title says already is not said twice.
    return { title: t.direct === undefined ? t.title : t.title.replace(/^Direct: /, ''),
      badges: [t.part && 'Part ' + t.part, t.general && !t.title.startsWith('General: ') && 'General',
        t.state === 'resolved' && 'Resolved', t.archived && 'Archived'].filter(Boolean),
      purpose: t.purpose ?? talks(t.threadId)?.purpose, meta: [plural(t.messages, 'message', 'messages')], at: t.at,
      ...waits(t.waitsFor) };
  }
  if (TOPS.includes(n.kind)) {
    return { title: n.kind === 'team' ? n.name : n.kind === 'direct' ? 'Direct channels' : 'No team', badges: [],
      meta: [plural(n.count, 'thread', 'threads')], waits: count(n), yours: n.yours > 0 };
  }
  if (n.kind === 'fold') return { title: n.count + ' ' + n.cls + (n.count === 1 ? ' thread' : ' threads'), badges: [], meta: [] };
  return talkSays(n);
}
function content(said) {
  return [
    h('span', { class: 'tr-t' }, h('b', { text: said.title }), said.badges.map((b) => badge(b, b.startsWith('Part ') ? PART_SAYS : KIND_SAYS[b]))),
    said.purpose ? h('span', { class: 'tr-p', text: said.purpose }) : null,
    said.meta.length || said.waits ? h('span', { class: 'tr-m' }, said.meta.map((text) => h('span', { text })),
      said.at ? timeEl(said.at, 'num') : null, said.waits ? h('span', { class: 'tr-w', text: said.waits }) : null) : null,
  ];
}

/** A click on a row that does something here; false for one whose link is followed. */
function act(tree, key, toggle) {
  const { node } = tree.rows.get(key);
  if (['fold', 'talks', ...TOPS].includes(node.kind)) toggle(key);
  else if (node.kind === 'more') tree.store.earlier(node.thread);
  else if (node.kind === 'fail') tree.store.retry(node.thread);
  else return false;
  return true;
}
/** The one tab stop. */
const tabStop = (rows, key) => { for (const [k, row] of rows) row.a.setAttribute('tabindex', k === key ? '0' : '-1'); };
/** The keys of a tree, and the clicks that do not follow a link. */
function wire(el, tree) {
  el.addEventListener('keydown', (e) => {
    const list = tree.items();
    const at = list.indexOf(e.target);
    if (at < 0 || e.metaKey || e.ctrlKey || e.altKey) return;
    const shown = list.map((a) => ({ level: Number(a.getAttribute('aria-level')), open: tree.rows().get(a.dataset.key).open }));
    const move = step(shown, at, e.key);
    if (!move) return;
    e.preventDefault();
    if (move.toggle) tree.toggle(e.target.dataset.key);
    else tree.focusAt(list[move.to]);
  });
  el.addEventListener('click', (e) => {
    const tw = e.target.closest('[data-tw]');
    if (tw) {
      tree.toggle(tw.dataset.tw);
      return;
    }
    const a = e.target.closest('[role="treeitem"]');
    if (!a) return;
    const key = a.dataset.key;
    tree.use(key);
    // A fold or a group opens where it is; its link is for a new tab.
    if (!elsewhere(e) && tree.act(key)) e.preventDefault();
  });
}

/** Point at a row or stand on it: its strand lights. */
function lit(el, hot) {
  const point = (e) => hot(e.target.closest?.('li')?.dataset.key ?? null);
  for (const type of ['pointerover', 'focusin']) el.addEventListener(type, point);
  el.addEventListener('pointerleave', () => hot(el.contains(document.activeElement) ? document.activeElement.dataset.key : null));
}

let ids = 0;
function make(key) {
  const id = 'tr-g' + (ids += 1);
  const row = { sig: '', tw: h('span', { class: 'tr-tw', 'aria-hidden': 'true', 'data-tw': key }),
    a: h('a', { role: 'treeitem', tabindex: '-1', 'data-key': key }), group: h('ul', { role: 'group', id }) };
  row.li = h('li', { role: 'none', 'data-key': key, class: 'tr-new' }, h('div', { class: 'tr-node' }, row.tw, row.a), row.group);
  row.li.addEventListener('animationend', () => row.li.classList.remove('tr-new'));
  return row;
}
/** Where it stands is set each time; what it says is drawn only when that changed. */
function update(row, node, { level, pos, size, open, up, talks, mark }) {
  Object.assign(row, { node, open, up });
  row.a.setAttribute('href', href(node));
  for (const [k, v] of [['aria-level', level], ['aria-posinset', pos], ['aria-setsize', size]]) row.a.setAttribute(k, String(v));
  if (open === null) {
    row.a.removeAttribute('aria-expanded');
    row.a.removeAttribute('aria-owns');
  } else {
    row.a.setAttribute('aria-expanded', String(open));
    row.a.setAttribute('aria-owns', row.group.id);
  }
  const said = saysOf(node, talks);
  const sig = JSON.stringify([said, open]);
  row.warn = said.yours;
  row.tw.setAttribute('data-o', open === null ? 'leaf' : open ? 'open' : 'shut');
  row.a.className = 'tr-a tr-' + node.kind + (said.yours ? ' tr-warn' : '') + mark;
  if (row.sig === sig) return;
  row.sig = sig;
  row.a.replaceChildren(...content(said).filter(Boolean));
}
/** The list made to hold these nodes, in place: a row that stays is moved, never built again. */
function patch(tree, list, all, { level, up, under }) {
  // Every group keeps its point: one without a find fades.
  const nodes = level === 1 ? all : shownOf(all, tree.marks, under);
  nodes.forEach((node, i) => {
    const lit = !!tree.marks?.lit.has(node.key);
    const row = tree.old.get(node.key) ?? make(node.key);
    tree.rows.set(node.key, row);
    const kids = childrenOf(node, tree.talks);
    const off = level === 1 && tree.marks && !tree.marks.way.has(node.key);
    const open = kids.length && !off ? tree.isOpen(node) : null;
    const mark = off ? ' tr-off' : lit && tree.typed ? ' tr-lit' : '';
    update(row, node, { level, pos: i + 1, size: nodes.length, open, up, talks: tree.talks, mark });
    if (list.children[i] !== row.li) list.insertBefore(row.li, list.children[i] ?? null);
    // Its conversations are on the page: read them, and again when it has moved on.
    if (open && (node.kind === 'talks' || (node.kind === 'thread' && !node.kids.length))) tree.store.ensure(node.thread);
    patch(tree, row.group, open ? kids : [], { level: level + 1, up: node.key, under: under || lit });
  });
  while (list.children.length > nodes.length) list.lastElementChild.remove();
}

/** The one tab stop, and focus where it was: a node that went away gives it to the one it stood under. */
function keep(tree, el, had, current) {
  let key = had ?? current;
  while (key && !tree.rows.has(key)) key = tree.old.get(key)?.up;
  const next = key ?? el.querySelector('[role="treeitem"]')?.dataset.key ?? null;
  tabStop(tree.rows, next);
  const a = tree.rows.get(next)?.a;
  if (had && a && document.activeElement !== a) a.focus({ preventScroll: true });
  return next;
}

/** What is kept from one drawing to the next: the rows, and what was opened or shut. */
function memory() {
  const opened = new Map();
  // What is opened or shut while something is looked for holds only until something else is.
  const during = new Map();
  const tree = { opened, during, rows: new Map(), old: new Map(), marks: null, typed: false, top: null,
    isOpen: (n) => (TOPS.includes(n.kind) ? n.key === tree.top
      : during.get(n.key) ?? (tree.marks?.way.has(n.key)
        || (opened.get(n.key) ?? (n.kind === 'thread' && n.kids.length > 0)))) };
  return tree;
}

/** Open or shut a row. A group is opened by the address, or only here while something is looked for. */
function flip(tree, key, choose, paint) {
  const row = tree.rows.get(key);
  if (row.open === null) return;
  const top = TOPS.includes(row.node.kind);
  if (top && !tree.marks) choose(row.open ? null : idOf(row.node));
  else {
    if (top) tree.picked = row.open ? null : key;
    else (tree.marks ? tree.during : tree.opened).set(key, !row.open);
    paint();
  }
  // Below each other, a group that shut above this one takes it up with it, maybe out of sight.
  if (top) row.a.scrollIntoView({ block: 'nearest' });
}

/** What is said of a chosen group that has nothing in the period, or undefined. */
const emptyOf = (c) => ({ group: 'No thread of @' + c?.name, direct: 'No direct channel', none: 'No thread without a team' })[c?.kind];

/** choose(id): a group was opened or shut, and the address says so. */
export function treeView({ choose }) {
  const tree = memory();
  let openNode = null;
  let find = { q: '', chosen: null };
  let sought = '';
  tree.store = talkStore(() => paint());
  tree.talks = tree.store.get;
  let threads = [];
  let current = null;
  const el = h('ul', { class: 'tr', role: 'tree', 'aria-label': 'Teams, their threads and what grew out of them' });
  const hint = h('p', { class: 'tr-hint' });
  const wrap = h('div', { class: 'tr-wrap' }, el, hint);
  const drawing = rootsOf(wrap, () => tree.rows);
  const items = () => [...el.querySelectorAll('[role="treeitem"]')];
  function paint(found = threads, asked = find) {
    threads = found;
    find = asked;
    const key = JSON.stringify([find.q.trim(), find.chosen?.id]);
    if (key !== sought) {
      tree.during.clear();
      tree.picked = undefined;
    }
    sought = key;
    const had = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    tree.old = tree.rows;
    tree.rows = new Map();
    const roots = buildTree(threads, now(), state.owner);
    // What was chosen is all there is to see then; typed words may name one in a crowd.
    tree.typed = !!find.q.trim();
    const hit = hitOf(find.q, find.chosen, nameOf);
    tree.marks = hit && light(roots, hit, tree.talks);
    tree.top = openTop(roots, { chosen: find.chosen, picked: tree.picked, marks: tree.marks });
    openNode = roots.find((n) => n.key === tree.top) ?? null;
    patch(tree, el, roots, { level: 1, up: null, under: false });
    wrap.classList.toggle('tr-shut', !openNode);
    hint.hidden = !!openNode;
    const empty = !tree.marks && emptyOf(find.chosen);
    hint.textContent = (empty ? empty + ' in this period. ' : '') + 'Choose a group to see its threads.';
    current = keep(tree, el, had, current);
    drawing.draw();
    return tree.marks ? tree.marks.lit.size > 0 : roots.length > 0;
  }
  function focusAt(a) {
    current = a.dataset.key;
    tabStop(tree.rows, current);
    a.focus();
  }
  const toggle = (key) => flip(tree, key, choose, paint);
  wire(el, { rows: () => tree.rows, items, toggle, focusAt, act: (key) => act(tree, key, toggle), use: (key) => { current = key; } });
  const first = () => items().find((a) => a.classList.contains('tr-lit'));
  lit(el, drawing.hot);
  return { el: wrap, paint, opened: () => openNode, goToFound: () => { const a = first(); if (a) focusAt(a); } };
}
