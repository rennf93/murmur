import { afterEach, describe, expect, it, vi } from 'vitest';
import { Fake, type FakeEvent, fakeBrowser, page } from './fixtures/dom.js';

interface Item { key: string; ask?: object }
interface Piece { text: string; bold?: boolean; all?: boolean }
interface Rules {
  sinceLine: (hits: Array<{ kind: string }>, counts?: Record<string, number>) => Piece[] | null;
  sinceTotal: (hits: Array<{ kind: string }>, counts?: Record<string, number>) => number;
  cut: (all: Item[], unseen: number, most: number) => { shown: Item[]; mine: number; other: number };
}
const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
const rules = (): Promise<Rules> => load<Rules>('overview-rules.js');

describe('dashboard overview rows that do not fit', () => {
  const mine = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({ key: 'm' + String(i), ask: {} }));
  const rest = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({ key: 'p' + String(i) }));
  it.each([
    ['all of them', 2, 1, 0, 'm0 m1 p0', 0, 0],
    ['messages for the owner, past the limit and unlisted', 9, 0, 3, 'm0 m1 m2 m3', 8, 0],
    ['a problem that messages would push off', 12, 1, 0, 'm0 m1 m2 p0', 9, 0],
    ['problems and questions', 1, 6, 0, 'm0 p0 p1 p2', 0, 3],
    ['both', 6, 3, 0, 'm0 m1 m2 p0', 3, 2],
  ])('%s', async (_, owned, others, unseen, shown, moreMine, moreOther) => {
    const found = (await rules()).cut([...mine(owned), ...rest(others)], unseen, 4);
    expect([found.shown.map((x) => x.key).join(' '), found.mine, found.other]).toEqual([shown, moreMine, moreOther]);
  });
});

describe('dashboard overview "Since you left"', () => {
  it.each([
    ['nothing was asked yet', null, false],
    ['nothing was ever counted', { days: [], since: null }, false],
    ['something was counted', { days: [], since: '2026-01-01' }, true],
  ])('shows the usage panel or not when %s', async (_, usage, shown) => {
    expect((await rules() as unknown as { counted: (u: unknown) => boolean }).counted(usage)).toBe(shown);
  });
  it.each([
    ['the three kinds and the rest', ['pivot'], { pivot: 1, blocker: 2, decision: 1, none: 40, question: 6 }, '1 decision, 2 blockers, 1 pivot and 46 other messages.', '46 other messages', 4],
    ['more decisions than the list holds', ['decision'], { decision: 120 }, '120 decisions.', undefined, 120],
    ['one other message', ['decision'], { decision: 1, none: 1 }, '1 decision and 1 other message.', '1 other message', 1],
    ['none of the kinds', [], { status: 46 }, '46 messages, no decision, pivot or blocker.', '46 messages', 0],
    ['a broker that counts nothing', ['decision', 'blocker', 'pivot'], undefined, '1 decision, 1 blocker and 1 pivot.', undefined, 3],
    ['nothing at all', [], {}, undefined, undefined, 0],
  ])('says %s', async (_, kinds, counts, said, link, total) => {
    const hits = kinds.map((kind) => ({ kind }));
    const pieces = (await rules()).sinceLine(hits, counts);
    expect((await rules()).sinceTotal(hits, counts)).toBe(total);
    expect(pieces?.map((p) => p.text).join('')).toBe(said);
    expect(pieces?.find((p) => p.all)?.text).toBe(link);
  });
});

interface Message { id: number; threadId: number; sender: string; kind: string; firstLine: string; createdAt: number }
interface Page {
  paint: () => number;
  host: Fake;
  rows: () => Fake[];
  button: (name: string, within?: Fake) => Fake;
  box: () => Fake;
  asked: string[];
  inbox: (ids: number[]) => void;
  reply: { answer: () => Promise<Response> };
  drafts: () => Record<string, { body: string }>;
  toasts: () => string;
}
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const question = (id: number, threadId = 1): Message => ({ id, threadId, sender: 'alpha', kind: 'question', firstLine: 'Question ' + String(id), createdAt: id });

/** "Needs attention" with real modules over a fake DOM: the broker is `fetch`. */
async function attention(ids: number[], drafts: Record<string, unknown> = {}): Promise<Page> {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.resetModules();
  const body = fakeBrowser();
  sessionStorage.setItem('murmur-drafts', JSON.stringify(drafts));
  const listed = new Set(ids);
  const asked: string[] = [];
  const reply = { answer: async (): Promise<Response> => { listed.delete(ids[0]!); return json({ messageId: 99, deliveries: [] }); } };
  const threads = (): unknown[] => [...listed].map((id) => ({ threadId: 1, messages: [question(id)] }));
  vi.stubGlobal('fetch', async (url: string, o: { method: string; body?: string }) => {
    const path = url.replace(/^.*?api\//, '').replace(/\?.*$/, '');
    asked.push(o.method + ' ' + path);
    if (path === 'reply') return reply.answer();
    if (path === 'inbox') return json({ threads: threads(), unreadTotal: listed.size });
    if (path === 'thread') return json({ messages: ids.map((id) => ({ id, body: 'Question ' + String(id) })), replyTo: ['alpha'] });
    if (path === 'ack') return json({ acknowledged: [] });
    return json({}, 500);
  });
  const { el } = await load<{ el: Record<string, Fake> }>('dom.js');
  const panel = document.createElement('section') as unknown as Fake;
  panel.className = 'panel';
  const host = document.createElement('div') as unknown as Fake;
  panel.append(document.createElement('h2') as unknown as Fake, host);
  Object.assign(el, { signin: Object.assign(document.createElement('div'), { hidden: true }), toasts: document.createElement('div'), live: document.createElement('div'), view: document.createElement('div') });
  body.append(panel, el.toasts!);
  const { state } = await load<{ state: Record<string, unknown> }>('state.js');
  const inbox = (now: number[]): void => {
    listed.clear();
    now.forEach((id) => listed.add(id));
    Object.assign(state, { inbox: { threads: threads(), unreadTotal: now.length } });
  };
  // The frame hands these in: the connection pill and the sign-in screen.
  (await load<{ onTrouble: (conn: () => void, lost: () => void) => void }>('api.js')).onTrouble(() => {}, () => {});
  Object.assign(state, { owner: 'you', skew: 0 });
  inbox(ids);
  const { paintAttention } = await load<{ paintAttention: (h: Fake) => number }>('overview-attention.js');
  const { onRedraw } = await load<{ onRedraw: (part: string, fn: () => void) => void }>('state.js');
  const paint = (): number => paintAttention(host);
  onRedraw('list', paint);
  paint();
  return {
    paint, host, asked, inbox, reply,
    rows: () => host.querySelectorAll('.ask'),
    button: (name, within = host) => within.querySelectorAll('button').find((b) => b.textContent === name)!,
    box: () => host.querySelector('textarea.dock-ta')!,
    drafts: () => JSON.parse(sessionStorage.getItem('murmur-drafts') ?? '{}') as Record<string, { body: string }>,
    toasts: () => el.toasts!.textContent,
  };
}
const settle = async (ms = 0): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); };

describe('dashboard overview answer box', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const open = async (p: Page, row = 0): Promise<Fake> => {
    p.button('Answer', p.rows()[row]).click();
    await settle();
    return p.box();
  };
  const send = async (p: Page): Promise<void> => { p.button('Send and mark done').click(); await settle(1_500); };
  const posts = (p: Page): number => p.asked.filter((a) => a === 'POST reply').length;

  it('sends the answer and drops the row', async () => {
    const p = await attention([5]);
    (await open(p)).type('Three.');
    await send(p);
    expect([posts(p), p.rows()]).toEqual([1, []]);
  });

  it('says a lost answer may have arrived, and looks before sending it again', async () => {
    const p = await attention([5]);
    p.reply.answer = async () => { p.inbox([]); throw new TypeError('dropped'); };
    (await open(p)).type('Three.');
    await send(p);
    p.paint();
    expect(p.host.textContent).toContain('Your answer may have arrived.');
    expect(p.host.textContent).not.toContain('another window');
    expect(p.box().value).toBe('Three.');
    await send(p);
    await settle(1_000);
    expect([posts(p), p.rows()]).toEqual([1, []]);
  });

  it('sends again what did not arrive, and takes a refused repeat as arrived', async () => {
    const p = await attention([5]);
    p.reply.answer = async () => { throw new TypeError('dropped'); };
    (await open(p)).type('Three.');
    await send(p);
    // The look came before the first one was through: the broker's refusal of a repeat says so.
    p.reply.answer = async () => { p.inbox([]); return json({ error: { code: 'duplicate', message: 'identical message' } }, 400); };
    await send(p);
    await settle(1_000);
    expect([posts(p), p.rows()]).toEqual([2, []]);
  });

  it.each([
    ['is accepted', json({ messageId: 99, deliveries: [] }), 'kept in the thread'],
    ['is refused', json({ error: { code: 'rate_limited', message: 'too many' } }, 429), 'Copy text'],
  ])('keeps what was typed while the send that %s was on its way', async (_, response, said) => {
    const p = await attention([5]);
    let answer: (r: Response) => void = () => {};
    p.reply.answer = () => new Promise((done) => { answer = done; });
    (await open(p)).type('first');
    p.button('Send and mark done').click();
    await settle();
    p.box().type('second, typed meanwhile');
    answer(response.clone());
    await settle(1_500);
    expect(p.drafts()['1']!.body).toBe('second, typed meanwhile');
    expect(p.toasts()).toContain(said);
  });

  it('does not show a draft written for another question, and keeps it', async () => {
    const theirs = { body: 'Five, please', reply: { id: 4, sender: 'alpha' } };
    const p = await attention([5], { 1: theirs });
    expect((await open(p)).value).toBe('');
    p.button('Answer', p.rows()[0]).click();
    expect(p.drafts()['1']).toEqual(theirs);
    (await open(p)).type('for the other one');
    p.button('Answer', p.rows()[0]).click();
    expect(p.drafts()['1']).toEqual(theirs);
    expect((await open(p)).value).toBe('for the other one');
  });

  it('shows a draft with no reply target', async () => {
    const p = await attention([5], { 1: { body: 'begun in Chat' } });
    expect((await open(p)).value).toBe('begun in Chat');
  });

  it.each([
    ['API design', 'alpha has not answered beta in API design'],
    ['', 'alpha has not answered beta in (no subject)'],
  ])('names the thread of a question between sessions, "%s", in the text of its row', async (subject, said) => {
    const p = await attention([]);
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    const waiting = [{ from: 'beta', on: ['alpha'], messageId: 7, threadId: 3, subject, since: 1_000_000 - 31 * 60_000, paused: false }];
    Object.assign(state, { health: { version: '1', dashboard: '1', near: { sessions: [] }, waiting } });
    p.paint();
    const name = p.host.querySelector('b')!;
    expect(name.textContent).toBe(said);
  });

  it('lets a row answered elsewhere go as soon as its box is closed', async () => {
    const p = await attention([5]);
    (await open(p)).type('half');
    p.inbox([]);
    p.paint();
    expect(p.rows()).toHaveLength(1);
    p.button('Answer', p.rows()[0]).click();
    expect(p.rows()).toEqual([]);
  });

  it('says what is left in two lines, counts it all and keeps the focus on them', async () => {
    const p = await attention([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    const names = Array.from({ length: 3 }, (_, i) => ({ handle: 'full-' + String(i), backlog: 160, limit: 200 }));
    Object.assign(state, { health: { version: '1', dashboard: '1', near: { sessions: names }, waiting: [] } });
    expect(p.paint()).toBe(13);
    const tails = p.host.querySelectorAll('.att-more');
    expect(tails.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['5 more for you', '/chat'], ['2 more problems and questions', '/health']]);
    tails[0]!.focus();
    p.paint();
    expect(page.activeElement).toBe(tails[0]);
  });
});

interface Pair { a: string; b: string; count: number; at?: number; threadId?: number; messageId?: number; subject?: string }
interface Map_ {
  host: Fake;
  paint: (pairs: Pair[]) => void;
  travel: (m: { sender: string; recipients: string[] }) => void;
  rows: () => string[];
  row: (handle: string) => Fake;
  caption: () => string;
  lit: () => string[];
  /** A key or a click that reaches the document. */
  hear: (type: string, e: FakeEvent & { target?: Fake }) => void;
}
const peer = (handle: string, presence = 'idle', cwd = '/dev/app', age = 0): object => ({ handle, presence, cwd, machine: 'studio', lastActivityAgeMs: age });

/** "Right now" with real modules over a fake DOM; the owner is sam. */
async function rightNow(peers: object[], still = true): Promise<Map_> {
  vi.resetModules();
  fakeBrowser();
  if (!still) vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), addEventListener: () => {} });
  const heard: Record<string, Array<(e: object) => void>> = {};
  vi.stubGlobal('document', Object.assign(document, { hidden: false,
    addEventListener: (type: string, fn: (e: object) => void) => { (heard[type] ??= []).push(fn); } }));
  const { state } = await load<{ state: Record<string, unknown> }>('state.js');
  const all = [{ handle: 'sam', isOwner: true, presence: 'presumed-offline' }, ...peers] as Array<{ handle: string }>;
  Object.assign(state, { owner: 'sam', skew: 0, peers: all, peerMap: new Map(all.map((p) => [p.handle, p])) });
  const map = await load<{ paintMap: (h: Fake, p: Pair[]) => void; travel: Map_['travel'] }>('overview-map.js');
  const host = document.createElement('div') as unknown as Fake;
  const all_ = (): Fake[] => host.querySelectorAll('.talk-r');
  return {
    host, travel: map.travel,
    hear: (type, e) => { for (const fn of heard[type] ?? []) fn(e); },
    paint: (pairs) => map.paintMap(host, pairs),
    rows: () => all_().map((r) => r.attrs['data-k']!),
    row: (handle) => all_().find((r) => r.attrs['data-k'] === handle)!,
    caption: () => host.querySelector('.talk-c')!.textContent,
    lit: () => all_().filter((r) => r.classList.contains('hot')).map((r) => r.attrs['data-k']!),
  };
}

describe('dashboard overview "Right now"', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });
  const pair = { a: 'alpha', b: 'beta', count: 3 };

  it('says no presence of the owner, who has no session, and says what the others do and with whom', async () => {
    const m = await rightNow([peer('alpha', 'busy'), peer('beta')]);
    m.paint([pair]);
    expect(m.row('sam').textContent).not.toContain('offline');
    expect(m.row('alpha').textContent).toContain(', working, talked with beta 3');
    expect(m.row('beta').textContent).toContain(', idle, talked with alpha 3');
  });

  it.each([
    ['under a minute, without the time', 59_000, 'idle'],
    ['from a minute on, with it', 300_000, 'idle 5m'],
  ])('says the state %s', async (_, age, said) => {
    vi.useFakeTimers({ now: 1_000_000 });
    const m = await rightNow([peer('alpha', 'idle', '/dev/app', age)]);
    m.paint([]);
    expect(m.row('alpha').querySelector('.st')!.textContent).toBe(said);
  });

  it('orders by folder and name, keeps those with a line or working among the 14, and lists the rest behind a row', async () => {
    const many = Array.from({ length: 15 }, (_, i) => peer('s' + String(i + 10), 'idle', '/dev/m', i));
    const m = await rightNow([...many, peer('quiet-worker', 'busy', '/dev/z', 900), peer('alpha', 'idle', '/dev/b', 901), peer('beta', 'idle', '/dev/a', 902)]);
    m.paint([pair]);
    expect(m.rows().slice(0, 4)).toEqual(['sam', 'beta', 'alpha', 's10']);
    expect(m.rows().slice(-3)).toEqual(['s20', 'quiet-worker', 'more']);
    expect(m.row('more').textContent).toBe('4 more');
  });

  it('keeps one line when nobody is live', async () => {
    const m = await rightNow([peer('alpha', 'offline')]);
    m.paint([]);
    expect(m.host.textContent).toBe('Nobody is live right now.');
  });

  it.each<[string, Pair[], string, string | undefined]>([
    ['the pair that wrote most, and where', [{ ...pair, at: 1_000_000 - 120_000, threadId: 4, messageId: 9, subject: 'Release' }],
      'alpha and beta3 messages in the last hour, the last 2m ago, in ReleaseOpen', '/chat/t4/m9'],
    ['only the count of an older broker', [pair], 'alpha and beta3 messages in the last hour', undefined],
    ['that nobody talked', [], 'Nobody has talked in the last hour.', undefined],
  ])('says %s', async (_, pairs, said, href) => {
    vi.useFakeTimers({ now: 1_000_000 });
    const m = await rightNow([peer('alpha'), peer('beta')]);
    m.paint(pairs);
    expect(m.caption()).toBe(said);
    expect(m.host.querySelector('.talk-c')!.querySelector('a')?.getAttribute('href')).toBe(href);
  });

  it('lights the chosen session and whom it talked with, through a repaint, until the pointer leaves', async () => {
    const m = await rightNow([peer('alpha'), peer('beta'), peer('gamma')]);
    m.paint([pair]);
    m.row('beta').dispatch('pointerenter');
    m.paint([pair]);
    expect(m.lit()).toEqual(['alpha', 'beta']);
    expect(m.caption()).toBe('beta talked with alpha (3)3 messages in the last hour');
    m.row('gamma').dispatch('focus');
    expect([m.lit(), m.caption()]).toEqual([['gamma'], 'gamma has not talked with anyone in the last hour.']);
    m.host.querySelector('.talk')!.dispatch('pointerleave');
    expect(m.lit()).toEqual([]);
  });

  const talked = { ...pair, at: 1_000_000, threadId: 4, messageId: 9, subject: 'Release' };
  const open = (m: Map_): Fake => m.host.querySelector('.talk-c')!.querySelector('a')!;

  it.each<[string, (m: Map_) => void, boolean]>([
    ['nothing is chosen', () => {}, true],
    ['the pointer is on a row', (m) => m.row('beta').dispatch('pointerenter'), false],
    ['a press focuses the row under the pointer', (m) => { m.row('beta').dispatch('pointerenter'); m.row('beta').dispatch('focus'); }, false],
    ['the pointer is on a line', (m) => m.host.querySelector('.hit')!.dispatch('pointerenter'), false],
    ['the keyboard is on a row', (m) => m.row('beta').dispatch('focus'), true],
    ['a line was clicked', (m) => { m.host.querySelector('.hit')!.dispatch('pointerenter'); m.host.querySelector('.arc')!.dispatch('click'); }, true],
  ])('offers Open or not when %s', async (_, act, offered) => {
    const m = await rightNow([peer('alpha'), peer('beta')]);
    m.paint([talked]);
    act(m);
    expect(open(m).classList.contains('gone')).toBe(!offered);
  });

  it('goes back to what was chosen at rest when Open takes the focus', async () => {
    const m = await rightNow([peer('alpha'), peer('beta'), peer('gamma')]);
    m.paint([talked, { a: 'beta', b: 'gamma', count: 1, at: 1_000_000, threadId: 5, messageId: 12, subject: 'Other' }]);
    m.row('gamma').dispatch('focus');
    expect(open(m).getAttribute('href')).toBe('/chat/t5/m12');
    open(m).dispatch('focus');
    expect([open(m).getAttribute('href'), m.lit()]).toEqual(['/chat/t4/m9', []]);
  });

  it('keeps Open and its focus while the pointer visits a row', async () => {
    const m = await rightNow([peer('alpha'), peer('beta'), peer('gamma')]);
    m.paint([talked, { a: 'beta', b: 'gamma', count: 1, at: 1_000_000, threadId: 5, messageId: 12, subject: 'Other' }]);
    const now = (): unknown[] => [open(m).getAttribute('href'), open(m).classList.contains('gone'), page.activeElement === open(m), m.lit()];
    open(m).focus();
    m.row('gamma').dispatch('pointerenter');
    expect(now()).toEqual(['/chat/t5/m12', false, true, ['beta', 'gamma']]);
    m.host.querySelector('.talk')!.dispatch('pointerleave');
    expect(now()).toEqual(['/chat/t4/m9', false, true, []]);
  });

  it('keeps the focus on Open when a new pair changes the map', async () => {
    const m = await rightNow([peer('alpha'), peer('beta'), peer('gamma')]);
    m.paint([talked]);
    open(m).focus();
    m.paint([talked, { a: 'beta', b: 'gamma', count: 1, at: 1_000_000, threadId: 5, messageId: 12, subject: 'Other' }]);
    expect([m.host.querySelectorAll('.arc').length, page.activeElement === open(m), open(m).getAttribute('href')]).toEqual([2, true, '/chat/t4/m9']);
  });

  it('keeps a clicked line chosen through a repaint, until Escape', async () => {
    const m = await rightNow([peer('alpha'), peer('beta'), peer('gamma')]);
    m.paint([pair]);
    m.host.querySelector('.arc')!.dispatch('click');
    m.paint([pair]);
    expect(m.lit()).toEqual(['alpha', 'beta']);
    m.hear('keydown', { key: 'Escape' });
    expect(m.lit()).toEqual([]);
  });

  it.each([
    ['two', 2, 'You talked with p0 (9), p1 (8)', undefined],
    ['the two busiest of four', 4, 'You talked with p0 (9), p1 (8) and 2 more', 'You talked with p0 (9), p1 (8), p2 (7), p3 (6)'],
  ])('names %s partners in the line, and all of them in a tooltip where the line leaves some out', async (_, partners, line, whole) => {
    const names = Array.from({ length: partners }, (_p, i) => 'p' + String(i));
    const m = await rightNow(names.map((n) => peer(n)));
    m.paint(names.map((n, i) => ({ a: 'sam', b: n, count: 9 - i })).reverse());
    m.row('sam').dispatch('focus');
    const p = m.host.querySelector('.talk-c')!.querySelector('p')!;
    expect([p.textContent, p.dataset.tip]).toEqual([line, whole]);
  });

  it('says state and time in the list behind "N more" as a row does', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    let listed: Array<{ label: string; sub: string }> = [];
    vi.doMock('../dashboard/people.js', async (original) => ({ ...await original<object>(),
      showList: (_a: unknown, _t: string, items: typeof listed) => { listed = items; } }));
    const many = Array.from({ length: 14 }, (_p, i) => peer('s' + String(i + 10), 'busy', '/dev/m', 1));
    const m = await rightNow([...many, peer('old', 'idle', '/dev/z', 300_000), peer('new', 'idle', '/dev/z', 59_000)]);
    m.paint([]);
    m.row('more').click();
    expect(listed.map((x) => x.label + ': ' + x.sub)).toEqual(['new: idle', 'old: idle 5m']);
    vi.doUnmock('../dashboard/people.js');
  });

  it.each([
    ['blue at both lines that end on a row when one is recent', 1_000_000, ['now', 'now', 'now', '']],
    ['grey when none is', 0, ['', '', '', '']],
  ])('colors the end points %s', async (_, at, ends) => {
    vi.useFakeTimers({ now: 1_000_000 });
    const m = await rightNow([peer('alpha'), peer('beta'), peer('gamma')]);
    m.paint([{ a: 'alpha', b: 'beta', count: 2, at: at || 1 }, { a: 'beta', b: 'gamma', count: 1, at: 1 }]);
    expect(m.host.querySelectorAll('.port').map((c) => (c.classList.contains('now') ? 'now' : ''))).toEqual(ends);
  });

  it.each([
    ['runs a streak and counts the message', false, 4],
    ['does nothing with reduced motion', true, 3],
  ])('%s', async (_, still, count) => {
    const animate = (): object => ({ finished: Promise.resolve() });
    Object.assign(Fake.prototype, { animate, getTotalLength: () => 100,  });
    const m = await rightNow([peer('alpha'), peer('beta')], still);
    const pairs = [{ ...pair }];
    m.paint(pairs);
    m.travel({ sender: 'alpha', recipients: ['beta'] });
    await new Promise((r) => { queueMicrotask(() => r(null)); });
    expect(m.host.querySelector('.arc-n')!.textContent).toBe(String(count));
    for (const k of ['animate', 'getTotalLength']) delete (Fake.prototype as unknown as Record<string, unknown>)[k];
  });

  it('gives each arc the lowest lane free among those it touches, short ones first', async () => {
    fakeBrowser();
    const { lanes } = await load<{ lanes: (spans: number[][]) => number[] }>('overview-map.js');
    expect(lanes([[0, 5], [1, 2], [3, 4], [2, 3]])).toEqual([2, 0, 0, 1]);
  });
});

describe('dashboard overview Groups', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.doUnmock('../dashboard/frame.js'); vi.resetModules(); });

  it.each<[string, number, number, string | undefined]>([
    ['none, and says so', 0, 0, undefined],
    ['four, with no row for the rest', 4, 4, undefined],
    ['the four newest of six, and a row for all', 6, 4, 'All 6 groups'],
  ])('shows %s', async (_, made, rows, all) => {
    vi.resetModules();
    fakeBrowser();
    vi.stubGlobal('fetch', async () => json({ threads: [], unreadTotal: 0, hits: [], days: [], since: null }));
    let shown: { open: (host: Fake) => Promise<unknown> } | undefined;
    vi.doMock('../dashboard/frame.js', () => ({ start: (it: typeof shown) => { shown = it; } }));
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    const groups = Array.from({ length: made }, (_g, i) => ({ name: 'g' + String(i), lastAt: i + 1, last: null, members: [] }));
    Object.assign(state, { owner: 'sam', skew: 0, groups, peers: [], peerMap: new Map(), inbox: { threads: [], unreadTotal: 0 }, loading: {} });
    await load('pages/overview.js');
    const host = document.createElement('main') as unknown as Fake;
    await shown!.open(host);
    const panel = host.querySelectorAll('.panel').find((n) => n.attrs['aria-label'] === 'Groups')!;
    expect(panel.querySelectorAll('b').map((n) => n.textContent)).toEqual(Array.from({ length: rows }, (_g, i) => 'g' + String(made - 1 - i)));
    expect(panel.querySelectorAll('.att-more').map((n) => n.textContent)).toEqual(all ? [all] : []);
    expect(panel.textContent.includes('No groups yet.')).toBe(!made);
  });
});

describe('dashboard overview rows for an export', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('are all of them before the cut, the messages first, then problems and who waits', async () => {
    const p = await attention([1, 2, 3, 4, 5, 6, 7]);
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    const { attentionRows } = await load<{ attentionRows: (now: number) => object[] }>('overview-attention.js');
    Object.assign(state, { health: { version: '2', dashboard: '1', near: { sessions: [{ handle: 'bob', backlog: 160, limit: 200 }] },
      waiting: [{ from: 'ann', on: ['bob'], since: 0, messageId: 8, threadId: 3, subject: 's' }] } });
    const rows = attentionRows(2_000_000);
    expect(p.rows()).toHaveLength(6);
    expect(rows).toHaveLength(10);
    expect(rows[0]).toEqual({ what: 'Question 1', from: 'alpha', kind: 'question', messageId: 1, threadId: 1, since: 1 });
    expect(rows.slice(7).map((r: any) => [r.kind, r.from, r.messageId, r.threadId, r.since])).toEqual([
      ['problem', undefined, undefined, undefined, undefined], ['problem', 'bob', undefined, undefined, undefined], ['waiting', 'ann', 8, 3, 0],
    ]);
  });
});
