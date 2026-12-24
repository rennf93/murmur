import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// What a chat address says about the thread list, both ways.
interface State { threads: object[]; index: Map<number, object>; view: string; people: boolean; tfilter: string; kinds: Set<string>; person: string | null; peerQ: string; words: string; inbox: object | null; peerMap: Map<string, object> }
interface Rows {
  listAsk: () => Record<string, string | null>;
  listAddress: (path: string) => string;
  readList: (params: Record<string, string>) => void;
  baseRows: () => Array<{ id: number; preview: string; hit?: object }>;
}
let rows: Rows;
let state: State;
let filterQS: () => string;

beforeAll(async () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal('document', { documentElement: { dataset: { root: '/' } } });
  vi.stubGlobal('location', { href: 'http://x/chat', pathname: '/chat' });
  // Builds its toast box as it loads, and nothing here says anything.
  vi.doMock(new URL('../dashboard/windows.js', import.meta.url).pathname, () => ({ toast: () => {} }));
  const load = (file: string): Promise<unknown> => import(new URL('../dashboard/' + file, import.meta.url).href);
  rows = await load('list-rows.js') as Rows;
  state = (await load('state.js') as { state: State }).state;
  filterQS = (await load('store.js') as { filterQS: () => string }).filterQS;
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
beforeEach(() => { rows.readList({}); });

describe('the list in a chat address', () => {
  it.each([
    ['nothing', {}, '/chat/t12'],
    ['the threads tab and a filter', { list: 'threads', show: 'open' }, '/chat/t12?list=threads&show=open'],
    ['kinds, in one order and once each', { kinds: 'question,action,question' }, '/chat/t12?kinds=action%2Cquestion'],
    ['a person', { with: 'api-lead' }, '/chat/t12?with=api-lead'],
    ['the words over the list', { list: 'threads', words: ' retry limit ' }, '/chat/t12?list=threads&words=retry+limit'],
    ['the People tab and its search words', { list: 'people', q: 'rev' }, '/chat/t12?list=people&q=rev'],
    ['values nobody knows, left out', { list: 'banana', show: 'banana', kinds: 'banana', banana: '1' }, '/chat/t12'],
  ])('reads %s and writes it back', (_, params, address) => {
    rows.readList(params as Record<string, string>);
    expect(rows.listAddress('/chat/t12')).toBe(address);
  });

  it('keeps the view under the People tab, and goes back to the defaults with a bare address', () => {
    rows.readList({ list: 'threads', show: 'all', kinds: 'fyi', with: 'a', q: 'x' });
    rows.readList({ list: 'people' });
    expect([state.people, state.view, state.tfilter, state.kinds.size, state.person, state.peerQ]).toEqual([true, 'all', 'unarchived', 0, null, '']);
    rows.readList({});
    expect([state.people, state.view]).toEqual([false, 'waiting']);
  });
});

describe('the words over the list', () => {
  it.each([
    ['nothing', '  ', ''],
    ['a beginning', 'retr', '&text=retr&words=retr'],
    ['two words', 'retry limit', '&text=retry+limit&words=retry+limit'],
    ['an id', 't12', '&text=t12&words=t12'],
    ['only marks', '%', '&text=%25&words=%25'],
  ])('ask the broker for %s', (_, words, asked) => {
    rows.readList({ list: 'threads', words });
    expect(filterQS()).toBe('&filter=unarchived' + asked);
    rows.readList({ words });
    expect(filterQS()).toBe('&filter=unarchived');
  });

  it.each([
    ['nothing', '', [8, 7]],
    ['a word of a waiting message that is not the title', 'port', [7]],
    ['two words from two places', 'ann LIMITS', [7]],
    ['an id', 't8', [8]],
    ['a word nobody wrote', 'banana', []],
  ])('find on Waiting %s', (_, words, ids) => {
    const known = { threadId: 7, first: 'Rate limits', name: null, messages: 2, participants: ['ann'], kinds: [], lastAt: 1 };
    state.index = new Map([[7, known]]);
    state.inbox = { threads: [
      { threadId: 7, unread: 1, messages: [{ id: 70, seq: 1, sender: 'ann', firstLine: 'Which port?', createdAt: 1 }] },
      { threadId: 8, unread: 1, messages: [{ id: 80, seq: 0, sender: 'bob', firstLine: 'Ship it?', createdAt: 2 }] },
    ] };
    rows.readList({ words });
    expect(rows.baseRows().map((r) => r.id)).toEqual(ids);
    state.inbox = null;
  });

  it('keep on Threads what the broker found, with its message', () => {
    const hit = { id: 70, sender: 'ann', snippet: 'a \u0002port\u0003' };
    rows.readList({ list: 'threads', words: 'port' });
    state.threads = [{ threadId: 7, first: 'Rate limits', name: null, messages: 2, participants: ['ann'], kinds: [], hit }];
    expect(rows.baseRows().map((r) => r.hit)).toEqual([hit]);
  });
});

describe('the line under a thread', () => {
  it.each([
    ['one message, whose first line is the title', null, 1, ''],
    ['one message under a name', 'Questions from ann', 1, 'ann: Which port?'],
    ['two messages', null, 2, 'ann: Which port?'],
  ])('with %s', (_, name, messages, preview) => {
    const thread = { threadId: 7, first: name ?? 'Which port?', name, messages, participants: ['ann'], kinds: [], latest: { sender: 'ann', firstLine: 'Which port?' } };
    rows.readList({ list: 'threads' });
    state.threads = [thread];
    state.index = new Map([[7, thread]]);
    expect(rows.baseRows().map((r) => r.preview)).toEqual([preview]);
  });
});

describe('the chat address and the history', () => {
  it.each([
    ['already says what the list shows', '', 0],
    ['says something else', '?list=threads', 1],
  ])('is replaced only when it %s', async (_, search, times) => {
    const replaceState = vi.fn();
    vi.stubGlobal('history', { state: null, replaceState });
    vi.stubGlobal('location', { href: 'http://x/chat' + search, pathname: '/chat', search });
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {} });
    const threads = await import(new URL('../dashboard/threads.js', import.meta.url).href) as { sayList: () => void };
    threads.sayList();
    expect(replaceState).toHaveBeenCalledTimes(times);
  });
});
