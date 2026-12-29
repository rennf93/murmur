import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runExport } from '../src/export.js';
import type { ExportContext, ExportRequest } from '../src/export.js';
import { MurmurError } from '../src/protocol.js';

// What `murmur export` asks and what it writes, against a bus held in memory.
// The command against a real broker is in cli.test.ts.

const root = mkdtempSync(join(tmpdir(), 'murmur-export-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folder = (): string => mkdtempSync(join(root, 'f-'));

type Msg = Record<string, unknown> & { id: number; body: string };
type Thread = { threadId: number; name: string | null; messages: Msg[] } & Record<string, unknown>;

const msg = (id: number, body: string, more: object = {}): Msg => ({
  id, threadId: 0, sender: 'ann', body, firstLine: body.split('\n')[0], createdAt: 1000 + id, kind: null, verdict: null, inReplyTo: null,
  supersedes: null, references: [], ...more,
});
const thread = (threadId: number, messages: Msg[], more: object = {}): Thread => ({
  threadId, name: null, group: null, state: 'open', stateAt: null, parent: null, messages: messages.map((m) => ({ ...m, threadId })), ...more,
});
const peer = (handle: string, more: object = {}): object => ({
  handle, display: null, role: null, isOwner: false, presence: 'idle', client: 'claude', unread: 0, lastActivityAgeMs: 500, createdAt: 1,
  archived: false, cwd: '/srv/secret', machine: 'studio-box', sessionId: 'sess-123', ...more,
});

interface World {
  threads: Thread[];
  peers: object[];
  groups: object[];
  usage: object;
  health: object;
  // What the broker says waits for a session.
  inbox: (handle: string) => object;
  // Runs before an answer is made: a test changes the bus or throws here.
  before: (m: Record<string, any>) => void;
  asked: Array<Record<string, any>>;
  // What the broker knows of commits, each with the threads and sessions it is listed for.
  commits: Array<Record<string, any>>;
}

function world(o: Partial<World> = {}): World {
  return {
    threads: [
      thread(1, [msg(1, 'Plan the API\nmore /srv/inside', { deliveries: [{ recipient: 'bob', state: 'replied' }], kind: 'decision' }),
        msg(2, 'fine @bob', { sender: 'bob', inReplyTo: 1 })], { continuedBy: 3, group: 'api' }),
      thread(2, [msg(3, 'side', { kind: 'pivot', supersedes: 1 })], { name: 'Side', parent: 3, state: 'resolved', stateAt: 5 }),
      thread(3, [msg(4, 'later', { kind: 'decision' })], { continues: 1, group: 'api' }),
    ],
    peers: [peer('ann', { display: 'Ann', role: 'lead' }), peer('bob', { lastActivityAgeMs: null, archived: true }), peer('sam', { isOwner: true })],
    groups: [{ name: 'api', members: ['ann', 'gone'], createdAt: 2, threadId: 3, description: 'ship', note: 'soon' }, { name: 'idle', members: [], createdAt: 3, threadId: null, starters: 'owner' }],
    usage: {
      since: '2026-12-02', days: [{ day: '2026-12-01', fresh: null, cached: null }, { day: '2026-12-03', fresh: 5, cached: 1 }],
      sessions: [{ handle: 'ann', client: null, model: null, fresh: null, cached: null, chars: 40, left: 8 }],
      left: { lookup: 40, card: 8, shortened: 4, own: 80 },
      other: { since: '2026-12-03', murmur: 40, once: 400, last50: 4000, whole: 8000, written: 4, copied: 8 },
      served: { chars: 40 }, versus: { messages: 1, copies: 1, tools: 0, quiet: 0, waited: 0, longestMs: 0, asked: 0, answered: 0, found: 0 },
    },
    health: {
      version: '9.9.9', startedAt: 4,
      waiting: [{ from: 'ann', on: ['bob'], messageId: 1, threadId: 1, subject: 's', since: 5, paused: true }], waitingTotal: 3,
      undelivered: { messages: 1, sessions: 1, list: [{ handle: 'bob', messages: 1 }] },
      near: { sessions: [{ handle: 'bob', backlog: 160, limit: 200, groups: ['api'] }] },
      refused: { total: 1, last: [{ at: 9, from: 'ann', to: ['bob'], code: 'duplicate' }] },
      pairs: [{ a: 'ann', b: 'bob', count: 2, at: 9, threadId: 1, messageId: 2, subject: 's' }],
      machines: [{ name: 'studio-box', live: 1, heardAt: null, bus: true }],
    },
    inbox: (handle) => ({ handle, unreadTotal: 3, threads: [
      { threadId: 1, messages: [msg(1, 'Old', { threadId: 1, kind: 'question' }), msg(5, 'Note', { threadId: 1, kind: 'fyi' })] },
      { threadId: 3, messages: [msg(4, 'New', { threadId: 3 }), msg(6, 'Now', { threadId: 3, kind: 'status' })] },
    ] }),
    before: () => undefined,
    asked: [],
    commits: [],
    ...o,
  };
}

const lastAt = (t: Thread): number => (t.messages.at(-1)?.createdAt as number) ?? 0;
const entry = (t: Thread): object => ({
  threadId: t.threadId, name: t.name, first: t.messages[0]?.body.split('\n')[0] ?? '', lastAt: lastAt(t), messages: t.messages.length,
  participants: ['ann'], group: t.group, state: t.state, parent: t.parent, waitsFor: t.waitsFor ?? [], asks: t.asks,
});

function answer(w: World, m: Record<string, any>): unknown {
  const all = w.threads.flatMap((t) => t.messages).sort((a, b) => a.id - b.id);
  if (m.type === 'status') return { peers: w.peers, now: 9000, tags: true };
  if (m.type === 'groups') return w.groups;
  if (m.type === 'usage') return w.usage;
  if (m.type === 'health') return w.health;
  if (m.type === 'map') return { pairs: [{ a: 'ann', b: 'bob', count: 2, threads: 1, at: 9 }], sessions: [{ handle: 'ann', sent: 2, threads: 1, at: 9 }] };
  if (m.type === 'inbox') return w.inbox(m.handle);
  if (m.type === 'commits') {
    if (m.action === 'one') return structuredClone(w.commits.find((c) => c.repo === m.repo && c.sha === m.sha));
    return { on: true, commits: w.commits.filter((c) => c.of.includes(m.thread ?? m.session)) };
  }
  if (m.type === 'tail') return { messages: all.filter((x) => x.id > m.afterId).slice(0, 2) };
  if (m.type === 'thread') return structuredClone(w.threads.find((t) => t.threadId === m.threadId));
  if (m.type === 'threads') {
    const list = w.threads.filter((t) => m.group === undefined || t.group === m.group).sort((a, b) => lastAt(b) - lastAt(a));
    const from = m.before === undefined ? 0 : list.findIndex((t) => t.threadId === m.before.threadId) + 1;
    return list.slice(from, from + m.limit).map(entry);
  }
  const asks = w.threads.filter((t) => m.group === undefined || t.group === m.group).map((t) => t.threadId);
  const found = (x: Msg): boolean => (m.kinds ? m.kinds.includes(x.kind) : x.body.includes(m.query));
  const hits = all.filter((x) => asks.includes(x.threadId as number) && found(x)).reverse();
  const replaced = (x: Msg): object => {
    const by = all.find((y) => y.supersedes === x.id);
    return by === undefined ? {} : { supersededBy: by.id };
  };
  return { total: hits.length, hits: hits.slice(m.offset, m.offset + 2).map((x) => ({ ...x, ...replaced(x) })), ...(m.query === 'vague' ? { any: true } : {}) };
}

const context = (w: World, cwd: string): ExportContext => ({
  request: async <T>(m: object): Promise<T> => {
    const asked = m as Record<string, any>;
    w.asked.push(asked);
    w.before(asked);
    return answer(w, asked) as T;
  },
  now: Date.UTC(2026, 11, 25, 9),
  zone: 'UTC',
  cwd,
  version: '9.9.9',
});

const request = (what: string, more: Partial<ExportRequest> = {}): ExportRequest => ({ what, args: [], as: null, out: null, noPaths: false, ...more });

async function exported(what: string, more: Partial<ExportRequest> = {}, w = world(), cwd = folder()): Promise<{ paths: string[]; text: string; names: string[] }> {
  const paths = await runExport(context(w, cwd), request(what, more));
  return { paths, names: paths.map((p) => basename(p)), text: paths.map((p) => (statSync(p).isDirectory() ? '' : readFileSync(p, 'utf8'))).join('\n') };
}
const json = async (what: string, more: Partial<ExportRequest> = {}, w = world()): Promise<any> => JSON.parse((await exported(what, { ...more, as: 'json' }, w)).text);

describe('what can be exported as what', () => {
  it.each<[string, Partial<ExportRequest>, string]>([
    ['nothing', {}, 'can export thread, group, session, search, usage, health, sessions, groups, map, all, not "nothing"'],
    ['toString', {}, 'not "toString"'],
    ['thread', {}, 'thread takes a thread id'],
    ['thread', { args: ['1', '2'] }, 'thread takes a thread id'],
    ['search', {}, 'search takes words to search for'],
    ['usage', { args: ['x'] }, 'usage takes no argument'],
    ['all', { as: 'json' }, 'takes no --as'],
    ['map', { as: 'svg' }, 'the map drawing comes from the dashboard; the command writes the map as html, csv or json'],
    ['thread', { args: ['1'], as: 'csv' }, 'thread can be exported as html, json, not csv'],
    ['thread', { args: ['x1'] }, 'a thread id is a number, not "x1"'],
    ['group', { args: ['nope'] }, 'unknown group: nope'],
    ['session', { args: ['nope'] }, 'unknown session: nope'],
  ])('refuses %s %o', async (what, more, said) => {
    const cwd = folder();
    await expect(runExport(context(world(), cwd), request(what, more))).rejects.toThrow(said);
    expect(readdirSync(cwd)).toEqual([]);
  });
});

describe('a name nobody has', () => {
  it.each([['group', 'unknown_group'], ['session', 'unknown_handle']])('of a %s is refused with the code %s', async (what, code) => {
    await expect(runExport(context(world(), folder()), request(what, { args: ['nope'] }))).rejects.toMatchObject({ code });
  });
});

describe('a conversation', () => {
  it('is the whole chain from any part of it, with what began inside and what was replaced', async () => {
    const out = await json('thread', { args: ['t3'] });
    const [talk] = out.parts;
    expect(out.title).toBe('Plan the API');
    expect(talk.threads.map((t: Thread) => t.threadId)).toEqual([1, 3]);
    expect(talk.subthreads).toEqual([{ threadId: 2, title: 'Side' }]);
    expect(talk.replaced).toEqual({ 1: 3 });
    expect(talk.names).toEqual({ ann: 'Ann', bob: 'bob' });
    expect(talk.threads[0].messages[0].body).toBe('Plan the API\nmore /srv/inside');
  });

  it('is an HTML file of its own name, for its owner alone to read, unless told otherwise', async () => {
    const out = await exported('thread', { args: ['1'] });
    expect(out.names).toEqual(['murmur-thread-1-2026-12-25.html']);
    expect(statSync(out.paths[0]!).mode & 0o777).toBe(0o600);
    expect(out.text).toContain('Part 2: thread t3 goes on from thread t1');
  });

  it('ends where the chain loops, and is named t<id> without a message', async () => {
    const w = world({ threads: [thread(5, [], { continues: 6, continuedBy: 6 }), thread(6, [], { continues: 5, continuedBy: 5 })] });
    const out = await json('thread', { args: ['5'] }, w);
    expect(out.parts[0].threads.map((t: Thread) => t.threadId)).toEqual([6, 5]);
    expect(out.title).toBe('t6');
  });

  it('reads a list of more than one page, until a pass brings nothing new', async () => {
    const many = Array.from({ length: 60 }, (_, i) => thread(10 + i, [msg(10 + i, 'x')], { parent: 10 }));
    const out = await json('thread', { args: ['10'] }, world({ threads: many }));
    expect(out.parts[0].subthreads).toHaveLength(59);
  });

  it.each([
    ['the list', 'threads', 'thread', ['1'], 'new threads kept arriving'],
    ['the search', 'search', 'search', ['i'], 'new messages kept arriving'],
  ])('fails when %s never stands still', async (_n, type, what, args, said) => {
    const w = world();
    let id = 100;
    w.before = (m) => {
      if (m.type === type) w.threads.push(thread(++id, [msg(id, 'i')]));
    };
    await expect(runExport(context(w, folder()), request(what, { args }))).rejects.toThrow(said);
  });
});

describe('a group', () => {
  it('has its members, decisions, threads and every conversation once, the ones that began inside too', async () => {
    const out = await json('group', { args: ['@api'] });
    expect(out.parts.map((p: any) => p.title)).toEqual(['Details', 'Members', 'Decisions', 'Threads', 'Plan the API', 'Side']);
    expect(out.parts[0].rows.map((r: unknown[]) => [r[0], r[1], r.at(-2), r.at(-1)])).toEqual([['api', 2, 'ship', 'soon']]);
    expect(out.parts[1].rows).toEqual([['api', 'ann', 'Ann', 'idle', 'no'], ['api', 'gone', null, null, 'no']]);
    expect(out.parts[2].rows.map((r: unknown[]) => [r[0], r[6]])).toEqual([[4, ''], [1, 'm3']]);
    expect(out.parts[3].rows.map((r: unknown[]) => r[0])).toEqual([3, 1]);
  });

  it('says of each thread who it waits for, which groups it asked and where it began', async () => {
    const threads = [
      thread(7, [msg(1, 'a')], { group: 'api' }),
      thread(9, [msg(2, 'b')], { group: 'api', parent: 7, waitsFor: ['bob', 'gone'], asks: ['idle', 'web'] }),
    ];
    const { columns, rows } = (await json('group', { args: ['api'] }, world({ threads }))).parts[3];
    expect(columns.map((c: any) => c.name).slice(-3)).toEqual(['Waits for', 'Asked', 'Began in']);
    expect(rows.map((r: unknown[]) => [r[0], ...r.slice(-3)])).toEqual([[9, 'bob, gone', 'idle, web', 7], [7, '', null, null]]);
  });

  it('without a thread is its tables', async () => {
    expect((await json('group', { args: ['idle'] })).parts.map((p: any) => p.rows.length)).toEqual([1, 0, 0, 0]);
  });
});

// More arguments than a call takes. The bus answers each list in one go and stops at the first read after it.
describe('a very large conversation or group', () => {
  const MANY = 200_000;
  const stopped = (w: World, at: string): ExportContext => {
    const held = context(w, folder());
    return { ...held, request: async <T>(m: object): Promise<T> => {
      const asked = m as Record<string, any>;
      if (asked.type === at && (at !== 'thread' || asked.threadId > 1)) throw new Error('read on: ' + String(asked.afterId ?? asked.threadId));
      if (asked.type === 'thread') return w.threads[0] as T;
      if (asked.type === 'threads') return (asked.before ? [] : w.threads.slice(asked.group ? 0 : 1).map(entry)) as T;
      return held.request<T>(m as Parameters<ExportContext['request']>[0]);
    } };
  };

  it('looks for what was replaced after the lowest of all its messages', async () => {
    const messages = Array.from({ length: MANY }, (_, i) => msg(MANY - i, 'x'));
    const w = world({ threads: [thread(1, messages)] });
    await expect(runExport(stopped(w, 'tail'), request('thread', { args: ['1'] }))).rejects.toThrow('read on: 1');
  });

  it('takes every thread that began inside one', async () => {
    const root = thread(1, [msg(1, 'x')], { group: 'api' });
    const inside = { threadId: 2, name: null, group: null, state: 'open', parent: 1, messages: [] };
    const w = world({ threads: [root] });
    const held = stopped(w, 'thread');
    const many = Array.from({ length: MANY }, (_, i) => ({ ...entry(inside), threadId: i + 2 }));
    const ctx: ExportContext = { ...held, request: async <T>(m: object): Promise<T> => {
      const asked = m as Record<string, any>;
      if (asked.type === 'threads' && !asked.group) return (asked.before ? [] : many) as T;
      return held.request<T>(m as Parameters<ExportContext['request']>[0]);
    } };
    await expect(runExport(ctx, request('group', { args: ['api'] }))).rejects.toThrow('read on: 2');
  });
});

const made = (sha: string, of: Array<number | string>, more: object = {}): Record<string, unknown> => ({
  of, repo: 'studio/api', sha, title: 'Limit ' + sha, at: 9, branch: 'main', files: ['src/limits.ts'], filesTotal: 1, checkpoint: null, sessions: ['ann'],
  threads: [{ threadId: 1, label: 'Plan', named: true }], verdicts: [{ sender: 'bob', verdict: 'agree' }], earlier: 0, fresh: null, cached: null, ...more,
});

describe('the commits in an export', () => {
  const commits = [made('aaa', [1, 3, 'ann'], { checkpoint: 'cp-77', points: { open: ['two instances count apart'], dropped: [] } }), made('bbb', [3], { at: 10 })];
  const titles = (out: any): string[] => out.parts.map((p: any) => p.title);
  const sheet = (out: any): any => out.parts.find((p: any) => p.title === 'Commits');

  it.each<[string, string[]]>([['thread', ['1']], ['group', ['api']], ['session', ['ann']]])(
    'of a %s are each there once, with what was asked, and without folders and ids where they are left out', async (what, args) => {
      const full = sheet(await json(what, { args }, world({ commits })));
      const column = (name: string): number => full.columns.findIndex((c: any) => c.name === name);
      const limited = full.rows.find((r: unknown[]) => r[column('Commit')] === 'aaa');
      expect([limited[column('Files')], limited[column('Checkpoint')], limited[column('Stayed open')], limited[column('Agreed')]])
        .toEqual(['src/limits.ts', 'cp-77', 'two instances count apart', 'bob']);
      expect(full.rows.map((r: unknown[]) => r[column('Commit')])).toEqual(what === 'session' ? ['aaa'] : ['bbb', 'aaa']);
      for (const as of ['json', 'html']) {
        expect((await exported(what, { args, as, noPaths: true }, world({ commits }))).text).not.toMatch(/src\/limits|cp-77/);
      }
    });

  it.each<[boolean, unknown]>([[false, 'scratch'], [true, null]])(
    'mark a verdict on an earlier version and, with paths hidden (%s), name no repository after a folder', async (noPaths, repo) => {
      const old = made('ccc', [1], { repo: 'scratch', verdicts: [{ sender: 'bob', verdict: 'agree', earlier: true }, { sender: 'ann', verdict: 'agree' }] });
      const got = sheet(await json('thread', { args: ['1'], noPaths }, world({ commits: [old] })));
      const column = (name: string): unknown => got.rows[0][got.columns.findIndex((c: any) => c.name === name)];
      expect([column('Repository'), column('Agreed')]).toEqual([repo, 'bob (earlier version), ann']);
    });

  it('list the threads that name one apart from those it was made during', async () => {
    const threads = [{ threadId: 12, named: true }, { threadId: 40, named: false }, { threadId: 41, named: false }];
    const got = sheet(await json('thread', { args: ['1'] }, world({ commits: [made('ddd', [1], { threads })] })));
    const column = (name: string): unknown => got.rows[0][got.columns.findIndex((c: any) => c.name === name)];
    expect([column('Threads'), column('Made during threads')]).toEqual(['t12', 't40, t41']);
  });

  it('are in the export of everything, and nothing is added where there is none', async () => {
    expect((await exported('all', { out: 'd' }, world({ commits }))).names).toEqual(['d']);
    expect(titles(await json('thread', { args: ['1'] }))).not.toContain('Commits');
  });

  it('are left out without a word where an older broker refuses the question', async () => {
    const w = world({ before: (m) => {
      if (m.type === 'commits') throw new MurmurError('bad_request', 'unknown type');
    } });
    expect(titles(await json('thread', { args: ['1'] }, w))).not.toContain('Commits');
    await expect(exported('thread', { args: ['1'] }, world({ before: (m) => {
      if (m.type === 'commits') throw new MurmurError('broker_closed', 'gone');
    } }))).rejects.toThrow('gone');
  });
});

describe('a session, and the tables', () => {
  it('has its details, what waits for it newest first without the notices, its groups and threads', async () => {
    const w = world();
    w.peers = [peer('ann', { runs: 2 })];
    const out = await json('session', { args: ['ann'] }, w);
    expect(out.parts.map((p: any) => p.title)).toEqual(['Details', 'Unanswered', 'Groups', 'Threads']);
    expect(out.parts[0].rows[0]).toContain('/srv/secret');
    expect([out.parts[0].columns.at(-1).name, out.parts[0].rows[0].at(-1)]).toEqual(['Runs', 2]);
    expect(out.parts[1].rows.map((r: unknown[]) => [r[0], r[1], r[4], r[5]])).toEqual([[4, 3, null, 'New'], [1, 1, 'question', 'Old']]);
    expect(out.parts[2].rows).toEqual([['api', 2]]);
    expect(w.asked.find((m) => m.type === 'inbox')).toEqual({ type: 'inbox', unreadOnly: true, handle: 'ann' });
  });

  it('says that only the owner reads what waits for another session, where the broker refuses', async () => {
    const inbox = (): object => { throw new MurmurError('bad_request', 'only the owner reads another inbox'); };
    const [, part] = (await json('session', { args: ['ann'] }, world({ inbox }))).parts;
    expect([part.rows, part.note]).toEqual([[], 'Only the owner can read what waits for another session.']);
  });

  it.each<[string, (handle: string) => object, string]>([
    ['another error', () => { throw new MurmurError('unknown_handle', 'gone'); }, 'gone'],
    ['the owner\'s own inbox, from a very old broker', () => ({ handle: 'sam', threads: [] }), 'Restart the broker to use this.'],
  ])('fails on %s', async (_n, inbox, said) => {
    await expect(exported('session', { args: ['ann'] }, world({ inbox }))).rejects.toThrow(said);
  });

  it.each<[string, Partial<ExportRequest>]>([['session', { args: ['ann'] }], ['sessions', {}], ['health', {}]])(
    '%s leaves out folders, machine names and session ids with --no-paths', async (what, more) => {
      for (const as of ['json', 'html']) {
        expect((await exported(what, { ...more, as, noPaths: true })).text).not.toMatch(/\/srv\/secret|studio-box|sess-123/);
      }
    });

  it('lists sessions without the owner', async () => {
    const [sheet] = (await json('sessions')).parts;
    expect(sheet.rows.map((r: unknown[]) => r[0])).toEqual(['ann', 'bob']);
    expect(sheet.rows[1][6]).toBeNull();
  });

  it.each<[string, string, string[]]>([
    ['usage', 'csv', ['usage-usage-numbers', 'usage-murmur-or-sendmessage', 'usage-tokens-per-day', 'usage-by-session']],
    ['usage', 'svg', ['usage-new-tokens-per-day', 'usage-left-out-by-murmur-part-by-part-tokens-estimate', 'usage-the-same-conversations-other-ways-tokens-estimate']],
    ['health', 'csv', ['health-health-numbers', 'health-who-is-waiting', 'health-waiting-to-be-delivered', 'health-close-to-a-limit', 'health-refused',
      'health-who-wrote-to-whom-in-the-last-hour', 'health-machines']],
    ['groups', 'csv', ['groups-groups', 'groups-members']],
    ['map', 'csv', ['map-map-pairs', 'map-map-sessions']],
    ['sessions', 'csv', ['sessions']],
  ])('%s as %s is a file for each table or chart', async (what, as, names) => {
    expect((await exported(what, { as })).names).toEqual(names.map((n) => 'murmur-' + n + '-2026-12-25.' + as));
  });

  it('keeps nothing reported apart from zero, the newest day first', async () => {
    const out = await json('usage');
    const days = out.parts.find((p: any) => p.title === 'Tokens per day');
    expect(days.rows).toEqual([['2026-12-03', 5, 1], ['2026-12-01', null, null]]);
    expect(out.parts.find((p: any) => p.kind === 'chart').svg).toContain('not counted');
  });

  it('draws the days oldest first when wide and newest first when narrow', async () => {
    const out = await exported('usage');
    const [wide, narrow] = /<div class="wide">(.*?)<\/div><div class="narrow">(.*?)<\/div>/s.exec(out.text)!.slice(1);
    expect(wide).toContain('width="880"');
    expect(narrow).toContain('width="360"');
    expect(narrow!.indexOf('2026-12-03')).toBeLessThan(narrow!.indexOf('2026-12-01'));
  });

  it.each<[string, Partial<ExportRequest>]>([['search', { args: ['i'] }], ['group', { args: ['api'] }], ['session', { args: ['ann'] }],
    ['groups', {}], ['health', {}]])('types the numbers of %s that name something as ids', async (what, more) => {
    const sheets = (await json(what, more)).parts.filter((p: any) => p.kind === 'sheet');
    const named = sheets.flatMap((s: any) => s.columns.filter((c: any) => ['Message', 'Thread', 'Conversation'].includes(c.name) && c.type !== 'text'));
    expect(named.length).toBeGreaterThan(0);
    expect([...new Set(named.map((c: any) => c.type))]).toEqual(['id']);
  });

  it('says so where no full day is counted yet', async () => {
    const w = world();
    Object.assign(w.usage, { other: null });
    expect((await json('usage', {}, w)).parts.find((p: any) => p.kind === 'chart' && p.title.startsWith('The same')).note).toBe('No full day has been counted yet.');
  });

  it('says where the broker lists no more', async () => {
    const parts = (await json('health')).parts;
    expect(parts.map((p: any) => p.note)).toEqual([undefined, 'The first 1 of 3: the broker lists no more.', undefined, undefined, undefined, undefined, undefined]);
  });
});

describe('a search', () => {
  it('has every hit with its whole text', async () => {
    const out = await json('search', { args: ['in', 'side'] }, world({ threads: [thread(1, [msg(1, 'in side\nwhole'), msg(2, 'in side 2'), msg(3, 'in side 3')])] }));
    expect(out.title).toBe('Search: in side');
    expect(out.parts[0].rows.map((r: unknown[]) => r[8])).toEqual(['in side 3', 'in side 2', 'in side\nwhole']);
    expect(out.parts[0].note).toBeUndefined();
  });

  it('says when no message has all the words, and which one was replaced', async () => {
    const w = world({ threads: [thread(1, [msg(1, 'vague'), msg(2, 'vague too', { supersedes: 1 })])] });
    const [sheet] = (await json('search', { args: ['vague'] }, w)).parts;
    expect(sheet.note).toContain('No message has all these words.');
    expect(sheet.rows.map((r: unknown[]) => r[7])).toEqual(['', 'm2']);
  });

  it.each([
    [false, 'murmur-search-srv-secret-2026-12-25.csv'],
    [true, 'murmur-search-2026-12-25.csv'],
  ])('for a path, with --no-paths %s, names the file %s', async (noPaths, name) => {
    expect((await exported('search', { args: ['/srv/secret'], as: 'csv', noPaths })).names).toEqual([name]);
  });

  it('fails when a hit cannot be read', async () => {
    const w = world();
    w.before = (m) => {
      if (m.type === 'thread') w.threads[0]!.messages = [];
    };
    await expect(runExport(context(w, folder()), request('search', { args: ['Plan'] }))).rejects.toThrow('m1 could not be read');
  });
});

describe('where the files go', () => {
  it.each<[string, string[], Partial<ExportRequest>, string[]]>([
    ['a name for one file', [], { out: 'x.html' }, ['x.html']],
    ['a folder that is there', ['d'], { out: 'd' }, ['d/murmur-map-2026-12-25.html']],
    ['a folder for two files', [], { out: 'd', as: 'csv' }, ['d/murmur-groups-groups-2026-12-25.csv', 'd/murmur-groups-members-2026-12-25.csv']],
  ])('takes --out as %s', async (_n, there, more, wrote) => {
    const cwd = folder();
    for (const d of there) mkdirSync(join(cwd, d));
    const out = await exported(more.as === 'csv' ? 'groups' : 'map', more, world(), cwd);
    expect(out.paths).toEqual(wrote.map((p) => join(cwd, p)));
  });

  it('never overwrites, and checks every name before the first file', async () => {
    const cwd = folder();
    const second = join(cwd, 'murmur-groups-members-2026-12-25.csv');
    writeFileSync(second, 'mine');
    await expect(runExport(context(world(), cwd), request('groups', { as: 'csv' }))).rejects.toThrow(second + ' is already there');
    expect(readdirSync(cwd)).toEqual(['murmur-groups-members-2026-12-25.csv']);
    expect(readFileSync(second, 'utf8')).toBe('mine');
  });

  it('says what failed when a file cannot be written', async () => {
    await expect(runExport(context(world(), folder()), request('map', { out: 'no/such/x.html' })))
      .rejects.toThrow('murmur export failed and removed what it had written: ENOENT');
  });
});

describe('everything', () => {
  it('is a new folder with an index that links every file', async () => {
    const out = await exported('all');
    const dir = out.paths[0]!;
    expect(basename(dir)).toBe('murmur-all-2026-12-25');
    const files = readdirSync(dir).sort();
    const index = readFileSync(join(dir, 'index.html'), 'utf8');
    expect([...index.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(files.filter((f) => f !== 'index.html'));
    expect(files).toContain('murmur-thread-1-2026-12-25.html');
    expect(files).toContain('murmur-thread-2-2026-12-25.json');
    expect(files).not.toContain('murmur-thread-3-2026-12-25.html');
    expect(files).toContain('murmur-by-session-2026-12-25.csv');
    expect(index).toContain('The drawing of the map is not in this folder');
    expect([...index.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]))
      .toEqual(['Title', 'Group', 'Messages', 'Last message', 'HTML', 'JSON', 'Table', 'CSV', 'JSON']);
    expect(index).toContain('<td data-l="Group">api</td><td class="r" data-l="Messages">3</td><td class="t" data-l="Last message">1970-01-01 00:00:01 +00:00</td>'
      + '<td><a href="murmur-thread-1-2026-12-25.html">HTML</a></td>');
    expect([...index.matchAll(/<a [^>]*>([^<]*)<\/a>/g)].every((m) => ['HTML', 'CSV', 'JSON'].includes(m[1]!))).toBe(true);
  });

  it('goes into an empty folder, and not into one that holds something or onto a file', async () => {
    const cwd = folder();
    mkdirSync(join(cwd, 'd'));
    expect((await exported('all', { out: 'd' }, world(), cwd)).paths).toEqual([join(cwd, 'd')]);
    writeFileSync(join(cwd, 'file'), '');
    for (const out of ['d', 'file']) {
      await expect(runExport(context(world(), cwd), request('all', { out }))).rejects.toThrow('is already there and not an empty folder');
    }
  });

  it('leaves nothing behind when the broker refuses what only the owner may read', async () => {
    const cwd = folder();
    const w = world({ before: (m) => {
      if (m.type === 'health') throw new MurmurError('bad_request', 'only the owner reads health');
    } });
    await expect(runExport(context(w, cwd), request('all'))).rejects.toThrow('only the owner reads health');
    expect(readdirSync(cwd)).toEqual([]);
  });

  it.each([
    ['the broker', new MurmurError('broker_closed', 'gone'), 'gone'],
    ['anything else', new Error('disk'), 'murmur export failed and removed what it had written: disk'],
  ])('says what %s did, also when the folder holds a file of someone else and stays', async (_n, error, said) => {
    const cwd = folder();
    const w = world({ before: (m) => {
      // Asked for after the folder is made.
      if (m.type !== 'thread') return;
      writeFileSync(join(cwd, 'd', '.DS_Store'), '');
      throw error;
    } });
    await expect(runExport(context(w, cwd), request('all', { out: 'd' })))
      .rejects.toThrow(said + '; ' + join(cwd, 'd') + ' stays, it holds files this run did not write');
    expect(readdirSync(join(cwd, 'd'))).toEqual(['.DS_Store']);
  });

  it.each([
    ['the broker', new MurmurError('broker_closed', 'gone'), 'gone'],
    ['anything else', new Error('disk'), 'murmur export failed and removed what it had written: disk'],
  ])('removes what it wrote when %s fails halfway', async (_n, error, said) => {
    const cwd = folder();
    let reads = 0;
    const w = world({ before: (m) => {
      if (m.type === 'thread' && ++reads === 3) throw error;
    } });
    await expect(runExport(context(w, cwd), request('all', { out: 'd' }))).rejects.toThrow(said);
    expect(existsSync(join(cwd, 'd'))).toBe(false);
  });
});
