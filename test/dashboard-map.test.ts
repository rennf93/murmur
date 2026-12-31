import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser } from './fixtures/dom.js';

const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;

interface Point { id: string; r: number; weight: number; x?: number; y?: number; held?: boolean }
interface Line { a: Point; b: Point; length: number; pull: number; kind?: string }
interface Layout {
  settle: (points: Point[], lines: Line[], wide: number) => void;
  run: (points: Point[], lines: Line[], heat: number, wide: number, steps: number) => number;
  fit: (points: Point[], width: number, height: number, pad?: number) => { k: number; x: number; y: number };
  stepsAFrame: (n: number) => number;
}
interface Graph {
  chosenFrom: (at: string) => object | null;
  lineWidth: (count: number) => number;
  buildGraph: (data: object, opts: object) => { points: Array<Point & { kind: string }>; lines: Line[] };
  around: (lines: Line[], id: string) => Set<string>;
  talksWith: (data: object, handle: string) => Array<{ handle: string; count: number }>;
  namedAround: (points: object[], near: Set<string>) => Set<string>;
}
interface Names { tipOf: (p: object) => string; lineTip: (l: object) => string; placeNames: (items: object[], points: object[], width?: number) => Map<string, { x: number; y: number; anchor: string }> }

let layout: Layout;
let graph: Graph;
let draw: Names;

beforeAll(async () => {
  vi.resetModules();
  fakeBrowser();
  layout = await load<Layout>('map-layout.js');
  graph = await load<Graph>('map-graph.js');
  draw = await load<Names>('map-draw.js');
  vi.unstubAllGlobals();
});

/** 40 points, each tied to one of the first 5. */
function picture(): { points: Point[]; lines: Line[] } {
  const points = Array.from({ length: 40 }, (_, i) => ({ id: 'p' + String(i), r: 10 + (i % 3) * 6, weight: 1 + (i % 3) }));
  return { points, lines: points.slice(5).map((b, i) => ({ a: points[i % 5]!, b, length: 90, pull: 0.1 })) };
}
const done = (wide = 1.5): Point[] => {
  const { points, lines } = picture();
  layout.settle(points, lines, wide);
  return points;
};

describe('dashboard map layout', () => {
  it('draws the same data the same way', () => {
    expect(done()).toEqual(done());
  });

  it('lets no point lie on another', () => {
    const points = done();
    const on = points.flatMap((p, i) => points.slice(i + 1).filter((o) => Math.hypot(o.x! - p.x!, o.y! - p.y!) < p.r + o.r).map((o) => p.id + ' ' + o.id));
    expect(on).toEqual([]);
  });

  it.each([[1060, 700], [360, 400], [2000, 500]])('keeps the finished picture in a box of %i by %i', (width, height) => {
    const points = done(width / height);
    const cam = layout.fit(points, width, height);
    const out = points.filter((p) => {
      const r = p.r * Math.min(1, cam.k);
      return Math.abs((p.x! - cam.x) * cam.k) + r > width / 2 || Math.abs((p.y! - cam.y) * cam.k) + r > height / 2;
    });
    expect([cam.k <= 3, out]).toEqual([true, []]);
  });

  it('fits nothing as it is', () => {
    expect(layout.fit([], 100, 100)).toEqual({ k: 1, x: 0, y: 0 });
  });

  it('keeps a held point where it is', () => {
    const { points, lines } = picture();
    Object.assign(points[0]!, { x: 500, y: 500, held: true });
    layout.settle(points, lines, 1.5);
    expect([points[0]!.x, points[0]!.y]).toEqual([500, 500]);
  });

  it('throws two points put on one spot not far', () => {
    const points = [{ id: 'a', r: 4, weight: 0.4, x: 0, y: 0, vx: 0, vy: 0 }, { id: 'b', r: 4, weight: 0.4, x: 0, y: 0, vx: 0, vy: 0 }];
    layout.run(points, [], 1, 1, 1);
    expect(Math.abs(points[0]!.x - points[1]!.x)).toBeLessThan(100);
  });

  it('looks at no more than 1.2 million pairs a frame with 300 points, and is still within 20 frames', () => {
    const steps = layout.stepsAFrame(300);
    expect(steps * (300 * 299) / 2).toBeLessThanOrEqual(1_200_000);
    let frames = 0;
    for (let heat = 1; heat; frames += 1) heat = layout.run([], [], heat, 1, steps);
    expect(frames).toBeLessThanOrEqual(20);
  });
});

const data = {
  sessions: [{ handle: 'a', sent: 9, threads: 2 }, { handle: 'b', sent: 1, threads: 1 }],
  pairs: [{ a: 'a', b: 'b', count: 10, threads: 2, at: 1 }, { a: 'c', b: 'a', count: 3, threads: 1, at: 1 }],
};
const thread = { threadId: 4, title: 'Release', participants: ['a', 'b'], group: 'team' };
const groups = [{ name: 'team', members: ['a', 'x'] }, { name: 'empty', members: ['x'] }];

/** Sessions that all hang together, then more pairs that favour the busy ones, the same every time. */
function shape(sessions: number, pairs: number): { points: Point[]; lines: Line[] } {
  let seed = 7;
  const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const points = Array.from({ length: sessions }, (_, i) => {
    const share = Math.sqrt(1 / (1 + i));
    return { id: 's' + String(i), r: 10 + 14 * share, weight: 1 + share };
  });
  const seen = new Set<string>();
  const lines: Line[] = [];
  const tie = (a: number, b: number): void => {
    if (a >= b || seen.has(a + ' ' + b)) return;
    seen.add(a + ' ' + b);
    lines.push({ a: points[a]!, b: points[b]!, length: 90, pull: 0.15 });
  };
  for (let i = 1; i < sessions; i++) tie(Math.floor(next() * next() * i), i);
  while (lines.length < pairs) tie(Math.floor(next() * next() * sessions), Math.floor(next() * sessions));
  return { points, lines };
}

describe('dashboard map layout of real shapes', () => {
  it.each([[13, 31, 1.4], [13, 31, 0.8], [15, 42, 1.4], [15, 42, 0.8], [53, 103, 1.4], [53, 103, 0.8]])(
    'gives %i sessions with %i pairs about the shape of a box %f wide', (sessions, pairs, wide) => {
      const { points, lines } = shape(sessions, pairs);
      layout.settle(points, lines, wide);
      const span = (at: (p: Point) => number): number => Math.max(...points.map((p) => at(p) + p.r))
        - Math.min(...points.map((p) => at(p) - p.r));
      const ratio = span((p) => p.x!) / span((p) => p.y!) / wide;
      expect(ratio).toBeGreaterThan(0.75);
      expect(ratio).toBeLessThan(1.25);
    });
});

describe('dashboard map graph', () => {
  it('names the eight newest threads around what is chosen, and everyone else', () => {
    const points = [{ id: 'a', kind: 'session' },
      ...Array.from({ length: 10 }, (_, i) => ({ id: 't' + String(i), kind: 'thread', at: i }))];
    const named = graph.namedAround(points, new Set(points.map((p) => p.id)));
    expect([...named]).toEqual(['a', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9']);
  });

  it('says what a session did where the pointer rests', () => {
    const built = graph.buildGraph(data, { groups, showGroups: false, threads: [], chosen: null, during: ' in the last day' });
    expect(draw.tipOf(built.points[0]!)).toBe('a, 9 messages, 2 threads in the last day');
  });

  it.each([
    ['a group', { id: '@team', kind: 'group', members: 3, threads: 1 }, '@team, 3 members, 1 thread'],
    ['a thread', { id: 't7', kind: 'thread', title: 'The plan', messages: 4, during: ' in the last week' }, 'The plan, 4 messages in the last week'],
  ])('says more of %s than its label does', (_n, point, said) => {
    expect(draw.tipOf(point)).toBe(said);
  });

  const [ann, ben, team, plan] = [{ id: 'ann', kind: 'session' }, { id: 'ben', kind: 'session' }, { id: '@team', kind: 'group' },
    { id: 't7', kind: 'thread', title: 'The plan' }];
  it.each([
    ['two that talked', { a: ann, b: ben, kind: 'talk', count: 1, during: ' so far' }, 'ann and ben: 1 message so far'],
    ['a member', { a: team, b: ann, kind: 'member' }, 'ann, member of @team'],
    ['someone in a thread', { a: plan, b: ann, kind: 'in' }, 'ann, in the thread: The plan'],
    ['a thread and its group', { a: plan, b: team, kind: 'in' }, 'A thread of @team: The plan'],
  ])('says what a line means between %s', (_n, line, said) => {
    expect(draw.lineTip(line)).toBe(said);
  });

  it.each([
    ['', null],
    ['@team', { id: '@team', kind: 'group', name: 'team' }],
    ['t12', { id: 't12', kind: 'thread', thread: 12 }],
    ['t-rex', { id: 't-rex', kind: 'session', name: 't-rex' }],
    [':direct', { id: ':direct', kind: 'direct' }],
    [':none', { id: ':none', kind: 'none' }],
  ])('reads the address %j', (at, expected) => {
    expect(graph.chosenFrom(at)).toEqual(expected);
  });

  it.each([[1, 1.2], [10, 2.5], [1200, 4.5]])('draws %i messages %f wide', (count, width) => {
    expect(graph.lineWidth(count)).toBe(width);
  });

  it.each([
    [{ showGroups: true, threads: [], chosen: null }, ['a', 'b', 'c', '@team'], 3],
    [{ showGroups: false, threads: [], chosen: null }, ['a', 'b', 'c'], 2],
    [{ showGroups: false, threads: [], chosen: { id: '@empty', kind: 'group' } }, ['a', 'b', 'c', '@empty'], 2],
    [{ showGroups: true, threads: [thread, thread], chosen: { id: 'z', kind: 'session' } }, ['a', 'b', 'c', 'z', '@team', 't4'], 6],
  ])('shows for %j the points %j', (opts, ids, lines) => {
    const built = graph.buildGraph(data, { groups, ...opts });
    expect([built.points.map((p) => p.id), built.lines.length]).toEqual([ids, lines]);
  });

  it('shows at most 300 points', () => {
    const many = Array.from({ length: 400 }, (_, i) => ({ ...thread, threadId: i + 1 }));
    expect(graph.buildGraph(data, { groups, showGroups: true, threads: many, chosen: null }).points).toHaveLength(300);
  });

  it('knows who is around a point, and whom a session talked with', () => {
    const built = graph.buildGraph(data, { groups, showGroups: false, threads: [], chosen: null });
    expect([...graph.around(built.lines, 'b')].sort()).toEqual(['a', 'b']);
    expect(graph.talksWith(data, 'a').map((t) => [t.handle, t.count])).toEqual([['b', 10], ['c', 3]]);
  });
});

describe('dashboard map names', () => {
  const at = (key: string, x: number): { key: string; x: number; y: number; r: number; width: number } => ({ key, x, y: 100, r: 10, width: 60 });

  it('puts a name below, then beside or above, and leaves out the one with no room', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((key) => at(key, 100));
    const spots = draw.placeNames(items, items);
    expect([...spots].map(([key, s]) => [key, s.anchor, s.x, s.y > 100])).toEqual([
      ['a', 'middle', 100, true], ['b', 'start', 116, true], ['c', 'end', 84, true], ['d', 'middle', 100, false]]);
  });

  it('shows the name that must show though all four places are taken, below its point and inside the picture', () => {
    const chosen = { ...at('a', 12), must: true };
    const wall = [{ key: 'w', x: 40, y: 100, r: 60 }];
    const spot = draw.placeNames([chosen], wall, 200).get('a')!;
    expect([spot.anchor, spot.x, spot.y > 100]).toEqual(['middle', 30, true]);
  });

  it('keeps a name inside the picture', () => {
    expect(draw.placeNames([at('a', 12)], [], 200).get('a')!.anchor).toBe('start');
  });
});

describe('dashboard map page', () => {
  afterEach(() => vi.unstubAllGlobals());

  const answer = { sessions: [{ handle: 'bob', sent: 3, threads: 1 }], pairs: [], threadsTotal: 200,
    threads: [{ threadId: 7, title: 'Ports', participants: ['bob'], messages: 3, at: 1 }] };
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done)); };
  const drawnAs = (n: Fake): unknown[] => [n.tag, n.className, n.attrs, n.children.map(drawnAs)];

  async function opened(address: string) {
    vi.resetModules();
    const body = fakeBrowser();
    // These are about the picture: this browser last chose it.
    localStorage.setItem('murmur-map-view', 'map');
    const at = { pathname: '', search: '', href: 'http://x/' };
    const go = (to: string): void => { const url = new URL(to, 'http://x/'); Object.assign(at, { pathname: url.pathname, search: url.search }); };
    go(address);
    let back = (): void => {};
    vi.stubGlobal('location', at);
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), addEventListener: (type: string, fn: () => void) => { if (type === 'popstate') back = fn; } });
    vi.stubGlobal('history', { state: null, pushState: (_: unknown, __: string, to: string) => go(to), replaceState: (_: unknown, __: string, to: string) => go(to) });
    vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(url.includes('status') ? { now: 0, peers: [{ handle: 'old', presence: 'offline' }] }
      : url.includes('session=') ? { ...answer, threads: [] } : url.includes('map') ? answer : [])));
    let page: { open: (main: Fake) => Promise<void>; refresh: () => void } | undefined;
    vi.doMock(new URL('../dashboard/frame.js', import.meta.url).pathname, () => ({ start: (it: typeof page) => { page = it; } }));
    await load('pages/map.js');
    const main = document.createElement('div') as unknown as Fake;
    body.append(main);
    await page!.open(main);
    await settle();
    const one = (selector: string): Fake => main.querySelector(selector)!;
    const points = (): string[] => main.querySelectorAll('.mp-point').map((p) => p.dataset.id!);
    return { main, one, points, at, go, back: () => back(), page: page!, picture: () => drawnAs(one('.mp-svg')) };
  }

  it.each([['/map/t99', 'Not among the threads'], ['/map/banana', 'There is no session of this name.']])(
    'draws %s as the whole picture, with the note beside it', async (address, note) => {
      const whole = (await opened('/map')).picture();
      const p = await opened(address);
      expect(p.picture()).toEqual(whole);
      expect(p.main.textContent).toContain(note);
    });

  it.each([[16, '0 0 600 400'], [20, '0 0 480 320']])('draws names and points as big as the text of the page: %i px a rem', async (rem, box) => {
    const seen = opened('/map');
    vi.stubGlobal('getComputedStyle', () => ({ fontSize: String(rem) + 'px' }));
    expect((await seen).one('.mp-svg').attrs.viewBox).toBe(box);
  });

  it('gives a session that exists and sent nothing a point while it is chosen', async () => {
    expect((await opened('/map/old')).points()).toContain('old');
    expect((await opened('/map')).points()).not.toContain('old');
  });

  it('rings a session that an error stopped as stopped, and as before when it works again', async () => {
    const p = await opened('/map');
    Object.assign(document, { hidden: false });
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    const ring = async (more: object): Promise<string | undefined> => {
      const bob = { handle: 'bob', presence: 'idle', ...more };
      Object.assign(state, { peers: [bob], peerMap: new Map([['bob', bob]]) });
      p.page.refresh();
      await settle();
      return p.main.querySelectorAll('.mp-point').find((n) => n.dataset.id === 'bob')!.attrs['data-presence'];
    };
    expect([await ring({}), await ring({ stopped: 'Limit' }), await ring({ presence: 'busy' })]).toEqual(['idle', 'stopped', 'busy']);
  });

  it('shows in the controls what the address says after Back, and leaves the focus', async () => {
    const p = await opened('/map');
    const week = p.main.querySelectorAll('.pill')[2]!;
    week.click();
    p.one('[data-k="threads"]').dispatch('click', { currentTarget: p.one('[data-k="threads"]') } as object);
    await settle();
    week.focus();
    p.go('/map');
    p.back();
    expect(p.main.querySelectorAll('.pill').map((b) => b.attrs['aria-checked'])).toEqual(['false', 'true', 'false', 'false']);
    expect(p.one('[data-k="threads"]').attrs['aria-pressed']).toBe('false');
    expect(document.activeElement).toBe(week);
  });

  it('moves the focus to the heading of what a row of the list chose, and keeps it over a refresh', async () => {
    const p = await opened('/map');
    p.one('[data-k="pick:bob"]').click();
    await settle();
    p.page.refresh();
    await settle();
    const focused = document.activeElement as unknown as Fake;
    expect([focused.tag, focused.textContent, focused.attrs.tabindex]).toEqual(['h2', 'bob', '-1']);
  });

  it.each([
    ['button 0', { button: 0 }, '/map/bob', 1],
    ['button 2', { button: 2 }, '/map', 0],
    ['a key held', { button: 0, metaKey: true }, '/map', 0],
  ])('takes a press with %s on a point to %s, the focus not moved; its link is followed only for a new tab', async (_, how, path, held) => {
    const p = await opened('/map');
    const root = p.one('.mp-svg');
    Object.assign(root, { getBoundingClientRect: () => ({ left: 0, top: 0 }) });
    const point = p.one('.mp-point');
    expect([point.tag, point.attrs.href]).toEqual(['a', '/map/bob']);
    let stopped = 0;
    const e = { ...how, pointerId: 1, clientX: 1, clientY: 1, type: 'pointerup', target: point, preventDefault: () => { stopped += 1; } };
    root.dispatch('pointerdown', e as object);
    root.dispatch('pointerup', e as object);
    root.dispatch('click', e as object);
    expect([p.at.pathname, stopped]).toEqual([path, held]);
    root.dispatch('dragstart', e as object);
    expect(stopped).toBe(held + 1);
    expect(document.activeElement).toBe(document.body);
  });

  it.each([['/map', false], ['/map?threads=1', true]])('says at %s that older threads are not drawn: %s', async (address, said) => {
    expect((await opened(address)).main.textContent.includes('The newest 1 of 200 threads.')).toBe(said);
  });
});
