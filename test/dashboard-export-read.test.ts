import { describe, expect, it } from 'vitest';

// What a page asks of export-read.js beyond what the command does (export.test.ts): the rows it shows, in its order.
type Found = { name: string; title: string; parts: Array<{ kind: string; title: string; note?: string; rows: unknown[][] }> };
const read = await import(new URL('../dashboard/export-read.js', import.meta.url).href) as Record<string, any>;

const peer = (handle: string, more: object = {}): object => ({
  handle, display: null, isOwner: false, presence: 'idle', unread: 0, lastActivityAgeMs: null, createdAt: 1, archived: false, cwd: '/srv/' + handle, ...more,
});
const usage = {
  since: '2026-12-01', days: [{ day: '2026-12-02', fresh: 3, cached: 0 }], left: { lookup: 0, card: 0, shortened: 0, own: 0 }, other: null,
  sessions: [{ handle: 'ann', chars: 0, left: 0 }, { handle: 'bob', chars: 0, left: 0 }],
};
const health = {
  waiting: [], waitingTotal: 0, undelivered: { list: [], sessions: 0 }, near: { sessions: [] }, refused: { last: [], total: 0 }, machines: [],
  pairs: [{ a: 'ann', b: 'bob', count: 2 }, { a: 'cat', b: 'ann', count: 3 }],
};
const source = {
  status: async () => ({ peers: [peer('ann'), peer('bob'), peer('sam', { isOwner: true })], now: 10 }),
  groups: async () => [{ name: 'a', members: ['ann'] }, { name: 'b', members: ['bob'] }],
  usage: async () => usage,
  health: async () => health,
  map: async (since: number) => ({ pairs: [{ a: 'ann', b: 'bob', count: since }] }),
};
const ctx = (noPaths = false): object => ({ source, noPaths });
const firsts = (found: Found, title: string): unknown[] => found.parts.find((p) => p.kind === 'sheet' && p.title === title)!.rows.map((r) => r[0]);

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

describe('the Overview', () => {
  it('has who is there now, who waits, what was decided, the days and the groups', async () => {
    const found: Found = await read.overview(ctx(), ['sam', 'ann', 'bob'], [{ id: 4, threadId: 1, firstLine: 'x' }]);
    expect(found.parts.map((p) => p.title)).toEqual(['Right now', 'Who is waiting', 'Since you left', 'New tokens per day', 'Groups']);
    expect(found.parts[0]!.rows).toEqual([['sam', null, '/srv/sam', '', 0], ['ann', 'idle', '/srv/ann', 'bob, cat', 5], ['bob', 'idle', '/srv/bob', 'ann', 2]]);
    expect(firsts(found, 'Since you left')).toEqual([4]);
  });

  it('leaves out folders with the switch, and decisions the page does not have', async () => {
    const found: Found = await read.overview(ctx(true), ['ann']);
    expect(found.parts.map((p) => p.title)).toEqual(['Right now', 'Who is waiting', 'New tokens per day', 'Groups']);
    expect(found.parts[0]!.rows).toEqual([['ann', 'idle', 'bob, cat', 5]]);
  });
});

describe('one table of a page', () => {
  it.each([[true, 'usage By session'], [false, 'usage']])('is a report of its own, named with it: %s', async (named, name) => {
    const found = read.only(await read.usage(ctx(), { days: 7 }), 'By session', named);
    expect([found.name, found.title, found.parts.length]).toEqual([name, 'By session', 1]);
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
    ['usage', () => read.usage(ctx(), { days: 14 }, undefined, 'last 14 days, @api'), 'Usage, last 14 days, @api'],
    ['sessions', () => read.sessions(ctx(), [], 'archived'), 'Sessions, archived'],
    ['the map', () => read.map(ctx(), 7, 'last day'), 'Map, last day'],
    ['a search', () => read.search({ source: { search: async () => ({ total: 0, hits: [] }) } }, { query: 'a' }, 'a', 'from ann'), 'Search: a, from ann'],
    ['one table of usage', async () => read.only(await read.usage(ctx(), { days: 7 }, undefined, 'last 7 days'), 'By session'), 'By session, last 7 days'],
  ])('for %s', async (_n, get, title) => {
    expect((await get()).title).toBe(title);
  });
});
