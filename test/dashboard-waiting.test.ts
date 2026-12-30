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

async function browser(page: string, messages: Array<{ id: number; sender: string; createdAt: number; firstLine?: string; threadId?: number }>) {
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
  const [waitPill, waitN] = [new Fake('a'), new Fake('span')];
  waitN.className = 'num';
  waitPill.append(waitN);
  Object.assign(el, { waitPill, waitN });
  const { state, onRedraw } = await load<{ state: Record<string, unknown>; onRedraw: (part: string, fn: (id: number) => void) => void }>('state.js');
  const answered: number[] = [];
  onRedraw('answer', (id) => answered.push(id));
  const inbox = (more = 0): void => {
    state.inbox = { unreadTotal: messages.length + more, threads: messages.map((m) => ({ threadId: m.threadId ?? 7, messages: [m] })) };
  };
  inbox();
  const pill = await load<{ paintWaiting: () => void; openNext: (typing?: boolean, threadId?: number) => void; walked: () => Asked | null;
    phonePill: () => Fake; toWaiting: (threadId: number) => Record<string, (e: object) => void> }>('waiting.js');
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
    expect(b.el.waitPill!.dataset.tip).toBe('tester: A first line that is far too long to stand whole \u2026 \u00b7 2 of 4');
  });

  it('tells the page that comes where it is not Chat, and this one where it is', async () => {
    const b = await browser('health', [first, second]);
    b.openNext();
    expect([b.went, b.handed, b.answered]).toEqual([['/chat/t7/m3'], [{ answer: { id: 3, typing: false } }], []]);
    vi.stubGlobal('location', { pathname: '/chat/t7/m3', href: 'http://x/chat/t7/m3' });
    b.openNext();
    expect([b.went[1], b.handed.length, b.answered]).toEqual(['/chat/t7/m5', 1, [{ id: 5, typing: false }]]);
  });

  it('keeps its place after the conversation was closed, and only then lets the keys go', async () => {
    const b = await browser('health', [first, second]);
    b.openNext();
    expect(b.walked()?.id).toBe(3);
    vi.stubGlobal('location', { pathname: '/chat/t7', href: 'http://x/chat/t7' });
    b.paintWaiting();
    expect([b.walked(), b.el.waitPill!.attrs.href]).toEqual([null, '/chat/t7/m5']);
    b.openNext();
    b.openNext();
    expect(b.went.slice(1)).toEqual(['/chat/t7/m5', '/chat/t7/m3']);
  });

  it.each<[string, number, boolean, boolean]>([
    ['a mouse', 1, false, true], ['a finger', 1, true, false], ['the keyboard', 0, false, false],
  ])('takes the walk on from the head of a conversation too, by %s', async (_, detail, coarse, typing) => {
    const b = await browser('health', [first, second]);
    window.matchMedia = () => ({ matches: coarse }) as MediaQueryList;
    const pill = b.phonePill();
    const view = new Fake('div');
    view.append(pill);
    b.el.view = view;
    b.paintWaiting();
    expect([pill.hidden, pill.textContent, pill.attrs.href]).toEqual([false, '2 waiting', '/chat/t7/m3']);
    let taken = 0;
    pill.dispatch('click', { metaKey: true } as never);
    pill.dispatch('click', { detail, preventDefault: () => { taken += 1; } } as never);
    expect([taken, b.handed]).toEqual([1, [{ answer: { id: 3, typing } }]]);
  });

  it('goes through one thread where its count is pressed, and round again there', async () => {
    const b = await browser('health', [first, { ...second, id: 4, threadId: 8 }, second]);
    const link = new Fake('a');
    const count = new Fake('span');
    link.append(count);
    const on = b.toWaiting(7);
    const at = (): string | undefined => { on.onpointerenter!({ currentTarget: count }); return link.attrs.href; };
    let taken = 0;
    const press = (more = {}): void => on.onclick!({ detail: 0, preventDefault: () => { taken += 1; }, ...more });
    expect(at()).toBe('/chat/t7/m3');
    press({ metaKey: true });
    expect([taken, b.went]).toEqual([0, []]);
    press();
    expect(at()).toBe('/chat/t7/m5');
    press();
    press();
    expect([taken, b.went]).toEqual([3, ['/chat/t7/m3', '/chat/t7/m5', '/chat/t7/m3']]);
  });

  it('leaves the link as it is where the inbox does not list the one that waits', async () => {
    const b = await browser('health', [first]);
    const link = new Fake('a');
    const on = b.toWaiting(9);
    on.onpointerenter!({ currentTarget: link });
    on.onclick!({ detail: 1, preventDefault: () => { throw new Error('the link does not open'); } });
    expect([link.attrs.href, b.went, b.toasts]).toEqual([undefined, [], []]);
  });

  it('walks on where the browser keeps nothing', async () => {
    const b = await browser('health', [first, second]);
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new Error('private'); }, setItem: () => { throw new Error('private'); } });
    b.openNext();
    expect(b.went).toEqual(['/chat/t7/m3']);
  });
});

describe('the keys where the walk stands', () => {
  async function keys(stands: boolean) {
    vi.resetModules();
    fakeBrowser();
    const focused: string[] = [];
    const done: number[][] = [];
    const toasts: string[] = [];
    vi.stubGlobal('location', { pathname: stands ? '/chat/t7/m3' : '/chat/t7', href: 'http://x/' });
    sessionStorage.setItem('murmur-walk', JSON.stringify({ id: 3, createdAt: 1, threadId: 7 }));
    const mocks: Record<string, object> = {
      windows: { layers: [], openedPop: null, toast: (text: string) => toasts.push(text) }, nav: {}, jump: { PLACES: [], viewShown: () => false }, cards: {}, thread: { keysHeld: false },
      compose: {}, palette: {}, bulk: { markDoneUi: (ids: number[]) => done.push(ids) }, handover: {},
    };
    for (const [name, mock] of Object.entries(mocks)) vi.doMock('../dashboard/' + name + '.js', () => mock);
    const { el } = await load<{ el: Record<string, object> }>('dom.js');
    Object.assign(el, { signin: { hidden: true }, view: { querySelector: () => ({ focus: () => focused.push('box') }) } });
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    state.thread = { id: 7 };
    const inbox = (...ids: number[]): void => { state.inbox = { unreadTotal: ids.length, threads: [{ threadId: 7, messages: ids.map((id) => ({ id })) }] }; };
    inbox(2, 3);
    const { onKey } = await load<{ onKey: (e: object) => void }>('keys.js');
    const press = (key: string): void => onKey({ key, target: { tagName: 'BODY' }, preventDefault: () => {} });
    return { press, focused, done, toasts, inbox };
  }
  afterEach(() => { for (const name of ['nav', 'cards', 'thread', 'compose', 'palette', 'bulk']) vi.doUnmock('../dashboard/' + name + '.js'); });

  it.each<[string, boolean, string, number]>([
    ['a capital', true, 'Y', 1], ['a letter that is no shortcut', true, 'n', 1], ['a space', true, ' ', 0], ['a shortcut', true, 'j', 0],
    ['a named key', true, 'Enter', 0], ['a letter elsewhere', false, 'n', 0],
  ])('give %s to the box or not', async (_, stands, key, taken) => {
    const k = await keys(stands);
    k.press(key);
    expect(k.focused.length).toBe(taken);
  });

  it.each<[string, boolean, number[]]>([['where it stands, its message', true, [3]], ['elsewhere, the thread', false, [2, 3]]])(
    'mark done with e %s', async (_, stands, ids) => {
      const k = await keys(stands);
      k.press('e');
      expect(k.done).toEqual([ids]);
    });

  it('mark nothing with e once its message no longer waits', async () => {
    const k = await keys(true);
    k.inbox(2);
    k.press('e');
    expect([k.done, k.toasts]).toEqual([[], ['This message no longer waits on you.']]);
  });
});
