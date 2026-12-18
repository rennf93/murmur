import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MurmurError, THREAD_FILTERS } from './protocol.js';
import type { MessageFull, StatusResult, ThreadFilter, ThreadListEntry, ThreadResult } from './protocol.js';

// The local web dashboard: a node:http server on 127.0.0.1 in front of one
// owner-registered broker client. The token rides in the URL fragment (never
// sent by the browser), every /api request must present it, and agent text is
// only ever put into the page with textContent.

// Anything with a request method works: MurmurClient, or a fake in tests.
export interface DashboardClient {
  request<T>(msg: object): Promise<T>;
}

export interface DashboardOptions {
  port: number;
  // Default: the dashboard/ folder of the package.
  assetsDir?: URL;
  // Default: a fresh random 32-byte hex token.
  token?: string;
  pollMs?: number;
  pingMs?: number;
}

export interface Dashboard {
  server: Server;
  port: number;
  token: string;
  // One tail poll, fanned out to every open stream. Normally timer-driven.
  poll(): Promise<void>;
  close(): Promise<void>;
}

const BODY_LIMIT = 64 * 1024;
const POSTS = new Set(['/api/send', '/api/reply', '/api/ack', '/api/groups', '/api/prune', '/api/thread-update', '/api/settings']);
const GROUP_WRITES = ['create', 'add', 'remove', 'delete'];
const BACKFILL = 200;
const THREAD_PAGE = 30;
const SETTING_MAX = 60;

// The page is three static files next to dist/ (and src/), shipped in the package.
// They hold no data, so they are served without the token.
const ASSETS: ReadonlyMap<string, { type: string; file: string }> = new Map([
  ['/', { type: 'text/html; charset=utf-8', file: 'index.html' }],
  ['/app.css', { type: 'text/css; charset=utf-8', file: 'app.css' }],
  ['/app.js', { type: 'text/javascript; charset=utf-8', file: 'app.js' }],
  ['/logo.svg', { type: 'image/svg+xml', file: 'logo.svg' }],
]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function loadAssets(dir: URL): Map<string, Buffer> {
  return new Map([...ASSETS].map(([path, a]) => [path, readFileSync(new URL(a.file, dir))]));
}

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function tokenOk(given: string | null | undefined, token: string): boolean {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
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

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  let over = false;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // Keep draining so the 413 reaches a client that is still uploading.
    if (size > BODY_LIMIT) {
      over = true;
    } else {
      chunks.push(chunk as Buffer);
    }
  }
  if (over) {
    throw new HttpError(413, 'too_large', 'body over ' + String(BODY_LIMIT) + ' bytes');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
  const token = opts.token ?? randomBytes(32).toString('hex');
  const assets = loadAssets(opts.assetsDir ?? new URL('../dashboard/', import.meta.url));
  const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
  const pollMs = opts.pollMs ?? 1000;
  const pingMs = opts.pingMs ?? 15_000;
  let port = opts.port;
  const streams = new Set<ServerResponse>();
  let lastId: number | null = null;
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

  const poll = async (): Promise<void> => {
    if (polling) {
      return;
    }
    polling = true;
    try {
      lastId ??= Math.max(0, (await newestId()) - BACKFILL);
      const r = await client.request<{ messages: Array<MessageFull & { recipients: string[] }> }>({
        type: 'tail',
        afterId: lastId,
        limit: BACKFILL,
      });
      for (const m of r.messages) {
        lastId = m.id;
        const frame = 'event: message\ndata: ' + JSON.stringify(m) + '\n\n';
        for (const s of streams) {
          s.write(frame);
        }
      }
    } catch {
      // A broker hiccup skips this tick; a dead connection ends the process (cli.ts).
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
    }
  };

  const openStream = (res: ServerResponse): void => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': ok\n\n');
    streams.add(res);
    res.on('close', () => {
      streams.delete(res);
      if (streams.size === 0) {
        stopTimers();
      }
    });
    if (pollTimer === null) {
      pollTimer = setInterval(() => void poll(), pollMs);
      pingTimer = setInterval(() => {
        for (const s of streams) {
          s.write(': ping\n\n');
        }
      }, pingMs);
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

  const route = async (method: string, path: string, q: URLSearchParams, req: IncomingMessage): Promise<unknown> => {
    if (method === 'GET') {
      switch (path) {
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
          return client.request({
            type: 'threads',
            limit,
            pending: true,
            ...(group === '' ? {} : { group }),
            ...(filter === '' ? {} : { filter }),
            ...(beforeAt === undefined ? {} : { before: { lastAt: beforeAt, threadId: beforeId } }),
          });
        }
        case '/api/inbox':
          return client.request({ type: 'inbox', unreadOnly: true });
        case '/api/thread': {
          const threadId = int(q, 'threadId');
          if (threadId === undefined) {
            throw new MurmurError('bad_request', 'threadId is required');
          }
          const around = int(q, 'around');
          const radius = int(q, 'radius');
          return client.request({
            type: 'thread',
            threadId,
            sinceSeq: null,
            full: flag(q, 'full'),
            deliveries: true,
            ...(around === undefined ? {} : { around }),
            ...(radius === undefined ? {} : { radius }),
          });
        }
        case '/api/search': {
          const query = (q.get('q') ?? '').trim();
          if (query.length === 0) {
            return { hits: [] };
          }
          const kinds = (q.get('kinds') ?? '').split(',').filter((k) => k.length > 0);
          const sender = q.get('sender') ?? '';
          const threadId = int(q, 'threadId');
          const limit = int(q, 'limit');
          return client.request({
            type: 'search',
            query,
            ...(kinds.length === 0 ? {} : { kinds }),
            ...(sender === '' ? {} : { sender }),
            ...(threadId === undefined ? {} : { threadId }),
            ...(flag(q, 'current') ? { current: true } : {}),
            ...(limit === undefined ? {} : { limit }),
          });
        }
        case '/api/status':
          return client.request({ type: 'status' });
        case '/api/settings':
          return settings();
        case '/api/groups':
          return client.request({ type: 'groups', action: 'list' });
        default:
          break;
      }
    } else if (method === 'POST' && POSTS.has(path)) {
      // Field types are the broker's to check; these routes only shape the request.
      const b = await readJson(req);
      const optional = (...names: string[]): Record<string, unknown> =>
        Object.fromEntries(names.filter((n) => b[n] !== undefined).map((n) => [n, b[n]]));
      switch (path) {
        case '/api/reply':
          return client.request({ type: 'reply', messageId: b.messageId, body: str(b.body, 'body'), ...optional('verdict', 'kind', 'references') });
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
          return client.request({ type: 'groups', action: b.action, name: str(b.name, 'name'), ...optional('members') });
        case '/api/prune':
          return client.request({ type: 'prune' });
        case '/api/thread-update':
          return client.request({ type: 'thread-update', threadId: b.threadId, ...optional('name', 'state', 'archived') });
        case '/api/settings': {
          // The owner register path sets both; an empty role is stored as '' and reads as none.
          const display = b.display === undefined ? undefined : setting(b.display, 'display', 1);
          const role = b.role === undefined ? undefined : setting(b.role, 'role', 0);
          await client.request({
            type: 'register',
            clientKind: 'cli',
            owner: true,
            ...(display === undefined ? {} : { display }),
            ...(role === undefined ? {} : { role }),
          });
          return settings();
        }
        default:
          if (!Array.isArray(b.to) || b.to.length === 0 || !b.to.every((t) => typeof t === 'string')) {
            throw new MurmurError('bad_request', 'to must be a non-empty array of strings');
          }
          return client.request({
            type: 'send',
            threadId: typeof b.threadId === 'number' ? b.threadId : null,
            to: b.to,
            body: str(b.body, 'body'),
            ...optional('kind', 'mode', 'references', 'supersedes', 'newThread'),
          });
      }
    }
    throw new HttpError(404, 'not_found', 'no such route');
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // DNS rebinding: a page on another origin that resolves to 127.0.0.1 still sends its own Host.
    const host = req.headers.host;
    if (host !== '127.0.0.1:' + String(port) && host !== 'localhost:' + String(port)) {
      throw new HttpError(403, 'forbidden', 'bad Host header');
    }
    const url = new URL(req.url as string, 'http://localhost');
    const method = req.method as string;
    const asset = method === 'GET' ? ASSETS.get(url.pathname) : undefined;
    if (asset !== undefined) {
      res.writeHead(200, {
        'content-type': asset.type,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': CSP,
      });
      res.end(assets.get(url.pathname));
      return;
    }
    // EventSource cannot set headers, so the stream also takes ?t=.
    const bearer = req.headers.authorization?.startsWith('Bearer ') === true ? req.headers.authorization.slice(7) : null;
    const given = url.pathname === '/api/stream' ? (url.searchParams.get('t') ?? bearer) : bearer;
    if (!url.pathname.startsWith('/api/')) {
      throw new HttpError(404, 'not_found', 'no such route');
    }
    if (!tokenOk(given, token)) {
      throw new HttpError(401, 'auth_required', 'missing or wrong token');
    }
    if (method === 'GET' && url.pathname === '/api/stream') {
      openStream(res);
      return;
    }
    sendJson(res, 200, await route(method, url.pathname, url.searchParams, req));
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) {
        res.destroy();
      } else if (e instanceof HttpError) {
        sendJson(res, e.status, { error: { code: e.code, message: e.message } });
      } else if (e instanceof MurmurError) {
        sendJson(res, 400, { error: { code: e.code, message: e.message } });
      } else {
        sendJson(res, 500, { error: { code: 'internal', message: 'internal error' } });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', resolve);
  });
  port = (server.address() as AddressInfo).port;

  return {
    server,
    port,
    token,
    poll,
    close: async (): Promise<void> => {
      stopTimers();
      for (const s of streams) {
        s.end();
      }
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}
