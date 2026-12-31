import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

// What the Usage and Health pages say for the data they get: the page's own scripts, on a document that only keeps text.
class El {
  kids: Array<El | string> = [];
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style = { setProperty: () => undefined, removeProperty: () => undefined };
  classes = new Set<string>();
  offsetWidth = 0;
  offsetHeight = 0;
  classList = { contains: (c: string) => this.classes.has(c), add: (c: string) => this.classes.add(c), remove: (c: string) => this.classes.delete(c),
    toggle: (c: string, on: boolean) => (on ? this.classes.add(c) : this.classes.delete(c)) };
  scrollIntoView(): void {}
  animate(): void {}
  className = '';
  scrollLeft = 0;
  scrollWidth = 540;
  hidden = false;
  tabIndex = 0;
  value = '';
  disabled = false;
  constructor(readonly tag: string) {}
  get textContent(): string { return this.kids.map((k) => (typeof k === 'string' ? k : k.textContent)).join(' '); }
  set textContent(v: string) { this.kids = [String(v)]; }
  get childElementCount(): number { return this.kids.filter((k) => k instanceof El).length; }
  append(...kids: Array<El | string>): void { this.kids.push(...kids); }
  replaceChildren(...kids: Array<El | string>): void { this.kids = kids; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; if (k === 'hidden') this.hidden = true; if (k === 'disabled') this.disabled = true; }
  removeAttribute(k: string): void { delete this.attrs[k]; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  listeners: Record<string, (e?: unknown) => void> = {};
  addEventListener(type: string, fn: (e?: unknown) => void): void { this.listeners[type] = fn; }
  contains(): boolean { return false; }
  dispatchEvent(): void {}
  get firstChild(): El | string | undefined { return this.kids[0]; }
  get lastChild(): El | string | undefined { return this.kids.at(-1); }
  get children(): El[] { return this.kids.filter((k): k is El => k instanceof El); }
  getBoundingClientRect(): object { return { left: 0, right: 0, top: -100, bottom: -100 }; }
  querySelector(tag: string): El | null { return this.find((n) => n !== this && (n.tag === tag || '.' + n.className === tag || '[data-k="' + (n.attrs['data-k'] ?? n.dataset.k) + '"]' === tag))[0] ?? null; }
  static focused: El | null = null;
  focus(): void { El.focused = this; }
  click(): void {}
  remove(): void {}
  find(want: (n: El) => boolean): El[] { return (want(this) ? [this] : []).concat(this.kids.flatMap((k) => (k instanceof El ? k.find(want) : []))); }
}

interface Page { open: (host: El, args: string[]) => unknown; refresh: () => void }
interface State { health: unknown; healthError: unknown; peers: unknown[]; peerMap: Map<string, unknown> }

/** A fresh copy of the page's script, and the element it was opened in. `answer` is what a request gets, or says it by address. */
async function open(name: 'usage' | 'health' | 'settings' | 'group' | 'session' | 'sessions' | 'entire', answer: unknown, set: (state: State) => void = () => undefined,
  search = '', args: string[] = []): Promise<{ page: Page; host: El; asked: string[]; address: () => string; key: (key: string) => void; fire: (type: string, e?: object) => void }> {
  vi.resetModules();
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // a refresh the page still waits for must not outlive its test
  const asked: string[] = [];
  let address = '/' + name + search;
  const got = (url: string, method?: string): unknown => (typeof answer === 'function' ? (answer as (u: string, m?: string) => unknown)(url, method) : answer);
  let page: Page | undefined;
  const heard: Record<string, Array<(e: object) => void>> = {};
  const hear = (type: string, fn: (e: object) => void): void => { (heard[type] ??= []).push(fn); };
  const doc = { title: '', documentElement: { dataset: {} }, activeElement: null, hidden: false, createElement: (tag: string) => new El(tag),
    createElementNS: (_ns: string, tag: string) => new El(tag), createTextNode: (text: string) => text, querySelector: () => null,
    addEventListener: hear };
  const stored = { getItem: () => null, setItem: () => undefined };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined }), addEventListener: hear });
  vi.stubGlobal('location', { href: 'http://localhost/' + name, pathname: ['', name, ...args].join('/'), search, hash: '' });
  vi.stubGlobal('history', { state: null, replaceState: (_s: unknown, _t: string, to: string) => { address = to; } });
  vi.stubGlobal('localStorage', stored);
  vi.stubGlobal('sessionStorage', stored);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  // Settings asks for Entire too; a test that answers everything alike gets the section switched off for it.
  const off = { here: true, mode: 'off', limitMb: 100, repos: [], folders: [], others: [], words: [], long: [], notBack: [] };
  vi.stubGlobal('fetch', async (url: string, o?: { method?: string }) => {
    asked.push(url);
    let v = await got(url, o?.method);
    if (url.endsWith('api/entire') && (v as { mode?: string } | undefined)?.mode === undefined) v = off;
    return { ok: true, status: 200, json: () => Promise.resolve(v) };
  });
  vi.doMock('../dashboard/frame.js', () => ({ start: (it: Page) => { page = it; } }));
  const load = (file: string): Promise<unknown> => import(new URL('../dashboard/' + file, import.meta.url).href);
  const { state } = await load('state.js') as { state: State };
  Object.assign((await load('dom.js') as { el: object }).el, { pageTitle: new El('h1') });
  set(state);
  await load('pages/' + name + '.js');
  const host = new El('main');
  await (page as Page).open(host, args);
  return { page: page as Page, host, asked, address: () => address,
    key: (key) => { for (const fn of heard.keydown ?? []) fn({ key, defaultPrevented: false }); },
    fire: (type, e = {}) => { for (const fn of heard[type] ?? []) fn(e); } };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('../dashboard/frame.js');
  vi.doUnmock('../dashboard/windows.js');
});

const QUIET = { messages: 0, copies: 0, tools: 0, quiet: 0, waited: 0, longestMs: 0, asked: 0, answered: 0, found: 0 };
const usage = (since: string, from: string): unknown => ({
  since, days: [{ day: '2026-12-23', fresh: 5, cached: 1 }], served: { chars: 40 }, left: { lookup: 0, card: 0, shortened: 0, own: 4 },
  other: { since: from, murmur: 40, once: 40, last50: 40, whole: 40, written: 8, copied: 12 }, versus: QUIET,
  sessions: [{ handle: 'a-very-long-name', client: 'claude', model: 'a-very-long-model-name', fresh: 5, cached: 1, chars: 40, left: 0 }],
});

const refusal = (code: string, to: string[], full?: string[]): unknown => ({ at: 1, from: 'alpha', to, code, ...(full === undefined ? {} : { full }) });
const press = (host: El, key: string): void => host.find((n) => n.attrs['data-k'] === key)[0]!.listeners.click!({ preventDefault: () => undefined });
const by = (host: El, key: string): El | undefined => host.find((n) => n.attrs['data-k'] === key)[0];
const health = (total: number, last: unknown[], machine: object = {}): unknown => ({
  now: 1000, startedAt: 0, version: '1', dashboard: '1', machine: 'studio', undelivered: { messages: 0, sessions: 0 },
  machines: [{ name: 'studio', live: 0, heardAt: null, bus: true, ...machine }], waiting: [], waitingTotal: 0, near: { sessions: [] }, pairs: [],
  refused: { total, last },
});
const shown = async (answer: unknown): Promise<string> => (await open('health', answer, (s) => { s.health = answer; })).host.textContent;

describe('the Usage page on the assistant', () => {
  const spent = [{ day: '2020-12-22', model: 'haiku', tokens: 1200 }, { day: '2020-12-23', model: '<b>local</b>', tokens: 30 }];

  it('lists its tokens by day and model, the newest first', async () => {
    const { host } = await open('usage', { ...(usage('2020-12-16', '2020-12-17') as object), assistant: spent });
    const rows = host.find((n) => n.attrs['aria-label'] === 'Assistant')[0]!.find((n) => n.tag === 'tr').map((tr) => tr.children.map((c) => c.textContent));
    expect(rows.slice(1)).toEqual([['Dec 23, 2020', '<b>local</b>', '30'], ['Dec 22, 2020', 'haiku', '1.2K']]);
  });

  it('says nothing of it where it spent nothing', async () => {
    const { host } = await open('usage', usage('2020-12-16', '2020-12-17'));
    expect(host.find((n) => n.attrs['aria-label'] === 'Assistant')).toEqual([]);
  });
});

describe('a request that is stopped', () => {
  it.each([['before the answer', true], ['while it comes in', false]])('throws as it is %s, and says nothing about the connection', async (_n, early) => {
    vi.resetModules();
    const stop = new AbortController();
    vi.stubGlobal('localStorage', { getItem: () => null });
    vi.stubGlobal('location', { href: 'http://localhost/', pathname: '/' });
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { documentElement: { dataset: {} }, querySelector: () => null });
    vi.stubGlobal('fetch', async () => {
      if (early) { stop.abort(); throw stop.signal.reason; }
      return { ok: true, status: 200, json: async () => { stop.abort(); throw stop.signal.reason; } };
    });
    const at = await import(new URL('../dashboard/api.js', import.meta.url).href) as {
      api: (path: string, o: object) => Promise<unknown>; onTrouble: (conn: () => void, lost: () => void) => void;
    };
    const conn = vi.fn();
    at.onTrouble(conn, () => undefined);
    // The reason is there only once the request has been stopped.
    expect(await at.api('/api/status', { signal: stop.signal }).catch((e: unknown) => e)).toBe(stop.signal.reason);
    expect(conn).not.toHaveBeenCalled();
  });
});

describe('the Usage page', () => {
  it.each([
    ['counting began the day before', '2026-12-16', 'Since Dec 17, the first full day of counting. Fewer tokens is better.'],
    ['counting began weeks before the period', '2026-11-01', 'Since Dec 17. Fewer tokens is better.'],
  ])('names the start of the comparison when %s', async (_n, since, said) => {
    expect((await open('usage', usage(since, '2026-12-17'))).host.textContent).toContain(said);
  });

  it.each([['a number or badge', true, [['click', true]]], ['anything else', false, []]])('passes a press on %s in a tile on to its link, keys held and all', async (_n, hit, sent) => {
    const { host } = await open('usage', usage('2026-12-16', '2026-12-17'));
    const tile = host.find((n) => n.className === 'kpi')[0]!;
    vi.stubGlobal('MouseEvent', class { constructor(readonly type: string, readonly init: { metaKey: boolean }) {} });
    const got: unknown[] = [];
    (tile.listeners.click as (e: object) => void)({ metaKey: true, target: { closest: (sel: string) => (hit && sel !== 'a' ? {} : null) },
      currentTarget: { querySelector: () => ({ dispatchEvent: (e: { type: string; init: { metaKey: boolean } }) => got.push([e.type, e.init.metaKey]) }) } });
    expect(got).toEqual(sent);
  });

  it('carries the whole name and model as its text, for the tooltip to show when they are cut', async () => {
    const { host } = await open('usage', usage('2026-12-16', '2026-12-17'));
    expect(host.find((n) => n.className === 'clip').map((n) => n.textContent)).toEqual(
      expect.arrayContaining(['a-very-long-name', 'a-very-long-model-name']));
  });
});

describe('the Usage page by day', () => {
  const load = (file: string): Promise<Record<string, unknown>> => import(new URL('../dashboard/' + file, import.meta.url).href);
  const two = { ...(usage('2026-12-16', '2026-12-17') as object), days: [{ day: '2026-12-22', fresh: 4, cached: 0 }, { day: '2026-12-23', fresh: 5, cached: 1 }] };

  it.each([
    ['the table', '?view=table', /^day:/, ['day:2026-12-23', 'day:2026-12-22']],
    ['the chart, left to right', '', /^bar:/, ['bar:2026-12-22', 'bar:2026-12-23']],
  ])('orders %s', async (_n, search, keys, want) => {
    const { host } = await open('usage', two, undefined, search);
    expect(host.find((n) => keys.test(n.attrs['data-k'] ?? '')).map((n) => n.attrs['data-k'])).toEqual(want);
  });

  it('names the month under the first day and where it changes, over the longer step on a phone', async () => {
    await open('usage', two);
    const { bars } = await load('usage-chart.js') as { bars: (...a: unknown[]) => El };
    const days = ['2020-11-29', '2020-11-30', '2020-12-01', '2020-12-02', '2020-12-03'].map((day) => ({ day, fresh: 1, cached: 0 }));
    const chart = bars(days, days[0]!.day, String, String, { pick: () => undefined });
    const labels = chart.find((n) => n.className === 'bar').map(({ dataset }) => [dataset.day ?? dataset.more, dataset.phone]);
    expect(labels).toEqual([['29\nNov 2020', '29\nNov 2020'], ['30', undefined], ['1\nDec 2020', undefined], ['2', undefined], ['3', '3\nDec 2020']]);
  });
});

/** A control as the tooltip sees it. */
interface Spot {
  dataset: Record<string, string>; attrs: Record<string, string>; textContent: string; gone: boolean; link: boolean; acts: boolean;
  scrollWidth: number; clientWidth: number; rect: { left: number; top: number; width: number; right: number; bottom: number };
}
function spot(over: Partial<Spot> = {}): Spot & { [k: string]: unknown } {
  const n: Spot & { [k: string]: unknown } = {
    dataset: { tip: 'Zoom in' }, attrs: {}, textContent: '', gone: false, link: false, acts: true, scrollWidth: 0, clientWidth: 0,
    rect: { left: 0, top: 100, width: 20, right: 20, bottom: 120 }, parentElement: null, classList: { contains: () => false },
    getBoundingClientRect: () => n.rect, getClientRects: () => [1], contains: (x: unknown) => x === n, matches: () => true,
    getAttribute: (k: string) => n.attrs[k] ?? null, setAttribute: (k: string, v: string) => { n.attrs[k] = v; },
    removeAttribute: (k: string) => { delete n.attrs[k]; },
    closest: (sel: string) => {
      if (sel.startsWith('[data-tip]')) return n.dataset.tip ? n : null;
      if (sel === '[inert], [hidden]') return n.gone ? n : null;
      if (sel === 'a[href]') return n.link ? n : null;
      return sel.startsWith('a[href], ') && n.acts ? n : null;
    },
    ...over,
  };
  return n;
}

describe('the floating Mark done of a list', () => {
  it.each([['waits while its tooltip is up', 'tip', false, false], ['goes once that is closed', '', false, true], ['goes at once when the rows move', 'tip', true, true]])(
    '%s', async (_n, describedBy, force, gone) => {
      await open('usage', usage('2026-12-16', '2026-12-17'));
      const load = (file: string): Promise<Record<string, unknown>> => import(new URL('../dashboard/' + file, import.meta.url).href);
      const act = Object.assign(new El('div'), { matches: () => false, querySelector: () => describedBy || null });
      Object.assign((await load('dom.js') as { el: object }).el, { rowAct: act, threadlistWrap: { querySelectorAll: () => [] } });
      (await load('picks.js') as { hideRowAct: (now: boolean, force: boolean) => void }).hideRowAct(true, force);
      vi.advanceTimersByTime(500);
      expect(act.hidden).toBe(gone);
    });
});

describe('the tooltip', () => {
  const load = (file: string): Promise<Record<string, unknown>> => import(new URL('../dashboard/' + file, import.meta.url).href);
  /** A wired page: `on` sends an event, `shown` is the tooltip's words or null, `changed` is what a redraw tells the observer. */
  async function tips() {
    const { host } = await open('usage', usage('2026-12-16', '2026-12-17'));
    vi.useRealTimers();
    vi.useFakeTimers();
    const on: Record<string, (e: object) => void> = {};
    // What a redraw tells the page: only while it watches.
    let watch: ((records?: unknown[]) => void) | null = null;
    Object.assign(document, { addEventListener: (type: string, fn: (e: object) => void) => { on[type] = fn; }, contains: () => true, body: {},
      createRange: () => ({ selectNodeContents: () => undefined, getBoundingClientRect: () => ({ left: 0, right: 50 }) }) });
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 800);
    vi.stubGlobal('getComputedStyle', (n: { ellipsis?: boolean }) => ({ textOverflow: n.ellipsis ? 'ellipsis' : 'clip', fontSize: '16px' }));
    vi.stubGlobal('MutationObserver', class { constructor(private readonly fn: () => void) {}
      observe(): void { watch = this.fn; } disconnect(): void { watch = null; } });
    Object.assign((await load('dom.js')).el as object, { main: host, rail: { offsetWidth: 76, offsetHeight: 800 } });
    (await load('windows.js') as { wireTips: () => void }).wireTips();
    const tip = (): El | undefined => host.find((n) => n.attrs.id === 'tip')[0];
    const send = (type: string, e: object) => {
      const event = { pointerType: 'mouse', clientX: 0, clientY: 0, detail: 1, key: '', relatedTarget: null,
        stopped: false, preventDefault() {}, stopImmediatePropagation() { this.stopped = true; }, ...e };
      on[type]!(event);
      return event;
    };
    /** Where it stands once it has a size, which this document gives no element. */
    const placed = (): { left: string; top: string } => {
      Object.assign(tip()!, { offsetWidth: 80, offsetHeight: 20 });
      send('scroll', {});
      return tip()!.style as unknown as { left: string; top: string };
    };
    return { host, send, tip, placed, changed: () => watch?.(), shown: () => (tip() && !tip()!.hidden ? tip()!.textContent : null),
      over: (n: unknown, e: object = {}) => send('pointerover', { target: n, ...e }), wait: (ms: number) => vi.advanceTimersByTime(ms) };
  }

  it('shows after a pointer has rested 350 ms, also when the page has redrawn its whole area, and names the control it describes', async () => {
    const t = await tips();
    t.host.replaceChildren(new El('div'));
    const button = spot({ attrs: { 'aria-describedby': 'own' } });
    t.over(button);
    t.wait(349);
    expect(t.shown()).toBeNull();
    t.wait(1);
    expect([t.shown(), button.attrs['aria-describedby']]).toEqual(['Zoom in', 'own tip']);
    t.over(spot({ dataset: {} }), { clientY: 500 });
    expect([t.shown(), button.attrs['aria-describedby']]).toEqual([null, 'own']);
  });

  it.each([['at once within 500 ms of the last one', 499, 'Fit'], ['after the wait again later', 500, null]])('shows the next one %s', async (_n, later, said) => {
    const t = await tips();
    t.over(spot());
    t.wait(350);
    t.over(spot({ dataset: {} }), { clientY: 500 });
    t.wait(later);
    t.over(spot({ dataset: { tip: 'Fit' } }));
    expect(t.shown()).toBe(said);
  });

  it.each([['on the tooltip itself', 'tip', 0, 'Zoom in'], ['on the way across the gap to it', 'page', 97, 'Zoom in'], ['elsewhere', 'page', 400, null]])(
    'with the pointer %s', async (_n, at, clientY, said) => {
      const t = await tips();
      t.over(spot());
      t.wait(350);
      const tip = t.tip() as unknown as { contains: (x: unknown) => boolean; getBoundingClientRect: () => object };
      tip.contains = (x) => x === tip;
      tip.getBoundingClientRect = () => ({ left: 0, right: 80, top: 74, bottom: 94 });
      t.over(at === 'tip' ? tip : spot({ dataset: {} }), { clientX: 10, clientY });
      expect(t.shown()).toBe(said);
    });

  it.each([['where nothing has a tooltip', {}, 'Zoom in'], ['on a neighbour that has one', { tip: 'Fit' }, 'Fit']])(
    'with the pointer past the corner of its control, %s', async (_n, dataset, said) => {
      const t = await tips();
      t.over(spot());
      t.wait(350);
      const tip = t.tip() as unknown as { getBoundingClientRect: () => object };
      tip.getBoundingClientRect = () => ({ left: 0, right: 200, top: 126, bottom: 146 });
      t.over(spot({ dataset }), { clientX: 60, clientY: 118 });
      expect(t.shown()).toBe(said);
    });

  /** A control among others of its kind: `box` is what the page draws of it. */
  const kind = (cls: string, over: object): Spot => spot({ classList: { contains: (c: string) => c === cls }, ...over } as Partial<Spot>);

  it.each([
    ['beside an entry of the rail', 76, 800, { left: '66px', top: '110px' }],
    ['above an entry of the rail that lies along the bottom of a phone', 390, 60, { left: '8px', top: '74px' }],
  ])('stands %s', async (_n, offsetWidth, offsetHeight, style) => {
    const t = await tips();
    Object.assign(((await load('dom.js')).el as { rail: object }).rail, { offsetWidth, offsetHeight });
    const entry = spot({ rect: { left: 0, right: 60, width: 60, top: 100, bottom: 140 } });
    const closest = entry.closest as (sel: string) => unknown;
    entry.closest = (sel: string) => (sel.startsWith('.rail') ? entry : closest(sel));
    t.over(entry);
    t.wait(350);
    expect(t.placed()).toMatchObject(style);
  });

  it.each([
    ['above the bar one sees, not above its column', { top: 400 }, {}, '374px'],
    ['above the number on the highest bar', { top: 400 }, { top: '9K' }, '358px'],
    ['above the foot of a day without a bar', null, {}, '574px'],
  ])('stands %s, and lets the pointer through to the other days', async (_n, bar, data, top) => {
    const t = await tips();
    const day = kind('bar', { dataset: { tip: 'Zoom in', ...data }, rect: { left: 300, right: 320, width: 20, top: 100, bottom: 600 },
      querySelector: () => bar && { getBoundingClientRect: () => bar } });
    t.over(day);
    t.wait(350);
    expect([t.placed().top, t.tip()!.classes.has('through')]).toEqual([top, true]);
  });

  it.each([
    ['nothing where it says all there is', undefined, 90, null],
    ['the whole of it where it is cut', undefined, 200, 'api-builder-of-the-north'],
    ['the whole of it where it is cut and does something else', 'Show this session alone', 200, 'api-builder-of-the-north'],
    ['its handle under a display name, also when it is cut', 'api-builder-of-the-north (abn)', 200, 'api-builder-of-the-north (abn)'],
  ])('of a name says %s', async (_n, tip, scrollWidth, said) => {
    const t = await tips();
    const text = spot({ dataset: {}, scrollWidth, clientWidth: 90, ellipsis: true, textContent: 'api-builder-of-the-north' } as Partial<Spot>);
    const name = kind('who-name', { dataset: tip ? { tip } : {}, textContent: 'api-builder-of-the-north', querySelector: () => text });
    text.closest = (sel: string) => (sel === '.who-name' ? name : null);
    t.over(name);
    t.wait(350);
    expect(t.shown()).toBe(said);
  });

  it('stays closed when closing it uncovers another control under a resting pointer', async () => {
    const t = await tips();
    t.over(spot(), { clientX: 10, clientY: 110 });
    t.wait(350);
    t.send('keydown', { key: 'Escape' });
    t.over(spot({ dataset: { tip: 'Fit' } }), { clientX: 10, clientY: 110 });
    t.wait(1000);
    expect(t.shown()).toBeNull();
    t.over(spot({ dataset: { tip: 'Fit' } }), { clientX: 12, clientY: 110 });
    t.wait(350);
    expect(t.shown()).toBe('Fit');
  });

  it('closes on Escape, which goes no further; the next Escape does', async () => {
    const t = await tips();
    const button = spot();
    t.over(button);
    t.wait(350);
    expect(t.send('keydown', { key: 'Escape' }).stopped).toBe(true);
    expect(t.shown()).toBeNull();
    t.over(button);
    t.wait(1000);
    expect([t.shown(), t.send('keydown', { key: 'Escape' }).stopped]).toEqual([null, false]);
  });

  it.each([['the keyboard', 'Tab', 'Zoom in'], ['a script or a mouse', 'x', null]])('shows at once on focus moved by %s only', async (_n, key, said) => {
    const t = await tips();
    const button = spot();
    t.send('keydown', { key });
    t.send('focusin', { target: button });
    expect(t.shown()).toBe(said);
    t.send('focusout', { target: button });
    expect(t.shown()).toBeNull();
  });

  it('closes when its control is pressed, and stays closed until the pointer has left it', async () => {
    const t = await tips();
    const button = spot();
    t.over(button);
    t.wait(350);
    t.send('pointerdown', { target: button });
    t.over(button);
    t.wait(1000);
    expect(t.shown()).toBeNull();
  });

  it.each([
    ['a tap on a badge', { acts: false }, 100, 'Zoom in', false],
    ['a tap on a button', {}, 100, null, false],
    ['a finger held on a button', {}, 500, 'Zoom in', true],
    ['a finger held on a link', { link: true }, 500, null, false],
  ] as const)('on touch: %s', async (_n, over, held, said, swallowed) => {
    const t = await tips();
    const control = spot(over);
    const touch = { target: control, pointerType: 'touch' };
    t.send('pointerdown', touch);
    t.wait(held);
    t.send('pointerup', touch);
    expect(t.shown()).toBe(said);
    expect(t.send('click', { target: control }).stopped).toBe(swallowed);
  });

  it.each([
    ['is gone from the page', (n: Spot) => { n.gone = true; }, null],
    ['has new words', (n: Spot) => { n.dataset.tip = 'Zoom out'; }, 'Zoom out'],
  ])('follows its control when that %s', async (_n, change, said) => {
    const t = await tips();
    const button = spot();
    t.over(button);
    t.wait(350);
    change(button);
    t.changed();
    expect(t.shown()).toBe(said);
  });

  it.each([['its name beside it', 'alpha', null], ['initials only', 'AL', 'alpha']])('on an avatar with %s', async (_n, around, said) => {
    const t = await tips();
    const av = spot({ dataset: { tip: 'alpha' } }) as unknown as { classList: object; parentElement: object };
    av.classList = { contains: (c: string) => c === 'av' };
    av.parentElement = { textContent: around, scrollWidth: 0, clientWidth: 0, parentElement: null };
    t.over(av as never);
    t.wait(350);
    expect(t.shown()).toBe(said);
  });

  it('shows the whole of a line that is cut with an ellipsis', async () => {
    const t = await tips();
    t.over(spot({ dataset: {}, textContent: 'a-very-long-name', scrollWidth: 200, clientWidth: 80, ellipsis: true } as Partial<Spot>));
    t.wait(350);
    expect(t.shown()).toBe('a-very-long-name');
  });

  it.each([
    ['above its control', { left: 500, top: 400 }, { left: '460px', top: '374px' }],
    ['below where there is no room above', { left: 500, top: 10 }, { left: '460px', top: '36px' }],
    ['inside the window at its right edge', { left: 990, top: 400 }, { left: '892px', top: '374px' }],
    ['inside the window at its left edge', { left: 0, top: 400 }, { left: '8px', top: '374px' }],
  ])('stands %s', async (_n, at, style) => {
    const t = await tips();
    t.over(spot());
    t.wait(350);
    t.send('pointerdown', { target: spot({ dataset: {} }) });
    Object.assign(t.tip()!, { offsetWidth: 100, offsetHeight: 20 });
    t.wait(1000);
    t.over(spot({ rect: { ...at, width: 20, right: at.left + 20, bottom: at.top + 20 } }));
    t.wait(350);
    expect(t.tip()!.style).toMatchObject(style);
  });
});

describe('the Usage page on murmur or SendMessage', () => {
  const base = usage('2026-12-16', '2026-12-17') as { other: object; served: object };
  const busy = { messages: 3, copies: 7, tools: 2, quiet: 1, waited: 1, longestMs: 7_200_000, asked: 4, answered: 3, found: 1 };
  const page = async (more: object, search = ''): Promise<El> => (await open('usage', { ...base, ...more }, undefined, search)).host;
  const rows = (host: El): string[][] => host.find((n) => n.tag === 'tr' && n.children[0]?.attrs.scope === 'row')
    .map((tr) => tr.children.map((c) => c.textContent.replace(/\s+/g, ' ').trim()));
  const text = (host: El, cls: string): string => host.find((n) => n.className.split(' ').includes(cls))
    .map((n) => n.textContent.replace(/\s+/g, ' ').trim()).join();

  it.each([
    ['under a tenth', 1_000_000, 40, '', 'Your sessions used 1M new tokens. What they read through murmur is less than 0.1% of that.'],
    ['a small part', 1000, 100, '', 'Your sessions used 1K new tokens. What they read through murmur is 2.5% of that.'],
    ['a large part', 100, 100, '', 'Your sessions used 100 new tokens. What they read through murmur is 25% of that.'],
    ['one session', 100, 100, '?session=bob', 'This session used 100 new tokens. What it read through murmur is 25% of that.'],
    ['nobody reported', null, 40, '', ''],
    ['nothing new', 0, 40, '', ''],
  ])('leads with the share of the new tokens: %s', async (_n, fresh, chars, search, said) => {
    const host = await page({ days: [{ day: '2026-12-23', fresh, cached: 1 }], served: { chars } }, search);
    expect(text(host, 'u-lead')).toBe(said);
  });

  it.each([
    ['other tools took part', busy, 'SendMessage could not have made 2 of these 7 deliveries: one side was not Claude Code.'],
    ['one delivery to another tool', { ...busy, tools: 1, copies: 1 }, 'SendMessage could not have made 1 of these 1 delivery: one side was not Claude Code.'],
    ['several readers', { ...busy, tools: 0 }, 'The same messages would have taken 7 calls of SendMessage. murmur took 3.'],
    ['only other things happened', { ...QUIET, messages: 1, copies: 1, waited: 1, longestMs: 7_200_000 },
      'SendMessage could have carried these messages, but not what is listed here.'],
    ['nothing of it happened', { ...QUIET, messages: 1, copies: 1 }, 'Nothing in this time that SendMessage could not have done.'],
    ['nobody wrote', { ...QUIET, messages: 0, copies: 0 }, 'No messages between sessions in this time.'],
  ])('heads the panel when %s', async (_n, versus, said) => {
    expect(text(await page({ versus }), 'vs-lead')).toBe(said);
  });

  it.each([
    [0, '0s'], [59_999, '59s'], [60_000, '1m'], [3_599_999, '59m'], [3_600_000, '1h'], [86_399_999, '23h'], [86_400_000, '1d'],
  ])('says %i ms of waiting as %s', async (ms, said) => {
    const { lasted } = await import(new URL('../dashboard/usage-story.js', import.meta.url).href) as { lasted: (ms: number) => string };
    expect(lasted(ms)).toBe(said);
  });

  it.each<[number, string[]]>([
    [1, ['1 delivery', '1 message, each written once', '1 one-line card, and no session was started for it',
      '1 message waited for it, the longest 1m', '1 of 1 answered', '1 time, from the shared threads']],
    [1200, ['1,200 deliveries', '1,200 messages, each written once', '1,200 one-line cards, and no session was started for them',
      '1,200 messages waited for it, the longest 1m', '1,200 of 1,200 answered', '1,200 times, from the shared threads']],
  ])('words the rows for %i of each', async (n, said) => {
    const versus = { messages: n, copies: n + 1, tools: n, quiet: n, waited: n, longestMs: 60_000, asked: n, answered: n, found: n };
    expect(rows(await page({ versus })).map((r) => r[1])).toEqual(said);
  });

  it('gives each thing that happened its row, for both tools', async () => {
    expect(rows(await page({ versus: busy }))).toEqual([
      ['To or from another tool', '2 deliveries', 'None: it only reaches Claude Code sessions'],
      ['One message, several readers', '3 messages, each written once', '7 calls, one for each reader'],
      ['News that needs no answer', '1 one-line card, and no session was started for it', 'Each one starts a turn in an idle session'],
      ['The other session was away', '1 message waited for it, the longest 2h', 'Only a running session can be reached'],
      ['Questions', '3 of 4 answered, the open ones stay listed', 'No list of what is still open'],
      ['Looking something up again', '1 time, from the shared threads', 'Each session has only its own transcript'],
    ]);
  });

  it.each([
    ['all answered, a wait of days', { ...QUIET, waited: 2, longestMs: 3 * 86_400_000, asked: 1, answered: 1 },
      [['The other session was away', '2 messages waited for it, the longest 3d'], ['Questions', '1 of 1 answered']]],
    ['nothing happened', QUIET, []],
  ])('has only the rows that are not zero: %s', async (_n, versus, said) => {
    const host = await page({ versus });
    expect(rows(host).map((r) => r.slice(0, 2))).toEqual(said);
    expect(host.find((n) => n.className === 'tbl vs')).toHaveLength(said.length ? 1 : 0);
  });

  it.each([
    ['murmur moves more', { murmur: 400, written: 40, once: 40, copied: 40 }, 'The price: murmur moves more text, 110 tokens against 20. The panel below compares them.'],
    ['murmur moves less', { murmur: 40, written: 40, once: 400, copied: 40 }, 'It also moves less text: 20 tokens against 110.'],
    ['both the same', { murmur: 40, written: 40, once: 40, copied: 40 }, ''],
    ['no full day yet', null, ''],
  ])('says the price when %s', async (_n, other, said) => {
    expect(text(await page({ other: other && { since: '2026-12-17', last50: 1, whole: 1, ...other } }), 'vs-price')).toBe(said);
  });

  it('counts what was read and written in the comparison', async () => {
    const said = (await page({})).textContent.replace(/\s+/g, ' ');
    expect(said).toContain('10 read, 2 written: pushes, cards and lookups, and each message once');
    expect(said).toContain('With SendMessage, one message for each reader 10 read, 3 written. The least it could be');
  });

  it('asks for a restart where an older broker has no answer, and keeps what it has', async () => {
    const said = (await page({ versus: undefined, other: { since: '2026-12-17', murmur: 40, once: 40, last50: 40, whole: 40 } })).textContent.replace(/\s+/g, ' ');
    expect(said).toContain('Restart the broker to use this.');
    expect(said).not.toContain('murmur or SendMessage');
    expect(said).not.toContain('written.');
    expect(said).toContain('10 read. The least it could be');
  });

  it('states the measured runs as docs/bench/consult.json has them', async () => {
    const { BENCH } = await import(new URL('../dashboard/usage-story.js', import.meta.url).href) as { BENCH: Record<string, unknown> };
    const run = JSON.parse(readFileSync(new URL('../docs/bench/consult.json', import.meta.url), 'utf8')) as
      { date: string; runs: Array<{ arm: string; tokens: { arm: { total: number } }; apiCalls: { arm: number } }> };
    const median = (arm: string, of: (r: (typeof run.runs)[number]) => number): number => {
      const all = run.runs.filter((r) => r.arm === arm).map(of).sort((a, b) => a - b);
      return all[(all.length - 1) / 2]!;
    };
    expect(BENCH).toEqual({
      murmurTokens: median('murmur', (r) => r.tokens.arm.total), murmurCalls: median('murmur', (r) => r.apiCalls.arm),
      nativeTokens: median('native-told', (r) => r.tokens.arm.total), nativeCalls: median('native-told', (r) => r.apiCalls.arm),
      date: new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(run.date)),
    });
  });
});

describe('the Usage page and its address', () => {
  const whole = usage('2026-12-16', '2026-12-17');
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

  it.each([
    ['nothing', '', ['days=14'], '/usage'],
    ['a period, a group, a sort and the table', '?days=7&group=crew&sort=chars&view=table', ['days=7&group=crew'], '/usage?days=7&group=crew&sort=chars&view=table'],
    ['one day', '?day=2026-12-23', ['days=14', 'days=14&day=2026-12-23'], '/usage?day=2026-12-23'],
    ['one session, which leaves the group', '?session=bob&group=crew&days=all', ['days=0&session=bob'], '/usage?days=all&session=bob'],
    ['values nobody knows, left out', '?days=toString&sort=banana&day=2026-02-30&view=pie', ['days=14'], '/usage'],
  ])('reads %s', async (_n, search, queries, address) => {
    const page = await open('usage', whole, undefined, search);
    expect(page.asked.map((u) => u.replace(/^.*usage\?/, ''))).toEqual(queries);
    expect(page.address()).toBe(address);
  });

  it('shows one day once its bar is chosen, and the period again', async () => {
    const ofDay = (url: string): unknown => (url.includes('&day=') ? { ...(whole as object), day: '2026-12-23', other: null } : whole);
    const { host, asked, address } = await open('usage', ofDay);
    press(host, 'bar:2026-12-23');
    expect([address(), by(host, 'bar:2026-12-23')!.attrs['aria-pressed']]).toEqual(['/usage?day=2026-12-23', 'true']);
    await settle();
    expect(host.textContent).toContain('Showing Dec 23 only.');
    expect(host.textContent).toContain('The comparison is made over a period, not one day.');
    press(host, 'whole');
    await settle();
    expect([address(), by(host, 'whole'), asked.length]).toEqual(['/usage', undefined, 4]);
  });

  it('saves the day on screen with its button', async () => {
    const menus: Array<Array<{ label?: string; run?: () => void }>> = [];
    const said = vi.fn();
    vi.doMock('../dashboard/windows.js', async (actual) => ({ ...(await actual<object>()),
      openMenu: (_a: unknown, items: Array<{ label?: string; run?: () => void }>) => menus.push(items), toast: said }));
    const { host, asked } = await open('usage', whole, undefined, '?day=2026-12-23');
    Object.assign(document, { querySelectorAll: () => [], body: new El('body') });
    Object.assign(window, { removeEventListener: () => undefined });
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:x');
    const before = asked.length;
    press(host, 'dl:usage');
    menus[0]!.find((i) => i.label === 'JSON')!.run!();
    await vi.waitFor(() => expect(said).toHaveBeenCalled(), { interval: 1 });
    expect(asked.slice(before).filter((u) => u.includes('usage?')).map((u) => u.replace(/^.*usage\?/, ''))).toEqual(['days=14', 'days=14&day=2026-12-23']);
    vi.restoreAllMocks();
  });

  it('leaves the day with Escape', async () => {
    const { key, address } = await open('usage', whole, undefined, '?day=2026-12-23');
    key('Escape');
    expect(address()).toBe('/usage');
  });

  it('keeps the chart and says what to do when the broker does not know a day', async () => {
    const answer = (url: string): unknown => (url.includes('&day=') ? { days: null } : whole);
    const { host } = await open('usage', answer, undefined, '?day=2026-12-23');
    expect(host.textContent).toContain('Restart the broker to use this.');
    expect(by(host, 'bar:2026-12-23')).toBeDefined();
  });

  it('heads one session with its name and the two ways on', async () => {
    const { host } = await open('usage', whole, undefined, '?session=bob');
    expect([by(host, 'open')!.attrs.href, by(host, 'allsessions')!.attrs.href]).toEqual(['/session/bob', '/usage']);
    expect(by(host, 's:a-very-long-name')!.attrs.href).toBe('/session/a-very-long-name');
  });

  it.each([
    ['the same days drawn again', 'bar:2026-12-23', 100],
    ['other days', '7 days', 540],
  ])('scrolls the chart after %s', async (_n, pressed, left) => {
    const older = { ...(whole as object), days: [{ day: '2026-12-22', fresh: 1, cached: 1 }] };
    const { host } = await open('usage', (url: string) => (url.includes('days=7') ? older : whole));
    const chart = (): El => host.find((n) => n.className === 'u-scroll')[0]!;
    chart().scrollLeft = 100;
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { fn(); });
    const button = by(host, pressed) ?? host.find((n) => n.tag === 'button' && n.textContent === pressed)[0]!;
    button.listeners.click!({ preventDefault: () => undefined });
    await settle();
    expect(chart().scrollLeft).toBe(left);
  });

  it('sorts By session from a tile and puts the focus on its heading', async () => {
    const { host, address } = await open('usage', whole);
    press(host, 'go:Read again from cache');
    expect([address(), El.focused?.textContent, El.focused?.classes.has('flash')]).toEqual(['/usage?sort=cached', 'By session', true]);
    expect(by(host, 's:a-very-long-name')!.attrs.href).toBe('/usage?session=a-very-long-name&sort=cached');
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

  it.each([
    ['its session', 'beta', '/session/beta', 1],
    ['what waits in Chat, on your own', 'sam', '/chat', 0],
  ])('leads from the whole row of a full inbox to %s', async (_n, handle, to, buttons) => {
    const answer = { ...(health(0, []) as object), near: { sessions: [{ handle, backlog: 180, limit: 200 }] } };
    const { host } = await open('health', answer, (s) => { s.health = answer; Object.assign(s, { owner: 'sam' }); });
    expect([by(host, 'n:' + handle)!.attrs.href, host.find((n) => n.dataset.go === to && n.className === 'att').length]).toEqual([to, 1]);
    expect(host.find((n) => n.textContent === 'Open')).toHaveLength(buttons);
  });

  it('leads from the Broker tile to the machine that holds the bus', async () => {
    const answer = health(0, []);
    const { host } = await open('health', answer, (s) => { s.health = answer; });
    press(host, 'go:Broker');
    expect([El.focused?.attrs['data-k'], El.focused?.textContent]).toEqual(['m:studio', 'studio Holds the bus, running now']);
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
    expect(El.focused).toBe(host.find((n) => n.tag === 'button' && n.attrs['data-k']?.startsWith('r:') === true)[6]);
  });

  const open1 = (host: El, key: string): void => { press(host, key); };

  it.each([
    ['duplicate', 'The first one went through.'],
    ['rate_limited', 'Wait a minute, then send again.'],
    ['cap_inbox', 'Let the full session take its messages in'],
  ])('says what to do about a %s refusal once its row is open, and keeps it open', async (code, advice) => {
    vi.useFakeTimers();
    const answer = health(1, [refusal(code, ['beta'])]);
    const { host, page } = await open('health', answer, (s) => { s.health = answer; });
    expect(host.textContent).not.toContain(advice);
    open1(host, 'r:1:alpha:' + code);
    page.refresh();
    expect(host.textContent).toContain(advice);
    expect(by(host, 'r:1:alpha:' + code)!.attrs['aria-expanded']).toBe('true');
    open1(host, 'r:1:alpha:' + code);
    expect(by(host, 'r:1:alpha:' + code)!.attrs['aria-expanded']).toBe('false');
  });

  it('loads a waiting row when it is opened, and says how far the question got', async () => {
    vi.useFakeTimers();
    const waiting = [{ from: 'alpha', on: ['beta', 'gamma'], messageId: 7, threadId: 3, subject: 's', since: 1, paused: false }];
    const answer = { ...(health(0, []) as object), waiting, waitingTotal: 1 };
    const thread = { messages: [{ id: 7, body: 'Which port?', deliveries: [{ recipient: 'beta', state: 'replied' }, { recipient: 'gamma', state: 'queued' }] }] };
    const { host, asked, page } = await open('health', (url: string) => (url.includes('api/thread') ? thread : answer), (s) => { s.health = answer; });
    expect(asked.some((u) => u.includes('api/thread'))).toBe(false);
    open1(host, 'w:7:alpha');
    await vi.advanceTimersByTimeAsync(0);
    page.refresh();
    expect(host.textContent).toMatch(/Which port\? Got it beta Read it beta Answered beta/);
    expect(host.find((n) => n.attrs['data-k']?.startsWith('wd:7:alpha:') === true).map((n) => n.attrs.href))
      .toEqual(['/chat/t3/m7', '/session/beta', '/session/gamma']);
    expect(asked.filter((u) => u.includes('api/thread'))).toEqual([expect.stringContaining('threadId=3&messageId=7&full=1')]);
    // Gamma answered: the open row says so too.
    waiting[0]!.on = ['beta'];
    thread.messages[0]!.deliveries[1]!.state = 'replied';
    page.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.textContent).toContain('Answered beta, gamma');
  });

  it.each([
    ['a live session', 'idle', 'Live: they arrive at its next step'],
    ['one that is away', 'offline', 'Offline: they arrive when the session comes back'],
  ])('says why messages wait for %s', async (_n, presence, said) => {
    const answer = { ...(health(0, []) as object), undelivered: { messages: 2, sessions: 1, list: [{ handle: 'beta', messages: 2 }] } };
    const { host } = await open('health', answer, (s) => { s.health = answer; s.peerMap.set('beta', { handle: 'beta', presence }); });
    expect(host.textContent).toContain(said);
    expect(by(host, 'q:beta')!.attrs.href).toBe('/session/beta');
  });

  it('asks for a restart where the broker counts what waits and does not list it, and links a machine to its sessions', async () => {
    const text = await open('health', health(0, []), (s) => { s.health = health(0, []); });
    expect(text.host.textContent).toContain('Restart the broker to use this.');
    expect(by(text.host, 'm:studio')!.attrs.href).toBe('/sessions?machine=studio');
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

describe('the Usage page: what is behind a number', () => {
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const parts = { lookup: 40, card: 0, shortened: 0, own: 8, found: 2, full: 40 };
  const base = usage('2026-12-16', '2026-12-17') as { sessions: object[] };
  const whole = { ...base, versus: { ...QUIET, messages: 1, copies: 2, quiet: 1, asked: 1, found: 2 },
    sessions: [{ ...base.sessions[0], parts }, { ...base.sessions[0], handle: 'b', parts: { ...parts, lookup: 400, found: 0 } }] };
  const row = { threadId: 3, id: 9, sender: 'b', first: 'Which one?', at: 1, n: 0 };
  const unfolded = async (name: string, part: unknown, list: unknown = whole, search = ''): Promise<{ host: El; asked: string[]; said: string }> => {
    const page = await open('usage', (url: string) => (url.includes('&of=') ? part : list), undefined, search);
    press(page.host, 'ub:' + name);
    await settle();
    const said = page.host.find((n) => n.className === 'u-part').map((n) => n.textContent.replace(/\s+/g, ' ').trim()).join();
    return { host: page.host, asked: page.asked, said };
  };
  const links = (host: El): string[] => host.find((n) => (n.attrs['data-k'] ?? '').startsWith('ubr:')).map((n) => n.attrs.href!);

  it.each<[string, string[]]>([
    ['lookup', ['b', 'a-very-long-name']],
    ['found', ['a-very-long-name']],
    ['own', ['a-very-long-name', 'b']],
  ])('opens the sessions behind %s, the largest first and without the zeros', async (name, handles) => {
    const { host, asked } = await unfolded(name, null);
    expect(links(host)).toEqual(handles.map((h) => '/usage?session=' + h));
    expect([by(host, 'ub:' + name)!.attrs['aria-expanded'], asked.length]).toEqual(['true', 1]);
  });

  it.each<[string, string, unknown, string, string[]]>([
    ['the messages, how many of all, and the way on', 'asked', { total: 12, rows: [row] }, 'Open ones first. 1 of 12 messages shown.',
      ['/chat/t3/m9', '/search?kinds=question']],
    ['threads', 'whole', { total: 1, rows: [{ threadId: 3, first: 'Plan', n: 400 }] }, 'What was read, by thread, the largest first. Plan t3 100', ['/chat/t3']],
    ['a first line that was cut', 'once', { total: 1, rows: [{ threadId: 3, first: 'x'.repeat(100), n: 4 }] }, 'x'.repeat(100) + '\u2026 t3', ['/chat/t3']],
    ['nothing', 'quiet', { total: 0, rows: [] }, 'Nothing to show here.', []],
    ['an older broker', 'quiet', { rows: null }, 'Restart the broker to use this.', []],
  ])('asks the broker and shows %s', async (_n, name, part, words, to) => {
    const { host, asked, said } = await unfolded(name, part);
    expect(said).toContain(words);
    expect(links(host)).toEqual(to);
    expect(asked[1]).toBe('/api/usage?days=14&of=' + name);
  });

  it('limits the way on to the week that is shown', async () => {
    const { host } = await unfolded('quiet', { total: 1, rows: [row] }, whole, '?days=7');
    expect(links(host)[1]).toBe('/search?kinds=fyi%2Cstatus&since=week');
  });

  it.each(['?session=b', '?day=2026-12-23'])('has no way on to Search with %s, which Search cannot ask for', async (search) => {
    const { host } = await unfolded('quiet', { total: 1, rows: [row] }, { ...whole, handle: 'b', day: '2026-12-23' }, search);
    expect(links(host)).toEqual(['/chat/t3/m9']);
  });

  it('asks for a restart where a session has no parts', async () => {
    const { said } = await unfolded('card', null, base);
    expect(said).toBe('Restart the broker to use this.');
  });

  it('says what failed', async () => {
    const page = await open('usage', whole);
    vi.stubGlobal('fetch', () => Promise.reject(new Error('gone')));
    press(page.host, 'ub:asked');
    await settle();
    expect(page.host.find((n) => n.className === 'u-part')[0]!.textContent).not.toContain('Loading');
  });

  it.each<[string, string, string]>([
    ['the row itself', '', 'true'],
    ['a link in it', 'a', 'false'],
  ])('opens a row of murmur or SendMessage from a click on %s', async (_n, hit, opened) => {
    const { host } = await open('usage', (url: string) => (url.includes('&of=') ? { total: 0, rows: [] } : whole));
    vi.stubGlobal('getSelection', () => '');
    const button = by(host, 'ub:asked')!;
    Object.assign(button, { click: () => button.listeners.click!() });
    host.find((n) => n.className === 'vs-row' && n.find((c) => c === button).length > 0)[0]!.listeners.click!(
      { target: { closest: () => (hit ? {} : null) }, preventDefault: () => undefined });
    expect(button.attrs['aria-expanded']).toBe(opened);
  });

  it('shows By session as cards once chosen', async () => {
    const { host } = await open('usage', whole);
    host.find((n) => n.tag === 'button' && n.textContent === 'Cards')[0]!.listeners.click!({ preventDefault: () => undefined });
    expect(host.find((n) => n.className === 'panel card-box')).toHaveLength(2);
  });
});

describe('the owner renaming themself', () => {
  it('in Settings asks the broker to rename, and saves no display name that was not typed', async () => {
    let handle = 'sam';
    const { host, asked } = await open('settings', (url: string) => {
      if (url.endsWith('api/peer')) handle = 'alex';
      if (url.endsWith('api/status')) return { now: 0, peers: [{ handle, isOwner: true }] };
      if (url.endsWith('api/settings')) return { handle, display: '', role: '', version: '1' };
      return { browsers: [], address: '' };
    });
    const at = (id: string): El => host.find((n) => n.attrs.id === id)[0]!;
    const field = at('st-handle') as El & { value: string };
    await vi.waitFor(() => expect(field.value).toBe('sam'));
    // A sign-in screen that shows keeps notices off, so the fake document needs no place for one.
    const { el } = await import(new URL('../dashboard/dom.js', import.meta.url).href) as { el: { signin?: object } };
    el.signin = { hidden: false };
    field.value = 'alex';
    field.listeners.input!();
    at('st-save').listeners.click!();
    await vi.waitFor(() => expect(asked.filter((u) => u.endsWith('api/settings'))).toHaveLength(2));
    expect(asked.some((u) => u.endsWith('api/peer'))).toBe(true);
    expect(at('st-handle-err').textContent).toBe('');
  });

  it.each(['fails', 'goes through'])('in Settings keeps what is typed and a refresh out of a running save that %s', async (end) => {
    let answer = (): void => undefined;
    const settled = (): Promise<void> => new Promise((r) => { setImmediate(r); });
    const saved = { handle: 'sam', display: 'Sam', role: '', version: '1' };
    const { host, page } = await open('settings', (url: string, method?: string) => {
      if (method === 'POST') return new Promise((resolve, reject) => { answer = () => (end === 'fails' ? reject(new Error('down')) : resolve({ ...saved, display: 'Samantha' })); });
      return url.endsWith('api/settings') ? saved : { now: 0, peers: [{ handle: 'sam', isOwner: true }], browsers: [], address: '' };
    });
    const field = host.find((n) => n.attrs.id === 'st-display')[0] as El & { value: string };
    await vi.waitFor(() => expect(field.value).toBe('Sam'));
    const { el } = await import(new URL('../dashboard/dom.js', import.meta.url).href) as { el: { signin?: object } };
    el.signin = { hidden: false };
    field.value = 'Samantha';
    field.listeners.input!();
    const save = host.find((n) => n.attrs.id === 'st-save')[0]!;
    save.listeners.click!();
    await settled();
    page.refresh();
    await settled();
    expect(field.value).toBe('Samantha');
    field.value = 'Samantha Smith';
    answer();
    await vi.waitFor(() => expect(save.disabled).toBe(false));
    expect(field.value).toBe('Samantha Smith');
  });

  it('seen by another tab moves what is loaded to the new handle', async () => {
    let handle = 'sam';
    await open('usage', (url: string) => (url.endsWith('api/status') ? { now: 0, peers: [{ handle, isOwner: true }] } : usage('2026-12-23', '2026-12-23')));
    const load = (file: string): Promise<any> => import(new URL('../dashboard/' + file, import.meta.url).href);
    const [state, store] = [await load('state.js'), await load('store.js')];
    const renamed: unknown[] = [];
    state.onRedraw('renamed', (from: string, to: string) => renamed.push([from, to]));
    state.state.latest.set(1, { sender: 'sam' });
    state.state.person = 'sam';
    await store.loadStatus();
    expect(renamed).toEqual([]);
    handle = 'alex';
    await store.loadStatus();
    expect(renamed).toEqual([['sam', 'alex']]);
    expect([state.state.latest.get(1)!.sender, state.state.person]).toEqual(['alex', 'alex']);
    const thread = { messages: [{ sender: 'sam', deliveries: [{ recipient: 'sam' }, { recipient: 'alpha' }] }] };
    store.renameHandle(thread, 'sam', 'alex');
    expect(thread.messages[0]).toEqual({ sender: 'alex', deliveries: [{ recipient: 'alex' }, { recipient: 'alpha' }] });
  });
});

describe('copying', () => {
  const load = <T,>(file: string): Promise<T> => import(new URL('../dashboard/' + file, import.meta.url).href) as Promise<T>;
  /** What the page puts on the clipboard, which is a list here. */
  async function clipboard(): Promise<string[]> {
    const copied: string[] = [];
    vi.stubGlobal('navigator', { userAgent: '', platform: '', clipboard: { writeText: (t: string) => { copied.push(t); return Promise.resolve(); } } });
    const { el } = await load<{ el: { signin?: object } }>('dom.js');
    el.signin = { hidden: false };
    return copied;
  }
  const hit = (n: El): void => n.listeners.click!({ currentTarget: n, preventDefault: () => undefined });
  const buttons = (host: El): El[] => host.find((n) => n.className.endsWith(' copy'));
  async function drawn(text: string): Promise<{ box: El; copied: string[] }> {
    await open('usage', usage('2026-12-16', '2026-12-17'));
    const copied = await clipboard();
    const { bodyBlock } = await load<{ bodyBlock: (text: string) => El }>('body.js');
    return { box: bodyBlock(text), copied };
  }

  it.each<[string, string, string[]]>([
    ['a code block as written', 'Run:\n```sh\nnpm test\n\n  -- --run\n```\nDone', ['npm test\n\n  -- --run']],
    ['a code block nobody closed', '```\nnpm test', ['npm test']],
    ['a quote without its marks', 'He said\n> one\n>\n> - two\n>three\nand left', ['one\n\n- two\nthree']],
    ['the code in a quote too', '> look\n> ```\n> a > b\n> ```', ['look\n```\na > b\n```', 'a > b']],
    ['a quote in a quote', '> > first\n> second', ['> first\nsecond', 'first']],
    ['nothing where a sign stands inside a line', 'a > b', []],
    ['nothing for "at least"', '>= 90 %', []],
    ['nothing for a line set in by four, where a tag still counts', '    > one', []],
    ['the indent of a quoted line', '>   one', ['  one']],
    ['lines that end the Windows way', '> one\r\n> two\r\n\r\n```\r\na\r\n```', ['one\ntwo', 'a']],
    ['a block under a list item without its indent', '- run\n  ```\n  if x:\n    y\n z\n  ```', ['if x:\n  y\nz']],
    ['a block that holds a fence', '````\n```\na\n```\n````\nafter', ['```\na\n```']],
  ])('gives %s', async (_n, text, want) => {
    const { box, copied } = await drawn(text);
    buttons(box).forEach(hit);
    expect(copied.sort()).toEqual([...want].sort());
  });

  it('ends the text before a quote and gives each button a key of its own', async () => {
    const { box } = await drawn('He said\n> one\n\n> two');
    expect(box.find((n) => n.tag === 'p').map((n) => n.textContent)).toEqual(['He said', 'one', 'two']);
    expect(new Set(buttons(box).map((n) => n.dataset.k)).size).toBe(2);
  });

  it('gives a whole message as written, and a reference that names no message', async () => {
    await open('usage', usage('2026-12-16', '2026-12-17'));
    const copied = await clipboard();
    const { state } = await load<{ state: object }>('state.js');
    const { el } = await load<{ el: object }>('dom.js');
    const cards = await load<{ renderCards: () => void }>('cards.js');
    const message = { id: 7, seq: 1, sender: 'a', body: '**Look**\n> `x`', createdAt: 0, references: ['token expiry', 'm3'] };
    Object.assign(state, { thread: { id: 1, mode: 'latest', messages: [message] } });
    const col = Object.assign(new El('div'), { querySelectorAll: () => [] });
    Object.assign(el, { view: { querySelector: (s: string) => (s === '#tv-col' ? col : null) } });
    cards.renderCards();
    message.body += '\nmore';
    hit(by(col, 'copy-message m7')!);
    hit(col.find((n) => n.dataset.tip === 'Copy token expiry')[0]!);
    expect(copied).toEqual(['**Look**\n> `x`\nmore', 'token expiry']);
    expect(col.find((n) => n.dataset.tip === 'Copy m3')).toEqual([]);
  });

  it.each(['change', 'reconnect'])('puts the new words of a question into its card on a %s', async (how) => {
    let body = 'Go now?';
    await open('usage', (url: string) => (url.includes('api/thread') ? { roots: [{ id: 7, seq: 1, body, deliveries: [] }] } : usage('2026-12-16', '2026-12-17')));
    const { state } = await load<{ state: { latest: Map<number, { text: string }> } }>('state.js');
    const { el } = await load<{ el: object }>('dom.js');
    const cards = await load<{ renderCards: () => void; refreshDeliveries: () => Promise<void> }>('cards.js');
    const message = { id: 7, seq: 1, threadId: 1, sender: 'a', body: 'Go?', firstLine: 'Go?', createdAt: 9 };
    Object.assign(state, { thread: { id: 1, mode: 'latest', messages: [message] } });
    const col = Object.assign(new El('div'), { querySelectorAll: () => [] });
    const card = (): El => col.find((n) => n.attrs.id === 'm-7')[0]!;
    Object.assign(el, { conn: new El('i'), connText: new El('i'), view: { querySelector: (s: string) => (s === '#tv-col' ? col : s === '#m-7' ? card() : s === '#m-7 .msg-body' ? card().find((n) => n.className.split(' ').includes('msg-body'))[0]! : null) } });
    cards.renderCards();
    if (how === 'change') {
      const heard: Record<string, (ev: { data: string }) => void> = {};
      vi.stubGlobal('EventSource', class { addEventListener(type: string, fn: (ev: { data: string }) => void): void { heard[type] = fn; } close(): void {} });
      (await load<{ connectSSE: () => void }>('stream.js')).connectSSE();
      heard.change!({ data: 'not json' });
      heard.change!({ data: JSON.stringify({ ...message, body, firstLine: body }) });
      expect(state.latest.get(1)!.text).toBe(body);
    } else {
      await cards.refreshDeliveries();
    }
    expect(card().find((n) => n.className.split(' ').includes('msg-body'))[0]!.textContent).toBe(body);
    const copied = await clipboard();
    hit(by(col, 'copy-message m7')!);
    expect(copied).toEqual([body]);
  });

  it('gives the handle a group has now', async () => {
    let name = 'api';
    vi.stubGlobal('ResizeObserver', class { observe(): void {} });
    const { host, page } = await open('group', (url: string) => (url.endsWith('api/status') ? { now: 0, peers: [] }
      : url.endsWith('api/groups') ? [{ name, members: [], createdAt: 5, week: 0, waiting: 0, threads: 0, decisions: 0 }]
        : { threads: [], total: 0 }), undefined, '', ['api']);
    const copied = await clipboard();
    hit(by(host, 'copy-group handle')!);
    name = 'web';
    await page.refresh();
    hit(by(host, 'copy-group handle')!);
    expect(copied).toEqual(['@api', '@web']);
  });

  it('says so when the browser refuses', async () => {
    const { box } = await drawn('```\nx\n```');
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('no')) } });
    const { el } = await load<{ el: object }>('dom.js');
    const toasts = new El('div');
    Object.assign(toasts, { querySelectorAll: () => [] });
    Object.assign(el, { signin: { hidden: true }, toasts });
    hit(buttons(box)[0]!);
    await vi.waitFor(() => expect(toasts.textContent).toContain('Copy failed'));
    expect(buttons(box)[0]!.classes.has('done')).toBe(false);
  });

  it('draws a line of thousands of quote marks, three deep', async () => {
    const { box } = await drawn('>'.repeat(50_000) + ' end');
    expect(box.find((n) => n.tag === 'blockquote')).toHaveLength(3);
  });

  it('numbers each item of a numbered list as it was written, also after what cuts the list', async () => {
    const { box } = await drawn('1. one\n\n2) two\n> said\n3. three\n```\nx\n```\n4. four\n- loose');
    expect(box.find((n) => n.tag === 'li').map((n) => n.attrs.value)).toEqual(['1', '2', '3', '4', undefined]);
  });

  it('marks no tag in a quote, where it reaches nobody', async () => {
    await open('usage', usage('2026-12-16', '2026-12-17'));
    const { state } = await load<{ state: { tags: boolean; groups: object[] } }>('state.js');
    Object.assign(state, { tags: true, groups: [{ name: 'api', members: [] }] });
    const { bodyBlock } = await load<{ bodyBlock: (text: string) => El }>('body.js');
    expect(bodyBlock('@api look\n> @api said').find((n) => n.className === 'tag')).toHaveLength(1);
  });

  it.each<[string, { pre?: boolean; detail?: number; marked?: string; code?: boolean }, string[]]>([
    ['copies it', {}, ['npm run x']],
    ['leaves a block to its button', { pre: true }, []],
    ['copies once for a double click', { detail: 2 }, []],
    ['lets text be marked', { marked: 'run' }, []],
    ['does nothing beside it', { code: false }, []],
  ])('a click on code in a line %s', async (_n, { pre = false, detail = 1, marked = '', code = true }, want) => {
    const { box, copied } = await drawn('Use `npm run x` now');
    vi.stubGlobal('getSelection', () => marked);
    const target = { closest: () => (code ? { textContent: 'npm run x', closest: () => (pre ? {} : null) } : null) };
    box.find((n) => n.className === 'prose')[0]!.listeners.click!({ target, detail });
    expect(copied).toEqual(want);
  });

  it('shows a check on the button for a moment', async () => {
    vi.useFakeTimers();
    const { box } = await drawn('```\nx\n```');
    const button = buttons(box)[0]!;
    hit(button);
    await vi.advanceTimersByTimeAsync(100);
    expect(button.classes.has('done')).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(button.classes.has('done')).toBe(false);
  });

  it.each([
    ['daily numbers', 'Day\tNew\tFrom cache\n2026-12-23\t5\t1\n2026-12-22\t\t'],
    ['session numbers', 'Session\tModel\tNew\tFrom cache\tThrough murmur (estimate)\tLeft out (estimate)\nb\tbig model\t7\t1\t10\t3\na\t\t\t\t5\t0'],
  ])('gives the %s of Usage as a spreadsheet takes them', async (what, want) => {
    const { host } = await open('usage', { ...(usage('2026-12-16', '2026-12-17') as object),
      days: [{ day: '2026-12-22', fresh: null, cached: null }, { day: '2026-12-23', fresh: 5, cached: 1 }],
      sessions: [{ handle: 'a', client: null, model: null, fresh: null, cached: null, chars: 20, left: 0 },
        { handle: 'b', client: 'claude', model: 'big\tmodel', fresh: 7, cached: 1, chars: 40, left: 12 }] });
    const copied = await clipboard();
    hit(by(host, 'copy-' + what)!);
    expect(copied).toEqual([want]);
  });

  it('gives every day of the period while one is shown alone', async () => {
    const days = [{ day: '2026-12-22', fresh: 4, cached: 0 }, { day: '2026-12-23', fresh: 5, cached: 1 }];
    const all = usage('2026-12-16', '2026-12-17') as object;
    const { host } = await open('usage', (url: string) => ({ ...all, days: url.includes('day=') ? days.slice(1) : days }), undefined, '?day=2026-12-23');
    const copied = await clipboard();
    hit(by(host, 'copy-daily numbers')!);
    expect(copied[0]!.split('\n')).toHaveLength(3);
  });

  it('offers no numbers where no session has any', async () => {
    const { host } = await open('usage', { ...(usage('2026-12-16', '2026-12-17') as object), sessions: [] });
    expect(by(host, 'copy-session numbers')).toBeUndefined();
  });

  it.each<[string | number, string]>([
    ['=HYPERLINK("x")', '\'=HYPERLINK("x")'], ['+1', "'+1"], ['-x', "'-x"], ['@x', "'@x"], ['"a', '\'"a'], ['\t=1', "' =1"], [' "y', '\' "y'], ['opus', 'opus'], [-5, '-5'],
  ])('puts %j into a sheet as %j', async (value, want) => {
    const { sheet } = await load<{ sheet: (rows: unknown[][]) => string }>('usage-sums.js');
    expect(sheet([[value]])).toBe(want);
  });

  it.each([['1.2.3', ['murmur 1.2.3']], ['', null]])('Settings gives the version %j for a report', async (version, want) => {
    const { host } = await open('settings', (url: string) => (url.endsWith('api/settings') ? { handle: 'sam', display: '', role: '', version }
      : { now: 0, peers: [{ handle: 'sam', isOwner: true }], browsers: [], address: '' }));
    const copied = await clipboard();
    const button = by(host, 'copy-version')!;
    await vi.waitFor(() => expect(host.textContent).toContain(version || 'Version unknown'));
    expect(button.hidden).toBe(want === null);
    if (want) { hit(button); expect(copied).toEqual(want); }
  });
});

describe('the Notifications row in Settings', () => {
  interface At { secure?: boolean; permission?: string; here?: boolean; answer?: string }
  async function settings({ secure = true, permission = 'default', here = true, answer = 'granted' }: At) {
    const asked = vi.fn(async () => answer);
    const went: string[] = [];
    const posted: string[] = [];
    vi.doMock('../dashboard/links.js', async (actual) => ({ ...(await actual<object>()), visit: (to: string) => went.push(to) }));
    const opened = await open('settings', (url: string, method?: string) => {
      if (method === 'POST') posted.push(url);
      if (url.endsWith('api/access/code')) return { code: 'ABCD-EFGH', expiresAt: 1 };
      if (url.endsWith('api/settings')) return { handle: 'sam', display: '', role: '', version: '1' };
      return { now: 0, peers: [{ handle: 'sam', isOwner: true }], browsers: [], address: '', here };
    }, () => {
      vi.stubGlobal('navigator', { serviceWorker: { addEventListener: () => undefined } });
      Object.assign(window, { isSecureContext: secure, Notification: { permission, requestPermission: asked } });
      Object.assign(location, { protocol: 'http:', port: '7000' });
    });
    const sec = opened.host.find((n) => n.attrs.id === 'set-notifications')[0]!;
    await vi.waitFor(() => expect(sec.textContent).toContain(' '));
    const sw = () => sec.find((n) => n.attrs.role === 'switch')[0];
    const button = () => sec.find((n) => n.tag === 'button' && n.attrs.role !== 'switch')[0];
    return { ...opened, sec, sw, button, asked, went, posted };
  }
  afterEach(() => { vi.doUnmock('../dashboard/links.js'); });

  it.each<[string, At, boolean, boolean, string]>([
    ['has the switch where the browser can still be asked', {}, true, false, 'A dashboard tab must be open, and this computer'],
    ['says where to change a block, with no switch', { permission: 'denied' }, false, false, 'site settings'],
    ['offers localhost on the computer that runs murmur', { secure: false, permission: 'denied' }, false, true, 'only at http://localhost:7000'],
    ['says it works only there on another device, with no button', { secure: false, permission: 'denied', here: false }, false, false,
      'only on the computer that runs murmur'],
  ])('%s', async (_n, at, sw, button, said) => {
    const got = await settings(at);
    expect(got.sec.textContent).toContain(said);
    expect([!!got.sw(), !!got.button()]).toEqual([sw, button]);
  });

  it.each([['granted', 'true', '1'], ['denied', 'false', undefined], ['default', 'false', undefined]])(
    'asks the browser when switched on, and on "%s" the switch says %s', async (answer, checked, kept) => {
      const got = await settings({ answer });
      const stored = new Map<string, string>();
      vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: () => undefined });
      expect(got.sw()!.attrs['aria-checked']).toBe('false');
      (got.sw()!.listeners.click as () => void)();
      await vi.waitFor(() => expect(got.asked).toHaveBeenCalledTimes(1), { interval: 1 });
      await vi.waitFor(() => expect(got.sw()!.attrs['aria-checked']).toBe(checked), { interval: 1 });
      expect(stored.get('murmur-notify')).toBe(kept);
    });

  it('shows what another tab has switched since, and leaves its own switch in place', async () => {
    const got = await settings({ permission: 'granted' });
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v), removeItem: (k: string) => stored.delete(k) });
    const first = got.sw()!;
    (first.listeners.click as () => void)();
    await vi.waitFor(() => expect(stored.get('murmur-notify')).toBe('1'), { interval: 1 });
    got.page.refresh();
    await vi.waitFor(() => expect(got.sw()).toBe(first), { interval: 1 });
    stored.delete('murmur-notify');
    got.page.refresh();
    await vi.waitFor(() => expect(got.sw()!.attrs['aria-checked']).toBe('false'), { interval: 1 });
  });

  it('says why the switch stays off in a browser that keeps nothing', async () => {
    const got = await settings({});
    const toasts = new El('div');
    Object.assign(toasts, { querySelectorAll: () => [] });
    Object.assign((await import(new URL('../dashboard/dom.js', import.meta.url).href) as { el: object }).el, { signin: { hidden: true }, toasts });
    (got.sw()!.listeners.click as () => void)();
    await vi.waitFor(() => expect(toasts.textContent).toContain('keeps no settings'), { interval: 1 });
    expect(got.sw()!.attrs['aria-checked']).toBe('false');
  });

  it('opens localhost signed in, with a new code', async () => {
    const got = await settings({ secure: false });
    (got.button()!.listeners.click as () => void)();
    await vi.waitFor(() => expect(got.went).toEqual(['http://localhost:7000/settings#code=ABCD-EFGH']), { interval: 1 });
    expect(got.posted.filter((u) => u.endsWith('api/access/code'))).toHaveLength(1);
  });
});

describe('the download button', () => {
  interface Item { label?: string; checked?: boolean; run?: () => void }
  type Button = El & { paint: () => void };
  interface Read { source: { status: () => Promise<unknown> }; step: (n: number, of: number) => void }
  const FOUND = { name: 'sessions', title: 'Sessions', parts: [{ kind: 'sheet', title: 'Sessions', columns: [{ name: 'Session', type: 'text' }], rows: [['ann']] }] };

  async function bench(refuse = false): Promise<{
    menus: Item[][]; toasts: unknown[][]; files: Array<{ name: string; blob: Blob }>; store: Map<string, string>; leaving: Set<(e: object) => void>;
    button: (read?: (reader: unknown, ctx: Read) => unknown, formats?: string[], more?: object) => Button; choose: (label: string) => Promise<void>; press: (b: Button) => void;
    exportItem: (what: string) => Item;
  }> {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const menus: Item[][] = [];
    const toasts: unknown[][] = [];
    const files: Array<{ name: string; blob: Blob }> = [];
    const store = new Map<string, string>();
    const leaving = new Set<(e: object) => void>();
    const buttons: Button[] = [];
    let blob: Blob;
    vi.doMock('../dashboard/windows.js', () => ({ openMenu: (_a: unknown, items: Item[]) => menus.push(items), toast: (...said: unknown[]) => toasts.push(said) }));
    vi.stubGlobal('document', { documentElement: { dataset: {} }, activeElement: null, querySelector: () => null, querySelectorAll: () => buttons,
      createElementNS: (_ns: string, tag: string) => new El(tag), createTextNode: (text: string) => text, body: new El('body'),
      createElement: (tag: string) => {
        const n = new El(tag);
        if (tag === 'a') n.click = () => files.push({ name: n.attrs.download!, blob });
        return n;
      } });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
      addEventListener: (type: string, fn: (e: object) => void) => { if (type === 'beforeunload') leaving.add(fn); },
      removeEventListener: (_type: string, fn: (e: object) => void) => leaving.delete(fn) });
    vi.stubGlobal('location', { href: 'http://localhost/', pathname: '/' });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blob = b as Blob; return 'blob:x'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', async (url: string, o: { signal: AbortSignal }) => {
      // The status never answers by itself: only stopping ends it.
      if (url.includes('api/status')) await new Promise((_done, fail) => o.signal.addEventListener('abort', () => fail(o.signal.reason)));
      return { ok: !refuse, status: refuse ? 500 : 200, json: async () => (refuse ? { error: { message: 'not now' } } : { version: '9.9.9' }) };
    });
    const at = await import(new URL('../dashboard/download.js', import.meta.url).href) as {
      downloadBtn: (what: string, formats: string[], read: unknown, more?: object) => Button; TABLE: string[]; exportItem: (what: string, anchor: () => El, formats: string[], read: unknown) => Item;
    };
    return {
      menus, toasts, files, store, leaving,
      button: (read = () => FOUND, formats = at.TABLE, more = {}) => { const b = at.downloadBtn('sessions', formats, read, more); buttons.push(b); return b; },
      press: (b) => b.listeners.click!(),
      // The export ends with a notice: the modules it loads first take no time a fake clock knows.
      choose: async (label) => {
        const before = toasts.length;
        menus.at(-1)!.find((i) => i.label === label)!.run!();
        await vi.waitFor(() => expect(toasts.length).toBeGreaterThan(before), { interval: 1 });
      },
      exportItem: (what) => at.exportItem(what, () => new El('button'), at.TABLE, () => FOUND),
    };
  }
  afterEach(() => { vi.restoreAllMocks(); vi.doUnmock('../dashboard/windows.js'); });

  it.each([['CSV', 'csv', 'text/csv', 'Session\r\nann'], ['JSON', 'json', 'application/json', '"murmur": "9.9.9"']])('saves a file as %s and says so', async (label, ext, type, holds) => {
    const at = await bench();
    const b = at.button();
    expect([b.attrs['aria-label'], b.attrs['aria-haspopup'], b.dataset.tip]).toEqual(['Export sessions', 'menu', 'Save it as CSV or JSON']);
    expect(at.leaving.size).toBe(0);
    at.press(b);
    expect(at.menus[0]!.map((i) => i.label)).toEqual(['CSV', 'JSON', undefined, 'Leave out folders and session ids']);
    await at.choose(label);
    expect(at.files[0]!.name).toMatch(new RegExp('^murmur-sessions-\\d{4}-\\d\\d-\\d\\d\\.' + ext + '$'));
    expect(at.files[0]!.blob.type).toBe(type);
    expect(await at.files[0]!.blob.text()).toContain(holds);
    expect(at.toasts[0]![0]).toMatch(/^murmur-sessions-.*, \d+ B$/);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
  });

  it.each<[string, string, Blob | null, string]>([
    ['SVG', 'the drawing itself', null, '<svg/>'],
    ['PNG', 'it at twice its size', new Blob(['png']), 'png'],
    ['PNG', 'nothing where the canvas gives no picture', null, 'This browser could not make the picture. Save it as SVG.'],
  ])('saves %s as %s', async (label, _n, painted, holds) => {
    const at = await bench();
    const drawn: unknown[][] = [];
    vi.stubGlobal('Image', class { src = ''; width = 4; height = 3; decode(): Promise<void> { return Promise.resolve(); } });
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => (tag !== 'canvas' ? create(tag)
      : Object.assign(new El(tag), { getContext: () => ({ drawImage: (...a: unknown[]) => drawn.push(a.slice(1)) }),
        toBlob: (done: (b: Blob | null) => void) => done(painted) }))) as typeof document.createElement);
    at.press(at.button(() => ({ name: 'usage', title: 'Usage', parts: [{ kind: 'chart', title: 'Usage', svg: '<svg/>' }] }), ['svg', 'png']));
    await at.choose(label);
    if (holds.startsWith('This')) expect([at.files, at.toasts]).toEqual([[], [[holds, 'err']]]);
    else expect(await at.files[0]!.blob.text()).toBe(holds);
    if (painted) expect(drawn).toEqual([[0, 0, 8, 6]]);
  });

  it('with words on it says which thread is read, and offers to stop', async () => {
    const at = await bench();
    const b = at.button((_r, ctx) => { ctx.step(12, 480); return ctx.source.status(); }, ['json'], { text: 'Save as JSON', tip: 'All of it' });
    expect([b.textContent, b.dataset.tip, b.className]).toEqual(['Save as JSON', 'All of it', 'btn btn-outline btn-s dl']);
    at.press(b);
    at.menus[0]![0]!.run!();
    expect(b.textContent).toBe('Stop the export');
    await vi.waitFor(() => expect(b.textContent).toBe('Reading 12 of 480, stop'), { interval: 1 });
    at.press(b);
    await vi.waitFor(() => expect(at.toasts.at(-1)![0]).toBe('Export stopped, nothing was saved'), { interval: 1 });
    expect(b.textContent).toBe('Save as JSON');
  });

  it('keeps the switch in the browser and opens the menu again with it', async () => {
    const at = await bench();
    at.press(at.button());
    at.menus[0]!.at(-1)!.run!();
    expect(at.menus[1]!.at(-1)!.checked).toBe(true);
    expect(at.store.get('murmur-export-no-paths')).toBe('1');
    at.menus[1]!.at(-1)!.run!();
    expect(at.store.has('murmur-export-no-paths')).toBe(false);
  });

  it('is a stop button while it runs, one export at a time, and saves nothing when stopped', async () => {
    const at = await bench();
    const b = at.button((_r, ctx) => ctx.source.status());
    at.press(b);
    at.menus[0]![0]!.run!();
    expect([b.attrs['aria-label'], b.attrs['aria-busy'], b.attrs['aria-haspopup']]).toEqual(['Stop the export', 'true', undefined]);
    expect(at.exportItem('sessions').label).toBe('Stop the export');
    expect(b.dataset.tip).toBe('Stop the export, nothing is saved');
    // The browser is made to ask before the page is left, and a slow export says what it reads.
    const asked = vi.fn();
    for (const fn of at.leaving) fn({ preventDefault: asked });
    expect(asked).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(799);
    expect(at.toasts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(at.toasts.shift()!.slice(0, 2)).toEqual(['Reading sessions', 'info']);
    at.exportItem('other').run!();
    expect(at.toasts[0]!.slice(0, 2)).toEqual(['Still exporting sessions', 'info']);
    at.press(b);
    await vi.waitFor(() => expect(at.toasts.at(-1)![0]).toBe('Export stopped, nothing was saved'), { interval: 1 });
    expect([at.files.length, b.attrs['aria-busy'], at.exportItem('sessions').label, at.leaving.size]).toEqual([0, 'false', 'Export', 0]);
  });

  it.each<[string, boolean, () => unknown, string]>([
    ['what the server said', true, () => FOUND, 'not now'],
    ['that it failed, for a fault', false, () => { throw new TypeError('no such thing'); }, 'The export failed: no such thing'],
  ])('shows %s and saves nothing', async (_n, refuse, read, said) => {
    const at = await bench(refuse);
    at.press(at.button(read));
    await at.choose('CSV');
    expect(at.toasts).toEqual([[said, 'err']]);
    expect(at.files).toEqual([]);
  });
});

describe('a session that an error stopped', () => {
  it.each<['session' | 'sessions', string[], string[]]>([
    ['session', ['alpha'], ['Stopped', 'Stopped for 5m: Limit until 11pm']],
    ['sessions', [], ['Stopped']],
  ])('is not called idle on the page %s', async (name, args, said) => {
    vi.useFakeTimers({ now: 1_000_000 });
    const alpha = { handle: 'alpha', presence: 'idle', idleSince: 700_000, stopped: 'Limit until 11pm', client: 'claude', machine: 'studio', runs: 1, createdAt: 1 };
    const { host } = await open(name, (url: string) => (url.includes('status') ? { now: 1_000_000, tags: true, peers: [alpha] } : []), () => undefined, '', args);
    for (const words of said) expect(host.textContent).toContain(words);
    expect(host.textContent).not.toContain('Idle');
    const dots = host.find((n) => /^(pd|dotp) /.test(n.className)).map((n) => n.className);
    expect(dots.length).toBeGreaterThan(0);
    expect(dots.filter((c) => !c.endsWith(' stopped'))).toEqual([]);
  });

  it('changes its word on an open review as soon as it stops', async () => {
    const review = { owner: 'ada', repo: 'harbor', number: 7, pr: 7, title: 't', branch: 'b', base: 'main', into: 'main', status: 'open', head: 'c'.repeat(40), auto: false,
      past: false, stop: null, gates: [], beneath: [], may: {}, url: null, commits: 0, waiting: 0, threads: [], memories: { list: [] }, findings: { list: [] },
      made: { list: [{ handle: 'ann', name: 'Ann' }] } };
    const { page, host } = await open('entire', (url: string) => ({ value: url.includes('entire/review?') ? review : { rows: [], failed: [] }, at: 1, asking: false }),
      () => undefined, '', ['review', 'ada', 'harbor', '7']);
    const { state } = await import(new URL('../dashboard/state.js', import.meta.url).href) as { state: State };
    const said = (more: object): string => {
      const ann = { handle: 'ann', presence: 'idle', ...more };
      Object.assign(state, { peers: [ann], peerMap: new Map([['ann', ann]]) });
      page.refresh();
      const who = host.find((n) => n.className === 'en-who')[0]!;
      return who.find((n) => n.className.startsWith('en-dot'))[0]!.className + who.textContent;
    };
    expect([said({}), said({ stopped: 'Limit' })]).toEqual([expect.stringMatching(/^en-dot idle .*Idle$/), expect.stringMatching(/^en-dot idle stopped .*Stopped$/)]);
  });
});

describe('the line under a thread on a group\u2019s and a session\u2019s page', () => {
  const thread = (threadId: number, name: string | null, last: string): unknown => ({ threadId, first: 'Which port?', name, messages: 1, lastAt: 1,
    participants: ['me', 'ann'], waitsFor: [], latest: { sender: 'ann', firstLine: last } });
  const answer = (url: string): unknown => {
    if (url.includes('api/status')) return { now: 0, peers: [{ handle: 'me', isOwner: true }, { handle: 'ann', presence: 'idle', createdAt: 1 }] };
    if (url.includes('api/groups')) return [{ name: 'api', members: ['ann'], createdAt: 5, week: 0, waiting: 0, threads: 2, decisions: 0 }];
    if (url.includes('api/inbox')) return { handle: 'ann', threads: [] };
    return url.includes('api/threads') ? [thread(7, null, 'Which port?'), thread(8, 'Ports', 'Which port?')] : {};
  };

  it.each([['group' as const, 'api'], ['session' as const, 'ann']])('names the people where the last message only says the title, on a %s page', async (page, at) => {
    vi.stubGlobal('ResizeObserver', class { observe(): void {} });
    const { host } = await open(page, answer, (s) => { Object.assign(s, { owner: 'me' }); }, '', [at]);
    await vi.waitFor(() => expect(host.find((n) => n.tag === 'small' && n.textContent.includes('ann'))).not.toEqual([]), { interval: 1 });
    expect(host.find((n) => n.attrs['data-k'] === 't7' || n.attrs['data-k'] === 't8').flatMap((n) => n.find((x) => x.tag === 'small').map((x) => x.textContent)))
      .toEqual(['ann, You', 'ann: Which port?']);
  });
});

describe('the Phone (ntfy) section in Settings', () => {
  interface Sent { url: string; body: Record<string, unknown> }
  const view = (more: object = {}): Record<string, unknown> => ({
    here: true, on: true, failures: [], server: 'https://ntfy.sh', hasToken: false, topics: { squad: { topic: 't-squad', on: true, headline: false } }, ...more,
  });
  async function phone(answer: unknown, reply: unknown = answer, groups = (): unknown => [{ name: 'squad' }]) {
    const now = (v: unknown): unknown => (typeof v === 'function' ? (v as () => unknown)() : v);
    const posted: Sent[] = [];
    const opened = await open('settings', ((url: string, method?: string) => {
      if (url.endsWith('api/settings')) return { handle: 'sam', display: '', role: '', version: '1' };
      if (url.endsWith('api/groups')) return groups();
      if (url.includes('api/ntfy')) return now(method === 'POST' ? reply : answer);
      return { now: 0, peers: [{ handle: 'sam', isOwner: true }], browsers: [], address: '', here: true };
    }), () => {
      vi.stubGlobal('navigator', { serviceWorker: { addEventListener: () => undefined } });
    });
    const real = fetch;
    vi.stubGlobal('fetch', (url: string, o?: { method?: string; body?: string }) => {
      if (o?.method === 'POST') posted.push({ url, body: JSON.parse(o.body as string) as Record<string, unknown> });
      return real(url, o);
    });
    const sec = opened.host.find((n) => n.attrs.id === 'set-phone-ntfy')[0]!;
    await vi.waitFor(() => expect(sec.textContent).toContain(' '));
    const k = (name: string): El => sec.find((n) => n.attrs['data-k'] === name || n.dataset.k === name)[0]!;
    const press = (name: string): void => { (k(name).listeners.click as (e?: unknown) => void)({ preventDefault: () => undefined }); };
    return { ...opened, sec, k, press, posted };
  }
  const switches = (sec: El): string[] => sec.find((n) => n.attrs.role === 'switch').map((n) => n.attrs['aria-label']!);

  it('is one switch and one line while off', async () => {
    const got = await phone(view({ on: false }));
    expect(switches(got.sec)).toEqual(['Phone notifications']);
    expect(got.sec.textContent).toContain('when a session waits for your answer');
    expect(got.sec.find((n) => n.tag === 'input' || n.tag === 'button')).toHaveLength(1);
    expect(got.asked.filter((u) => u.endsWith('api/groups'))).toEqual([]);
  });

  it.each([['another device', { here: false, on: true }], ['a remote home', { remote: true }]])('on %s only says where to set it', async (_n, answer) => {
    const got = await phone(answer);
    expect(got.sec.textContent).toContain('Set it on the computer that runs murmur.');
    expect(switches(got.sec)).toEqual([]);
  });

  it('has a row for each group and for threads without one, only a switch for one that is off, and says what leaves the machine', async () => {
    const got = await phone(view());
    expect(switches(got.sec)).toEqual(['Phone notifications', 'Phone notifications for @squad', 'Headline for @squad',
      'Phone notifications for Threads without a group']);
    const text = got.sec.textContent;
    for (const line of ['t-squad', 'first line and this computer\'s name then go to the ntfy server', 'whoever knows a topic\'s name can read it']) {
      expect(text).toContain(line);
    }
    expect(text).not.toContain('unencrypted');
  });

  it.each<[string, object, boolean]>([
    ['a token over http', { server: 'http://pi.lan', hasToken: true }, true],
    ['no token', { server: 'http://pi.lan' }, false],
    ['a token to localhost', { server: 'http://localhost:8080', hasToken: true }, false],
    ['a token over https', { server: 'https://pi.lan', hasToken: true }, false],
    ['a server that is no address', { server: 'x', hasToken: true }, false],
  ])('warns about %s: %#', async (_n, more, warns) => {
    expect((await phone(view(more))).sec.textContent.includes('unencrypted')).toBe(warns);
  });

  it('says a pause and a failure once, with until when', async () => {
    const failure = { group: 'squad', reason: 'the server answered 500', until: 60_000 };
    const got = await phone(view({ pausedUntil: Date.now() + 2 * 86_400_000, failures: [failure, failure, { ...failure, group: null }], old: true, reason: 'r' }));
    const notes = got.sec.find((n) => n.className === 'set-note').map((n) => n.textContent);
    expect(notes).toHaveLength(5);
    expect(notes.join(' ')).toMatch(/Paused until \d\d:\d\d on \w+ \d+: too many messages \(429\)\./);
    expect(notes.join(' ')).toContain('@squad: the server answered 500. Next try at');
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['the switch', 'ntfy', { on: false }],
    ['a group\'s switch', '@squad:on', { group: 'squad', on: false }],
    ['its headline switch', '@squad:headline', { group: 'squad', headline: true }],
    ['the switch for threads without a group', 'Threads without a group:on', { group: null, on: true }],
    ['removing the token', 'token-remove', { token: null }],
  ])('sends %s', async (_n, name, body) => {
    const got = await phone(view({ hasToken: true }), view({ on: false }));
    got.press(name);
    await vi.waitFor(() => expect(got.posted.map((p) => p.body)).toEqual([body]), { interval: 1 });
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['server', 'server', { server: 'new' }], ['token', 'token', { token: 'new' }], ['@squad:topic', '@squad:topic', { group: 'squad', topic: 'new' }],
  ])('saves a typed %s with Enter and with its button', async (_n, name, body) => {
    const got = await phone(view(), { ...view(), server: 'changed' });
    if (name.endsWith('topic')) got.press('change-' + name);
    const input = got.k(name);
    input.value = ' new ';
    (input.listeners.keydown as (e: unknown) => void)({ key: 'Enter', preventDefault: () => undefined });
    await vi.waitFor(() => expect(got.posted.map((p) => p.body)).toEqual([body]), { interval: 1 });
  });

  it('keeps what is typed in a field through a refresh and the save of another, and drops it once saved', async () => {
    let shown = view();
    const got = await phone(() => shown);
    const type = (name: string, value: string): void => {
      got.k(name).value = value;
      (got.k(name).listeners.input as () => void)();
    };
    type('server', 'http://pi.lan');
    type('token', 'tk_half');
    shown = view({ pausedUntil: Date.now() + 60_000 });
    got.page.refresh();
    await vi.waitFor(() => expect(got.sec.textContent).toContain('Paused until'), { interval: 1 });
    expect([got.k('server').value, got.k('token').value]).toEqual(['http://pi.lan', 'tk_half']);
    got.press('save-token');
    await vi.waitFor(() => expect(got.k('token').value).toBe(''), { interval: 1 });
    expect(got.k('server').value).toBe('http://pi.lan');
  });

  it.each(['Escape', 'Enter'])('leaves a topic\'s field with %s, back on its button', async (key) => {
    const got = await phone(view());
    got.press('change-@squad:topic');
    const input = got.k('@squad:topic');
    input.value = 'half';
    (input.listeners.input as () => void)();
    vi.spyOn(got.sec.find((n) => n.className === 'set-card')[0]!, 'contains').mockReturnValue(true);
    Object.assign(document, { activeElement: input });
    input.dataset.k = '@squad:topic';
    (input.listeners.keydown as (e: unknown) => void)({ key, preventDefault: () => undefined });
    await vi.waitFor(() => expect(got.k('@squad:topic')).toBeUndefined(), { interval: 1 });
    expect(El.focused).toBe(got.k('change-@squad:topic'));
    expect(got.posted).toHaveLength(key === 'Enter' ? 1 : 0);
    got.press('change-@squad:topic');
    expect(got.k('@squad:topic').value).toBe('t-squad');
  });

  it('shows the groups of the file while the broker is away', async () => {
    const got = await phone(view(), undefined, () => { throw new Error('the broker is away'); });
    expect(switches(got.sec)).toContain('Phone notifications for @squad');
  });

  it('keeps an empty field to itself, and sends nothing for another key', async () => {
    const got = await phone(view());
    got.press('save-token');
    const input = got.k('server');
    (input.listeners.keydown as (e: unknown) => void)({ key: 'a' });
    expect(got.posted).toEqual([]);
  });

  it.each([['went', { sent: true }, 'Test sent'], ['did not', { sent: false, reason: 'no such thing' }, 'Not sent: no such thing']])(
    'says when a test %s', async (_n, reply, said) => {
      const got = await phone(view(), reply);
      const toasts = new El('div');
      Object.assign(toasts, { querySelectorAll: () => [] });
      Object.assign((await import(new URL('../dashboard/dom.js', import.meta.url).href) as { el: object }).el, { signin: { hidden: true }, toasts });
      got.press('test-@squad:topic');
      await vi.waitFor(() => expect(toasts.textContent).toContain(said), { interval: 1 });
      expect(got.posted).toEqual([{ url: expect.stringContaining('api/ntfy/test'), body: { group: 'squad' } }]);
    });

  it.each([['a change', 'ntfy'], ['a test', 'test-@squad:topic']])('says why %s failed', async (_n, name) => {
    const got = await phone(view());
    const toasts = new El('div');
    Object.assign(toasts, { querySelectorAll: () => [] });
    Object.assign((await import(new URL('../dashboard/dom.js', import.meta.url).href) as { el: object }).el, { signin: { hidden: true }, toasts });
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 409, json: async () => ({ error: { message: 'restart the broker' } }) }));
    got.press(name);
    await vi.waitFor(() => expect(toasts.textContent).toContain('restart the broker'), { interval: 1 });
  });

  it('shows what it has when a later load fails, and says so when the first one does', async () => {
    const got = await phone(view());
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 500, json: async () => ({ error: { message: 'no luck' } }) }));
    got.page.refresh();
    await new Promise((done) => setImmediate(done));
    expect(got.sec.textContent).toContain('t-squad');
    const section = await import(new URL('../dashboard/ntfy-settings.js', import.meta.url).href) as { phoneSection: (kit: object) => { sec: El; refresh: () => Promise<void> } };
    const card = new El('div');
    const made = section.phoneSection({ row: (title: string, text: string) => title + ' ' + text, section: () => Object.assign(new El('section'), { kids: [card] }) });
    await made.refresh();
    expect(card.textContent).toBe('Not available no luck');
  });

  it('has the group rows as soon as it is switched on', async () => {
    const got = await phone(view({ on: false }), view());
    got.press('ntfy');
    await vi.waitFor(() => expect(switches(got.sec)).toContain('Phone notifications for @squad'), { interval: 1 });
  });
});

describe('the Assistant section in Settings', () => {
  const change = (more: object = {}): object => ({ id: 3, threadId: 4, at: 0, model: 'haiku', titleWas: null, title: 'Retry limit', groupWas: null, groupNow: null, undoneAt: null, label: 'Retry limit', ...more });
  const view = (more: object = {}): Record<string, unknown> => ({ here: true, on: false, provider: 'claude', model: 'haiku', address: null, limit: 50000, used: 1200, changes: [], ...more });
  /** `posts` answers a press by the end of its address. */
  async function assistant(seen: object, posts: Record<string, unknown> = {}) {
    const posted: Array<{ url: string; body: Record<string, unknown> }> = [];
    const opened = await open('settings', ((url: string, method?: string) => {
      if (url.endsWith('api/settings')) return { handle: 'sam', display: '', role: '', version: '1' };
      if (url.includes('api/ntfy')) return { remote: true };
      if (url.includes('api/assistant')) return method === 'POST' ? posts[url.slice(url.lastIndexOf('/') + 1)] ?? seen : seen;
      return { now: 0, peers: [{ handle: 'sam', isOwner: true }], browsers: [], address: '', here: true };
    }), () => { vi.stubGlobal('navigator', { serviceWorker: { addEventListener: () => undefined } }); });
    const real = fetch;
    vi.stubGlobal('fetch', (url: string, o?: { method?: string; body?: string }) => {
      if (o?.method === 'POST') posted.push({ url: url.slice(url.indexOf('api/')), body: JSON.parse(o.body as string) as Record<string, unknown> });
      return real(url, o);
    });
    // Signed out as far as a toast goes, so none is built.
    const { el } = await import(new URL('../dashboard/dom.js', import.meta.url).href) as { el: { signin?: object } };
    el.signin = { hidden: false };
    const sec = opened.host.find((n) => n.attrs.id === 'set-assistant')[0]!;
    await vi.waitFor(() => expect(sec.textContent).toContain(' '));
    const k = (name: string): El => sec.find((n) => n.attrs['data-k'] === name || n.dataset.k === name)[0]!;
    const press = (name: string): void => { (k(name).listeners.click as (e?: unknown) => void)({ preventDefault: () => undefined }); };
    return { sec, k, press, posted };
  }

  it.each([
    ['claude', 'haiku', 'Parts of your messages go to Anthropic.'],
    ['codex', 'gpt-5-mini', 'Parts of your messages go to OpenAI.'],
    ['hummin', 'glm/glm-4.6', 'the company behind the Hummin model: glm.'],
    ['hummin', 'llamacpp-studio-9980/qwen', 'Parts of your messages go to your own server, through Hummin.', true],
    ['local', 'qwen', 'Local: nothing leaves your network.', true],
  ])('says before it is on where %s with %s sends messages, and asks no model', async (provider, model, said, local = false) => {
    const got = await assistant(view({ provider, model, local }));
    expect(got.sec.textContent).toContain(said);
    expect(got.posted).toEqual([]);
    expect(got.sec.find((n) => n.attrs['data-k'] === 'save-address')).toHaveLength(provider === 'local' ? 1 : 0);
  });

  it.each([true, false])('has no daily limit for a local model, on this computer: %s', async (here) => {
    const none = 'None. A local model costs no tokens at a provider.';
    const local = await assistant(view({ here, local: true }));
    expect(local.sec.textContent).toContain('Daily limit ' + none);
    expect(local.sec.textContent).not.toContain('50,000');
    expect(local.k('limit')).toBeUndefined();
    const paid = await assistant(view({ here, local: false }));
    expect(paid.sec.textContent).toContain('1,200 of 50,000 tokens used today.');
    expect(paid.sec.textContent).not.toContain(none);
    expect(paid.k('limit') !== undefined).toBe(here);
  });

  it('keeps the limit of the model in use until another is saved', async () => {
    const got = await assistant(view({ provider: 'hummin', model: 'llamacpp-studio-9980/qwen', local: true }), { models: { models: ['haiku'] }, assistant: view({ local: false }) });
    got.press('provider:claude');
    await vi.waitFor(() => expect(got.k('model:haiku')).toBeDefined());
    expect(got.k('limit')).toBeUndefined();
    got.press('model:haiku');
    await vi.waitFor(() => expect(got.k('limit').value).toBe('50000'));
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['the switch', 'assistant', { on: true }],
  ])('saves %s', async (_, key, body) => {
    const got = await assistant(view(), { assistant: view(body) });
    got.press(key);
    await vi.waitFor(() => expect(got.posted).toEqual([{ url: 'api/assistant', body }]));
  });

  it('changes nothing on a press of another provider: it lists its models, and one of them saves both at once', async () => {
    const got = await assistant(view({ on: true }), { models: { models: ['gpt-5'] }, assistant: view({ on: true, provider: 'codex', model: 'gpt-5' }) });
    got.press('provider:codex');
    await vi.waitFor(() => expect(got.k('model:gpt-5')).toBeDefined());
    expect(got.sec.textContent).toContain('Until then haiku stays in use.');
    expect(got.sec.textContent).toContain('OpenAI');
    expect(got.posted).toEqual([{ url: 'api/assistant/models', body: { provider: 'codex' } }]);
    got.press('model:gpt-5');
    await vi.waitFor(() => expect(got.posted.at(-1)).toEqual({ url: 'api/assistant', body: { provider: 'codex', model: 'gpt-5' } }));
    await vi.waitFor(() => expect(got.sec.textContent).not.toContain('Not saved yet'));
  });

  it('asks for the address of a local server first, and goes back with nothing saved', async () => {
    const got = await assistant(view(), { models: { models: ['qwen'] } });
    got.press('provider:local');
    expect(got.k('browse')).toBeUndefined();
    const box = got.k('address');
    box.value = 'http://127.0.0.1:8080';
    (box.listeners.input as () => void)();
    got.press('save-address');
    await vi.waitFor(() => expect(got.k('model:qwen')).toBeDefined());
    got.press('keep');
    expect(got.sec.textContent).not.toContain('Not saved yet');
    expect(got.posted).toEqual([{ url: 'api/assistant/models', body: { provider: 'local', address: 'http://127.0.0.1:8080' } }]);
  });

  const type = (got: { k: (name: string) => El; press: (name: string) => void }, name: string, value: string): void => {
    const box = got.k(name);
    box.value = value;
    (box.listeners.input as () => void)();
    got.press('save-' + name);
  };

  it.each<[string, object, string, string | null]>([
    ['another provider', { hasKey: true }, '', null],
    ['a server without a key', { provider: 'local', address: 'http://pc.lan', hasKey: false }, 'Only for a server that asks for one.', ''],
    ['a key over http to another computer', { provider: 'local', address: 'http://pc.lan', hasKey: true }, 'The key travels unencrypted.', 'set'],
    ['a key to this computer', { provider: 'local', address: 'http://127.0.0.1:8080', hasKey: true }, 'Save it empty to remove it.', 'set'],
    ['a key over https', { provider: 'local', address: 'https://pc.lan', hasKey: true }, 'Save it empty to remove it.', 'set'],
  ])('has a field for the key of a local server: %s', async (_, more, said, placeholder) => {
    const got = await assistant(view(more));
    const box = got.k('key') as El | undefined;
    expect(box === undefined ? null : box.attrs.placeholder).toBe(placeholder);
    if (box !== undefined) expect([box.attrs.type, box.value]).toEqual(['password', '']);
    expect(got.sec.textContent).toContain(said);
    expect(got.sec.textContent.includes('unencrypted')).toBe(said.includes('unencrypted'));
  });

  it('saves a key, and removes it with an empty field', async () => {
    const local = { provider: 'local', address: 'http://pc.lan', local: true };
    const got = await assistant(view({ ...local, hasKey: false }), { assistant: view({ ...local, hasKey: true }) });
    type(got, 'key', 'typed');
    await vi.waitFor(() => expect(got.k('key').attrs.placeholder).toBe('set'));
    got.press('save-key');
    await vi.waitFor(() => expect(got.posted.map((p) => p.body)).toEqual([{ key: 'typed' }, { key: null }]));
  });

  it('sends a key typed for a server being chosen with its list and its model, and to no other address', async () => {
    const got = await assistant(view({ hasKey: false }), { models: { models: ['qwen'] }, assistant: view({ provider: 'local' }) });
    const listed = (n: number) => vi.waitFor(() => expect(got.posted).toHaveLength(n));
    got.press('provider:local');
    expect(got.k('key')).toBeUndefined();
    type(got, 'address', 'http://pc.lan');
    await listed(1);
    await vi.waitFor(() => expect(got.k('key')).toBeDefined());
    type(got, 'key', 'typed');
    await listed(2);
    await vi.waitFor(() => expect(got.k('key').attrs.placeholder).toBe('set'));
    type(got, 'address', 'http://nas.lan');
    await listed(3);
    await vi.waitFor(() => expect(got.k('key').attrs.placeholder).toBe(''));
    type(got, 'key', 'other');
    await listed(4);
    await vi.waitFor(() => expect(got.k('model:qwen')).toBeDefined());
    got.press('model:qwen');
    await listed(5);
    expect(got.posted.map((p) => p.body)).toEqual([
      { provider: 'local', address: 'http://pc.lan' }, { provider: 'local', address: 'http://pc.lan', key: 'typed' },
      { provider: 'local', address: 'http://nas.lan' }, { provider: 'local', address: 'http://nas.lan', key: 'other' },
      { provider: 'local', model: 'qwen', address: 'http://nas.lan', key: 'other' }]);
  });

  it('drops a list that comes after the address or the key it was asked with has changed', async () => {
    const lists: Array<(list: unknown) => void> = [];
    const got = await assistant(view({ hasKey: false }), { get models() { return new Promise((done) => { lists.push(done); }); } });
    const asked = (n: number) => vi.waitFor(() => expect(lists).toHaveLength(n));
    got.press('provider:local');
    type(got, 'address', 'http://pc.lan');
    await asked(1);
    type(got, 'address', 'http://nas.lan');
    await asked(2);
    type(got, 'key', 'typed');
    await asked(3);
    lists[2]!({ models: ['of-nas'] });
    await vi.waitFor(() => expect(got.k('model:of-nas')).toBeDefined());
    lists[0]!({ models: ['of-pc'] });
    lists[1]!({ reason: 'the server asks for a key' });
    await new Promise((done) => setImmediate(done));
    expect(got.k('model:of-nas')).toBeDefined();
    expect(got.k('model:of-pc')).toBeUndefined();
    expect(got.sec.textContent).not.toContain('asks for a key');
  });

  it.each([[true, 'Key Set'], [false, 'Key None']])('says on another device only whether there is a key: %s', async (hasKey, said) => {
    const got = await assistant(view({ here: false, provider: 'local', local: true, hasKey }));
    expect(got.sec.textContent).toContain(said);
  });

  it('shows the newest five changes, and the rest with their count on a press', async () => {
    const changes = [1, 2, 3, 4, 5, 6, 7].map((id) => change({ id, title: 'Change ' + String(id) }));
    const got = await assistant(view({ changes }));
    expect(got.sec.textContent).not.toContain('Change 6');
    expect(got.k('all').textContent).toBe('Show all 7');
    got.press('all');
    expect(got.sec.textContent).toContain('Change 7');
  });

  it('asks for the models on a press, and takes the one pressed', async () => {
    const got = await assistant(view(), { models: { models: ['haiku', 'sonnet'] }, assistant: view({ model: 'sonnet' }) });
    got.press('browse');
    await vi.waitFor(() => expect(got.k('model:sonnet')).toBeDefined());
    got.press('model:sonnet');
    await vi.waitFor(() => expect(got.posted.map((p) => p.body)).toEqual([{ provider: 'claude' }, { model: 'sonnet' }]));
  });

  it.each<[string, object, string]>([
    ['names what it would do, markup as text', { ok: true, tokens: 2100, ms: 1800, threads: [{ threadId: 4, title: '<b>Limits</b>', team: 'api', theme: '' }] }, '<b>Limits</b>'],
    ['says why it could not', { ok: false, reason: 'the daily limit is used up' }, 'It did not work: the daily limit is used up.'],
  ])('Try it %s', async (_, answer, said) => {
    const got = await assistant(view(), { try: answer });
    got.press('try');
    await vi.waitFor(() => expect(got.sec.textContent).toContain(said));
    expect(got.sec.find((n) => n.tag === 'b')).toEqual([]);
  });

  it('shows the last error, the pause, and what it changed with its Undo', async () => {
    const got = await assistant(view({ pausedUntil: 60000, error: { at: 0, provider: 'claude', model: 'haiku', message: 'overloaded' }, changes: [change(), change({ id: 2, title: 'Older', undoneAt: 5 })] }), { undo: { undone: true } });
    for (const said of ['overloaded', 'Paused until', 'Retry limit', 'Older', 'Undone']) expect(got.sec.textContent).toContain(said);
    got.press('undo:3');
    await vi.waitFor(() => expect(got.posted).toEqual([{ url: 'api/assistant/undo', body: { change: 3 } }]));
  });

  it('is read only on another device, and Undo still works there', async () => {
    const got = await assistant(view({ here: false, on: true, changes: [change()] }), { undo: { undone: false } });
    expect(got.sec.textContent).toContain('Change these on the computer that runs murmur.');
    expect(got.sec.find((n) => n.attrs.role === 'switch' || n.tag === 'input')).toEqual([]);
    got.press('undo:3');
    await vi.waitFor(() => expect(got.posted).toHaveLength(1));
  });

  it('of a home with its broker elsewhere only says where to set it', async () => {
    const got = await assistant({ remote: true });
    expect(got.sec.textContent).toContain('Set it on the computer that runs murmur.');
    expect(got.sec.find((n) => n.tag === 'button')).toEqual([]);
  });
});

describe('the Commits and search section in Settings', () => {
  const view = (more: object = {}): object => ({ here: true, commits: true, brain: true, online: false, known: 4, ...more });
  async function work(answer: unknown, reply: unknown = answer) {
    const posted: unknown[] = [];
    const opened = await open('settings', ((url: string, method?: string) => {
      if (url.endsWith('api/settings')) return { handle: 'sam', display: '', role: '', version: '1' };
      if (url.includes('api/ntfy') || url.includes('api/assistant')) return { remote: true };
      if (url.includes('api/work')) return method === 'POST' ? reply : answer;
      return { now: 0, peers: [{ handle: 'sam', isOwner: true }], browsers: [], address: '', here: true };
    }), () => { vi.stubGlobal('navigator', { serviceWorker: { addEventListener: () => undefined } }); });
    const real = fetch;
    vi.stubGlobal('fetch', (url: string, o?: { method?: string; body?: string }) => {
      if (o?.method === 'POST') posted.push(JSON.parse(o.body as string));
      return real(url, o);
    });
    const sec = opened.host.find((n) => n.attrs.id === 'set-commits-and-search')[0]!;
    await vi.waitFor(() => expect(sec.textContent).toContain(' '));
    return { sec, posted, switches: () => sec.find((n) => n.attrs.role === 'switch') };
  }

  it('has three switches that say what they read, how many commits are known and the last problem', async () => {
    const got = await work(view({ reason: 'a checkpoint cannot be read' }), view({ online: true }));
    expect(got.switches()).toHaveLength(3);
    for (const said of ['The words of the search go to Entire.', '4 commits known.', 'Last problem: a checkpoint cannot be read.']) expect(got.sec.textContent).toContain(said);
    (got.switches()[2]!.listeners.click as () => void)();
    await vi.waitFor(() => expect(got.posted).toEqual([{ online: true }]));
  });

  it.each<[string, object, string]>([
    ['another device', view({ here: false, old: true, known: undefined }), 'Change these on the computer that runs murmur.'],
    ['a home with its broker elsewhere', { remote: true }, 'Set it on the computer that runs murmur.'],
  ])('has no switch on %s', async (_, answer, said) => {
    const got = await work(answer);
    expect(got.sec.textContent).toContain(said);
    expect(got.switches()).toEqual([]);
  });
});


describe('the Entire section in Settings', () => {
  const own = (more: object = {}): object => ({ enabled: true, everywhere: false, empty: false, upload: 'automatic', remote: 'github:acme/theirs', recorder: 'project', ...more });
  const repo = (more: object = {}): object => ({ shared: '/w/api/.git', name: 'api', dir: '/w/api', place: 'private', remote: 'github:acme/points', since: 0, own: own(), ...more });
  const view = (more: object = {}): object => ({ here: true, mode: 'off', limitMb: 100, repos: [], folders: [], others: [], words: [], long: [], notBack: [], ...more });
  const found = (shared: string, name: string, more: object = {}): object => ({ shared, name, dir: '/w/' + name, own: own({ enabled: false }), picked: false, asIs: false, place: 'here', whole: false, ...more });
  const look = (more: object = {}): object => ({ version: '0.14.1', recentEnough: true, records: false,
    folders: [{ folder: '/w', names: ['api', 'web'], repos: ['a', 'w'], picked: false }],
    repos: [found('a', 'api'), found('w', 'web', { asIs: true, place: 'as-is' }), found('o', 'ops', { picked: true, place: 'private', remote: 'github:acme/points' })], ...more });
  const no = (message: string): object => ({ status: 409, message });

  type Reply = object | (() => unknown);
  async function entire(shown: object, replies: Record<string, Reply> = {}, agree = true) {
    const posted: Array<{ url: string; body: unknown }> = [];
    const toasts: unknown[][] = [];
    const agreed: unknown[] = [];
    vi.resetModules();
    vi.doMock('../dashboard/windows.js', async (actual) => ({ ...(await actual<object>()),
      toast: (...said: unknown[]) => toasts.push(said), confirmDialog: async (o: unknown) => { agreed.push(o); return agree; } }));
    const layer = new El('div');
    const body = Object.assign(new El('div'), { className: 'win-body' });
    layer.append(new El('h2'), Object.assign(new El('button'), { className: 'icon-btn' }), body);
    const opened = await open('settings', ((url: string) => {
      if (url.endsWith('api/settings')) return { handle: 'sam', display: '', role: '', version: '1' };
      if (/api\/(ntfy|assistant|work)/.test(url)) return { remote: true };
      if (url.includes('api/entire')) return typeof shown === 'function' ? (shown as () => object)() : shown;
      return { now: 0, peers: [{ handle: 'sam', isOwner: true }], browsers: [], address: '', here: true };
    }), () => {
      vi.stubGlobal('navigator', { serviceWorker: { addEventListener: () => undefined } });
      Object.assign(document, { getElementById: () => layer });
    });
    const real = fetch;
    vi.stubGlobal('fetch', async (url: string, o?: { method?: string; body?: string; signal?: AbortSignal }) => {
      if (o?.method !== 'POST') return real(url, o);
      const path = url.slice(url.indexOf('api/') + 4);
      posted.push({ url: path, body: JSON.parse(o.body as string) });
      const reply = replies[path] ?? {};
      const got = await (typeof reply === 'function' ? (reply as (signal?: AbortSignal) => unknown)(o.signal as never) : reply) as { status?: number; message?: string };
      return { ok: !got.status, status: got.status ?? 200, json: () => Promise.resolve(got.status ? { error: { code: 'busy', message: got.message } } : got) };
    });
    const sec = opened.host.find((n) => n.attrs.id === 'set-entire')[0]!;
    await vi.waitFor(() => expect(sec.textContent).toMatch(/Record with Entire|Not available/));
    const buttons = (where: El): El[] => where.find((n) => n.tag === 'button');
    const click = (where: El, text: string): void => { buttons(where).find((n) => n.textContent === text)!.listeners.click!(); };
    const says = (text: string) => vi.waitFor(() => expect(layer.textContent).toContain(text), { interval: 1 });
    const tick = (text: string, on = true): void => {
      const label = body.find((n) => n.tag === 'label' && n.textContent.trim().startsWith(text))[0]!;
      const box = label.children[0] as El & { checked: boolean };
      box.checked = on;
      box.listeners.change!();
    };
    const type = (input: El, value: string): void => { input.value = value; input.listeners.input!(); };
    const close = (): void => { (layer as unknown as { onclick: (e: object) => void }).onclick({ target: { closest: () => true } }); };
    return { sec, layer, body, posted, toasts, agreed, click, says, tick, type, close, buttons, page: opened.page };
  }
  async function form(shown: object, replies: Record<string, Reply> = {}) {
    const got = await entire(shown, { 'entire/look': look(), ...replies });
    got.click(got.sec, buttons(shown));
    await got.says('Which ones?');
    return got;
  }
  const buttons = (shown: object): string => ((shown as { mode: string }).mode === 'off' ? 'Set up' : 'Change');

  it.each<[string, string, string]>([
    ['off', 'Nothing is recorded or uploaded by murmur.', "Recorded by Entire's own hooks"],
    ['compare', 'murmur only notes what it would record. It records and uploads nothing itself; each repository says what Entire does there on its own.', "Recorded by Entire's own hooks"],
    ['record', 'murmur records the picked repositories with Entire. It uploads only what is clean, and only to the places you picked.', 'Its checkpoints go to github:acme/points.'],
  ])('says what the mode %s does, and offers to turn off what is on', async (mode, said, place) => {
    const got = await entire(view({ mode, repos: [repo()] }));
    for (const text of [said, place]) expect(got.sec.textContent).toContain(text);
    expect(got.buttons(got.sec).map((n) => n.textContent).filter(Boolean)).toEqual(mode === 'off' ? ['Set up'] : ['Change', 'Turn off']);
  });

  it.each<[string, object, string]>([
    ['uploads by itself', {}, "Recorded by Entire's own hooks, uploaded automatically to github:acme/theirs."],
    ['uploads with the code', { remote: null }, 'uploaded automatically to origin, with the code.'],
    ['waits with the upload', { upload: 'manual' }, "Recorded by Entire's own hooks, uploaded only when you do it."],
    ['uploads nothing', { upload: 'off' }, "Recorded by Entire's own hooks, not uploaded."],
    ['has no hook', { recorder: null }, 'Entire is on there, but no hook of Claude Code records it.'],
    ['is off', { enabled: false }, 'Entire is off there and records nothing.'],
    ['is on for all repositories', { enabled: false, everywhere: true }, 'Entire is on for all repositories, so it can record this one too.'],
  ])('says for a repository murmur does not record that Entire %s', async (_, more, said) => {
    for (const shown of [{ mode: 'compare' }, { mode: 'record', place: 'as-is' }]) {
      const { sec } = await entire(view({ mode: shown.mode, repos: [repo({ own: own(more), ...(shown.place && { place: shown.place }) })] }));
      expect(sec.textContent).toContain(said);
    }
  });

  it('shows where else the sessions run, with what Entire does there', async () => {
    const said = 'Not picked, so murmur leaves these alone:';
    const { sec } = await entire(view({ mode: 'compare', repos: [repo()], others: [{ name: 'vault', dir: '/v', own: own({ enabled: false }) }] }));
    expect(sec.textContent).toContain(said);
    expect(sec.textContent).toMatch(/vault\s*Entire is off there and records nothing\./);
    expect((await entire(view({ mode: 'compare', repos: [repo()] }))).sec.textContent).not.toContain(said);
  });

  it('gives a picked repository without a commit no row of its own, except where murmur set it up', async () => {
    const said = 'without a commit on this computer, so there is nothing to record: store.';
    const store = (more: object = {}): object => repo({ name: 'store', own: own({ empty: true }), ...more });
    expect((await entire(view({ mode: 'compare', repos: [repo(), store()] }))).sec.textContent).toContain(said);
    expect((await entire(view({ mode: 'record', repos: [store({ place: 'as-is' })] }))).sec.textContent).toContain(said);
    const { sec } = await entire(view({ mode: 'record', repos: [store()] }));
    expect(sec.textContent).not.toContain(said);
    expect(sec.textContent).toContain('Its checkpoints go to github:acme/points.');
  });

  it('gives each repository its place, last upload, what is held with its command, and what did not arrive', async () => {
    const last = (more: object): object => ({ at: 0, waiting: 2, held: 0, kinds: [], uploaded: 0, changed: 0, failed: 0, ...more });
    const got = await entire(view({ mode: 'record', folders: ['/w'], words: ['falcon'], long: [{ session: 's1', mb: 120 }], notBack: ['/w/api/x'], repos: [
      repo({ place: 'here', lost: { event: 'stop', at: 0, why: 'Entire ended with 1' } }),
      repo({ name: 'web', place: 'code', last: last({ held: 2, kinds: ['a private key', 'a token of GitLab, npm or similar'], uploaded: 1 }) }),
      repo({ name: 'ops', place: 'as-is', last: last({ held: 1, why: 'the place is not known to be private (public)' }) }),
      repo({ name: 'docs', last: last({}) })] }));
    for (const said of ['stay on this computer', 'go to origin, with the code', 'Set up by somebody else, murmur changes nothing there', '1 uploaded.', 'Size limit: a session over 100 MB is not passed on any more.',
      '2 checkpoints held back: a private key; a token of GitLab, npm or similar.', '1 checkpoint held back: the place is not known to be private (public).', 'murmur entire held',
      'nothing sent.', 'did not reach Entire: stop', 'Entire ended with 1', 'Folders: /w.', 'Your words: falcon.', 'Session s1 is over the size limit of 100 MB (120 MB)',
      'Not put back: /w/api/x']) expect(got.sec.textContent).toContain(said);
    expect(got.sec.find((n) => n.attrs['aria-label'] === 'Copy command for web')).toHaveLength(1);
  });

  it.each<[string, object, string]>([
    ['only what went out', { uploaded: 1, changed: 2, held: 2, kinds: ['a web token'] }, '1 uploaded, 2 changed.'],
    ['a reason the line about what is held gives', { held: 1, why: 'the place is not private' }, 'nothing sent.'],
    ['a reason beside what is held', { held: 1, kinds: ['a web token'], why: 'the time was over' }, 'nothing sent. Reason: the time was over.'],
    ['a reason with nothing held', { why: 'it could not be read' }, 'nothing sent. Reason: it could not be read.'],
    ['what failed', { failed: 2 }, 'nothing sent. 2 failed.'],
  ])('says each thing once in the last upload: %s', async (_, more, said) => {
    const last = { at: Date.now(), waiting: 2, held: 0, kinds: [], uploaded: 0, changed: 0, failed: 0, ...more };
    const got = await entire(view({ mode: 'record', repos: [repo({ last })] }));
    expect(got.sec.find((n) => n.className === 'set-d set-more')[0]!.textContent).toBe('Last upload just now: ' + said);
  });

  it('lists a folder and a repository by name, with the rest on lines of its own', async () => {
    const got = await form(view(), {});
    const lines = got.body.find((n) => n.className === 'en-pick').slice(0, 2)
      .map((n) => (n.children[1] as El).children.map((line) => [line.className, line.textContent]));
    expect(lines).toEqual([
      [['set-l', 'the folder /w'], ['set-d', 'api, web'], ['set-d', 'The whole conversation goes into each of these repositories.']],
      [['set-l', 'api'], ['set-d', '/w/api'], ['set-d', 'Entire is off there and records nothing.']],
    ]);
  });

  it('labels who a repository is set up for, like the place above it', async () => {
    const got = await form(view(), {});
    got.click(got.body, 'Record');
    expect(got.body.find((n) => n.className === 'label').map((n) => n.textContent))
      .toEqual(expect.arrayContaining(['Where do its checkpoints go?', 'Who is it set up for?']));
  });

  it('keeps the refusal with the buttons at the foot, and shows what will be written from its top', async () => {
    const got = await form(view(), { 'entire/plan': { writes: ['x'] } });
    const foot = got.body.find((n) => n.className === 'win-foot')[0]!;
    expect(foot.find((n) => n.attrs.role === 'alert')).toHaveLength(1);
    const scroller = Object.assign(got.body, { scrollTop: 300 });
    got.click(got.body, 'Continue');
    await got.says('This will be written:');
    expect(scroller.scrollTop).toBe(0);
  });

  it.each<[string, object, string]>([
    ['on another device', view({ here: false, words: 2 }), '2 words of yours. Shown on the computer that runs murmur. Change these on the computer that runs murmur.'],
    ['when the setup file is damaged', view({ damaged: true, words: null }), 'The setup file is damaged; fix or delete entire.json in the murmur home. Your words in Entire\'s settings cannot be read.'],
  ])('has no button %s', async (_, shown, said) => {
    const got = await entire(shown);
    expect(got.sec.find((n) => n.className === 'set-note').map((n) => n.textContent).join(' ')).toBe(said);
    expect(got.buttons(got.sec)).toEqual([]);
  });

  it('turns off after asking, and keeps the lines to take out in a window', async () => {
    const got = await entire(view({ mode: 'record' }), { 'entire/off': { view: view(), problems: [{ name: 'api', why: 'changed since murmur set it up', lines: ['entire hooks git post-commit'] }] } });
    got.click(got.sec, 'Turn off');
    await got.says('entire hooks git post-commit');
    expect(got.agreed).toMatchObject([{ text: 'murmur takes back what it wrote. Checkpoints already made stay.' }]);
    expect(got.sec.textContent).toContain('Nothing is recorded or uploaded by murmur.');
  });

  it.each<[string, Reply, string]>([
    ['off', { view: view(), problems: [] }, 'Entire is off'],
    ['a refusal', no('murmur is still changing the setup'), 'murmur is still changing the setup'],
  ])('says in a notice how turning off went: %s', async (_, reply, said) => {
    const got = await entire(view({ mode: 'compare' }), { 'entire/off': reply });
    got.click(got.sec, 'Turn off');
    await vi.waitFor(() => expect(got.toasts[0]?.[0]).toBe(said), { interval: 1 });
  });

  it('asks, lists what will be written and only then goes on', async () => {
    const got = await form(view(), { 'entire/plan': { writes: ['api: .entire/settings.local.json'] },
      'entire': { view: view({ mode: 'record', repos: [repo()] }), problems: [] } });
    expect(got.body.find((n) => n.tag === 'textarea')).toHaveLength(1);
    const boxes = got.body.find((n) => n.attrs.type === 'checkbox');
    expect(boxes.map((n) => n.dataset.tip)).toEqual(['Covers sessions started in this folder', ...Array<string>(3).fill('Pick this repository')]);
    got.click(got.body, 'Record');
    got.tick('the folder /w');
    const inputs = got.body.find((n) => n.tag === 'input' && n.attrs.type === 'text');
    got.click(got.body, 'A repository that is not public');
    got.type(inputs[0]!, ' github:acme/api ');
    got.click(got.body, 'For the whole project');
    got.type(got.body.find((n) => n.tag === 'textarea')[0]!, 'falcon\n\n heron ');
    got.click(got.body, 'Continue');
    await got.says('This will be written:');
    for (const said of ['.entire/settings.local.json', 'api: checkpoints go to github:acme/api', 'A checkpoint holds the whole conversation, file contents included.']) expect(got.body.textContent).toContain(said);
    expect(got.body.textContent).not.toContain('web: checkpoints');
    expect(got.posted.map((p) => p.url)).toEqual(['entire/look', 'entire/plan']);
    got.click(got.body, 'Go on');
    await vi.waitFor(() => expect(got.toasts).toEqual([['record is on for 1 repository']]), { interval: 1 });
    expect(got.layer.classes.has('open')).toBe(false);
    expect(got.posted[2]!.body).toEqual({ ...(got.posted[1]!.body as object), seen: ['api: .entire/settings.local.json'] });
    expect(got.posted[1]!.body).toEqual({ mode: 'record', folders: ['/w'], words: ['falcon', 'heron'], repos: [
      { shared: 'a', place: 'private', whole: true, remote: 'github:acme/api' }, { shared: 'w', place: 'as-is' },
      { shared: 'o', place: 'private', whole: false, remote: 'github:acme/points' }] });
  });

  it('says what the picked mode does, and that a folder takes the whole conversation only where murmur records', async () => {
    const got = await form(view());
    const whole = got.body.find((n) => n.textContent === 'The whole conversation goes into each of these repositories.')[0]! as El & { hidden: boolean };
    expect([got.body.textContent.includes('It records and uploads nothing.'), whole.hidden]).toEqual([true, true]);
    got.click(got.body, 'Record');
    expect([got.body.textContent.includes('murmur records what you tick, except where a hook of Entire does it already'), whole.hidden]).toEqual([true, false]);
  });

  it('asks for no tick where a project has its own hooks, unless it was picked', async () => {
    const hooks = (shared: string, name: string, more: object = {}): object => found(shared, name, { asIs: true, place: 'as-is', own: own(), ...more });
    const labels = (got: Awaited<ReturnType<typeof form>>): string[] => got.body.find((n) => n.className === 'en-pick' && !(n as El & { hidden?: boolean }).hidden)
      .map((n) => (n.children[1] as El).children[0]!.textContent);
    const shown = async (...repos: object[]): Promise<Awaited<ReturnType<typeof form>>> =>
      form(view({ mode: 'compare' }), { 'entire/look': look({ folders: [], repos }), 'entire/plan': { writes: [] } });
    let got = await shown(hooks('g', 'guard'), found('o', 'ops'), hooks('p', 'picked', { picked: true }));
    expect(got.body.textContent).toContain('guard needs no tick: its own hooks record it.');
    expect(got.body.textContent).toContain('Ticked is what you picked before.');
    expect(labels(got)).toEqual(['ops', 'picked']);
    got.click(got.body, 'All repositories');
    got.click(got.body, 'Continue');
    await got.says('Nothing outside murmur\'s own folder.');
    expect(got.posted[1]!.body).toMatchObject({ repos: [{ shared: 'o' }, { shared: 'p' }] });
    got = await shown(found('n', 'new', { own: own({ enabled: false, empty: true }) }));
    expect(got.body.textContent).toContain('No commit there yet, so there is nothing to record.');
    got = await shown(hooks('g', 'guard'), hooks('h', 'hall'), hooks('i', 'inn'));
    expect(got.body.textContent).toContain('guard and 2 more need no tick: their own hooks record them.');
    expect(got.body.textContent).toContain('hall: Recorded by Entire\'s own hooks, uploaded automatically to github:acme/theirs.');
    expect(labels(got)).toEqual([]);
    expect(got.body.textContent).not.toContain('No repository was found');
  });

  it('takes the repositories of a folder out with it, and lists them again unticked', async () => {
    const got = await form(view({ mode: 'compare', folders: ['/w'] }), { 'entire/look': look({
      folders: [{ folder: '/w', names: ['api'], repos: ['a'], picked: true }], repos: [found('a', 'api', { picked: true }), found('o', 'ops', { picked: true })] }), 'entire/plan': { writes: [] } });
    const row = got.body.find((n) => n.className === 'en-pick')[1] as El & { hidden: boolean };
    expect(row.hidden).toBe(true);
    got.tick('the folder /w', false);
    expect([row.hidden, (row.children[0] as El & { checked: boolean }).checked]).toEqual([false, false]);
    got.click(got.body, 'Continue');
    await got.says('Nothing outside murmur\'s own folder.');
    expect(got.posted[1]!.body).toEqual({ mode: 'compare', folders: [], repos: [{ shared: 'o' }] });
  });

  it('starts with the mode that is on, also where something else records', async () => {
    const got = await form(view({ mode: 'record' }), { 'entire/look': look({ records: true }), 'entire/plan': { writes: ['x'] } });
    got.click(got.body, 'Continue');
    await got.says('ops: checkpoints go to github:acme/points');
    expect(got.posted[1]!.body).toMatchObject({ mode: 'record' });
  });

  it('says so where no repository was found', async () => {
    const got = await form(view(), { 'entire/look': look({ folders: [], repos: [] }) });
    expect(got.body.textContent).toContain('No repository was found');
    expect(got.buttons(got.body).map((n) => n.textContent)).not.toContain('All repositories');
  });

  it('starts with compare from off, keeps the words unsaid and takes every repository without a folder', async () => {
    const got = await form(view({ words: 1 }), { 'entire/look': look({ records: true, version: '0.13.3', recentEnough: false,
      folders: [{ folder: '/w', names: ['api', 'web'], repos: ['a', 'w'], picked: true }] }), 'entire/plan': { writes: [] } });
    for (const said of ['To leave it that way, press Cancel.', 'Entire: 0.13.3 (older than 0.14.1)', 'You have 1 word now.']) expect(got.body.textContent).toContain(said);
    got.tick('the folder /w');
    got.click(got.body, 'All repositories');
    expect(got.body.textContent).toContain('Left out: the folder /w. A session started above a repository is only covered through its folder.');
    got.tick('web', false);
    got.click(got.body, 'Continue');
    await got.says('Nothing outside murmur\'s own folder.');
    expect(got.posted[1]!.body).toEqual({ mode: 'compare', folders: [], repos: [{ shared: 'a' }, { shared: 'o' }] });
  });

  it('keeps all that was typed after a refusal and after Back, and says when the words go', async () => {
    let refuse = true;
    const got = await form(view({ mode: 'record', words: null }), { 'entire/plan': () => (refuse ? no('a word needs at least 3 characters') : { writes: ['x'] }),
      'entire': no('murmur is still changing the setup') });
    const words = got.body.find((n) => n.tag === 'textarea')[0]!;
    got.type(words, 'ab');
    got.type(words, '');
    expect(got.body.textContent).toContain('All your words will be taken out.');
    got.type(words, 'ab');
    got.click(got.body, 'Continue');
    await got.says('a word needs at least 3 characters');
    refuse = false;
    got.click(got.body, 'Continue');
    await got.says('This will be written:');
    got.click(got.body, 'Back');
    expect(got.body.find((n) => n.tag === 'textarea')[0]).toBe(words);
    got.click(got.body, 'Continue');
    await got.says('This will be written:');
    got.click(got.body, 'Go on');
    await got.says('murmur is still changing the setup');
    expect(words.value).toBe('ab');
  });

  it('keeps a problem in the window with its lines', async () => {
    const got = await form(view(), { 'entire/plan': { writes: ['x'] }, 'entire': { view: view({ mode: 'compare' }), problems: [{ name: 'api', why: 'it failed' }] } });
    got.click(got.body, 'Continue');
    await got.says('This will be written:');
    got.click(got.body, 'Go on');
    await got.says('api: it failed');
    expect(got.layer.classes.has('open')).toBe(true);
    expect(got.toasts).toEqual([]);
  });

  it('says so where the server cannot answer, and keeps what it showed before', async () => {
    let gone = true;
    const got = await entire((() => { if (gone) throw new Error('gone'); return view(); }) as unknown as object);
    expect(got.sec.textContent).toContain('Not available');
    gone = false;
    got.page.refresh();
    await vi.waitFor(() => expect(got.sec.textContent).toContain('Record with Entire'), { interval: 1 });
    gone = true;
    got.page.refresh();
    await new Promise((r) => setImmediate(r));
    expect(got.sec.textContent).toContain('Record with Entire');
  });

  it('says why it could not look', async () => {
    const got = await entire(view(), { 'entire/look': no('the broker is away') });
    got.click(got.sec, 'Set up');
    await got.says('the broker is away');
  });

  it.each<[string, unknown]>([['answers', look()], ['fails', no('late')]])('stops looking when it is closed, also when the request then %s', async (_, late) => {
    let signal: AbortSignal | undefined;
    let done = (_v: unknown): void => undefined;
    const got = await entire(view(), { 'entire/look': ((s: AbortSignal) => { signal = s; return new Promise((r) => { done = r; }); }) as () => unknown });
    got.click(got.sec, 'Set up');
    await got.says('Looking for repositories...');
    got.close();
    expect(signal!.aborted).toBe(true);
    done(late);
    await new Promise((r) => setImmediate(r));
    expect(got.body.textContent).toBe('Looking for repositories...');
  });

  it.each<[string, unknown, unknown[]]>([
    ['it worked', { view: view({ mode: 'compare' }), problems: [] }, ['compare is on for 0 repositories']],
    ['one did not', { view: view({ mode: 'compare' }), problems: [{ name: 'api', why: 'it failed' }] }, ['Entire: api: it failed', 'err', expect.objectContaining({ label: 'Show' })]],
    ['it was refused', no('murmur is still changing the setup'), ['Could not set up Entire: murmur is still changing the setup', 'err']],
  ])('goes on when closed while it works, and a notice says how it ended: %s', async (_, reply, notice) => {
    let done = (_v: unknown): void => undefined;
    const got = await form(view(), { 'entire/plan': { writes: ['x'] }, 'entire': () => new Promise((r) => { done = r; }) });
    got.click(got.body, 'Continue');
    await got.says('This will be written:');
    got.click(got.body, 'Go on');
    await got.says('Setting up...');
    got.close();
    done(reply);
    await vi.waitFor(() => expect(got.toasts).toEqual([notice]), { interval: 1 });
    const action = got.toasts[0]![2] as { run: () => void } | undefined;
    if (action) {
      action.run();
      expect(got.layer.textContent).toContain('api: it failed');
    }
  });

  it('writes nothing when turning off is not agreed to', async () => {
    const got = await entire(view({ mode: 'compare', words: 0 }), {}, false);
    got.click(got.sec, 'Turn off');
    await new Promise((r) => setImmediate(r));
    expect(got.posted).toEqual([]);
    expect(got.sec.find((n) => n.className === 'set-note')).toEqual([]);
  });

  it('paints a changed answer only, with the focus kept', async () => {
    let now = view();
    const got = await entire((() => now) as unknown as object);
    const card = got.sec.lastChild as El;
    const first = card.children[0];
    got.page.refresh();
    await new Promise((r) => setImmediate(r));
    expect(card.children[0]).toBe(first);
    card.contains = () => true;
    Object.assign(document, { activeElement: { dataset: { k: 'entire-setup' } } });
    now = view({ mode: 'compare' });
    got.page.refresh();
    await vi.waitFor(() => expect(El.focused?.attrs['data-k']).toBe('entire-setup'), { interval: 1 });
  });

  it('takes a repository on this computer without a name, and with no folder names none left out', async () => {
    const got = await form(view(), { 'entire/look': look({ folders: [], version: null }), 'entire/plan': { writes: ['x'] } });
    expect(got.body.textContent).toContain('Entire: not found');
    got.click(got.body, 'Record');
    got.click(got.body, 'All repositories');
    got.click(got.body, 'Continue');
    await got.says('This will be written:');
    expect((got.posted[1]!.body as { repos: object[] }).repos[0]).toEqual({ shared: 'a', place: 'here', whole: false });
    expect(got.body.textContent).not.toContain('Left out');
  });

  it.each<[string, unknown, unknown[]]>([['refused', no('not now'), [['not now', 'err']]], ['answered', { writes: ['x'] }, []]])(
    'shows nothing more of a plan %s after closing but the notice', async (_, late, notices) => {
    let done = (_v: unknown): void => undefined;
    const got = await form(view(), { 'entire/plan': () => new Promise((r) => { done = r; }) });
    got.click(got.body, 'Continue');
    got.close();
    done(late);
    await new Promise((r) => setImmediate(r));
    expect(got.toasts).toEqual(notices);
    expect(got.body.textContent).not.toContain('This will be written');
  });
});

describe('the Entire page asks', () => {
  it('when it opens, on Refresh and when told there is more, never because time passed', async () => {
    let asking = false;
    const got = await open('entire', () => ({ value: { rows: [], failed: [] }, at: 1, asking }));
    const list = (): string[] => got.asked.filter((u) => u.includes('api/entire'));
    const later = async (act: () => unknown): Promise<string[]> => {
      const before = list().length;
      await act();
      await new Promise((r) => setImmediate(r));
      return list().slice(before);
    };
    const { redraw } = await import(new URL('../dashboard/state.js', import.meta.url).href) as { redraw: (part: string, value: string) => void };
    expect(list()).toEqual(['/api/entire/reviews']);
    expect(await later(() => got.page.refresh())).toEqual([]);
    expect(await later(() => got.host.find((n) => n.tag === 'button' && n.textContent === 'Refresh')[0]!.listeners.click!())).toEqual(['/api/entire/reviews?again=1']);
    expect(await later(() => redraw('entire', 'review/ada/harbor/7'))).toEqual([]);
    asking = true;
    expect(await later(() => redraw('entire', 'reviews'))).toEqual(['/api/entire/reviews']);
    // Its event may have been missed: an answer still awaited is read again.
    expect(await later(() => got.page.refresh())).toEqual(['/api/entire/reviews']);
  });
});

describe('a shut group of reviews', () => {
  it('is looked at when it is opened, not for a search, and not once it is shut again', async () => {
    let approval: boolean | null = null;
    let asking = false;
    const rows = (): object[] => [{ owner: 'ada', repo: 'harbor', number: 7, pr: 107, title: 'Show the tides', group: 'quiet', approval, conflict: 'clean', sessions: [], at: 1 }];
    const got = await open('entire', () => ({ value: { rows: rows(), failed: [] }, at: 1, asking }));
    const asked = async (act: () => unknown): Promise<string[]> => {
      const before = got.asked.length;
      await act();
      await new Promise((r) => setImmediate(r));
      return got.asked.slice(before).filter((u) => u.includes('api/entire'));
    };
    const top = (): string => got.host.find((n) => n.attrs['aria-label'] === 'Needs you')[0]!.textContent;
    const search = got.host.find((n) => n.tag === 'input')[0]!;
    const type = (words: string) => (): void => { Object.assign(search, { value: words }); search.listeners.input!(); };
    expect(top()).toBe('Nothing is in progress Not looked at yet: 1 in the closed groups. Open a group to look.');
    expect(await asked(type('tides'))).toEqual([]);
    expect(by(got.host, 'g:quiet')!.attrs['aria-expanded']).toBe('true');
    expect(await asked(() => press(got.host, 'g:quiet'))).toEqual([]);
    expect(await asked(type(''))).toEqual([]);
    asking = true;
    // Before the server has answered it does not say that it could not look.
    const opened = asked(() => press(got.host, 'g:quiet'));
    expect(top()).toBe('Still looking at 1 of 1.');
    expect(by(got.host, 'g:quiet')!.textContent).toContain('still looking');
    expect(await opened).toEqual(['/api/entire/reviews?groups=quiet']);
    [asking, approval] = [false, false];
    expect(await asked(() => got.page.refresh())).toEqual(['/api/entire/reviews?groups=quiet']);
    expect(top()).toBe('Nothing needs you');
    expect(await asked(() => press(got.host, 'g:quiet'))).toEqual([]);
    expect(await asked(() => got.host.find((n) => n.tag === 'button' && n.textContent === 'Refresh')[0]!.listeners.click!())).toEqual(['/api/entire/reviews?again=1']);
  });

  it('is still being looked at when an older question is answered', async () => {
    const rows = [{ owner: 'ada', repo: 'harbor', number: 7, pr: 107, title: 'Show the tides', group: 'quiet', approval: null, conflict: 'clean', sessions: [], at: 1 }];
    const got = await open('entire', (url: string) => (url.includes('groups=') ? new Promise(() => {}) : { value: { rows, failed: [] }, at: 1, asking: false }));
    got.host.find((n) => n.tag === 'button' && n.textContent === 'Refresh')[0]!.listeners.click!();
    press(got.host, 'g:quiet');
    await new Promise((r) => setImmediate(r));
    expect(got.host.find((n) => n.attrs['aria-label'] === 'Needs you')[0]!.textContent).toBe('Still looking at 1 of 1.');
  });
});

describe('a review that could not be asked for', () => {
  it('says so in its own place and asks again when told', async () => {
    const got = await open('entire', (url: string) => {
      if (url.includes('api/entire/review?')) throw new Error('no such review');
      return { value: { rows: [], failed: [] }, at: 1, asking: false };
    }, () => undefined, '', ['review', 'ada', 'harbor', '0']);
    const again = got.host.find((n) => n.tag === 'button' && n.textContent.includes('Try again'));
    expect(again).toHaveLength(1);
    expect(got.host.textContent).not.toContain('Not asked yet');
    const before = got.asked.filter((u) => u.includes('entire/review?')).length;
    again[0]!.listeners.click!();
    await new Promise((r) => setImmediate(r));
    expect(got.asked.filter((u) => u.includes('entire/review?')).length).toBe(before + 1);
  });
});

describe('a memory on the Entire page', () => {
  const ID = 'fact:' + 'a'.repeat(32);
  const memory = (text: string): object => ({ id: ID, repo: 'ada/harbor', text, kind: 'gotcha', status: 'active', here: true, online: true });
  const later = (): Promise<unknown> => new Promise((r) => setImmediate(r));

  /** The page with one memory found and opened. `now` is what the next read of it and of the search answers, `act` what a press gets. */
  async function openedRow(): Promise<{ host: El; now: { at: number; text: string; act: () => unknown }; refresh: () => Promise<void>; off: () => boolean[] }> {
    const now = { at: 1000, text: 'Tides first', act: (): unknown => ({ ok: true, at: 1500 }) };
    const got = await open('entire', (url: string) => {
      if (url.includes('entire/act')) return now.act();
      if (url.includes('entire/reviews')) return { value: { rows: [], failed: [] }, at: 1, asking: false };
      if (url.includes('entire/memories')) return { value: { rows: [memory(now.text)], counts: {}, failed: [], kinds: [], asked: { here: 1, online: 1 } }, at: now.at, asking: false };
      return { value: { memory: memory(now.text), unsure: [], newer: [], older: [] }, at: now.at, asking: false };
    }, () => undefined, '?q=a', ['memories']);
    const { el } = await import(new URL('../dashboard/dom.js', import.meta.url).href) as { el: object };
    Object.assign(el, { live: new El('div') });
    const rows = (): El[] => got.host.find((n) => n.className === 'en-mem');
    document.querySelectorAll = ((sel: string) => (sel === '.en-mem' ? rows() : [])) as unknown as Document['querySelectorAll'];
    await later();
    press(got.host, 'm:ada/harbor/' + ID);
    await later();
    return {
      host: got.host, now,
      refresh: async () => { got.host.find((n) => n.tag === 'button' && n.textContent === 'Refresh')[0]!.listeners.click!(); await later(); },
      off: () => got.host.find((n) => n.tag === 'button' && ['Keep', 'Replace', 'Retract'].includes(n.textContent)).map((n) => n.disabled),
    };
  }

  it.each<[string, () => unknown, number]>([
    ['murmur answered', () => ({ ok: true, at: 1500 }), 1500],
    ['murmur gave no answer', () => { throw new Error('gone'); }, 1100],
  ])('keeps its buttons off until it was read after the decision: %s', async (_n, answer, decided) => {
    const page = await openedRow();
    let end = (): void => undefined;
    page.now.act = () => new Promise((done) => { end = () => done(undefined); }).then(answer);
    press(page.host, 'keep:ada/harbor/' + ID);
    // Read while the decision is still on its way.
    page.now.at = 1100;
    await page.refresh();
    end();
    await later();
    await later();
    expect(page.off()).toEqual([true, true, true]);
    page.now.at = decided + 100;
    await page.refresh();
    expect(page.off()).toEqual([false, false, false]);
  });

  it('is not replaced by an older answer that arrives late, in the list or in the opened row', async () => {
    const page = await openedRow();
    Object.assign(page.now, { at: 900, text: 'What it said before' });
    await page.refresh();
    // Closed, the row says what the search found.
    for (const shut of [false, true]) {
      if (shut) press(page.host, 'm:ada/harbor/' + ID);
      expect(page.host.textContent).toContain('Tides first');
      expect(page.host.textContent).not.toContain('What it said before');
    }
  });
});

describe('the Entire place', () => {
  it('is offered to keys and search only while the rail has its entry', async () => {
    await open('entire', { value: null, at: null, asking: false });
    const { PLACES } = await import(new URL('../dashboard/jump.js', import.meta.url).href) as { PLACES: Array<{ label: string; here?: () => boolean }> };
    const entire = PLACES.find((p) => p.label === 'Entire')!;
    expect(entire.here!()).toBe(false);
    document.querySelector = () => new El('a') as unknown as Element;
    expect(entire.here!()).toBe(true);
  });
});

/** The nodes of the confirm window, which the page stub has none of. `body` is what the window was given to show. */
async function confirmWindow(): Promise<{ confirmLayer: El; confirmOk: El; confirmCancel: El; agree: () => unknown; body: El | null }> {
  const { el } = await import(new URL('../dashboard/dom.js', import.meta.url).href) as { el: Record<string, El> };
  const nodes = { confirmLayer: new El('div'), confirmTitle: new El('h2'), confirmText: new El('p'), confirmOk: new El('button'), confirmCancel: new El('button') };
  const win = { ...nodes, body: null as El | null, agree: () => (nodes.confirmOk as unknown as { onclick: () => unknown }).onclick() };
  Object.assign(nodes.confirmText, { after: (body: El) => { win.body = body; } });
  Object.assign(el, nodes);
  return win;
}

describe('a window with its own content', () => {
  type Shown = { ok: El; press: () => unknown; answer: () => boolean | null; type: (v: string) => void };
  const shown = async (o: object, before: (ok: El, fire: (type: string, e: object) => void) => void = () => undefined): Promise<Shown> => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const got = await open('entire', { value: null, at: null, asking: false });
    const nodes = await confirmWindow();
    before(nodes.confirmOk, got.fire);
    const windows = await import(new URL('../dashboard/windows.js', import.meta.url).href) as { confirmDialog: (o: object) => Promise<boolean> };
    let answer: boolean | null = null;
    void windows.confirmDialog(o).then((v) => { answer = v; });
    return { ok: nodes.confirmOk, press: nodes.agree, answer: () => answer, type: (v) => { field.value = v; field.listeners.input!(); } };
  };
  const field = Object.assign(new El('textarea'), { focus: () => undefined });
  const body = (required: boolean): object => Object.assign(new El('div'), { querySelector: () => (required ? field : null), remove: () => undefined });

  it('takes no press in its first 400 ms, and is red only when it says so', async () => {
    const win = await shown({ title: 't', body: body(false), confirmLabel: 'Merge' });
    await win.press();
    await vi.advanceTimersByTimeAsync(399);
    await win.press();
    expect(win.answer()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await win.press();
    await vi.advanceTimersByTimeAsync(0);
    expect([win.answer(), win.ok.classes.has('btn-danger'), win.ok.classes.has('btn-primary')]).toEqual([true, false, true]);
  });

  it('keeps its button off until the required field is filled', async () => {
    field.value = '';
    const win = await shown({ title: 't', body: body(true), danger: true });
    expect([win.ok.disabled, win.ok.classes.has('btn-danger')]).toEqual([true, true]);
    win.type('  ');
    expect(win.ok.disabled).toBe(true);
    win.type('the port');
    expect(win.ok.disabled).toBe(false);
  });

  it('leaves a window without content as it was: red, and at once', async () => {
    const win = await shown({ title: 't', text: 'gone for good' });
    await win.press();
    await vi.advanceTimersByTimeAsync(0);
    expect([win.answer(), win.ok.classes.has('btn-danger')]).toEqual([true, true]);
  });

  it.each<[string, number, number, string]>([
    ['moves up when its button would lie under the finger', 150, 320, '0 -36px'],
    ['stays where the finger is elsewhere', 10, 10, ''],
  ])('%s', async (_, clientX, clientY, translate) => {
    const dialog = { style: { translate: '' }, getBoundingClientRect: () => ({ top: 200 }) };
    await shown({ title: 't', body: body(false) }, (ok, fire) => {
      Object.assign(ok, { closest: () => dialog, getBoundingClientRect: () => ({ left: 100, right: 200, top: 300, bottom: 340 }) });
      fire('pointerdown', { clientX, clientY, target: { closest: () => null } });
    });
    expect(dialog.style.translate).toBe(translate);
  });
});

describe('a press on a review', () => {
  const HEAD = 'c'.repeat(40);
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  /** The page with one review open. What Entire shows and what a press is answered with are in the test's hands. */
  async function pressing(may: object = {}) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const now = { at: 1000, asking: false, head: HEAD, may, act: (): unknown => ({ ok: true, at: 1500 }) };
    const review = (): object => ({ value: { owner: 'ada', repo: 'harbor', number: 7, pr: 7, title: 't', branch: 'b', base: 'main', into: 'main', status: 'open',
      head: now.head, auto: false, past: false, stop: null, gates: [], beneath: [], may: now.may, url: null, commits: 0, waiting: 0, threads: [],
      memories: { list: [] }, made: { list: [] },
      findings: { list: [{ id: 'f1', review: 'r1', text: 'x', status: 'resolved' }, { id: 'f2', review: 'r1', text: 'y', status: 'open' }] } }, at: now.at, asking: now.asking });
    const got = await open('entire', (url: string) => {
      if (url.includes('entire/act')) return now.act();
      return url.includes('entire/review?') ? review() : { value: { rows: [], failed: [] }, at: 1, asking: false };
    }, () => undefined, '', ['review', 'ada', 'harbor', '7']);
    const sent: Array<{ do: string; finding?: string; seen: { head: string } }> = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, o?: { body?: string }) => {
      if (o?.body) sent.push(JSON.parse(o.body) as never);
      return real(url, o as never);
    });
    const win = await confirmWindow();
    const { redraw } = await import(new URL('../dashboard/state.js', import.meta.url).href) as { redraw: (part: string, value: string) => void };
    const button = (label: string): El => got.host.find((n) => n.tag === 'button' && n.textContent === label)[0]!;
    return { ...got, now, sent, win, button,
      press: async (label: string): Promise<void> => { button(label)?.listeners.click!(); await settle(); },
      told: async (): Promise<void> => { redraw('entire', 'review/ada/harbor/7'); await settle(); },
      agree: async (): Promise<void> => { await vi.advanceTimersByTimeAsync(400); void win.agree(); await settle(); } };
  }

  it('sends one request with what was on screen', async () => {
    const p = await pressing();
    const reopen = p.button('Reopen');
    reopen.listeners.click!();
    reopen.listeners.click!();
    await settle();
    expect(p.sent).toEqual([{ do: 'reopen', owner: 'ada', repo: 'harbor', number: 7, review: 'r1', finding: 'f1', text: '',
      seen: { head: HEAD, base: 'main', into: 'main', beneath: [] } }]);
    expect(p.host.textContent).toContain('Reopened.');
    expect(p.button('Reopen').disabled).toBe(true);
  });

  it.each<[string, (end: { ok: (v: object) => void; lost: (e: Error) => void }) => void]>([
    ['is answered', (end) => end.ok({ ok: true, at: 2500 })],
    ['gets no answer', (end) => end.lost(new Error('gone'))],
  ])('that %s stays off until an answer newer than that is there', async (_, finish) => {
    const p = await pressing();
    const end = {} as Parameters<typeof finish>[0];
    p.now.act = () => new Promise((ok, lost) => Object.assign(end, { ok, lost }));
    await p.press('Reopen');
    const off: boolean[] = [];
    const look = (): number => off.push(p.button('Reopen').disabled);
    // Newer than the press, while the request is still out.
    p.now.at = 2000;
    await p.told();
    look();
    // Older than the decision itself.
    finish(end);
    await settle();
    look();
    [p.now.at, p.now.asking] = [3000, true];
    await p.told();
    look();
    p.now.asking = false;
    await p.told();
    look();
    expect(off).toEqual([true, true, true, false]);
  });

  it('is not undone by an older answer that arrives late', async () => {
    const p = await pressing({ approve: true });
    [p.now.at, p.now.may] = [2000, {}];
    await p.told();
    [p.now.at, p.now.may] = [1500, { approve: true }];
    await p.told();
    expect(p.button('Approve')).toBeUndefined();
  });

  it('opens one window, and sends what was on screen when the button was pressed', async () => {
    const p = await pressing({ approve: true });
    await p.press('Approve');
    [p.now.at, p.now.head] = [2000, 'd'.repeat(40)];
    await p.told();
    await p.press('Approve');
    await p.agree();
    expect(p.sent.map((s) => s.seen.head)).toEqual([HEAD]);
  });

  it('leaves no window over the list after Back, and sends nothing', async () => {
    const p = await pressing({ approve: true });
    await p.press('Approve');
    expect(p.win.confirmLayer.classes.has('open')).toBe(true);
    location.pathname = '/entire';
    p.fire('popstate');
    await settle();
    expect([p.win.confirmLayer.classes.has('open'), p.sent]).toEqual([false, []]);
  });

  it('keeps what was typed for Request changes until it is sent', async () => {
    const p = await pressing({ request: true });
    const field = (): El => p.win.body!.querySelector('textarea')!;
    await p.press('Request changes');
    field().value = 'the port';
    field().listeners.input!();
    (p.win.confirmCancel as unknown as { onclick: () => void }).onclick();
    await settle();
    await p.press('Request changes');
    expect(field().value).toBe('the port');
    p.now.at = 2000;
    await p.agree();
    await p.press('Request changes');
    expect([p.sent.length, field().value]).toEqual([1, '']);
  });

  it('moves the focus to the result, and after Answer to the field, where a second tap sends nothing', async () => {
    const p = await pressing();
    Object.assign(document, { body: {}, querySelector: (s: string) => p.host.querySelector(s) });
    Object.assign(document, { activeElement: document.body });
    await p.press('Answer');
    expect(El.focused!.attrs['data-k']).toBe('why:f2');
    await vi.advanceTimersByTimeAsync(399);
    await p.press('Resolve');
    expect(p.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await p.press('Resolve');
    expect([p.sent.map((s) => s.finding), El.focused!.className]).toEqual([['f2'], 'en-said']);
  });
});
