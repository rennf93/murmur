import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser, page } from './fixtures/dom.js';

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
  ])('names the thread of a question between sessions, "%s", and keeps the whole text on hover', async (subject, said) => {
    const p = await attention([]);
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    const waiting = [{ from: 'beta', on: ['alpha'], messageId: 7, threadId: 3, subject, since: 1_000_000 - 31 * 60_000, paused: false }];
    Object.assign(state, { health: { version: '1', dashboard: '1', near: { sessions: [] }, waiting } });
    p.paint();
    const name = p.host.querySelector('b')!;
    expect([name.textContent, name.getAttribute('title')]).toEqual([said, said]);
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
    expect(tails.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['3 more for you', '/chat'], ['2 more problems and questions', '/health']]);
    tails[0]!.focus();
    p.paint();
    expect(page.activeElement).toBe(tails[0]);
  });
});

describe('dashboard overview map', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  it('says no presence of the owner, who has no session', async () => {
    vi.resetModules();
    fakeBrowser();
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    const you = { handle: 'sam', isOwner: true, presence: 'presumed-offline' };
    const lead = { handle: 'lead', isOwner: false, presence: 'busy', machine: 'studio' };
    Object.assign(state, { owner: 'sam', peers: [you, lead], peerMap: new Map([['sam', you], ['lead', lead]]) });
    const { paintMap } = await load<{ paintMap: (h: unknown, p: unknown[]) => boolean }>('overview-map.js');
    const host = document.createElement('div') as unknown as Fake;
    paintMap(host, []);
    expect(host.textContent).toContain('lead, busy');
    expect(host.textContent).not.toContain('presumed-offline');
  });
});
