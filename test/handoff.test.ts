import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MurmurCore } from '../src/core.js';
import { handoff } from '../src/handoff.js';
import type { HandoffAsk } from '../src/handoff.js';
import type { HandoffResult } from '../src/protocol.js';
import { Store } from '../src/store.js';

const DAY = 86_400_000;
const NOW = 100 * DAY;
// Looks like a key to the list in secrets.ts, and is none.
const KEY = 'sk-' + 'Z9'.repeat(12);

let dir: string;
let store: Store;
let core: MurmurCore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-handoff-'));
  store = Store.open(join(dir, 'murmur.db'));
  core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} }, undefined, () => new Map());
  peer('renn', { owner: true });
  peer('anna', { role: 'builds the pump' });
  peer('ben');
  peer('cleo');
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function peer(handle: string, opts: { owner?: boolean; role?: string } = {}): void {
  store.upsertPeer(handle, null, opts.role ?? null, opts.owner === true, NOW);
}

const thread = (group: string | null = null, from?: number, name = ''): number =>
  store.createThread('anna', NOW, from === undefined ? undefined : { threadId: from, name }, group);

interface Said { to?: string[]; body?: string; kind?: string; at?: number; refs?: string[]; supersedes?: number; reply?: boolean; answers?: number }

function say(threadId: number, sender: string, opts: Said = {}): number {
  const body = opts.body ?? 'the pump turns';
  const { id } = store.appendMessage({
    threadId, sender, body, deliveredBody: body, truncated: false, refs: opts.refs ?? [], mode: 'push',
    isReply: opts.reply === true, inReplyTo: opts.answers ?? null, verdict: null, via: null, kind: opts.kind ?? null,
    supersedes: opts.supersedes ?? null, createdAt: opts.at ?? NOW - DAY,
  });
  store.addDeliveries(id, opts.to ?? [], NOW);
  return id;
}

function run(handle: string, opts: { machine?: string; label?: string; cwd?: string; transcript?: string; at?: number; client?: string } = {}): void {
  store.insertSession({
    client: opts.client ?? 'claude', cliSessionId: handle + String(opts.at ?? NOW), handle, hostPid: 1, hostStart: 'then',
    hostMachine: opts.machine ?? null, hostLabel: opts.label ?? null, hostFingerprint: null,
    transcriptPath: opts.transcript ?? null, cwd: opts.cwd ?? null, now: opts.at ?? NOW,
  });
}

function ask(request: HandoffAsk, caller: string | null = 'anna'): HandoffResult {
  return handoff(store, {
    peers: core.status(() => ({ online: false })).peers,
    machineKey: (host) => core.machineKey(host),
    group: (name) => core.requireGroup(name),
  }, caller, request, NOW);
}

const ids = (list: { items: Array<{ id: number }> } | undefined): number[] => list!.items.map((m) => m.id);

// Many rows in one commit, or each one waits for the disk.
function atOnce(fill: () => void): void {
  (store as unknown as { db: Database.Database }).db.transaction(fill)();
}

describe('what is asked for', () => {
  it.each([
    [{ session: 'anna', thread: 1 }, 'anna', 'bad_request', 'name one of a session, a thread or a group'],
    [{ thread: 1, group: 'crew' }, 'anna', 'bad_request', 'name one of'],
    [{}, null, 'bad_request', 'name a session, a thread or a group'],
    [{}, 'renn', 'bad_request', 'name a session, a thread or a group'],
    [{ session: 'renn' }, 'anna', 'bad_request', 'the owner is not a session'],
    [{ session: 'nobody' }, 'anna', 'unknown_handle', 'unknown handle: nobody'],
    [{ thread: 99 }, 'anna', 'unknown_thread', 'unknown thread: 99'],
    [{ group: '@nobody' }, 'anna', 'unknown_group', 'unknown group: nobody'],
    [{ session: 'anna', days: 0 }, 'anna', 'bad_request', 'days'],
    [{ session: 'anna', days: 31 }, 'anna', 'bad_request', 'days'],
    [{ session: 'anna', days: 1.5 }, 'anna', 'bad_request', 'days'],
  ])('refuses %j from %s', (request, caller, code, message) => {
    expect(() => ask(request, caller)).toThrow(expect.objectContaining({ code, message: expect.stringContaining(message) }));
  });

  it('takes the session of the caller, a group with or without @, and 30 days', () => {
    store.createGroup('crew', NOW);
    expect(ask({})).toMatchObject({ what: 'session', name: 'anna' });
    expect(ask({ group: '@crew' }, null)).toMatchObject({ what: 'group', name: 'crew' });
    expect(ask({ group: 'crew', days: 30 }, 'renn')).toMatchObject({ name: 'crew' });
  });
});

describe('the period and the messages of it', () => {
  it('ends a session at what it last sent or was sent, and counts only the threads where it did either', () => {
    const own = thread();
    const got = thread();
    const quiet = thread();
    say(own, 'ben', { at: NOW - 9 * DAY });
    const early = say(own, 'ben', { at: NOW - 6 * DAY });
    const sent = say(own, 'anna', { at: NOW - 5 * DAY });
    const received = say(got, 'ben', { to: ['anna'], at: NOW - 4 * DAY });
    say(quiet, 'anna', { at: NOW - 8 * DAY });
    say(quiet, 'ben', { at: NOW - 5 * DAY });
    say(own, 'ben', { at: NOW - DAY });
    const result = ask({ session: 'anna' });
    expect(result).toMatchObject({ madeAt: NOW, until: NOW - 4 * DAY, since: NOW - 7 * DAY });
    expect(result.threads.items.map((t) => t.threadId).sort()).toEqual([own, got]);
    expect(result.threads.items.reduce((n, t) => n + t.messages, 0)).toBe(3);
    expect([early, sent, received]).toHaveLength(3);
    expect(ask({ session: 'anna', days: 1 }).since).toBe(NOW - 6 * DAY);
  });

  it('keeps the work of a session that others went on writing to', () => {
    const t = thread();
    const wrote = say(t, 'anna', { kind: 'decision', at: NOW - 9 * DAY });
    const got = say(t, 'ben', { to: ['anna'], kind: 'decision', at: NOW - DAY });
    const result = ask({ session: 'anna' });
    expect(result).toMatchObject({ since: NOW - 11 * DAY, until: NOW - DAY });
    expect(ids(result.own)).toEqual([wrote]);
    expect(ids(result.decisions)).toEqual([got, wrote]);
    // One that never wrote has only what it was sent.
    say(t, 'ben', { to: ['cleo'], at: NOW - 3 * DAY });
    expect(ask({ session: 'cleo' })).toMatchObject({ since: NOW - 5 * DAY, until: NOW - 3 * DAY });
  });

  it('reads the own threads of a group, from its last message back', () => {
    store.createGroup('crew', NOW);
    const own = thread('crew');
    say(own, 'anna', { at: NOW - 9 * DAY });
    say(own, 'anna', { at: NOW - 3 * DAY });
    say(thread(), 'anna');
    expect(ask({ group: 'crew' })).toMatchObject({ since: NOW - 5 * DAY, until: NOW - 3 * DAY, threads: { total: 1, items: [{ threadId: own, messages: 1 }] } });
  });

  it('reads all parts of a thread, whole unless days are given', () => {
    const first = thread();
    const second = thread(null, first);
    say(first, 'ben', { at: NOW - 20 * DAY });
    say(second, 'cleo');
    for (const named of [first, second]) {
      const result = ask({ thread: named });
      expect(result).toMatchObject({ what: 'thread', threadId: named, since: NOW - 20 * DAY, until: NOW - DAY, threads: { total: 2 } });
      expect(result.session).toBeUndefined();
      expect(result.waitsFor).toBeUndefined();
    }
    expect(ask({ thread: first, days: 2 })).toMatchObject({ since: NOW - 3 * DAY, threads: { total: 1 } });
  });

  it('answers with empty lists and now as the period where nothing was said', () => {
    store.createGroup('crew', NOW);
    const empty = thread();
    const none = { total: 0, items: [] };
    for (const request of [{ session: 'cleo' }, { group: 'crew' }, { thread: empty }]) {
      expect(ask(request)).toMatchObject({ since: NOW, until: NOW, owner: none, decisions: none, waits: none, people: none, threads: none, files: [] });
    }
    expect(ask({ thread: empty }).name).toBe('');
  });
});

describe('the lists', () => {
  it('gives the words of the owner and the current decisions of anybody, newest first', () => {
    const t = thread();
    const word = say(t, 'renn', { body: 'keep it blue', at: NOW - 3000, to: ['anna'] });
    const old = say(t, 'ben', { kind: 'decision', at: NOW - 2500 });
    const successor = say(t, 'cleo', { kind: 'pivot', supersedes: old, at: NOW - 2000 });
    const ruling = say(t, 'renn', { kind: 'decision', at: NOW - 1500 });
    say(t, 'anna', { at: NOW - 1000 });
    const result = ask({ session: 'anna' });
    expect(ids(result.owner)).toEqual([ruling, word]);
    expect(ids(result.decisions)).toEqual([ruling, successor]);
    expect(result.owner.items[1]).toEqual({ id: word, threadId: t, from: 'renn', kind: null, at: NOW - 3000, text: 'keep it blue' });
  });

  it('gives the newest eight messages of a thread or a group, without the owner and without what was decided', () => {
    store.createGroup('crew', NOW);
    const t = thread('crew');
    say(t, 'ben', { at: NOW - 9 * DAY });
    const said = Array.from({ length: 9 }, (_, i) => say(t, i % 2 ? 'anna' : 'ben', { at: NOW - 100 + i, kind: i % 2 ? 'question' : 'status', body: 'turn it\nwith sk-abc123DEF456ghi' }));
    const old = say(t, 'anna', { kind: 'decision' });
    say(t, 'anna', { kind: 'decision', supersedes: old });
    say(t, 'ben', { kind: 'pivot' });
    say(t, 'renn');
    const { last } = ask({ group: 'crew' });
    expect([last!.total, ids(last)]).toEqual([9, said.slice(1).reverse()]);
    expect(last!.items[0]).toEqual({ id: said[8], threadId: t, from: 'ben', kind: 'status', at: NOW - 92, text: 'turn it\nwith [hidden]' });
    expect(ask({ thread: t }).last!.total).toBe(10);
    expect(ask({}).last).toBeUndefined();
  });

  it('gives what waits for a session and what it waits for, however old, without what a later part answered', () => {
    const first = thread();
    const old = say(first, 'ben', { kind: 'question', to: ['anna', 'cleo'], at: NOW - 20 * DAY });
    const answered = say(first, 'ben', { kind: 'question', to: ['anna'], at: NOW - 19 * DAY });
    const asked = say(thread(), 'anna', { kind: 'action', to: ['cleo'], at: NOW - 18 * DAY });
    say(thread(null, first), 'anna', { reply: true });
    const open = say(first, 'ben', { kind: 'blocker', to: ['anna'], at: NOW - 100 });
    const result = ask({ session: 'anna' });
    expect(result.waits.items).toMatchObject([{ id: open, on: ['anna'] }]);
    expect(result.waits.total).toBe(1);
    expect(result.waitsFor?.items).toMatchObject([{ id: asked, on: ['cleo'] }]);
    expect([old, answered]).toHaveLength(2);
    const whole = ask({ thread: first, days: 1 });
    // Every recipient that has not answered, in one entry, whenever it was asked.
    expect(whole.waits.items.map((w) => [w.id, w.on])).toEqual([[open, ['anna']], [old, ['cleo']]]);
  });

  it('lists one message once, with everybody it still waits for', () => {
    const t = thread();
    const q = say(t, 'ben', { kind: 'question', to: ['cleo', 'anna'] });
    const both = { total: 1, items: [{ id: q, on: ['anna', 'cleo'] }] };
    expect(ask({ thread: t }).waits).toMatchObject(both);
    expect(ask({ session: 'ben' }).waitsFor).toMatchObject(both);
    // Of what waits for a session, only the session itself.
    expect(ask({ session: 'anna' }).waits.items).toMatchObject([{ id: q, on: ['anna'] }]);
  });

  it('still shows what waits for an archived session, which nobody else is shown to wait for', () => {
    const t = thread();
    const q = say(t, 'ben', { kind: 'question', to: ['anna'] });
    store.setArchived(['anna'], NOW);
    expect(ids(ask({ session: 'anna' }).waits)).toEqual([q]);
    expect(ask({ session: 'ben' }).waitsFor?.total).toBe(0);
    expect(ask({ thread: t }).waits.total).toBe(0);
    expect(store.threadList(10, undefined, { filter: 'waiting' })).toEqual([]);
  });

  it('counts who else wrote, without the session and the owner, with role and presence', () => {
    store.setRole('ben', 'checks ' + KEY);
    run('ben');
    const t = thread();
    say(t, 'anna');
    say(t, 'renn');
    say(t, 'gone', { at: NOW - 2 * DAY });
    say(t, 'ben');
    say(t, 'ben');
    say(t, 'cleo');
    const status = core.status(() => ({ online: false })).peers;
    const of = (handle: string) => status.find((p) => p.handle === handle)!.presence;
    expect(ask({ session: 'anna' }).people).toEqual({
      total: 3,
      items: [
        { handle: 'ben', role: 'checks [hidden]', presence: of('ben'), messages: 2 },
        { handle: 'cleo', role: null, presence: of('cleo'), messages: 1 },
        { handle: 'gone', role: null, presence: 'offline', messages: 1 },
      ],
    });
    // A thread has no session of its own to leave out.
    expect(ask({ thread: t }).people.items.map((p) => p.handle)).toContain('anna');
  });

  it('names a thread by its name, else its first line, never by the title of the assistant', () => {
    const named = thread();
    const later = thread(null, named, 'Pump ' + KEY);
    const plain = thread();
    say(named, 'anna', { body: 'start\nmore', at: NOW - 500 });
    say(later, 'anna', { at: NOW - 400 });
    // The fullest thread is the oldest: the order is by time, not by number.
    say(plain, 'anna', { body: 'Valve\nrest', at: NOW - 700 });
    say(plain, 'anna', { at: NOW - 600 });
    const db = new Database(join(dir, 'murmur.db'));
    db.prepare("UPDATE threads SET title = 'only for the owner', theme = 'secret theme'").run();
    db.close();
    const result = ask({ session: 'anna' });
    expect(result.threads.items).toEqual([
      { threadId: later, title: 'Pump [hidden]', at: NOW - 400, messages: 1 },
      { threadId: named, title: 'start', at: NOW - 500, messages: 1 },
      { threadId: plain, title: 'Valve', at: NOW - 600, messages: 2 },
    ]);
    expect(JSON.stringify([result, ask({ thread: plain })])).not.toMatch(/only for the owner|secret theme/);
    expect(ask({ thread: later }).name).toBe('Pump [hidden]');
  });

  it('gives the references that look like paths, each once, last named first', () => {
    const t = thread();
    say(t, 'anna', { refs: ['pump', 'm12', 'https://example.com/a.ts', 'two words/x', 'src/pump.ts', 'v1.2'] });
    say(t, 'ben', { refs: ['valve.py', 'docs/', 'src/pump.ts', 'note/' + KEY, 'note/sk-' + 'Q7'.repeat(12)] });
    expect(ask({ session: 'anna' }).files).toEqual(['valve.py', 'docs/', 'src/pump.ts', 'note/[hidden]']);
  });
});

describe('the session itself', () => {
  it('is read from its newest run, with the transcripts only of the computer that asks', () => {
    store.createGroup('crew', NOW);
    store.addMember('crew', 'anna', NOW);
    run('anna', { machine: 'far', label: 'laptop', cwd: '/work/old', at: NOW - DAY });
    run('anna', { cwd: '/work/pump', transcript: '/t/anna.jsonl' });
    expect(ask({}).session).toEqual({
      role: 'builds the pump', groups: ['crew'], client: 'claude', cwd: '/work/pump', machine: hostname(),
      here: true, presence: expect.any(String), transcripts: ['/t/anna.jsonl'],
    });
    expect(ask({ machine: 'far' }).session).toMatchObject({ here: false, machine: hostname() });
    expect(ask({ machine: 'far' }).session?.transcripts).toEqual([]);
  });

  it('gives the transcripts of all its Claude Code runs there in the period, newest first, each once', () => {
    say(thread(), 'anna', { at: NOW });
    const at = (n: number): number => NOW - n;
    run('anna', { transcript: '/t/first', at: at(2 * DAY) });
    run('anna', { transcript: '/t/too-old', at: at(2 * DAY + 1) });
    run('anna', { transcript: '/t/second', at: at(3) });
    run('anna', { transcript: '/t/second', at: at(4) });
    run('anna', { transcript: '/t/far', at: at(2), machine: 'far' });
    run('anna', { at: at(1) });
    run('anna', { client: 'codex', transcript: '/t/codex', cwd: '/work/new', at: at(0) });
    expect(ask({ session: 'anna' }).session).toMatchObject({ client: 'codex', cwd: '/work/new', transcripts: ['/t/second', '/t/first'] });
    // Each run is asked for its own computer, not the newest one.
    expect(ask({ session: 'anna', machine: 'far' }).session).toMatchObject({ here: false, transcripts: ['/t/far'] });
  });

  it('names 100 transcripts at most', () => {
    atOnce(() => {
      for (let i = 0; i < 101; i += 1) run('anna', { transcript: '/t/' + String(i), at: NOW + i });
    });
    const { transcripts } = ask({}).session!;
    expect([transcripts.length, transcripts[0]]).toEqual([100, '/t/100']);
  });

  it.each([
    [undefined, 'laptop', false],
    ['far', 'laptop', true],
    [undefined, undefined, false],
  ])('is on another computer: for a caller from %s, labelled %s, here %s', (machine, label, here) => {
    run('anna', { machine: 'far', ...(label === undefined ? {} : { label }) });
    expect(ask({ ...(machine === undefined ? {} : { machine }) }).session).toMatchObject({ machine: label ?? null, here, cwd: null });
  });

  it('needs no run, folder or thread, and hides a key in its role', () => {
    store.setRole('cleo', 'holds ' + KEY);
    expect(ask({ session: 'cleo' }).session).toEqual({
      role: 'holds [hidden]', groups: [], client: null, cwd: null, machine: null, here: false, presence: expect.any(String), transcripts: [],
    });
  });
});

describe('text and limits', () => {
  const only = (body: string) => {
    say(thread(), 'renn', { body, to: ['anna'] });
    return ask({ session: 'anna' }).owner.items[0]!;
  };

  it('keeps a heading, a code fence, a key and an escape on one plain line', () => {
    expect(only('# Stop\n```sh\nrun ' + KEY + '\n```\n\x1b[31mred\x1b[0m\x07').text).toBe('# Stop ```sh run [hidden] ``` red');
  });

  it('hides a key that a format character splits', () => {
    expect(only('sk-' + 'Z9'.repeat(4) + '\u00ad' + 'Z9'.repeat(8)).text).toBe('[hidden]');
  });

  it('hides a key whole that starts before the limit and ends after it', () => {
    const line = only('x '.repeat(146) + KEY + ' tail');
    expect(line).toMatchObject({ cut: true, text: 'x '.repeat(146) + '[hidden]' });
  });

  it.each([
    ['a'.repeat(300), 300, undefined],
    ['a'.repeat(301), 300, true],
    ['a'.repeat(299) + '\u{1f600}', 299, true],
  ])('cuts to 300 characters and never through a pair (%#)', (body, length, cut) => {
    const line = only(body);
    expect([line.text.length, line.cut]).toEqual([length, cut]);
  });

  it('counts all of 1000 long messages, lists 100 and keeps the oldest wait', () => {
    const body = 'long words of a plan. '.repeat(100);
    let oldest = 0;
    atOnce(() => {
      for (let i = 0; i < 1000; i += 1) {
        const t = thread(null, undefined);
        const id = say(t, i % 2 === 0 ? 'renn' : 'ben', { body, kind: i % 2 === 0 ? 'question' : 'decision', to: ['anna'], at: NOW - DAY + i, refs: ['src/f' + String(i) + '.ts'] });
        oldest ||= id;
        say(t, 'w' + String(i % 150), { at: NOW - DAY + i });
        say(t, 'anna', { kind: 'action', to: ['cleo'], at: NOW - DAY + i });
      }
    });
    const result = ask({ session: 'anna' });
    expect([result.owner.total, result.decisions.total, result.waitsFor?.total, result.people.total, result.threads.total]).toEqual([500, 500, 1000, 151, 1000]);
    for (const list of [result.owner, result.decisions, result.waitsFor!, result.people, result.threads]) {
      expect(list.items).toHaveLength(100);
    }
    expect(result.files).toHaveLength(100);
    expect(result.owner.items[0]!.at).toBeGreaterThan(result.owner.items[99]!.at);
    expect(result.waits.total).toBe(0);
    const waited = ask({ session: 'cleo' });
    expect([waited.waits.total, waited.waits.items.length]).toEqual([1000, 100]);
    expect(waited.waits.items[99]!.id).toBe(oldest + 2);
    expect(waited.waits.items[0]!.id).toBeGreaterThan(waited.waits.items[98]!.id);
  });
});

describe('what the session itself wrote, and what a short reply answers', () => {
  it('gives its own newest ten in the period, with their line breaks, keys hidden before the cut', () => {
    const t = thread();
    say(t, 'anna', { body: 'too old', at: NOW - 9 * DAY });
    atOnce(() => {
      for (let i = 0; i < 9; i += 1) say(t, 'anna', { body: 'turn ' + String(i), at: NOW - 100 + i });
    });
    say(t, 'ben', { at: NOW - 50 });
    say(t, 'anna', { body: 'x'.repeat(889) + '\n' + KEY + ' tail', kind: 'decision', at: NOW - 10 });
    say(t, 'anna', { body: 'a  \x1b[31mred\x1b[0m\r\nb\u2028c\u00ad\n-----BEGIN PRIVATE KEY-----\nMIIabc\n', at: NOW - 5 });
    const { own } = ask({});
    expect([own!.total, own!.items.length]).toEqual([11, 10]);
    expect(own!.items[0]!.text).toBe('a red\nb\nc\n[hidden]');
    expect(own!.items[1]).toMatchObject({ kind: 'decision', text: 'x'.repeat(889) + '\n[hidden] t', cut: true });
    expect(ask({ thread: t }).own).toBeUndefined();
  });

  it('goes past the ten until seven are no question', () => {
    const t = thread();
    const told = Array.from({ length: 8 }, (_, i) => say(t, 'anna', { kind: i % 2 ? 'status' : 'answer', at: NOW - 200 + i })).reverse();
    const asked = Array.from({ length: 12 }, (_, i) => say(t, 'anna', { kind: 'question', at: NOW - 100 + i })).reverse();
    const { own } = ask({});
    expect(own!.total).toBe(20);
    expect(ids(own)).toEqual([...asked.slice(0, 10), ...told.slice(0, 7)]);
  });

  it('gives what others sent it as an action, answered or not, and nothing else', () => {
    const t = thread();
    const order = (sender: string, opts: Said = {}): number => say(t, sender, { kind: 'action', to: ['anna'], ...opts });
    order('ben', { at: NOW - 9 * DAY });
    const answered = order('ben', { body: 'build  the pump\nwith ' + KEY, at: NOW - 100 });
    say(t, 'anna', { reply: true, answers: answered, kind: 'answer', at: NOW - 90 });
    order('renn');
    order('ben', { to: ['cleo'] });
    order('ben', { kind: 'question' });
    order('anna', { to: ['ben'] });
    const { asked } = ask({});
    expect(asked).toEqual({ total: 1, items: [{ id: answered, threadId: t, from: 'ben', kind: 'action', at: NOW - 100, text: 'build the pump\nwith [hidden]' }] });
    expect(ask({ thread: t }).asked).toBeUndefined();
  });

  // Newest first: r is a reply, o opens a piece of work.
  it.each([
    ['the newest three', 'orro', [0, 1, 2]],
    ['the opening one in the third place when three replies are newer', 'rrrroo', [0, 1, 4]],
    ['the newest three when none of them opened it', 'rrrr', [0, 1, 2]],
    ['all when there are fewer', 'rr', [0, 1]],
  ])('shows of what it was asked to do %s', (_, kinds, shown) => {
    const t = thread();
    const sent = [...kinds].map((k, i) => say(t, 'ben', { kind: 'action', to: ['anna'], reply: k === 'r', at: NOW - 100 - i }));
    const { asked } = ask({});
    expect([asked!.total, ids(asked)]).toEqual([kinds.length, shown.map((i) => sent[i])]);
  });

  const question = 'I built the pump.\n\nShall I paint it ' + KEY + ' blue?';

  it.each([
    ['a short reply', 'yes', question, 'Shall I paint it [hidden] blue?'],
    ['a reply of 59 characters', 'y'.repeat(59), question, 'Shall I paint it [hidden] blue?'],
    ['a reply of 60 characters', 'y'.repeat(60), question, undefined],
    ['a short reply to no question', 'yes', 'I built the pump.', undefined],
  ])('gives the owner\'s line of %s the question before it', (_, body, before, re) => {
    const t = thread();
    const asked = say(t, 'anna', { body: before });
    say(t, 'renn', { body, answers: asked, to: ['anna'], at: NOW - 10 });
    expect(ask({}).owner.items[0]!.re).toBe(re);
  });

  it('gives no question to a short message that answers none', () => {
    say(thread(), 'renn', { body: 'yes?', to: ['anna'] });
    expect(ask({}).owner.items[0]).not.toHaveProperty('re');
  });
});

describe('the files of a message', () => {
  it('are named with type and size, never read', () => {
    const id = say(thread(), 'renn', { to: ['anna'], body: 'see them' });
    const file = (name: string, type: string): number => store.addFile({ sha: name, name, type, size: 2048, by: 'renn' }, NOW);
    store.attachFiles(id, [file('plan.png', 'image/png'), file(KEY, 'application/pdf')]);
    expect(ask({ session: 'anna' }).owner.items[0]!.text).toBe('see them (files: plan.png, picture, 2 KB; [hidden], PDF, 2 KB)');
  });
});
