import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

// What the Usage and Health pages say for the data they get: the page's own scripts, on a document that only keeps text.
class El {
  kids: Array<El | string> = [];
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style = { setProperty: () => undefined, removeProperty: () => undefined };
  classes = new Set<string>();
  classList = { add: (c: string) => this.classes.add(c), remove: (c: string) => this.classes.delete(c),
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
  get lastChild(): El | string | undefined { return this.kids.at(-1); }
  get children(): El[] { return this.kids.filter((k): k is El => k instanceof El); }
  querySelector(tag: string): El | null { return this.find((n) => n !== this && (n.tag === tag || '.' + n.className === tag))[0] ?? null; }
  static focused: El | null = null;
  focus(): void { El.focused = this; }
  find(want: (n: El) => boolean): El[] { return (want(this) ? [this] : []).concat(this.kids.flatMap((k) => (k instanceof El ? k.find(want) : []))); }
}

interface Page { open: (host: El, args: string[]) => unknown; refresh: () => void }
interface State { health: unknown; healthError: unknown; peers: unknown[]; peerMap: Map<string, unknown> }

/** A fresh copy of the page's script, and the element it was opened in. `answer` is what a request gets, or says it by address. */
async function open(name: 'usage' | 'health' | 'settings' | 'group', answer: unknown, set: (state: State) => void = () => undefined,
  search = '', args: string[] = []): Promise<{ page: Page; host: El; asked: string[]; address: () => string; key: (key: string) => void }> {
  vi.resetModules();
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // a refresh the page still waits for must not outlive its test
  const asked: string[] = [];
  let address = '/' + name + search;
  const got = (url: string, method?: string): unknown => (typeof answer === 'function' ? (answer as (u: string, m?: string) => unknown)(url, method) : answer);
  let page: Page | undefined;
  const onKey: Array<(e: object) => void> = [];
  const doc = { title: '', documentElement: { dataset: {} }, activeElement: null, hidden: false, createElement: (tag: string) => new El(tag),
    createElementNS: (_ns: string, tag: string) => new El(tag), createTextNode: (text: string) => text, querySelector: () => null,
    addEventListener: (type: string, fn: (e: object) => void) => { if (type === 'keydown') onKey.push(fn); } };
  const stored = { getItem: () => null, setItem: () => undefined };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined }), addEventListener: () => undefined });
  vi.stubGlobal('location', { href: 'http://localhost/' + name, pathname: '/' + name, search, hash: '' });
  vi.stubGlobal('history', { state: null, replaceState: (_s: unknown, _t: string, to: string) => { address = to; } });
  vi.stubGlobal('localStorage', stored);
  vi.stubGlobal('sessionStorage', stored);
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('fetch', async (url: string, o?: { method?: string }) => { asked.push(url); const v = await got(url, o?.method); return { ok: true, status: 200, json: () => Promise.resolve(v) }; });
  vi.doMock('../dashboard/frame.js', () => ({ start: (it: Page) => { page = it; } }));
  const load = (file: string): Promise<unknown> => import(new URL('../dashboard/' + file, import.meta.url).href);
  const { state } = await load('state.js') as { state: State };
  Object.assign((await load('dom.js') as { el: object }).el, { title: new El('h1') });
  set(state);
  await load('pages/' + name + '.js');
  const host = new El('main');
  await (page as Page).open(host, args);
  return { page: page as Page, host, asked, address: () => address, key: (key) => { for (const fn of onKey) fn({ key, defaultPrevented: false }); } };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('../dashboard/frame.js');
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

describe('the tooltip', () => {
  const load = (file: string): Promise<Record<string, unknown>> => import(new URL('../dashboard/' + file, import.meta.url).href);

  it('shows after a page has redrawn its whole area', async () => {
    const { host } = await open('usage', usage('2026-12-16', '2026-12-17'));
    const on: Record<string, (e: object) => void> = {};
    (document as unknown as { addEventListener: (type: string, fn: (e: object) => void) => void }).addEventListener = (type, fn) => { on[type] = fn; };
    vi.stubGlobal('innerWidth', 1000);
    ((await load('dom.js')).el as { main?: El }).main = host;
    (await load('windows.js') as { wireTips: () => void }).wireTips();
    host.replaceChildren(new El('div'));
    const button = { dataset: { tip: 'Zoom in' }, closest: () => button, matches: () => true, setAttribute: () => undefined,
      removeAttribute: () => undefined, getBoundingClientRect: () => ({ left: 0, top: 100, width: 20, bottom: 120 }) };
    on.focusin!({ target: button });
    expect(host.find((n) => n.attrs.id === 'tip').map((n) => [n.textContent, n.hidden])).toEqual([['Zoom in', false]]);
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
    ['several readers', { ...busy, tools: 0 }, 'The same messages would have taken 7 calls of SendMessage. murmur took 3.'],
    ['only other things happened', { ...QUIET, messages: 1, copies: 1, waited: 1, longestMs: 7_200_000 },
      'SendMessage could have carried these messages, but not what is listed here.'],
    ['nothing of it happened', { ...QUIET, messages: 1, copies: 1 }, 'Nothing in this time that SendMessage could not have done.'],
    ['nobody wrote', { ...QUIET, messages: 0, copies: 0 }, 'No messages between sessions in this time.'],
  ])('heads the panel when %s', async (_n, versus, said) => {
    expect(text(await page({ versus }), 'vs-lead')).toBe(said);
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
    const col = new El('div');
    Object.assign(el, { view: { querySelector: (s: string) => (s === '#tv-col' ? col : null) } });
    cards.renderCards();
    message.body += '\nmore';
    hit(by(col, 'copy-message m7')!);
    hit(col.find((n) => n.attrs.title === 'Copy token expiry')[0]!);
    expect(copied).toEqual(['**Look**\n> `x`\nmore', 'token expiry']);
    expect(col.find((n) => n.attrs.title === 'Copy m3')).toEqual([]);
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
    ['=HYPERLINK("x")', '\'=HYPERLINK("x")'], ['+1', "'+1"], ['-x', "'-x"], ['@x', "'@x"], ['"a', '\'"a'], ['\t=1', "' =1"], ['opus', 'opus'], [-5, '-5'],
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
