import { execFileSync, spawnSync } from 'node:child_process';
import type { AssistantSetup } from '../src/assistant.js';
import { RULES } from '../src/handoff-summary.js';
import { thisMachine } from '../src/machine.js';
import { result } from './fixtures/handoff-page.js';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { Socket } from 'node:net';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Access } from '../src/access.js';
import { proof } from '../src/address.js';
import { NtfyFile } from '../src/ntfy.js';
import { AssistantFile, likelyTokens } from '../src/assistant.js';
import { WorkFile } from '../src/commits.js';
import type { LoginService } from '../src/at-login.js';
import { runCli } from '../src/cli.js';
import { startDashboard } from '../src/dashboard.js';
import { shaOf, typeOf } from '../src/files.js';
import type { Dashboard, DashboardClient, DashboardOptions } from '../src/dashboard.js';
import { MurmurError } from '../src/protocol.js';
import { loopbackPort } from './fixtures/port.js';
import { FACT_ID, ID, SHA, detail, fakeService, listPath, project, signedIn as loggedIn, trail } from './fixtures/entire-service.js';
import { commit, fakeEntire, fakeHosts, fakeTool, git, newRepo, textOf } from './fixtures/tools.js';

// Real HTTP to 127.0.0.1 against a fake broker client. The poll timer
// is set far out of reach; tests drive dash.poll() themselves, so no sleeps.

const TOKEN = 'a'.repeat(64);
const home = mkdtempSync(join(tmpdir(), 'murmur-dash-home-'));
let t = Date.now();
const access = new Access(home, { now: () => t });
// The key of one signed-in browser.
let key = '';
let responder: (msg: Record<string, unknown>) => unknown = () => ({});
const fake: DashboardClient & { request: ReturnType<typeof vi.fn> } = {
  request: vi.fn(async (msg: object) => responder(msg as Record<string, unknown>)),
};
let dash: Dashboard;
let base: string;
const auth = { authorization: '', 'content-type': 'application/json' };
const json = { 'content-type': 'application/json' };
// Stand-in page files, so these tests do not depend on the real page's content.
const assetsPath = mkdtempSync(join(tmpdir(), 'murmur-dash-assets-'));
for (const [file, text] of [['index.html', '<!doctype html><p>page</p>'], ['app.css', 'p{}'], ['app.js', 'void 0;'], ['logo.svg', '<svg/>'], ['extra.js', 'x;'], ['notes.md', '# n'], ['.hidden.js', 'h;'], ['noext', 'n']]) {
  writeFileSync(join(assetsPath, file as string), text as string);
}
mkdirSync(join(assetsPath, 'sub.js'));

// An invented frame and its pages, in a folder.
const PAGE_NAMES = ['overview', 'usage', 'health', 'chat', 'groups', 'group', 'sessions', 'session', 'settings', 'search', 'map', 'entire', 'missing'];
function writeSite(dir: string): void {
  writeFileSync(
    join(dir, 'frame.html'),
    '<!doctype html><!--title--><a href="#threadlist">Skip to threads</a><a href="%ROOT%overview">Overview</a><a href="%ROOT%chat">Chat</a><a href="%ROOT%groups">Groups</a>' +
      '<a href="%ROOT%sessions">Sessions</a><a href="%ROOT%entire" class="r-entire">Entire</a>\n<a href="%ROOT%usage">Usage</a><a href="%ROOT%health">Health</a><a href="%ROOT%settings">Settings</a><a href="%ROOT%map">Map</a><div class="app" id="app">' +
      '<h1><!--heading--></h1><!--main--></div><!--script-->',
  );
  mkdirSync(join(dir, 'pages'), { recursive: true });
  for (const name of PAGE_NAMES) {
    const main = name === 'missing' ? '<main>This page does not exist <a href="%ROOT%chat">Chat</a></main>' : '<main>' + name + '</main>';
    writeFileSync(
      join(dir, 'pages', name + '.html'),
      '<title>' + name + ' - murmur</title>\n' + main + '\n<link rel="modulepreload" href="%ROOT%app.js">\n<script type="module" src="%ROOT%pages/' + name + '.js"></script>\n',
    );
  }
}
writeSite(assetsPath);
writeFileSync(join(assetsPath, 'pages', 'chat.js'), 'chat;');
writeFileSync(join(assetsPath, 'pages', '.hidden.js'), 'h;');
mkdirSync(join(assetsPath, 'pages', 'sub.js'));
const assetsDir = pathToFileURL(assetsPath + '/');

const signedIn = (): string => (access.signIn(access.typedCode().code, 'Browser') as { key: string }).key;
const start = async (client: DashboardClient = fake, o: Partial<DashboardOptions> = {}): Promise<Dashboard> =>
  startDashboard(client, { port: await loopbackPort(), access, busToken: TOKEN, pollMs: 3_600_000, pingMs: 3_600_000, assetsDir, lookup, entire: { env: { PATH: '' }, dirs: [] }, ...o });
let extra = '';
const lookup = async (name: string): Promise<string[]> => (name === 'studio.lan' ? ['127.0.0.1'] : []);

beforeAll(async () => {
  key = signedIn();
  auth.authorization = 'Bearer ' + key;
  dash = await start();
  base = 'http://127.0.0.1:' + String(dash.port);
});
afterAll(async () => {
  await dash.close();
  rmSync(assetsPath, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  fake.request.mockClear();
  responder = () => ({ ok: true });
});

interface Answer {
  status: number;
  // Empty unless the answer is JSON.
  body: Record<string, unknown>;
  text: string;
  headers: IncomingHttpHeaders;
}

const fakeAddress = (s: Socket): void => {
  Object.defineProperty(s, 'remoteAddress', { value: '192.168.1.9' });
};

// One request on a connection of its own. With `remote`, the server sees it as
// coming from another machine; only the address it reads is faked.
function call(
  to: Dashboard,
  method: string,
  path: string,
  o: { body?: unknown; key?: string | null; remote?: boolean; headers?: Record<string, string>; agent?: Agent } = {},
): Promise<Answer> {
  if (o.remote === true) {
    to.server.prependOnceListener('connection', fakeAddress);
  }
  const bearer = o.key === undefined ? key : o.key;
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: to.port,
        method,
        path,
        agent: o.agent ?? false,
        headers: { ...json, ...(bearer === null ? {} : { authorization: 'Bearer ' + bearer }), ...o.headers },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk: Buffer) => {
          text += chunk.toString('utf8');
        });
        res.on('end', () => {
          const isJson = res.headers['content-type']?.startsWith('application/json') === true && text !== '';
          resolve({ status: res.statusCode ?? 0, body: isJson ? (JSON.parse(text) as Record<string, unknown>) : {}, text, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    req.end(o.body === undefined ? undefined : JSON.stringify(o.body));
  });
}

const code = (a: Answer): string => (a.body.error as { code: string }).code;
const idOf = (k: string): string => access.check(k) as string;

// An open event stream. `until` reads on to the text; `ended` resolves once
// the server closes it. With `remote` it comes from another machine.
async function stream(
  to: Dashboard,
  k: string = key,
  remote = false,
): Promise<{ until: (text: string) => Promise<void>; ended: () => Promise<void>; close: () => void; seen: () => string }> {
  if (remote) {
    to.server.prependOnceListener('connection', fakeAddress);
  }
  const req = httpRequest({ host: '127.0.0.1', port: to.port, path: '/api/stream?t=' + k, agent: false });
  const res = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
    req.on('response', resolve);
    req.on('error', reject);
    req.end();
  });
  let seen = '';
  let over = false;
  let wake = (): void => {};
  res.on('data', (chunk: Buffer) => {
    seen += chunk.toString('utf8');
    wake();
  });
  res.on('error', () => {});
  res.on('close', () => {
    over = true;
    wake();
  });
  const wait = async (done: () => boolean): Promise<void> => {
    while (!done()) {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  };
  await wait(() => seen.includes(': ok'));
  return {
    seen: () => seen,
    until: async (text) => {
      await wait(() => seen.includes(text) || over);
      expect(seen).toContain(text);
    },
    ended: () => wait(() => over),
    close: () => req.destroy(),
  };
}

describe('dashboard auth', () => {
  it.each([
    ['GET', '/api/status', undefined],
    ['GET', '/api/status', 'Bearer wrong'],
    ['GET', '/api/status', 'Bearer ' + 'a'.repeat(64)],
    ['GET', '/api/stream?t=nope', undefined],
    ['GET', '/api/access', undefined],
    ['POST', '/api/send', undefined],
    ['POST', '/api/access/code', 'Bearer '],
  ])('%s %s with auth %s is 401 and never reaches the broker', async (method, path, authorization) => {
    const res = await fetch(base + path, { method, headers: { ...json, ...(authorization === undefined ? {} : { authorization }) } });
    expect(res.status).toBe(401);
    expect(fake.request).not.toHaveBeenCalled();
  });

  it('answers to any host name and sets no CORS header', async () => {
    expect((await call(dash, 'GET', '/api/status', { headers: { host: 'studio.lan:7001' } })).status).toBe(200);
    const res = await fetch(base + '/api/status', { headers: auth });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it.each([['/api/send'], ['/api/signin'], ['/api/access']])('a POST to %s that is not JSON is 415', async (path) => {
    for (const type of [undefined, 'text/plain', 'application/jsonp']) {
      const res = await fetch(base + path, {
        method: 'POST',
        headers: { authorization: auth.authorization, ...(type === undefined ? {} : { 'content-type': type }) },
        body: new Uint8Array([123, 125]),
      });
      expect(res.status).toBe(415);
    }
    expect(fake.request).not.toHaveBeenCalled();
  });

  it('signs in, lists the browser, and signs it out with its stream', async () => {
    // A dashboard of its own, because polling moves its cursor.
    const own = await start();
    const { code: typed } = access.typedCode();
    const signed = await call(own, 'POST', '/api/signin', {
      body: { code: typed },
      key: null,
      headers: { 'content-type': 'Application/JSON; charset=utf-8', 'user-agent': 'Mozilla/5.0 (iPhone) Version/18.0 Safari/604' },
    });
    expect(signed.status).toBe(200);
    const mine = signed.body.key as string;
    const view = await call(own, 'GET', '/api/access', { key: mine });
    const you = (view.body.browsers as Array<Record<string, unknown>>).find((b) => b.you === true);
    expect(you).toMatchObject({ name: 'Safari on iPhone', id: idOf(mine) });
    const open = await stream(own, mine);
    const other = await stream(own);
    responder = (msg) => (msg.type === 'tail' ? { messages: [{ id: 1, body: 'after the sign-out' }] } : msg.type === 'threads' ? [] : {});
    expect((await call(own, 'POST', '/api/access/signout', { body: { id: you?.id }, key: mine })).body).toEqual({ ok: true });
    // Only the signed-out browser's stream ends; the other still gets messages.
    await open.ended();
    expect((await call(own, 'GET', '/api/status', { key: mine })).status).toBe(401);
    await own.poll();
    await other.until('after the sign-out');
    other.close();
    await own.close();
  });

  it.each([
    ['a code that is not a string', { code: 5 }, 400, 'bad_request'],
    ['a wrong code', { code: 'AAAA-AAAA' }, 401, 'wrong_code'],
  ])('answers %s', async (_case, body, status, error) => {
    t += 1000;
    const res = await call(dash, 'POST', '/api/signin', { body, key: null });
    expect([res.status, code(res)]).toEqual([status, error]);
  });

  it('answers 429 to a flood of wrong codes', async () => {
    t += 1000;
    for (let i = 0; i < 10; i += 1) {
      access.signIn('AAAA-AAAA', 'x');
    }
    const res = await call(dash, 'POST', '/api/signin', { body: { code: 'AAAA-AAAA' }, key: null });
    expect([res.status, code(res)]).toEqual([429, 'too_many_tries']);
    t += 1000;
  });

  it('proves who it is to the bus token only', async () => {
    const nonce = 'ab'.repeat(16);
    const res = await call(dash, 'GET', '/api/who?n=' + nonce, { key: null });
    const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
    expect(res.body).toEqual({ murmur: version, proof: proof(TOKEN, nonce, '127.0.0.1', dash.port) });
    for (const query of ['', '?n=', '?n=ab', '?n=' + 'x'.repeat(32), '?n=' + 'a'.repeat(129)]) {
      expect((await call(dash, 'GET', '/api/who' + query, { key: null })).status).toBe(400);
    }
  });
});

describe('dashboard sharing', () => {
  // A connection as the server is handed one, before anything is read.
  function incoming(remoteAddress: string | undefined, localAddress: string | undefined): Socket {
    const socket = new Socket();
    Object.defineProperties(socket, { remoteAddress: { value: remoteAddress }, localAddress: { value: localAddress } });
    dash.server.emit('connection', socket);
    return socket;
  }

  it('drops another machine before reading, unless sharing is on', async () => {
    const dropped = incoming('192.168.1.9', '192.168.1.5');
    expect(dropped.destroyed).toBe(true);
    expect(dropped.listenerCount('data')).toBe(0);
    // A socket that closed before its address was read counts as another machine.
    expect(incoming(undefined, undefined).destroyed).toBe(true);
    expect((await call(dash, 'POST', '/api/access', { body: { sharing: true } })).body).toMatchObject({ sharing: true });
    const kept = incoming('192.168.1.9', '192.168.1.5');
    const gone = incoming('192.168.1.9', '192.168.1.5');
    const own = incoming('192.168.1.5', '192.168.1.5');
    expect(kept.destroyed).toBe(false);
    const closed = new Promise((resolve) => gone.once('close', resolve));
    gone.destroy();
    await closed;
    await call(dash, 'POST', '/api/access', { body: { sharing: false } });
    expect(kept.destroyed).toBe(true);
    expect(own.destroyed).toBe(false);
    own.destroy();
    expect(incoming('192.168.1.9', '192.168.1.5').destroyed).toBe(true);
  });

  it('keeps sharing off when the key file cannot be read', () => {
    const settings = vi.spyOn(access, 'settings').mockImplementation(() => {
      throw new Error('unreadable');
    });
    expect(incoming('192.168.1.9', '192.168.1.5').destroyed).toBe(true);
    settings.mockRestore();
  });

  it('cuts other machines once another process turns sharing off', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    access.set({ sharing: true });
    const pinger = await start(fake, { pingMs: 50 });
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      expect((await call(pinger, 'GET', '/api/status', { remote: true, agent })).status).toBe(200);
      const theirs = await stream(pinger, key, true);
      const ours = await stream(pinger);
      vi.advanceTimersByTime(50);
      await theirs.until(': ping');
      access.set({ sharing: false });
      // A request on a connection that was already there is refused.
      fake.request.mockClear();
      await expect(call(pinger, 'POST', '/api/send', { agent, body: { to: ['a'], body: 'hi' } })).rejects.toThrow();
      expect(fake.request).not.toHaveBeenCalled();
      await theirs.ended();
      access.set({ sharing: true });
      const again = await stream(pinger, key, true);
      access.set({ sharing: false });
      vi.advanceTimersByTime(50);
      await again.ended();
      await ours.until(': ping');
      ours.close();
    } finally {
      access.set({ sharing: false });
      agent.destroy();
      await pinger.close();
      vi.useRealTimers();
    }
  });

  it('cuts other machines before the next messages go out', async () => {
    responder = (msg) => (msg.type === 'tail' ? { messages: [{ id: 1, body: 'private now' }] } : msg.type === 'threads' ? [] : {});
    access.set({ sharing: true });
    const d = await start();
    const theirs = await stream(d, key, true);
    const ours = await stream(d);
    access.set({ sharing: false });
    await d.poll();
    await theirs.ended();
    expect(theirs.seen()).not.toContain('private now');
    await ours.until('private now');
    // With no other machine connected, a poll does not read the file.
    const settings = vi.spyOn(access, 'settings');
    await d.poll();
    expect(settings).not.toHaveBeenCalled();
    settings.mockRestore();
    ours.close();
    await d.close();
  });

  const lan = Object.values(networkInterfaces())
    .flat()
    .find((i) => i?.family === 'IPv4' && !i.internal)?.address;

  it.skipIf(lan === undefined)("works on the computer's own network address with sharing off", async () => {
    const res = await fetch('http://' + (lan as string) + ':' + String(dash.port) + '/api/status', { headers: auth });
    expect(res.status).toBe(200);
  });

  it.each([
    ['GET', '/api/access', undefined, 200],
    ['POST', '/api/access', { sharing: false }, 403],
    ['POST', '/api/access/code', {}, 403],
    ['POST', '/api/access/signout', 'own', 200],
    ['POST', '/api/access/signout', 'other', 403],
  ])('from another machine %s %s with %j is %i', async (method, path, body, status) => {
    access.set({ sharing: true });
    const mine = signedIn();
    const sent = body === 'own' ? { id: idOf(mine) } : body === 'other' ? { id: idOf(key) } : body;
    const res = await call(dash, method, path, { key: mine, remote: true, ...(sent === undefined ? {} : { body: sent }) });
    expect(res.status).toBe(status);
    if (status === 403) {
      expect(code(res)).toBe('only_here');
    } else if (path === '/api/access') {
      expect(res.body.here).toBe(false);
    }
    access.set({ sharing: false });
  });
});

describe('dashboard access', () => {
  it('shows the address, the browsers and a new code', async () => {
    access.set({ host: 'studio.lan', sharing: false });
    const view = await call(dash, 'GET', '/api/access');
    expect(view.body).toMatchObject({
      address: 'http://studio.lan:' + String(dash.port),
      host: 'studio.lan',
      custom: true,
      sharing: false,
      atLogin: null,
      here: true,
    });
    const made = await call(dash, 'POST', '/api/access/code', { body: {} });
    expect(made.body.code).toMatch(/^.{4}-.{4}$/);
    expect(access.signIn(made.body.code as string, 'x')).toHaveProperty('key');
  });

  it('takes a new name only if it leads here', async () => {
    for (const host of ['other.lan', 'a b', 5]) {
      const res = await call(dash, 'POST', '/api/access', { body: { host, sharing: true } });
      expect(res.status).toBe(400);
      expect((res.body.error as { message: string }).message).toBe(String(host) + ' does not lead to this computer');
    }
    expect(access.settings().sharing).toBe(false);
    expect((await call(dash, 'POST', '/api/access', { body: { host: 'Studio.LAN' } })).body).toMatchObject({ host: 'studio.lan', custom: true });
    expect((await call(dash, 'POST', '/api/access', { body: { host: null } })).body).toMatchObject({ host: 'localhost', custom: false });
  });

  it.each([[{ sharing: 'yes' }], [{ atLogin: 1 }], [{ atLogin: true }]])('refuses %j without a login service', async (body) => {
    expect((await call(dash, 'POST', '/api/access', { body })).status).toBe(400);
  });

  it('turns the login service on and off', async () => {
    let on = false;
    const login: LoginService = {
      path: '/nowhere',
      on: () => on,
      set: (v) => {
        on = v;
      },
    };
    const withLogin = await start(fake, { login });
    for (const atLogin of [true, false]) {
      expect((await call(withLogin, 'POST', '/api/access', { body: { atLogin } })).body.atLogin).toBe(atLogin);
      expect(on).toBe(atLogin);
    }
    await withLogin.close();
  });

  it.each([
    ['POST', '/api/access/signout', { id: 'nope' }, 404],
    ['POST', '/api/access/signout', {}, 400],
    ['POST', '/api/access/nope', {}, 404],
    ['DELETE', '/api/access', undefined, 404],
  ])('%s %s with %j is %i', async (method, path, body, status) => {
    expect((await call(dash, method, path, body === undefined ? {} : { body })).status).toBe(status);
  });

  it('outlives a forwarding page it cannot remove', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const stuck = (): never => {
      throw new Error('EPERM');
    };
    const sweep = vi.spyOn(access, 'sweep').mockImplementation(stuck);
    const remove = vi.spyOn(access, 'removePage').mockImplementation(stuck);
    const d = await start();
    vi.advanceTimersByTime(1000);
    expect(sweep).toHaveBeenCalledTimes(2);
    await d.close();
    vi.useRealTimers();
    sweep.mockRestore();
    remove.mockRestore();
  });

  it('reports the port it got when started with port 0', async () => {
    const d = await start(fake, { port: 0 });
    expect(d.port).toBeGreaterThan(0);
    await d.close();
  });

  it('takes the forwarding page with it when it closes', async () => {
    const d = await start();
    const page = access.forwardPage('http://localhost:1');
    await d.close();
    expect(existsSync(page)).toBe(false);
  });

  it.each([
    ['GET', '/api/status'],
    ['GET', '/api/access'],
    ['POST', '/api/signin'],
  ])('%s %s with a damaged key file is a 500 that does not name it', async (method, path) => {
    const damaged = mkdtempSync(join(tmpdir(), 'murmur-dash-damaged-'));
    const d = await start(fake, { access: new Access(damaged) });
    writeFileSync(join(damaged, 'dashboard.json'), '[]');
    const res = await call(d, method, path, method === 'POST' ? { body: { code: 'AAAA-AAAA' }, key: null } : {});
    expect([res.status, res.body]).toEqual([500, { error: { code: 'internal', message: 'internal error' } }]);
    await d.close();
    rmSync(damaged, { recursive: true, force: true });
  });

  it('sweeps the forwarding page every second', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const sweep = vi.spyOn(access, 'sweep');
    const swept = await start();
    expect(sweep).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(sweep).toHaveBeenCalledTimes(2);
    await swept.close();
    vi.useRealTimers();
    sweep.mockRestore();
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
    ['GET', '/api/threads?participant=bob&kinds=decision,pivot&text=%20retry%20', undefined, { type: 'threads', limit: 30, pending: true, participant: 'bob', kinds: ['decision', 'pivot'], text: 'retry' }],
    ['GET', '/api/threads?text=retr&words=%20retr*', undefined, { type: 'threads', limit: 30, pending: true, text: 'retr', words: 'retr*' }],
    ['GET', '/api/thread?threadId=4&mentions=1', undefined, { type: 'thread', threadId: 4, sinceSeq: null, full: false, deliveries: true, mentions: true }],
    ['GET', '/api/thread?threadId=4&since=-1&full=1', undefined, { type: 'thread', threadId: 4, sinceSeq: -1, full: true, deliveries: true }],
    ['GET', '/api/search?kinds=decision', undefined, { type: 'search', query: '', kinds: ['decision'] }],
    ['GET', '/api/inbox', undefined, { type: 'inbox', unreadOnly: true }],
    ['GET', '/api/pins', undefined, { type: 'pin' }],
    ['POST', '/api/groups', { action: 'about', name: 'crew', description: 'ship', note: null }, { type: 'groups', action: 'about', name: 'crew', description: 'ship', note: null }],
    ['POST', '/api/pin', { threadId: 4, on: true, stray: 1 }, { type: 'pin', threadId: 4, on: true }],
    ['POST', '/api/pin', { messageId: 9, on: false }, { type: 'pin', messageId: 9, on: false }],
    ['POST', '/api/thread-update', { threadId: 4, name: 'Plan', state: 'resolved', archived: true, stray: 1 }, { type: 'thread-update', threadId: 4, name: 'Plan', state: 'resolved', archived: true }],
    ['POST', '/api/thread-update', { threadId: 4, name: null }, { type: 'thread-update', threadId: 4, name: null }],
    ['POST', '/api/thread-update', { threadId: 4, group: null }, { type: 'thread-update', threadId: 4, group: null }],
    ['POST', '/api/thread-update', { threadId: 4, left: true, handle: 'bob' }, { type: 'thread-update', threadId: 4, left: true, handle: 'bob' }],
    ['GET', '/api/threads?group=crew&filter=waiting', undefined, { type: 'threads', limit: 30, pending: true, group: 'crew', filter: 'waiting' }],
    ['POST', '/api/send', { to: [], body: '@crew hi' }, { type: 'send', threadId: null, to: [], body: '@crew hi' }],
    ['POST', '/api/reply', { messageId: 9, body: '@bob hi', to: [] }, { type: 'reply', messageId: 9, body: '@bob hi', to: [] }],
    ['POST', '/api/send', { to: ['crew'], body: 'side', topic: 'limits' }, { type: 'send', threadId: null, to: ['crew'], body: 'side', topic: 'limits' }],
    ['POST', '/api/send', { to: ['crew'], body: 'side', newThread: true }, { type: 'send', threadId: null, to: ['crew'], body: 'side', newThread: true }],
    ['GET', '/api/thread?threadId=4', undefined, { type: 'thread', threadId: 4, sinceSeq: null, full: false, deliveries: true }],
    [
      'GET',
      '/api/thread?threadId=4&around=30&radius=10&full=1',
      undefined,
      { type: 'thread', threadId: 4, sinceSeq: null, full: true, deliveries: true, around: 30, radius: 10 },
    ],
    ['GET', '/api/thread?threadId=4&roots=1&before=30', undefined, { type: 'thread', threadId: 4, sinceSeq: null, full: false, deliveries: true, roots: true, before: 30 }],
    ['GET', '/api/thread?threadId=4&root=9', undefined, { type: 'thread', threadId: 4, sinceSeq: null, full: false, deliveries: true, root: 9 }],
    ['POST', '/api/thread-update', { threadId: 4, purpose: 'p', note: null }, { type: 'thread-update', threadId: 4, purpose: 'p', note: null }],
    ['GET', '/api/map?tree=1', undefined, { type: 'map', sinceMs: 0, tree: true }],
    ['GET', '/api/thread?messageId=9', undefined, { type: 'thread', threadId: null, sinceSeq: null, full: false, deliveries: true, messageId: 9, replyTo: true }],
    ['GET', '/api/status', undefined, { type: 'status', detail: true }],
    [
      'GET',
      '/api/search?q=nas%20model&kinds=decision,pivot&sender=bob&threadId=2&current=1&limit=5',
      undefined,
      { type: 'search', query: 'nas model', kinds: ['decision', 'pivot'], sender: 'bob', threadId: 2, current: true, limit: 5 },
    ],
    ['GET', '/api/search?q=x', undefined, { type: 'search', query: 'x' }],
    ['GET', '/api/search?q=x&offset=20&sort=new', undefined, { type: 'search', query: 'x', offset: 20, sort: 'new' }],
    ['GET', '/api/search?sender=bob&offset=0', undefined, { type: 'search', query: '', sender: 'bob', offset: 0 }],
    ['GET', '/api/search?threadId=2&offset=0', undefined, { type: 'search', query: '', threadId: 2, offset: 0 }],
    ['GET', '/api/search?group=crew&offset=0', undefined, { type: 'search', query: '', group: 'crew', offset: 0 }],
    ['GET', '/api/search?since=0&offset=0', undefined, { type: 'search', query: '', sinceMs: 0, offset: 0 }],
    ['GET', '/api/map', undefined, { type: 'map', sinceMs: 0 }],
    ['GET', '/api/map?since=17&session=bob&group=crew', undefined, { type: 'map', sinceMs: 17, handle: 'bob', group: 'crew' }],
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
    ['GET', '/api/groups', undefined, { type: 'groups', action: 'list', detail: true }],
    ['POST', '/api/groups', { action: 'rename', name: 'crew', to: 'builders' }, { type: 'groups', action: 'rename', name: 'crew', to: 'builders' }],
    ['POST', '/api/groups', { action: 'conversation', name: 'crew', threadId: null }, { type: 'groups', action: 'conversation', name: 'crew', threadId: null }],
    ['POST', '/api/groups', { action: 'starters', name: 'crew', starters: 'owner' }, { type: 'groups', action: 'starters', name: 'crew', starters: 'owner' }],
    ['GET', '/api/inbox?handle=bob', undefined, { type: 'inbox', unreadOnly: true, handle: 'bob' }],
    ['GET', '/api/search?kinds=decision&group=crew&since=1700', undefined, { type: 'search', query: '', kinds: ['decision'], group: 'crew', sinceMs: 1700 }],
    ['POST', '/api/peer', { action: 'rename', handle: 'a', to: 'b', stray: 1 }, { type: 'peer', action: 'rename', handle: 'a', to: 'b' }],
    ['POST', '/api/peer', { action: 'merge', handle: 'a', into: 'b' }, { type: 'peer', action: 'merge', handle: 'a', into: 'b' }],
    ['POST', '/api/peer', { action: 'role', handle: 'a', role: '' }, { type: 'peer', action: 'role', handle: 'a', role: '' }],
    ['POST', '/api/peer', { action: 'clear', handles: ['a'] }, { type: 'peer', action: 'clear', handles: ['a'] }],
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

  it.each([['/api/search?q=%20'], ['/api/search'], ['/api/search?offset=0&current=1'], ['/api/search?sender=bob']])('an empty search %s answers without asking the broker', async (path) => {
    const res = await fetch(base + path, { headers: auth });
    expect(await res.json()).toEqual({ hits: [] });
    expect(fake.request).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/api/nope', undefined, 404],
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
    ['POST', '/api/send', JSON.stringify({ to: 'a', body: 'x' }), 400],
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
    expect(fake.request.mock.calls.map((c) => c[0])).toContainEqual({ type: 'register', clientKind: 'cli', owner: true, dashboard: true, display: 'Renn F', role: 'lead' });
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

  // A send the broker may have stored (it dropped before answering) must not read as one it never got.
  it.each(['broker_down', 'broker_closed'] as const)('answers a send that meets %s with 503 and that code', async (which) => {
    responder = () => {
      throw new MurmurError(which, 'no broker');
    };
    const res = await call(dash, 'POST', '/api/send', { body: { to: ['alice'], body: 'hi' } });
    expect([res.status, code(res)]).toEqual([503, which]);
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

// What these routes say, without the headers and the text call also hands back.
const said = async (path: string): Promise<Pick<Answer, 'status' | 'body'>> => {
  const { status, body } = await call(dash, 'GET', path);
  return { status, body };
};

describe('dashboard health', () => {
  const read = async (): Promise<Pick<Answer, 'status' | 'body'>> => said('/api/health');
  const ours = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

  it.each<[string, () => unknown, Record<string, unknown>]>([
    ['the broker\'s answer and our version', () => ({ version: '9.9.9', now: 5 }), { version: '9.9.9', now: 5, dashboard: ours }],
    ['no version for a broker that does not know health', () => {
      throw new MurmurError('bad_request', 'unknown message type: health');
    }, { version: null, dashboard: ours }],
  ])('says %s', async (_name, broker, body) => {
    responder = broker;
    expect(await read()).toEqual({ status: 200, body });
    expect(fake.request).toHaveBeenCalledWith({ type: 'health' });
  });

  it('passes every other refusal on', async () => {
    responder = () => {
      throw new MurmurError('bad_request', 'only the owner reads health');
    };
    expect((await read()).status).toBe(400);
  });
});

describe('dashboard usage', () => {
  const read = async (query = ''): Promise<Pick<Answer, 'status' | 'body'>> => said('/api/usage' + query);
  const LIST = { since: null, days: [] };

  it.each<[string, Record<string, unknown>]>([
    ['', { type: 'usage', list: true, days: 7 }],
    ['?days=14&group=', { type: 'usage', list: true, days: 14 }],
    ['?days=0&group=crew', { type: 'usage', list: true, days: 0, group: 'crew' }],
  ])('passes days and group of "%s"', async (query, request) => {
    responder = () => LIST;
    expect(await read(query)).toEqual({ status: 200, body: LIST });
    expect(fake.request).toHaveBeenCalledWith(request);
  });

  it.each(['?days=1', '?days=30', '?days=x'])('refuses %s', async (query) => {
    expect((await read(query)).status).toBe(400);
    expect(fake.request).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'usage' }));
  });

  it.each<[string, () => unknown]>([
    ['one that does not know usage', () => {
      throw new MurmurError('bad_request', 'unknown message type: usage');
    }],
    ['one that answers as to a session', () => ({ record: null })],
  ])('says no days for an older broker: %s', async (_name, broker) => {
    responder = broker;
    expect(await read()).toEqual({ status: 200, body: { days: null } });
  });

  it.each<[string, () => unknown, unknown]>([
    ['the rows of a broker that knows of', () => ({ of: 'asked', total: 0, rows: [] }), { of: 'asked', total: 0, rows: [] }],
    ['no rows where an older broker answers the whole list', () => LIST, { rows: null }],
    ['no rows where a broker does not know usage', () => {
      throw new MurmurError('bad_request', 'unknown message type: usage');
    }, { rows: null }],
  ])('passes of on and answers %s', async (_name, broker, body) => {
    responder = broker;
    expect(await read('?of=asked')).toEqual({ status: 200, body });
    expect(fake.request).toHaveBeenCalledWith({ type: 'usage', list: true, days: 7, of: 'asked' });
  });

  it('passes every other refusal on', async () => {
    responder = () => {
      throw new MurmurError('bad_request', 'only the owner reads usage');
    };
    expect((await read()).status).toBe(400);
  });
});

describe('an older broker behind the search, map and usage pages', () => {
  const refuse = (message: string) => (): never => {
    throw new MurmurError('bad_request', message);
  };

  it.each<[string, string, () => unknown, unknown]>([
    ['one that does not know map', '/api/map', refuse('unknown message type: map'), { pairs: null }],
    ['one that wants words with a filter', '/api/search?sender=bob&offset=0', refuse('query must contain a search term'), { hits: [] }],
    ['one that ignores the day', '/api/usage?day=2026-12-20', () => ({ days: [] }), { days: null }],
    ['one that ignores the session', '/api/usage?session=bob', () => ({ days: [] }), { days: null }],
  ])('is told apart: %s', async (_n, path, broker, body) => {
    responder = broker;
    expect(await said(path)).toEqual({ status: 200, body });
  });

  it('passes the day and the session of usage on', async () => {
    const answer = { days: [], day: '2026-12-20', handle: 'bob' };
    responder = () => answer;
    expect(await said('/api/usage?day=2026-12-20&session=bob')).toEqual({ status: 200, body: answer });
    expect(fake.request).toHaveBeenCalledWith({ type: 'usage', list: true, days: 7, day: '2026-12-20', handle: 'bob' });
  });

  it.each(['/api/map', '/api/search?q=%28&offset=0'])('passes every other refusal of %s on', async (path) => {
    responder = refuse('only the owner reads the map');
    expect((await said(path)).status).toBe(400);
  });
});

describe('dashboard page', () => {
  it.each([
    ['/', 'text/html', '<!doctype html><p>page</p>'],
    ['/app.css', 'text/css', 'p{}'],
    ['/app.js', 'text/javascript', 'void 0;'],
    ['/logo.svg', 'image/svg+xml', '<svg/>'],
    ['/extra.js', 'text/javascript', 'x;'],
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

  it.each([
    ['/overview', 'overview', 'overview'],
    ['/usage', 'usage', 'usage'],
    ['/search', 'search', ''],
    ['/map', 'map', 'map'],
    ['/map/studio-2', 'map', 'map'],
    ['/map/@crew', 'map', 'map'],
    ['/map/t12', 'map', 'map'],
    ['/health', 'health', 'health'],
    ['/chat', 'chat', 'chat'],
    ['/chat/t214', 'chat', 'chat'],
    ['/chat/t214/m6574', 'chat', 'chat'],
    ['/chat/t214/c6574', 'chat', 'chat'],
    ['/groups', 'groups', 'groups'],
    ['/group/alpha', 'group', 'groups'],
    ['/group/%40alpha/members', 'group', 'groups'],
    ['/group/alpha/threads', 'group', 'groups'],
    ['/sessions', 'sessions', 'sessions'],
    ['/sessions/archived', 'sessions', 'sessions'],
    ['/session/studio-2', 'session', 'sessions'],
    ['/session/studio/rename', 'session', 'sessions'],
    ['/settings?x=1', 'settings', 'settings'],
    ['/chat/', 'chat', 'chat'],
    ['/chat/t214/', 'chat', 'chat'],
    ['/groups/', 'groups', 'groups'],
    ['/group/alpha/', 'group', 'groups'],
    ['/group/alpha/members/', 'group', 'groups'],
    ['/sessions/', 'sessions', 'sessions'],
    ['/session/studio/', 'session', 'sessions'],
    ['/settings/', 'settings', 'settings'],
  ])('answers %s with the page %s', async (path, page, rail) => {
    const { status, text } = await call(dash, 'GET', path, { key: null });
    expect(status).toBe(200);
    expect(text).toContain('<title>' + page + ' - murmur</title>');
    expect(text).toContain('<h1>' + page + '</h1><main>' + page + '</main>');
    expect(text).toContain('<link rel="modulepreload" href="/app.js">\n<script type="module" src="/pages/' + page + '.js"></script>');
    // Search has no entry in the rail.
    expect(text.match(/\S+" aria-current="page"/g)).toEqual(rail === '' ? null : ['href="/' + rail + '" aria-current="page"']);
    expect(text).toContain(page === 'chat' ? 'href="#threadlist">Skip to threads' : 'href="#page-' + page + '">Skip to content');
    expect(text).not.toContain('%ROOT%');
  });

  it.each([
    '/group/%zz',
    '/session/%',
    '/group/..%2Falpha',
    '/pages/..%2F..%2Fpackage.json',
    '/../package.json',
    '/group/a%2Fb',
    '/session/a%2Fb',
    '/group/Alpha',
    '/session/a',
    '/group/alpha/nope',
    '/session/alpha/nope',
    '/groups/alpha',
    '/chat//',
    '/nope/',
    '/group/alpha/nope/',
    '/app.css/',
    '/chat/214',
    '/chat/m5',
    '/map/a/b',
    '/search/x',
    '/.hidden.js',
    '/pages/.hidden.js',
    '/pages/',
    '/sub.js',
    '/pages/sub.js',
    '/frame.html',
    '/pages/chat.html',
    '/notes.md',
    '/noext',
  ])('does not serve %s', async (path) => {
    expect((await call(dash, 'GET', path, { key: null })).status).toBe(404);
  });

  it.each(['/app.css', '/pages/chat.js', '/chat'])('lets the browser keep %s until it changes', async (path) => {
    const first = await call(dash, 'GET', path, { key: null });
    const tag = first.headers.etag as string;
    expect(tag).toMatch(/^"[\w-]+"$/);
    expect(first.headers['cache-control']).toBe('no-cache');
    for (const known of [tag, 'W/' + tag, '"other", ' + tag]) {
      const again = await call(dash, 'GET', path, { key: null, headers: { 'if-none-match': known } });
      expect([again.status, again.text, again.headers.etag]).toEqual([304, '', tag]);
    }
    expect((await call(dash, 'GET', path, { key: null, headers: { 'if-none-match': '"other"' } })).text).toBe(first.text);
    const head = await call(dash, 'HEAD', path, { key: null });
    expect([head.status, head.text, head.headers.etag]).toEqual([200, '', tag]);
  });

  it.each([
    ['/nope', 'text/html; charset=utf-8', 'This page does not exist <a href="/chat">Chat</a>'],
    ['/api/nope', 'application/json; charset=utf-8', '"code":"not_found"'],
  ])('answers the unknown address %s with 404 as %s', async (path, type, text) => {
    const res = await call(dash, 'GET', path);
    expect([res.status, res.headers['content-type']]).toEqual([404, type]);
    expect(res.text).toContain(text);
    expect(res.text).not.toContain('aria-current');
  });

  it.each(['/chat', '/group/alpha', '/nope'])('gives %s the headers of /', async (path) => {
    const headers = async (p: string): Promise<IncomingHttpHeaders> => {
      const { etag, date, 'content-length': length, ...rest } = (await call(dash, 'GET', p, { key: null })).headers;
      return rest;
    };
    expect(await headers(path)).toEqual(await headers('/'));
  });

  // Each row: the file, what goes from it (all of it: null), and its new text.
  it.each([
    ['frame.html', null, ''],
    ['pages/group.html', null, ''],
    ['pages/session.html', /<main>.*<\/main>/, ''],
    ['frame.html', '<!--heading-->', ''],
    ['frame.html', 'href="%ROOT%sessions"', 'href="%ROOT%elsewhere"'],
    ['frame.html', 'Skip to threads', 'Skip'],
  ])('does not start when %s lacks a piece (%#)', async (file, from, to) => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-dash-site-'));
    writeSite(dir);
    const path = join(dir, file);
    if (from === null) {
      rmSync(path);
    } else {
      const text = readFileSync(path, 'utf8');
      expect(text.replace(from, to)).not.toBe(text);
      writeFileSync(path, text.replace(from, to));
    }
    await expect(start(fake, { assetsDir: pathToFileURL(dir + '/') })).rejects.toThrow(file);
    rmSync(dir, { recursive: true, force: true });
  });

  // The real frame and pages, as shipped.
  it('builds every real page with one heading, one main, a title and no hash address', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'murmur-dash-bin-'));
    fakeTool(bin, 'entire', '');
    const own = await start(fake, { assetsDir: new URL('../dashboard/', import.meta.url), entire: { env: { PATH: bin }, dirs: [] } });
    for (const [path, rail] of [
      ['/overview', 'overview'],
      ['/usage', 'usage'],
      ['/health', 'health'],
      ['/chat', 'chat'],
      ['/groups', 'groups'],
      ['/group/alpha', 'groups'],
      ['/group/alpha/members/', 'groups'],
      ['/sessions', 'sessions'],
      ['/session/studio', 'sessions'],
      ['/settings', 'settings'],
      ['/entire', 'entire'],
      ['/entire/review/ada/harbor/7', 'entire'],
      ['/entire/memories', 'entire'],
      ['/entire/agents', 'entire'],
      ['/nope', null],
    ] as const) {
      const { text } = await call(own, 'GET', path);
      expect(text.match(/aria-current="page"/g)?.length ?? 0, path).toBe(rail === null ? 0 : 1);
      if (rail !== null) {
        expect(text, path).toContain('href="/' + rail + '" aria-current="page" class="r-' + rail + '"');
      }
      // Chat has the same frame and top bar as the others.
      expect(text, path).toMatch(/<header class="top">[\s\S]*id="conn"[\s\S]*id="theme-btn"[\s\S]*<\/header>/);
      const target = /id="skip" href="#([^"]+)"/.exec(text)?.[1];
      expect(text, path).toContain(' id="' + String(target) + '"');
      // The sign-in screen is hidden until it is all there is to use.
      const page = text.replace(/<main class="signin"[^>]* hidden>[\s\S]*?<\/main>/, '');
      expect(page).not.toBe(text);
      expect(page.match(/<h1[\s>]/g), path).toHaveLength(1);
      expect(page.match(/<main[\s>]/g), path).toHaveLength(1);
      expect(text, path).toMatch(/<title>[^<]+ - murmur<\/title>/);
      expect(text, path).not.toMatch(/#\/|%ROOT%|<!--/);
      expect(text, path).toContain('data-root="/"');
      expect(text.match(/(?:src|href)="(?![/#])[^"]*"/g), path).toBeNull();
    }
    await own.close();
  });

  it('gives any signed-in browser the time of the last visit, without the broker', async () => {
    expect((await call(dash, 'POST', '/api/visit', { body: {}, remote: false })).body).toEqual({ since: null });
    const last = t;
    t += 11 * 60_000;
    expect((await call(dash, 'POST', '/api/visit', { body: {} })).body).toEqual({ since: last });
    expect((await call(dash, 'POST', '/api/visit', { body: {}, key: null })).status).toBe(401);
    expect(fake.request).not.toHaveBeenCalled();
  });

  // The real page, as shipped: agent text must only ever become text, and nothing loads from elsewhere.
  it('ships a page with no inline script or style, no HTML sinks and no outside URLs', () => {
    const dir = new URL('../dashboard/', import.meta.url);
    const names = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(?:html|js|css|svg)$/.test(f));
    const files = new Map(names.map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]));
    const markup = [...files].filter(([f]) => f.endsWith('.html')).map(([, text]) => text).join('\n');
    const html = files.get('index.html') as string;
    const js = [...files].filter(([f]) => f.endsWith('.js')).map(([, text]) => text).join('\n');
    // theme.js alone blocks, so the first paint has the theme; everything else loads as modules.
    expect(html.match(/<script[^>]*>/gi)).toEqual(['<script src="theme.js">', '<script type="module" src="forward.js">']);
    expect(html.indexOf('theme.js')).toBeLessThan(html.indexOf('<link rel="stylesheet" href="app.css">'));
    expect(html).toContain('<link rel="stylesheet" href="app.css">');
    expect(markup).not.toMatch(/<script>|<script(?![^>]*\bsrc=)[^>]*>|<style|\sstyle=|\son[a-z]+=/i);
    expect(js).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
    expect(js).toContain('createTextNode');
    // The only addresses the page may build: the link to a commit, and those of a review on GitHub and Entire, each in its file, once.
    const links: Record<string, string[]> = { 'commits.js': ["'https://github.com/' + d.repo"], 'entire-reviews.js': ["'https://entire.com/'", "'https://github.com/'"] };
    for (const [file, built] of Object.entries(links)) for (const link of built) expect((files.get(file) as string).split(link), link).toHaveLength(2);
    for (const [name, text] of files) {
      expect((links[name] ?? []).reduce((rest, link) => rest.replace(link, ''), text), name).not.toMatch(/https?:\/\/(?!www\.w3\.org\/)/);
      expect(text).not.toMatch(/[\u2013\u2014]/);
      expect(text).not.toMatch(/store-?stack|gestionale/i);
      // the page works under a folder too: only the API is asked for from the root
      expect(text).not.toMatch(/(?:(?:src|href)="|url\(['"]?)\/|['"`]\/(?!api\/)[\w-]+\.(?:svg|css|js|png|json|html)\b/);
      expect(text).not.toMatch(/location\.origin \+ '\//);
    }
  });
});

describe('dashboard stream', () => {
  it('sends what changed as an event of its own, from the number it got first', async () => {
    const calls: Array<Record<string, unknown>> = [];
    let change = 5;
    const solo = await start({
      request: async (msg: object) => {
        const m = msg as Record<string, unknown>;
        if (m.type !== 'tail') {
          return [];
        }
        calls.push(m);
        return m.changedAfter === 5 ? { messages: [], change: (change = 6), changed: [{ id: 3, body: 'new words' }] } : { messages: [], change };
      },
    });
    const stream = await fetch('http://127.0.0.1:' + String(solo.port) + '/api/stream?t=' + key);
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
    let seen = '';
    const readUntil = async (needle: string): Promise<void> => {
      while (!seen.includes(needle)) {
        seen += new TextDecoder().decode((await reader.read()).value);
      }
    };
    await readUntil(': ok');
    await solo.poll();
    await solo.poll();
    await solo.poll();
    await readUntil('new words');
    expect(seen).toContain('event: change\ndata: {"id":3,"body":"new words"}\n\n');
    expect(calls.map((c) => c.changedAfter)).toEqual([undefined, 5, 6]);
    await reader.cancel();
    await solo.close();
  });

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
    const res = await fetch(base + '/api/stream?t=' + key);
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
    const solo = await start(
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
    );
    const first = solo.poll();
    await solo.poll();
    release();
    await first;
    expect(calls).toEqual([{ type: 'threads', limit: 1 }, { type: 'tail', afterId: 0, limit: 200 }]);
    await solo.close();
  });

  it('writes a ping comment to every open stream on the ping interval', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const pinger = await start(fake, { pollMs: 50, pingMs: 50 });
    try {
      const streamUrl = 'http://127.0.0.1:' + String(pinger.port) + '/api/stream';
      // The first stream authenticates with ?t=, the second with the bearer header.
      const res = await fetch(streamUrl + '?t=' + key);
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

  it.each([
    ['whose key was signed out elsewhere', () => new Access(home).signOut(idOf(extra))],
    ['when the key file cannot be read', () => vi.spyOn(access, 'check').mockImplementation(() => {
      throw new Error('unreadable');
    })],
  ])('ends a stream %s at the next ping', async (_case, lose) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    extra = signedIn();
    const pinger = await start(fake, { pollMs: 50, pingMs: 50 });
    try {
      const open = await stream(pinger, extra);
      lose();
      vi.advanceTimersByTime(50);
      await open.ended();
    } finally {
      vi.restoreAllMocks();
      await pinger.close();
      vi.useRealTimers();
    }
  });

  it('answers 503 and ends the streams while the broker is away, then goes on where it was', async () => {
    const asked: number[] = [];
    const lasting: DashboardClient = {
      up: true,
      request: async <T>(msg: object): Promise<T> => {
        if (lasting.up === false) {
          throw new MurmurError('broker_down', 'the broker is not running');
        }
        const m = msg as { type: string; afterId: number };
        if (m.type === 'tail') {
          asked.push(m.afterId);
          return { messages: m.afterId === 0 ? [{ id: 7 }] : [] } as T;
        }
        return (m.type === 'threads' ? [] : {}) as T;
      },
    };
    const d = await start(lasting);
    await d.poll();
    const open = await stream(d);
    lasting.onChange?.(true);
    lasting.up = false;
    lasting.onChange?.(false);
    await open.ended();
    await d.poll();
    for (const path of ['/api/stream?t=' + key, '/api/status']) {
      const res = await call(d, 'GET', path);
      expect([res.status, code(res)]).toEqual([503, 'broker_down']);
    }
    expect((await call(d, 'GET', '/api/access')).status).toBe(200);
    lasting.up = true;
    await d.poll();
    expect(asked).toEqual([0, 7]);
    await d.close();
  });

  it('drops the connection when the reply cannot be serialised after headers went out', async () => {
    responder = () => ({ n: 1n });
    await expect(fetch(base + '/api/status', { headers: auth })).rejects.toThrow();
  });
});

describe('murmur dashboard command', () => {
  it.each([
    [['--port', 'abc']],
    [['--port', '70000']],
    [['--port']],
    [['--open-wide']],
    [['--code', '--no-open']],
    [['--at-login']],
    [['--at-login', 'maybe']],
    [['--at-login', 'on', '--port', '1']],
  ])('rejects %j before connecting', async (args) => {
    vi.stubEnv('MURMUR_HOME', home);
    const err: string[] = [];
    expect(await runCli(['dashboard', ...args], { out: () => undefined, err: (s) => err.push(s) })).toBe(1);
    expect(err.join('')).toContain('murmur dashboard');
    vi.unstubAllEnvs();
  });
});

describe('the phone notifications routes', () => {
  const file = new NtfyFile(home);
  const STATE = { on: true, pausedUntil: 99, failures: [{ group: 'squad', reason: 'the server answered 500', until: 7 }] };
  const broker = (msg: Record<string, unknown>): unknown => (msg.action === 'test' ? { sent: true } : STATE);
  const post = (body: unknown, path = '/api/ntfy'): Promise<Answer> => call(dash, 'POST', path, { body });
  beforeEach(() => {
    rmSync(join(home, 'ntfy.json'), { force: true });
    responder = broker;
  });

  it('shows the whole setup here, with whether there is a token in place of it', async () => {
    file.update((s) => { Object.assign(s, { token: 'tk_hidden', topics: { '': { topic: 't1', since: 1, headline: true, on: true } } }); });
    expect((await call(dash, 'GET', '/api/ntfy')).body).toEqual({
      here: true, ...STATE, on: false, server: 'https://ntfy.sh', hasToken: true, topics: { '': { topic: 't1', headline: true, on: true } },
    });
  });

  it('tells another device only whether it is on, and a remote home only that it is one', async () => {
    access.set({ sharing: true });
    file.update((s) => { Object.assign(s, { on: true, token: 'tk_hidden' }); });
    expect((await call(dash, 'GET', '/api/ntfy', { remote: true })).body).toEqual({ here: false, on: true, pausedUntil: 99 });
    access.set({ sharing: false });
    writeFileSync(join(home, 'remote'), '');
    try {
      expect((await call(dash, 'GET', '/api/ntfy')).body).toEqual({ remote: true });
      expect((await post({ on: true })).status).toBe(400);
      expect((await post({ group: null }, '/api/ntfy/test')).status).toBe(400);
    } finally {
      rmSync(join(home, 'remote'));
    }
  });

  it.each([['/api/ntfy', { on: true }], ['/api/ntfy/test', { group: null }]])('refuses %s from another device', async (path, body) => {
    access.set({ sharing: true });
    const res = await call(dash, 'POST', path, { body, remote: true });
    expect([res.status, code(res)]).toEqual([403, 'only_here']);
    access.set({ sharing: false });
  });

  it('names a topic itself, keeps since from when it was turned on, and has the broker read the file', async () => {
    expect((await post({ on: true, server: 'http://pi.lan:80/', token: 'tk_1' })).status).toBe(200);
    expect(fake.request).toHaveBeenCalledWith({ type: 'ntfy', action: 'reload' });
    expect(file.read()).toMatchObject({ on: true, server: 'http://pi.lan', token: 'tk_1', topics: {} });
    await post({ group: 'squad', headline: true });
    const made = file.read().topics.squad!;
    expect(made).toMatchObject({ headline: true, on: false });
    expect(made.topic).toMatch(/^murmur-/);
    await post({ group: '@squad', on: true });
    const since = file.read().topics.squad!.since;
    expect(since).toBeGreaterThanOrEqual(made.since);
    await post({ group: 'squad', on: true, topic: 'mine' });
    expect(file.read().topics.squad).toEqual({ topic: 'mine', since, headline: true, on: true });
    file.update((s) => { s.topics.squad!.since = 5; });
    await post({ on: true });
    expect(file.read().topics.squad!.since).toBe(5);
    await post({ server: 'http://other.lan' });
    expect(file.read()).toMatchObject({ on: true, server: 'http://other.lan', token: 'tk_1' });
    await post({ on: false, token: null });
    expect(file.read().token).toBeNull();
    await post({ on: true });
    expect(file.read().topics.squad!.since).toBeGreaterThan(5);
    await post({ group: null, on: true });
    expect(file.read().topics['']).toMatchObject({ on: true });
  });

  it.each<[Record<string, unknown>]>([
    [{ on: 'yes' }], [{ server: 'http://a/b' }], [{ token: 'two words' }], [{ token: 5 }], [{ group: 'No Group', on: true }], [{ group: 7 }],
    [{ group: null, on: 1 }], [{ group: null, topic: 'a b' }], [{ group: null, headline: 'no' }],
  ])('refuses %j and writes nothing', async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(existsSync(join(home, 'ntfy.json'))).toBe(false);
  });

  it('asks the broker for a test', async () => {
    expect((await post({ group: 'squad' }, '/api/ntfy/test')).body).toEqual({ sent: true });
    expect(fake.request).toHaveBeenCalledWith({ type: 'ntfy', action: 'test', group: 'squad' });
    expect((await post({ group: 3 }, '/api/ntfy/test')).status).toBe(400);
  });

  it.each([['/api/ntfy', { on: true }], ['/api/ntfy/test', { group: null }]])('says to restart a broker too old for %s', async (path, body) => {
    responder = () => { throw new MurmurError('bad_request', 'unknown message type: ntfy'); };
    const res = await post(body, path);
    expect([res.status, (res.body.error as { message: string }).message]).toEqual([409, 'restart the broker: it is older than this dashboard']);
    expect((await call(dash, 'GET', '/api/ntfy')).body).toMatchObject({ here: true, old: true });
  });

  it('shows the setup without the broker, and passes on what else it refuses', async () => {
    responder = () => { throw new MurmurError('broker_down', 'the broker is not running'); };
    expect((await call(dash, 'GET', '/api/ntfy')).body).toMatchObject({ here: true, on: false, failures: [] });
    expect((await post({ on: true })).status).toBe(503);
    responder = () => { throw new MurmurError('bad_request', 'only the dashboard sets up ntfy'); };
    expect((await post({ on: true })).status).toBe(400);
  });

  it('says that the setup file is damaged, without its path', async () => {
    writeFileSync(join(home, 'ntfy.json'), 'no');
    expect((await call(dash, 'GET', '/api/ntfy')).body).toMatchObject({ here: true, on: false, reason: 'the setup file is damaged' });
    const res = await post({ on: true });
    expect([res.status, res.text.includes(home)]).toEqual([400, false]);
  });

  it('does not hide what else goes wrong while it reads', async () => {
    responder = () => { throw new MurmurError('bad_request', 'only the dashboard sets up ntfy'); };
    expect((await call(dash, 'GET', '/api/ntfy')).status).toBe(400);
    mkdirSync(join(home, 'ntfy.json'));
    try {
      expect((await call(dash, 'GET', '/api/ntfy')).status).toBe(500);
      expect((await post({ server: 'http://pi.lan' })).status).toBe(500);
    } finally {
      rmSync(join(home, 'ntfy.json'), { recursive: true });
    }
  });
});

describe('the assistant routes', () => {
  const file = new AssistantFile(home);
  const STATE = { on: true, used: 9, changes: [], pausedUntil: 7, error: { at: 1, provider: 'local', model: 'm', message: 'refused by http://pc.lan' } };
  const broker = (msg: Record<string, unknown>): unknown => {
    const answers: Record<string, unknown> = { models: { models: ['m1'] }, try: { ok: false, reason: 'no' }, undo: { undone: true } };
    return answers[msg.action as string] ?? STATE;
  };
  const post = (body: unknown, path = '/api/assistant', remote = false): Promise<Answer> => call(dash, 'POST', path, { body, remote });
  const view = async (remote = false): Promise<Record<string, unknown>> => (await call(dash, 'GET', '/api/assistant', { remote })).body;
  beforeEach(() => {
    rmSync(join(home, 'assistant.json'), { force: true });
    responder = broker;
  });
  const settings = { on: false, provider: 'claude', model: 'haiku', limit: 50_000 };

  it('shows the settings with the state, and another device no address or words of a provider', async () => {
    expect(await view()).toEqual({ here: true, local: false, hasKey: false, ...STATE, ...settings, address: null });
    access.set({ sharing: true });
    expect(await view(true)).toEqual({ here: false, local: false, hasKey: false, ...settings, used: 9, changes: [], pausedUntil: 7 });
    access.set({ sharing: false });
  });

  it('checks each field, writes it and has the broker read the file', async () => {
    const body = { on: true, provider: 'local', model: 'qwen', address: 'http://pc.lan:80/', limit: 9 };
    expect((await post(body)).body).toMatchObject({ here: true, local: true, address: 'http://pc.lan', limit: 9 });
    expect(fake.request).toHaveBeenCalledWith({ type: 'assistant', action: 'reload' });
    await post({ on: true, address: null });
    expect(file.read()).toMatchObject({ on: true, address: null });
  });

  it.each<[Record<string, unknown>]>([
    [{ on: 'yes' }], [{ provider: 'gemini' }], [{ model: '-x' }], [{ address: 'http://a/b' }], [{ limit: 1.5 }], [{ key: 'a b' }], [{ key: '' }],
  ])('refuses %j and writes nothing', async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(existsSync(join(home, 'assistant.json'))).toBe(false);
  });

  it('keeps a key for one address, in a file only the owner can read, and shows it nowhere', async () => {
    const KEY = 'pc-lan' + '-42';
    const stored = async (body: object): Promise<string | null> => {
      const res = await post(body);
      expect(JSON.stringify(res.body)).not.toContain(KEY);
      expect(res.body.hasKey).toBe(file.read().key !== null);
      return file.read().key;
    };
    expect(await stored({ provider: 'local', address: 'http://pc.lan', key: KEY })).toBe(KEY);
    expect(statSync(join(home, 'assistant.json')).mode & 0o777).toBe(0o600);
    expect(await stored({ address: 'http://pc.lan:80/', model: 'qwen' })).toBe(KEY);
    access.set({ sharing: true });
    const away = await view(true);
    access.set({ sharing: false });
    expect([away.hasKey, JSON.stringify(away).includes(KEY)]).toEqual([true, false]);
    expect(await stored({ address: 'http://nas.lan' })).toBeNull();
    expect(await stored({ address: 'http://pc.lan', key: KEY })).toBe(KEY);
    expect(await stored({ key: null })).toBeNull();
    await stored({ key: KEY });
    expect(await stored({ address: null })).toBeNull();
  });

  it('asks the broker for models, a try and an undo', async () => {
    expect((await post({ provider: 'local', address: 'http://pc.lan' }, '/api/assistant/models')).body).toEqual({ models: ['m1'] });
    expect(fake.request).toHaveBeenLastCalledWith({ type: 'assistant', action: 'models', provider: 'local', address: 'http://pc.lan' });
    await post({ provider: 'local', address: 'http://pc.lan', key: 'typed' }, '/api/assistant/models');
    expect(fake.request).toHaveBeenLastCalledWith({ type: 'assistant', action: 'models', provider: 'local', address: 'http://pc.lan', key: 'typed' });
    await post({ provider: 'claude' }, '/api/assistant/models');
    expect(fake.request).toHaveBeenLastCalledWith({ type: 'assistant', action: 'models', provider: 'claude' });
    expect((await post({}, '/api/assistant/try')).body).toEqual({ ok: false, reason: 'no' });
    access.set({ sharing: true });
    expect((await post({ change: 3 }, '/api/assistant/undo', true)).body).toEqual({ undone: true });
    expect(fake.request).toHaveBeenLastCalledWith({ type: 'assistant', action: 'undo', change: 3 });
    for (const path of ['/api/assistant', '/api/assistant/models', '/api/assistant/try']) {
      const res = await post({}, path, true);
      expect([res.status, code(res)]).toEqual([403, 'only_here']);
    }
    access.set({ sharing: false });
  });

  it('says a damaged file is damaged, and leaves it', async () => {
    writeFileSync(join(home, 'assistant.json'), 'no');
    expect(await view()).toMatchObject({ reason: 'the setup file is damaged', on: false });
    const res = await post({ on: true });
    expect([res.status, (res.body.error as { message: string }).message]).toEqual([400, 'the setup file is damaged; fix or delete assistant.json in the murmur home']);
    expect(readFileSync(join(home, 'assistant.json'), 'utf8')).toBe('no');
  });

  it('passes on a file it cannot read at all', async () => {
    mkdirSync(join(home, 'assistant.json'));
    try {
      expect((await call(dash, 'GET', '/api/assistant')).status).toBe(500);
      expect((await post({ on: true })).status).toBe(500);
    } finally {
      rmSync(join(home, 'assistant.json'), { recursive: true });
    }
  });

  it('knows a home whose broker is elsewhere', async () => {
    writeFileSync(join(home, 'remote'), '');
    try {
      expect(await view()).toEqual({ remote: true });
      expect((await post({ on: true })).status).toBe(400);
    } finally {
      rmSync(join(home, 'remote'));
    }
  });

  it('says to restart a broker too old for it, and works without one', async () => {
    responder = () => { throw new MurmurError('bad_request', 'unknown message type: assistant'); };
    expect(await view()).toMatchObject({ here: true, old: true });
    expect((await post({}, '/api/assistant/try')).status).toBe(409);
    responder = () => { throw new MurmurError('broker_down', 'the broker is not running'); };
    expect(await view()).toEqual({ here: true, local: false, hasKey: false, ...settings, address: null });
    responder = () => { throw new MurmurError('bad_request', 'only the dashboard sets up the assistant'); };
    expect((await call(dash, 'GET', '/api/assistant')).status).toBe(400);
    expect((await post({ on: true })).status).toBe(400);
  });
});

describe('the commit routes', () => {
  const file = new WorkFile(home);
  const broker = (msg: Record<string, unknown>): unknown => (msg.action === 'work' || msg.action === 'reload' ? { commits: false, brain: false, online: false, known: 3, reason: 'r' } : { asked: msg.action });
  const get = async (path: string, remote = false): Promise<Answer> => call(dash, 'GET', path, { remote });
  const post = (path: string, body: unknown, remote = false): Promise<Answer> => call(dash, 'POST', path, { body, remote });
  const off = { commits: false, brain: false, online: false };
  beforeEach(() => {
    rmSync(join(home, 'work.json'), { force: true });
    responder = broker;
  });

  it.each<[string, Record<string, unknown>]>([
    ['/api/commits?thread=7', { action: 'list', thread: 7 }],
    ['/api/commits?session=ann', { action: 'list', session: 'ann' }],
    ['/api/commits?hash=%204F2A9C1%20', { action: 'list', hash: '4f2a9c1' }],
    ['/api/commit?repo=acme%2Frocket&sha=abc', { action: 'one', repo: 'acme/rocket', sha: 'abc' }],
    ['/api/commit', { action: 'one', repo: '', sha: '' }],
  ])('asks the broker for %s', async (path, asked) => {
    expect((await get(path)).body).toEqual({ asked: asked.action });
    expect(fake.request).toHaveBeenLastCalledWith({ type: 'commits', ...asked });
  });

  it('asks further and what stayed open, the second from this computer alone', async () => {
    access.set({ sharing: true });
    await post('/api/deeper', { query: 'limit' }, true);
    expect(fake.request).toHaveBeenLastCalledWith({ type: 'commits', action: 'deeper', query: 'limit' });
    await post('/api/commit/open', { repo: 'a/b', sha: 'c' });
    expect(fake.request).toHaveBeenLastCalledWith({ type: 'commits', action: 'open', repo: 'a/b', sha: 'c' });
    for (const path of ['/api/commit/open', '/api/work']) {
      const res = await post(path, {}, true);
      expect([res.status, code(res)]).toEqual([403, 'only_here']);
    }
    expect((await get('/api/work', true)).body).toMatchObject({ here: false, ...off, known: 3 });
    access.set({ sharing: false });
  });

  it('checks each switch, writes it and has the broker read it', async () => {
    expect((await post('/api/work', { commits: true, online: true })).body).toEqual({ here: true, commits: true, brain: false, online: true, known: 3, reason: 'r' });
    expect(fake.request).toHaveBeenCalledWith({ type: 'commits', action: 'reload' });
    await post('/api/work', { commits: true, brain: true });
    expect(file.read()).toEqual({ commits: true, brain: true, online: true });
    expect((await post('/api/work', { brain: 'yes' })).status).toBe(400);
    expect(file.read().brain).toBe(true);
  });

  it('says a damaged file is damaged, and leaves it', async () => {
    writeFileSync(join(home, 'work.json'), 'no');
    expect((await get('/api/work')).body).toMatchObject({ ...off, reason: 'the setup file is damaged' });
    const res = await post('/api/work', { commits: true });
    expect([res.status, (res.body.error as { message: string }).message]).toEqual([400, 'the setup file is damaged; fix or delete work.json in the murmur home']);
    expect(readFileSync(join(home, 'work.json'), 'utf8')).toBe('no');
  });

  it('passes on a file it cannot read at all', async () => {
    mkdirSync(join(home, 'work.json'));
    try {
      expect((await get('/api/work')).status).toBe(500);
      expect((await post('/api/work', { commits: true })).status).toBe(500);
    } finally {
      rmSync(join(home, 'work.json'), { recursive: true });
    }
  });

  it('knows a home whose broker is elsewhere', async () => {
    writeFileSync(join(home, 'remote'), '');
    try {
      expect((await get('/api/work')).body).toEqual({ remote: true });
      expect((await post('/api/work', { commits: true })).status).toBe(400);
    } finally {
      rmSync(join(home, 'remote'));
    }
  });

  it('says to restart a broker too old for it, and shows the switches without one', async () => {
    responder = () => { throw new MurmurError('bad_request', 'unknown message type: commits'); };
    expect((await get('/api/work')).body).toEqual({ here: true, old: true, ...off });
    expect((await get('/api/commits?session=a')).status).toBe(409);
    responder = () => { throw new MurmurError('broker_down', 'the broker is not running'); };
    expect((await get('/api/work')).body).toEqual({ here: true, ...off });
    responder = () => { throw new MurmurError('bad_request', 'only the dashboard reads the commits'); };
    expect((await get('/api/work')).status).toBe(400);
  });
});

describe('the handoff routes', () => {
  const file = new AssistantFile(home);
  const STATE = { on: true, used: 9, changes: [] };
  const RESULT = result({ what: 'thread', name: 't7', session: undefined });
  let state: object = STATE;
  const broker = (msg: Record<string, unknown>): unknown => (msg.type === 'handoff' ? RESULT : msg.type === 'assistant' ? state : { asked: msg.type });
  const get = (query = 'thread=7', remote = false): Promise<Answer> => call(dash, 'GET', '/api/handoff?' + query, { remote });
  const post = (body: unknown, remote = false): Promise<Answer> => call(dash, 'POST', '/api/handoff/summary', { body, remote });
  beforeEach(() => {
    rmSync(join(home, 'assistant.json'), { force: true });
    state = STATE;
    responder = broker;
  });

  it.each<[string, Record<string, unknown>]>([
    ['session=ada', { session: 'ada' }],
    ['thread=7', { thread: 7 }],
    ['group=rocket', { group: 'rocket' }],
  ])('writes the page of %s from what the broker knows', async (query, whom) => {
    const res = await get(query);
    expect(res.body).toEqual({ page: expect.stringContaining('# Handoff: t7\n') });
    expect(fake.request).toHaveBeenNthCalledWith(1, { type: 'handoff', ...whom, machine: thisMachine() });
  });

  it('writes one page at a time, also after one that failed', async () => {
    const waiting: Array<(fail?: boolean) => void> = [];
    responder = (msg) => (msg.type === 'handoff'
      ? new Promise((resolve, reject) => waiting.push((fail) => (fail ? reject(new MurmurError('bad_request', 'no such thread')) : resolve(RESULT))))
      : STATE);
    const first = get();
    await vi.waitFor(() => expect(waiting).toHaveLength(1), { interval: 1 });
    const second = get();
    await call(dash, 'GET', '/api/access');
    await call(dash, 'GET', '/api/access');
    expect(waiting).toHaveLength(1);
    waiting[0]!(true);
    expect((await first).status).toBe(400);
    await vi.waitFor(() => expect(waiting).toHaveLength(2), { interval: 1 });
    waiting[1]!();
    expect((await second).status).toBe(200);
  });

  it('tells the cost of a summary with the assistant on, to this computer alone', async () => {
    file.update((s) => { s.on = true; });
    const here = await get();
    expect(here.body.cost).toBe(likelyTokens('claude', RULES.length + (here.body.page as string).length));
    access.set({ sharing: true });
    const away = await get('thread=7', true);
    access.set({ sharing: false });
    expect([away.status, Object.keys(away.body)]).toEqual([200, ['page']]);
  });

  it.each<[string, Partial<AssistantSetup>, object]>([
    ['off', { on: false }, {}],
    ['without the address of a local server', { provider: 'local' }, {}],
    ['paused', {}, { pausedUntil: Date.now() + 3_600_000 }],
    ['at the daily limit', { limit: 9 }, {}],
    ['not readable by the broker', {}, { reason: 'r' }],
  ])('tells no cost with the assistant %s', async (_what, setup, more) => {
    file.update((s) => Object.assign(s, { on: true }, setup));
    state = { ...STATE, ...more };
    expect(Object.keys((await get()).body)).toEqual(['page']);
  });

  it('tells no cost where the broker knows no assistant or the home is remote', async () => {
    file.update((s) => { s.on = true; });
    responder = (msg) => { if (msg.type === 'assistant') throw new MurmurError('bad_request', 'unknown message type: assistant'); return RESULT; };
    expect(Object.keys((await get()).body)).toEqual(['page']);
    responder = broker;
    writeFileSync(join(home, 'remote'), '');
    try {
      expect(Object.keys((await get()).body)).toEqual(['page']);
    } finally {
      rmSync(join(home, 'remote'));
    }
  });

  it('passes on a refusal, and says to restart an older broker', async () => {
    responder = () => { throw new MurmurError('bad_request', 'unknown session: ada'); };
    expect((await get('session=ada')).body.error).toMatchObject({ message: 'unknown session: ada' });
    responder = () => { throw new MurmurError('bad_request', 'unknown message type: handoff'); };
    const old = await get();
    expect([old.status, code(old)]).toEqual([409, 'restart_broker']);
  });

  it('asks for a summary of exactly the page sent, from this computer alone', async () => {
    expect((await post({ page: '# Handoff', more: 1 })).body).toEqual({ asked: 'handoff_summary' });
    expect(fake.request).toHaveBeenLastCalledWith({ type: 'handoff_summary', page: '# Handoff' });
    fake.request.mockClear();
    access.set({ sharing: true });
    const away = await post({ page: '# Handoff' }, true);
    access.set({ sharing: false });
    expect([away.status, code(away)]).toEqual([403, 'only_here']);
    expect(fake.request).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([['no text', 7], ['empty', ''], ['too long', 'p'.repeat(12_001)]])('refuses a page that is %s', async (_what, page) => {
    expect((await post({ page })).status).toBe(400);
    expect(fake.request).not.toHaveBeenCalled();
  });
});

describe('the rail entry for Entire', () => {
  it('is there only while the command is, chosen anew for each request, and its address always answers', async () => {
    const bin = mkdtempSync(join(tmpdir(), 'murmur-dash-bin-'));
    const own = await start(fake, { assetsDir: new URL('../dashboard/', import.meta.url), entire: { env: { PATH: bin }, dirs: [] } });
    const get = async (path: string): Promise<[number, boolean, number]> => {
      const res = await call(own, 'GET', path);
      return [res.status, res.text.includes('class="r-entire"'), res.text.match(/aria-current="page"/g)?.length ?? 0];
    };
    expect([await get('/entire'), await get('/entire/reviews'), await get('/overview'), await get('/nope')])
      .toEqual([[200, false, 0], [200, false, 0], [200, false, 1], [404, false, 0]]);
    fakeTool(bin, 'entire', '');
    expect([await get('/entire'), await get('/entire/review/ada/harbor/7'), await get('/overview'), await get('/nope')])
      .toEqual([[200, true, 1], [200, true, 1], [200, true, 1], [404, true, 0]]);
    expect([(await get('/entire/review/ada/harbor/x'))[0], (await get('/entire/review/.ada/harbor/7'))[0], (await get('/entire/settings'))[0]]).toEqual([404, 404, 404]);
    expect((await get('/entire/review/ada/.github/7'))[0]).toBe(200);
    await own.close();
    rmSync(bin, { recursive: true, force: true });
  });
});

describe('the Entire page', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'me-page-')));
  const entire = fakeService(root);
  const lines: string[] = [];
  let d: Dashboard;
  beforeAll(async () => {
    d = await start(fake, { entire: { env: { PATH: root, HOME: root }, dirs: [], limitMs: 20_000 }, log: (line) => lines.push(line) });
  });
  afterAll(async () => {
    await d.close();
    rmSync(root, { recursive: true, force: true });
  });

  it.each(['owner=ada&repo=harbor', 'owner=ada&repo=harbor&number=0', 'repo=harbor&number=7', 'owner=ada&number=7', 'owner=ada&repo=..%2Fx&number=7', 'owner=ada&repo=..&number=7', 'owner=.&repo=harbor&number=7'])('refuses a review named %s', async (q) => {
    const res = await call(d, 'GET', '/api/entire/review?' + q);
    expect([res.status, code(res)]).toEqual([400, 'bad_request']);
    expect(entire.calls()).toEqual([]);
  });

  it('answers at once, and tells every open page when Entire has answered', async () => {
    entire.answer({ 'project list --json': { out: [project(1, 'ada')] }, 'auth status --json': loggedIn, [listPath(1)]: { out: { items: [trail(7)] } }, '/api/v1/trails/gh/ada/harbor/7': { out: detail(7) } });
    responder = () => ({ peers: [], commits: [], handles: {} });
    access.set({ sharing: true });
    const [ours, theirs] = [await stream(d), await stream(d, key, true)];
    try {
      expect((await call(d, 'GET', '/api/entire/reviews')).body).toEqual({ value: null, at: null, asking: true });
      const told = 'event: entire\ndata: {"part":"reviews"}\n\n';
      await Promise.all([ours.until(told), theirs.until(told)]);
      expect((await call(d, 'GET', '/api/entire/reviews?groups=quiet%2Cupdates%2Cx', { remote: true })).body).toMatchObject({ value: { rows: [{ owner: 'ada', repo: 'harbor', number: 7 }] } });
      expect((await call(d, 'GET', '/api/entire/review?owner=ada&repo=harbor&number=7&again=1')).body).toMatchObject({ value: null, asking: true });
      await ours.until('event: entire\ndata: {"part":"review/ada/harbor/7"}\n\n');
      expect((await call(d, 'GET', '/api/entire/review?owner=ada&repo=harbor&number=7')).body).toMatchObject({ value: { title: 'Show the tides' } });
    } finally {
      ours.close();
      theirs.close();
      access.set({ sharing: false });
    }
  });

  const press = { do: 'request_changes', owner: 'ada', repo: 'harbor', number: 7, text: 'Name the limit', seen: { head: SHA(1), base: 'main', into: 'main', beneath: [] } };
  const APPROVALS = 'POST /api/v1/repos/' + ID(50) + '/changes/7/approvals';

  it('takes a decision from any signed-in browser, and notes it without its text', async () => {
    entire.answer({ 'project list --json': { out: [project(1, 'ada')] }, 'auth status --json': loggedIn, 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } }, '/api/v1/trails/gh/ada/harbor/7': { out: detail(7) }, [APPROVALS]: { out: { ok: true } } });
    responder = () => ({ peers: [], commits: [], handles: {} });
    const phone = signedIn();
    access.set({ sharing: true });
    try {
      expect((await call(d, 'POST', '/api/entire/act', { body: press, key: phone, remote: true })).body).toEqual({ ok: true, told: null, at: expect.any(Number) as number });
      expect((await call(d, 'POST', '/api/entire/act', { body: { ...press, seen: { ...press.seen, head: SHA(2) } } })).body).toMatchObject({ ok: false, why: 'moved', head: SHA(1) });
    } finally {
      access.set({ sharing: false });
      access.signOut(idOf(phone));
    }
    expect(lines).toEqual([
      expect.stringMatching(/^2\d{3}-\S+Z \| Browser \| request_changes \| ada\/harbor \| 7 \| a+1 \| done\n$/), expect.stringMatching(/ \| request_changes \| ada\/harbor \| 7 \| a+2 \| moved\n$/),
    ]);
    expect(entire.asked().filter((a) => a === APPROVALS)).toHaveLength(1);
  });

  it.each(['/memory?id=fact:1&repo=ada/harbor', '/memory?repo=ada/harbor', '/memory?id=' + FACT_ID(1), '/memory?id=' + FACT_ID(1) + '&repo=../x', '/memories?q=' + 'x'.repeat(301), '/memories', '/memories?q=%20&kind=gotcha'])('asks nothing for %s', async (path) => {
    expect(code(await call(d, 'GET', '/api/entire' + path))).toBe('bad_request');
    expect(entire.asked().filter((a) => /^brain |fact:|memories\?q=/.test(a))).toEqual([]);
  });

  it('searches the memories, opens one, says what the agents record, and notes a decision on a memory without its words', async () => {
    entire.answer({ '/api/v1/me/sessions?limit=200': { out: { sessions: [] } } });
    responder = () => ({ peers: [], commits: [], handles: {} });
    const ours = await stream(d);
    const settled = async (path: string, part: string): Promise<Answer['body']> => {
      await call(d, 'GET', path);
      await ours.until('event: entire\ndata: {"part":"' + part + '"}\n\n');
      for (;;) {
        const { body } = await call(d, 'GET', path);
        if (body.asking === false) return body;
      }
    };
    try {
      expect(await settled('/api/entire/repositories', 'repositories')).toMatchObject({ value: { rows: [], noEgress: false } });
      expect(await settled('/api/entire/memories?repo=ada/harbor', 'memories')).toMatchObject({ value: { q: '', rows: [], counts: {} } });
      expect(await settled('/api/entire/memories?q=tide', 'memories')).toMatchObject({ value: { q: 'tide', rows: [] } });
      expect(await settled('/api/entire/memories?q=tide&repo=ada/harbor&kind=gotcha&all=1', 'memories')).toMatchObject({ value: { q: 'tide', rows: [], kinds: [] } });
      expect(await settled('/api/entire/memory?id=' + FACT_ID(1) + '&repo=ada/harbor', 'memory/ada/harbor/' + FACT_ID(1))).toMatchObject({ value: null, trouble: { text: 'search for this memory again' } });
      expect(await settled('/api/entire/agents', 'agents')).toMatchObject({ value: { repos: [], sessions: [] } });
    } finally {
      ours.close();
    }
    lines.length = 0;
    const id = FACT_ID(1);
    expect((await call(d, 'POST', '/api/entire/act', { body: { do: 'retract', repo: 'ada/harbor', id, at: ['here'], text: 'secret plan' } })).body).toMatchObject({ ok: false, why: 'refused' });
    expect(lines).toEqual([expect.stringMatching(new RegExp(' \\| Browser \\| retract \\| ada/harbor \\| ' + id + ' \\| here \\| refused\\n$'))]);
    expect(code(await call(d, 'POST', '/api/entire/act', { body: { do: 'keep', repo: 'ada/harbor', id, at: ['here'] } }))).toBe('bad_request');
  });

  it.each<[string, number, string, object]>([
    ['nobody signed in', 401, 'auth_required', { key: 'x'.repeat(64), body: press }],
    ['a page that sends a form', 415, 'unsupported_type', { headers: { 'content-type': 'text/plain' }, body: press }],
    ['a decision without the commit', 400, 'bad_request', { body: { ...press, seen: {} } }],
  ])('takes no decision from %s', async (_, status, why, o) => {
    const sent = (): string[] => entire.asked().filter((a) => a.startsWith('POST '));
    const before = sent();
    const res = await call(d, 'POST', '/api/entire/act', o);
    expect([res.status, code(res)]).toEqual([status, why]);
    expect(sent()).toEqual(before);
  });
});

describe('the Entire routes', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'me-dash-')));
  const bin = join(root, 'bin');
  const work = join(root, 'work');
  const aa = join(work, 'aa');
  const bb = join(work, 'bb');
  const user = join(root, 'user');
  // A repository with an origin is named after it.
  const AA = 'acme/hidden';
  const words = join(user, '.config', 'entire', 'settings.json');
  const shared = (repo: string): string => join(repo, '.git');
  const setupFile = join(home, 'entire.json');
  const HOOK = join(aa, '.git', 'hooks', 'post-commit');
  const get = (remote = false): Promise<Answer> => call(dash, 'GET', '/api/entire', { remote });
  const post = (path: string, body: unknown = {}, remote = false): Promise<Answer> => call(dash, 'POST', '/api/entire' + path, { body, remote });
  const said = (a: Answer): [number, unknown] => [a.status, (a.body.error as { message: string } | undefined)?.message];
  const sessions = (msg: Record<string, unknown>): unknown => (msg.type === 'status' ? { peers: [{ cwd: work, machine: hostname() }, { cwd: '/elsewhere', machine: 'other' }] } : {});
  const record = (...repos: object[]): object => ({ mode: 'record', folders: [], repos });
  // As the page does it: what the plan says goes back with the answer.
  const goOn = async (answer: object): Promise<Answer> => post('', { ...answer, seen: (await post('/plan', answer)).body.writes });
  const LINE = AA + ": .entire/settings.local.json, .entire/ in .git/info/exclude, the manual upload policy and Entire's Git hooks";
  const WORD = "1 word of yours into Entire's settings of your user";
  const written = (over: object): void => writeFileSync(setupFile, JSON.stringify({ mode: 'record', ...over }));
  const picked = (place = 'here'): object => ({ dir: aa, shared: shared(aa), name: AA, place, since: 1, ...(place === 'private' ? { remote: 'github:acme/notes' } : {}) });
  // A journal as a setup leaves it, whose hook somebody changed since and whose folder holds a file of another's.
  function changedSince(): void {
    mkdirSync(join(aa, '.entire'));
    writeFileSync(join(aa, '.entire', 'notes.txt'), 'x');
    writeFileSync(HOOK, '#!/bin/sh\nentire hooks git post-commit\necho own\n');
    written({ repos: [picked()], changes: [
      { repo: shared(aa), file: join(aa, '.entire'), had: null, left: 'dir' },
      { repo: shared(aa), file: HOOK, had: null, left: 'as murmur left it' },
    ] });
  }
  // Every file of the repositories, the user and murmur's home.
  const everything = (): string[] => [work, user, home].flatMap((top) => readdirSync(top, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort().map((f) => f + ' ' + readFileSync(f, 'base64')));

  beforeAll(() => {
    mkdirSync(bin);
    fakeEntire(bin);
    fakeHosts(bin, execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(root, 'asked'));
    // Made once and copied: git init for each test is slow.
    newRepo(join(root, 'made', 'aa'), 'https://example.com/acme/hidden.git');
    newRepo(join(root, 'made', 'bb'));
    for (const name of ['aa', 'bb']) commit(join(root, 'made', name), 'Start');
    newRepo(join(root, 'bare'));
    // macOS looks a new program over at its first run, which takes long.
    for (const tool of ['git', 'entire']) execFileSync(join(bin, tool), ['version']);
  });
  beforeEach(() => {
    rmSync(work, { recursive: true, force: true });
    rmSync(user, { recursive: true, force: true });
    for (const name of ['entire.json', 'entire-state.json']) rmSync(join(home, name), { force: true });
    mkdirSync(user);
    cpSync(join(root, 'made'), work, { recursive: true });
    vi.stubEnv('HOME', user);
    vi.stubEnv('PATH', bin + ':' + process.env.PATH!);
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    vi.stubEnv('CLAUDE_PROJECT_DIR', '');
    responder = sessions;
    access.set({ sharing: true });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    access.set({ sharing: false });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('shows what is set up from files alone, and starts no process', async () => {
    const none = mkdtempSync(join(root, 'none-'));
    const tools = [fakeTool(none, 'entire', ''), fakeTool(none, 'git', '')];
    vi.stubEnv('PATH', none);
    expect((await get()).body).toEqual({ here: true, mode: 'off', limitMb: 100, repos: [], folders: [], others: [], words: [], long: [], notBack: [] });
    const last = { at: 2, waiting: 1, held: 1, kinds: ['one of your words'], uploaded: 0, changed: 0, failed: 0 };
    const lost = { at: 3, event: 'stop', why: 'Entire ended with 1' };
    written({ repos: [picked('private'), { ...picked(), dir: bb, shared: shared(bb), name: 'bb' }], folders: [work], changes: [{ file: 'f' }] });
    // Entire's own setup, as `entire enable` leaves it, in one of the two.
    mkdirSync(join(aa, '.entire'));
    writeFileSync(join(aa, '.entire', 'settings.json'), JSON.stringify({ enabled: true, strategy_options: { checkpoint_remote: { provider: 'github', repo: 'acme/points' } } }));
    mkdirSync(join(aa, '.claude'));
    writeFileSync(join(aa, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'entire hooks claude-code stop' }] }] } }));
    writeFileSync(join(home, 'entire-state.json'), JSON.stringify({ uploads: { [shared(aa)]: last }, lost: { [shared(aa)]: lost }, sessions: { s9: { mb: 120, at: 0 } } }));
    mkdirSync(join(user, '.config', 'entire'), { recursive: true });
    writeFileSync(words, JSON.stringify({ global_enable: true }));
    expect((await get()).body).toMatchObject({ repos: [{ own: { everywhere: false } }, { own: { enabled: false, everywhere: true, recorder: 'user' } }] });
    writeFileSync(words, JSON.stringify({ user_redaction: { all: { custom_redactions: { 'murmur-1': '(?i)Zebra' } } } }));
    expect((await get()).body).toMatchObject({
      mode: 'record', folders: [work], words: ['Zebra'], long: [{ session: 's9', mb: 120 }], notBack: [],
      repos: [{ name: AA, place: 'private', remote: 'github:acme/notes', since: 1, last, lost, own: { enabled: true, everywhere: false, upload: 'automatic', remote: 'github:acme/points', recorder: 'project' } },
        { name: 'bb', own: { enabled: false, everywhere: false, upload: 'automatic', remote: null, recorder: null } }],
    });
    expect((await get(true)).body).toMatchObject({ here: false, words: 1 });
    written({ mode: 'off', changes: [{ file: 'f' }, { file: 'f' }] });
    writeFileSync(words, 'no');
    expect((await get(true)).body).toMatchObject({ words: null, notBack: ['f'] });
    expect(tools.flatMap((t) => t.calls())).toEqual([]);
  });

  it('passes on a setup it cannot read at all', async () => {
    mkdirSync(setupFile);
    try {
      expect((await get()).status).toBe(500);
      expect((await post('/look')).status).toBe(500);
    } finally {
      rmSync(setupFile, { recursive: true });
    }
  });

  it('looks at the folders of the sessions and what is in them', async () => {
    // What murmur set up keeps its place and repository.
    written({ mode: 'compare', repos: [picked('private')], changes: [{ repo: shared(aa), file: 'f', had: null, left: null }] });
    expect((await post('/look')).body).toEqual({
      version: '0.14.1', recentEnough: true, records: false,
      folders: [{ folder: work, names: [AA, 'bb'], repos: [shared(aa), shared(bb)], picked: false }],
      repos: [[aa, AA], [bb, 'bb']].map(([dir, name]) => ({
        shared: shared(dir!), name, dir, own: { settings: null, enabled: false, everywhere: false, upload: 'automatic', remote: null, recorder: null, empty: false },
        picked: name === AA, asIs: false, whole: false, ...(name === AA ? { place: 'private', remote: 'github:acme/notes' } : { place: 'here' }),
      })),
    });
  });

  const listed = async (): Promise<unknown[]> => ((await post('/look')).body.repos as Array<{ dir: string }>).map((r) => r.dir).sort();
  it('leaves out a hidden repository, unless a session was started in it', async () => {
    const tool = join(work, '.tool');
    cpSync(join(root, 'made', 'bb'), tool, { recursive: true });
    expect((await post('/look')).body).toMatchObject({ folders: [{ names: [AA, 'bb'] }], repos: [{ dir: aa }, { dir: bb }] });
    responder = () => ({ peers: [work, tool].map((cwd) => ({ cwd, machine: hostname() })) });
    expect(await listed()).toEqual([tool, aa, bb].sort());
  });

  it('leaves out a repository without a commit, unless it was picked by itself', async () => {
    const store = join(work, 'store');
    cpSync(join(root, 'bare'), store, { recursive: true });
    expect((await post('/look')).body).toMatchObject({ folders: [{ names: [AA, 'bb'] }], repos: [{ dir: aa }, { dir: bb }] });
    // Picked by itself it stays, picked with its folder it goes.
    const pick = { ...picked(), dir: store, shared: shared(store), name: 'store' };
    written({ mode: 'compare', repos: [pick] });
    expect(await listed()).toEqual([aa, bb, store]);
    written({ mode: 'compare', repos: [pick], folders: [work] });
    expect(await listed()).toEqual([aa, bb]);
  });

  it('shows where else the sessions of the last 7 days were started', async () => {
    const day = 86_400_000;
    const store = join(work, 'store');
    cpSync(join(root, 'bare'), store, { recursive: true });
    const peers = ([[aa, 0], [store, 0], [work, 0], [bb, 6 * day]] as Array<[string, number]>).map(([cwd, lastActivityAgeMs]) => ({ cwd, machine: hostname(), lastActivityAgeMs }));
    responder = () => ({ peers });
    written({ mode: 'compare', repos: [picked()] });
    expect((await get()).body.others).toEqual([{ name: 'bb', dir: bb, own: expect.objectContaining({ enabled: false, empty: false }) as object }]);
    peers[3]!.lastActivityAgeMs = 8 * day;
    expect((await get()).body.others).toEqual([]);
  });

  it('offers only what is picked without a broker, and never a folder of its own', async () => {
    responder = () => { throw new MurmurError('broker_down', 'the broker is not running'); };
    vi.spyOn(process, 'cwd').mockReturnValue(bb);
    expect((await post('/look')).body).toMatchObject({ folders: [], repos: [] });
    written({ repos: [picked()] });
    expect((await post('/look')).body).toMatchObject({ repos: [{ name: AA, picked: true }] });
    responder = () => { throw new MurmurError('bad_request', 'no list'); };
    expect(said(await post('/look'))).toEqual([400, 'no list']);
  });

  it('says what would be written, and writes nothing', async () => {
    const before = everything();
    const answer = { ...record({ shared: shared(aa), place: 'private', remote: 'github:acme/notes' }), words: ['Zebra'] };
    expect((await post('/plan', answer)).body).toEqual({ writes: [LINE, WORD] });
    expect(everything()).toEqual(before);
  });

  it('writes nothing when it is not what the owner saw', async () => {
    const answer = record({ shared: shared(aa) });
    const { writes } = (await post('/plan', answer)).body;
    // Somebody else sets the repository up in between.
    mkdirSync(join(aa, '.entire'));
    writeFileSync(join(aa, '.entire', 'settings.json'), '{}');
    const before = everything();
    for (const seen of [writes, undefined]) {
      const got = await post('', { ...answer, seen });
      expect([got.status, code(got)]).toEqual([409, 'changed']);
    }
    expect(said(await post('', { ...record({ shared: shared(aa), place: 'here' }), seen: writes }))).toEqual([400, expect.stringContaining('set up there by somebody else')]);
    expect(everything()).toEqual(before);
  });

  it('records the one that works, and says why the other does not', async () => {
    const got = await goOn({ ...record({ shared: shared(aa) }, { shared: shared(bb), place: 'private', remote: 'github:acme/open' }), words: ['Zebra'] });
    expect(got.body).toMatchObject({
      view: { mode: 'record', words: ['Zebra'], repos: [{ name: AA, place: 'here' }] },
      problems: [{ name: 'bb', why: 'the repository picked for the checkpoints is not known to be private (public)' }],
    });
    expect(existsSync(join(aa, '.entire', 'settings.local.json'))).toBe(true);
    expect(existsSync(join(bb, '.entire'))).toBe(false);
    expect(textOf(words)).toContain('murmur-1');
  });

  it('turns compare on without writing outside the home', async () => {
    const before = git(aa, ['status', '--porcelain', '--ignored']);
    expect((await goOn({ mode: 'compare', folders: [work], repos: [] })).body).toMatchObject({
      view: { mode: 'compare', folders: [work], repos: [{ place: 'as-is' }, { place: 'as-is' }] }, problems: [],
    });
    expect(git(aa, ['status', '--porcelain', '--ignored'])).toBe(before);
    expect(existsSync(words)).toBe(false);
  });

  it('turns off, and names what cannot be put back with the lines to take out', async () => {
    written({ repos: [picked()] });
    expect((await post('/off')).body).toMatchObject({ view: { mode: 'off', repos: [{ name: AA }] }, problems: [] });
    changedSince();
    expect((await post('/off')).body).toMatchObject({
      view: { mode: 'off', notBack: [join(aa, '.entire'), HOOK] },
      problems: [
        { name: HOOK, why: 'changed since murmur set it up: take these lines out', lines: ['entire hooks git post-commit'] },
        { name: join(aa, '.entire'), why: 'it holds files that are not murmur\'s' },
      ],
    });
  });

  it('does not set up anew what it cannot take back', async () => {
    changedSince();
    appendFileSync(join(aa, '.entire', 'notes.txt'), 'y');
    expect((await goOn(record({ shared: shared(aa), place: 'code' }))).body).toMatchObject({
      view: { repos: [] },
      problems: [{ name: AA, why: 'its earlier setup could not be taken back', lines: [
        HOOK + ': changed since murmur set it up: take these lines out', 'entire hooks git post-commit',
        join(aa, '.entire') + ': it holds files that are not murmur\'s',
      ] }],
    });
  });

  it.each<[string, string, () => unknown, string]>([
    ['a repository that is not in the list', '/plan', () => record({ shared: '/etc' }), 'not a choice: /etc'],
    ['a folder that is not in the list', '', () => ({ mode: 'compare', folders: ['/etc'], repos: [] }), 'not a choice: /etc'],
    ['words Entire does not take', '', () => ({ ...record({ shared: shared(aa) }), words: ['refused'], seen: [LINE, WORD] }), 'Entire does not take these words; its settings are as before'],
  ])('refuses %s', async (_name, path, body, reason) => {
    expect(said(await post(path, body()))).toEqual([400, reason]);
    // Trying the words leaves an entire.json, with nothing picked and nothing noted.
    expect(textOf(setupFile)).not.toMatch(/record|compare|file/);
  });

  it('refuses every change while the setup file is damaged, and leaves it', async () => {
    writeFileSync(setupFile, 'no');
    expect((await get()).body).toMatchObject({ mode: 'off', damaged: true });
    for (const path of ['/look', '/plan', '', '/off']) {
      expect(said(await post(path))).toEqual([400, 'the setup file is damaged; fix or delete entire.json in the murmur home']);
    }
    expect(readFileSync(setupFile, 'utf8')).toBe('no');
  });

  it('takes one change at a time, also when another program makes the other', async () => {
    const changing = join(home, 'entire-changing.json');
    const other = (pid: number, at = Date.now()): void => writeFileSync(changing, JSON.stringify({ pid, at }));
    // The process with the id 1 belongs to somebody else.
    for (const pid of [process.pid, 1]) {
      other(pid);
      for (const [path, body] of [['', { mode: 'compare', folders: [], repos: [{ shared: shared(aa) }], seen: [] }], ['/off', {}]] as const) {
        const busy = await post(path, body);
        expect([...said(busy), code(busy)]).toEqual([409, 'murmur is still changing the setup', 'busy']);
      }
    }
    expect(existsSync(setupFile)).toBe(false);
    // Left by one that died, also when its id is in use again.
    for (const left of [() => other(spawnSync('true').pid), () => other(process.pid, Date.now() - 3_600_000)]) {
      left();
      expect((await post('/off')).status).toBe(200);
      expect(existsSync(changing)).toBe(false);
    }
  });

  it('changes nothing for another device', async () => {
    for (const path of ['/look', '/plan', '', '/off']) {
      const got = await post(path, {}, true);
      expect([got.status, code(got)]).toEqual([403, 'only_here']);
    }
    expect(existsSync(setupFile)).toBe(false);
  });
});

describe('files', () => {
  // A broker's file-put and file-get, over what arrived here.
  const kept: Array<{ name: string; bytes: Buffer }> = [];
  const broker = (msg: Record<string, unknown>): unknown => {
    if (msg.type === 'file-put') {
      const piece = Buffer.from(msg.data as string, 'base64');
      const at = msg.offset as number;
      if (msg.name === 'full') throw new MurmurError('bad_request', 'the files are full: 1 GB in all');
      if (at === 0) kept.push({ name: msg.name as string, bytes: Buffer.alloc(0) });
      const one = kept.at(-1)!;
      one.bytes = Buffer.concat([one.bytes, piece]);
      return one.bytes.length < (msg.size as number) ? { got: one.bytes.length } : { got: one.bytes.length, file: { id: kept.length, name: one.name, type: typeOf(one.bytes), size: one.bytes.length } };
    }
    if (msg.type === 'file-get') {
      const one = kept[(msg.fileId as number) - 1];
      if (one === undefined) throw new MurmurError(msg.fileId === 8 ? 'bad_request' : 'unknown_file', 'unknown file: ' + String(msg.fileId));
      return { file: { id: msg.fileId, name: one.name, type: typeOf(one.bytes), size: one.bytes.length }, sha: shaOf(one.bytes), data: one.bytes.toString('base64'), end: true };
    }
    return { ok: true };
  };
  const BYTES = { 'content-type': 'application/octet-stream' };
  // call() writes its body as JSON; a file goes raw.
  const upload = (name: string, bytes: Buffer, headers: Record<string, string> = BYTES, k: string | null = key): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port: dash.port, method: 'POST', path: '/api/files' + (name === '' ? '' : '?name=' + encodeURIComponent(name)), agent: false, headers: { ...headers, ...(k === null ? {} : { authorization: 'Bearer ' + k }) } },
        (res) => {
          let text = '';
          res.on('data', (chunk: Buffer) => {
            text += chunk.toString('utf8');
          });
          res.on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(text) as Record<string, unknown>, text, headers: res.headers }));
        },
      );
      req.on('error', reject);
      req.end(bytes);
    });
  beforeEach(() => {
    responder = broker;
  });

  it('hands an upload on in pieces and shows a picture, everything else as a download', async () => {
    const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(600 * 1024, 1)]);
    const [first, second] = await Promise.all([upload('plan.png', png), upload('page*.png', Buffer.from('<script>alert(1)</script>'))]);
    const id = (a: Answer): number => (a.body.file as { id: number }).id;
    expect(first.body).toEqual({ file: { id: id(first), name: 'plan.png', type: 'image/png', size: png.length } });
    expect(second.body.file).toMatchObject({ type: 'text/plain' });
    const shown = await call(dash, 'GET', '/api/files/' + String(id(first)));
    expect([shown.status, shown.headers['content-type'], shown.headers['content-disposition'], shown.headers['x-content-type-options']])
      .toEqual([200, 'image/png', undefined, 'nosniff']);
    const page = await call(dash, 'GET', '/api/files/' + String(id(second)));
    expect([page.headers['content-type'], page.headers['content-disposition'], page.headers['x-content-type-options'], page.text])
      .toEqual(['application/octet-stream', "attachment; filename*=UTF-8''page%2A.png", 'nosniff', '<script>alert(1)</script>']);
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('says beside the file that a line looks like a key', async () => {
    const answer = await upload('env', Buffer.from('pass' + 'word = ' + 'abcd'.repeat(3)));
    expect(answer.body).toMatchObject({ secret: true, file: { name: 'env' } });
    expect(answer.text).not.toContain('abcdabcd');
    // A page that names nothing still gets a file.
    expect((await upload('', Buffer.from('x'))).body).toMatchObject({ file: { name: '' } });
  });

  it.each<[string, number, Buffer, Record<string, string>, boolean]>([
    ['more than 10 MB', 413, Buffer.alloc(10 * 1024 * 1024 + 1), BYTES, true],
    ['no key', 401, Buffer.from('x'), BYTES, false],
    ['a type a page of another site can post', 415, Buffer.from('x'), { 'content-type': 'text/plain' }, true],
    ['a JSON type', 415, Buffer.from('x'), { 'content-type': 'application/json' }, true],
  ])('refuses an upload with %s', async (_, status, bytes, headers, signed) => {
    const before = kept.length;
    expect((await upload('a', bytes, headers, signed ? key : null)).status).toBe(status);
    expect(kept.length).toBe(before);
  });

  it('refuses a key that is wrong, an unknown file and passes other refusals on', async () => {
    expect((await call(dash, 'GET', '/api/files/1', { key: 'wrong' })).status).toBe(401);
    expect((await call(dash, 'GET', '/api/files/99')).status).toBe(404);
    expect((await call(dash, 'GET', '/api/files/8')).status).toBe(400);
  });

  it('passes a refused upload on and takes the next one', async () => {
    expect((await upload('full', Buffer.from('x'))).status).toBe(400);
    expect((await upload('next', Buffer.from('x'))).status).toBe(200);
  });

  it('passes files on with a send and a reply', async () => {
    await call(dash, 'POST', '/api/send', { body: { to: ['a'], body: 'hi', files: [1] } });
    await call(dash, 'POST', '/api/reply', { body: { messageId: 1, body: 'hi', files: [2] } });
    expect(fake.request.mock.calls.map(([m]) => (m as { files: number[] }).files)).toEqual([[1], [2]]);
  });
});
