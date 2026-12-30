import { createHash } from 'node:crypto';
import { FILE_MAX, downloadFile, filePiece, keyInFile, uploadFile } from './files.js';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DamagedFile, browserName } from './access.js';
import type { Access } from './access.js';
import { AssistantFile, BAD_KEY, likelyTokens, offSetup, validKey, validLimit, validModel } from './assistant.js';
import { WorkFile, offWork } from './commits.js';
import type { Plan } from './entire-choose.js';
import type { EntireFile } from './entire.js';
import type { EntireOptions } from './entire-api.js';
import type { EntirePage } from './entire-view.js';
import type { AssistantSetup } from './assistant.js';
import { defaultHost, isOwnConnection, leadsHere, proof, unmapped, validHost } from './address.js';
import type { Lookup } from './address.js';
import type { LoginService } from './at-login.js';
import { isBrokerDown } from './client.js';
import { isRemoteHome } from './config.js';
import { thisMachine } from './machine.js';
import { PROVIDERS, findTool, isLocal } from './models.js';
import { RULES as SUMMARY_RULES } from './handoff-summary.js';
import { NO_GROUP, NtfyFile, TOKEN_RE, TOPIC_RE, newTopic, topicOf, validServer } from './ntfy.js';
import type { NtfySetup } from './ntfy.js';
import { GROUP_NAME_RE, HANDLE_RE, HANDOFF_PAGE, MurmurError, THREAD_FILTERS, USAGE_PERIODS } from './protocol.js';
import type { AssistantState, AssistantView, EntireDone, EntireLook, EntireView, HandoffLocal, HandoffResult, FileGetResult, FileInfo, MessageFull, NtfyState, StatusResult, TailResult, ThreadFilter, ThreadListEntry, ThreadResult, WorkView } from './protocol.js';

// The local web dashboard: a node:http server in front of one owner-registered
// broker client. Every /api request but the sign-in presents the key of its
// browser, connections from other machines are dropped unless sharing is on,
// and agent text is only ever put into the page with textContent.

// Anything with a request method works: LastingClient, or a fake in tests.
export interface DashboardClient {
  request<T>(msg: object): Promise<T>;
  // Undefined counts as true.
  up?: boolean;
  onChange?: ((up: boolean) => void) | undefined;
}

export interface DashboardOptions {
  port: number;
  access: Access;
  // Signs the answer to /api/who, so the command knows this home's dashboard.
  busToken: string;
  // Null or left out: no login service on this system.
  login?: LoginService | null;
  lookup?: Lookup;
  // Default: the dashboard/ folder of the package.
  assetsDir?: URL;
  pollMs?: number;
  pingMs?: number;
  // Where the entire command is looked for, and how long it may take.
  entire?: EntireOptions;
  // Takes one line for each decision of the owner on the Entire page.
  log?: (text: string) => void;
}

export interface Dashboard {
  server: Server;
  port: number;
  // One tail poll, fanned out to every open stream. Normally timer-driven.
  poll(): Promise<void>;
  close(): Promise<void>;
}

const BODY_LIMIT = 64 * 1024;
const POSTS = new Set(['/api/send', '/api/reply', '/api/ack', '/api/groups', '/api/peer', '/api/prune', '/api/thread-update', '/api/pin', '/api/files', '/api/settings', '/api/deeper']);
// The types a browser may show; every other file is a download.
const SHOWN = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const GROUP_WRITES = ['create', 'add', 'remove', 'delete', 'rename', 'conversation', 'starters', 'about'];
const BACKFILL = 200;
const THREAD_PAGE = 30;
const SETTING_MAX = 60;
// Often, so the forwarding page is gone within its minute.
const SWEEP_MS = 1000;

// The page is the static files of a folder next to dist/ (and src/), shipped in
// the package. They hold no data, so they are served without the token.
const TYPES: ReadonlyMap<string, string> = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Tidying the forwarding page must never end the dashboard.
function quietly(tidy: () => void): void {
  try {
    tidy();
  } catch {
    // The page's code ends by itself.
  }
}

// Which document answers which address. rail: the entry it marks; name: the
// shape of the bracketed part, which is never checked for existence.
const ROUTES: ReadonlyArray<{ at: RegExp; page: string; rail: string; name?: RegExp }> = [
  { at: /^\/overview$/, page: 'overview', rail: 'overview' },
  { at: /^\/chat(?:\/t\d+(?:\/[mc]\d+)?)?$/, page: 'chat', rail: 'chat' },
  { at: /^\/groups$/, page: 'groups', rail: 'groups' },
  { at: /^\/group\/([^/]+)(?:\/(?:threads|conversation|topics|decisions|members|settings))?$/, page: 'group', rail: 'groups', name: GROUP_NAME_RE },
  { at: /^\/sessions(?:\/archived)?$/, page: 'sessions', rail: 'sessions' },
  { at: /^\/session\/([^/]+)(?:\/rename)?$/, page: 'session', rail: 'sessions', name: HANDLE_RE },
  { at: /^\/entire(?:\/reviews|\/memories|\/agents|\/review\/(?!\.)[\w.-]+\/(?!\.\.?\/)[\w.-]+\/\d+)?$/, page: 'entire', rail: 'entire' },
  { at: /^\/usage$/, page: 'usage', rail: 'usage' },
  { at: /^\/health$/, page: 'health', rail: 'health' },
  { at: /^\/settings$/, page: 'settings', rail: 'settings' },
  { at: /^\/search$/, page: 'search', rail: '' },
  { at: /^\/map(?:\/(?:t\d+|@[^/]+|[^/]+))?$/, page: 'map', rail: 'map' },
];
// The page of an address that has none.
const MISSING = { page: 'missing', rail: '' };
// What a file of pages/ holds; frame.html has a <!--name--> for each.
const PARTS: ReadonlyArray<readonly [string, RegExp]> = [
  ['title', /<title>.*<\/title>/],
  ['main', /<main[\s>][\s\S]*<\/main>/],
  // The page's script, after the modules it says to fetch ahead.
  ['script', /(?:<link rel="modulepreload"[^>]*>\n)*<script .*<\/script>/],
];

// The address part, URL-decoded once, has the shape.
function shaped(part: string, shape: RegExp): boolean {
  try {
    return shape.test(decodeURIComponent(part));
  } catch {
    return false;
  }
}

function pageAt(path: string): string | undefined {
  // One slash at the end names the same page, as in the old hash addresses.
  const plain = path.replace(/(?<=.)\/$/, '');
  for (const { at, page, name } of ROUTES) {
    const m = at.exec(plain);
    if (m !== null) {
      return name === undefined || shaped(m[1] as string, name) ? page : undefined;
    }
  }
  return undefined;
}

interface Asset {
  type: string;
  body: Buffer;
  etag: string;
}

function asset(type: string, body: Buffer): Asset {
  return { type, body, etag: '"' + createHash('sha256').update(body).digest('base64url') + '"' };
}

// frame.html with each page's parts put in; with or without the rail's entry for Entire.
function loadPages(dir: string, entire: boolean): Map<string, Asset> {
  const read = (file: string): string => {
    try {
      return readFileSync(join(dir, file), 'utf8');
    } catch (e) {
      throw new Error('cannot read ' + join(dir, file), { cause: e });
    }
  };
  // Fails rather than leaving out what the frame should have held.
  const swap = (html: string, find: string, text: string): string => {
    if (!html.includes(find)) {
      throw new Error(join(dir, 'frame.html') + ' has no ' + find);
    }
    return html.replace(find, () => text);
  };
  const whole = read('frame.html');
  const frame = entire ? whole : whole.replace(/[ \t]*<a [^>]*class="r-entire"[\s\S]*?<\/a>\n?/, '');
  const pages = new Map<string, Asset>();
  for (const { page, rail } of [...ROUTES, MISSING]) {
    const file = 'pages/' + page + '.html';
    const piece = read(file);
    let html = frame;
    if (rail !== '' && (entire || rail !== 'entire')) {
      const link = ' href="%ROOT%' + rail + '"';
      html = swap(html, link, link + ' aria-current="page"');
    }
    // Only Chat has threads to skip to.
    if (page !== 'chat') {
      html = swap(html, 'href="#threadlist">Skip to threads', 'href="#page-' + page + '">Skip to content');
    }
    for (const [name, part] of PARTS) {
      const found = part.exec(piece);
      if (found === null) {
        throw new Error(join(dir, file) + ' has no <' + name + '>');
      }
      html = swap(html, '<!--' + name + '-->', found[0]);
    }
    const heading = (/<title>(.*?)(?: - murmur)?<\/title>/.exec(piece) as RegExpExecArray)[1] as string;
    html = swap(html, '<!--heading-->', heading).replaceAll('%ROOT%', '/');
    pages.set(page, asset('text/html; charset=utf-8', Buffer.from(html)));
  }
  return pages;
}

// Read once, so a request can only name what was in the folder at the start.
function loadAssets(dir: string): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  for (const folder of ['', 'pages/']) {
    for (const file of readdirSync(join(dir, folder), { withFileTypes: true })) {
      const type = TYPES.get(extname(file.name));
      // The frame and the pages' parts are no documents of their own.
      const part = file.name === 'frame.html' || (folder !== '' && extname(file.name) === '.html');
      if (type !== undefined && !part && file.isFile() && !file.name.startsWith('.')) {
        assets.set('/' + folder + file.name, asset(type, readFileSync(join(dir, folder, file.name))));
      }
    }
  }
  assets.set('/', assets.get('/index.html') as Asset);
  return assets;
}

// The browser keeps a file or a document and asks whether it still holds.
function sendAsset(req: IncomingMessage, res: ServerResponse, status: number, { type, body, etag }: Asset): void {
  const headers = {
    'cache-control': 'no-cache',
    etag,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'content-security-policy': CSP,
  };
  const known = (req.headers['if-none-match'] ?? '').split(',').map((v) => v.trim().replace(/^W\//, ''));
  if (status === 200 && known.includes(etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(status, { 'content-type': type, ...headers });
  res.end(body);
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function int(q: URLSearchParams, name: string): number | undefined {
  const v = q.get(name);
  if (v === null || v === '') {
    return undefined;
  }
  const n = Number(v);
  if (!Number.isInteger(n)) {
    throw new MurmurError('bad_request', name + ' must be an integer');
  }
  return n;
}

function flag(q: URLSearchParams, name: string): boolean {
  const v = q.get(name);
  return v === '1' || v === 'true';
}

// A comma separated parameter.
function list(q: URLSearchParams, name: string): string[] {
  return (q.get(name) ?? '').split(',').filter((v) => v.length > 0);
}

async function readBytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  let size = 0;
  let over = false;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // Keep draining so the 413 reaches a client that is still uploading.
    if (size > limit) {
      over = true;
    } else {
      chunks.push(chunk as Buffer);
    }
  }
  if (over) {
    throw new HttpError(413, 'too_large', 'body over ' + String(limit) + ' bytes');
  }
  return Buffer.concat(chunks);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBytes(req, BODY_LIMIT);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    throw new MurmurError('bad_request', 'body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new MurmurError('bad_request', 'body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function str(v: unknown, name: string): string {
  if (typeof v !== 'string' || v.length === 0) {
    throw new MurmurError('bad_request', name + ' must be a non-empty string');
  }
  return v;
}

// A trimmed string of min..SETTING_MAX characters.
function setting(v: unknown, name: string, min: number): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (typeof v !== 'string' || t.length < min || t.length > SETTING_MAX) {
    throw new MurmurError('bad_request', name + ' must be ' + String(min) + ' to ' + String(SETTING_MAX) + ' characters');
  }
  return t;
}

export async function startDashboard(client: DashboardClient, opts: DashboardOptions): Promise<Dashboard> {
  const { access } = opts;
  const login = opts.login ?? null;
  const dir = fileURLToPath(opts.assetsDir ?? new URL('../dashboard/', import.meta.url));
  // Pages first: their error names the file that is not there.
  const withEntire = loadPages(dir, true);
  const without = loadPages(dir, false);
  // Chosen for each request: installing Entire needs no restart.
  const pagesNow = (): Map<string, Asset> => (findTool('entire', opts.entire) === null ? without : withEntire);
  const assets = loadAssets(dir);
  const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
  const pollMs = opts.pollMs ?? 1000;
  const pingMs = opts.pingMs ?? 15_000;
  let port = opts.port;
  // Each open stream and the browser it belongs to.
  const streams = new Map<ServerResponse, { id: string; key: string }>();
  // Open connections from other machines, to be cut when sharing goes off.
  const shared = new Set<Socket>();
  let lastId: number | null = null;
  // The last rewrite seen; null until the broker says where it stands.
  let lastChange: number | null = null;
  let polling = false;
  let pollTimer: NodeJS.Timeout | null = null;
  let pingTimer: NodeJS.Timeout | null = null;

  // A new page gets recent history: start BACKFILL ids below the newest.
  const newestId = async (): Promise<number> => {
    const threads = await client.request<ThreadListEntry[]>({ type: 'threads', limit: 1 });
    const first = threads[0];
    if (first === undefined) {
      return 0;
    }
    const t = await client.request<ThreadResult>({ type: 'thread', threadId: first.threadId, sinceSeq: null, full: false });
    return t.messages.reduce((max, m) => Math.max(max, m.id), 0);
  };

  // To every open page.
  const broadcast = (event: string, data: object): void => {
    const frame = 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
    for (const s of streams.keys()) {
      s.write(frame);
    }
  };

  const poll = async (): Promise<void> => {
    if (polling) {
      return;
    }
    polling = true;
    try {
      lastId ??= Math.max(0, (await newestId()) - BACKFILL);
      const r = await client.request<TailResult>({
        type: 'tail',
        afterId: lastId,
        limit: BACKFILL,
        ...(lastChange === null ? {} : { changedAfter: lastChange }),
      });
      lastChange = r.change ?? null;
      // Before anything goes out, so another machine gets no more of it.
      cutIfOff();
      for (const m of r.messages) {
        lastId = m.id;
        broadcast('message', m);
      }
      for (const m of r.changed ?? []) {
        broadcast('change', m);
      }
    } catch {
      // A broker hiccup or a broker that is away skips this tick.
    } finally {
      polling = false;
    }
  };

  const stopTimers = (): void => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      clearInterval(pingTimer as NodeJS.Timeout);
      pollTimer = null;
      pingTimer = null;
      // A page that comes later gets no old changes.
      lastChange = null;
    }
  };

  // Sharing is on; a file that cannot be read counts as off.
  const sharing = (): boolean => {
    try {
      return access.settings().sharing;
    } catch {
      return false;
    }
  };

  const endStream = (res: ServerResponse): void => {
    streams.delete(res);
    res.end();
    if (streams.size === 0) {
      stopTimers();
    }
  };

  // Drops every connection from another machine. Their streams end first:
  // nothing may be written to them any more.
  const cut = (): void => {
    for (const res of streams.keys()) {
      if (shared.has(res.req.socket)) {
        endStream(res);
      }
    }
    for (const socket of shared) {
      socket.destroy();
    }
  };

  // Another process, or a hand edit, may have turned sharing off.
  const cutIfOff = (): void => {
    if (shared.size > 0 && !sharing()) {
      cut();
    }
  };

  const endStreams = (match: (who: { id: string }) => boolean = () => true): void => {
    for (const [res, who] of streams) {
      if (match(who)) {
        endStream(res);
      }
    }
  };

  // The check counts an open tab as used, and finds keys signed out elsewhere.
  const ping = (): void => {
    cutIfOff();
    for (const [res, who] of streams) {
      let signedIn = false;
      try {
        signedIn = access.check(who.key) !== null;
      } catch {
        // An unreadable key file signs the stream out.
      }
      if (signedIn) {
        res.write(': ping\n\n');
      } else {
        endStream(res);
      }
    }
  };

  const openStream = (res: ServerResponse, who: { id: string; key: string }): void => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': ok\n\n');
    streams.set(res, who);
    res.on('close', () => {
      streams.delete(res);
      if (streams.size === 0) {
        stopTimers();
      }
    });
    if (pollTimer === null) {
      pollTimer = setInterval(() => void poll(), pollMs);
      pingTimer = setInterval(ping, pingMs);
    }
  };

  // The owner as the status lists it; a role never set reads as ''.
  const settings = async (): Promise<{ handle: string; display: string; role: string; version: string }> => {
    const status = await client.request<StatusResult>({ type: 'status' });
    const owner = status.peers.find((p) => p.isOwner);
    if (owner === undefined) {
      throw new MurmurError('bad_request', 'no owner peer; run murmur init');
    }
    return { handle: owner.handle, display: owner.display ?? '', role: owner.role ?? '', version };
  };

  const refusal = (e: unknown, start: string): boolean => e instanceof MurmurError && e.message.startsWith(start);

  // A broker older than this dashboard does not know the request; the page says what to do.
  const health = async (): Promise<unknown> => {
    try {
      return { ...(await client.request<object>({ type: 'health' })), dashboard: version };
    } catch (e) {
      if (refusal(e, 'unknown message type')) {
        return { dashboard: version, version: null };
      }
      throw e;
    }
  };

  // A broker older than the list does not know usage, or ignores list and answers
  // as to a session. One older than `of` answers the whole list for it.
  const usage = async (q: URLSearchParams): Promise<unknown> => {
    const days = int(q, 'days') ?? 7;
    if (!USAGE_PERIODS.includes(days)) {
      throw new MurmurError('bad_request', 'days must be 7, 14 or 0');
    }
    const group = q.get('group') ?? '';
    const day = q.get('day') ?? '';
    const handle = q.get('session') ?? '';
    const only = { ...(day === '' ? {} : { day }), ...(handle === '' ? {} : { handle }) };
    const of = q.get('of') ?? '';
    try {
      const found = await client.request<object>({ type: 'usage', list: true, days, ...(group === '' ? {} : { group }), ...only,
        ...(of === '' ? {} : { of }) });
      // A broker that does not echo day or handle ignored it, and its numbers are of everything.
      if (of === '' ? 'days' in found && Object.keys(only).every((k) => k in found) : 'rows' in found) {
        return found;
      }
    } catch (e) {
      if (!refusal(e, 'unknown message type')) {
        throw e;
      }
    }
    return of === '' ? { days: null } : { rows: null };
  };

  const map = async (q: URLSearchParams): Promise<unknown> => {
    const handle = q.get('session') ?? '';
    const group = q.get('group') ?? '';
    try {
      return await client.request({ type: 'map', sinceMs: int(q, 'since') ?? 0, ...(handle === '' ? {} : { handle }), ...(group === '' ? {} : { group }), ...(flag(q, 'tree') ? { tree: true } : {}) });
    } catch (e) {
      if (refusal(e, 'unknown message type')) {
        return { pairs: null };
      }
      throw e;
    }
  };

  const search = async (q: URLSearchParams): Promise<unknown> => {
    const query = (q.get('q') ?? '').trim();
    const kinds = list(q, 'kinds');
    const sender = q.get('sender') ?? '';
    const threadId = int(q, 'threadId');
    const limit = int(q, 'limit');
    const group = q.get('group') ?? '';
    const since = int(q, 'since');
    const offset = int(q, 'offset');
    const sort = q.get('sort') ?? '';
    // Without words, only kinds list anything, or with offset any filter.
    const filtered = sender !== '' || group !== '' || threadId !== undefined || since !== undefined;
    if (query === '' && kinds.length === 0 && !(offset !== undefined && filtered)) {
      return { hits: [] };
    }
    try {
      return await client.request({
        type: 'search',
        query,
        ...(kinds.length === 0 ? {} : { kinds }),
        ...(sender === '' ? {} : { sender }),
        ...(threadId === undefined ? {} : { threadId }),
        ...(group === '' ? {} : { group }),
        ...(since === undefined ? {} : { sinceMs: since }),
        ...(flag(q, 'current') ? { current: true } : {}),
        ...(limit === undefined ? {} : { limit }),
        ...(offset === undefined ? {} : { offset }),
        ...(sort === '' ? {} : { sort }),
      });
    } catch (e) {
      // An older broker wants words or kinds: an answer without total says it is older.
      if (query === '' && offset !== undefined && refusal(e, 'query must contain a search term')) {
        return { hits: [] };
      }
      throw e;
    }
  };

  const route = async (method: string, path: string, q: URLSearchParams, req: IncomingMessage): Promise<unknown> => {
    if (method === 'GET') {
      switch (path) {
        case '/api/commits': {
          const thread = int(q, 'thread');
          const session = q.get('session') ?? '';
          const hash = (q.get('hash') ?? '').trim().toLowerCase();
          return askAssistant({
            type: 'commits', action: 'list', ...(thread === undefined ? {} : { thread }), ...(session === '' ? {} : { session }), ...(hash === '' ? {} : { hash }),
          });
        }
        case '/api/commit':
          return askAssistant({ type: 'commits', action: 'one', repo: q.get('repo') ?? '', sha: q.get('sha') ?? '' });
        case '/api/threads': {
          const limit = int(q, 'limit') ?? THREAD_PAGE;
          const beforeAt = int(q, 'beforeAt');
          const beforeId = int(q, 'beforeId');
          if ((beforeAt === undefined) !== (beforeId === undefined)) {
            throw new MurmurError('bad_request', 'beforeAt and beforeId go together');
          }
          const group = (q.get('group') ?? '').trim();
          const filter = q.get('filter') ?? '';
          if (filter !== '' && !THREAD_FILTERS.includes(filter as ThreadFilter)) {
            throw new MurmurError('bad_request', 'filter must be one of ' + THREAD_FILTERS.join(', '));
          }
          const participant = (q.get('participant') ?? '').trim();
          const kinds = list(q, 'kinds');
          const text = (q.get('text') ?? '').trim();
          const words = (q.get('words') ?? '').trim();
          return client.request({
            type: 'threads',
            limit,
            pending: true,
            ...(group === '' ? {} : { group }),
            ...(filter === '' ? {} : { filter }),
            ...(participant === '' ? {} : { participant }),
            ...(kinds.length === 0 ? {} : { kinds }),
            ...(text === '' ? {} : { text }),
            ...(words === '' ? {} : { words }),
            ...(beforeAt === undefined ? {} : { before: { lastAt: beforeAt, threadId: beforeId } }),
          });
        }
        case '/api/pins':
          return client.request({ type: 'pin' });
        case '/api/inbox': {
          const handle = q.get('handle') ?? '';
          return client.request({ type: 'inbox', unreadOnly: true, ...(handle === '' ? {} : { handle }) });
        }
        case '/api/thread': {
          const threadId = int(q, 'threadId');
          const messageId = int(q, 'messageId');
          if (threadId === undefined && messageId === undefined) {
            throw new MurmurError('bad_request', 'threadId or messageId is required');
          }
          const around = int(q, 'around');
          const radius = int(q, 'radius');
          const before = int(q, 'before');
          const root = int(q, 'root');
          return client.request({
            type: 'thread',
            threadId: threadId ?? null,
            // since=-1 is the whole thread, which an export reads.
            sinceSeq: int(q, 'since') ?? null,
            full: flag(q, 'full'),
            deliveries: true,
            ...(messageId === undefined ? {} : { messageId, replyTo: true }),
            ...(flag(q, 'mentions') ? { mentions: true } : {}),
            ...(around === undefined ? {} : { around }),
            ...(radius === undefined ? {} : { radius }),
            ...(flag(q, 'roots') ? { roots: true } : {}),
            ...(before === undefined ? {} : { before }),
            ...(root === undefined ? {} : { root }),
          });
        }
        case '/api/search':
          return search(q);
        case '/api/map':
          return map(q);
        case '/api/health':
          return health();
        case '/api/usage':
          return usage(q);
        case '/api/status':
          return client.request({ type: 'status', detail: true });
        case '/api/settings':
          return settings();
        case '/api/groups':
          return client.request({ type: 'groups', action: 'list', detail: true });
        default:
          break;
      }
    } else if (method === 'POST' && path === '/api/files') {
      return putFile(q.get('name') ?? '', await readBytes(req, FILE_MAX));
    } else if (method === 'POST' && POSTS.has(path)) {
      // Field types are the broker's to check; these routes only shape the request.
      const b = await readJson(req);
      const optional = (...names: string[]): Record<string, unknown> =>
        Object.fromEntries(names.filter((n) => b[n] !== undefined).map((n) => [n, b[n]]));
      switch (path) {
        case '/api/reply':
          return client.request({ type: 'reply', messageId: b.messageId, body: str(b.body, 'body'), ...optional('verdict', 'kind', 'references', 'to', 'files') });
        case '/api/ack':
        {
          // Nothing pulls the owner's mail, so it waits queued and ack would skip it:
          // the owner has it on screen, which read records as its delivery first.
          // A delivered reply is acknowledged on the spot, so ack does not list it.
          const read = await client.request<{ messages: MessageFull[] }>({ type: 'read', ids: b.ids });
          const acked = await client.request<{ acknowledged: number[] }>({ type: 'ack', ids: b.ids });
          const done = new Set([...acked.acknowledged, ...read.messages.filter((m) => m.isReply).map((m) => m.id)]);
          return { acknowledged: (b.ids as number[]).filter((id) => done.has(id)) };
        }
        case '/api/groups':
          if (!GROUP_WRITES.includes(b.action as string)) {
            throw new MurmurError('bad_request', 'action must be one of ' + GROUP_WRITES.join(', '));
          }
          return client.request({ type: 'groups', action: b.action, name: str(b.name, 'name'), ...optional('members', 'to', 'threadId', 'starters', 'description', 'note') });
        case '/api/peer':
          return client.request({ type: 'peer', ...optional('action', 'handle', 'handles', 'to', 'into', 'role') });
        case '/api/prune':
          return client.request({ type: 'prune' });
        case '/api/deeper':
          return askAssistant({ type: 'commits', action: 'deeper', query: b.query });
        case '/api/thread-update':
          return client.request({ type: 'thread-update', threadId: b.threadId, ...optional('name', 'state', 'archived', 'group', 'left', 'handle', 'purpose', 'note') });
        case '/api/pin':
          return client.request({ type: 'pin', ...optional('threadId', 'messageId', 'on') });
        case '/api/settings': {
          // The owner register path sets both; an empty role is stored as '' and reads as none.
          const display = b.display === undefined ? undefined : setting(b.display, 'display', 1);
          const role = b.role === undefined ? undefined : setting(b.role, 'role', 0);
          await client.request({
            type: 'register',
            clientKind: 'cli',
            owner: true,
            dashboard: true,
            ...(display === undefined ? {} : { display }),
            ...(role === undefined ? {} : { role }),
          });
          return settings();
        }
        default:
          // Empty when the text tags someone; the broker refuses a send that reaches nobody.
          if (!Array.isArray(b.to) || !b.to.every((t) => typeof t === 'string')) {
            throw new MurmurError('bad_request', 'to must be an array of strings');
          }
          return client.request({
            type: 'send',
            threadId: typeof b.threadId === 'number' ? b.threadId : null,
            to: b.to,
            body: str(b.body, 'body'),
            ...optional('kind', 'mode', 'references', 'supersedes', 'newThread', 'topic', 'files'),
          });
      }
    }
    throw new HttpError(404, 'not_found', 'no such route');
  };

  const accessView = async (me: string, here: boolean): Promise<unknown> => {
    const set = access.settings();
    const host = set.host ?? (await defaultHost(undefined, opts.lookup));
    return {
      address: 'http://' + host + ':' + String(port),
      host,
      custom: set.host !== null,
      sharing: set.sharing,
      atLogin: login === null ? null : login.on(),
      here,
      browsers: access.browsers().map((b) => ({ ...b, you: b.id === me })),
    };
  };

  const changeAccess = async (b: Record<string, unknown>): Promise<void> => {
    const patch: { host?: string | null; sharing?: boolean } = {};
    for (const name of ['sharing', 'atLogin']) {
      if (b[name] !== undefined && typeof b[name] !== 'boolean') {
        throw new MurmurError('bad_request', name + ' must be true or false');
      }
    }
    if (b.atLogin !== undefined && login === null) {
      throw new MurmurError('bad_request', 'start with the computer is not available on this system');
    }
    if (b.host === null) {
      patch.host = null;
    } else if (b.host !== undefined) {
      if (!validHost(b.host) || (await leadsHere(b.host.toLowerCase(), opts.lookup)) === null) {
        throw new MurmurError('bad_request', String(b.host) + ' does not lead to this computer');
      }
      patch.host = b.host.toLowerCase();
    }
    if (b.sharing !== undefined) {
      patch.sharing = b.sharing as boolean;
    }
    if (b.atLogin !== undefined) {
      login?.set(b.atLogin as boolean);
    }
    access.set(patch);
    if (patch.sharing === false) {
      cut();
    }
  };

  // What the broker says of the phone notifications; {old} when it is too old to know the request.
  const brokerNtfy = async <T>(msg: Record<string, unknown>): Promise<T | { old: true }> => {
    try {
      return await client.request<T>({ type: 'ntfy', ...msg });
    } catch (e) {
      if (refusal(e, 'unknown message type')) {
        return { old: true };
      }
      throw e;
    }
  };

  // A broker that is away leaves the page with the file alone.
  const ntfyState = async (): Promise<Partial<NtfyState> & { old?: true }> => {
    try {
      return await brokerNtfy<NtfyState>({ action: 'state' });
    } catch (e) {
      if (e instanceof MurmurError && isBrokerDown(e)) {
        return {};
      }
      throw e;
    }
  };

  const ntfyView = async (here: boolean): Promise<unknown> => {
    if (isRemoteHome(access.home)) {
      return { remote: true };
    }
    let setup: NtfySetup | null = null;
    try {
      setup = new NtfyFile(access.home).read();
    } catch (e) {
      if (!(e instanceof DamagedFile)) {
        throw e;
      }
    }
    const state = await ntfyState();
    const on = setup?.on === true;
    if (!here) {
      return { here, on, ...(state.pausedUntil === undefined ? {} : { pausedUntil: state.pausedUntil }) };
    }
    if (setup === null) {
      return { here, on, failures: [], reason: 'the setup file is damaged' };
    }
    const topics = Object.fromEntries(Object.entries(setup.topics).map(([k, t]) => [k, { topic: t.topic, headline: t.headline, on: t.on }]));
    return { here, failures: [], ...state, on, server: setup.server, hasToken: setup.token !== null, topics };
  };

  // Each field checked before anything is written.
  const changeNtfy = (b: Record<string, unknown>): void => {
    const bad = (text: string): never => {
      throw new MurmurError('bad_request', text);
    };
    const flag = (name: string): boolean | undefined => (b[name] === undefined || typeof b[name] === 'boolean' ? (b[name] as boolean | undefined) : bad(name + ' must be true or false'));
    const on = flag('on');
    const headline = flag('headline');
    const server = b.server === undefined ? undefined : (validServer(b.server) ?? bad('the server is an http or https address with nothing after the name and port'));
    const token = b.token;
    if (token !== undefined && token !== null && !(typeof token === 'string' && TOKEN_RE.test(token))) {
      bad('a token is at most 200 characters without spaces');
    }
    const topic = b.topic;
    if (topic !== undefined && !(typeof topic === 'string' && TOPIC_RE.test(topic))) {
      bad('a topic is 1 to 64 letters, digits, - or _');
    }
    const group = b.group === undefined || b.group === null ? b.group : ntfyGroup(b.group);
    const now = Date.now();
    try {
      new NtfyFile(access.home).update((s) => {
        if (group === undefined) {
          if (on === true && !s.on) {
            Object.values(s.topics).forEach((t) => { t.since = now; });
          }
          Object.assign(s, on === undefined ? {} : { on }, server === undefined ? {} : { server }, token === undefined ? {} : { token });
          return;
        }
        const key = group ?? NO_GROUP;
        const entry = topicOf(s, group) ?? { topic: newTopic(), since: now, headline: false, on: false };
        if (on === true && !entry.on) {
          entry.since = now;
        }
        Object.assign(entry, on === undefined ? {} : { on }, headline === undefined ? {} : { headline }, topic === undefined ? {} : { topic });
        s.topics[key] = entry;
      });
    } catch (e) {
      // Its message holds the path.
      throw e instanceof DamagedFile ? new MurmurError('bad_request', 'the setup file is damaged; fix or delete ntfy.json in the murmur home') : e;
    }
  };

  const ntfyGroup = (v: unknown): string => {
    if (typeof v !== 'string' || !GROUP_NAME_RE.test(v)) {
      throw new MurmurError('bad_request', 'group must be a group name or null');
    }
    return v.replace(/^@/, '');
  };

  const writeNtfy = async (path: string, b: Record<string, unknown>, here: boolean): Promise<unknown> => {
    if (isRemoteHome(access.home)) {
      throw new MurmurError('bad_request', 'set it on the computer that runs murmur');
    }
    const test = path === '/api/ntfy/test';
    if (!test) {
      changeNtfy(b);
    }
    const answer = await brokerNtfy<object>(test ? { action: 'test', group: b.group === null ? null : ntfyGroup(b.group) } : { action: 'reload' });
    if ('old' in answer) {
      throw new HttpError(409, 'restart_broker', 'restart the broker: it is older than this dashboard');
    }
    return test ? answer : ntfyView(here);
  };

  const brokerAssistant = async <T>(msg: Record<string, unknown>): Promise<T | { old: true }> => {
    try {
      return await client.request<T>({ type: 'assistant', ...msg });
    } catch (e) {
      if (refusal(e, 'unknown message type')) {
        return { old: true };
      }
      throw e;
    }
  };

  // The answer of a broker that must be there and know the assistant, or the commits where msg has that type.
  const askAssistant = async (msg: Record<string, unknown>): Promise<object> => {
    const answer = await brokerAssistant<object>(msg);
    if ('old' in answer) {
      throw new HttpError(409, 'restart_broker', 'restart the broker: it is older than this dashboard');
    }
    return answer;
  };

  // A broker that is away leaves the page with the file alone.
  const assistantView = async (here: boolean): Promise<AssistantView> => {
    if (isRemoteHome(access.home)) {
      return { remote: true };
    }
    let setup = offSetup();
    let damaged = false;
    try {
      setup = new AssistantFile(access.home).read();
    } catch (e) {
      if (!(e instanceof DamagedFile)) {
        throw e;
      }
      damaged = true;
    }
    let state: Partial<AssistantState> & { old?: true } = {};
    try {
      state = await brokerAssistant<AssistantState>({ action: 'state' });
    } catch (e) {
      if (!(e instanceof MurmurError && isBrokerDown(e))) {
        throw e;
      }
    }
    const { key, ...shown } = setup;
    const view = { ...state, ...shown, hasKey: key !== null, here, local: isLocal(setup.provider, setup.model), ...(damaged ? { reason: 'the setup file is damaged' } : {}) };
    if (here) {
      return view;
    }
    // Another device is told no address and none of a provider's words.
    const { address: _address, error: _error, reason: _reason, ...rest } = view;
    return rest;
  };

  // One upload at a time: the broker holds one unfinished upload for this connection.
  let uploading: Promise<unknown> = Promise.resolve();
  const putFile = (name: string, bytes: Buffer): Promise<{ file: FileInfo; secret?: true }> => {
    const next = uploading.then(async () => {
      // Said beside the file, so that the page can ask before it sends it.
      const secret = keyInFile(bytes) === null ? {} : { secret: true as const };
      return { file: await uploadFile(client, name, bytes), ...secret };
    });
    uploading = next.catch(() => {});
    return next;
  };

  const sendFile = async (res: ServerResponse, fileId: number): Promise<void> => {
    let first: FileGetResult;
    try {
      first = await filePiece(client, fileId, 0);
    } catch (e) {
      throw e instanceof MurmurError && e.code === 'unknown_file' ? new HttpError(404, e.code, e.message) : e;
    }
    const bytes = await downloadFile(client, first);
    const { name, type } = first.file;
    const shown = SHOWN.has(type);
    res.writeHead(200, {
      'content-type': shown ? type : 'application/octet-stream',
      // Encoded, so that no name can end the header or add to it.
      ...(shown ? {} : { 'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(name).replaceAll('*', '%2A') }),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': CSP,
    });
    res.end(bytes);
  };

  // One page at a time: reading a transcript can take over 600 MB for a second.
  let writing: Promise<unknown> = Promise.resolve();
  const writePage = (whom: Record<string, unknown>): Promise<string> => {
    const next = writing.then(async () => {
      let result: HandoffResult;
      try {
        result = await client.request<HandoffResult>({ type: 'handoff', ...whom, machine: thisMachine() });
      } catch (e) {
        if (refusal(e, 'unknown message type')) {
          throw new HttpError(409, 'restart_broker', 'restart the broker: it is older than this dashboard');
        }
        throw e;
      }
      // Loaded here: nothing else needs them.
      const { handoffLocal } = await import('./handoff-local.js');
      const { handoffText } = (await import(new URL('../dashboard/handoff-text.js', import.meta.url).href)) as {
        handoffText: (result: HandoffResult, local: HandoffLocal, zone: string) => string;
      };
      return handoffText(result, await handoffLocal(result), Intl.DateTimeFormat().resolvedOptions().timeZone);
    });
    // A page that failed does not stop the next one.
    writing = next.catch(() => {});
    return next;
  };

  // The likely tokens of a summary of this page, or nothing where the assistant cannot be asked.
  const summaryCost = async (page: string): Promise<{ cost?: number }> => {
    const view = await assistantView(true);
    if ('remote' in view || view.old || !view.on || view.reason !== undefined || (view.provider === 'local' && view.address === null)
      || (view.pausedUntil ?? 0) > Date.now() || (!view.local && !((view.used as number) < view.limit))) {
      return {};
    }
    return { cost: likelyTokens(view.provider, SUMMARY_RULES.length + page.length) };
  };

  // Each field checked before anything is written.
  const changeAssistant = (b: Record<string, unknown>): void => {
    const check = (name: string, ok: (v: unknown) => boolean, says: string): void => {
      if (b[name] !== undefined && !ok(b[name])) {
        throw new MurmurError('bad_request', says);
      }
    };
    check('on', (v) => typeof v === 'boolean', 'on must be true or false');
    check('provider', (v) => (PROVIDERS as readonly unknown[]).includes(v), 'provider must be one of ' + PROVIDERS.join(', '));
    check('model', validModel, 'a model is a name of at most 200 characters');
    check('address', (v) => v === null || validServer(v) !== null, 'the address is http or https with nothing after the name and port');
    check('key', validKey, BAD_KEY);
    check('limit', validLimit, 'the daily limit is a whole number of tokens, 1 or more');
    const patch = Object.fromEntries(['on', 'provider', 'model', 'address', 'key', 'limit'].filter((n) => b[n] !== undefined).map((n) => [n, b[n]])) as Partial<AssistantSetup>;
    if (typeof patch.address === 'string') {
      patch.address = validServer(patch.address);
    }
    try {
      new AssistantFile(access.home).update((s) => {
        // The key belongs to one address: another gets one only with the request that names it.
        const moved = patch.address !== undefined && patch.address !== validServer(s.address);
        Object.assign(s, moved ? { key: null } : {}, patch);
      });
    } catch (e) {
      // Its message holds the path.
      throw e instanceof DamagedFile ? new MurmurError('bad_request', 'the setup file is damaged; fix or delete assistant.json in the murmur home') : e;
    }
  };

  const writeAssistant = async (path: string, b: Record<string, unknown>, here: boolean): Promise<unknown> => {
    if (isRemoteHome(access.home)) {
      throw new MurmurError('bad_request', 'set it on the computer that runs murmur');
    }
    if (path === '/api/assistant/models') {
      return askAssistant({ action: 'models', provider: b.provider, ...(b.address === undefined ? {} : { address: b.address }), ...(b.key === undefined ? {} : { key: b.key }) });
    }
    if (path === '/api/assistant/try') {
      return askAssistant({ action: 'try' });
    }
    changeAssistant(b);
    await askAssistant({ action: 'reload' });
    return assistantView(here);
  };

  // As assistantView, for work.json and what the broker knows of commits.
  const workView = async (here: boolean): Promise<WorkView> => {
    if (isRemoteHome(access.home)) {
      return { remote: true };
    }
    let setup = offWork();
    let damaged = false;
    try {
      setup = new WorkFile(access.home).read();
    } catch (e) {
      if (!(e instanceof DamagedFile)) {
        throw e;
      }
      damaged = true;
    }
    let state: { known?: number; reason?: string; old?: true } = {};
    try {
      state = await brokerAssistant<{ known: number; reason?: string }>({ type: 'commits', action: 'work' });
    } catch (e) {
      if (!(e instanceof MurmurError && isBrokerDown(e))) {
        throw e;
      }
    }
    return { ...state, ...setup, here, ...(damaged ? { reason: 'the setup file is damaged' } : {}) };
  };

  const writeWork = async (b: Record<string, unknown>, here: boolean): Promise<WorkView> => {
    if (isRemoteHome(access.home)) {
      throw new MurmurError('bad_request', 'set it on the computer that runs murmur');
    }
    const names = (['commits', 'brain', 'online'] as const).filter((n) => b[n] !== undefined);
    const wrong = names.find((n) => typeof b[n] !== 'boolean');
    if (wrong !== undefined) {
      throw new MurmurError('bad_request', wrong + ' must be true or false');
    }
    try {
      new WorkFile(access.home).update((s) => {
        Object.assign(s, Object.fromEntries(names.map((n) => [n, b[n]])));
      });
    } catch (e) {
      throw e instanceof DamagedFile ? new MurmurError('bad_request', 'the setup file is damaged; fix or delete work.json in the murmur home') : e;
    }
    await askAssistant({ type: 'commits', action: 'reload' });
    return workView(here);
  };

  // Reads files and starts no process: the page asks every 10 s. The Entire modules load on first use.
  const entireView = async (here: boolean): Promise<EntireView> => {
    const { checkouts, ownOf, readEntire } = await import('./entire.js');
    const { readState } = await import('./entire-record.js');
    const { wordsOf } = await import('./entire-setup.js');
    let file: EntireFile = { mode: 'off', repos: [], folders: [], limitMb: 100, changes: [] };
    let damaged = false;
    try {
      file = readEntire(access.home);
    } catch (e) {
      if (!(e instanceof DamagedFile)) {
        throw e;
      }
      damaged = true;
    }
    const state = readState(access.home);
    let words: string[] | null = null;
    try {
      words = wordsOf();
    } catch {
      // Null says it cannot be read.
    }
    return {
      here,
      mode: file.mode,
      limitMb: file.limitMb,
      repos: file.repos.map(({ shared, name, dir, place, remote, since }) => {
        const last = state.uploads[shared];
        const lost = state.lost[shared];
        return { shared, name, dir, place, since, own: ownOf(dir, shared), ...(remote === undefined ? {} : { remote }), ...(last === undefined ? {} : { last }), ...(lost === undefined ? {} : { lost }) };
      }),
      folders: file.folders,
      others: checkouts((await entireFolders(7 * 86_400_000)).filter((dir) => !file.repos.some((r) => r.dir === dir))).filter((r) => !r.own.empty),
      words: here || words === null ? words : words.length,
      long: Object.entries(state.sessions).map(([session, { mb }]) => ({ session, mb })),
      // With the mode off, what is still in the journal could not be put back.
      notBack: file.mode === 'off' ? [...new Set(file.changes.map((c) => c.file))] : [],
      ...(damaged ? { damaged: true as const } : {}),
    };
  };

  // Without a broker no session is known, and the dashboard's own folder is none.
  const entireFolders = async (withinMs?: number): Promise<string[]> => {
    const { foldersOf } = await import('./entire-choose.js');
    try {
      return foldersOf((await client.request<StatusResult>({ type: 'status' })).peers, withinMs);
    } catch (e) {
      if (!(e instanceof MurmurError && isBrokerDown(e))) {
        throw e;
      }
      return [];
    }
  };

  const writeEntireRoute = async (path: string, b: Record<string, unknown>): Promise<unknown> => {
    const { Busy, carryOut, listed, planOf, turnOff } = await import('./entire-choose.js');
    const { ownOf } = await import('./entire.js');
    const changed = async (problems: EntireDone['problems']): Promise<EntireDone> => ({ view: await entireView(true), problems });
    const wrong = (reason: string): never => {
      throw new MurmurError('bad_request', reason);
    };
    // The list is made anew for each request: only what is in it is taken.
    const planned = async (): Promise<Plan> => {
      const plan = planOf(await listed(access.home, await entireFolders()), b);
      return 'reason' in plan ? wrong(plan.reason) : plan;
    };
    try {
      if (path === '/api/entire/off') {
        return await changed((await turnOff(access.home)).map(({ file, why, lines }) => ({ name: file, why, ...(lines === undefined ? {} : { lines }) })));
      }
      if (path === '/api/entire/plan') {
        return { writes: (await planned()).writes };
      }
      if (path === '/api/entire') {
        const plan = await planned();
        // Only what the owner saw is written.
        if (JSON.stringify(b.seen) !== JSON.stringify(plan.writes)) {
          throw new HttpError(409, 'changed', 'what would be written has changed since you saw it; press Continue to see the new list');
        }
        const done = await carryOut(access.home, plan);
        if ('reason' in done) {
          return wrong(done.reason);
        }
        return await changed(done.problems.map(({ name, why, left }) => ({
          name, why, ...(left === undefined ? {} : { lines: left.flatMap((l) => [l.file + ': ' + l.why, ...(l.lines ?? [])]) }),
        })));
      }
      const list = await listed(access.home, await entireFolders());
      const look: EntireLook = {
        version: list.found.version,
        recentEnough: list.found.recentEnough,
        records: list.records,
        folders: list.above.map(({ folder, repos, picked }) => ({ folder, names: repos.map((r) => r.name), repos: repos.map((r) => r.shared), picked })),
        repos: list.repos.map(({ repo, before, asIs, place, remote, whole }) => ({
          shared: repo.shared, name: repo.name, dir: repo.dir, own: ownOf(repo.dir, repo.shared), picked: before !== undefined,
          asIs, place, ...(remote === undefined ? {} : { remote }), whole,
        })),
      };
      return look;
    } catch (e) {
      if (e instanceof Busy) {
        throw new HttpError(409, 'busy', e.message);
      }
      // Its message holds the path.
      throw e instanceof DamagedFile ? new MurmurError('bad_request', 'the setup file is damaged; fix or delete entire.json in the murmur home') : e;
    }
  };

  // What Entire answered last, kept as long as the dashboard runs. Loaded on first use, like the rest of Entire.
  let page: Promise<EntirePage> | null = null;
  const entirePage = (): Promise<EntirePage> => (page ??= import('./entire-view.js').then(({ EntirePage: Page }) => new Page({
    ...opts.entire, home: access.home, request: (msg) => client.request(msg), changed: (part) => {
      cutIfOff();
      broadcast('entire', { part });
    },
  })));

  const lookEntire = async (path: string, q: URLSearchParams): Promise<unknown> => {
    const again = flag(q, 'again');
    const { FACT, OWNER_REPO } = await import('./entire-api.js');
    if (path === '/api/entire/reviews') {
      return (await entirePage()).reviews(again, (q.get('groups') ?? '').split(',').filter((g) => g === 'quiet' || g === 'updates'));
    }
    if (path === '/api/entire/agents') {
      return (await entirePage()).agents(again);
    }
    if (path === '/api/entire/repositories') {
      return (await entirePage()).repositories(again);
    }
    if (path === '/api/entire/memories') {
      const words = q.get('q') ?? '';
      if (words.trim() === '' && (q.get('repo') ?? '') === '') {
        throw new MurmurError('bad_request', 'q or repo is needed');
      }
      if (words.length > 300) {
        throw new MurmurError('bad_request', 'q must be at most 300 characters');
      }
      return (await entirePage()).memories({ q: words, repo: q.get('repo') ?? '', kind: q.get('kind') ?? '', all: flag(q, 'all') }, again);
    }
    if (path === '/api/entire/memory') {
      const [id, at] = [q.get('id') ?? '', q.get('repo') ?? ''];
      if (!FACT.test(id) || !OWNER_REPO.test(at)) {
        throw new MurmurError('bad_request', 'a memory needs its id and its repository');
      }
      return (await entirePage()).memory(id, at, again);
    }
    const [owner, repo, number] = [q.get('owner') ?? '', q.get('repo') ?? '', int(q, 'number') ?? 0];
    if (!OWNER_REPO.test(owner + '/' + repo) || number < 1) {
      throw new MurmurError('bad_request', 'a review needs an owner, a repository and its number');
    }
    return (await entirePage()).review(owner, repo, number, again);
  };

  // From any signed-in browser, like a message. The line holds no text of anybody.
  const decideEntire = async (body: unknown, me: string): Promise<unknown> => {
    const [{ decide, decisionOf }, { decideMemory, isOnMemory, memoryDecisionOf }] = await Promise.all([import('./entire-act.js'), import('./entire-keep.js')]);
    const d = isOnMemory(body) ? memoryDecisionOf(body) : decisionOf(body);
    if (typeof d === 'string') {
      throw new MurmurError('bad_request', d);
    }
    const who = access.browsers().find((b) => b.id === me)!.name;
    const entire = await entirePage();
    const [done, about] = 'id' in d ? [await decideMemory(entire, d), [d.repo, d.id, d.at.join(' and ')]] : [await decide(entire, d), [d.owner + '/' + d.repo, d.number, d.seen.head]];
    opts.log?.([new Date().toISOString(), who, d.do, ...about, done.ok ? 'done' : done.why].join(' | ') + '\n');
    // Only an answer from after this shows what the decision came to.
    return { ...done, at: Date.now() };
  };

  // The access routes need no broker. Undefined: not one of them.
  const accessRoute = async (method: string, path: string, q: URLSearchParams, req: IncomingMessage, me: string): Promise<unknown> => {
    const here = isOwnConnection(req.socket.remoteAddress, req.socket.localAddress);
    const onlyHere = (): void => {
      if (!here) {
        throw new HttpError(403, 'only_here', 'change this on the computer that runs murmur');
      }
    };
    if (method === 'GET' && path === '/api/access') {
      return accessView(me, here);
    }
    if (method === 'GET' && path === '/api/ntfy') {
      return ntfyView(here);
    }
    if (method === 'GET' && path === '/api/assistant') {
      return assistantView(here);
    }
    if (method === 'GET' && path === '/api/work') {
      return workView(here);
    }
    if (method === 'GET' && path === '/api/entire') {
      return entireView(here);
    }
    if (method === 'GET' && ['/api/entire/reviews', '/api/entire/review', '/api/entire/repositories', '/api/entire/memories', '/api/entire/memory', '/api/entire/agents'].includes(path)) {
      return lookEntire(path, q);
    }
    if (method === 'GET' && path === '/api/handoff') {
      const session = q.get('session') ?? '';
      const thread = int(q, 'thread');
      const group = q.get('group') ?? '';
      const page = await writePage({ ...(session === '' ? {} : { session }), ...(thread === undefined ? {} : { thread }), ...(group === '' ? {} : { group }) });
      return { page, ...(here ? await summaryCost(page) : {}) };
    }
    if (method !== 'POST') {
      return undefined;
    }
    switch (path) {
      case '/api/visit':
        await readJson(req);
        return { since: access.visit() };
      case '/api/access':
        onlyHere();
        await changeAccess(await readJson(req));
        return accessView(me, here);
      case '/api/ntfy':
      case '/api/ntfy/test':
        onlyHere();
        return writeNtfy(path, await readJson(req), here);
      case '/api/assistant':
      case '/api/assistant/models':
      case '/api/assistant/try':
        onlyHere();
        return writeAssistant(path, await readJson(req), here);
      case '/api/work':
        onlyHere();
        return writeWork(await readJson(req), here);
      case '/api/entire':
      case '/api/entire/look':
      case '/api/entire/plan':
      case '/api/entire/off':
        onlyHere();
        return writeEntireRoute(path, await readJson(req));
      case '/api/entire/act':
        return decideEntire(await readJson(req), me);
      case '/api/commit/open': {
        onlyHere();
        const b = await readJson(req);
        return askAssistant({ type: 'commits', action: 'open', repo: b.repo, sha: b.sha });
      }
      // Exactly the text the owner sees, and nothing else.
      case '/api/handoff/summary': {
        onlyHere();
        const { page } = await readJson(req);
        if (typeof page !== 'string' || page === '' || page.length > HANDOFF_PAGE) {
          throw new MurmurError('bad_request', 'page must be 1 to ' + String(HANDOFF_PAGE) + ' characters of text');
        }
        return askAssistant({ type: 'handoff_summary', page });
      }
      // Like a rename, from any signed-in device.
      case '/api/assistant/undo':
        return askAssistant({ action: 'undo', change: (await readJson(req)).change });
      case '/api/access/code':
        onlyHere();
        return access.typedCode();
      case '/api/access/signout': {
        const id = str((await readJson(req)).id, 'id');
        if (id !== me) {
          onlyHere();
        }
        if (!access.signOut(id)) {
          throw new HttpError(404, 'not_found', 'no such browser');
        }
        endStreams((who) => who.id === id);
        return { ok: true };
      }
      default:
        return undefined;
    }
  };

  const signIn = async (req: IncomingMessage): Promise<unknown> => {
    const r = access.signIn(str((await readJson(req)).code, 'code'), browserName(req.headers['user-agent']));
    if ('key' in r) {
      return r;
    }
    throw r.error === 'wrong_code'
      ? new HttpError(401, r.error, 'that code is wrong or has expired')
      : new HttpError(429, r.error, 'too many tries; wait a second and try again');
  };

  // A page from another website has no key; it cannot even post, because the
  // browser asks permission for a JSON content type first and gets none.
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (shared.has(req.socket) && !sharing()) {
      cut();
      return;
    }
    const url = new URL(req.url as string, 'http://localhost');
    const method = req.method as string;
    const reads = method === 'GET' || method === 'HEAD';
    if (reads) {
      const page = pageAt(url.pathname);
      const found = page === undefined ? assets.get(url.pathname) : pagesNow().get(page);
      if (found !== undefined) {
        sendAsset(req, res, 200, found);
        return;
      }
      if (!url.pathname.startsWith('/api/')) {
        sendAsset(req, res, 404, pagesNow().get(MISSING.page) as Asset);
        return;
      }
    }
    // Neither type is one a page of another website can post without asking first.
    const takes = url.pathname === '/api/files' ? 'application/octet-stream' : 'application/json';
    if (method === 'POST' && req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== takes) {
      throw new HttpError(415, 'unsupported_type', 'POST needs content-type ' + takes);
    }
    if (!url.pathname.startsWith('/api/')) {
      throw new HttpError(404, 'not_found', 'no such route');
    }
    if (method === 'GET' && url.pathname === '/api/who') {
      const nonce = url.searchParams.get('n') ?? '';
      if (!/^[0-9a-f]{32,128}$/i.test(nonce)) {
        throw new MurmurError('bad_request', 'n must be 32 to 128 hex characters');
      }
      sendJson(res, 200, { murmur: version, proof: proof(opts.busToken, nonce, unmapped(String(req.socket.localAddress)), port) });
      return;
    }
    if (method === 'POST' && url.pathname === '/api/signin') {
      sendJson(res, 200, await signIn(req));
      return;
    }
    // EventSource cannot set headers, so the stream also takes ?t=.
    const bearer = req.headers.authorization?.startsWith('Bearer ') === true ? req.headers.authorization.slice(7) : null;
    const given = url.pathname === '/api/stream' ? (url.searchParams.get('t') ?? bearer) : bearer;
    const me = given === null ? null : access.check(given);
    if (me === null) {
      throw new HttpError(401, 'auth_required', 'sign in first');
    }
    if (method === 'GET' && url.pathname === '/api/stream') {
      if (client.up === false) {
        throw new MurmurError('broker_down', 'the broker is not running');
      }
      openStream(res, { id: me, key: given as string });
      return;
    }
    const file = method === 'GET' ? /^\/api\/files\/(\d+)$/.exec(url.pathname) : null;
    if (file !== null) {
      await sendFile(res, Number(file[1]));
      return;
    }
    const answer = await accessRoute(method, url.pathname, url.searchParams, req, me);
    sendJson(res, 200, answer ?? (await route(method, url.pathname, url.searchParams, req)));
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) {
        res.destroy();
      } else if (e instanceof HttpError) {
        sendJson(res, e.status, { error: { code: e.code, message: e.message } });
      } else if (e instanceof MurmurError && isBrokerDown(e)) {
        sendJson(res, 503, { error: { code: e.code, message: e.message } });
      } else if (e instanceof MurmurError && !(e instanceof DamagedFile)) {
        sendJson(res, 400, { error: { code: e.code, message: e.message } });
      } else {
        sendJson(res, 500, { error: { code: 'internal', message: 'internal error' } });
      }
    });
  });
  // It listens on all interfaces, so one bookmark works with sharing on or off.
  // http's own listener never sees a dropped connection, so nothing is read.
  const accept = server.listeners('connection')[0] as (socket: Socket) => void;
  server.removeAllListeners('connection');
  server.on('connection', (socket: Socket) => {
    if (!isOwnConnection(socket.remoteAddress, socket.localAddress)) {
      if (!sharing()) {
        socket.destroy();
        return;
      }
      shared.add(socket);
      socket.once('close', () => shared.delete(socket));
    }
    accept.call(server, socket);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, resolve);
  });
  port = (server.address() as AddressInfo).port;
  client.onChange = (up) => {
    if (!up) {
      endStreams();
    }
  };
  const sweep = (): void => {
    quietly(() => {
      access.sweep();
    });
  };
  sweep();
  const sweeper = setInterval(sweep, SWEEP_MS);
  sweeper.unref();

  return {
    server,
    port,
    poll,
    close: async (): Promise<void> => {
      clearInterval(sweeper);
      stopTimers();
      endStreams();
      (await page)?.stop();
      quietly(() => {
        access.removePage();
      });
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}
