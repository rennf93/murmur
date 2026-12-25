import { beforeAll, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser } from './fixtures/dom.js';

const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;

interface View { q: string; kinds: string[]; from: string; group: string; thread: number; since: string; current: boolean; sort: string }
interface Query {
  takeFilters: (text: string, finished: boolean) => { rest: string; from?: string; group?: string; kinds: string[] };
  asWords: (text: string) => string;
  readView: (asked: Record<string, string>) => View;
  viewParams: (v: View) => Record<string, unknown>;
  searchPath: (v: View, offset: number, now: number, limit?: number) => string | null;
  marked: (snippet: string, old?: boolean) => Array<string | Fake>;
}
interface Results { results: (found: object, more: null, words?: string) => unknown; byThread: (hits: object[]) => Array<[number, object[]]>; namesLike: (q: string) => { groups: object[]; sessions: object[] } }

let q: Query;
let r: Results;

beforeAll(async () => {
  vi.resetModules();
  fakeBrowser();
  q = await load<Query>('search-query.js');
  r = await load<Results>('search-results.js');
  const { state } = await load<{ state: Record<string, unknown> }>('state.js');
  Object.assign(state, { groups: [{ name: 'team-api', members: [] }], peers: [{ handle: 'api-lead', display: 'API lead' }, { handle: 'you', isOwner: true }] });
});

describe('dashboard search words', () => {
  it.each([
    ['limit from:bo now', true, { rest: 'limit now', from: 'bo', kinds: [] }],
    ['from:@bo in:@team kind:Question ', false, { rest: '', from: 'bo', group: 'team', kinds: ['question'] }],
    ['limit from:bo', false, { rest: 'limit from:bo', kinds: [] }],
    ['limit from:bo', true, { rest: 'limit ', from: 'bo', kinds: [] }],
    ['kind:nothing here', true, { rest: 'kind:nothing here', kinds: [] }],
  ])('takes the filters out of %j, finished: %s', (text, finished, expected) => {
    expect(q.takeFilters(text, finished)).toEqual(expected);
  });

  it.each([['', ''], ['  ', ''], ['?!', ''], ['a', 'a'], ['token', 'token*'], ['token ', 'token*'], ['pr-12', 'pr-12'], ['m12', 'm12'], ['D-515', 'D-515'], ['why?', 'why?']])(
    'sends %j as %j', (text, expected) => {
      expect(q.asWords(text)).toBe(expected);
    });

  it('reads an address and writes it back, leaving out what nobody knows and what is the default', () => {
    const view = q.readView({ q: 'tok', kinds: 'question,nope,decision', from: 'bo', group: '@team', thread: '7', since: 'week', current: '1', sort: 'new' });
    expect(view).toEqual({ q: 'tok', kinds: ['decision', 'question'], from: 'bo', group: 'team', thread: 7, since: 'week', current: true, sort: 'new' });
    expect(q.viewParams(view)).toMatchObject({ kinds: 'decision,question', thread: 7, current: '1' });
    const bare = q.readView({ thread: '0', since: 'year', sort: 'old', current: 'yes' });
    expect(Object.values(q.viewParams(bare)).filter((v) => v !== null)).toEqual([]);
  });

  it.each([
    [{}, 0, null],
    [{ q: '!' }, 0, null],
    [{ current: '1' }, 0, null],
    [{ q: 'tok' }, 20, '/api/search?q=tok*&limit=20&offset=20'],
    [{ kinds: 'decision', since: 'day' }, 0, '/api/search?q=&kinds=decision&since=13600000&limit=20&offset=0'],
    [{ from: 'bo', group: 't', thread: '3', current: '1', sort: 'new' }, 0,
      '/api/search?q=&sender=bo&group=t&threadId=3&current=1&sort=new&limit=20&offset=0'],
  ])('asks for %j at %i with %s', (asked, offset, expected) => {
    expect(q.searchPath(q.readView(asked as Record<string, string>), offset, 100_000_000)).toBe(expected);
  });

  it.each([
    ['a \u0002b\u0003 [c]', false, ['a ', 'b', ' [c]']],
    ['a [b] c', true, ['a ', 'b', ' c']],
  ])('marks the words of %j, from an old broker: %s', (snippet, old, parts) => {
    const out = q.marked(snippet, old);
    expect(out.map((p) => (typeof p === 'string' ? p : p.textContent))).toEqual(parts);
    expect((out[1] as Fake).tag).toBe('mark');
  });


  it('groups hits by thread in the order of each one\'s best hit', () => {
    const hits = [{ id: 1, threadId: 5 }, { id: 2, threadId: 3 }, { id: 3, threadId: 5 }];
    expect(r.byThread(hits)).toEqual([[5, [hits[0], hits[2]]], [3, [hits[1]]]]);
  });

  it('names each group of hits apart, also when two threads have the same title', () => {
    const hits = [1, 2, 3].map((id) => ({ id, threadId: id, sender: 'bo', firstLine: 'x', snippet: 'x', createdAt: 1, references: [] }));
    const box = document.createElement('div') as unknown as Fake;
    box.append(...[r.results({ hits, total: 3, threads: { 1: { title: 'Limits' }, 2: { title: 'Limits' } } }, null)].flat(2).filter(Boolean) as Fake[]);
    expect(box.querySelectorAll('.sr-thread').map((s) => s.getAttribute('aria-label'))).toEqual(['Limits, t1', 'Limits, t2', 't3']);
  });

  it.each<[string, string, string, string[]]>([
    ['every word, in any case', 'Retry limit of the queue', 'LIMIT retry*', ['Retry', 'limit']],
    ['one word of two', 'Retry limit', 'retry port', []],
    ['no words, a filter only', 'Retry limit', '', []],
    ['marks of a pattern', 'why (not) c++', '(not) c++', ['(not)', 'c++']],
  ])('marks in a title what was searched: %s', (_, title, words, marks) => {
    const hits = [{ id: 1, threadId: 1, sender: 'bo', snippet: 'x', createdAt: 1, references: [] }];
    const box = document.createElement('div') as unknown as Fake;
    box.append(...[r.results({ hits, total: 1, threads: { 1: { title } } }, null, words)].flat(2).filter(Boolean) as Fake[]);
    const head = box.querySelectorAll('h2')[0]!;
    expect([head.textContent, head.querySelectorAll('mark').map((m) => m.textContent)]).toEqual([title, marks]);
  });

  it.each([['api', 1, 1], ['@team', 1, 0], ['api lead', 0, 1], ['', 0, 0]])('finds beside %j %i groups and %i sessions', (words, groups, sessions) => {
    const found = r.namesLike(words);
    expect([found.groups.length, found.sessions.length]).toEqual([groups, sessions]);
  });
});

describe('dashboard search page', () => {
  const hit = (id: number): object => ({ id, threadId: 1, sender: 'bo', firstLine: 'm' + String(id), snippet: 'm' + String(id), createdAt: 1, references: [] });
  const answer = (ids: number[], total: number, any?: true): object => ({ hits: ids.map(hit), total, threads: {}, ...(any ? { any } : {}) });

  /** The page on a broker that gives these answers to its searches, one after the other. */
  async function searched(answers: object[]) {
    vi.resetModules();
    const body = fakeBrowser();
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => {} }), addEventListener: () => {} });
    vi.stubGlobal('location', { pathname: '/search', search: '?q=tok', href: 'http://x/search?q=tok' });
    vi.stubGlobal('history', { state: null, replaceState: () => {} });
    const offsets: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      const offset = /offset=(\d+)/.exec(url)?.[1];
      if (offset === undefined) return new Response(JSON.stringify(url.includes('status') ? { now: 0, peers: [] } : []));
      offsets.push(offset);
      return new Response(JSON.stringify(answers.shift()));
    });
    let page: { open: (main: Fake) => Promise<void> } | undefined;
    vi.doMock(new URL('../dashboard/frame.js', import.meta.url).pathname, () => ({ start: (it: typeof page) => { page = it; } }));
    await load('pages/search.js');
    const main = document.createElement('main') as unknown as Fake;
    body.append(main);
    await page!.open(main);
    const more = async (): Promise<void> => {
      main.querySelector('[data-k="more"]')!.click();
      for (let i = 0; i < 50; i++) await Promise.resolve();
      await new Promise((done) => setImmediate(done));
    };
    const shown = (): string[] => main.querySelectorAll('.sr-hits').flatMap((list) => list.children.map((li) => /m\d+/.exec(li.textContent)![0]));
    const count = (): string => main.querySelector('.sr-count')!.textContent;
    return { more, shown, count, offsets, ended: () => main.querySelector('[data-k="more"]') === null };
  }

  it('adds only hits not shown yet, keeps the first total, and asks on from where it asked last', async () => {
    const p = await searched([answer([1, 2], 4), answer([2, 3], 5), answer([3, 4], 5)]);
    await p.more();
    expect([p.shown(), p.count()]).toEqual([['m1', 'm2', 'm3'], '4 messages']);
    await p.more();
    expect([p.shown(), p.offsets]).toEqual([['m1', 'm2', 'm3', 'm4'], ['0', '2', '4']]);
  });

  it('ends when the broker was asked for all, also when their order changed in between', async () => {
    const p = await searched([answer([1, 2], 3), answer([2], 3)]);
    expect(p.ended()).toBe(false);
    await p.more();
    expect([p.shown(), p.ended()]).toEqual([['m1', 'm2'], true]);
  });

  it('starts from the first page again when the words match another way', async () => {
    const p = await searched([answer([1, 2], 4, true), answer([], 1), answer([5], 1)]);
    await p.more();
    expect([p.shown(), p.count(), p.offsets]).toEqual([['m5'], '1 message', ['0', '2', '0']]);
  });
});
