import { afterEach, describe, expect, it, vi } from 'vitest';

// What a page tells the worker that shows desktop notifications, and what the worker makes of it.
const load = <T>(file: string): Promise<T> => import(new URL('../dashboard/' + file, import.meta.url).href) as Promise<T>;
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('../dashboard/jump.js');
  vi.doUnmock('../dashboard/format.js');
  vi.doUnmock('../dashboard/store.js');
});

interface Waiting { threadId: number; group?: string | null; messages: Array<{ id: number; sender: string; firstLine: string; kind: string | null }> }
interface Told { told: number; upTo: number; waiting: Array<{ conversation: number; threadId: number; id: number; title: string; body: string; url: string }> }

const waits = (threadId: number, id: number, more: { group?: string; line?: string; kind?: string | null } = {}): Waiting => ({ threadId, group: more.group ?? null,
  messages: [{ id, sender: 'ann', firstLine: more.line ?? 'Which port?', kind: more.kind === undefined ? 'question' : more.kind }] });

describe('what a page tells the notifications worker', () => {
  async function page(o: { on?: boolean; permission?: string; hidden?: boolean; none?: boolean; broken?: boolean; first?: boolean; told?: number; deaf?: boolean } = {}) {
    vi.resetModules();
    vi.useFakeTimers();
    const said: Told[] = [];
    const store = new Map<string, string>(o.told === undefined ? [] : [['murmur-told', 'aaaaaaaa ' + String(o.told)]]);
    if (o.on !== false) store.set('murmur-notify', '1');
    let clicked: (e: { data: unknown }) => void = () => {};
    store.set('murmur-key', 'aaaaaaaa-old-bus');
    // The worker answers once it has drawn, unless the page is gone by then.
    const active = { postMessage: (m: Told, [port]: [() => void]) => { said.push(m); if (!o.deaf) port(); } };
    vi.stubGlobal('MessageChannel', class { port1: { onmessage?: () => void } = {}; port2 = () => this.port1.onmessage!(); });
    const reg: { active: typeof active | null; installing?: object } = { active };
    if (o.first) {
      reg.active = null;
      reg.installing = { addEventListener: (_type: string, changed: () => void) => { changed(); setTimeout(() => { reg.active = active; changed(); }, 5); } };
    }
    const register = vi.fn((_file: string, _how: { scope: string }) => (o.broken ? Promise.reject(new Error('no worker')) : Promise.resolve(reg)));
    vi.stubGlobal('navigator', o.none ? {} : { serviceWorker: { register,
      addEventListener: (_type: string, fn: typeof clicked) => { clicked = fn; } } });
    vi.stubGlobal('window', { Notification: { permission: o.permission ?? 'granted' } });
    vi.stubGlobal('document', { documentElement: { dataset: {} }, querySelector: () => null, hidden: o.hidden ?? false });
    vi.stubGlobal('location', { href: 'http://localhost/chat', pathname: '/chat' });
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    const opened = vi.fn();
    const loadInbox = vi.fn(() => Promise.resolve());
    vi.doMock('../dashboard/jump.js', () => ({ openThread: opened }));
    vi.doMock('../dashboard/format.js', () => ({ nameOf: (h: string) => h.toUpperCase() }));
    vi.doMock('../dashboard/store.js', () => ({ loadInbox }));
    const { state, redraw } = await load<{ state: { inbox: unknown }; redraw: (part: string, ...args: unknown[]) => void }>('state.js');
    const { setKey } = await load<{ setKey: (key: string) => void }>('api.js');
    const notices = await load<{ watchNotices: () => void; clearNotices: () => void; canNotify: () => boolean }>('notices.js');
    notices.watchNotices();
    const upTo = (threads: Waiting[]): number => Math.max(0, ...threads.flatMap((x) => x.messages.map((m) => m.id)));
    const inbox = async (...threads: Waiting[]): Promise<void> => {
      state.inbox = { threads, upTo: upTo(threads), waits: threads.map((x) => ({ conversation: x.threadId, id: x.messages[0]!.id })) };
      redraw('list');
      await vi.advanceTimersByTimeAsync(0);
    };
    return { ...notices, setKey, state, said, store, register, inbox, redraw, opened, loadInbox, click: (data: unknown) => clicked({ data }) };
  }

  it.each<[string, object, Parameters<typeof page>[0], number]>([
    ['a message to the owner', { sender: 'ann', recipients: ['bo', 'sam'] }, { hidden: true }, 1],
    ['a message the owner wrote elsewhere', { sender: 'sam', recipients: ['ann'] }, { hidden: true }, 1],
    ['a message among others', { sender: 'ann', recipients: ['bo'] }, { hidden: true }, 0],
    ['a page that is seen', { sender: 'ann', recipients: ['sam'] }, { hidden: false }, 0],
    ['notifications that are off', { sender: 'ann', recipients: ['sam'] }, { hidden: true, on: false }, 0],
  ])('asks what waits as soon as the stream brings it, without a timer: %s', async (_n, message, how, times) => {
    const at = await page(how);
    Object.assign(at.state, { owner: 'sam' });
    at.redraw('message', message);
    expect(at.loadInbox).toHaveBeenCalledTimes(times);
  });

  it('asks once more after the answer, however many messages came meanwhile, and again after one that failed', async () => {
    const at = await page({ hidden: true });
    Object.assign(at.state, { owner: 'sam' });
    const ends: Array<() => void> = [];
    at.loadInbox.mockImplementation(() => new Promise((done, fail) => { ends.push(ends.length ? done : () => fail(new Error('away'))); }));
    const bring = (n: number): void => { for (let i = 0; i < n; i++) at.redraw('message', { sender: 'ann', recipients: ['sam'] }); };
    bring(4);
    expect(ends).toHaveLength(1);
    for (const asked of [2, 2]) {
      ends.at(-1)!();
      await vi.advanceTimersByTimeAsync(0);
      expect(ends).toHaveLength(asked);
    }
    bring(1);
    expect(ends).toHaveLength(3);
  });

  it.each<[string, Parameters<typeof page>[0]]>([
    ['switched off', { on: false }],
    ['the browser did not allow them', { permission: 'default' }],
    ['the browser has no worker', { none: true }],
  ])('is nothing when %s, and what was there counts as told', async (_n, how) => {
    const at = await page(how);
    at.redraw('list');
    await at.inbox(waits(1, 5));
    expect(at.said).toEqual([]);
    expect(at.store.get('murmur-told')).toBe('aaaaaaaa 5');
    expect(at.canNotify()).toBe(how?.none !== true);
  });

  it.each<[string, string | undefined, string]>([['with its team', 'api', 'ANN in @api'], ['without a team', undefined, 'ANN']])(
    'names who asks %s, the first line and where a click leads', async (_n, group, title) => {
      const at = await page({ told: 1 });
      await at.inbox(waits(7, 3, { group }));
      expect(at.said).toEqual([{ told: 1, upTo: 3, waiting: [{ conversation: 7, threadId: 7, id: 3, title, body: 'Which port?', url: 'http://localhost/chat/t7/m3' }] }]);
    });

  it('waits for a worker that has just been installed, in a scope of its own', async () => {
    const at = await page({ first: true, told: 1 });
    await at.inbox(waits(1, 5));
    expect(at.said).toEqual([]);
    await vi.advanceTimersByTimeAsync(5);
    expect(at.said).toHaveLength(1);
    expect(at.register).toHaveBeenCalledWith('/notices-worker.js', { scope: '/notices/' });
  });

  it('takes what waits as told in a browser that never looked, and later only what is newer', async () => {
    const at = await page();
    await at.inbox(waits(1, 5), waits(2, 9));
    await at.inbox(waits(1, 5), waits(2, 9), waits(3, 12));
    expect(at.said.map((s) => s.told)).toEqual([9, 9]);
    expect(at.store.get('murmur-told')).toBe('aaaaaaaa 12');
    expect(at.register).toHaveBeenCalledTimes(1);
  });

  it('gives in each conversation the message the broker says waits, whatever else is unread there', async () => {
    const at = await page({ told: 1 });
    const two = waits(1, 2, { line: 'Older?' });
    two.messages.push(...waits(1, 3, { line: 'Newer?', kind: 'blocker' }).messages, ...waits(1, 4, { kind: 'answer' }).messages);
    at.state.inbox = { threads: [two, waits(2, 5), waits(4, 7, { kind: 'action' })], upTo: 7, waits: [{ conversation: 1, id: 3 }, { conversation: 2, id: 7 }] };
    at.redraw('list');
    await vi.advanceTimersByTimeAsync(0);
    expect(at.said[0]!.waiting.map((w) => [w.conversation, w.threadId, w.id, w.body])).toEqual([[1, 1, 3, 'Newer?'], [2, 4, 7, 'Which port?']]);
  });

  it('gives two questions of one channel each their own notification and address, and keeps the other when one is answered', async () => {
    const at = await page({ told: 1 });
    const channel = waits(9, 2, { line: 'Keep the column?' });
    channel.messages.push(...waits(9, 3, { line: 'Archive the rows?' }).messages);
    const ask = async (threads: Waiting[], still: number[]): Promise<void> => {
      at.state.inbox = { threads, upTo: 3, waits: still.map((id) => ({ conversation: -id, root: id, id })) };
      at.redraw('list');
      await vi.advanceTimersByTimeAsync(0);
    };
    await ask([channel], [2, 3]);
    await ask([waits(9, 3, { line: 'Archive the rows?' })], [3]);
    expect(at.said.map((s) => s.waiting.map((w) => [w.conversation, w.url])))
      .toEqual([[[-2, 'http://localhost/chat/t9/m2'], [-3, 'http://localhost/chat/t9/m3']], [[-3, 'http://localhost/chat/t9/m3']]]);
  });

  it.each<[string, Parameters<typeof page>[0]]>([
    ['the page is left before the worker has shown it', { told: 1, deaf: true }],
    ['the worker cannot start', { told: 1, broken: true }],
  ])('stays news when %s', async (_n, how) => {
    const at = await page(how);
    await at.inbox(waits(1, 5));
    await at.inbox(waits(1, 5), waits(2, 6));
    expect(at.store.get('murmur-told')).toBe('aaaaaaaa 1');
    expect(at.said.map((s) => s.told)).toEqual(how?.deaf ? [1, 1] : []);
    expect(at.register).toHaveBeenCalledTimes(how?.deaf ? 1 : 2);
  });

  it('begins again on a new bus, where the ids are low', async () => {
    const at = await page({ told: 11 });
    at.setKey('bbbbbbbb-new-bus');
    await at.inbox(waits(1, 2));
    await at.inbox(waits(1, 2), waits(2, 3));
    expect(at.said.map((s) => [s.told, s.upTo])).toEqual([[2, 2], [2, 3]]);
  });

  it('says each inbox once, and nothing of one from an older broker', async () => {
    const at = await page({ told: 1 });
    await at.inbox(waits(1, 5));
    at.redraw('list');
    at.state.inbox = { threads: [waits(1, 6)], upTo: 6 };
    at.redraw('list');
    await vi.advanceTimersByTimeAsync(0);
    expect(at.said).toHaveLength(1);
    expect(at.store.get('murmur-told')).toBe('aaaaaaaa 5');
  });

  it('clears them all when signed out or switched off, unless none can be there', async () => {
    const at = await page();
    at.clearNotices();
    await vi.advanceTimersByTimeAsync(0);
    expect(at.said).toEqual([{ told: 0, upTo: Infinity, waiting: [] }]);
    const off = await page({ permission: 'default' });
    off.clearNotices();
    await vi.advanceTimersByTimeAsync(0);
    expect(off.register).not.toHaveBeenCalled();
  });

  it('opens the thread a click names', async () => {
    const at = await page();
    at.click({ threadId: 4, id: 8 });
    expect(at.opened).toHaveBeenCalledWith(4, { msg: 8 });
  });

  it.each<[string, { hidden: boolean; on?: boolean }, boolean, number]>([
    ['a hidden page while something waits', { hidden: true }, true, 1],
    ['a page in sight, which looks by itself', { hidden: false }, true, 0],
    ['nothing waits', { hidden: true }, false, 0],
    ['switched off', { hidden: true, on: false }, true, 0],
  ])('looks again every half minute for what was answered elsewhere: %s', async (_n, how, waiting, times) => {
    const at = await page(how);
    await at.inbox(...(waiting ? [waits(1, 5)] : []));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(at.loadInbox).toHaveBeenCalledTimes(times);
  });
});

describe('the notifications worker', () => {
  interface Shown { title: string; tag: string; body: string; renotify: boolean; data: { id: number }; close: () => void }
  interface Tab { url: string; focused: boolean; postMessage: (m: unknown) => void; focus: () => Promise<void> }

  async function worker(tabs: Tab[] = []) {
    vi.resetModules();
    const made: Shown[] = [];
    let standing: Shown[] = [];
    const on = new Map<string, (e: unknown) => void>();
    const openWindow = vi.fn(() => Promise.resolve());
    const skipWaiting = vi.fn();
    vi.stubGlobal('self', {
      location: { href: 'http://localhost/demo/app/notices-worker.js' },
      addEventListener: (type: string, fn: (e: unknown) => void) => on.set(type, fn),
      skipWaiting,
      clients: { matchAll: () => Promise.resolve(tabs), openWindow },
      registration: {
        getNotifications: () => Promise.resolve([...standing]),
        showNotification: (title: string, options: Omit<Shown, 'title' | 'close'>) => {
          const n: Shown = { title, ...options, close: () => { standing = standing.filter((x) => x !== n); } };
          standing = [...standing.filter((x) => x.tag !== n.tag), n];
          made.push(n);
          return Promise.resolve();
        },
      },
    });
    await load('notices-worker.js');
    const answered = vi.fn();
    const fire = async (type: string, event: object = {}): Promise<void> => {
      const until: Array<Promise<unknown>> = [];
      on.get(type)!({ ports: [{ postMessage: answered }], ...event, waitUntil: (p: Promise<unknown>) => until.push(p) });
      await Promise.all(until);
    };
    const wait = (threadId: number, id: number) => ({ threadId, id, title: 'ANN', body: 'Which port?', url: 'http://localhost/chat/t' + String(threadId) });
    const say = (told: number, ...waiting: Array<ReturnType<typeof wait>>): Promise<void> => fire('message', { data: { told, upTo: 9, waiting } });
    return { made, open: () => standing.map((n) => [n.tag, n.data.id]), fire, wait, say, answered, openWindow, skipWaiting };
  }
  const tab = (focused = false, url = 'http://localhost/demo/app/chat'): Tab => ({ url, focused, postMessage: vi.fn(), focus: vi.fn(() => Promise.resolve()) });

  it('shows one for each thread that has something new, and replaces it aloud', async () => {
    const w = await worker([tab()]);
    await w.say(4, w.wait(1, 5), w.wait(2, 6), w.wait(3, 4));
    await w.say(6, w.wait(1, 7), w.wait(2, 6), w.wait(3, 4));
    expect(w.made.map((n) => [n.title, n.tag, n.body, n.renotify, n.data.id])).toEqual([5, 6, 7].map((id) =>
      ['ANN', 'murmur-thread-' + (id === 6 ? '2' : '1'), 'Which port?', true, id]));
    expect(w.open()).toEqual([['murmur-thread-2', 6], ['murmur-thread-1', 7]]);
  });

  it('shows a question once when two tabs tell of it at the same moment', async () => {
    const w = await worker([tab(), tab()]);
    await Promise.all([w.say(4, w.wait(1, 5)), w.say(4, w.wait(1, 5))]);
    expect(w.made).toHaveLength(1);
  });

  it('closes nothing newer than the inbox a slow tab still had', async () => {
    const w = await worker();
    await w.say(4, w.wait(1, 5), w.wait(2, 9));
    await w.fire('message', { data: { told: 9, upTo: 8, waiting: [] } });
    expect(w.open()).toEqual([['murmur-thread-2', 9]]);
  });

  it('shows none while any tab has the focus, and still closes what was answered', async () => {
    const tabs = [tab(), tab()];
    const w = await worker(tabs);
    await w.say(4, w.wait(1, 5), w.wait(2, 6));
    tabs[1]!.focused = true;
    await w.say(6, w.wait(2, 6), w.wait(3, 9));
    expect(w.open()).toEqual([['murmur-thread-2', 6]]);
  });

  it('counts no tab of another site at the same address', async () => {
    const docs = tab(true, 'http://localhost/usage/');
    const w = await worker([docs]);
    await w.say(4, w.wait(1, 5));
    expect(w.open()).toHaveLength(1);
    await w.fire('notificationclick', { notification: { ...w.made[0]!, close: vi.fn() } });
    expect(docs.focus).not.toHaveBeenCalled();
    expect(w.openWindow).toHaveBeenCalled();
  });

  it.each([['thread', 1], ['thread that went on in another', 2]])('goes back to the older question of a %s without a sound once the newer one is done', async (_n, thread) => {
    const w = await worker();
    await w.say(4, { ...w.wait(thread, 6), conversation: 1 });
    await w.say(6, { ...w.wait(1, 5), conversation: 1 });
    expect(w.made.map((n) => [n.data.id, n.renotify])).toEqual([[6, true], [5, false]]);
    expect(w.open()).toEqual([['murmur-thread-1', 5]]);
  });

  it('takes over the new words of a question asked again, without a sound', async () => {
    const w = await worker();
    await w.say(4, w.wait(1, 5));
    await w.say(5, { ...w.wait(1, 5), body: 'Which host?' });
    await w.say(5, { ...w.wait(1, 5), body: 'Which host?' });
    expect(w.made.map((n) => [n.body, n.renotify, n.data.id])).toEqual([['Which port?', true, 5], ['Which host?', false, 5]]);
  });

  it('goes on after a notification the system refused', async () => {
    const w = await worker();
    const bad = { ...w.wait(1, 5), get title(): string { throw new Error('refused'); } };
    await w.say(4, bad);
    await w.say(5, w.wait(2, 6));
    expect(w.open()).toEqual([['murmur-thread-2', 6]]);
    expect(w.answered).toHaveBeenCalledTimes(2);
  });

  it.each([['the tab used last', true], ['a new tab when none is open', false]])('opens the thread on a click in %s', async (_n, there) => {
    const tabs = there ? [tab(), tab()] : [];
    const w = await worker(tabs);
    await w.say(4, w.wait(1, 5));
    const notification = { ...w.made[0]!, close: vi.fn() };
    await w.fire('notificationclick', { notification });
    expect(notification.close).toHaveBeenCalled();
    if (there) {
      expect(tabs[0]!.postMessage).toHaveBeenCalledWith({ threadId: 1, id: 5 });
      expect(tabs[0]!.focus).toHaveBeenCalled();
      expect(tabs[1]!.focus).not.toHaveBeenCalled();
    }
    expect(w.openWindow.mock.calls).toEqual(there ? [] : [['http://localhost/chat/t1']]);
  });

  it('takes over from an older one at once', async () => {
    const w = await worker();
    await w.fire('install');
    expect(w.skipWaiting).toHaveBeenCalled();
  });
});
