import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli.js';
import { startDashboard } from '../src/dashboard.js';
import type { Dashboard } from '../src/dashboard.js';
import { MurmurError } from '../src/protocol.js';

// Real HTTP on 127.0.0.1 port 0 against a fake broker client. The poll timer
// is set far out of reach; tests drive dash.poll() themselves, so no sleeps.

const TOKEN = 'a'.repeat(64);
let responder: (msg: Record<string, unknown>) => unknown = () => ({});
const fake = { request: vi.fn(async (msg: object) => responder(msg as Record<string, unknown>)) };
let dash: Dashboard;
let base: string;
const auth = { authorization: 'Bearer ' + TOKEN };
// Stand-in page files, so these tests do not depend on the real page's content.
const assetsPath = mkdtempSync(join(tmpdir(), 'murmur-dash-assets-'));
for (const [file, text] of [['index.html', '<!doctype html><p>page</p>'], ['app.css', 'p{}'], ['app.js', 'void 0;'], ['logo.svg', '<svg/>']]) {
  writeFileSync(join(assetsPath, file as string), text as string);
}
const assetsDir = pathToFileURL(assetsPath + '/');

beforeAll(async () => {
  dash = await startDashboard(fake as never, { port: 0, token: TOKEN, pollMs: 3_600_000, pingMs: 3_600_000, assetsDir });
  base = 'http://127.0.0.1:' + String(dash.port);
});
afterAll(async () => {
  await dash.close();
  rmSync(assetsPath, { recursive: true, force: true });
});
beforeEach(() => {
  fake.request.mockClear();
  responder = () => ({ ok: true });
});

// fetch cannot reliably override Host, so bad-Host requests use node:http.
function rawGet(path: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: dash.port, path, headers: { host, ...auth } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('dashboard auth', () => {
  it.each([
    ['GET', '/api/status', undefined],
    ['GET', '/api/status', 'Bearer wrong'],
    ['GET', '/api/status', 'Bearer ' + 'a'.repeat(65)],
    ['GET', '/api/stream?t=nope', undefined],
    ['POST', '/api/send', undefined],
  ])('%s %s with auth %s is 401 and never reaches the broker', async (method, path, authorization) => {
    const res = await fetch(base + path, { method, ...(authorization === undefined ? {} : { headers: { authorization } }) });
    expect(res.status).toBe(401);
    expect(fake.request).not.toHaveBeenCalled();
  });

  it.each([['evil.example'], ['evil.example:' + '1'], ['127.0.0.1:1'], ['localhost']])(
    'Host %j is 403, even with a valid token and for the page',
    async (host) => {
      expect(await rawGet('/api/status', host)).toBe(403);
      expect(await rawGet('/', host)).toBe(403);
    },
  );

  it('accepts localhost:<port> and sets no CORS header', async () => {
    expect(await rawGet('/api/status', 'localhost:' + String(dash.port))).toBe(200);
    const res = await fetch(base + '/api/status', { headers: auth });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('binds loopback only', () => {
    expect((dash.server.address() as { address: string }).address).toBe('127.0.0.1');
  });
});

describe('dashboard routes', () => {
  it.each([
    ['GET', '/api/threads', undefined, { type: 'threads', limit: 30, pending: true }],
    ['GET', '/api/threads?limit=7', undefined, { type: 'threads', limit: 7, pending: true }],
    [
      'GET',
      '/api/threads?beforeAt=1700&beforeId=12',
      undefined,
      { type: 'threads', limit: 30, pending: true, before: { lastAt: 1700, threadId: 12 } },
    ],
    ['GET', '/api/threads?group=crew&filter=open', undefined, { type: 'threads', limit: 30, pending: true, group: 'crew', filter: 'open' }],
    ['GET', '/api/threads?group=%20&filter=', undefined, { type: 'threads', limit: 30, pending: true }],
    ['GET', '/api/inbox', undefined, { type: 'inbox', unreadOnly: true }],
    ['POST', '/api/thread-update', { threadId: 4, name: 'Plan', state: 'resolved', archived: true, stray: 1 }, { type: 'thread-update', threadId: 4, name: 'Plan', state: 'resolved', archived: true }],
    ['POST', '/api/thread-update', { threadId: 4, name: null }, { type: 'thread-update', threadId: 4, name: null }],
    ['POST', '/api/send', { to: ['crew'], body: 'side', newThread: true }, { type: 'send', threadId: null, to: ['crew'], body: 'side', newThread: true }],
    ['GET', '/api/thread?threadId=4', undefined, { type: 'thread', threadId: 4, sinceSeq: null, full: false, deliveries: true }],
    [
      'GET',
      '/api/thread?threadId=4&around=30&radius=10&full=1',
      undefined,
      { type: 'thread', threadId: 4, sinceSeq: null, full: true, deliveries: true, around: 30, radius: 10 },
    ],
    ['GET', '/api/status', undefined, { type: 'status' }],
    [
      'GET',
      '/api/search?q=nas%20model&kinds=decision,pivot&sender=bob&threadId=2&current=1&limit=5',
      undefined,
      { type: 'search', query: 'nas model', kinds: ['decision', 'pivot'], sender: 'bob', threadId: 2, current: true, limit: 5 },
    ],
    ['GET', '/api/search?q=x', undefined, { type: 'search', query: 'x' }],
    [
      'POST',
      '/api/send',
      { to: ['a', 'b'], body: 'hi', threadId: 3, kind: 'decision' },
      { type: 'send', threadId: 3, to: ['a', 'b'], body: 'hi', kind: 'decision' },
    ],
    ['POST', '/api/send', { to: ['a'], body: 'hi' }, { type: 'send', threadId: null, to: ['a'], body: 'hi' }],
    [
      'POST',
      '/api/send',
      { to: ['crew'], body: 'fyi', mode: 'notify', references: ['src/a.ts'], supersedes: 7, stray: 1 },
      { type: 'send', threadId: null, to: ['crew'], body: 'fyi', mode: 'notify', references: ['src/a.ts'], supersedes: 7 },
    ],
    ['POST', '/api/reply', { messageId: 9, body: 'go', kind: 'decision', references: ['m3'] }, { type: 'reply', messageId: 9, body: 'go', kind: 'decision', references: ['m3'] }],
    ['GET', '/api/groups', undefined, { type: 'groups', action: 'list' }],
    ['POST', '/api/groups', { action: 'create', name: 'crew', members: ['a', 'b'] }, { type: 'groups', action: 'create', name: 'crew', members: ['a', 'b'] }],
    ['POST', '/api/groups', { action: 'delete', name: 'crew' }, { type: 'groups', action: 'delete', name: 'crew' }],
    ['POST', '/api/prune', {}, { type: 'prune' }],
    [
      'POST',
      '/api/reply',
      { messageId: 9, body: 'ok', verdict: 'agree' },
      { type: 'reply', messageId: 9, body: 'ok', verdict: 'agree' },
    ],
  ])('%s %s sends the right broker request', async (method, path, payload, expected) => {
    responder = () => ({ marker: 1 });
    const res = await fetch(base + path, {
      method,
      headers: auth,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ marker: 1 });
    expect(fake.request).toHaveBeenCalledTimes(1);
    expect(fake.request.mock.calls[0]?.[0]).toEqual(expected);
  });

  it('marks done by reading first, so mail still queued for the owner is acknowledged too', async () => {
    // 6 is a reply, which the read already acknowledged; 7 is not the owner's.
    responder = (msg) => (msg.type === 'ack' ? { acknowledged: [4, 5] } : { messages: [{ id: 6, isReply: true }, { id: 4, isReply: false }] });
    const res = await fetch(base + '/api/ack', { method: 'POST', headers: auth, body: JSON.stringify({ ids: [4, 5, 6, 7] }) });
    expect(await res.json()).toEqual({ acknowledged: [4, 5, 6] });
    expect(fake.request.mock.calls.map((c) => c[0])).toEqual([{ type: 'read', ids: [4, 5, 6, 7] }, { type: 'ack', ids: [4, 5, 6, 7] }]);
  });

  it.each([['/api/search?q=%20'], ['/api/search']])('an empty search %s answers without asking the broker', async (path) => {
    const res = await fetch(base + path, { headers: auth });
    expect(await res.json()).toEqual({ hits: [] });
    expect(fake.request).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/api/nope', undefined, 404],
    ['GET', '/nope', undefined, 404],
    ['DELETE', '/api/status', undefined, 404],
    ['GET', '/api/thread', undefined, 400],
    ['GET', '/api/thread?threadId=abc', undefined, 400],
    ['GET', '/api/threads?filter=weird', undefined, 400],
    ['POST', '/api/settings', JSON.stringify({ display: '   ' }), 400],
    ['POST', '/api/settings', JSON.stringify({ display: 'x'.repeat(61) }), 400],
    ['POST', '/api/settings', JSON.stringify({ display: 5 }), 400],
    ['POST', '/api/settings', JSON.stringify({ role: 'r'.repeat(61) }), 400],
    ['GET', '/api/threads?beforeAt=1', undefined, 400],
    ['GET', '/api/threads?beforeId=1', undefined, 400],
    ['POST', '/', undefined, 404],
    ['POST', '/api/send', '{not json', 400],
    ['POST', '/api/send', '[]', 400],
    ['POST', '/api/send', JSON.stringify({ to: [], body: 'x' }), 400],
    ['POST', '/api/send', JSON.stringify({ to: ['a'], body: '' }), 400],
    ['POST', '/api/reply', JSON.stringify({ messageId: 1 }), 400],
    ['POST', '/api/groups', JSON.stringify({ action: 'list', name: 'x' }), 400],
    ['POST', '/api/groups', JSON.stringify({ action: 'create' }), 400],
    ['POST', '/api/status', '{}', 404],
    ['POST', '/api/send', JSON.stringify({ to: ['a'], body: 'x'.repeat(70 * 1024) }), 413],
  ])('%s %s with body %#: status %i', async (method, path, body, status) => {
    const res = await fetch(base + path, { method, headers: auth, ...(body === undefined ? {} : { body }) });
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: { code: string } }).error.code).toEqual(expect.any(String));
  });

  it('reads and sets the owner settings through the owner register path', async () => {
    let owner = { handle: 'renn', display: null as string | null, role: null as string | null, isOwner: true };
    responder = (msg) => {
      if (msg.type === 'register') {
        owner = { ...owner, ...(msg.display === undefined ? {} : { display: msg.display as string }), ...(msg.role === undefined ? {} : { role: msg.role as string }) };
        return { handle: 'renn', owner: true };
      }
      return { peers: [{ handle: 'bob', display: null, role: null, isOwner: false }, owner] };
    };
    const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
    const get = async (): Promise<unknown> => (await fetch(base + '/api/settings', { headers: auth })).json();
    expect(await get()).toEqual({ handle: 'renn', display: '', role: '', version });
    const post = await fetch(base + '/api/settings', { method: 'POST', headers: auth, body: JSON.stringify({ display: '  Renn F  ', role: 'lead' }) });
    expect(await post.json()).toEqual({ handle: 'renn', display: 'Renn F', role: 'lead', version });
    expect(fake.request.mock.calls.map((c) => c[0])).toContainEqual({ type: 'register', clientKind: 'cli', owner: true, display: 'Renn F', role: 'lead' });
    await fetch(base + '/api/settings', { method: 'POST', headers: auth, body: JSON.stringify({ role: '' }) });
    expect(owner).toMatchObject({ display: 'Renn F', role: '' });
    expect(await get()).toMatchObject({ role: '' });
    await fetch(base + '/api/settings', { method: 'POST', headers: auth, body: JSON.stringify({ display: 'Only' }) });
    expect(owner).toMatchObject({ display: 'Only', role: '' });
  });

  it('answers settings with a 400 when no owner exists', async () => {
    responder = () => ({ peers: [] });
    const res = await fetch(base + '/api/settings', { headers: auth });
    expect(res.status).toBe(400);
  });

  it('maps a broker MurmurError to 400 with code and message', async () => {
    responder = () => {
      throw new MurmurError('unknown_thread', 'no thread 4');
    };
    const res = await fetch(base + '/api/thread?threadId=4', { headers: auth });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: { code: 'unknown_thread', message: 'no thread 4' } });
  });

  it('maps an unexpected failure to 500 without leaking its text', async () => {
    responder = () => {
      throw new Error('secret path /x');
    };
    const res = await fetch(base + '/api/status', { headers: auth });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
});

describe('dashboard page', () => {
  it.each([
    ['/', 'text/html', '<!doctype html><p>page</p>'],
    ['/app.css', 'text/css', 'p{}'],
    ['/app.js', 'text/javascript', 'void 0;'],
    ['/logo.svg', 'image/svg+xml', '<svg/>'],
  ])('serves %s without auth, with the strict CSP', async (path, type, body) => {
    const res = await fetch(base + path);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain(type);
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.text()).toBe(body);
  });

  // The real page, as shipped: agent text must only ever become text, and nothing loads from elsewhere.
  it('ships a page with no inline script or style, no HTML sinks and no outside URLs', () => {
    const read = (file: string): string => readFileSync(new URL('../dashboard/' + file, import.meta.url), 'utf8');
    const html = read('index.html');
    const js = read('app.js');
    const css = read('app.css');
    expect(html).toMatch(/<script src="\/app\.js"( defer)?><\/script>/);
    expect(html).toContain('<link rel="stylesheet" href="/app.css">');
    expect(html).not.toMatch(/<script>|<script(?![^>]*\bsrc=)[^>]*>|<style|\sstyle=|\son[a-z]+=/i);
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
    expect(js).toContain('createTextNode');
    for (const text of [html, js, css]) {
      expect(text).not.toMatch(/https?:\/\/(?!www\.w3\.org\/)/);
      expect(text).not.toMatch(/[\u2013\u2014]/);
      expect(text).not.toMatch(/store-?stack|gestionale/i);
    }
  });
});

describe('dashboard stream', () => {
  it('backfills from newest minus 200, fans a tailed message out, and advances the cursor', async () => {
    const ids: number[] = [];
    responder = (msg) => {
      if (msg.type === 'threads') {
        return [{ threadId: 3 }];
      }
      if (msg.type === 'thread') {
        return { messages: [{ id: 498 }, { id: 500 }, { id: 499 }] };
      }
      const afterId = msg.afterId as number;
      ids.push(afterId);
      return { messages: afterId === 300 ? [{ id: 301, sender: 'bob', body: 'hello', recipients: ['a'] }] : [] };
    };
    const res = await fetch(base + '/api/stream?t=' + TOKEN);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let seen = '';
    const readUntil = async (needle: string): Promise<void> => {
      while (!seen.includes(needle)) {
        const chunk = await reader.read();
        seen += decoder.decode(chunk.value);
      }
    };
    await readUntil(': ok\n\n');
    await dash.poll();
    await readUntil('"hello"');
    expect(seen).toContain('event: message\ndata: {"id":301,"sender":"bob","body":"hello","recipients":["a"]}\n\n');
    await dash.poll();
    expect(ids).toEqual([300, 301]);
    expect(fake.request).toHaveBeenCalledWith({ type: 'tail', afterId: 301, limit: 200 });
    await reader.cancel();
  });
});

describe('dashboard poller and ping', () => {
  it('starts from id 0 when there are no threads, and skips a poll while one is running', async () => {
    const calls: Array<Record<string, unknown>> = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const solo = await startDashboard(
      {
        request: async (msg: object) => {
          calls.push(msg as Record<string, unknown>);
          if ((msg as { type: string }).type === 'threads') {
            await held;
            return [];
          }
          return { messages: [] };
        },
      },
      { port: 0, assetsDir },
    );
    const first = solo.poll();
    await solo.poll();
    release();
    await first;
    expect(calls).toEqual([{ type: 'threads', limit: 1 }, { type: 'tail', afterId: 0, limit: 200 }]);
    expect(solo.token).toMatch(/^[0-9a-f]{64}$/);
    await solo.close();
  });

  it('writes a ping comment to every open stream on the ping interval', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const pinger = await startDashboard(fake as never, { port: 0, token: TOKEN, pollMs: 50, pingMs: 50, assetsDir });
    try {
      const streamUrl = 'http://127.0.0.1:' + String(pinger.port) + '/api/stream';
      // The first stream authenticates with ?t=, the second with the bearer header.
      const res = await fetch(streamUrl + '?t=' + TOKEN);
      const second = await fetch(streamUrl, { headers: auth });
      expect(second.status).toBe(200);
      const reader = (res.body as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toBe(': ok\n\n');
      // Closing one of two streams keeps the timers; the other still gets pings and the poll timer fires.
      await (second.body as ReadableStream<Uint8Array>).cancel();
      fake.request.mockClear();
      vi.advanceTimersByTime(50);
      expect(fake.request).toHaveBeenCalled();
      expect(decoder.decode((await reader.read()).value)).toBe(': ping\n\n');
      await reader.cancel();
    } finally {
      await pinger.close();
      vi.useRealTimers();
    }
  });

  it('drops the connection when the reply cannot be serialised after headers went out', async () => {
    responder = () => ({ n: 1n });
    await expect(fetch(base + '/api/status', { headers: auth })).rejects.toThrow();
  });
});

describe('murmur dashboard command', () => {
  it.each([[['--port', 'abc']], [['--port', '70000']], [['--port']], [['--open-wide']]])('rejects %j before connecting', async (args) => {
    const err: string[] = [];
    expect(await runCli(['dashboard', ...args], { out: () => undefined, err: (s) => err.push(s) })).toBe(1);
    expect(err.join('')).toContain('murmur dashboard');
  });
});
