import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// What a chat address says about the thread list, both ways.
interface State { threads: object[]; pins: object[] | null; index: Map<number, object>; view: string; people: boolean; tfilter: string; kinds: Set<string>; person: string | null; peerQ: string; words: string; inbox: object | null; peerMap: Map<string, object>; owner: string }
interface Pinned { id: number; message: { id: number } | null; pending?: number }
interface Rows {
  listAsk: () => Record<string, string | null>;
  listAddress: (path: string) => string;
  readList: (params: Record<string, string>) => void;
  baseRows: () => Array<{ id: number; preview: string; hit?: object; group?: string | null }>;
  pinnedRows: () => Pinned[];
  shownRows: () => { pins: Pinned[]; rest: Array<{ id: number }> };
  threadsShown: () => Array<{ id: number }>;
  rowGroups: (group: string | null | undefined, sentTo: string[]) => { team: string | null; more: number; listed: Array<{ name: string; says: string }> };
}
let rows: Rows;
let state: State;
let filterQS: () => string;
let foldSection: (id: string, shut: boolean) => void;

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
  foldSection = (await load('prefs.js') as { foldSection: typeof foldSection }).foldSection;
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

describe('what is pinned', () => {
  const entry = (threadId: number, first: string, more: object = {}): object =>
    ({ threadId, first, name: null, messages: 2, participants: ['ann'], kinds: ['fyi'], lastAt: 1, latest: { sender: 'ann', firstLine: 'Done.' }, ...more });
  const archived = entry(5, 'Old limits', { archived: true, participants: ['bob'], kinds: ['question'] });
  const message = { id: 70, threadId: 7, sender: 'bob', createdAt: 1, firstLine: 'Which port?' };
  beforeEach(() => {
    state.threads = [entry(9, 'Releases'), entry(7, 'Rate limits'), entry(6, 'Docs')];
    state.index = new Map(state.threads.map((t) => [(t as { threadId: number }).threadId, t]));
    state.pins = [{ at: 3, threadId: 7, thread: entry(7, 'Rate limits'), message }, { at: 2, threadId: 9, thread: entry(9, 'Releases') }, { at: 1, threadId: 5, thread: archived }];
    rows.readList({ list: 'threads' });
  });
  afterEach(() => { state.pins = null; state.inbox = null; foldSection('pinned', false); });
  const shown = (): unknown[] => { const { pins, rest } = rows.shownRows(); return [pins.map((r) => (r.message ? 'm' + r.message.id : 't' + r.id)), rest.map((r) => r.id)]; };

  it('stands on top, newest pin first, an archived one too, and no thread stands twice', () => {
    expect(shown()).toEqual([['m70', 't9', 't5'], [7, 6]]);
    expect(rows.threadsShown().map((r) => r.id)).toEqual([9, 5, 7, 6]);
  });

  it('gives every thread its place back when the section is folded', () => {
    foldSection('pinned', true);
    expect(shown()).toEqual([[], [9, 7, 6]]);
    expect(rows.pinnedRows()).toHaveLength(3);
  });

  it.each<[string, Record<string, string>, string[]]>([
    ['a word of the message', { words: 'port' }, ['m70']],
    ['a word of a title', { words: 'old' }, ['t5']],
    ['the name of who wrote the message', { words: 'bob' }, ['m70', 't5']],
    ['a person', { with: 'bob' }, ['t5']],
    ['a kind', { kinds: 'question' }, ['t5']],
  ])('is narrowed by %s', (_, params, pins) => {
    // The broker found no thread for the words.
    if (params.words) state.threads = [];
    rows.readList({ list: 'threads', ...params });
    expect(shown()).toEqual([pins, []]);
  });

  it('keeps a thread the broker found by the words of a message, and what waits in it', () => {
    state.threads = [entry(9, 'Releases', { hit: { id: 90, sender: 'ann', snippet: 'a \u0002port\u0003' } })];
    rows.readList({ list: 'threads', words: 'port' });
    expect(shown()).toEqual([['m70', 't9'], []]);
    state.inbox = { threads: [{ threadId: 9, unread: 2, messages: [{ id: 91, seq: 2, sender: 'ann', firstLine: 'Go?', createdAt: 1 }] }] };
    rows.readList({});
    expect(shown()).toEqual([['m70', 't9', 't5'], []]);
    expect(rows.pinnedRows()[1]!.pending).toBe(2);
  });
});

describe('the line under a thread', () => {
  const PEOPLE = new Map([['me', { handle: 'me', isOwner: true }], ['ann', { handle: 'ann' }]]);
  beforeEach(() => { state.owner = 'me'; state.peerMap = PEOPLE; });
  const long = 'Which port should the service listen on once it has moved behind the new proxy of the whole team, the old one or a free one?';

  it.each([
    ['one message of an unnamed thread, the people, the owner last', null, 'Which port?', 'Which port?', 'ann, You'],
    ['one message of a question thread named after it', 'Which port?', 'Which port?', 'Which port?', 'ann, You'],
    ['a last message that repeats the name', 'Which port?', 'Hello', 'Which port? ', 'ann, You'],
    ['a name the broker cut later than the line', long.slice(0, 120), long.slice(0, 100), long.slice(0, 100), 'ann, You'],
    ['a name set by hand, the message', 'Ports', 'Which port?', 'Which port?', 'ann: Which port?'],
    ['two messages, the last one', null, 'Which port?', 'Port 80.', 'ann: Port 80.'],
    ['a message without text', null, 'Which port?', '', 'ann, You'],
  ])('shows %s', (_, name, first, last, preview) => {
    const thread = { threadId: 7, first, name, messages: 1, participants: ['me', 'ann'], kinds: [], latest: { sender: 'ann', firstLine: last } };
    rows.readList({ list: 'threads' });
    state.threads = [thread];
    state.index = new Map([[7, thread]]);
    expect(rows.baseRows().map((r) => r.preview)).toEqual([preview]);
  });

  it.each([
    ['the inbox says both', { group: 'api', name: 'Releases' }, 'api', 'Releases', 'ann: Ship it?'],
    ['an older broker says neither', {}, undefined, null, 'ann, You'],
  ])('of a waiting thread that is not loaded takes its team and name where %s', (_, said, group, name, preview) => {
    state.index = new Map();
    state.inbox = { threads: [{ threadId: 8, unread: 1, ...said, messages: [{ id: 80, seq: 0, sender: 'ann', firstLine: 'Ship it?', createdAt: 1 }] }] };
    rows.readList({});
    expect(rows.baseRows()).toMatchObject([{ group, name, preview }]);
    state.inbox = null;
  });

  it.each([
    ['a general thread by its people', { general: true, label: 'General: ann, bob' }, 'General: ann, bob'],
    ['a channel, where the page has no name of its own for it', { direct: 'ann', label: 'Direct: ann' }, 'Direct: ann'],
    ['a general thread the owner named', { name: 'Ports', label: 'Ports' }, 'Ports'],
    ['any other by its opening line', { label: 'Which port?' }, null],
  ])('of %s', (_, said, name) => {
    const thread = { threadId: 7, first: 'Which port?', name: null, messages: 3, participants: ['me', 'ann'], kinds: [], latest: { sender: 'ann', firstLine: 'Port 80.' }, ...said };
    rows.readList({ list: 'threads' });
    state.threads = [thread];
    state.index = new Map([[7, thread]]);
    expect(rows.baseRows()).toMatchObject([{ name, preview: 'ann: Port 80.' }]);
  });

  it.each([
    ['the senders and the owner where the one message is the title', ['Ship it?'], 'me', 'ann, You'],
    ['the senders while the owner is not known yet', ['Ship it?'], null, 'ann'],
    ['the newest waiting message where it says more', ['Ship it?', 'Today?'], 'me', 'ann: Today?'],
  ])('of a waiting thread that is not loaded shows %s', (_, lines, owner, preview) => {
    state.owner = owner;
    state.index = new Map();
    state.inbox = { threads: [{ threadId: 8, unread: lines.length,
      messages: lines.map((firstLine, i) => ({ id: 80 + i, seq: i, sender: 'ann', firstLine, createdAt: i })) }] };
    rows.readList({});
    expect(rows.baseRows().map((r) => r.preview)).toEqual([preview]);
    state.inbox = null;
  });
});

describe('the groups of a row', () => {
  const OWN = 'The thread belongs to this group';
  const SENT = 'Sent to the whole group';

  it.each<[string, string | null | undefined, string[], string | null, number, string[]]>([
    ['its own team only', 'api', [], 'api', 0, ['api ' + OWN]],
    ['its team and two others it was sent to', 'api', ['docs', 'data'], 'api', 2, ['api ' + OWN, 'docs ' + SENT, 'data ' + SENT]],
    ['its team once where it was sent there too', 'api', ['api', 'docs'], 'api', 1, ['api ' + OWN, 'docs ' + SENT]],
    ['no badge without a team, the sent group behind', null, ['docs'], null, 1, ['docs ' + SENT]],
    ['the first sent group where an older broker names no team', undefined, ['docs', 'data'], 'docs', 1, ['docs ' + SENT, 'data ' + SENT]],
    ['nothing where there is nothing', null, [], null, 0, []],
  ])('shows %s', (_, own, sent, team, more, listed) => {
    const got = rows.rowGroups(own, sent);
    expect([got.team, got.more, got.listed.map((g) => g.name + ' ' + g.says)]).toEqual([team, more, listed]);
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

describe('a row of a thread the assistant named', () => {
  const row = { threadId: 7, name: 'api', title: 'Retry limit', first: 'opening', participants: ['ann'], messages: 1, lastAt: 1, kinds: [], pending: 0 };
  it.each([['all', ''], ['waiting', 'retry'], ['waiting', 'api']])('goes by the title in the %s view, words "%s"', (view, words) => {
    state.threads = [row];
    state.index = new Map([[7, row]]);
    state.inbox = { threads: [{ threadId: 7, unread: 1, messages: [{ sender: 'ann', firstLine: 'opening', seq: 0, createdAt: 1 }] }] };
    Object.assign(state, { view, words, tfilter: 'all' });
    const got = rows.baseRows() as Array<{ name?: string }>;
    expect(got.map((r) => r.name)).toEqual(['Retry limit']);
  });
});
