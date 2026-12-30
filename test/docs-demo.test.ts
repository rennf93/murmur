import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Access } from '../src/access.js';
import { Broker } from '../src/broker.js';
import { MurmurClient } from '../src/client.js';
import { ensureHome, getPaths, readToken } from '../src/config.js';
import { MurmurCore } from '../src/core.js';
import { WorkFile } from '../src/commits.js';
import { startDashboard } from '../src/dashboard.js';
import type { Dashboard, DashboardClient } from '../src/dashboard.js';
import type { ProcInfo } from '../src/proc.js';
import { dayOf } from '../src/protocol.js';
import { Store } from '../src/store.js';
import { fakeTool } from './fixtures/tools.js';

// The demo in the docs is the real page files with docs/demo/fake.js in front.

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// ---- the demo, loaded once ----
const timers: Array<() => void> = [];
const win: Json = createContext({
  URL,
  atob,
  console,
  document: { hidden: false },
  setTimeout: (fn: () => void) => timers.push(fn),
  setInterval: () => 0,
  clearInterval: () => {},
});
win.window = win;
const source = readFileSync(new URL('../docs/demo/fake.js', import.meta.url), 'utf8');
runInContext(source, win);
// The demo takes its tag rules from the page's own file, which a browser loads for it.
win.murmurTags = await import(new URL('../dashboard/tags.js', import.meta.url).href);
win.murmurHandoff = await import(new URL('../dashboard/handoff-text.js', import.meta.url).href);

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
  await session('runner', 14);
  owner = await connect();
  const me = (await ask(owner, { type: 'register', clientKind: 'cli', owner: true, dashboard: true, display: 'Sam', role: 'Owner' })).handle as string;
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
  await ask(lead, { type: 'send', threadId: null, to: ['@ops'], body: 'Drain the queue', kind: 'action', newThread: true, references: ['docs/queue.md'] });
  await ask(owner, { type: 'send', threadId: null, to: ['lead'], body: 'twice' });
  await ask(owner, { type: 'send', threadId: null, to: ['lead'], body: 'twice' }).catch(() => {});
  const long = await ask(lead, { type: 'send', threadId: null, to: ['checker'], body: 'Load run' });
  // A thread that was full, and the one it goes on in.
  const full = await ask(checker, { type: 'send', threadId: null, to: ['runner'], topic: 'Old limits', body: 'The old limits' });
  const next = store.createThread('checker', clock, { threadId: full.threadId, name: 'Old limits' });
  store.appendMessage({ threadId: next, sender: 'checker', body: 'More limits', deliveredBody: 'More limits', truncated: false, refs: [], mode: 'push', isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: clock });
  // Past the send limits on purpose: one long thread and one full inbox.
  for (let i = 0; i < 400; i += 1) {
    const m = store.appendMessage({ threadId: long.threadId, sender: 'lead', body: 'step', deliveredBody: 'step', truncated: false, refs: [], mode: 'push', isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: clock });
    store.addDeliveries(m.id, ['loader'], clock);
  }
  clock += 600_000;
  // Now, not ten minutes ago: just after midnight that was another day.
  await ask(lead, { type: 'usage', report: { record: 'r1', model: 'opus', days: [{ day: dayOf(clock), fresh: 10, cached: 20, intro: 5, compactions: 1 }], context: 900 } });
  core.countServed('lead', 'card', 60, 20, 100);
  await ask(owner, { type: 'groups', action: 'starters', name: 'crew', starters: 'owner' });
  await ask(owner, { type: 'groups', action: 'about', name: 'crew', description: 'The limits', note: 'Tests first' });
  await ask(owner, { type: 'thread-update', threadId: first.threadId, purpose: 'Limits for every key', note: 'Ask before a change' });
  real = { thread: first.threadId, message: first.messageId, long: long.threadId };
  // As the assistant leaves a thread: a title, a theme and a line in its log, and what the call cost.
  store.assistantChange(first.threadId, { at: clock, model: 'haiku', titleWas: null, title: 'Changelog approval', theme: 'Release', group: null });
  store.assistantCall({ at: clock, provider: 'claude', model: 'haiku', threads: 1, tokens: 900, ms: 5, error: null });
  // As a report of the lead's session leaves a commit, with a verdict and what was asked about it before.
  new WorkFile(home).update((s) => { s.commits = true; });
  broker.commits.reload();
  await broker.commits.filled;
  const named = await ask(lead, { type: 'send', threadId: null, to: ['checker'], body: 'Ship 4f2a9c1?', kind: 'question' });
  await ask(checker, { type: 'reply', messageId: named.messageId, body: 'AGREE', verdict: 'agree' });
  const sha = '4f2a9c1'.padEnd(40, '0');
  store.saveCommits([{ repo: 'acme/rocket', sha, title: 'Add the limit', at: clock, branch: 'main', files: ['a.ts'], filesTotal: 1, checkpoint: 'c1', sessions: ['x-lead'], fresh: 1, cached: 2, github: true }], null);
  store.saveOpenPoints('acme/rocket', sha, { model: 'haiku', at: clock, tokens: 5, open: ['a'], dropped: ['b'] });

  const access = new Access(home);
  key = (access.signIn(access.typedCode().code, 'Browser') as { key: string }).key;
  const client: DashboardClient = { request: <T>(msg: object) => owner.request<T>(msg as never) };
  // The demo's rail has the entry, so the server must find the command.
  const bin = join(home, 'bin');
  mkdirSync(bin);
  fakeTool(bin, 'entire', '');
  dash = await startDashboard(client, { port: 0, access, busToken: readToken(paths), pollMs: 3_600_000, pingMs: 3_600_000, lookup: async () => [], entire: { env: { PATH: bin }, dirs: [] } });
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
  // A case answers only what it queued itself: hundreds of sends elsewhere each leave an answer waiting.
  beforeEach(() => { timers.length = 0; });

  it.each(['overview', 'chat', 'chat/t3/m9', 'groups', 'group/crew/members', 'sessions/archived', 'session/lead', 'usage', 'health', 'settings', 'search', 'map', 'map/@crew', 'entire', 'entire/review/ada/harbor/83', 'nope'])(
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

  it('keeps files in the page, with one picture and one text on its messages', async () => {
    const bytes = new TextEncoder().encode('an invented note');
    const sent = await (await win.fetch('/api/files?name=a.txt', { method: 'POST', body: bytes })).json();
    expect(sent.file).toMatchObject({ name: 'a.txt', type: 'text/plain', size: 16 });
    const { messageId, threadId } = await demo('/api/send', { to: ['reviewer'], body: 'with a file', files: [sent.file.id] });
    const view = await demo('/api/thread?threadId=' + String(threadId) + '&full=1');
    expect(view.messages.find((m: Json) => m.id === messageId).files).toEqual([JSON.parse(JSON.stringify(sent.file))]);
    for (const [id, type] of [[1, 'image/png'], [2, 'text/plain']]) {
      const got = await win.fetch('/api/files/' + String(id));
      expect([got.status, (await got.arrayBuffer()).byteLength > 0, type]).toEqual([200, true, type]);
    }
    expect((await win.fetch('/api/files/99')).status).toBe(404);
  });

  it('answers a route it does not know like an older broker', async () => {
    expect(await demo('/api/nothing')).toEqual({ error: { code: 'bad_request', message: 'unknown message type: nothing' } });
    await expect(win.fetch('https://example.com/')).rejects.toThrow();
  });

  it.each<[string, (i: Ids, group: string, handle: string) => string]>([
    ['threads', () => '/api/threads?limit=30'],
    ['threads with a word', () => '/api/threads?limit=30&text=limit&words=limit'],
    ['inbox', () => '/api/inbox'],
    ['inbox of a session', (_i, _g, h) => '/api/inbox?handle=' + h],
    ['thread', (i) => '/api/thread?full=1&threadId=' + String(i.thread)],
    ['long thread', (i) => '/api/thread?full=1&threadId=' + String(i.long)],
    ['one message', (i) => '/api/thread?threadId=' + String(i.thread) + '&messageId=' + String(i.message)],
    ['thread mentions', (i) => '/api/thread?mentions=1&threadId=' + String(i.thread)],
    ['thread by its starting messages', (i) => '/api/thread?roots=1&threadId=' + String(i.thread)],
    ['thread from one conversation', (i) => '/api/thread?threadId=' + String(i.thread) + '&root=' + String(i.message)],
    ['search', (_i, g) => '/api/search?q=limit&group=' + g],
    ['health', () => '/api/health'],
    ['usage', () => '/api/usage?days=14'],
    ['usage of one day', () => '/api/usage?days=14&day=' + dayOf(Date.now())],
    ['usage of one session', (_i, _g, h) => '/api/usage?days=14&session=' + h],
    ['behind a usage number of messages', () => '/api/usage?days=14&of=asked'],
    ['paged search', () => '/api/search?q=limit*&offset=0&limit=50'],
    ['map', () => '/api/map?since=0'],
    ['map of one session', (_i, _g, h) => '/api/map?since=0&session=' + h],
    ['map of one group', (_i, g) => '/api/map?since=0&group=' + g],
    ['status', () => '/api/status'],
    ['the assistant', () => '/api/assistant'],
    ['the switches for commits', () => '/api/work'],
    ['the handoff of a session', (_i, _g, h) => '/api/handoff?session=' + h],
    ['the handoff of a thread', (i) => '/api/handoff?thread=' + String(i.thread)],
    ['the handoff of a group', (_i, g) => '/api/handoff?group=' + g],
    ['the commits of a session', (_i, _g, h) => '/api/commits?session=' + (h === 'lead' ? h : 'api-builder')],
    ['settings', () => '/api/settings'],
    ['groups', () => '/api/groups'],
    ['access', () => '/api/access'],
    ['who', () => '/api/who?n=' + 'a'.repeat(32)],
  ])('answers %s in the shape the server answers', async (name, url) => {
    const want = await served(url(real, 'crew', name === 'inbox of a session' ? 'loader' : 'lead'));
    // Only the demo's messages carry files; the bus here has none.
    const got = JSON.parse(JSON.stringify(await demo(url(await demoIds(), 'team-api', 'load-tester')),
      (k, v: Json) => (k === 'files' && v?.[0]?.size !== undefined ? undefined : k === 'attached' ? [] : v)));
    // A paged search keys its threads by id, and the ids differ: compare what one holds.
    const flat = (v: Json): Json => (v.threads === undefined ? v : { ...v, threads: Object.values(v.threads) });
    // Which threads have a title differs from bus to bus; their fields have a case of their own.
    const titled = /\.(title|titleBy|theme|undo)$/;
    // A cost is told only with the assistant on.
    const kept = (v: Json): string[] => names(flat(v)).filter((n) => !(/thread|inbox|message/.test(name) && titled.test(n))
      && !(name.startsWith('the handoff') && n === '.cost'));
    expect(kept(got)).toEqual(kept(want));
  });

  it('holds what the chat page draws: a channel with two questions, a busy thread and a handoff', async () => {
    const list = await demo('/api/threads?limit=200');
    const channel = list.find((t: Json) => t.direct === 'schema-check');
    const at = '/api/thread?roots=1&threadId=';
    const rows = await demo(at + String(channel.threadId));
    expect(rows.roots.filter((r: Json) => r.waitsFor.includes('sam'))).toHaveLength(2);
    expect((await demo('/api/inbox')).waits.filter((w: Json) => w.conversation < 0 && rows.roots.some((r: Json) => r.id === w.root))).toHaveLength(2);
    expect(rows.earlier.map((t: Json) => Object.keys(t).sort())).toEqual(Array(2).fill(['first', 'lastAt', 'messages', 'threadId']));

    const busy = list.find((t: Json) => t.name === 'Release checklist');
    expect(busy).toMatchObject({ purpose: expect.any(String), note: expect.any(String) });
    const whole = await demo(at + String(busy.threadId));
    expect(whole).toMatchObject({ messages: [], moreRoots: 0 });
    expect(whole.roots).toHaveLength(30);
    const long = whole.roots.find((r: Json) => r.replies === 12);
    expect((await demo('/api/thread?threadId=' + String(busy.threadId) + '&root=' + String(long.id))).messages).toHaveLength(13);
    const older = await demo(at + String(busy.threadId) + '&before=' + String(long.seq));
    expect(older.roots.every((r: Json) => r.seq < long.seq)).toBe(true);
    expect((await demo('/api/thread?threadId=' + String(channel.threadId) + '&root=' + String(long.id))).error.code).toBe('bad_request');

    const part = list.find((t: Json) => t.name === 'Soak test' && t.messages < 500);
    expect((await demo(at + String(part.threadId))).handoff).toMatch(/^Handoff of t\d+/);
    const soak = list.find((t: Json) => t.name === 'Soak test' && t.messages === 500);
    expect((await demo(at + String(soak.threadId)))).toMatchObject({ moreRoots: 460, continuedBy: part.threadId });
  });

  it('keeps a purpose and a note, and puts what the owner writes to one session in its channel', async () => {
    const thread = (await demo('/api/threads?limit=200')).find((t: Json) => t.direct === 'load-tester').threadId;
    expect(await demo('/api/thread-update', { threadId: thread, purpose: 'Load runs', note: 'At night' })).toMatchObject({ purpose: 'Load runs', note: 'At night' });
    expect(await demo('/api/thread-update', { threadId: thread, purpose: null, note: null })).not.toHaveProperty('note');
    expect((await demo('/api/thread-update', { threadId: thread, note: 'x'.repeat(501) })).error.code).toBe('bad_request');
    expect((await demo('/api/send', { to: ['load-tester'], body: 'One more run' })).threadId).toBe(thread);
    answerTimers();
  });

  it('gives a titled thread the fields the server gives it', async () => {
    const titled = async (ask: (path: string) => Promise<Json>): Promise<string[]> => {
      const list = await ask('/api/threads?limit=200');
      return names(list.filter((t: Json) => t.title !== undefined && t.theme !== undefined).map(({ title, titleBy, theme, undo, label }: Json) => ({ title, titleBy, theme, undo, label })));
    };
    expect(await titled(demo)).toEqual(await titled(served));
  });

  it('gives the Entire setup in the shape the server gives it', async () => {
    // The words are read from the user's folder.
    vi.stubEnv('HOME', home);
    mkdirSync(join(home, '.config', 'entire'), { recursive: true });
    writeFileSync(join(home, '.config', 'entire', 'settings.json'), JSON.stringify({ user_redaction: { all: { custom_redactions: { 'murmur-1': '(?i)falcon' } } } }));
    const repo = { shared: '/r/.git', name: 'r', dir: '/r', place: 'private', remote: 'github:acme/points', since: 1 };
    writeFileSync(join(home, 'entire.json'), JSON.stringify({ mode: 'record', repos: [repo] }));
    const last = { at: 1, waiting: 1, held: 1, kinds: ['one of your words'], uploaded: 0, changed: 0, failed: 0 };
    writeFileSync(join(home, 'entire-state.json'), JSON.stringify({ uploads: { [repo.shared]: last } }));
    // A session in a checkout that is not picked.
    const cwd = join(home, 'other');
    mkdirSync(join(cwd, '.git'), { recursive: true });
    const asked = vi.spyOn(MurmurClient.prototype, 'request').mockResolvedValue({ peers: [{ cwd, machine: hostname(), lastActivityAgeMs: 0 }] });
    try {
      expect(names(await demo('/api/entire'))).toEqual(names(await served('/api/entire')));
    } finally {
      asked.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('gives one commit in the shape the server gives it', async () => {
    const want = await served('/api/commit?repo=acme%2Frocket&sha=' + '4f2a9c1'.padEnd(40, '0'));
    const first = (await demo('/api/commits?session=api-builder')).commits[0];
    const got = await demo('/api/commit?repo=' + encodeURIComponent(first.repo) + '&sha=' + String(first.sha));
    // The server asks what it costs only with the assistant on; a verdict on several commits says so.
    const kept = (v: Json): string[] => names(v).filter((n) => !/\.(cost|why|several)$/.test(n));
    expect(kept(got)).toEqual(kept(want));
  });

  it('titles threads in the demo, and takes a change back', async () => {
    const view = await demo('/api/assistant');
    expect([view.on, view.provider, view.model, view.limit]).toEqual([true, 'claude', 'haiku', 50_000]);
    expect(view.changes.filter((c: Json) => c.undoneAt !== null)).toHaveLength(1);
    const filed = view.changes.find((c: Json) => c.groupNow !== null);
    const read = async (): Promise<Json> => demo('/api/thread?full=1&threadId=' + String(filed.threadId));
    expect(await read()).toMatchObject({ title: filed.title, label: filed.title, titleBy: 'assistant', undo: filed.id, group: filed.groupNow });
    expect(await demo('/api/assistant/undo', { change: filed.id })).toEqual({ undone: true });
    const back = await read();
    expect([back.title, back.label, back.group]).toEqual([undefined, back.name, null]);
    expect(await demo('/api/assistant/undo', { change: filed.id })).toEqual({ undone: false });
  });

  it('changes the demo assistant as the server would', async () => {
    expect(await demo('/api/assistant', { provider: 'local', model: 'qwen3-30b' })).toMatchObject({ provider: 'local', address: null });
    expect(await demo('/api/assistant/models', { provider: 'local' })).toEqual({ reason: 'give the address of the server first' });
    expect(await demo('/api/assistant/try', {})).toEqual({ ok: false, reason: 'give the address of the server first' });
    expect((await demo('/api/assistant', { limit: 0 })).error.code).toBe('bad_request');
    expect(await demo('/api/assistant', { address: 'http://pc.lan:8080/' })).toMatchObject({ address: 'http://pc.lan:8080' });
    expect((await demo('/api/assistant/models', { provider: 'local' })).models.length).toBeGreaterThan(0);
    expect((await demo('/api/assistant', { key: 'a b' })).error.code).toBe('bad_request');
    expect((await demo('/api/assistant', { key: 'typed' })).hasKey).toBe(true);
    expect((await demo('/api/assistant', { address: 'http://nas.lan' })).hasKey).toBe(false);
    await demo('/api/assistant', { provider: 'claude', model: 'haiku' });
    const before = (await demo('/api/assistant')).used;
    const tried = await demo('/api/assistant/try', {});
    expect([tried.threads.length, (await demo('/api/assistant')).used]).toEqual([3, before + tried.tokens]);
    const own = (await demo('/api/assistant/models', { provider: 'hummin' })).models.at(-1);
    expect(await demo('/api/assistant', { provider: 'hummin', model: own, limit: 1 })).toMatchObject({ local: true });
    expect((await demo('/api/assistant/try', {})).ok).toBe(true);
    expect((await demo('/api/assistant')).used).toBe(before + tried.tokens);
  });

  it('answers for commits in the demo: of a thread, a session or a hash, and what stayed open', async () => {
    const mine = await demo('/api/commits?session=api-builder');
    expect(mine.commits.map((c: Json) => [c.earlier, c.sessions.length, c.fresh > 0])).toEqual([[0, 2, true], [2, 1, true]]);
    const [first] = mine.commits;
    expect((await demo('/api/commits?thread=' + String(first.threads[0].threadId))).commits).toContainEqual({ ...first, named: true });
    // That thread has one more its sessions made meanwhile, listed after.
    expect((await demo('/api/commits?thread=' + String(first.threads[0].threadId))).commits.map((c: Json) => c.named)).toEqual([true, undefined]);
    const bare = (await demo('/api/commits?hash=9d17c4e')).commits[0];
    const at = (c: Json): string => '/api/commit?repo=' + encodeURIComponent(c.repo) + '&sha=' + String(c.sha);
    expect([bare.checkpoint, (await demo(at(bare))).cost]).toEqual([null, undefined]);
    expect(await demo('/api/commit/open', { repo: bare.repo, sha: bare.sha })).toMatchObject({ ok: false });
    expect((await demo(at(first))).points.open).toHaveLength(1);
    const second = mine.commits[1];
    const got = await demo('/api/commit/open', { repo: second.repo, sha: second.sha });
    expect((await demo(at(second))).points).toEqual(got.points);
  });

  it('keeps the switches for commits in the demo, and searches further only where one is on', async () => {
    const lines = async (): Promise<number> => (await demo('/api/deeper', { query: 'limit' })).lines.length;
    expect(await lines()).toBe(1);
    expect(await demo('/api/work', { online: true })).toMatchObject({ commits: true, brain: true, online: true, here: true, known: 4 });
    expect(await lines()).toBe(2);
    await demo('/api/work', { commits: false, brain: false, online: false });
    expect([await lines(), (await demo('/api/commits?session=api-builder')).commits]).toEqual([0, []]);
    await demo('/api/work', { commits: true, brain: true });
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

  const thread = async (id: number): Promise<Json> => demo('/api/thread?full=1&threadId=' + String(id));

  it('goes on in a new thread when the one written to is full', async () => {
    const full = (await demo('/api/threads?limit=200&text=soak')).find((t: Json) => t.messages >= 500);
    const first = await demo('/api/send', { to: ['api-builder'], threadId: full.threadId, body: 'One more round' });
    expect(first.threadId).not.toBe(full.threadId);
    expect((await thread(full.threadId)).latestSeq).toBe(499);
    const grown = await demo('/api/send', { to: ['api-builder'], body: 'Fill', topic: 'x' });
    for (let i = 0; i < 499; i += 1) await demo('/api/send', { to: ['api-builder'], threadId: grown.threadId, body: 'fill ' + String(i) });
    const next = await demo('/api/send', { to: ['api-builder'], threadId: grown.threadId, body: 'Past the end' });
    expect((await thread(next.threadId)).continues).toBe(grown.threadId);
    expect((await thread(grown.threadId)).continuedBy).toBe(next.threadId);
  });

  it.each<[string, string, Json]>([
    ['a session in the text', '@reviewer please look', { tagged: ['reviewer'] }],
    ['an archived session', '@old-importer back to work', { tagged: ['old-importer'] }],
    ['inside an unclosed fence', '~~~\n@reviewer', {}],
    ['inside code', 'Type `@reviewer`', {}],
    ['@everyone', '@everyone stop', { everyone: true }],
  ])('adds whom a tag reaches: %s', async (_, body, want) => {
    const out = await demo('/api/send', { to: ['docs-writer'], body });
    expect({ tagged: out.tagged, everyone: out.everyone }).toEqual({ tagged: want.tagged, everyone: want.everyone });
    // A message brings an archived session back: put it away again for the tests after this one.
    if (body.startsWith('@old-importer')) await demo('/api/peer', { action: 'archive', handles: ['old-importer'] });
  });

  it('takes a session out of a thread, as the broker does, until you name it or add it back', async () => {
    const { threadId } = await demo('/api/send', { to: ['api-lead', 'reviewer'], body: 'Between us three' });
    const change = (left: boolean): Promise<Json> => demo('/api/thread-update', { threadId, handle: 'reviewer', left });
    const reached = async (to: string[], body: string): Promise<string[]> =>
      (await demo('/api/send', { to, threadId, body })).deliveries.map((d: Json) => d.recipient);
    expect((await change(true)).left).toEqual([{ handle: 'reviewer', removed: true }]);
    await change(true);
    const seen = await thread(threadId);
    expect(seen.messages.map((m: Json) => m.body)).toEqual(['Between us three', 'Removed reviewer from this thread.']);
    expect((await demo('/api/threads?limit=1'))[0].participants).toEqual(['api-lead', 'sam']);
    expect((await demo('/api/send', { to: [], threadId, body: '@everyone lunch' })).everyone).toBe(true);
    expect((await thread(threadId)).left).toHaveLength(1);
    const again = await demo('/api/reply', { messageId: seen.messages[0].id, body: 'I meant four' });
    expect(again.recipients).toEqual(['api-lead']);
    expect((await change(false)).left).toBeUndefined();
    await change(true);
    expect(await reached(['reviewer'], 'Come back')).toEqual(['reviewer']);
    expect((await thread(threadId)).left).toBeUndefined();
  });

  it('says to everyone on the card as it arrives', async () => {
    const got: Json[] = [];
    const stream = new win.EventSource('/api/stream?t=demo');
    stream.addEventListener('message', (e: { data: string }) => got.push(JSON.parse(e.data)));
    await demo('/api/send', { to: [], body: '@everyone news' });
    stream.close();
    expect(got[0].everyone).toBe(true);
  });

  it('keeps the people of a thread when an announcement comes later', async () => {
    const own = await demo('/api/send', { to: ['api-lead'], body: 'Between us' });
    await demo('/api/send', { to: ['api-lead'], threadId: own.threadId, body: '@everyone lunch' });
    const listed = async (q: string): Promise<Json> => (await demo('/api/threads?limit=200' + q)).find((t: Json) => t.threadId === own.threadId);
    expect((await listed('')).participants).toEqual(['api-lead', 'sam']);
    // Whoever heard it still finds the thread by name, as the broker answers.
    expect(await listed('&participant=reviewer')).toBeDefined();
    const all = await demo('/api/send', { to: [], body: '@everyone news' });
    expect((await demo('/api/threads?limit=1'))[0].participants.length).toBeGreaterThan(3);
    expect((await demo('/api/threads?limit=1'))[0].threadId).toBe(all.threadId);
  });

  it('counts an announcement as asking no other group', async () => {
    const own = (await demo('/api/threads?limit=200&group=release')).find((t: Json) => t.group === 'release');
    const asked = async (): Promise<string[]> => (await Promise.all(['team-api', 'team-docs', 'team-data'].map(async (g) =>
      (await demo('/api/threads?limit=200&group=' + g)).some((t: Json) => t.threadId === own.threadId) ? [g] : []))).flat();
    const before = await asked();
    await demo('/api/send', { to: [], threadId: own.threadId, body: '@everyone lunch' });
    expect(await asked()).toEqual(before);
  });

  it('names the writers of a thread that began with an announcement, and of no other', async () => {
    const all = await demo('/api/send', { to: [], body: '@everyone news' });
    await demo('/api/send', { to: ['api-lead'], threadId: all.threadId, body: 'Say yes' });
    answerTimers();
    expect((await thread(all.threadId)).writers).toEqual(['api-lead', 'sam']);
    const own = await demo('/api/send', { to: ['api-lead'], body: 'Between us' });
    expect(await thread(own.threadId)).not.toHaveProperty('writers');
  });

  it('records a group tag of the text, so the thread is asked of that group', async () => {
    const sent = await demo('/api/send', { to: ['api-lead'], body: 'Ask @team-docs about this' });
    expect((await thread(sent.threadId)).messages[0].groups).toEqual(['team-docs']);
    expect((await demo('/api/threads?limit=200&group=team-docs')).map((t: Json) => t.threadId)).toContain(sent.threadId);
  });

  it('gives a thread begun by an announcement to nobody named no group', async () => {
    const sent = await demo('/api/send', { to: [], body: '@everyone news' });
    expect((await thread(sent.threadId)).group).toBeNull();
  });

  it('matches a topic in any case and spacing', async () => {
    const one = await demo('/api/send', { to: ['@team-api'], body: 'First', topic: 'Cursor paging' });
    const two = await demo('/api/send', { to: ['@team-api'], body: 'Second', topic: 'cursor  PAGING' });
    expect(two.threadId).toBe(one.threadId);
  });

  it('adds no notice to a resolved thread that holds only an announcement', async () => {
    const sent = await demo('/api/send', { to: [], body: '@everyone rest' });
    await demo('/api/thread-update', { threadId: sent.threadId, state: 'resolved' });
    expect((await thread(sent.threadId)).messages.map((m: Json) => m.body)).toEqual(['@everyone rest']);
  });

  it('says which tag reached nobody, and refuses only a message with nobody left', async () => {
    const sent = await demo('/api/send', { to: ['api-lead'], body: '@team look' });
    expect(sent.notes).toContain('@team reached nobody: this thread has no group');
    expect((await demo('/api/send', { to: [], body: '@team look' })).error.message).toBe('@team reached nobody: this thread has no group');
  });

  it('keeps what you did for the next page of the tab', async () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) };
    const page = (): Json => {
      const ctx: Json = createContext({ URL, atob, console, document: { hidden: false }, sessionStorage: storage, setTimeout: () => 0, setInterval: () => 0, clearInterval: () => {} });
      ctx.window = ctx;
      runInContext(source, ctx);
      ctx.murmurTags = win.murmurTags;
      return ctx;
    };
    await page().fetch('/api/send', { method: 'POST', body: JSON.stringify({ to: ['api-lead'], body: 'Remember me' }) });
    const found = await (await page().fetch('/api/search?q=remember')).json();
    expect(found.hits).toHaveLength(1);
  });

  const script = (path: string): string => readFileSync(new URL('../docs/demo/' + path, import.meta.url), 'utf8');
  /** Runs app.html as the browser at `search` would; gives the address it goes to, or what it says. */
  async function loader(navigator: Json, search = ''): Promise<{ went: string[]; said: string }> {
    const note = { textContent: 'Loading the demo.' };
    const went: string[] = [];
    const later: Array<() => void> = [];
    runInContext(/<script>([\s\S]*)<\/script>/.exec(script('app.html'))![1]!, createContext({ navigator, URLSearchParams,
      location: { search, replace: (to: string) => went.push(to) }, document: { getElementById: () => note }, setTimeout: (fn: () => void) => later.push(fn) }));
    await new Promise((done) => setImmediate(done));
    if (!went.length) later.forEach((fn) => fn());
    return { went, said: note.textContent };
  }
  const works = { serviceWorker: { register: async () => {}, ready: Promise.resolve() } };

  it.each<[string, Json]>([
    ['has no service workers', {}],
    ['never answers the registration', { serviceWorker: { register: () => new Promise(() => {}) } }],
  ])('says so where the browser %s', async (_, navigator) => {
    expect((await loader(navigator)).said).toContain('cannot run the demo');
  });

  it.each([
    ['', './overview'],
    ['?to=chat%2Ft180%2Fm6101', './chat/t180/m6101'],
    ['?to=%2F%2Fexample.com', './//example.com'],
  ])('goes on from the folder with "%s" to %s', async (search, to) => {
    expect((await loader(works, search)).went).toEqual([to]);
  });

  it.each([
    ['/murmur/demo/app/chat/t180', '', ['/murmur/demo/app/?to=chat%2Ft180']],
    ['/demo/app/settings', '#code=1', ['/demo/app/?to=settings%23code%3D1']],
    ['/murmur/reference/nothing', '', []],
  ])('sends the lost address %s of the site back into the demo', (pathname, hash, to) => {
    const went: string[] = [];
    runInContext(script('404.js'), createContext({ location: { pathname, search: '', hash, replace: (at: string) => went.push(at) } }));
    expect(went).toEqual(to);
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

  it('pages a search, marks the words and says when no message has them all', async () => {
    const all = await demo('/api/search?q=limit*&offset=0&limit=50');
    const next = await demo('/api/search?q=limit*&offset=2&limit=2');
    expect([next.total, next.hits]).toEqual([all.total, all.hits.slice(2, 4)]);
    expect(all.hits[0].snippet.toLowerCase()).toContain('\u0002limit\u0003');
    expect(Object.keys(all.threads).map(Number).sort()).toEqual([...new Set(all.hits.map((h: Json) => h.threadId))].sort());
    expect(all.any).toBeUndefined();
    expect((await demo('/api/search?q=limit+zebra&offset=0')).any).toBe(true);
    expect((await demo('/api/search?q=&offset=0&sender=sam&limit=50')).total).toBeGreaterThan(0);
  });

  it('draws the map from the same messages, without the archived', async () => {
    const m = await demo('/api/map?since=0');
    const known = new Set((await demo('/api/status')).peers.filter((p: Json) => !p.archived).map((p: Json) => p.handle));
    const named = [...m.sessions.map((s: Json) => s.handle), ...m.pairs.flatMap((p: Json) => [p.a, p.b]), ...m.threads.flatMap((t: Json) => t.participants)];
    expect(named.filter((h: string) => !known.has(h))).toEqual([]);
    for (const t of (await demo('/api/map?since=0&group=team-api')).threads) expect(m.threads).toContainEqual(t);
    const lead = await demo('/api/map?since=0&session=api-lead');
    expect(lead.threadsTotal).toBe(m.sessions.find((s: Json) => s.handle === 'api-lead').threads);
  });

  it('counts one day and one session as parts of the period', async () => {
    const period = await demo('/api/usage?days=14');
    const day = period.days[13];
    const one = await demo('/api/usage?days=14&day=' + day.day);
    expect([one.day, one.days, one.other]).toEqual([day.day, [day], null]);
    const row = period.sessions.find((s: Json) => s.handle === 'api-lead');
    const mine = await demo('/api/usage?days=14&session=api-lead');
    expect([mine.handle, mine.sessions]).toEqual(['api-lead', [row]]);
    expect(period.versus.found).toBe(period.sessions.reduce((n: number, s: Json) => n + s.parts.found, 0));
    const undelivered = (await demo('/api/health')).undelivered;
    expect(undelivered.list.reduce((n: number, u: Json) => n + u.messages, 0)).toBe(undelivered.messages);
  });

  it.each(['', '&session=api-lead', '&session=reviewer', '&group=team-api'])('opens behind each usage number what it counted, with "%s"', async (view) => {
    const { versus, other } = await demo('/api/usage?days=14' + view);
    for (const of of ['tools', 'copies', 'quiet', 'waited', 'asked', 'once', 'last50', 'whole']) {
      const { rows, total } = await demo('/api/usage?days=14&of=' + of + view);
      expect([of, rows.length]).toEqual([of, Math.min(total, 8)]);
      // waited and asked count messages, the others add up their rows, of which an answer holds eight.
      const sum = rows.reduce((n: number, r: Json) => n + r.n, 0);
      const page = { ...versus, ...other }[of];
      if (of === 'waited' || of === 'asked') expect([of, total]).toEqual([of, page]);
      else if (of !== 'copies' && total <= 8) expect([of, sum]).toEqual([of, page]);
      else expect(sum).toBeLessThanOrEqual(page);
      if (view === '') expect(total).toBeGreaterThan(0);
    }
  });

  it('counts in a week of a group the messages of its own threads', async () => {
    const since = Date.now() - 7 * 86_400_000;
    for (const g of await demo('/api/groups?detail=1')) {
      const own = (await demo('/api/threads?limit=200&group=' + g.name)).filter((t: Json) => t.group === g.name);
      // One answer holds at most 101 messages around a place in the thread.
      const pages = own.flatMap((t: Json) => Array.from({ length: Math.ceil(t.messages / 101) }, (_, i) =>
        demo('/api/thread?radius=50&threadId=' + String(t.threadId) + '&around=' + String(50 + 101 * i))));
      const messages = (await Promise.all(pages)).flatMap((t: Json) => t.messages);
      expect([g.name, g.week]).toEqual([g.name, messages.filter((m: Json) => m.createdAt >= since).length]);
    }
  });

  it('waits and counts decisions in a group as the broker does', async () => {
    for (const g of await demo('/api/groups?detail=1')) {
      const list = await demo('/api/threads?limit=200&filter=waiting&group=' + g.name);
      const all = await Promise.all(list.map((t: Json) => thread(t.threadId)));
      expect(all.filter((t: Json) => !t.messages.some((m: Json) => ['question', 'action', 'blocker'].includes(m.kind)))).toEqual([]);
      const found = (await demo('/api/search?kinds=decision,pivot&current=1&group=' + g.name)).hits;
      expect([g.name, g.waiting, g.decisions]).toEqual([g.name, list.length, found.length]);
    }
  });

  it('has a group only you start threads in, and sets another', async () => {
    const set = async (): Promise<Json[]> => (await demo('/api/groups')).filter((g: Json) => g.starters === 'owner').map((g: Json) => g.name);
    expect(await set()).toEqual(['team-data']);
    await demo('/api/groups', { action: 'starters', name: 'team-docs', starters: 'owner' });
    expect(await set()).toEqual(['team-docs', 'team-data']);
    await demo('/api/groups', { action: 'starters', name: 'team-docs', starters: 'all' });
    expect(await set()).toEqual(['team-data']);
  });

  it('keeps pins, newest first, in the shape the server answers, and marks the pinned message', async () => {
    const mine = await demoIds();
    const pin = async (body: Json): Promise<Json> => (await demo('/api/pin', body)).pins;
    for (const id of [{ threadId: real.thread }, { messageId: real.message }]) await owner.request({ type: 'pin', ...id, on: true } as never);
    await pin({ threadId: mine.thread, on: true });
    await pin({ messageId: mine.message, on: true });
    const got = await demo('/api/pins');
    // Which threads have a title differs from bus to bus.
    const kept = (v: Json): string[] => names(v).filter((n) => !/\.(title|titleBy|theme|undo)$/.test(n));
    expect(kept(got)).toEqual(kept(await served('/api/pins')));
    expect(got.pins.map((p: Json) => [p.threadId, p.message?.id])).toEqual([[mine.thread, mine.message], [mine.thread, undefined]]);
    const view = await demo('/api/thread?full=1&threadId=' + String(mine.thread));
    expect(view.messages.filter((m: Json) => m.pinned).map((m: Json) => m.id)).toEqual([mine.message]);
    await pin({ messageId: mine.message, on: true }); // twice is once
    await pin({ messageId: mine.message, on: false });
    expect(await pin({ threadId: mine.thread, on: false })).toEqual([]);
    for (const id of [{ threadId: real.thread }, { messageId: real.message }]) await owner.request({ type: 'pin', ...id, on: false } as never);
  });

  it.each<[Json, string]>([
    [{ on: true, threadId: 1, messageId: 2 }, 'bad_request'], [{ threadId: 1 }, 'bad_request'],
    [{ messageId: 1, on: true }, 'unknown_message'], [{ threadId: 1, on: true }, 'unknown_thread'],
  ])('refuses the pin %j', async (body, code) => {
    expect((await demo('/api/pin', body)).error.code).toBe(code);
  });

  it('changes what a group is for, and takes it away', async () => {
    const of = async (body: Json): Promise<Json> => {
      const res = await demo('/api/groups', { action: 'about', name: 'team-data', ...body });
      const g = res.error ? res.error.code : res.find((x: Json) => x.name === 'team-data');
      return res.error ? g : [g.description, g.note];
    };
    expect(await of({ description: 'The reports', note: 'Ask\nfirst' })).toEqual(['The reports', 'Ask\nfirst']);
    expect(await of({ description: 'two\nlines' })).toBe('bad_request');
    expect(await of({ note: 7 })).toBe('bad_request');
    expect(await of({ description: null, note: null })).toEqual([undefined, undefined]);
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
    // The same channel every time, and it goes with a rename.
    expect(thread.direct).toBe('docs-writer');
    expect(thread.messages.slice(-2).map((m: Json) => m.sender)).toEqual(['sam', 'docs-writer']);
    await demo('/api/peer', { action: 'rename', handle: 'docs-writer', to: 'scribe' });
    const after = JSON.stringify([await demo('/api/threads?limit=50'), await demo('/api/thread?full=1&threadId=' + String(mine.threadId)), await demo('/api/groups'), await demo('/api/usage?days=0'), await demo('/api/health')]);
    expect(after).not.toContain('"docs-writer"');
    expect(after).toContain('"scribe"');
    await demo('/api/peer', { action: 'rename', handle: 'sam', to: 'alex' });
    expect(await demo('/api/settings')).toMatchObject({ handle: 'alex', display: 'Sam' });
    const again = await demo('/api/send', { to: ['scribe'], body: 'Under the new name' });
    expect((await demo('/api/thread?threadId=' + String(again.threadId))).messages[0].sender).toBe('alex');
  });
});
