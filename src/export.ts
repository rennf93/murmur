import { closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MurmurError, SEARCH_MAX, TAIL_MAX, THREADS_MAX } from './protocol.js';
import type {
  ClientMessage,
  CommitDetail,
  CommitsResult, ErrorCode, GroupsResult, HealthResult, InboxResult, MapResult, MessageKind, PeerStatus, SearchResult, StatusResult, TailResult,
  ThreadListEntry, ThreadResult, UsageListResult,
} from './protocol.js';

// What `murmur export` asks the broker, and the files it makes of it. What is read,
// the tables and the writers are the dashboard's own modules, so both sides write
// the same files.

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
interface Query {
  query: string; group?: string; kinds?: MessageKind[]; sender?: string; threadId?: number; sinceMs?: number; current?: boolean; sort: 'new' | 'relevance';
}
interface UsageQuery { days: number; group?: string; session?: string }
interface Filter { group?: string; participant?: string; before?: { lastAt: number; threadId: number } }
// What dashboard/export-read.js reads from: every answer is the broker's own.
interface Source {
  threads: (filter: Filter) => Promise<ThreadListEntry[]>;
  thread: (threadId: number) => Promise<ThreadResult>;
  search: (query: Query, offset: number) => Promise<SearchResult>;
  replaced: (threads: ThreadResult[]) => Promise<Map<number, number>>;
  status: () => Promise<StatusResult>;
  groups: () => Promise<GroupsResult[]>;
  usage: (query: UsageQuery) => Promise<UsageListResult>;
  health: () => Promise<HealthResult>;
  map: (sinceMs: number) => Promise<MapResult>;
  inbox: (handle: string) => Promise<InboxResult>;
  commits: (of: { thread?: number; session?: string }) => Promise<CommitsResult>;
  commit: (of: { repo: string; sha: string }) => Promise<CommitDetail>;
}

export interface ExportRequest { what: string; args: string[]; as: string | null; out: string | null; noPaths: boolean }
export interface ExportContext {
  request: <T>(msg: Omit<ClientMessage, 'v' | 'id'>) => Promise<T>;
  now: number;
  zone: string;
  cwd: string;
  version: string;
}
interface Reader extends ExportContext { source: Source; shared: Shared; noPaths: boolean }
// name: what the files are called after.
interface Found { name: string; title: string; parts: Part[] }
interface Bus { peers: PeerStatus[]; groups: GroupsResult[] }
type Read<A extends unknown[] = []> = (ctx: Reader, ...args: A) => Promise<Found>;
// The dashboard's modules, as far as the command calls them.
interface Shared {
  toCsv: (sheet: Sheet, zone: string) => string;
  toJson: (report: Report) => string;
  fileName: (what: string, ext: string, madeAt: number, zone: string) => string;
  toHtml: (report: Report) => string;
  ExportError: new (message: string) => Error & { code: ErrorCode };
  bus: (ctx: Reader) => Promise<Bus>;
  allThreads: (ctx: Reader) => Promise<ThreadListEntry[]>;
  conversations: (ctx: Reader, at: Bus, all: ThreadListEntry[], replaced: Map<number, number>) => AsyncIterable<Talk>;
  sessionSheet: (ctx: Reader, at: Bus, title: string, peers: PeerStatus[]) => Sheet;
  groupSheet: (ctx: Reader, at: Bus) => Sheet;
  memberSheet: (ctx: Reader, at: Bus, groups: GroupsResult[]) => Sheet;
  thread: Read<[word: string]>;
  group: Read<[name: string]>;
  session: Read<[handle: string]>;
  search: Read<[query: Query]>;
  usage: Read<[query: UsageQuery]>;
  health: Read;
  sessions: Read;
  groups: Read;
  map: Read;
}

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

/* ---------- the broker as the source ---------- */

type Ask = <T>(msg: Record<string, unknown>) => Promise<T>;
const asking = (context: ExportContext): Ask => <T>(msg: Record<string, unknown>) => context.request<T>(msg as unknown as Omit<ClientMessage, 'v' | 'id'>);

// Which message replaced which, from every message after `after`: the newer one may stand in another thread.
async function replacements(ask: Ask, after: number): Promise<Map<number, number>> {
  const found = new Map<number, number>();
  let afterId = after;
  for (;;) {
    const { messages } = await ask<TailResult>({ type: 'tail', afterId, limit: TAIL_MAX });
    if (messages.length === 0) return found;
    for (const m of messages) if (m.supersedes !== null) found.set(m.supersedes, m.id);
    afterId = (messages.at(-1) as { id: number }).id;
  }
}

// Loops, not spreads into a call: a large group has more messages than a call takes arguments.
const lowest = (threads: ThreadResult[]): number => threads.reduce((low, t) => t.messages.reduce((least, m) => Math.min(least, m.id), low), Infinity);

function brokerSource(ask: Ask): Source {
  return {
    threads: (filter) => ask({ type: 'threads', limit: THREADS_MAX, ...filter }),
    thread: (threadId) => ask({ type: 'thread', threadId, sinceSeq: -1, full: true, deliveries: true }),
    search: (query, offset) => ask({ type: 'search', ...query, offset, limit: SEARCH_MAX }),
    replaced: async (threads) => (threads.length === 0 ? new Map() : replacements(ask, lowest(threads))),
    status: () => ask({ type: 'status', detail: true }),
    groups: () => ask({ type: 'groups', action: 'list', detail: true }),
    usage: (query) => ask({ type: 'usage', list: true, ...query }),
    health: () => ask({ type: 'health' }),
    map: (sinceMs) => ask({ type: 'map', sinceMs }),
    inbox: (handle) => ask({ type: 'inbox', unreadOnly: true, handle }),
    commits: (of) => ask({ type: 'commits', action: 'list', ...of }),
    commit: ({ repo, sha }) => ask({ type: 'commits', action: 'one', repo, sha }),
  };
}

// The period the command exports: every day.
const ALL_DAYS = { days: 0 };

async function find(ctx: Reader, what: string, word: string): Promise<Found> {
  const read = ctx.shared;
  if (what === 'thread') return read.thread(ctx, word);
  if (what === 'group') return read.group(ctx, word);
  if (what === 'session') return read.session(ctx, word);
  if (what === 'search') return read.search(ctx, { query: word, sort: 'new' });
  if (what === 'usage') return read.usage(ctx, ALL_DAYS);
  if (what === 'health') return read.health(ctx);
  if (what === 'sessions') return read.sessions(ctx);
  if (what === 'groups') return read.groups(ctx);
  const found = await read.map(ctx);
  return { ...found, parts: found.parts.map((p) => ({ ...p, note: 'The drawing of the map is exported from the dashboard.' })) };
}

/* ---------- writing ---------- */

interface File { name: string; text: string }

const report = (ctx: Reader, title: string, parts: Part[]): Report =>
  ({ title, madeAt: ctx.now, zone: ctx.zone, version: ctx.version, parts });
const named = (ctx: Reader, what: string, ext: string): string => ctx.shared.fileName(what, ext, ctx.now, ctx.zone);

function filesOf(ctx: Reader, found: Found, as: string): File[] {
  const { name, title, parts } = found;
  if (as === 'html') return [{ name: named(ctx, name, as), text: ctx.shared.toHtml(report(ctx, title, parts)) }];
  if (as === 'json') return [{ name: named(ctx, name, as), text: ctx.shared.toJson(report(ctx, title, parts)) }];
  // CSV and SVG hold one table or one chart each.
  const each = parts.filter((p): p is Sheet | Chart => p.kind === (as === 'csv' ? 'sheet' : 'chart'));
  return each.map((p) => ({
    name: named(ctx, each.length > 1 ? name + ' ' + p.title : name, as),
    text: p.kind === 'sheet' ? ctx.shared.toCsv(p, ctx.zone) : p.svg,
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
  const read = ctx.shared;
  const at = await read.bus(ctx);
  const sheetsOf = (found: Found): Sheet[] => found.parts.filter((p): p is Sheet => p.kind === 'sheet');
  const tables = [
    read.sessionSheet(ctx, at, 'Sessions', at.peers.filter((p) => !p.isOwner)), read.groupSheet(ctx, at), read.memberSheet(ctx, at, at.groups),
    ...sheetsOf(await read.usage(ctx, ALL_DAYS)), ...sheetsOf(await read.health(ctx)), ...sheetsOf(await read.map(ctx)),
  ];
  const all = await read.allThreads(ctx);
  const replaced = await replacements(asking(ctx), 0);
  const made = output();
  try {
    made.folder(folder);
    const put = (name: string, text: string): string => {
      made.write(join(folder, name), text);
      return name;
    };
    const listed = tables.map((t) => [t.title,
      put(named(ctx, t.title, 'csv'), ctx.shared.toCsv(t, ctx.zone)), put(named(ctx, t.title, 'json'), ctx.shared.toJson(report(ctx, t.title, [t])))]);
    const conversations: Value[][] = [];
    for await (const one of read.conversations(ctx, at, all, replaced)) {
      const [start, end] = [one.threads[0]!, one.threads.at(-1)!];
      const first = start.threadId;
      const [html, json] = ['html', 'json'].map((as) => put(named(ctx, 'thread-' + String(first), as),
        filesOf(ctx, { name: 'thread', title: one.title, parts: [one] }, as)[0]!.text));
      const messages = one.threads.reduce((n, t) => n + t.messages.length, 0);
      conversations.push([one.title, start.group, messages, end.messages.at(-1)!.createdAt, html!, json!]);
    }
    put('index.html', ctx.shared.toHtml(report(ctx, 'murmur: everything', [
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
const MODULES = ['export-files.js', 'export-html.js', 'export-read.js', 'export-tables.js'];

/** Reads, writes and gives the paths of what it wrote: files, or the one folder of `all`. */
export async function runExport(context: ExportContext, req: ExportRequest): Promise<string[]> {
  const { word, as } = checked(req);
  const shared = Object.assign({}, ...await Promise.all(MODULES.map(dashboardModule))) as Shared;
  const ctx: Reader = { ...context, noPaths: req.noPaths, source: brokerSource(asking(context)), shared };
  try {
    if (req.what === 'all') return await everything(ctx, req.out);
    return save(ctx, filesOf(ctx, await find(ctx, req.what, word), as), req.out);
  } catch (e) {
    if (e instanceof shared.ExportError) throw new MurmurError(e.code, 'murmur export: ' + e.message);
    throw e;
  }
}
