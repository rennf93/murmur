import { afterEach, describe, expect, it, vi } from 'vitest';
import { Fake, fakeBrowser } from './fixtures/dom.js';

// The pill of the top bar: which message is next, what the pill says, and where a press goes.
const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
interface Asked { id: number; createdAt: number }
const at = (id: number, createdAt = id): Asked => ({ id, createdAt });

afterEach(() => {
  vi.unstubAllGlobals();
  for (const module of ['jump', 'windows', 'handover']) vi.doUnmock('../dashboard/' + module + '.js');
});

describe('the walk through what waits', () => {
  const list = [at(1), at(2, 5), at(3, 5), at(4, 9)];
  it.each<[string, Asked[], Asked | null, number | null]>([
    ['nothing waits', [], null, null],
    ['none is open', list, null, 1],
    ['the first is open', list, at(1), 2],
    ['two were sent at once', list, at(2, 5), 3],
    ['after the last, the first again', list, at(4, 9), 1],
    ['the open one was answered', list.filter((m) => m.id !== 2), at(2, 5), 3],
    ['the last one was answered', list.slice(0, 3), at(4, 9), 1],
  ])('%s', async (_, waiting, open, next) => {
    vi.resetModules();
    fakeBrowser();
    const { nextWaiting } = await load<{ nextWaiting: (l: Asked[], a: Asked | null) => Asked | null }>('store.js');
    expect(nextWaiting(waiting, open)?.id ?? null).toBe(next);
  });
});

async function browser(page: string, messages: Array<{ id: number; sender: string; createdAt: number; firstLine?: string }>) {
  vi.resetModules();
  fakeBrowser();
  const went: string[] = [];
  const handed: object[] = [];
  const toasts: string[] = [];
  const where = { pathname: '/' + page, href: 'http://x/' + page };
  vi.stubGlobal('location', where);
  vi.doMock('../dashboard/jump.js', () => ({ chatTo: (to: string) => { went.push(to); where.pathname = to; } }));
  vi.doMock('../dashboard/handover.js', () => ({ hand: (more: object) => handed.push(more) }));
  vi.doMock('../dashboard/windows.js', () => ({ toast: (text: string) => toasts.push(text) }));
  const { el } = await load<{ el: Record<string, Fake> }>('dom.js');
  Object.assign(el, { waitPill: new Fake('a'), waitN: new Fake('span') });
  const { state, onRedraw } = await load<{ state: Record<string, unknown>; onRedraw: (part: string, fn: (id: number) => void) => void }>('state.js');
  const answered: number[] = [];
  onRedraw('answer', (id) => answered.push(id));
  const inbox = (more = 0): void => {
    state.inbox = { unreadTotal: messages.length + more, threads: messages.map((m) => ({ threadId: 7, messages: [m] })) };
  };
  inbox();
  const pill = await load<{ paintWaiting: () => void; openNext: () => void }>('waiting.js');
  return { ...pill, el, went, handed, toasts, answered, inbox, state };
}
const first = { id: 3, sender: 'api-lead', createdAt: 1, firstLine: 'Which region first?' };
const second = { id: 5, sender: 'tester', createdAt: 2, firstLine: 'A first line that is far too long to stand whole in a tooltip of the bar' };

describe('the pill', () => {
  it('is hidden while nothing waits, and before the inbox came', async () => {
    const b = await browser('health', []);
    b.paintWaiting();
    expect(b.el.waitPill!.hidden).toBe(true);
    b.state.inbox = null;
    b.paintWaiting();
    b.openNext();
    expect([b.el.waitPill!.hidden, b.went, b.toasts]).toEqual([true, [], ['Nothing waiting on you.']]);
  });

  it('counts all of them and says which one a press opens', async () => {
    const b = await browser('health', [second, first]);
    b.inbox(2);
    b.paintWaiting();
    expect([b.el.waitPill!.hidden, b.el.waitN!.textContent, b.el.waitPill!.attrs.href, b.el.waitPill!.dataset.tip])
      .toEqual([false, '4', '/chat/t7/m3', 'api-lead: Which region first? \u00b7 1 of 4']);
    b.openNext();
    expect(b.el.waitPill!.dataset.tip).toBe('tester: A first line that is far too long to stand whole i\u2026 \u00b7 2 of 4');
  });

  it('tells the page that comes where it is not Chat, and this one where it is', async () => {
    const b = await browser('health', [first, second]);
    b.openNext();
    expect([b.went, b.handed, b.answered]).toEqual([['/chat/t7/m3'], [{ answer: 3 }], []]);
    vi.stubGlobal('location', { pathname: '/chat/t7/m3', href: 'http://x/chat/t7/m3' });
    b.openNext();
    expect([b.went[1], b.handed.length, b.answered]).toEqual(['/chat/t7/m5', 1, [5]]);
  });

  it('begins with the oldest again once the reader went elsewhere', async () => {
    const b = await browser('health', [first, second]);
    b.openNext();
    vi.stubGlobal('location', { pathname: '/usage', href: 'http://x/usage' });
    b.paintWaiting();
    expect(b.el.waitPill!.attrs.href).toBe('/chat/t7/m3');
  });

  it('walks on where the browser keeps nothing', async () => {
    const b = await browser('health', [first, second]);
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new Error('private'); }, setItem: () => { throw new Error('private'); } });
    b.openNext();
    expect(b.went).toEqual(['/chat/t7/m3']);
  });
});
