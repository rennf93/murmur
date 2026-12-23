import { afterEach, describe, expect, it, vi } from 'vitest';

// What the Usage and Health pages say for the data they get: the page's own scripts, on a document that only keeps text.
class El {
  kids: Array<El | string> = [];
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style = { setProperty: () => undefined };
  classes = new Set<string>();
  classList = { add: (c: string) => this.classes.add(c), remove: (c: string) => this.classes.delete(c), toggle: (c: string, on: boolean) => on && this.classes.add(c) };
  className = '';
  hidden = false;
  tabIndex = 0;
  constructor(readonly tag: string) {}
  get textContent(): string { return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(' '); }
  set textContent(v: string) { this.kids = [String(v)]; }
  get childElementCount(): number { return this.kids.filter((k) => k instanceof El).length; }
  append(...kids: Array<El | string>): void { this.kids.push(...kids); }
  replaceChildren(...kids: Array<El | string>): void { this.kids = kids; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; if (k === 'hidden') this.hidden = true; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  listeners: Record<string, () => void> = {};
  addEventListener(type: string, fn: () => void): void { this.listeners[type] = fn; }
  contains(): boolean { return false; }
  get children(): El[] { return this.kids.filter((k): k is El => k instanceof El); }
  querySelector(tag: string): El | null { return this.find((n) => n !== this && n.tag === tag)[0] ?? null; }
  static focused: El | null = null;
  focus(): void { El.focused = this; }
  find(want: (n: El) => boolean): El[] { return (want(this) ? [this] : []).concat(this.kids.flatMap((k) => (k instanceof El ? k.find(want) : []))); }
}

interface Page { open: (host: El) => unknown; refresh: () => void }
interface State { health: unknown; healthError: unknown; peers: unknown[]; peerMap: Map<string, unknown> }

/** A fresh copy of the page's script, and the element it was opened in. `answer` is what every request gets. */
async function open(name: 'usage' | 'health', answer: unknown, set: (state: State) => void = () => undefined): Promise<{ page: Page; host: El; asked: string[] }> {
  vi.resetModules();
  const asked: string[] = [];
  let page: Page | undefined;
  const doc = { documentElement: { dataset: {} }, activeElement: null, hidden: false, createElement: (tag: string) => new El(tag),
    createElementNS: (_ns: string, tag: string) => new El(tag), createTextNode: (text: string) => text, addEventListener: () => undefined };
  const stored = { getItem: () => null, setItem: () => undefined };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined }), addEventListener: () => undefined });
  vi.stubGlobal('location', { href: 'http://localhost/', pathname: '/' });
  vi.stubGlobal('localStorage', stored);
  vi.stubGlobal('sessionStorage', stored);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('fetch', (url: string) => { asked.push(url); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(answer) }); });
  vi.doMock('../dashboard/frame.js', () => ({ start: (it: Page) => { page = it; } }));
  const load = (file: string): Promise<unknown> => import(new URL('../dashboard/' + file, import.meta.url).href);
  const { state } = await load('state.js') as { state: State };
  set(state);
  await load('pages/' + name + '.js');
  const host = new El('main');
  await (page as Page).open(host);
  return { page: page as Page, host, asked };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('../dashboard/frame.js');
});

const usage = (since: string, from: string): unknown => ({
  since, days: [{ day: '2026-12-23', fresh: 5, cached: 1 }], served: { chars: 40 }, left: { lookup: 0, card: 0, shortened: 0, own: 4 },
  other: { since: from, murmur: 40, once: 40, last50: 40, whole: 40 },
  sessions: [{ handle: 'a-very-long-name', client: 'claude', model: 'a-very-long-model-name', fresh: 5, cached: 1, chars: 40, left: 0 }],
});

const refusal = (code: string, to: string[], full?: string[]): unknown => ({ at: 1, from: 'alpha', to, code, ...(full === undefined ? {} : { full }) });
const health = (total: number, last: unknown[], machine: object = {}): unknown => ({
  now: 1000, startedAt: 0, version: '1', dashboard: '1', machine: 'studio', undelivered: { messages: 0, sessions: 0 },
  machines: [{ name: 'studio', live: 0, heardAt: null, bus: true, ...machine }], waiting: [], waitingTotal: 0, near: { sessions: [] }, pairs: [],
  refused: { total, last },
});
const shown = async (answer: unknown): Promise<string> => (await open('health', answer, (s) => { s.health = answer; })).host.textContent;

describe('the Usage page', () => {
  it.each([
    ['counting began the day before', '2026-12-16', 'Since Dec 17, the first full day of counting. Fewer tokens is better.'],
    ['counting began weeks before the period', '2026-11-01', 'Since Dec 17. Fewer tokens is better.'],
  ])('names the start of the comparison when %s', async (_n, since, said) => {
    expect((await open('usage', usage(since, '2026-12-17'))).host.textContent).toContain(said);
  });

  it('carries the whole name and model in the title, for when they are cut', async () => {
    const { host } = await open('usage', usage('2026-12-16', '2026-12-17'));
    expect(host.find((n) => n.className === 'clip').map((n) => n.attrs.title)).toEqual(
      expect.arrayContaining(['a-very-long-name', 'a-very-long-model-name']));
  });
});

describe('the Health page', () => {
  const fast = Array.from({ length: 99 }, () => refusal('rate_limited', ['beta']));

  it('says what the breakdown covers when more were refused than it keeps', async () => {
    const text = await shown(health(176, [...fast, refusal('cap_inbox', ['beta'], ['beta'])]));
    expect(text).toContain('Of the last 100: 99 too fast, 1 to a full inbox');
    expect(text).toContain('The last 100');
  });

  it('says nothing of a cut when it has them all', async () => {
    const text = await shown(health(1, [refusal('duplicate', ['beta'])]));
    expect(text).toContain('1 repeat');
    expect(text).not.toContain('Of the last');
    expect(text).toContain('Since the broker started');
  });

  it.each<[string, string[], string[] | undefined, string]>([
    ['only the full ones', ['schema-check', 'load-tester'], ['load-tester'], 'load-tester had 200 messages waiting'],
    ['the only one typed, from an older broker', ['load-tester'], undefined, 'load-tester had 200 messages waiting'],
    ['nobody of several, when it is not known', ['schema-check', 'load-tester'], undefined, 'A recipient had 200 messages waiting'],
  ])('names %s in a full inbox refusal', async (_n, to, full, said) => {
    const text = await shown(health(1, [refusal('cap_inbox', to, full)]));
    expect(text).toContain(said);
    expect(text).not.toContain('schema-check, load-tester had');
  });

  it.each([
    ['the machine that holds the bus', true, 'running now'],
    ['another machine', false, 'Not heard yet'],
  ])('says when %s was last heard before any session was', async (_n, bus, said) => {
    expect(await shown(health(0, [], { bus }))).toContain(said);
  });

  it('shows eight who wait, then all of them once asked, and speaks to the owner as you', async () => {
    vi.useFakeTimers();
    const waiting = Array.from({ length: 10 }, (_, i) => ({ from: i ? 'alpha' : 'sam', on: ['beta'], messageId: i, threadId: 1, subject: 's', since: 1, paused: false }));
    const answer = { ...(health(0, []) as object), waiting, waitingTotal: 10 };
    const { host, page } = await open('health', answer, (s) => { s.health = answer; Object.assign(s, { owner: 'sam' }); });
    const rows = (): number => host.find((n) => n.tag === 'a' && n.attrs['aria-label'] === 'Open: s').length;
    expect([rows(), host.textContent.includes('You wait for beta')]).toEqual([8, true]);
    const all = host.find((n) => n.textContent === 'Show all 10')[0]!;
    all.listeners.click!();
    // The button is gone: the ninth row's own link has the focus.
    expect(El.focused).toBe(host.find((n) => n.tag === 'a' && n.attrs['aria-label'] === 'Open: s')[8]);
    page.refresh();
    expect([rows(), host.find((n) => n.textContent === 'Show all 10')]).toEqual([10, []]);
  });

  it('puts the focus on the seventh refused message once all are shown', async () => {
    vi.useFakeTimers();
    const answer = health(8, Array.from({ length: 8 }, () => refusal('duplicate', ['beta'])));
    const { host } = await open('health', answer, (s) => { s.health = answer; });
    host.find((n) => n.textContent === 'Show all 8')[0]!.listeners.click!();
    expect(El.focused).toBe(host.find((n) => n.attrs.tabindex === '-1' && n.attrs['data-k']?.startsWith('r:') === true)[6]);
  });

  it('asks again every time the frame refreshes it, so a refusal alone shows up', async () => {
    vi.useFakeTimers({ now: 100_000 });
    const { page, asked } = await open('health', health(0, []));
    page.refresh();
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked.filter((u) => u.endsWith('api/health'))).toHaveLength(1);
  });

  it('says when a stopped broker was noticed and how to start it, over no skeleton', async () => {
    vi.useFakeTimers();
    const { host } = await open('health', null, (s) => { s.healthError = { code: 'broker_down', message: 'down' }; });
    await vi.advanceTimersByTimeAsync(200);
    expect(host.find((n) => n.className === 'sk-row')).toEqual([]);
    expect(host.textContent).toMatch(/The broker is not running\. Noticed \d\d:\d\d\. Start it with:/);
    expect(host.find((n) => n.className === 'set-code').map((n) => n.textContent)).toEqual(['murmur serve --daemon']);
    expect(host.find((n) => n.attrs['aria-label'] === 'Copy command')).toHaveLength(1);
  });
});
