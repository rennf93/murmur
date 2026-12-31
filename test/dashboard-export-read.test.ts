import { describe, expect, it } from 'vitest';

// What a page asks of export-read.js beyond what the command does (export.test.ts): the rows it shows, in its order.
type Found = { name: string; title: string; parts: Array<{ kind: string; title: string; note?: string; rows: unknown[][] }> };
const read = await import(new URL('../dashboard/export-read.js', import.meta.url).href) as Record<string, any>;
const tables = await import(new URL('../dashboard/export-tables.js', import.meta.url).href) as Record<string, any>;

const peer = (handle: string, more: object = {}): object => ({
  handle, display: null, isOwner: false, presence: 'idle', unread: 0, lastActivityAgeMs: null, createdAt: 1, archived: false, cwd: '/srv/' + handle, ...more,
});
const usage = {
  since: '2026-12-01', days: [{ day: '2026-12-02', fresh: 3, cached: 0 }], left: { lookup: 0, card: 0, shortened: 0, own: 0 }, other: null,
  sessions: [{ handle: 'ann', chars: 0, left: 0 }, { handle: 'bob', chars: 0, left: 0 }],
  served: { chars: 40 }, versus: { messages: 3, copies: 7, tools: 0, quiet: 1, waited: 0, longestMs: 0, asked: 0, answered: 0, found: 2 },
};
const health = {
  version: '1.2.3', startedAt: 5, waiting: [], waitingTotal: 0, undelivered: { messages: 4, list: [], sessions: 0 }, near: { sessions: [] },
  refused: { last: [], total: 6 }, machines: [{ name: 'a', live: 2 }, { name: 'b', live: 1 }],
  pairs: [{ a: 'ann', b: 'bob', count: 2 }, { a: 'cat', b: 'ann', count: 3 }],
};
const source = {
  status: async () => ({ peers: [peer('ann'), peer('bob'), peer('sam', { isOwner: true })], now: 10 }),
  groups: async () => [{ name: 'a', members: ['ann'] }, { name: 'b', members: ['bob'] }],
  usage: async () => usage,
  health: async () => health,
  commits: async () => ({ on: true, commits: [] }),
  map: async (since: number) => ({
    pairs: [{ a: 'ann', b: 'bob', count: since }],
    sessions: [{ handle: 'bob', sent: 1, threads: 1, at: 3 }, { handle: 'cat', sent: 2, threads: 1, at: 4 }, { handle: 'ann', sent: 1, threads: 2, at: 5 }],
  }),
};
const ctx = (noPaths = false): object => ({ source, noPaths });
const firsts = (found: Found, title: string): unknown[] => found.parts.find((p) => p.kind === 'sheet' && p.title === title)!.rows.map((r) => r[0]);

describe('what an export calls a thread', () => {
  const part = (more: object) => ({ threadId: 4, name: 'api', messages: [{ id: 1, sender: 'ann', body: 'opening line', deliveries: [] }], ...more });
  it.each<[string, object, string]>([
    ['the assistant\'s title', { title: 'Retry limit' }, 'Retry limit'],
    ['else the name', {}, 'api'],
    ['else the opening line', { name: null }, 'opening line'],
  ])('is %s', (_, more, title) => {
    const sub = { threadId: 9, parent: 4, name: null, first: 'f', title: 'Grown out' };
    const got = read.talk({ peers: [], groups: [], tags: false }, [sub], [part(more)], new Map()) as { title: string; subthreads: object[] };
    expect([got.title, got.subthreads]).toEqual([title, [{ threadId: 9, title: 'Grown out' }]]);
  });

  it.each<[string, object[], string[], unknown[][]]>([
    ['with the topic beside a title', [{ title: 'Retry limit', name: 'api' }, { name: 'Mine' }], ['Thread', 'Title', 'Topic', 'Group'], [['Retry limit', 'api'], ['Mine', null]]],
    ['without that column where nothing has one', [{ name: 'Mine' }], ['Thread', 'Title', 'Group'], [['Mine']]],
  ])('lists it %s', (_, threads, columns, cells) => {
    const found = tables.threadSheet({}, threads.map((t, n) => ({ threadId: n, participants: [], ...t }))) as { columns: Array<{ name: string }>; rows: unknown[][] };
    expect(found.columns.map((c) => c.name).slice(0, columns.length)).toEqual(columns);
    expect(found.rows.map((r) => r.slice(1, columns.length - 1))).toEqual(cells);
  });
});

describe('the commits of one list', () => {
  const commit = { repo: 'studio/api', sha: 'abc', title: 'Limit', at: 1, files: [], sessions: [], threads: [], verdicts: [], checkpoint: null };

  it.each<[object, string]>([[{ thread: 4 }, 't4'], [{ session: 'ann' }, 'ann']])('is named after whose they are: %j', async (query, name) => {
    const got = await read.commits({ source: { commits: async () => ({ on: true, commits: [commit] }) } }, query);
    expect([got.name, got.title, got.parts[0].rows.length]).toEqual(['commits-' + name, 'Commits of ' + name, 1]);
  });
});

describe('a list is read in the order a page shows it', () => {
  it.each<[string, () => Promise<Found>, string, unknown[]]>([
    ['sessions', () => read.sessions(ctx(), ['sam', 'ann', 'gone']), 'Sessions', ['sam', 'ann']],
    ['groups', () => read.groups(ctx(), ['b']), 'Groups', ['b']],
    ['the members of one group', () => read.groups(ctx(), ['b']), 'Members', ['b']],
    ['the sessions of usage', () => read.usage(ctx(), { days: 7 }, ['bob', 'ann']), 'By session', ['bob', 'ann']],
  ])('for %s', async (_n, get, title, want) => {
    expect(firsts(await get(), title)).toEqual(want);
  });

  it('for a period of the map', async () => {
    expect((await read.map(ctx(), 7)).parts[0].rows[0][2]).toBe(7);
  });
});

const rows = (found: Found, title: string): unknown[][] => found.parts.find((p) => p.title === title)!.rows;
const shown = (handles: string[], more: object = {}): object => ({
  handles, numbers: { need: 3, working: 1, live: 2, waiting: null, problems: 0 }, listed: 1,
  attention: [{ what: 'Ship it', from: 'ann', kind: 'action', messageId: 7, threadId: 2, since: 9 }, { what: 'Down', kind: 'problem' }], ...more,
});

describe('the Overview', () => {
  const HITS = [{ id: 4, threadId: 1, firstLine: 'x' }];

  it('has its numbers, every row that needs attention, who is there, who waits, what was decided, the days and the groups', async () => {
    const found: Found = await read.overview(ctx(), shown(['sam', 'ann', 'bob'], { hits: HITS }));
    expect(found.parts.map((p) => p.title)).toEqual(
      ['Overview numbers', 'Needs attention', 'Right now', 'Who is waiting', 'Since you left', 'New tokens per day', 'Groups']);
    expect(rows(found, 'Overview numbers')).toEqual([[3, 1, 2, null, 0]]);
    expect(rows(found, 'Needs attention')).toEqual([['Ship it', 'ann', 'action', 7, 2, 9], ['Down', null, 'problem', null, null, null]]);
    expect(found.parts[1]!.note).toBe('The first 1 of 3: the broker lists no more.');
    expect(found.parts[2]!.rows).toEqual([['sam', null, '/srv/sam', '', 0], ['ann', 'idle', '/srv/ann', 'bob, cat', 5], ['bob', 'idle', '/srv/bob', 'ann', 2]]);
    expect(firsts(found, 'Since you left')).toEqual([4]);
  });

  it('leaves out folders with the switch, and decisions the page does not have', async () => {
    const found: Found = await read.overview(ctx(true), shown(['ann']));
    expect(found.parts.map((p) => p.title)).not.toContain('Since you left');
    expect(rows(found, 'Right now')).toEqual([['ann', 'idle', 'bob, cat', 5]]);
  });
});

describe('the panels that are numbers or lists', () => {
  const reading = (answer: object): object => ({ source: { ...source, usage: async () => ({ ...usage, ...answer }) } });

  it.each<[string, () => Promise<Found>, string, unknown[][]]>([
    ['usage', () => read.usage(ctx(), { days: 7 }), 'Usage numbers', [[3, 0, 10, 0]]],
    ['usage that nobody reported', () => read.usage(reading({ days: [{ day: '2026-12-02', fresh: null, cached: null }] }), { days: 7 }),
      'Usage numbers', [[null, null, 10, 0]]],
    ['health', () => read.health(ctx()), 'Health numbers', [['1.2.3', 5, 3, 4, 6]]],
    ['the sessions of the map, most sent first', () => read.map(ctx()), 'Map sessions', [['cat', 2, 1, 4], ['ann', 1, 2, 5], ['bob', 1, 1, 3]]],
    ['murmur or SendMessage', () => read.usage(ctx(), { days: 7 }), 'murmur or SendMessage', [
      ['One message, several readers', 3, '3 messages, each written once', '7 calls, one for each reader'],
      ['News that needs no answer', 1, '1 one-line card, and no session was started for it', 'Each one starts a turn in an idle session'],
      ['Looking something up again', 2, '2 times, from the shared threads', 'Each session has only its own transcript'],
    ]],
  ])('has %s', async (_n, get, title, want) => {
    expect(rows(await get(), title)).toEqual(want);
  });

  it.each<[string, object, number, string]>([
    ['a broker that counts it', {}, 3, 'The same messages would have taken 7 calls of SendMessage. murmur took 3.'],
    ['an older one', { versus: undefined }, 0, 'Restart the broker to use this.'],
  ])('heads murmur or SendMessage with the words of the page: %s', async (_n, answer, length, note) => {
    const found: Found = await read.usage(reading(answer), { days: 7 });
    const part = found.parts.find((p) => p.title === 'murmur or SendMessage')!;
    expect([part.rows.length, part.note]).toEqual([length, note]);
  });
});

describe('one table of a page', () => {
  it.each([[true, 'usage By session'], [false, 'usage']])('is a report of its own, named with it: %s', async (named, name) => {
    const found = read.only(await read.usage(ctx(), { days: 7 }), 'By session', named);
    expect([found.name, found.title, found.parts.length]).toEqual([name, 'By session, last 7 days', 1]);
  });

  it('can be a chart, named as the command names its file', async () => {
    const found = read.only(await read.usage(ctx(), { days: 7 }), 'New tokens per day');
    expect([found.name, found.parts.length, found.parts[0].kind]).toEqual(['usage New tokens per day', 1, 'chart']);
  });

  it('that the switch leaves out altogether is refused', async () => {
    const all = await read.health(ctx(true));
    expect(() => read.only(all, 'Machines')).toThrow('this table holds only what the switch leaves out');
  });

  it('of a search is named after the words that were typed', async () => {
    const none = { source: { search: async () => ({ total: 0, hits: [] }) }, noPaths: false };
    expect((await read.search(none, { query: 'zebra*' }, 'zebra')).name).toBe('search zebra');
  });
});

describe('the title says what a page was narrowed to', () => {
  it.each<[string, () => Promise<Found>, string]>([
    ['usage', () => read.usage(ctx(), { days: 14, group: 'api' }), 'Usage, last 14 days, @api'],
    ['usage of one session over all days', () => read.usage(ctx(), { days: 0, group: null, session: 'ann' }), 'Usage, ann'],
    ['usage as the command asks for it', () => read.usage(ctx(), { days: 0 }), 'Usage'],
    ['sessions', () => read.sessions(ctx(), [], 'archived'), 'Sessions, archived'],
    ['the map', () => read.map(ctx(), 7, 'last day'), 'Map, last day'],
    ['a search', () => read.search({ source: { search: async () => ({ total: 0, hits: [] }) } }, { query: 'a' }, 'a', 'from ann'), 'Search: a, from ann'],
    ['one table of usage', async () => read.only(await read.usage(ctx(), { days: 7 }), 'By session'), 'By session, last 7 days'],
  ])('for %s', async (_n, get, title) => {
    expect((await get()).title).toBe(title);
  });
});

describe('usage with one day chosen', () => {
  const DAY = '2026-12-02';
  const ofDay = {
    ...usage, days: [{ day: DAY, fresh: 900, cached: 0 }], left: { lookup: 400, card: 0, shortened: 0, own: 0 },
    sessions: [{ handle: 'cat', chars: 0, left: 0 }, { handle: 'bob', chars: 0, left: 0 }],
    versus: { ...usage.versus, messages: 1, copies: 1, quiet: 0, found: 4 },
  };
  const chosen = (answer: object = ofDay): object => ({ source: { usage: async (q: { day?: string }) => (q.day ? answer : usage) } });
  const get = (answer?: object): Promise<any> => read.usage(chosen(answer), { days: 14, group: 'api', day: DAY }, ['bob', 'cat']);
  const LEFT = 'Left out by murmur, part by part (tokens, estimate)';

  it('has the days of the period and the rest of the day, as the page does', async () => {
    const found = await get();
    expect(found.parts.map((p: { title: string }) => p.title)).toEqual(
      ['Usage numbers, ' + DAY, 'murmur or SendMessage, ' + DAY, 'New tokens per day', LEFT + ', ' + DAY, 'Tokens per day', 'By session, ' + DAY]);
    expect(found.title).toBe('Usage, last 14 days, @api');
    expect(firsts(found, 'By session, ' + DAY)).toEqual(['bob', 'cat']);
    expect(found.parts[0].rows).toEqual([[900, 0, 10, 100]]);
    expect(found.parts[1].rows.map((r: unknown[]) => r.slice(0, 2))).toEqual([['Looking something up again', 4]]);
    expect(found.parts[1].note).toBe('SendMessage could have carried these messages, but not what is listed here.');
    expect(found.parts[4].rows).toEqual([['2026-12-02', 3, 0]]);
    expect(found.parts[3].svg).toContain('>100</text>');
  });

  it.each([
    ['New tokens per day', 'New tokens per day, last 14 days, @api'],
    ['Tokens per day', 'Tokens per day, last 14 days, @api'],
    [LEFT, LEFT + ', ' + DAY + ', @api'],
    ['By session', 'By session, ' + DAY + ', @api'],
    ['Usage numbers', 'Usage numbers, ' + DAY + ', @api'],
    ['murmur or SendMessage', 'murmur or SendMessage, ' + DAY + ', @api'],
  ])('saves %s alone under its own title', async (part, title) => {
    const found = read.only(await get(), part);
    expect([found.name, found.title, found.parts.length]).toEqual(['usage ' + part, title, 1]);
  });

  it('saves nothing when the broker does not know a day', async () => {
    await expect(get({ days: null })).rejects.toThrow('Restart the broker to use this.');
  });
});

describe('everything', () => {
  const message = (id: number, threadId: number, supersedes: number | null = null): object =>
    ({ id, threadId, sender: 'ann', body: 'm' + String(id), supersedes, createdAt: id, references: [], deliveries: [] });
  const thread = (threadId: number, messages: object[], more: object = {}): object => ({ threadId, name: null, messages, ...more });
  // Thread 1 goes on in 2; what replaced its message stands in 3.
  const threads: Record<number, object> = {
    1: thread(1, [message(1, 1)], { continuedBy: 2 }), 2: thread(2, [message(2, 2)], { continues: 1 }), 3: thread(3, [message(4, 3, 1), message(3, 3, 1)]),
  };
  const listed = (threadId: number): object => ({ threadId, lastAt: 10 - threadId, parent: null, name: null, first: 'x' });
  const bus = (ids: number[], asked: number[] = []): object => ({
    ...source, usage: async () => usage, map: async () => ({ pairs: [], sessions: [] }), health: async () => ({ ...health, pairs: [] }),
    threads: async () => ids.map(listed), thread: async (id: number) => { asked.push(id); return threads[id]; },
  });

  it('holds the tables and every conversation once, and reads each thread once', async () => {
    const asked: number[] = [];
    const steps: number[][] = [];
    const found = await read.everything({ source: bus([2, 1, 3], asked), step: (n: number, of: number) => steps.push([n, of]) });
    const talks = found.parts.filter((p: { kind: string }) => p.kind === 'talk');
    expect(talks.map((t: { threads: Array<{ threadId: number }> }) => t.threads.map((x) => x.threadId))).toEqual([[1, 2], [3]]);
    expect(talks[0].replaced).toEqual({ 1: 4 });
    expect([asked, steps]).toEqual([[1, 2, 3], [[1, 3], [2, 3], [3, 3]]]);
    expect(found.parts.slice(0, 3).map((p: { title: string }) => p.title)).toEqual(['Sessions', 'Groups', 'Members']);
    expect([found.name, found.title]).toEqual(['all', 'murmur: everything']);
  });

  it('reads the thread a conversation went on in since the list was read', async () => {
    const asked: number[] = [];
    const found = await read.everything({ source: bus([1], asked) });
    expect(found.parts.at(-1).threads.map((t: { threadId: number }) => t.threadId)).toEqual([1, 2]);
    expect(asked).toEqual([1, 2]);
  });

  it('of a bus with no thread is the tables', async () => {
    const found = await read.everything({ source: bus([]) });
    expect(found.parts.filter((p: { kind: string }) => p.kind === 'talk')).toEqual([]);
    expect(found.parts.length).toBeGreaterThan(5);
  });
});

describe('the export of the tree', () => {
  it('lists its threads, asked for as the longer list', async () => {
    const asked: unknown[] = [];
    const listed = { threadId: 4, title: 'Ports', group: null, state: 'open', archived: false, messages: 2, at: 9, participants: ['ann'], parent: null, waitsFor: [] };
    const map = async (...args: unknown[]): Promise<object> => {
      asked.push(args);
      return { threads: [listed, { ...listed, threadId: 5, direct: 'ann' }, { ...listed, threadId: 6, general: true, archived: true, parent: 4 }] };
    };
    const found = await read.tree({ source: { map }, noPaths: false }, 7, 'last week') as Found;
    expect([asked, found.name, found.title]).toEqual([[[7, true]], 'tree', 'Tree, last week']);
    expect(found.parts[0]!.rows.map((r) => [r[0], r[3], r[4], r[5]])).toEqual([[4, 'topic', null, 'open'], [5, 'direct', null, 'open'], [6, 'general', 4, 'archived']]);
  });
});

describe('what an export says of compactions', () => {
  it('carries the count and the context, and nothing where neither is known', () => {
    const peers = [peer('ann', { compactions: 3, context: 184000 }), peer('bob', { compactions: 0, context: 9 }), peer('cat'), peer('dee', { compactions: 1, context: 0 })];
    const found = tables.sessionSheet({}, { now: 10, groups: [] }, 'Sessions', peers) as { columns: Array<{ name: string }>; rows: unknown[][] };
    const at = found.columns.findIndex((c) => c.name === 'Compacted');
    expect(found.rows.map((r) => r.slice(at, at + 2))).toEqual([[3, 184000], [null, 9], [null, null], [1, null]]);
  });
});

describe('what an export says of a session that an error stopped', () => {
  const ann = peer('ann', { stopped: 'Limit' });
  const at = { now: 10, peers: [ann], groups: [] };
  it.each<[string, () => { columns: Array<{ name: string }>; rows: unknown[][] }]>([
    ['the sessions', () => tables.sessionSheet({}, at, 'Sessions', [ann])],
    ['the members', () => tables.memberSheet({}, at, [{ name: 'g', members: ['ann'] }])],
    ['Right now', () => tables.rightNowSheet({}, at, [], [ann])],
  ])('in the sheet of %s', (_n, sheet) => {
    const { columns, rows: said } = sheet();
    expect(said[0]![columns.findIndex((c) => c.name === 'State')]).toBe('stopped');
  });
});

describe('the sheet of search hits', () => {
  const hit = { id: 1, threadId: 1, createdAt: 1, sender: 'ann', kind: null, verdict: null, references: [] };
  const names = (hits: object[]): string[] => tables.hitsSheet(ctx(), hits, () => 'x').columns.map((c: { name: string }) => c.name);

  it('has a column for files only where a hit has one', () => {
    const files = [{ id: 1, name: 'a.png', type: 'image/png', size: 1 }];
    expect(names([hit])).not.toContain('Files');
    expect(tables.hitsSheet(ctx(), [hit, { ...hit, id: 2, files }], () => 'x').rows.map((r: unknown[]) => r.at(-1))).toEqual([null, 'a.png (picture, 1 B)']);
  });
});
