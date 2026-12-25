import { closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MurmurError, SEARCH_MAX, TAIL_MAX, THREADS_MAX, firstLine } from './protocol.js';
import type {
  ClientMessage, GroupsResult, HealthResult, MapResult, MessageKind, PeerStatus, SearchHit, SearchResult, StatusResult, TailResult,
  ThreadListEntry, ThreadResult, UsageListResult,
} from './protocol.js';
import { tagsIn } from './tags.js';

// What `murmur export` reads from the broker, and the files it makes of it. The
// writers are the dashboard's own modules, so both sides write the same files.

type Value = string | number | null;
// id: a number that names a message or a thread; a page writes it without separators.
type ColumnType = 'text' | 'number' | 'id' | 'day' | 'time' | 'file';
interface Sheet { kind: 'sheet'; title: string; note?: string; columns: Array<{ name: string; type: ColumnType }>; rows: Value[][] }
// narrow: the drawing a page shows on a phone; a file and JSON hold svg only.
interface Chart { kind: 'chart'; title: string; note?: string; svg: string; narrow?: string }
interface Talk {
  kind: 'talk'; title: string; names: Record<string, string>; groups: string[]; tags: boolean; threads: ThreadResult[];
  subthreads: Array<{ threadId: number; title: string }>; replaced: Record<number, number>;
}
type Part = Sheet | Chart | Talk;
interface Report { title: string; madeAt: number; zone: string; version: string; parts: Part[] }
type ChartRow = { label: string; value: number | null };
interface Writers {
  toCsv: (sheet: Sheet, zone: string) => string;
  toJson: (report: Report) => string;
  fileName: (what: string, ext: string, madeAt: number, zone: string) => string;
  toHtml: (report: Report) => string;
  daysSvg: (days: UsageListResult['days'], since: string | null) => string;
  dayRows: (days: UsageListResult['days'], since: string | null) => ChartRow[];
  partsSvg: (rows: ChartRow[], theme?: string, width?: number) => string;
}

export interface ExportRequest { what: string; args: string[]; as: string | null; out: string | null; noPaths: boolean }
export interface ExportContext {
  request: <T>(msg: Omit<ClientMessage, 'v' | 'id'>) => Promise<T>;
  now: number;
  zone: string;
  cwd: string;
  version: string;
}
interface Reader extends ExportContext { writers: Writers; noPaths: boolean }
// name: what the files are called after.
interface Found { name: string; title: string; parts: Part[] }

const FORMATS: Record<string, string[]> = {
  thread: ['html', 'json'], group: ['html', 'json'], session: ['html', 'json'], search: ['html', 'csv', 'json'],
  usage: ['html', 'json', 'csv', 'svg'], health: ['html', 'json', 'csv'], sessions: ['html', 'json', 'csv'], groups: ['html', 'json', 'csv'],
  map: ['html', 'json', 'csv'], all: [],
};
const NEEDS_WORD: Record<string, string> = { thread: 'a thread id', group: 'a group name', session: 'a handle', search: 'words to search for' };

const no = (text: string): MurmurError => new MurmurError('bad_request', 'murmur export: ' + text);

// The one argument a command takes (search: all its words), and the format.
function checked(req: ExportRequest): { word: string; as: string } {
  const formats = Object.hasOwn(FORMATS, req.what) ? FORMATS[req.what] : undefined;
  if (formats === undefined) throw no('can export ' + Object.keys(FORMATS).join(', ') + ', not "' + req.what + '"');
  const needs = NEEDS_WORD[req.what];
  if (needs === undefined ? req.args.length > 0 : req.args.length === 0 || (req.what !== 'search' && req.args.length > 1)) {
    throw no(req.what + ' takes ' + (needs ?? 'no argument'));
  }
  if (req.what === 'all') {
    if (req.as !== null) throw no('all writes a folder of HTML, CSV and JSON files and takes no --as');
    return { word: '', as: '' };
  }
  const as = req.as ?? 'html';
  if (req.what === 'map' && as === 'svg') throw no('the map drawing comes from the dashboard; the command writes the map as html, csv or json');
  if (!formats.includes(as)) throw no(req.what + ' can be exported as ' + formats.join(', ') + ', not ' + as);
  return { word: req.args.join(' '), as };
}

/* ---------- reading ---------- */

const PASSES = 5;

// Every thread. A thread that gets a message while the pages are read moves to
// the top, so the list is read until a pass brings nothing new.
async function allThreads(ctx: Reader, filter: { group?: string; participant?: string } = {}): Promise<ThreadListEntry[]> {
  const seen = new Map<number, ThreadListEntry>();
  for (let pass = 0; pass < PASSES; pass += 1) {
    const had = seen.size;
    let before: { lastAt: number; threadId: number } | undefined;
    for (;;) {
      const page: ThreadListEntry[] = await ctx.request<ThreadListEntry[]>({
        type: 'threads', limit: THREADS_MAX, ...filter, ...(before === undefined ? {} : { before }),
      } as Omit<ClientMessage, 'v' | 'id'>);
      for (const t of page) seen.set(t.threadId, t);
      if (page.length < THREADS_MAX) break;
      const last = page.at(-1) as ThreadListEntry;
      before = { lastAt: last.lastAt, threadId: last.threadId };
    }
    if (pass > 0 && seen.size === had) return [...seen.values()].sort((a, b) => b.lastAt - a.lastAt || b.threadId - a.threadId);
  }
  throw no('new threads kept arriving while the list was read; run it again');
}

// Every hit, page by page, until as many are read as there are.
async function allHits(ctx: Reader, query: { query: string; group?: string; kinds?: MessageKind[] }): Promise<{ hits: SearchHit[]; any: boolean }> {
  for (let pass = 0; pass < PASSES; pass += 1) {
    const seen = new Map<number, SearchHit>();
    let offset = 0;
    let found: SearchResult;
    do {
      found = await ctx.request<SearchResult>({ type: 'search', ...query, offset, limit: SEARCH_MAX, sort: 'new' } as Omit<ClientMessage, 'v' | 'id'>);
      for (const hit of found.hits) seen.set(hit.id, hit);
      offset += found.hits.length;
    } while (found.hits.length > 0 && offset < (found.total as number));
    if (seen.size === found.total) return { hits: [...seen.values()], any: found.any === true };
  }
  throw no('new messages kept arriving while the search was read; run it again');
}

const threadOf = (ctx: Reader, threadId: number): Promise<ThreadResult> =>
  ctx.request<ThreadResult>({ type: 'thread', threadId, sinceSeq: -1, full: true, deliveries: true } as Omit<ClientMessage, 'v' | 'id'>);

// The whole conversation a thread is part of, oldest part first; a loop ends it.
async function chain(ctx: Reader, threadId: number): Promise<ThreadResult[]> {
  const parts = [await threadOf(ctx, threadId)];
  const seen = new Set([threadId]);
  for (const [link, add] of [['continues', 'unshift'], ['continuedBy', 'push']] as const) {
    for (;;) {
      const next = (parts.at(add === 'push' ? -1 : 0) as ThreadResult)[link];
      if (next === undefined || seen.has(next)) break;
      seen.add(next);
      parts[add](await threadOf(ctx, next));
    }
  }
  return parts;
}

// Which message replaced which, from every message after `after`: the newer one may stand in another thread.
async function replacements(ctx: Reader, after: number): Promise<Map<number, number>> {
  const found = new Map<number, number>();
  let afterId = after;
  for (;;) {
    const { messages } = await ctx.request<TailResult>({ type: 'tail', afterId, limit: TAIL_MAX } as Omit<ClientMessage, 'v' | 'id'>);
    if (messages.length === 0) return found;
    for (const m of messages) if (m.supersedes !== null) found.set(m.supersedes, m.id);
    afterId = (messages.at(-1) as { id: number }).id;
  }
}

/* ---------- conversations ---------- */

// now: the broker's clock, which the ages in peers are counted back from.
interface Bus { peers: PeerStatus[]; now: number; tags: boolean; groups: GroupsResult[] }
async function bus(ctx: Reader): Promise<Bus> {
  const status = await ctx.request<StatusResult>({ type: 'status', detail: true } as Omit<ClientMessage, 'v' | 'id'>);
  const groups = await ctx.request<GroupsResult[]>({ type: 'groups', action: 'list', detail: true } as Omit<ClientMessage, 'v' | 'id'>);
  return { peers: status.peers, now: status.now, tags: status.tags === true, groups };
}

const titleOf = (parts: ThreadResult[]): string => {
  const first = parts[0] as ThreadResult;
  return first.name || firstLine(first.messages[0]?.body ?? '') || 't' + String(first.threadId);
};

// A conversation as the writers take it. It names only who wrote, got a message or is tagged there.
function talk(at: Bus, all: ThreadListEntry[], parts: ThreadResult[], replaced: Map<number, number>): Talk {
  const messages = parts.flatMap((t) => t.messages);
  const used = new Set(messages.flatMap((m) => [m.sender, ...(m.deliveries ?? []).map((d) => d.recipient), ...tagsIn(m.body as string)]));
  const ids = new Set(parts.map((t) => t.threadId));
  return {
    kind: 'talk',
    title: titleOf(parts),
    names: Object.fromEntries(at.peers.filter((p) => used.has(p.handle)).map((p) => [p.handle, p.display ?? p.handle])),
    groups: at.groups.map((g) => g.name).filter((g) => used.has(g)),
    tags: at.tags,
    threads: parts,
    subthreads: all.filter((t) => t.parent !== null && ids.has(t.parent) && !ids.has(t.threadId))
      .map((t) => ({ threadId: t.threadId, title: t.name || t.first })),
    replaced: Object.fromEntries(messages.flatMap((m) => (replaced.has(m.id) ? [[m.id, replaced.get(m.id) as number]] : []))),
  };
}

/* ---------- tables ---------- */

// place: a folder, a machine or a session id, left out with --no-paths.
type Column<T> = [name: string, type: ColumnType, get: (row: T) => Value | undefined, place?: 'place'];
function sheet<T>(ctx: Reader, title: string, rows: T[], columns: Array<Column<T>>, note?: string): Sheet {
  const kept = columns.filter((c) => !(ctx.noPaths && c[3] === 'place'));
  return {
    kind: 'sheet', title, ...(note === undefined ? {} : { note }), columns: kept.map(([name, type]) => ({ name, type })),
    rows: rows.map((row) => kept.map((c) => c[2](row) ?? null)),
  };
}
const yes = (v: unknown): string => (v ? 'yes' : 'no');

function sessionSheet(ctx: Reader, at: Bus, title: string, peers: PeerStatus[]): Sheet {
  return sheet(ctx, title, peers, [
    ['Handle', 'text', (p) => p.handle], ['Name', 'text', (p) => p.display], ['Role', 'text', (p) => p.role], ['Client', 'text', (p) => p.client],
    ['State', 'text', (p) => p.presence], ['Waiting messages', 'number', (p) => p.unread],
    ['Last active', 'time', (p) => (p.lastActivityAgeMs === null ? null : at.now - p.lastActivityAgeMs)],
    ['First seen', 'time', (p) => p.createdAt], ['Archived', 'text', (p) => yes(p.archived)],
    ['Groups', 'text', (p) => at.groups.filter((g) => g.members.includes(p.handle)).map((g) => g.name).join(', ')],
    ['Folder', 'text', (p) => p.cwd, 'place'], ['Machine', 'text', (p) => p.machine, 'place'], ['Session id', 'text', (p) => p.sessionId, 'place'],
  ]);
}

function groupSheet(ctx: Reader, at: Bus): Sheet {
  return sheet(ctx, 'Groups', at.groups, [
    ['Group', 'text', (g) => g.name], ['Members', 'number', (g) => g.members.length], ['Created', 'time', (g) => g.createdAt],
    ['Conversation', 'id', (g) => g.threadId], ['Threads', 'number', (g) => g.threads], ['Decisions', 'number', (g) => g.decisions],
    ['Threads waiting', 'number', (g) => g.waiting], ['Messages in 7 days', 'number', (g) => g.week], ['Last message', 'time', (g) => g.lastAt],
    ['Who starts threads', 'text', (g) => g.starters ?? 'all'],
  ]);
}

function memberSheet(ctx: Reader, at: Bus, groups: GroupsResult[]): Sheet {
  const peers = new Map(at.peers.map((p) => [p.handle, p]));
  const rows = groups.flatMap((g) => g.members.map((handle) => ({ group: g.name, handle, peer: peers.get(handle) })));
  return sheet(ctx, 'Members', rows, [
    ['Group', 'text', (r) => r.group], ['Handle', 'text', (r) => r.handle], ['Name', 'text', (r) => r.peer?.display],
    ['State', 'text', (r) => r.peer?.presence], ['Archived', 'text', (r) => yes(r.peer?.archived)],
  ]);
}

function threadSheet(ctx: Reader, threads: ThreadListEntry[]): Sheet {
  return sheet(ctx, 'Threads', threads, [
    ['Thread', 'id', (t) => t.threadId], ['Title', 'text', (t) => t.name || t.first], ['Group', 'text', (t) => t.group],
    ['State', 'text', (t) => t.state], ['Messages', 'number', (t) => t.messages], ['Last message', 'time', (t) => t.lastAt],
    ['Participants', 'text', (t) => t.participants.join(', ')],
  ]);
}

// The broker counts in characters; four are about one token (dashboard/usage-sums.js).
const tokens = (chars: number): number => Math.round(chars / 4);

const NARROW = 360;

async function usage(ctx: Reader): Promise<{ sheets: Sheet[]; charts: Chart[] }> {
  const u = await ctx.request<UsageListResult>({ type: 'usage', list: true, days: 0 } as Omit<ClientMessage, 'v' | 'id'>);
  const days = [...u.days].reverse();
  const sheets = [
    sheet(ctx, 'Tokens per day', days, [['Day', 'day', (d) => d.day], ['New', 'number', (d) => d.fresh], ['From cache', 'number', (d) => d.cached]]),
    sheet(ctx, 'By session', u.sessions, [
      ['Session', 'text', (s) => s.handle], ['Client', 'text', (s) => s.client], ['Model', 'text', (s) => s.model],
      ['New', 'number', (s) => s.fresh], ['From cache', 'number', (s) => s.cached],
      ['Through murmur (estimate)', 'number', (s) => tokens(s.chars)], ['Left out (estimate)', 'number', (s) => tokens(s.left)],
    ]),
  ];
  const { left, other } = u;
  const net = left.lookup + left.card + left.shortened - left.own;
  // With what was written on both sides, as the Usage page compares them.
  const ways = other === null ? [] : [
    { label: 'With murmur', value: tokens(other.murmur + other.written) },
    { label: 'With SendMessage, one message for each reader', value: tokens(other.once + other.copied) },
    { label: 'A shared log, last 50 messages read each time', value: tokens(other.last50 + other.written) },
    { label: 'The whole conversation read each time', value: tokens(other.whole + other.written) },
  ];
  const parts = (rows: ChartRow[]): { svg: string; narrow: string } => ({ svg: ctx.writers.partsSvg(rows), narrow: ctx.writers.partsSvg(rows, 'light', NARROW) });
  const charts: Chart[] = [
    {
      kind: 'chart', title: 'New tokens per day', svg: ctx.writers.daysSvg(u.days, u.since),
      narrow: ctx.writers.partsSvg(ctx.writers.dayRows(days, u.since), 'light', NARROW),
    },
    {
      kind: 'chart', title: 'Left out by murmur, part by part (tokens, estimate)',
      ...parts([
        { label: 'Lookups', value: tokens(left.lookup) }, { label: 'One-line cards', value: tokens(left.card) },
        { label: 'Shortened messages', value: tokens(left.shortened) }, { label: 'murmur itself', value: 0 - tokens(left.own) },
        { label: 'Net left out', value: tokens(net) },
      ]),
    },
    {
      kind: 'chart', title: 'The same conversations, other ways (tokens, estimate)',
      ...(other === null ? { note: 'No full day has been counted yet.' } : {}), ...parts(ways),
    },
  ];
  return { sheets, charts };
}

const cut = (shown: number, total: number): string | undefined =>
  (total > shown ? 'The first ' + String(shown) + ' of ' + String(total) + ': the broker lists no more.' : undefined);

async function health(ctx: Reader): Promise<Sheet[]> {
  const h = await ctx.request<HealthResult>({ type: 'health' } as Omit<ClientMessage, 'v' | 'id'>);
  const sheets = [
    sheet(ctx, 'Who is waiting', h.waiting, [
      ['From', 'text', (w) => w.from], ['Waits on', 'text', (w) => w.on.join(', ')], ['Message', 'id', (w) => w.messageId],
      ['Thread', 'id', (w) => w.threadId], ['Subject', 'text', (w) => w.subject], ['Since', 'time', (w) => w.since],
      ['Paused', 'text', (w) => yes(w.paused)],
    ], cut(h.waiting.length, h.waitingTotal)),
    sheet(ctx, 'Waiting to be delivered', h.undelivered.list, [['Session', 'text', (u) => u.handle], ['Messages', 'number', (u) => u.messages]],
      cut(h.undelivered.list.length, h.undelivered.sessions)),
    sheet(ctx, 'Close to a limit', h.near.sessions, [
      ['Session', 'text', (s) => s.handle], ['Messages', 'number', (s) => s.backlog], ['Limit', 'number', (s) => s.limit],
      ['Groups', 'text', (s) => s.groups.join(', ')],
    ]),
    sheet(ctx, 'Refused', h.refused.last, [
      ['At', 'time', (r) => r.at], ['From', 'text', (r) => r.from], ['To', 'text', (r) => r.to.join(', ')], ['Reason', 'text', (r) => r.code],
      ['Full inboxes', 'text', (r) => r.full?.join(', ')],
    ], cut(h.refused.last.length, h.refused.total)),
    sheet(ctx, 'Who wrote to whom in the last hour', h.pairs, [
      ['One', 'text', (p) => p.a], ['Other', 'text', (p) => p.b], ['Messages', 'number', (p) => p.count], ['Last', 'time', (p) => p.at],
      ['Thread', 'id', (p) => p.threadId], ['Message', 'id', (p) => p.messageId], ['Subject', 'text', (p) => p.subject],
    ]),
  ];
  // Nothing in this table but machine names.
  if (!ctx.noPaths) {
    sheets.push(sheet(ctx, 'Machines', h.machines, [
      ['Machine', 'text', (m) => m.name], ['Live sessions', 'number', (m) => m.live], ['Last heard', 'time', (m) => m.heardAt],
      ['Holds the bus', 'text', (m) => yes(m.bus)],
    ]));
  }
  return sheets;
}

async function mapPairs(ctx: Reader): Promise<Sheet> {
  const map = await ctx.request<MapResult>({ type: 'map', sinceMs: 0 } as Omit<ClientMessage, 'v' | 'id'>);
  return sheet(ctx, 'Map pairs', map.pairs, [
    ['One', 'text', (p) => p.a], ['Other', 'text', (p) => p.b], ['Messages', 'number', (p) => p.count], ['Threads', 'number', (p) => p.threads],
    ['Last message', 'time', (p) => p.at],
  ]);
}

/* ---------- one of each ---------- */

// Loops, not spreads into a call: a large group has more messages than a call takes arguments.
const lowest = (talks: ThreadResult[][]): number =>
  talks.flat().reduce((low, t) => t.messages.reduce((least, m) => Math.min(least, m.id), low), Infinity);

async function thread(ctx: Reader, word: string): Promise<Found> {
  const id = /^t?(\d+)$/.exec(word)?.[1];
  if (id === undefined) throw no('a thread id is a number, not "' + word + '"');
  const parts = await chain(ctx, Number(id));
  const one = talk(await bus(ctx), await allThreads(ctx), parts, await replacements(ctx, lowest([parts])));
  return { name: 'thread-' + id, title: one.title, parts: [one] };
}

async function group(ctx: Reader, word: string): Promise<Found> {
  const name = word.replace(/^@/, '');
  const at = await bus(ctx);
  const found = at.groups.find((g) => g.name === name);
  if (found === undefined) throw new MurmurError('unknown_group', 'murmur export: unknown group: ' + name);
  const decisions = await allHits(ctx, { query: '', group: name, kinds: ['decision', 'pivot'] });
  const listed = await allThreads(ctx, { group: name });
  const all = await allThreads(ctx);
  const queue = listed.map((t) => t.threadId);
  const done = new Set<number>();
  const conversations: ThreadResult[][] = [];
  // The queue grows with the threads that began inside one of these.
  for (const id of queue) {
    if (done.has(id)) continue;
    const parts = await chain(ctx, id);
    for (const t of parts) done.add(t.threadId);
    const ids = new Set(parts.map((t) => t.threadId));
    for (const t of all) if (t.parent !== null && ids.has(t.parent)) queue.push(t.threadId);
    conversations.push(parts);
  }
  const replaced = conversations.length === 0 ? new Map<number, number>() : await replacements(ctx, lowest(conversations));
  return {
    name: 'group-' + name, title: 'Group @' + name, parts: [
      memberSheet(ctx, at, [found]),
      sheet(ctx, 'Decisions', decisions.hits, [
        ['Message', 'id', (m) => m.id], ['Thread', 'id', (m) => m.threadId], ['Time', 'time', (m) => m.createdAt],
        ['From', 'text', (m) => m.sender], ['Kind', 'text', (m) => m.kind], ['First line', 'text', (m) => m.firstLine],
        ['Replaced by', 'text', (m) => (m.supersededBy === undefined ? '' : 'm' + String(m.supersededBy))],
      ]),
      threadSheet(ctx, listed),
      ...conversations.map((parts) => talk(at, all, parts, replaced)),
    ],
  };
}

async function session(ctx: Reader, handle: string): Promise<Found> {
  const at = await bus(ctx);
  const peer = at.peers.find((p) => p.handle === handle);
  if (peer === undefined) throw new MurmurError('unknown_handle', 'murmur export: unknown session: ' + handle);
  const groups = at.groups.filter((g) => g.members.includes(handle));
  return {
    name: 'session-' + handle, title: 'Session ' + handle, parts: [
      sessionSheet(ctx, at, 'Details', [peer]),
      sheet(ctx, 'Groups', groups, [['Group', 'text', (g) => g.name], ['Members', 'number', (g) => g.members.length]]),
      threadSheet(ctx, await allThreads(ctx, { participant: handle })),
    ],
  };
}

async function search(ctx: Reader, words: string): Promise<Found> {
  const { hits, any } = await allHits(ctx, { query: words });
  // A hit carries its first line; the whole text is in its thread, read one at a time.
  const bodies = new Map<number, string>();
  for (const id of new Set(hits.map((h) => h.threadId))) {
    for (const m of (await threadOf(ctx, id)).messages) bodies.set(m.id, m.body as string);
  }
  const text = (hit: SearchHit): string => {
    const body = bodies.get(hit.id);
    if (body === undefined) throw no('m' + String(hit.id) + ' could not be read');
    return body;
  };
  // The words may be a path, which --no-paths keeps out of names and titles.
  const said = ctx.noPaths && /[\\/]/.test(words) ? '' : words;
  return {
    name: 'search ' + said, title: said === '' ? 'Search' : 'Search: ' + said,
    parts: [sheet(ctx, 'Messages', hits, [
      ['Message', 'id', (m) => m.id], ['Thread', 'id', (m) => m.threadId], ['Time', 'time', (m) => m.createdAt],
      ['From', 'text', (m) => m.sender], ['Kind', 'text', (m) => m.kind], ['Verdict', 'text', (m) => m.verdict],
      ['References', 'text', (m) => m.references.join(', ')],
      ['Replaced by', 'text', (m) => (m.supersededBy === undefined ? '' : 'm' + String(m.supersededBy))], ['Text', 'text', text],
    ], any ? 'No message has all these words. These have some of them.' : undefined)],
  };
}

const TABLES: Record<string, (ctx: Reader) => Promise<Part[]>> = {
  usage: async (ctx) => {
    const { sheets, charts } = await usage(ctx);
    return [...charts, ...sheets];
  },
  health,
  sessions: async (ctx) => {
    const at = await bus(ctx);
    return [sessionSheet(ctx, at, 'Sessions', at.peers.filter((p) => !p.isOwner))];
  },
  groups: async (ctx) => {
    const at = await bus(ctx);
    return [groupSheet(ctx, at), memberSheet(ctx, at, at.groups)];
  },
  map: async (ctx) => [{ ...(await mapPairs(ctx)), note: 'The drawing of the map is exported from the dashboard.' }],
};

async function find(ctx: Reader, what: string, word: string): Promise<Found> {
  if (what === 'thread') return thread(ctx, word);
  if (what === 'group') return group(ctx, word);
  if (what === 'session') return session(ctx, word);
  if (what === 'search') return search(ctx, word);
  return { name: what, title: what[0]!.toUpperCase() + what.slice(1), parts: await TABLES[what]!(ctx) };
}

/* ---------- writing ---------- */

interface File { name: string; text: string }

const report = (ctx: Reader, title: string, parts: Part[]): Report =>
  ({ title, madeAt: ctx.now, zone: ctx.zone, version: ctx.version, parts });
const named = (ctx: Reader, what: string, ext: string): string => ctx.writers.fileName(what, ext, ctx.now, ctx.zone);

function filesOf(ctx: Reader, found: Found, as: string): File[] {
  const { name, title, parts } = found;
  if (as === 'html') return [{ name: named(ctx, name, as), text: ctx.writers.toHtml(report(ctx, title, parts)) }];
  if (as === 'json') return [{ name: named(ctx, name, as), text: ctx.writers.toJson(report(ctx, title, parts)) }];
  // CSV and SVG hold one table or one chart each.
  const each = parts.filter((p): p is Sheet | Chart => p.kind === (as === 'csv' ? 'sheet' : 'chart'));
  return each.map((p) => ({
    name: named(ctx, each.length > 1 ? name + ' ' + p.title : name, as),
    text: p.kind === 'sheet' ? ctx.writers.toCsv(p, ctx.zone) : p.svg,
  }));
}

// The files of one run: each is new, and all of them go again when one fails.
function output() {
  const files: string[] = [];
  let folder: string | null = null;
  return {
    folder(path: string): void {
      if (existsSync(path)) return;
      mkdirSync(path, { mode: 0o700 });
      folder = path;
    },
    // Readable by its owner alone: an export holds what the murmur home keeps to itself.
    write(path: string, text: string): void {
      const fd = openSync(path, 'wx', 0o600);
      files.push(path);
      try {
        writeFileSync(fd, text);
      } finally {
        closeSync(fd);
      }
    },
    failed(e: unknown): Error {
      for (const path of files) rmSync(path, { force: true });
      let stays = '';
      try {
        if (folder !== null) rmdirSync(folder);
      } catch {
        // Something else put a file there (macOS writes .DS_Store): the failure to report stays the first one.
        stays = '; ' + String(folder) + ' stays, it holds files this run did not write';
      }
      if (e instanceof MurmurError) return new MurmurError(e.code, e.message + stays);
      return new Error('murmur export failed and removed what it had written: ' + (e as Error).message + stays);
    },
  };
}

const isFolder = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();

// Every target is named and checked before the first file is written.
function save(ctx: Reader, files: File[], out: string | null): string[] {
  const asked = resolve(ctx.cwd, out ?? '.');
  const one = out !== null && files.length === 1 && !isFolder(asked);
  const targets = files.map((f) => ({ path: one ? asked : join(asked, f.name), text: f.text }));
  const taken = targets.find((t) => existsSync(t.path));
  if (taken !== undefined) throw no(taken.path + ' is already there; nothing is overwritten');
  const made = output();
  try {
    if (!one) made.folder(asked);
    for (const t of targets) made.write(t.path, t.text);
  } catch (e) {
    throw made.failed(e);
  }
  return targets.map((t) => t.path);
}

const MAP_NOTE = 'The drawing of the map is not in this folder: it is exported from the dashboard.';

// Everything, into a folder of its own. One conversation is held at a time.
async function everything(ctx: Reader, out: string | null): Promise<string[]> {
  const folder = resolve(ctx.cwd, out ?? named(ctx, 'all', 'dir').slice(0, -'.dir'.length));
  if (existsSync(folder) && !(isFolder(folder) && readdirSync(folder).length === 0)) {
    throw no(folder + ' is already there and not an empty folder; nothing is overwritten');
  }
  // What only the owner may read is asked for first: a refusal leaves nothing behind.
  const at = await bus(ctx);
  const tables = [
    sessionSheet(ctx, at, 'Sessions', at.peers.filter((p) => !p.isOwner)), groupSheet(ctx, at), memberSheet(ctx, at, at.groups),
    ...(await usage(ctx)).sheets, ...(await health(ctx)), await mapPairs(ctx),
  ];
  const all = await allThreads(ctx);
  const replaced = await replacements(ctx, 0);
  const made = output();
  try {
    made.folder(folder);
    const put = (name: string, text: string): string => {
      made.write(join(folder, name), text);
      return name;
    };
    const listed = tables.map((t) => [t.title,
      put(named(ctx, t.title, 'csv'), ctx.writers.toCsv(t, ctx.zone)), put(named(ctx, t.title, 'json'), ctx.writers.toJson(report(ctx, t.title, [t])))]);
    const done = new Set<number>();
    const conversations: Value[][] = [];
    for (const { threadId } of all) {
      if (done.has(threadId)) continue;
      const one = talk(at, all, await chain(ctx, threadId), replaced);
      for (const t of one.threads) done.add(t.threadId);
      const [start, end] = [one.threads[0]!, one.threads.at(-1)!];
      const first = start.threadId;
      const [html, json] = ['html', 'json'].map((as) => put(named(ctx, 'thread-' + String(first), as),
        filesOf(ctx, { name: 'thread', title: one.title, parts: [one] }, as)[0]!.text));
      const messages = one.threads.reduce((n, t) => n + t.messages.length, 0);
      conversations.push([one.title, start.group, messages, end.messages.at(-1)!.createdAt, html!, json!]);
    }
    put('index.html', ctx.writers.toHtml(report(ctx, 'murmur: everything', [
      {
        kind: 'sheet', title: 'Conversations', columns: [
          { name: 'Title', type: 'text' }, { name: 'Group', type: 'text' }, { name: 'Messages', type: 'number' }, { name: 'Last message', type: 'time' },
          { name: 'HTML', type: 'file' }, { name: 'JSON', type: 'file' },
        ], rows: conversations,
      },
      {
        kind: 'sheet', title: 'Tables', note: MAP_NOTE,
        columns: [{ name: 'Table', type: 'text' }, { name: 'CSV', type: 'file' }, { name: 'JSON', type: 'file' }], rows: listed,
      },
    ])));
  } catch (e) {
    throw made.failed(e);
  }
  return [folder];
}

const dashboardModule = (file: string): Promise<object> => import(new URL('../dashboard/' + file, import.meta.url).href) as Promise<object>;

/** Reads, writes and gives the paths of what it wrote: files, or the one folder of `all`. */
export async function runExport(context: ExportContext, req: ExportRequest): Promise<string[]> {
  const { word, as } = checked(req);
  const modules = await Promise.all(['export-files.js', 'export-html.js', 'export-charts.js'].map(dashboardModule));
  const ctx: Reader = { ...context, noPaths: req.noPaths, writers: Object.assign({}, ...modules) as Writers };
  if (req.what === 'all') return everything(ctx, req.out);
  return save(ctx, filesOf(ctx, await find(ctx, req.what, word), as), req.out);
}
