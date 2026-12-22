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
runInContext(readFileSync(new URL('../docs/demo/fake.js', import.meta.url), 'utf8'), win);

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
  return { thread: hit.threadId, message: hit.id, long: list.reduce((a: Json, b: Json) => (b.messages > a.messages ? b : a)).threadId };
}

describe('the demo in the docs', () => {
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
    for (const near of h.near.threads) {
      expect((await demo('/api/thread?threadId=' + String(near.threadId))).latestSeq + 1).toBe(near.messages);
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
