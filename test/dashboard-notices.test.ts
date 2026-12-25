import { afterEach, describe, expect, it, vi } from 'vitest';

// Which notification the dashboard gives for what waits on the owner, on a Notification that only keeps what it was given.
interface Waiting { threadId: number; group?: string | null; messages: Array<{ id: number; sender: string; firstLine: string; kind: string | null }> }

const waits = (threadId: number, id: number, more: { group?: string; line?: string; kind?: string } = {}): Waiting => ({ threadId, group: more.group ?? null,
  messages: [{ id, sender: 'ann', firstLine: more.line ?? 'Which port?', kind: more.kind ?? 'question' }] });

async function page(o: { on?: boolean; permission?: string; focused?: boolean; hidden?: boolean; broken?: boolean; store?: Map<string, string> } = {}) {
  vi.resetModules();
  const made: Fake[] = [];
  class Fake {
    static permission = o.permission ?? 'granted';
    closed = false;
    onclick: (() => void) | null = null;
    constructor(readonly title: string, readonly options: { body: string; tag: string; renotify: boolean }) {
      if (o.broken) throw new TypeError('Illegal constructor');
      made.push(this);
    }
    close(): void { this.closed = true; }
  }
  const store = o.store ?? new Map<string, string>();
  if (o.on !== false) store.set('murmur-notify', '1');
  const leaving: Array<() => void> = [];
  const focus = vi.fn();
  const opened = vi.fn();
  vi.stubGlobal('window', { Notification: Fake, focus, addEventListener: (type: string, fn: () => void) => { if (type === 'pagehide') leaving.push(fn); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} }, querySelector: () => null, hidden: o.hidden ?? false, hasFocus: () => o.focused ?? false });
  vi.stubGlobal('location', { href: 'http://localhost/', pathname: '/' });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k) });
  vi.doMock('../dashboard/jump.js', () => ({ openThread: opened }));
  vi.doMock('../dashboard/format.js', () => ({ nameOf: (h: string) => h.toUpperCase() }));
  const load = (file: string): Promise<never> => import(new URL('../dashboard/' + file, import.meta.url).href) as Promise<never>;
  const { state, redraw } = await load('state.js') as { state: { inbox: unknown }; redraw: (part: string) => void };
  (await load('notices.js') as { watchNotices: () => void }).watchNotices();
  const inbox = (...threads: Waiting[]): void => { state.inbox = { threads }; redraw('list'); };
  return { made, store, inbox, redraw, focus, opened, leave: () => leaving.forEach((fn) => fn()),
    open: () => made.filter((n) => !n.closed).map((n) => n.options.tag) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../dashboard/jump.js');
  vi.doUnmock('../dashboard/format.js');
});

describe('desktop notifications', () => {
  it.each([
    ['switched off', { on: false }],
    ['the browser did not allow them', { permission: 'default' }],
    ['the page has the focus', { focused: true }],
  ])('say nothing when %s, and later nothing about what was there', async (_n, how) => {
    const at = await page(how);
    at.inbox();
    at.inbox(waits(1, 5));
    expect(at.made).toEqual([]);
    expect(at.store.get('murmur-told')).toBe('5');
  });

  it('are given for a page in front that does not have the focus, and for a hidden one that says it has', async () => {
    for (const how of [{ focused: false }, { focused: true, hidden: true }]) {
      const at = await page(how);
      at.inbox();
      at.inbox(waits(1, 5));
      expect(at.made).toHaveLength(1);
    }
  });

  it('only mark what waits in the first inbox, also after a list drawn before it', async () => {
    const at = await page();
    at.redraw('list');
    at.inbox(waits(1, 5), waits(2, 9));
    at.inbox(waits(1, 5), waits(2, 9));
    expect(at.made).toEqual([]);
    expect(at.store.get('murmur-told')).toBe('9');
  });

  it.each<[string, string | undefined, string]>([['with its team', 'api', 'ANN in @api'], ['without a team', undefined, 'ANN']])(
    'say who asks %s, and the first line', async (_n, group, title) => {
      const at = await page();
      at.inbox();
      at.inbox(waits(7, 3, { group }));
      expect(at.made.map((n) => [n.title, n.options])).toEqual([[title, { body: 'Which port?', tag: 'murmur-thread-7', renotify: true }]]);
    });

  it('give one for each thread, the newest message of it, under one tag', async () => {
    const at = await page();
    at.inbox();
    const two = waits(1, 2, { line: 'Older?' });
    two.messages.push(...waits(1, 3, { line: 'Newer?' }).messages);
    at.inbox(two, waits(2, 4));
    at.inbox(waits(1, 6, { line: 'Again?' }), waits(2, 4));
    expect(at.made.map((n) => [n.options.tag, n.options.body])).toEqual([['murmur-thread-1', 'Newer?'], ['murmur-thread-2', 'Which port?'],
      ['murmur-thread-1', 'Again?']]);
  });

  it.each(['fyi', 'status'])(
    'say nothing about %s, and tell the question it came after', async (kind) => {
      const at = await page();
      at.inbox();
      at.inbox(waits(1, 5, { kind }));
      expect(at.made).toEqual([]);
      const both = waits(1, 6, { line: 'Now?' });
      both.messages.push(...waits(1, 7, { kind }).messages);
      at.inbox(both);
      expect(at.made.map((n) => n.options.body)).toEqual(['Now?']);
    });

  it('close when nothing in the thread waits any more', async () => {
    const at = await page();
    at.inbox();
    at.inbox(waits(1, 2), waits(2, 3));
    at.inbox(waits(2, 3));
    expect(at.open()).toEqual(['murmur-thread-2']);
  });

  it('are not given again by a second tab', async () => {
    const store = new Map<string, string>();
    const at = await page({ store });
    at.inbox();
    store.set('murmur-told', '5'); // the other tab told it
    at.inbox(waits(1, 5));
    expect(at.made).toEqual([]);
  });

  it('leave the page whole where the constructor throws', async () => {
    const at = await page({ broken: true });
    at.inbox();
    expect(() => at.inbox(waits(1, 2))).not.toThrow();
    expect(at.store.get('murmur-told')).toBe('2');
  });

  it('open the thread at the message on a click, in front, and close', async () => {
    const at = await page();
    at.inbox();
    at.inbox(waits(4, 8));
    at.made[0]!.onclick!();
    expect(at.focus).toHaveBeenCalled();
    expect(at.opened).toHaveBeenCalledWith(4, { msg: 8 });
    expect(at.open()).toEqual([]);
  });

  it('all close when the document is left', async () => {
    const at = await page();
    at.inbox();
    at.inbox(waits(1, 2), waits(2, 3));
    at.leave();
    expect(at.open()).toEqual([]);
  });
});
