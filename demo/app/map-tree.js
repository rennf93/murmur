/* The map's answer as a tree: teams, direct channels and the rest; their threads; what grew out of what. No DOM. */

export const QUIET_AFTER = 48 * 3600000;
/** What folds away, in the order the folds stand. */
export const FOLDS = ['quiet', 'resolved', 'archived'];
const newest = (a, b) => b.at - a.at || b.threadId - a.threadId;

function classOf(t, now) {
  if (t.archived) return 'archived';
  if (t.state === 'resolved') return 'resolved';
  return !t.waitsFor.length && now - t.at >= QUIET_AFTER ? 'quiet' : 'live';
}

/** threadId to parent, where the parent is in the answer. Those that name each other in a ring have none. */
function parentsOf(threads) {
  const here = new Set(threads.map((t) => t.threadId));
  const up = new Map(threads.filter((t) => here.has(t.parent)).map((t) => [t.threadId, t.parent]));
  const done = new Set();
  const ring = [];
  for (const id of up.keys()) {
    const path = [];
    let at = id;
    while (at !== undefined && !done.has(at) && !path.includes(at)) {
      path.push(at);
      at = up.get(at);
    }
    if (path.includes(at)) ring.push(...path.slice(path.indexOf(at)));
    for (const x of path) done.add(x);
  }
  for (const x of ring) up.delete(x);
  return up;
}

const countThreads = (nodes) => nodes.reduce((n, x) => n + 1 + countThreads(x.kids), 0);
/** The live ones stay; the rest goes into one fold of each sort, under what they stood under. */
function folded(nodes, under) {
  const live = nodes.filter((n) => n.cls === 'live').map((n) => ({ ...n, kids: folded(n.kids, n.key) }));
  const folds = FOLDS.flatMap((cls) => {
    const kids = nodes.filter((n) => n.cls === cls);
    return kids.length ? [{ key: under + ':' + cls, kind: 'fold', cls, count: countThreads(kids), kids }] : [];
  });
  return [...live, ...folds];
}

/** Level 1: each team by name, then the direct channels, then what has no team. Threads newest first.
    yours: in how many of its threads the owner is waited for. */
export function buildTree(threads, now, owner = null) {
  const up = parentsOf(threads);
  const below = new Map();
  const tops = new Map();
  for (const t of [...threads].sort(newest)) {
    const parent = up.get(t.threadId);
    const into = parent === undefined ? tops : below;
    const key = parent ?? (t.direct !== undefined ? 'direct' : t.group === null ? 'none' : 'g:' + t.group);
    if (!into.has(key)) into.set(key, []);
    into.get(key).push(t);
  }
  const node = (t) => {
    const kids = (below.get(t.threadId) ?? []).map(node);
    const live = classOf(t, now) === 'live' || kids.some((k) => k.cls === 'live');
    return { key: 't' + t.threadId, kind: 'thread', thread: t, kids, cls: live ? 'live' : classOf(t, now) };
  };
  const rank = (key) => (key === 'direct' ? 1 : key === 'none' ? 2 : 0);
  return [...tops.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((key) => {
    const nodes = tops.get(key).map(node);
    const kind = key === 'direct' || key === 'none' ? key : 'team';
    const waiting = (list, is) => list.reduce((n, x) => n + (is(x.thread.waitsFor) ? 1 : 0) + waiting(x.kids, is), 0);
    return { key, kind, name: kind === 'team' ? key.slice(2) : null, count: countThreads(nodes),
      waiting: waiting(nodes, (of) => of.length > 0), yours: waiting(nodes, (of) => of.includes(owner)), kids: folded(nodes, key) };
  });
}

/** What stands under a node on the page. A thread's conversations are its own children, or one node of them beside its sub-threads.
    talks(threadId): what was loaded, { roots, more, error } or undefined. */
export function childrenOf(node, talks) {
  if (node.kind === 'thread' && node.kids.length) {
    return [{ key: node.key + ':c', kind: 'talks', thread: node.thread }, ...node.kids];
  }
  if (node.kind !== 'thread' && node.kind !== 'talks') return node.kids ?? [];
  const id = node.thread.threadId;
  const found = talks(id);
  const own = (kind, more) => ({ key: 't' + id + ':' + kind, kind, thread: node.thread, ...more });
  if (!found?.roots) return [own(found?.error ? 'fail' : 'wait', { error: found?.error })];
  return [
    ...found.roots.map((root) => own('m' + root.id, { kind: 'conv', root })),
    ...(found.error ? [own('fail', { error: found.error })] : found.more > 0 ? [own('more', { count: found.more })] : []),
  ];
}

/** What lights a node: the typed words, else what was chosen on the map; null where there is neither. */
export function hitOf(words, chosen, nameOf) {
  const q = words.toLowerCase().trim();
  if (q) {
    return (n) => {
      if (n.kind === 'conv') return n.root.firstLine.toLowerCase().includes(q);
      const t = n.kind === 'thread' && n.thread;
      return !!t && [t.title, 't' + t.threadId, t.group === null ? '' : '@' + t.group, ...t.participants, ...t.participants.map(nameOf)]
        .join(' ').toLowerCase().includes(q);
    };
  }
  // A chosen group, the direct channels or no team is the one that opens, not a filter.
  const is = {
    session: (t) => t.participants.includes(chosen?.name),
    thread: (t) => t.threadId === chosen?.thread,
  }[chosen?.kind];
  return is ? (n) => n.kind === 'thread' && is(n.thread) : null;
}

/** The key of the one group that is open, or null. picked: the one clicked while something is looked for, null once shut. */
export function openTop(roots, { chosen, picked, marks }) {
  const want = chosen?.kind === 'group' ? 'g:' + chosen.name : ['direct', 'none'].includes(chosen?.kind) ? chosen.kind : null;
  if (picked === null) return null;
  const found = roots.map((r) => r.key).filter((key) => !marks || marks.way.has(key));
  return [picked, want].find((key) => found.includes(key)) ?? (marks ? found[0] ?? null : null);
}
/** hit(node): the typed words or the chosen one name it. lit: those; way: what has to open to show them. */
export function light(roots, hit, talks) {
  const lit = new Set();
  const way = new Set();
  const walk = (node) => {
    // Conversations count once they are loaded, and are not loaded to be searched.
    const held = node.kind === 'conv' || (['thread', 'talks'].includes(node.kind) && !node.kids?.length && !talks(node.thread.threadId));
    const under = held ? [] : childrenOf(node, talks).map(walk);
    if (under.includes(true)) way.add(node.key);
    if (hit(node)) lit.add(node.key);
    return lit.has(node.key) || way.has(node.key);
  };
  roots.forEach(walk);
  return { lit, way };
}

/** What stands on the page of these: all where nothing is looked for or one above was found, else what was found and the way to it. */
export const shownOf = (nodes, marks, under) => (!marks || under ? nodes
  : nodes.filter((n) => marks.lit.has(n.key) || marks.way.has(n.key)));

/** The arrow keys of a tree. items: what shows, in order, { level, open: true, false or null for a leaf }.
    Gives { to } an index, { toggle: true } for the one at `at`, or null. */
export function step(items, at, key) {
  const here = items[at];
  const go = (to) => (to >= 0 && to < items.length ? { to } : null);
  if (key === 'ArrowDown') return go(at + 1);
  if (key === 'ArrowUp') return go(at - 1);
  if (key === 'Home') return go(0);
  if (key === 'End') return go(items.length - 1);
  if (key === 'ArrowRight') {
    if (here.open === false) return { toggle: true };
    return here.open && items[at + 1]?.level > here.level ? { to: at + 1 } : null;
  }
  if (key !== 'ArrowLeft') return null;
  if (here.open) return { toggle: true };
  return go(items.slice(0, at).findLastIndex((x) => x.level < here.level));
}
