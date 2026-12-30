/* Reads what an export holds. No DOM: the dashboard and `murmur export` use it, each with a source of its own.
   ctx.source answers as the broker does: threads(filter), thread(id), search(query, offset), replaced(threads), status(), groups(),
   usage(query), health(), map(sinceMs). ctx.noPaths leaves out folders, session ids and machine names.
   Where a reader takes handles or names, they are the rows a page shows, in its order; narrowed says what the page was narrowed to,
   for the title (usage makes its own words from its query). */
import {
  OLD, attentionSheet, commitSheet, decisionSheet, groupSheet, healthSheets, hitsSheet, joinedSheet, mapSessionsSheet, mapSheet, memberSheet, overviewSheet,
  rightNowSheet, sessionSheet, sinceSheet, threadSheet, treeSheet, unansweredSheet, usageParts,
} from './export-tables.js';
import { tagsIn } from './tags.js';
import { givenName } from './thread-name.js';

export { OLD };

/** Why there is no export, as a bare sentence. code: the broker's own for a name nobody has. */
export class ExportError extends Error {
  constructor(message, code = 'bad_request') {
    super(message);
    this.code = code;
  }
}

/* ---------- reading ---------- */

const PASSES = 5;
// A full page of the thread list (THREADS_MAX): a shorter one is the last.
const PAGE = 50;

// Every thread. A thread that gets a message while the pages are read moves to
// the top, so the list is read until a pass brings nothing new.
export async function allThreads(ctx, filter = {}) {
  const seen = new Map();
  for (let pass = 0; pass < PASSES; pass += 1) {
    const had = seen.size;
    let before;
    for (;;) {
      const page = await ctx.source.threads({ ...filter, ...(before === undefined ? {} : { before }) });
      for (const t of page) seen.set(t.threadId, t);
      if (page.length < PAGE) break;
      const last = page.at(-1);
      before = { lastAt: last.lastAt, threadId: last.threadId };
    }
    if (pass > 0 && seen.size === had) return [...seen.values()].sort((a, b) => b.lastAt - a.lastAt || b.threadId - a.threadId);
  }
  throw new ExportError('new threads kept arriving while the list was read; run it again');
}

// Every hit, page by page, until as many are read as there are.
export async function allHits(ctx, query) {
  for (let pass = 0; pass < PASSES; pass += 1) {
    const seen = new Map();
    let offset = 0;
    let found;
    do {
      found = await ctx.source.search(query, offset);
      for (const hit of found.hits) seen.set(hit.id, hit);
      offset += found.hits.length;
    } while (found.hits.length > 0 && offset < found.total);
    if (seen.size === found.total) return { hits: [...seen.values()], any: found.any === true };
  }
  throw new ExportError('new messages kept arriving while the search was read; run it again');
}

// The whole conversation a thread is part of, oldest part first; a loop ends it.
export async function chain(ctx, threadId) {
  const parts = [await ctx.source.thread(threadId)];
  const seen = new Set([threadId]);
  for (const [link, add] of [['continues', 'unshift'], ['continuedBy', 'push']]) {
    for (;;) {
      const next = parts.at(add === 'push' ? -1 : 0)[link];
      if (next === undefined || seen.has(next)) break;
      seen.add(next);
      parts[add](await ctx.source.thread(next));
    }
  }
  return parts;
}

/* ---------- conversations ---------- */

export async function bus(ctx) {
  const status = await ctx.source.status();
  const groups = await ctx.source.groups();
  return { peers: status.peers, now: status.now, tags: status.tags === true, groups };
}

// The first line as the broker cuts it (src/protocol.ts).
const firstOf = (body) => body.split('\n', 1)[0].trim().slice(0, 100);
const titleOf = ([first]) => givenName(first) || firstOf(first.messages[0]?.body ?? '') || 't' + String(first.threadId);

// A conversation as the writers take it. It names only who wrote, got a message or is tagged there.
export function talk(at, all, parts, replaced) {
  const messages = parts.flatMap((t) => t.messages);
  const used = new Set(messages.flatMap((m) => [m.sender, ...(m.deliveries ?? []).map((d) => d.recipient), ...tagsIn(m.body)]));
  const ids = new Set(parts.map((t) => t.threadId));
  return {
    kind: 'talk',
    title: titleOf(parts),
    names: Object.fromEntries(at.peers.filter((p) => used.has(p.handle)).map((p) => [p.handle, p.display ?? p.handle])),
    groups: at.groups.map((g) => g.name).filter((g) => used.has(g)),
    tags: at.tags,
    threads: parts,
    subthreads: all.filter((t) => t.parent !== null && ids.has(t.parent) && !ids.has(t.threadId))
      .map((t) => ({ threadId: t.threadId, title: givenName(t) || t.first })),
    replaced: Object.fromEntries(messages.flatMap((m) => (replaced.has(m.id) ? [[m.id, replaced.get(m.id)]] : []))),
  };
}

const titled = (title, narrowed) => (narrowed ? title + ', ' + narrowed : title);

/** Each conversation once, in the order of the thread list, read as it is asked for: who takes them holds what it wants. */
export async function* conversations(ctx, at, all, replaced) {
  const done = new Set();
  for (const { threadId } of all) {
    if (done.has(threadId)) continue;
    const one = talk(at, all, await chain(ctx, threadId), replaced);
    for (const t of one.threads) done.add(t.threadId);
    yield one;
  }
}

/* ---------- one of each: { name, title, parts }, name being what the files are called after ---------- */

// The commits of these threads and sessions, each once, newest first, with what was asked about it.
async function commitsOf(ctx, queries) {
  const found = new Map();
  try {
    for (const query of queries) {
      for (const c of (await ctx.source.commits(query)).commits) found.set(c.repo + ' ' + c.sha, c);
    }
    for (const [key, c] of found) if (c.checkpoint) found.set(key, await ctx.source.commit(c));
  } catch (e) {
    // A broker older than commits refuses the question: it has none to leave out.
    if (e.code !== 'bad_request') throw e;
    return [];
  }
  return [...found.values()].sort((a, b) => b.at - a.at);
}
// Nothing to add where there is no commit.
async function commitParts(ctx, queries) {
  const list = await commitsOf(ctx, queries);
  return list.length ? [commitSheet(ctx, list)] : [];
}

/** The commits alone, as their list on a page saves them. query: { thread } or { session }. */
export async function commits(ctx, query) {
  const list = await commitsOf(ctx, [query]);
  const name = query.session ?? 't' + String(query.thread);
  return { name: 'commits-' + name, title: 'Commits of ' + name, parts: [commitSheet(ctx, list)] };
}

export async function thread(ctx, word) {
  const id = /^t?(\d+)$/.exec(word)?.[1];
  if (id === undefined) throw new ExportError('a thread id is a number, not "' + word + '"');
  const parts = await chain(ctx, Number(id));
  const one = talk(await bus(ctx), await allThreads(ctx), parts, await ctx.source.replaced(parts));
  return { name: 'thread-' + id, title: one.title, parts: [one, ...await commitParts(ctx, parts.map((t) => ({ thread: t.threadId })))] };
}

export async function group(ctx, word) {
  const name = word.replace(/^@/, '');
  const at = await bus(ctx);
  const found = at.groups.find((g) => g.name === name);
  if (found === undefined) throw new ExportError('unknown group: ' + name, 'unknown_group');
  const decisions = await allHits(ctx, { query: '', group: name, kinds: ['decision', 'pivot'], sort: 'new' });
  const listed = await allThreads(ctx, { group: name });
  const all = await allThreads(ctx);
  const queue = listed.map((t) => t.threadId);
  const done = new Set();
  const conversations = [];
  // The queue grows with the threads that began inside one of these.
  for (const id of queue) {
    if (done.has(id)) continue;
    const parts = await chain(ctx, id);
    for (const t of parts) done.add(t.threadId);
    const ids = new Set(parts.map((t) => t.threadId));
    for (const t of all) if (t.parent !== null && ids.has(t.parent)) queue.push(t.threadId);
    conversations.push(parts);
  }
  const replaced = await ctx.source.replaced(conversations.flat());
  return {
    name: 'group-' + name, title: 'Group @' + name, parts: [
      groupSheet(ctx, { ...at, groups: [found] }, 'Details'),
      memberSheet(ctx, at, [found]),
      decisionSheet(ctx, decisions.hits),
      threadSheet(ctx, listed, true),
      ...await commitParts(ctx, conversations.flat().map((t) => ({ thread: t.threadId }))),
      ...conversations.map((parts) => talk(at, all, parts, replaced)),
    ],
  };
}

// What waits for a session's answer; an older broker sends its notices along. Inside an agent's session the broker shows no other one's inbox.
async function unanswered(ctx, handle) {
  let found;
  try {
    found = await ctx.source.inbox(handle);
  } catch (e) {
    if (e.code !== 'bad_request') throw e;
    return unansweredSheet(ctx, [], 'Only the owner can read what waits for another session.');
  }
  // A very old broker ignores the handle and answers with the owner's own inbox.
  if (found.handle !== handle) throw new ExportError(OLD);
  const messages = found.threads.flatMap((t) => t.messages).filter((m) => m.kind !== 'fyi' && m.kind !== 'status');
  return unansweredSheet(ctx, messages.sort((a, b) => b.id - a.id));
}

export async function session(ctx, handle) {
  const at = await bus(ctx);
  const peer = at.peers.find((p) => p.handle === handle);
  if (peer === undefined) throw new ExportError('unknown session: ' + handle, 'unknown_handle');
  const groups = at.groups.filter((g) => g.members.includes(handle));
  return {
    name: 'session-' + handle, title: 'Session ' + handle, parts: [
      sessionSheet(ctx, at, 'Details', [peer]),
      await unanswered(ctx, handle),
      joinedSheet(ctx, groups),
      threadSheet(ctx, await allThreads(ctx, { participant: handle })),
      ...await commitParts(ctx, [{ session: handle }]),
    ],
  };
}

/** query: the words, the filters and the order of a search, as the broker takes them. words: what was typed, where that differs. */
export async function search(ctx, query, words = query.query, narrowed = '') {
  const { hits, any } = await allHits(ctx, query);
  // A hit carries its first line; the whole text is in its thread, read one at a time.
  const bodies = new Map();
  for (const id of new Set(hits.map((h) => h.threadId))) {
    for (const m of (await ctx.source.thread(id)).messages) bodies.set(m.id, m.body);
  }
  const text = (hit) => {
    const body = bodies.get(hit.id);
    if (body === undefined) throw new ExportError('m' + String(hit.id) + ' could not be read');
    return body;
  };
  // The words may be a path, which noPaths keeps out of names and titles.
  const said = ctx.noPaths && /[\\/]/.test(words) ? '' : words;
  return {
    name: 'search ' + said, title: titled(said === '' ? 'Search' : 'Search: ' + said, narrowed),
    parts: [hitsSheet(ctx, hits, text, any ? 'No message has all these words. These have some of them.' : undefined)],
  };
}

/** The named ones of a list, in the order of the names. */
const inOrder = (list, key, names) => names.map((name) => list.find((x) => x[key] === name)).filter(Boolean);

/** query: { days, group, session, day }, the period and whose it is, and one day of it where the page shows one; 0 days is all of them.
    As on the page, the daily chart and table are of the period and the rest is of the day. */
export async function usage(ctx, query, handles) {
  const { day, ...period } = query;
  const u = await ctx.source.usage(period);
  const one = day ? await ctx.source.usage(query) : u;
  // Never the period's numbers under a day's name.
  if (one.days === null) throw new ExportError(OLD);
  const shown = handles ? { ...one, sessions: inOrder(one.sessions, 'handle', handles) } : one;
  const whose = [query.group && '@' + query.group, query.session].filter(Boolean).join(', ');
  const narrowed = [query.days && 'last ' + query.days + ' days', whose].filter(Boolean).join(', ');
  return { name: 'usage', title: titled('Usage', narrowed), narrowed, day, whose, parts: usageParts(ctx, u, shown, day) };
}

export async function health(ctx) {
  return { name: 'health', title: 'Health', parts: healthSheets(ctx, await ctx.source.health()) };
}

export async function sessions(ctx, handles, narrowed) {
  const at = await bus(ctx);
  const peers = handles ? inOrder(at.peers, 'handle', handles) : at.peers.filter((p) => !p.isOwner);
  return { name: 'sessions', title: titled('Sessions', narrowed), parts: [sessionSheet(ctx, at, 'Sessions', peers)] };
}

export async function groups(ctx, names) {
  const at = await bus(ctx);
  const shown = names ? inOrder(at.groups, 'name', names) : at.groups;
  return { name: 'groups', title: 'Groups', parts: [groupSheet(ctx, { ...at, groups: shown }), memberSheet(ctx, at, shown)] };
}

export async function map(ctx, sinceMs = 0, narrowed = '') {
  const answer = await ctx.source.map(sinceMs);
  return { name: 'map', title: titled('Map', narrowed), parts: [mapSheet(ctx, answer), mapSessionsSheet(ctx, answer)] };
}

/** The threads the tree of the Map page holds, the longer list. */
export async function tree(ctx, sinceMs = 0, narrowed = '') {
  const answer = await ctx.source.map(sinceMs, true);
  return { name: 'tree', title: titled('Tree', narrowed), parts: [treeSheet(ctx, answer)] };
}

/** shown: what only the page has. handles: the rows of "Right now". hits: what was decided since the last visit, where it has it.
    numbers: its tiles. attention, listed: every row of "Needs attention", and how many messages of the inbox are among them. */
export async function overview(ctx, { handles, hits, numbers, attention, listed }) {
  const at = await bus(ctx);
  const h = await ctx.source.health();
  const days = usageParts(ctx, await ctx.source.usage({ days: 14 }));
  return {
    name: 'overview', title: 'Overview', parts: [
      overviewSheet(ctx, numbers),
      attentionSheet(ctx, attention, listed, numbers.need),
      rightNowSheet(ctx, at, h.pairs, inOrder(at.peers, 'handle', handles)),
      healthSheets(ctx, h).find((p) => p.title === 'Who is waiting'),
      ...(hits ? [sinceSheet(ctx, hits)] : []),
      days.find((p) => p.kind === 'chart'),
      groupSheet(ctx, at),
    ],
  };
}

/** All tables, charts and conversations as one report. ctx.step(n, of) says which thread is read. Every thread is read first:
    their messages say what replaced what, so no thread is searched for it. */
export async function everything(ctx) {
  const at = await bus(ctx);
  const tables = [
    sessionSheet(ctx, at, 'Sessions', at.peers.filter((p) => !p.isOwner)), groupSheet(ctx, at), memberSheet(ctx, at, at.groups),
    ...(await usage(ctx, { days: 0 })).parts, ...(await health(ctx)).parts, ...(await map(ctx)).parts,
  ];
  const all = await allThreads(ctx);
  const read = new Map();
  for (const { threadId } of all) {
    ctx.step?.(read.size + 1, all.length);
    read.set(threadId, await ctx.source.thread(threadId));
  }
  const messages = [...read.values()].flatMap((t) => t.messages).sort((a, b) => a.id - b.id);
  const replaced = new Map(messages.filter((m) => m.supersedes).map((m) => [m.supersedes, m.id]));
  const kept = { ...ctx, source: { ...ctx.source, thread: async (id) => read.get(id) ?? ctx.source.thread(id) } };
  // A commit stands in the threads that name it and in the sessions that made it.
  const queries = [...all.map((t) => ({ thread: t.threadId })), ...at.peers.map((p) => ({ session: p.handle }))];
  const parts = [...tables, ...await commitParts(ctx, queries)];
  for await (const one of conversations(kept, at, all, replaced)) parts.push(one);
  return { name: 'all', title: 'murmur: everything', parts };
}

/** One table or chart of what a reader gave. named: the file says which, as where the command writes several. A part of one day
    ends with the day, which says more than the period. */
export function only(found, title, named = true) {
  const dated = found.day && title + ', ' + found.day;
  const part = found.parts.find((p) => p.title === title || p.title === dated);
  if (part === undefined) throw new ExportError('this table holds only what the switch leaves out');
  const narrowed = part.title === dated ? found.whose : found.narrowed;
  return { name: named ? found.name + ' ' + title : found.name, title: titled(part.title, narrowed), parts: [part] };
}
