import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// What a chat address says about the thread list, both ways.
interface State { threads: object[]; index: Map<number, object>; view: string; people: boolean; tfilter: string; kinds: Set<string>; person: string | null; peerQ: string }
interface Rows {
  listAsk: () => Record<string, string | null>;
  listAddress: (path: string) => string;
  readList: (params: Record<string, string>) => void;
  baseRows: () => Array<{ preview: string }>;
}
let rows: Rows;
let state: State;

beforeAll(async () => {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
  vi.stubGlobal('document', { documentElement: { dataset: { root: '/' } } });
  vi.stubGlobal('location', { href: 'http://x/chat', pathname: '/chat' });
  // Builds its toast box as it loads, and nothing here says anything.
  vi.doMock(new URL('../dashboard/windows.js', import.meta.url).pathname, () => ({ toast: () => {} }));
  const load = (file: string): Promise<unknown> => import(new URL('../dashboard/' + file, import.meta.url).href);
  rows = await load('list-rows.js') as Rows;
  state = (await load('state.js') as { state: State }).state;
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
