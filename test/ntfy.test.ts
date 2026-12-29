import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Access } from '../src/access.js';
import { Broker } from '../src/broker.js';
import { runCli } from '../src/cli.js';
import { MurmurClient } from '../src/client.js';
import { ensureHome, getPaths, readToken } from '../src/config.js';
import { MurmurCore } from '../src/core.js';
import { startDashboard } from '../src/dashboard.js';
import { Ntfy, NtfyFile, newTopic, validServer } from '../src/ntfy.js';
import type { NtfySetup, NtfyTopic } from '../src/ntfy.js';
import { Store } from '../src/store.js';
import { loopbackPort } from './fixtures/port.js';

// A fake ntfy server on 127.0.0.1 and a fake clock: no real waits, and nothing leaves the machine.

interface Hit { method: string; path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }

const hits: Hit[] = [];
let reply: (hit: Hit) => { status: number; headers?: Record<string, string> } | 'hang' = () => ({ status: 200 });
// Answers the requests that hang.
let held: Array<() => void> = [];
let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (c: Buffer) => { text += c.toString(); });
    req.on('end', () => {
      const hit = { method: req.method!, path: req.url!, headers: req.headers, body: text === '' ? {} : JSON.parse(text) as Record<string, unknown> };
      hits.push(hit);
      const got = reply(hit);
      if (got === 'hang') {
        held.push(() => res.writeHead(200).end());
      } else {
        res.writeHead(got.status, got.headers).end();
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = 'http://127.0.0.1:' + String((server.address() as AddressInfo).port);
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const T0 = new Date(2026, 0, 10, 12, 0, 0).getTime();
const MINUTE = 60_000;
let home: string;
let store: Store;
let running: Ntfy[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 });
  home = mkdtempSync(join(tmpdir(), 'murmur-ntfy-'));
  store = Store.open(join(home, 'murmur.db'));
  store.upsertPeer('boss', null, null, true, 1);
  store.createGroup('squad', 1);
  store.createGroup('pair', 1);
  hits.length = 0;
  held = [];
  reply = () => ({ status: 200 });
});
afterEach(async () => {
  await Promise.all(running.map((n) => n.stop()));
  running = [];
  vi.useRealTimers();
  store.close();
  rmSync(home, { recursive: true, force: true });
});

const topic = (name: string, more: Partial<NtfyTopic> = {}): NtfyTopic => ({ topic: name, since: T0 - 1, headline: false, on: true, ...more });

function setUp(change: Partial<NtfySetup> = {}): NtfySetup {
  const setup = { on: true, server: url, token: null, topics: { squad: topic('t-squad'), '': topic('t-loose') }, ...change };
  new NtfyFile(home).update((s) => { Object.assign(s, setup); });
  return setup;
}

function start(): Ntfy {
  const ntfy = new Ntfy(home, store, async () => 'studio.lan');
  running.push(ntfy);
  ntfy.start();
  return ntfy;
}

interface Ask { thread?: number; group?: string | null; sender?: string; kind?: string; body?: string }

// A message to the owner, written now, and the thread it is in.
function ask({ thread, group = 'squad', sender = 'ann', kind = 'question', body = 'May I?' }: Ask = {}): { thread: number; id: number } {
  const t = thread ?? store.createThread(sender, Date.now(), undefined, group);
  const { id } = store.appendMessage({
    threadId: t, sender, body, deliveredBody: body, truncated: false, refs: [], mode: 'push', isReply: false,
    inReplyTo: null, verdict: null, via: null, kind, supersedes: null, createdAt: Date.now(),
  });
  store.addDeliveries(id, ['boss'], Date.now());
  return { thread: t, id };
}

const answer = (id: number): void => store.markAcked(id, 'boss', Date.now());

/** Lets `ms` pass and what became due finish. */
async function tick(ntfy: Ntfy, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await ntfy.done;
}

/** The bus says something happened; the run it starts a second later. */
async function poke(ntfy: Ntfy): Promise<void> {
  ntfy.poke();
  await tick(ntfy, 1000);
}

const sends = (): Hit[] => hits.filter((h) => h.method === 'POST');
const clears = (): string[] => hits.filter((h) => h.method === 'PUT').map((h) => h.path);

/** Ask, and wait out the grace time. */
async function sent(ntfy: Ntfy, what: Ask = {}): Promise<{ thread: number; id: number }> {
  const made = ask(what);
  await poke(ntfy);
  // Ends as the send is due, so the clock stands still while it is on its way.
  await tick(ntfy, MINUTE - 1000);
  return made;
}

describe('ntfy while off', () => {
  it.each([['never set up', false], ['set up and off', true]])('%s: a message starts no timer and reads nothing', async (_n, written) => {
    if (written) {
      setUp({ on: false });
    }
    const ntfy = start();
    await tick(ntfy, 1000);
    const waiting = vi.spyOn(store, 'waitingOwner');
    const standing = vi.spyOn(store, 'ntfyStanding');
    ask();
    ntfy.poke();
    expect(vi.getTimerCount()).toBe(0);
    expect([waiting.mock.calls.length, standing.mock.calls.length, hits.length]).toEqual([0, 0, 0]);
  });
});

describe('the rule', () => {
  it('sends a minute after the message, once, also after a restart, and then keeps no timer', async () => {
    setUp();
    const ntfy = start();
    const { thread } = ask();
    await poke(ntfy);
    await tick(ntfy, 58_999);
    expect(hits).toEqual([]);
    await tick(ntfy, 1);
    expect(sends().map((h) => [h.path, h.body, h.headers.authorization])).toEqual([
      ['/', { topic: 't-squad', title: 'ann asks you something', message: '@squad', sequence_id: 'murmur-' + String(thread) }, undefined],
    ]);
    const looked = vi.spyOn(store, 'waitingOwner');
    await tick(ntfy, 20 * MINUTE);
    expect(looked).not.toHaveBeenCalled();
    await ntfy.stop();
    const again = start();
    await poke(again);
    await tick(again, 20 * MINUTE);
    expect(hits).toHaveLength(1);
  });

  it('sends nothing for what was answered in the first minute, or that asks for nothing', async () => {
    setUp();
    const ntfy = start();
    const { id } = ask();
    ask({ kind: 'fyi' });
    await poke(ntfy);
    answer(id);
    await poke(ntfy);
    await tick(ntfy, 5 * MINUTE);
    expect(hits).toEqual([]);
  });

  it('still sends for the second question of a channel when the first is answered', async () => {
    setUp();
    const ntfy = start();
    const channel = store.createThread('ann', Date.now());
    store.setLane(channel, 'ann');
    const one = ask({ thread: channel });
    const two = ask({ thread: channel, body: 'And the host?' });
    answer(one.id);
    await poke(ntfy);
    await tick(ntfy, MINUTE);
    expect(sends().map((h) => h.body.sequence_id)).toEqual(['murmur-' + String(-two.id)]);
  });

  it('sends at most once in ten minutes for a conversation, across its parts, and only for a newer message', async () => {
    setUp();
    const ntfy = start();
    const first = await sent(ntfy);
    const next = store.createThread('ann', Date.now(), { threadId: first.thread, name: '' });
    const second = ask({ thread: next, sender: 'bob' });
    await poke(ntfy);
    await tick(ntfy, 8 * MINUTE);
    expect(sends()).toHaveLength(1);
    store.editMessage(second.id, 'May I now?', 'May I now?', false);
    await tick(ntfy, 2 * MINUTE);
    expect(sends().map((h) => [h.body.title, h.body.sequence_id])).toEqual([
      ['ann asks you something', 'murmur-' + String(first.thread)], ['bob asks you something', 'murmur-' + String(first.thread)],
    ]);
    store.editMessage(second.id, 'And now?', 'And now?', false);
    await poke(ntfy);
    await tick(ntfy, 20 * MINUTE);
    expect(sends()).toHaveLength(2);
  });

  it('gives none for what waited when the topic was turned on', async () => {
    ask();
    vi.advanceTimersByTime(1);
    setUp({ topics: { squad: topic('t-squad', { since: Date.now() }) } });
    const ntfy = start();
    await tick(ntfy, 5 * MINUTE);
    expect(hits).toEqual([]);
  });

  it.each<[string, string | null, string[]]>([
    ['a thread of a group goes to its topic', 'squad', ['t-squad']],
    ['a thread without a group has one of its own', null, ['t-loose']],
    ['a group with its switch off sends nothing, also not without a group', 'pair', []],
  ])('%s', async (_n, group, topics) => {
    setUp({ topics: { squad: topic('t-squad'), pair: topic('t-pair', { on: false }), '': topic('t-loose') } });
    const ntfy = start();
    await sent(ntfy, { group });
    expect(sends().map((h) => h.body.topic)).toEqual(topics);
  });

  it('clears once nothing in the conversation waits', async () => {
    setUp();
    const ntfy = start();
    const first = await sent(ntfy);
    const more = ask({ thread: first.thread });
    answer(first.id);
    await poke(ntfy);
    expect(clears()).toEqual([]);
    answer(more.id);
    await poke(ntfy);
    await poke(ntfy);
    expect(clears()).toEqual(['/t-squad/murmur-' + String(first.thread) + '/clear']);
  });

  it('tells again what was resolved by its asker and reopened', async () => {
    setUp();
    const ntfy = start();
    const { thread } = await sent(ntfy);
    store.updateThread(thread, { state: 'resolved', stateAt: Date.now(), stateBy: 'ann' });
    await poke(ntfy);
    expect(clears()).toHaveLength(1);
    store.updateThread(thread, { state: null, stateAt: Date.now(), stateBy: 'ann' });
    await poke(ntfy);
    await tick(ntfy, 10 * MINUTE);
    expect(sends()).toHaveLength(2);
  });

  it.each<[string, string[], (ntfy: Ntfy, thread: number) => void]>([
    ['its topic gets another name', ['t-new'], (ntfy) => { setUp({ topics: { squad: topic('t-new') } }); ntfy.reload(); }],
    ['its thread moves to another group', ['t-pair'], (ntfy, thread) => { store.setThreadGroup(thread, 'pair'); ntfy.poke(); }],
    ['its thread moves to a group that is off', [], (ntfy, thread) => { store.setThreadGroup(thread, 'off'); ntfy.poke(); }],
    ['its thread moves to a group that was never set up', [], (ntfy, thread) => { store.setThreadGroup(thread, 'new'); ntfy.poke(); }],
    ['its group is deleted, for the threads without one', ['t-loose'], (ntfy) => { store.deleteGroup('squad'); ntfy.dropGroup('squad'); }],
  ])('takes what stands off its topic at once when %s, and tells there ten minutes after the last', async (_n, topics, change) => {
    store.createGroup('off', 1);
    store.createGroup('new', 1);
    setUp({ topics: { squad: topic('t-squad'), pair: topic('t-pair'), off: topic('t-off', { on: false }), '': topic('t-loose') } });
    const ntfy = start();
    const { thread } = await sent(ntfy);
    change(ntfy, thread);
    await tick(ntfy, 1000);
    expect(hits.slice(1).map((h) => h.path)).toEqual(['/t-squad/murmur-' + String(thread) + '/clear']);
    await tick(ntfy, 9 * MINUTE);
    expect(sends()).toHaveLength(1);
    await tick(ntfy, 20 * MINUTE);
    expect(sends().slice(1).map((h) => h.body.topic)).toEqual(topics);
  });

  it('clears a deleted group\'s notification after a restart too, when the server would not take it before', async () => {
    setUp({ topics: { squad: topic('t-squad') } });
    const ntfy = start();
    const { thread } = await sent(ntfy);
    reply = () => ({ status: 500 });
    store.deleteGroup('squad');
    ntfy.dropGroup('squad');
    await tick(ntfy, 0);
    await ntfy.stop();
    reply = () => ({ status: 200 });
    await tick(start(), 1000);
    expect(clears()).toEqual(Array.from({ length: 2 }, () => '/t-squad/murmur-' + String(thread) + '/clear'));
  });

  it.each<[string, (ntfy: Ntfy, ids: number[]) => void, number]>([
    ['all is answered', (ntfy, ids) => { ids.forEach(answer); ntfy.poke(); }, 1],
    ['it is turned off', (ntfy) => { setUp({ on: false }); ntfy.reload(); }, 1],
    ['the broker stops', (ntfy) => { void ntfy.stop(); }, 0],
  ])('sends no more of many as soon as %s', async (_n, change, cleared) => {
    setUp();
    const ntfy = start();
    const ids = [ask().id, ask().id, ask().id];
    reply = () => 'hang';
    await poke(ntfy);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    change(ntfy, ids);
    reply = () => ({ status: 200 });
    held[0]!();
    await ntfy.done;
    expect([sends().length, clears().length]).toEqual([1, cleared]);
  });

  it.each<[string, (ntfy: Ntfy) => void]>([
    ['its topic is turned off', (ntfy) => { setUp({ topics: { squad: topic('t-squad', { on: false }) } }); ntfy.reload(); }],
    ['the whole thing is turned off', (ntfy) => { setUp({ on: false }); ntfy.reload(); }],
  ])('clears what stands when %s', async (_n, change) => {
    setUp();
    const ntfy = start();
    const { thread } = await sent(ntfy);
    change(ntfy);
    await tick(ntfy, 0);
    expect(clears()).toEqual(['/t-squad/murmur-' + String(thread) + '/clear']);
    await tick(ntfy, 20 * MINUTE);
    expect(sends()).toHaveLength(1);
  });

  it('clears after a restart what was answered or turned off meanwhile', async () => {
    setUp();
    const ntfy = start();
    await sent(ntfy);
    await ntfy.stop();
    setUp({ on: false });
    await tick(start(), 1000);
    expect(clears()).toHaveLength(1);
  });

  it('moves the entry of a renamed group and drops that of a deleted one', async () => {
    setUp();
    const ntfy = start();
    store.renameGroup('squad', 'crew');
    ntfy.renameGroup('squad', 'crew');
    ntfy.renameGroup('nobody', 'else');
    ntfy.dropGroup('pair');
    expect(Object.keys(new NtfyFile(home).read().topics).sort()).toEqual(['', 'crew']);
    await sent(ntfy, { group: 'crew' });
    expect(sends().map((h) => h.body.topic)).toEqual(['t-squad']);
    ntfy.dropGroup('crew');
    expect(Object.keys(new NtfyFile(home).read().topics)).toEqual(['']);
    // The file no longer has what this one still holds.
    new NtfyFile(home).update((s) => { delete s.topics['']; });
    ntfy.dropGroup('');
    expect(new NtfyFile(home).read().topics).toEqual({});
  });
});

describe('the text', () => {
  it.each<[string, string | null, string, string, string]>([
    ['the first line of a group thread', 'squad', 'Ship it?\nsecret second line', 'ann in @squad', 'Ship it?'],
    ['no group', null, 'Ship it?', 'ann', 'Ship it?'],
    ['at most 120 characters', 'squad', 'x'.repeat(130), 'ann in @squad', 'x'.repeat(120)],
    ['no half of a surrogate pair', 'squad', 'x'.repeat(119) + '\u{1f600}', 'ann in @squad', 'x'.repeat(119)],
  ])('with the headline switch: %s', async (_n, group, body, title, message) => {
    setUp({ topics: { squad: topic('t-squad', { headline: true }), '': topic('t-loose', { headline: true }) } });
    new Access(home).set({ host: 'desk.lan' });
    const ntfy = start();
    const made = await sent(ntfy, { group, body });
    expect(sends()[0]!.body).toMatchObject({ title, message, click: 'http://desk.lan:7787/chat/t' + String(made.thread) + '/m' + String(made.id) });
  });

  it('takes the computer\'s usual name, and leaves the address out when the dashboard\'s file is damaged', async () => {
    setUp({ topics: { squad: topic('t-squad', { headline: true }) } });
    const ntfy = start();
    await sent(ntfy);
    writeFileSync(join(home, 'dashboard.json'), 'no');
    await sent(ntfy);
    expect(sends().map((h) => h.body.click?.toString().split('/chat')[0])).toEqual(['http://studio.lan:7787', undefined]);
  });

  it('says only murmur without a group and without the headline switch', async () => {
    setUp();
    const ntfy = start();
    await sent(ntfy, { group: null, body: 'private words' });
    expect(sends()[0]!.body).toMatchObject({ title: 'ann asks you something', message: 'murmur' });
    expect(Object.keys(sends()[0]!.body)).not.toContain('click');
  });

  it('sends the token as a bearer and does not follow a redirect with it', async () => {
    setUp({ token: 'tk_secret' });
    reply = () => ({ status: 307, headers: { location: url + '/elsewhere' } });
    const ntfy = start();
    await sent(ntfy);
    expect(hits.map((h) => [h.path, h.headers.authorization])).toEqual([['/', 'Bearer tk_secret']]);
    expect(ntfy.state().failures[0]!.reason).toBe('the server redirected (307)');
  });
});

describe('when the server says no', () => {
  it.each<[string, Record<string, string> | undefined, (at: number) => number]>([
    ['for the time Retry-After names', { 'retry-after': '3600' }, (at) => at + 3600_000],
    ['for a second at least', { 'retry-after': '0' }, (at) => at + 1000],
    ['for as long as a timer can wait at most', { 'retry-after': '9'.repeat(400) }, (at) => at + 2 ** 31 - 1],
    ['until the next local day without one', undefined, () => new Date(2026, 0, 11).getTime()],
  ])('sends and clears nothing after a 429, %s', async (_n, headers, end) => {
    setUp();
    const ntfy = start();
    const first = await sent(ntfy, { group: null });
    reply = () => ({ status: 429, ...(headers === undefined ? {} : { headers }) });
    const second = ask();
    await poke(ntfy);
    await tick(ntfy, MINUTE - 1000);
    reply = () => ({ status: 200 });
    const until = end(Date.now());
    expect(ntfy.state()).toEqual({ on: true, pausedUntil: until, failures: [] });
    answer(first.id);
    ask();
    ntfy.poke();
    await tick(ntfy, until - Date.now() - 1);
    expect(hits).toHaveLength(2);
    answer(second.id);
    await tick(ntfy, MINUTE);
    expect(hits).toHaveLength(4);
    expect(ntfy.state().pausedUntil).toBeUndefined();
  });

  it('sends a clear that a 429 held back after the pause, on its topic and only once', async () => {
    setUp();
    const ntfy = start();
    const made = await sent(ntfy);
    reply = () => ({ status: 429, headers: { 'retry-after': '10' } });
    answer(made.id);
    await poke(ntfy);
    setUp({ topics: { squad: topic('t-new') } });
    ntfy.reload();
    await tick(ntfy, 9000);
    expect(clears()).toHaveLength(1);
    reply = () => ({ status: 200 });
    await tick(ntfy, 1000);
    await poke(ntfy);
    const path = '/t-squad/murmur-' + String(made.thread) + '/clear';
    expect(clears()).toEqual([path, path]);
  });

  it('keeps a newer message back until the old topic is cleared, and never clears it twice', async () => {
    setUp();
    const ntfy = start();
    const first = await sent(ntfy);
    setUp({ topics: { squad: topic('t-new') } });
    ntfy.reload();
    ask({ thread: first.thread });
    reply = (h) => ({ status: h.method === 'PUT' ? 500 : 200 });
    await poke(ntfy);
    await tick(ntfy, 10 * MINUTE);
    expect(sends()).toHaveLength(1);
    reply = (h) => ({ status: h.method === 'PUT' ? 200 : 500 });
    await tick(ntfy, 60 * MINUTE);
    const tried = clears().length;
    reply = () => ({ status: 200 });
    await tick(ntfy, 60 * MINUTE);
    expect([clears().length, sends().at(-1)!.body.topic]).toEqual([tried, 't-new']);
  });

  it.each<[string, string | null, string]>([
    ['no token', null, 'the server refused the request (403)'],
    ['a wrong token', 'tk_wrong', 'the server refused the token (401)'],
    ['a token without a right to the topic', 'tk_other', 'the server refused the request (403)'],
  ])('says why a closed server refuses %s', async (_n, token, reason) => {
    reply = (h) => ({ status: h.headers.authorization === 'Bearer tk_wrong' ? 401 : 403 });
    setUp({ token });
    const ntfy = start();
    await expect(ntfy.test('squad')).resolves.toEqual({ sent: false, reason });
  });

  it.each<[number | string, string]>([
    [401, 'the server refused the token (401)'],
    [403, 'the server refused the request (403)'],
    [404, 'the server has no such address (404)'],
    [500, 'the server answered 500'],
    ['unreachable', 'could not reach the server'],
  ])('gives a fixed reason for %s', async (status, reason) => {
    const dead = createServer();
    await new Promise<void>((done) => dead.listen(0, '127.0.0.1', done));
    const gone = 'http://127.0.0.1:' + String((dead.address() as AddressInfo).port);
    dead.close();
    setUp(status === 'unreachable' ? { server: gone } : {});
    reply = () => ({ status: status as number });
    const ntfy = start();
    await sent(ntfy);
    expect(ntfy.state().failures).toEqual([{ group: 'squad', reason, until: Date.now() + MINUTE }]);
  });

  it('pauses the topic 1, 2, 4 up to 60 minutes, only that topic, until a success', async () => {
    setUp();
    reply = (h) => ({ status: h.body.topic === 't-squad' ? 500 : 200 });
    const ntfy = start();
    await sent(ntfy);
    await sent(ntfy, { group: null });
    expect(sends().map((h) => h.body.topic)).toContain('t-loose');
    const pauses: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      pauses.push((ntfy.state().failures[0]!.until - Date.now()) / MINUTE);
      await tick(ntfy, ntfy.state().failures[0]!.until - Date.now());
    }
    // The first pause ran out while the second message waited its minute.
    expect(pauses).toEqual([2, 4, 8, 16, 32, 60, 60, 60]);
    reply = () => ({ status: 200 });
    await tick(ntfy, 60 * MINUTE);
    expect(ntfy.state().failures).toEqual([]);
    const looked = vi.spyOn(store, 'waitingOwner');
    await tick(ntfy, 120 * MINUTE);
    expect(looked).not.toHaveBeenCalled();
  });

  it('starts over after a changed setup', async () => {
    setUp();
    reply = () => ({ status: 401 });
    const ntfy = start();
    await sent(ntfy);
    ntfy.reload();
    expect(ntfy.state().failures).toHaveLength(1);
    reply = () => ({ status: 200 });
    setUp({ token: 'tk_new' });
    ntfy.reload();
    await tick(ntfy, 0);
    expect([ntfy.state().failures, sends().length]).toEqual([[], 2]);
  });

  it.each<[string, Partial<NtfySetup>, boolean]>([
    ['another server', { server: 'http://127.0.0.1:1' }, false],
    ['another token', { token: 'tk_new' }, false],
    ['another topic', { topics: { squad: topic('t-new') } }, true],
  ])('a 429 is about the server and the token: after %s', async (_n, change, paused) => {
    setUp();
    reply = () => ({ status: 429 });
    const ntfy = start();
    await sent(ntfy);
    setUp(change);
    ntfy.reload();
    expect(ntfy.state().pausedUntil !== undefined).toBe(paused);
  });

  it('turned off, tries a clear again that was under way and failed', async () => {
    setUp();
    const ntfy = start();
    const made = await sent(ntfy);
    reply = () => 'hang';
    answer(made.id);
    ntfy.poke();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    setUp({ on: false });
    ntfy.reload();
    reply = () => ({ status: 200 });
    server.closeAllConnections();
    await tick(ntfy, 0);
    expect([clears().length, store.ntfyStanding()]).toEqual([2, []]);
  });

  it('turned off, clears once and keeps no timer, whatever the server says', async () => {
    setUp();
    const ntfy = start();
    await sent(ntfy);
    reply = () => ({ status: 500 });
    setUp({ on: false });
    ntfy.reload();
    await tick(ntfy, 5 * MINUTE);
    expect([clears().length, vi.getTimerCount()]).toEqual([1, 0]);
  });

  // A token can be put right; a server without that path never takes the clear.
  it.each<[number, number]>([[404, 1], [401, 2], [403, 2], [500, 2]])('tries a clear refused with %d %d times in five minutes', async (status, tries) => {
    setUp();
    const ntfy = start();
    const made = await sent(ntfy);
    reply = () => ({ status });
    answer(made.id);
    await poke(ntfy);
    reply = () => ({ status: 200 });
    await tick(ntfy, 5 * MINUTE);
    expect(clears()).toHaveLength(tries);
  });
});

describe('a test message', () => {
  it('goes at once, past grace and pauses, and says whether it went', async () => {
    setUp();
    reply = () => ({ status: 429 });
    const ntfy = start();
    await expect(ntfy.test('squad')).resolves.toEqual({ sent: false, reason: 'too many messages (429)' });
    reply = () => ({ status: 200 });
    await expect(ntfy.test(null)).resolves.toEqual({ sent: true });
    expect(sends().at(-1)!.body).toEqual({ topic: 't-loose', title: 'murmur', message: 'A test from murmur' });
    await expect(ntfy.test('pair')).resolves.toEqual({ sent: false, reason: 'there is no topic here yet' });
  });

  it('that arrives ends the pause for what waits', async () => {
    setUp();
    reply = () => ({ status: 500 });
    const ntfy = start();
    await sent(ntfy);
    await tick(ntfy, 10 * MINUTE);
    reply = () => ({ status: 200 });
    hits.length = 0;
    await ntfy.test('squad');
    await tick(ntfy, 0);
    expect(sends().map((h) => h.body.title)).toEqual(['murmur', 'ann asks you something']);
  });

  it('leaves a failure in the state only while its pause lasts', async () => {
    setUp();
    reply = () => ({ status: 500 });
    const ntfy = start();
    await ntfy.test(null);
    expect(ntfy.state().failures).toEqual([{ group: null, reason: 'the server answered 500', until: Date.now() + MINUTE }]);
    vi.advanceTimersByTime(MINUTE);
    expect(ntfy.state().failures).toEqual([]);
  });
});

describe('the setup file', () => {
  it('is readable by its owner only', () => {
    setUp();
    expect(statSync(join(home, 'ntfy.json')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(home, 'ntfy.json'), 'utf8'))).toMatchObject({ on: true });
  });

  const bad = (more: object): string => JSON.stringify({ on: true, ...more });
  it.each([
    'no json', '[]', bad({ on: 'yes' }), bad({ server: 'http://a/b' }), bad({ token: 'two words' }), bad({ topics: [] }),
    bad({ topics: { squad: { topic: 'a b', since: 1, headline: false, on: true } } }),
    bad({ topics: { squad: { topic: 'a', since: '1', headline: false, on: true } } }),
  ])('damaged (%s) means off, with the reason', async (text) => {
    writeFileSync(join(home, 'ntfy.json'), text);
    const ntfy = start();
    expect(ntfy.state()).toEqual({ on: false, failures: [], reason: 'the setup file is damaged' });
    await expect(ntfy.test(null)).resolves.toEqual({ sent: false, reason: 'the setup file is damaged' });
    ntfy.renameGroup('squad', 'crew');
    expect(readFileSync(join(home, 'ntfy.json'), 'utf8')).toBe(text);
  });

  it.each([
    ['https://ntfy.sh', 'https://ntfy.sh'], ['http://pi.lan:8080/', 'http://pi.lan:8080'], ['ftp://a', null], ['https://u:p@a', null],
    ['https://u@a', null], ['https://a/path', null], ['https://a?x=1', null], ['https://a#f', null], ['a', null], [7, null],
  ])('takes %s as the server %s', (given, taken) => {
    expect(validServer(given)).toBe(taken);
  });

  it('names a new topic itself, unguessable', () => {
    expect(newTopic()).toMatch(/^murmur-[-_A-Za-z0-9]{22}$/);
    expect(newTopic()).not.toBe(newTopic());
  });
});

describe('stop', () => {
  it('ends the timers and aborts a request on the way', async () => {
    setUp();
    reply = () => 'hang';
    const ntfy = start();
    ask();
    await poke(ntfy);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await vi.waitFor(() => expect(hits).toHaveLength(1));
    await ntfy.stop();
    ntfy.poke();
    expect(vi.getTimerCount()).toBe(0);
    expect(store.ntfyStanding()).toEqual([]);
  });

  it('sees what changed on the bus during a request', async () => {
    setUp();
    reply = () => 'hang';
    const ntfy = start();
    const made = ask();
    await poke(ntfy);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    answer(made.id);
    ntfy.poke();
    await vi.advanceTimersByTimeAsync(1000);
    reply = () => ({ status: 200 });
    held[0]!();
    await ntfy.done;
    expect(clears()).toHaveLength(1);
  });

  it('keeps every failure inside', async () => {
    setUp();
    const ntfy = start();
    vi.spyOn(store, 'waitingOwner').mockImplementation(() => { throw new Error('boom'); });
    await expect(poke(ntfy)).resolves.toBeUndefined();
  });
});

// The most important one: nobody but the owner, on this computer, may learn the server, a topic or the token.
describe('what the setup holds', () => {
  const SECRETS = ['tk_HIDDENTOKEN', 'HIDDENTOPIC-squad', 'HIDDENTOPIC-loose', 'hidden-ntfy-host'];
  const TYPES = [
    'auth', 'register', 'hook', 'session', 'delivered', 'native-register', 'send', 'reply', 'ack', 'read', 'inbox', 'threads', 'thread', 'thread-update',
    'search', 'tail', 'collect', 'wait', 'groups', 'status', 'health', 'peer', 'prune', 'usage', 'map', 'fetch-push', 'ntfy', 'no-such-request',
  ];
  const GETS = [
    '/api/access', '/api/ntfy', '/api/settings', '/api/status', '/api/groups', '/api/threads', '/api/inbox', '/api/thread?threadId=1&full=true',
    '/api/search?q=May', '/api/map', '/api/health', '/api/usage', '/api/who?n=' + 'a'.repeat(32), '/api/visit', '/', '/settings',
  ];

  it('reaches no session, no other device, no export and no log', async () => {
    vi.useRealTimers();
    const printed: string[] = [];
    const keep = (chunk: unknown): boolean => { printed.push(String(chunk)); return true; };
    const spies = [
      vi.spyOn(process.stdout, 'write').mockImplementation(keep), vi.spyOn(process.stderr, 'write').mockImplementation(keep),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a) => { keep(a.join(' ')); })),
    ];
    const failing = vi.fn(async () => { throw new TypeError('getaddrinfo ENOTFOUND hidden-ntfy-host'); });
    vi.stubGlobal('fetch', failing);
    const topics = { squad: topic('HIDDENTOPIC-squad', { since: 0 }), '': topic('HIDDENTOPIC-loose', { since: 0 }) };
    setUp({ server: 'http://hidden-ntfy-host:9', token: 'tk_HIDDENTOKEN', topics });
    const paths = getPaths(home);
    ensureHome(paths);
    vi.stubEnv('MURMUR_HOME', home);
    let broker: Broker;
    const poke = (): void => broker.ntfy.poke();
    const core = new MurmurCore(store, { onAppend: poke, onStateChange: poke });
    broker = await Broker.start({ paths, store, core });
    const clients: MurmurClient[] = [];
    const connect = async (register: Record<string, unknown>): Promise<MurmurClient> => {
      const client = await MurmurClient.connect({ socketPath: paths.socketPath, token: readToken(paths) });
      clients.push(client);
      await client.request({ type: 'register', ...register } as never);
      return client;
    };
    const page = await connect({ clientKind: 'cli', owner: true, dashboard: true });
    const access = new Access(home);
    const dash = await startDashboard(page, { port: await loopbackPort(), access, busToken: readToken(paths), pollMs: 3_600_000, pingMs: 3_600_000 });
    try {
      await page.request({ type: 'ntfy', action: 'test', group: 'squad' } as never);
      expect(failing).toHaveBeenCalled();
      const agent = await connect({ clientKind: 'mcp', handle: 'alpha' });
      const owner = await connect({ clientKind: 'cli', owner: true });
      await agent.request({ type: 'send', threadId: null, to: ['boss'], body: 'May I?', kind: 'question' } as never);
      const seen: string[] = [];
      const fields = { threadId: 1, messageId: 1, ids: [1], to: ['boss'], body: 'x', action: 'state', group: 'squad', name: 'squad', handle: 'alpha',
        sinceSeq: null, unreadOnly: false, full: true, limit: 10, query: 'May', until: 'all_replied', timeoutMs: 0, afterId: 0, sinceMs: 0, list: true, days: 7 };
      for (const who of [agent, owner]) {
        for (const type of TYPES) {
          for (const sent of [{ type }, { ...fields, type }, ...(type === 'ntfy' ? ['reload', 'test'].map((action) => ({ type, action, group: 'squad' })) : [])]) {
            seen.push(await who.request(sent as never).then((r) => JSON.stringify(r), (e: Error) => e.message));
          }
        }
      }
      access.set({ sharing: true });
      const key = (access.signIn(access.typedCode().code, 'Browser') as { key: string }).key;
      for (const path of GETS) {
        dash.server.prependOnceListener('connection', (socket: Socket) => Object.defineProperty(socket, 'remoteAddress', { value: '192.168.1.9' }));
        seen.push(await new Promise<string>((done, fail) => {
          httpRequest({ host: '127.0.0.1', port: dash.port, path, agent: false, headers: { authorization: 'Bearer ' + key } }, (res) => {
            let text = '';
            res.on('data', (c: Buffer) => { text += c.toString(); });
            res.on('end', () => done(text));
          }).on('error', fail).end();
        }));
      }
      const out = join(home, 'exported');
      expect(await runCli(['export', 'all', '--out', out], { out: keep, err: keep })).toBe(0);
      const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
      expect(files.length).toBeGreaterThan(0);
      seen.push(...files.map((f) => readFileSync(join(f.parentPath, f.name), 'utf8')), ...printed);
      expect(seen.join('\n')).toContain('May I?');
      for (const secret of SECRETS) {
        expect(seen.filter((text) => text.includes(secret)), secret).toEqual([]);
      }
    } finally {
      await dash.close();
      clients.forEach((c) => c.close());
      await broker.stop();
      spies.forEach((spy) => spy.mockRestore());
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
