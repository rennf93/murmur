import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Access } from '../src/access.js';
import { Broker } from '../src/broker.js';
import { MurmurClient } from '../src/client.js';
import { ensureHome, getPaths, readToken } from '../src/config.js';
import { MurmurCore } from '../src/core.js';
import { startDashboard } from '../src/dashboard.js';
import type { Dashboard, DashboardClient } from '../src/dashboard.js';
import type { ProcInfo } from '../src/proc.js';
import { dayOf } from '../src/protocol.js';
import { Store } from '../src/store.js';

// The demo in the docs is the real page files with docs/demo/fake.js in front.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---- the demo, loaded once ----
const timers: Array<() => void> = [];
const win: Json = createContext({
  URL,
  console,
  document: { hidden: false },
  setTimeout: (fn: () => void) => timers.push(fn),
  setInterval: () => 0,
  clearInterval: () => {},
});
win.window = win;
const source = readFileSync(new URL('../docs/demo/fake.js', import.meta.url), 'utf8');
runInContext(source, win);

async function demo(path: string, body?: unknown): Promise<Json> {
  const res = await win.fetch(path, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
  return JSON.parse(JSON.stringify(await res.json()));
}
const answerTimers = (): void => timers.splice(0).forEach((fn) => fn());

// Every field name in an answer; array elements are merged.
function shape(value: unknown, path = '', out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((v) => {
      out.add(path + '[]');
      shape(v, path + '[]', out);
    });
  } else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      out.add(path + '.' + k);
      shape(v, path + '.' + k, out);
    }
  }
  return out;
}
const names = (value: unknown): string[] => [...shape(value)].sort();

// ---- a real dashboard on a small bus ----
const home = mkdtempSync(join(tmpdir(), 'murmur-demo-'));
const paths = getPaths(home);
const clients: MurmurClient[] = [];
let broker: Broker;
let store: Store;
let dash: Dashboard;
let owner: MurmurClient;
let key = '';
interface Ids { thread: number; message: number; long: number }
let real: Ids;

beforeAll(async () => {
  ensureHome(paths);
  store = Store.open(paths.dbPath);
  let clock = Date.now() - 2 * 86_400_000;
  const proc = new Map<number, ProcInfo>();
  const core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} }, () => clock, () => proc);
  broker = await Broker.start({ paths, store, core });
  // What murmur init does.
  store.upsertPeer('sam', null, null, true, clock);
  const connect = async (): Promise<MurmurClient> => {
    const c = await MurmurClient.connect({ socketPath: paths.socketPath, token: readToken(paths) });
    clients.push(c);
    return c;
  };
  const ask = (c: MurmurClient, msg: Record<string, unknown>): Promise<Json> => c.request(msg as never);
  const session = async (handle: string, pid: number): Promise<MurmurClient> => {
    const c = await connect();
    proc.set(pid, { ppid: 1, start: 'then', comm: 'claude' });
    await ask(c, { type: 'session', event: 'prompt', client: 'claude', cliSessionId: 'x-' + handle, host: { hostPid: pid, hostStart: 'then' }, cwd: '/home/dev/api', handle });
    return c;
  };
  const lead = await session('lead', 11);
  const checker = await session('checker', 12);
  await session('loader', 13);
  owner = await connect();
  const me = (await ask(owner, { type: 'register', clientKind: 'cli', owner: true, display: 'Sam', role: 'Owner' })).handle as string;
  await ask(owner, { type: 'groups', action: 'create', name: 'crew', members: ['lead', 'checker'] });

  core.countServed('lead', 'lookup', 40, 0, 400);
  clock += 2 * 86_400_000 - 600_000;
  const first = await ask(lead, { type: 'send', threadId: null, to: ['@crew'], body: 'Ship the limits', kind: 'decision', references: ['docs/limits.md'] });
  await ask(lead, { type: 'send', threadId: first.threadId, to: ['@crew'], body: 'Ship the new limits', kind: 'decision', supersedes: first.messageId });
  await ask(checker, { type: 'reply', messageId: first.messageId, body: 'Agree, see the limits', verdict: 'agree' });
  await ask(checker, { type: 'send', threadId: null, to: ['lead'], body: 'Which limit?', kind: 'question' });
  const toMe = await ask(lead, { type: 'send', threadId: null, to: [me], body: 'Approve the changelog', kind: 'question' });
  await ask(owner, { type: 'thread-update', threadId: toMe.threadId, state: 'resolved' });
  await ask(lead, { type: 'send', threadId: null, to: [me], body: 'Which retry limit?', kind: 'question' });
  // In the inboxes too: a group and a reference.
  await ask(owner, { type: 'groups', action: 'create', name: 'ops', members: ['loader', me] });
  await ask(lead, { type: 'send', threadId: null, to: ['@ops'], body: 'Check the queue', references: ['docs/queue.md'] });
  await ask(lead, { type: 'usage', report: { record: 'r1', model: 'opus', days: [{ day: dayOf(clock), fresh: 10, cached: 20, intro: 5 }] } });
  core.countServed('lead', 'card', 60, 20, 100);
  const long = await ask(lead, { type: 'send', threadId: null, to: ['checker'], body: 'Load run' });
  // Past the send limits on purpose: one long thread and one full inbox.
  for (let i = 0; i < 400; i += 1) {
    const m = store.appendMessage({ threadId: long.threadId, sender: 'lead', body: 'step', deliveredBody: 'step', truncated: false, refs: [], mode: 'push', isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: clock });
    store.addDeliveries(m.id, ['loader'], clock);
  }
  await ask(owner, { type: 'send', threadId: null, to: ['lead'], body: 'twice' });
  await ask(owner, { type: 'send', threadId: null, to: ['lead'], body: 'twice' }).catch(() => {});
  clock += 600_000;
  real = { thread: first.threadId, message: first.messageId, long: long.threadId };

  const access = new Access(home);
  key = (access.signIn(access.typedCode().code, 'Browser') as { key: string }).key;
  const client: DashboardClient = { request: <T>(msg: object) => owner.request<T>(msg as never) };
  dash = await startDashboard(client, { port: 0, access, busToken: readToken(paths), pollMs: 3_600_000, pingMs: 3_600_000, lookup: async () => [] });
});

afterAll(async () => {
  await dash.close();
  clients.forEach((c) => c.close());
  await broker.stop();
  store.close();
  rmSync(home, { recursive: true, force: true });
});

async function served(path: string): Promise<Json> {
  const res = await fetch('http://127.0.0.1:' + String(dash.port) + path, { headers: { authorization: 'Bearer ' + key } });
  return res.json();
}

// The demo's thread that has a replaced decision, and its longest one.
async function demoIds(): Promise<Ids> {
  const hit = (await demo('/api/search?q=limit&group=team-api')).hits.find((h: Json) => h.supersededBy !== undefined);
  const list = await demo('/api/threads?limit=50');
  // Long, but not full: a full one also says where it went on.
  const open = list.filter((t: Json) => t.messages < 500);
  return { thread: hit.threadId, message: hit.id, long: open.reduce((a: Json, b: Json) => (b.messages > a.messages ? b : a)).threadId };
}

// The service worker of the demo, without the browser around it.
const sw: Json = createContext({ URL, self: { addEventListener: () => {} } });
runInContext(readFileSync(new URL('../docs/demo/sw.js', import.meta.url), 'utf8') + '\nthis.of = { pageAt, assemble };', sw);
const file = (name: string): string => readFileSync(new URL('../dashboard/' + name, import.meta.url), 'utf8');

describe('the demo in the docs', () => {
  it.each(['overview', 'chat', 'chat/t3/m9', 'groups', 'group/crew/members', 'sessions/archived', 'session/lead', 'usage', 'health', 'settings', 'nope'])(
    'puts the document of /%s together as the dashboard does', async (path) => {
      const at = sw.of.pageAt(path);
      const mine = sw.of.assemble(file('frame.html'), file('pages/' + at.page + '.html'), at, '/');
      const theirs = await (await fetch('http://127.0.0.1:' + String(dash.port) + '/' + path)).text();
      expect(mine.replace('<script src="/fake.js"></script>\n', '')).toBe(theirs);
    });

  it('answers every route the server has', () => {
    const source = readFileSync(new URL('../src/dashboard.ts', import.meta.url), 'utf8');
    const server = new Set([...source.matchAll(/'(\/api\/[a-z/-]+)'/g)].map((m) => m[1]));
    const fake = new Set((win.murmurDemo.routes as string[]).map((r) => r.split(' ')[1]));
    expect([...fake].sort()).toEqual([...server].sort());
  });

  it('answers a route it does not know like an older broker', async () => {
    expect(await demo('/api/nothing')).toEqual({ error: { code: 'bad_request', message: 'unknown message type: nothing' } });
    await expect(win.fetch('https://example.com/')).rejects.toThrow();
  });

  it.each<[string, (i: Ids, group: string, handle: string) => string]>([
    ['threads', () => '/api/threads?limit=30'],
    ['inbox', () => '/api/inbox'],
    ['inbox of a session', (_i, _g, h) => '/api/inbox?handle=' + h],
    ['thread', (i) => '/api/thread?full=1&threadId=' + String(i.thread)],
    ['long thread', (i) => '/api/thread?full=1&threadId=' + String(i.long)],
    ['one message', (i) => '/api/thread?threadId=' + String(i.thread) + '&messageId=' + String(i.message)],
    ['thread mentions', (i) => '/api/thread?mentions=1&threadId=' + String(i.thread)],
    ['search', (_i, g) => '/api/search?q=limit&group=' + g],
    ['health', () => '/api/health'],
    ['usage', () => '/api/usage?days=14'],
    ['status', () => '/api/status'],
    ['settings', () => '/api/settings'],
    ['groups', () => '/api/groups'],
    ['access', () => '/api/access'],
    ['who', () => '/api/who?n=' + 'a'.repeat(32)],
  ])('answers %s in the shape the server answers', async (name, url) => {
    const want = await served(url(real, 'crew', name === 'inbox of a session' ? 'loader' : 'lead'));
    const got = await demo(url(await demoIds(), 'team-api', 'load-tester'));
    expect(names(got)).toEqual(names(want));
  });

  it('streams messages in the shape the server streams', async () => {
    const want = await owner.request({ type: 'tail', afterId: 0, limit: 200 } as never) as Json;
    const got: Json[] = [];
    const stream = new win.EventSource('/api/stream?t=demo');
    stream.addEventListener('message', (e: { data: string }) => got.push(JSON.parse(e.data)));
    await demo('/api/send', { to: ['api-lead'], body: 'Hello', references: ['a.md'] });
    await demo('/api/send', { to: ['@team-api'], body: 'Hello all', kind: 'fyi' });
    answerTimers();
    stream.close();
    expect(names(got)).toEqual(names(want.messages));
  });

  it('lists a group\'s own threads with who waits and what grew out of what, and those that asked it', async () => {
    const list = await demo('/api/threads?limit=200&group=team-api');
    expect(list.some((t: Json) => t.parent !== null && list.some((p: Json) => p.threadId === t.parent))).toBe(true);
    expect(list.some((t: Json) => t.asked === 'team-docs')).toBe(true);
    expect(list.some((t: Json) => t.waitsFor.length > 0)).toBe(true);
    const moved = await demo('/api/thread-update', { threadId: list[0].threadId, group: 'release' });
    expect(moved.group).toBe('release');
  });

  it.each<[string, string[], Json]>([
    ['@reviewer in the text', ['reviewer'], { tagged: ['reviewer'] }],
    ['a tag inside code', [], {}],
    ['@everyone', [], { everyone: true }],
  ])('adds whom %s names', async (what, _added, want) => {
    const body = what === 'a tag inside code' ? 'Type `@reviewer`' : what === '@everyone' ? '@everyone stop' : '@reviewer please look';
    const out = await demo('/api/send', { to: ['docs-writer'], body });
    expect({ tagged: out.tagged && want.tagged, everyone: out.everyone }).toEqual({ tagged: want.tagged, everyone: want.everyone });
  });

  it('says which tag reached nobody, and refuses only a message with nobody left', async () => {
    const sent = await demo('/api/send', { to: ['api-lead'], body: '@team look' });
    expect(sent.notes).toContain('this thread has no group: name the sessions or a group');
    expect((await demo('/api/send', { to: [], body: '@team look' })).error.message).toBe('this thread has no group: name the sessions or a group');
  });

  it('keeps the resolving of an announcement from those who only got the announcement', async () => {
    const sent = await demo('/api/send', { to: ['docs-writer'], body: '@everyone stop' });
    await demo('/api/thread-update', { threadId: sent.threadId, state: 'resolved' });
    const told = (await demo('/api/thread?full=1&threadId=' + String(sent.threadId))).messages.at(-1);
    expect(told.deliveries.map((d: Json) => d.recipient)).not.toContain('api-lead');
  });

  it('keeps what you did for the next page of the tab', async () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) };
    const page = (): Json => {
      const ctx: Json = createContext({ URL, console, document: { hidden: false }, sessionStorage: storage, setTimeout: () => 0, setInterval: () => 0, clearInterval: () => {} });
      ctx.window = ctx;
      runInContext(source, ctx);
      return ctx;
    };
    await page().fetch('/api/send', { method: 'POST', body: JSON.stringify({ to: ['api-lead'], body: 'Remember me' }) });
    const found = await (await page().fetch('/api/search?q=remember')).json();
    expect(found.hits).toHaveLength(1);
  });

  it.each<[string, Json]>([
    ['has no service workers', {}],
    ['never answers the registration', { serviceWorker: { register: () => new Promise(() => {}) } }],
  ])('says so where the browser %s', (_, navigator) => {
    const note = { textContent: 'Loading the demo.' };
    const later: Array<() => void> = [];
    const html = readFileSync(new URL('../docs/demo/app.html', import.meta.url), 'utf8');
    runInContext(/<script>([\s\S]*)<\/script>/.exec(html)![1]!, createContext({ navigator, document: { getElementById: () => note }, setTimeout: (fn: () => void) => later.push(fn) }));
    later.forEach((fn) => fn());
    expect(note.textContent).toContain('cannot run the demo');
  });

  it('tells news for a while, then is quiet', () => {
    let heard = 0;
    const stream = new win.EventSource('/api/stream?t=demo');
    stream.addEventListener('message', () => (heard += 1));
    for (let i = 0; i < 30; i += 1) {
      win.murmurDemo.tell();
    }
    stream.close();
    expect(heard).toBe(20);
  });

  it('keeps its numbers in agreement', async () => {
    const u = await demo('/api/usage?days=0');
    const sum = (rows: Json[], f: string): number => rows.reduce((n, r) => n + (r[f] ?? 0), 0);
    expect(sum(u.days, 'fresh')).toBe(sum(u.sessions, 'fresh'));
    expect(sum(u.days, 'cached')).toBe(sum(u.sessions, 'cached'));
    expect(sum(u.sessions, 'chars')).toBe(u.served.chars);
    expect(sum(u.sessions, 'left')).toBe(u.left.lookup + u.left.card + u.left.shortened - u.left.own);
    expect(u.days.filter((d: Json) => d.fresh === null)).toHaveLength(1);
    expect(u.sessions.filter((s: Json) => s.fresh === null)).toHaveLength(1);
    const h = await demo('/api/health');
    expect(h.waitingTotal).toBe(h.waiting.length);
    const peers = (await demo('/api/status')).peers;
    for (const near of h.near.sessions) {
      expect(near.backlog).toBe(peers.find((p: Json) => p.handle === near.handle).backlog);
    }
    expect(Object.values(h.near).every((list) => (list as unknown[]).length > 0)).toBe(true);
    expect(peers.filter((p: Json) => !p.isOwner)).toHaveLength(14);
    expect(peers.filter((p: Json) => p.archived)).toHaveLength(2);
    expect(await demo('/api/groups')).toHaveLength(4);
  });

  it('shows what the visitor does everywhere', async () => {
    const waiting = (await demo('/api/inbox')).threads[0];
    const asked = waiting.messages[0];
    await demo('/api/reply', { messageId: asked.id, body: 'Five.' });
    answerTimers();
    expect((await demo('/api/inbox')).threads.flatMap((t: Json) => t.messages.map((m: Json) => m.id))).not.toContain(asked.id);
    const mine = await demo('/api/send', { to: ['docs-writer'], body: 'Is it ready?' });
    answerTimers();
    const thread = await demo('/api/thread?full=1&threadId=' + String(mine.threadId));
    expect(thread.messages.map((m: Json) => m.sender)).toEqual(['sam', 'docs-writer']);
    await demo('/api/peer', { action: 'rename', handle: 'docs-writer', to: 'scribe' });
    const after = JSON.stringify([await demo('/api/threads?limit=50'), await demo('/api/thread?full=1&threadId=' + String(mine.threadId)), await demo('/api/groups'), await demo('/api/usage?days=0'), await demo('/api/health')]);
    expect(after).not.toContain('"docs-writer"');
    expect(after).toContain('"scribe"');
  });
});
