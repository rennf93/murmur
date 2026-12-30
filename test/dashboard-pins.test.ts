import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser, page } from './fixtures/dom.js';

// What is pinned, and the one button that changes it.
interface Pins {
  canPin: () => boolean; threadPinned: (t: object) => boolean; messagePinned: (id: number) => boolean; listed: (id: number) => object;
  pinThread: (t: object) => Promise<void>; pinMessage: (id: number) => Promise<void>; pinButton: (m: { id: number }, whileOn?: boolean) => Fake;
}
interface State { pins: object[] | null; index: Map<number, object> }
const THREAD = { at: 2, threadId: 9, thread: { threadId: 9 }, parts: [5, 8, 9] };
const MESSAGE = { at: 1, threadId: 7, thread: { threadId: 7 }, message: { id: 70, threadId: 7, sender: 'ann', createdAt: 1, firstLine: 'Which port?' } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function pins(known: object[] | null, answer: () => object = () => ({ pins: [] })) {
  const body = fakeBrowser();
  const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
  const { state } = await load<{ state: State }>('state.js');
  const { el } = await load<{ el: Record<string, Fake> }>('dom.js');
  for (const id of ['view', 'toasts', 'live']) body.append(el[id] = document.createElement('div') as unknown as Fake);
  Object.assign(el, { signin: { hidden: true } });
  state.pins = known;
  const sent: object[] = [];
  vi.stubGlobal('fetch', async (_: string, o: { body: string }) => {
    sent.push(JSON.parse(o.body) as object);
    const said = answer();
    return { ok: !('error' in said), status: 'error' in said ? 400 : 200, json: async () => said };
  });
  return { ...await load<Pins>('pins.js'), state, body, sent, said: () => el.toasts!.children.map((t) => t.textContent) };
}

describe('what is pinned', () => {
  it.each<[string, object, boolean]>([
    ['the thread', { id: 9 }, true],
    ['an earlier part of its chain', { id: 5 }, true],
    ['a thread that is none of its parts', { id: 6 }, false],
    ['a thread with a pinned message', { id: 7 }, false],
  ])('%s', async (_, thread, on) => {
    const p = await pins([THREAD, MESSAGE]);
    expect(p.threadPinned(thread)).toBe(on);
  });

  it('knows a message by its id, and nothing at all from an older broker', async () => {
    const p = await pins([THREAD, MESSAGE]);
    expect([p.canPin(), p.messagePinned(70), p.messagePinned(9)]).toEqual([true, true, false]);
    p.state.pins = null;
    expect([p.canPin(), p.messagePinned(70), p.threadPinned({ id: 9 })]).toEqual([false, false, false]);
    expect(p.pinButton({ id: 70 }).hidden).toBe(true);
  });

  it('takes a thread of the list by its number, known there or not', async () => {
    const p = await pins([THREAD]);
    p.state.index = new Map([[8, { threadId: 8, chainEnd: 9 }]]);
    expect([p.listed(8), p.listed(3)]).toEqual([{ threadId: 8, chainEnd: 9, id: 8 }, { id: 3 }]);
  });
});

describe('the first load', () => {
  it('asks for the pins after the thread the page opens with', async () => {
    vi.useFakeTimers();
    try {
      await pins(null);
      const asked: string[] = [];
      vi.stubGlobal('fetch', async (url: string) => { asked.push(url.replace(/^.*api\//, '').split('?')[0]!); return await new Promise(() => {}); });
      const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
      const { reloadAll } = await load<{ reloadAll: () => Promise<void> }>('store.js');
      const { api } = await load<{ api: (path: string) => Promise<object> }>('api.js');
      void reloadAll();
      // As the thread view does: a step later, not in the same breath.
      await Promise.resolve();
      void api('/api/thread?threadId=7');
      vi.advanceTimersByTime(0);
      expect(asked.slice(0, 6)).toEqual(['status', 'threads', 'inbox', 'groups', 'thread', 'pins']);
    } finally { vi.useRealTimers(); }
  });
});

describe('a press on a pin', () => {
  it('pins a message, shows it on its button, and takes it off again', async () => {
    let kept: object[] = [MESSAGE];
    const p = await pins([], () => ({ pins: kept }));
    const button = p.pinButton({ id: 70 });
    p.body.append(button);
    expect([button.attrs['aria-label'], button.attrs['aria-pressed'], button.dataset.tip]).toEqual(['Pin message m70', 'false', 'Keep it on top of the thread list']);
    button.click();
    await vi.waitFor(() => expect(button.attrs['aria-pressed']).toBe('true'), { interval: 1 });
    expect(button.dataset.tip).toBe('Take it off the top of the thread list');
    kept = [];
    button.click();
    await vi.waitFor(() => expect(button.attrs['aria-pressed']).toBe('false'), { interval: 1 });
    expect(p.sent).toEqual([{ messageId: 70, on: true }, { messageId: 70, on: false }]);
    expect(p.said()).toEqual(['Pinned on top of the thread list', 'No longer pinned']);
  });

  it('shows the button of a folded message while it is pinned, and leaves the focus on the fold', async () => {
    const p = await pins([MESSAGE]);
    const fold = document.createElement('details') as unknown as Fake;
    const summary = document.createElement('summary') as unknown as Fake;
    const button = p.pinButton({ id: 70 }, true);
    fold.append(summary, button);
    p.body.append(fold);
    expect(button.hidden).toBe(false);
    button.focus();
    button.click();
    await vi.waitFor(() => expect(button.hidden).toBe(true), { interval: 1 });
    expect(page.activeElement).toBe(summary);
  });

  it('changes a thread the same way, and says what went wrong', async () => {
    let answer: object = { pins: [THREAD] };
    const p = await pins([], () => answer);
    await p.pinThread({ id: 9 });
    answer = { error: { code: 'bad_request', message: 'too many pins' } };
    await p.pinThread({ id: 9 });
    expect(p.sent).toEqual([{ threadId: 9, on: true }, { threadId: 9, on: false }]);
    expect(p.said()).toEqual(['Pinned on top of the thread list', 'too many pins']);
    expect(p.threadPinned({ id: 9 })).toBe(true);
  });
});

describe('a key on the row of a pinned message', () => {
  /** Chat with thread 3 open and the focus on the pinned message's row, which stands for thread 9. */
  async function chat(pinnedState: string) {
    const body = fakeBrowser();
    const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
    const { el } = await load<{ el: Record<string, unknown> }>('dom.js');
    for (const id of ['view', 'toasts', 'live']) body.append((el[id] = document.createElement('div')) as unknown as Fake);
    Object.assign(el, { signin: { hidden: true } });
    Object.assign(location, { pathname: '/chat' });
    const row = document.createElement('a') as unknown as Fake;
    Object.assign(row.dataset, { pin: '90', pinThread: '9' });
    row.closest = () => row;
    body.append(row);
    page.activeElement = row;
    vi.doMock('../dashboard/nav.js', () => ({ listSeen: () => true, toggleInfo: () => {}, toggleList: () => {} }));
    const acted: string[] = [];
    vi.doMock('../dashboard/cards.js', () => ({ replyToLast: () => acted.push('reply'), approveNewest: () => acted.push('approve') }));
    for (const name of ['thread', 'compose', 'palette', 'jump', 'waiting']) {
      vi.doMock('../dashboard/' + name + '.js', () => ({ keysHeld: false, walked: () => null, viewShown: () => false, PLACES: [] }));
    }
    const sent: Array<[string, object]> = [];
    vi.stubGlobal('fetch', async (url: string, o?: { body?: string }) => {
      if (o?.body) sent.push([url, JSON.parse(o.body) as object]);
      return { ok: true, status: 200, json: async () => ({ pins: [] }) };
    });
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    Object.assign(state, { thread: { id: 3, state: 'open' }, pins: [{ at: 1, threadId: 9, thread: { threadId: 9, state: pinnedState } }] });
    const { onKey } = await load<{ onKey: (e: object) => void }>('keys.js');
    const press = (key: string): void => onKey({ key, target: { tagName: 'BODY' }, preventDefault: () => {} });
    return { press, sent, acted };
  }
  afterEach(() => { for (const name of ['nav', 'cards', 'thread', 'compose', 'palette', 'jump', 'waiting']) vi.doUnmock('../dashboard/' + name + '.js'); });

  it.each<[string, string, string, object]>([
    ['E', 'archives', '/api/thread-update', { threadId: 9, archived: true }],
    ['R', 'reopens what only the pin says is resolved', '/api/thread-update', { threadId: 9, state: 'open' }],
    ['p', 'unpins', '/api/pin', { threadId: 9, on: false }],
  ])('%s %s that thread, never the open one', async (key, _what, url, body) => {
    const c = await chat('resolved');
    c.press(key);
    await vi.waitFor(() => expect(c.sent.length).toBeGreaterThan(0), { interval: 1 });
    expect(c.sent[0]).toEqual([expect.stringContaining(url.slice(1)), expect.objectContaining(body)]);
  });

  it.each(['r', 'a'])('%s does nothing, for it would answer in the open one', async (key) => {
    const c = await chat('open');
    c.press(key);
    expect([c.acted, c.sent]).toEqual([[], []]);
  });
});
