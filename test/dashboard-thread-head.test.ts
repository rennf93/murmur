// The head of one thread: what it is called, what the assistant did to it, and taking that back.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser } from './fixtures/dom.js';

const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;

interface Head { buildHead: (t: object) => Fake }

const thread = (more: object = {}): Record<string, unknown> => ({
  id: 5, name: null, group: null, state: 'open', messages: [{ sender: 'ann', firstLine: 'where are the limits', deliveries: [] }], omitted: 0, ...more,
});

/** A fresh head on a fake page. `answer` is what a request gets, by address. */
async function head(t: Record<string, unknown>, answer: (url: string) => unknown = () => ({})) {
  vi.resetModules();
  // What a press asks again later must not outlive the page of its test.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const body = fakeBrowser();
  const sent: Array<{ url: string; body?: unknown }> = [];
  const said: string[] = [];
  vi.stubGlobal('fetch', async (url: string, o?: { body?: string }) => {
    sent.push({ url, ...(o?.body ? { body: JSON.parse(o.body) as unknown } : {}) });
    const got = answer(url);
    return got instanceof Error ? { ok: false, status: 409, json: async () => ({ error: { message: got.message } }) } : { ok: true, status: 200, json: async () => got };
  });
  vi.doMock(new URL('../dashboard/windows.js', import.meta.url).pathname, async () => ({
    toast: (text: string) => said.push(text), openMenu: (_a: unknown, items: Array<{ label?: string; run?: () => void }>) => { menu.push(...items); },
    openPopover: () => {}, closePop: () => {}, openedPop: null, copyText: () => {}, once: <T>(fn: T) => fn,
  }));
  const menu: Array<{ label?: string; run?: () => void }> = [];
  const { el } = await load<{ el: Record<string, unknown> }>('dom.js');
  const view = document.createElement('div') as unknown as Fake;
  body.append(view);
  // The pieces the folding of the columns reads when the head is painted again.
  Object.assign(el, { view, app: document.createElement('div'), viewPane: document.createElement('div'), foldList: document.createElement('div') });
  el.signin = { hidden: true };
  const { state } = await load<{ state: Record<string, unknown> }>('state.js');
  state.thread = t;
  const built = (await load<Head>('thread-head.js')).buildHead(t);
  view.append(built);
  return { view, sent, said, menu, state };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

describe('what a thread is called in its head', () => {
  it.each<[string, object, string, string | null]>([
    ['the assistant\'s title, the topic beneath', { name: 'api', title: 'Retry limit of the queue', titleBy: 'assistant' }, 'Retry limit of the queue', 'api'],
    ['the title alone', { title: '<img src=x> & more', titleBy: 'assistant' }, '<img src=x> & more', null],
    ['the name the owner gave, with no title', { name: 'Mine' }, 'Mine', null],
    ['the opening line', {}, 'where are the limits', null],
  ])('is %s', async (_, more, title, topic) => {
    const got = await head(thread(more));
    expect(got.view.querySelector('.tv-t')!.textContent).toBe(title);
    expect(got.view.querySelector('.tv-topic')?.textContent ?? null).toBe(topic);
    expect(got.view.querySelectorAll('img')).toEqual([]);
  });

  it('marks a title of the assistant, with words for a tooltip and a keyboard', async () => {
    const got = await head(thread({ title: 'T', titleBy: 'assistant' }));
    const mark = got.view.querySelectorAll('.badge').find((n) => n.dataset.tip === 'Named by the assistant')!;
    expect([mark.getAttribute('tabindex'), mark.getAttribute('aria-label')]).toEqual(['0', 'Named by the assistant']);
  });

  it.each<[string, object, string]>([
    ['the theme where no team is', { theme: 'Laptop' }, 'Laptop'],
    ['the team, not the theme', { theme: 'Laptop', group: 'api' }, '@api'],
  ])('shows %s', async (_, more, shown) => {
    const got = await head(thread(more));
    expect(got.view.querySelector('.tv-meta')!.textContent).toContain(shown);
    expect(got.view.querySelector('.tv-meta')!.textContent.includes('Laptop')).toBe(shown === 'Laptop');
  });
});

describe('a pinned thread', () => {
  it.each<[string, object[] | null, string | undefined]>([
    ['offers to pin it', [], 'Pin'],
    ['offers to take the pin off', [{ threadId: 5 }], 'Unpin'],
    ['offers nothing with an older broker', null, undefined],
  ])('%s in the menu', async (_, pins, label) => {
    const got = await head(thread(), () => ({ pins: [{ threadId: 5 }] }));
    got.state.pins = pins;
    got.view.querySelectorAll('button').find((b) => b.getAttribute('id') === 'tv-more')!.click();
    const item = got.menu.find((m) => m?.label === 'Pin' || m?.label === 'Unpin');
    expect(item?.label).toBe(label);
    item?.run!();
    await vi.waitFor(() => expect(got.sent.map((s) => s.body)).toEqual(label ? [{ threadId: 5, on: label === 'Pin' }] : []), { interval: 1 });
  });
});

describe('taking back what the assistant did', () => {
  const titled = (): Record<string, unknown> => thread({ title: 'T', titleBy: 'assistant', undo: 9, group: 'api' });
  const answers = (url: string): unknown => (url.includes('api/thread?') ? { name: 'api', group: null } : { undone: true });

  it('is offered only when there is something to take back', async () => {
    const got = await head(thread());
    expect(got.view.querySelectorAll('button').filter((b) => b.getAttribute('id') === 'tv-undo')).toEqual([]);
  });

  it.each(['the button beside Rename', 'the menu'])('is sent by %s, and the head then shows the thread as it is', async (from) => {
    const t = titled();
    const got = await head(t, answers);
    const buttons = got.view.querySelectorAll('button');
    if (from === 'the menu') {
      buttons.find((b) => b.getAttribute('id') === 'tv-more')!.click();
      got.menu.find((m) => m.label === 'Undo the assistant')!.run!();
    } else buttons.find((b) => b.getAttribute('id') === 'tv-undo')!.click();
    await vi.waitFor(() => expect(got.view.querySelector('.tv-t')!.textContent).toBe('api'), { interval: 1 });
    expect(got.sent[0]).toEqual({ url: expect.stringContaining('api/assistant/undo'), body: { change: 9 } });
    expect([t.title, t.undo, t.group]).toEqual([undefined, undefined, null]);
    expect(got.said).toEqual(['Taken back']);
  });

  it.each<[string, (url: string) => unknown, string]>([
    ['there was nothing left', (url) => (url.includes('api/thread?') ? { name: null, group: null } : { undone: false }), 'Nothing to take back'],
    ['the broker is too old', () => new Error('restart the broker'), 'restart the broker'],
  ])('says when %s', async (_, answer, said) => {
    const got = await head(titled(), answer);
    got.view.querySelectorAll('button').find((b) => b.getAttribute('id') === 'tv-undo')!.click();
    await vi.waitFor(() => expect(got.said).toEqual([said]), { interval: 1 });
  });
});

describe('what waits for you in a thread', () => {
  const asked = (id: number): object => ({ id, sender: 'ann', firstLine: 'Which one?', createdAt: id, deliveries: [{ recipient: 'me', state: 'delivered' }] });

  it('is a link to the oldest message that waits, and stays the same link until others wait', async () => {
    const t = thread({ messages: [asked(9), asked(6)] });
    const got = await head(t);
    Object.assign(got.state, { owner: 'me', inbox: { threads: [] } });
    const { paintHead } = await load<{ paintHead: () => void }>('thread-head.js');
    const link = (): Fake | null => got.view.querySelector('#tv-wait')!.firstElementChild;
    paintHead();
    const first = link()!;
    expect([first.tag, first.textContent, first.getAttribute('href')]).toEqual(['a', 'Waiting on you: 2', '/chat/t5/m6']);
    paintHead();
    expect(link()).toBe(first);
    first.focus();
    t.messages = [asked(9)];
    paintHead();
    expect([link()!.textContent, link()!.getAttribute('href')]).toEqual(['Waiting on you: 1', '/chat/t5/m9']);
    expect(document.activeElement).toBe(link());
    t.messages = [];
    paintHead();
    expect(link()).toBe(null);
  });
});
