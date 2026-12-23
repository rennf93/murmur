import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser } from './fixtures/dom.js';

const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
const thread = (id: number): object => ({ threadId: id, name: 'Thread ' + String(id), first: '', lastAt: 1, participants: [] });

interface Palette { openPalette: () => void; pal: { items: Array<{ title: string }>; active: number }; palKeys: (e: object) => void; buildPalette: () => void }

/** The palette over a fake DOM, on a page whose rounds ask for `asks`. It loaded thread 1; the broker has 2 too by now. */
async function palette(page: { every?: number; asks?: string[] }): Promise<Palette & { asked: string[]; input: Fake; titles: () => string[]; answer: () => Promise<void> }> {
  vi.useFakeTimers();
  vi.resetModules();
  fakeBrowser();
  const asked: string[] = [];
  let answer: () => void = () => {};
  const held = new Promise<void>((done) => { answer = done; });
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace(/^.*?api\//, '').replace(/\?.*$/, '');
    asked.push(path);
    await held;
    return new Response(JSON.stringify(path === 'threads' ? [thread(2), thread(1)] : []));
  });
  // What the palette can start, none of which these press.
  for (const [name, exports] of [['windows.js', { openLayer: () => {}, closeLayer: () => {}, openKeys: () => {}, toast: () => {} }],
    ['compose.js', { openComposer: () => {} }], ['looks.js', { toggleTheme: () => {} }],
    ['jump.js', { PLACES: [], goPlace: () => {}, goView: () => {}, openThread: () => {} }]] as const) {
    vi.doMock(new URL('../dashboard/' + name, import.meta.url).pathname, () => exports);
  }
  const { el } = await load<{ el: Record<string, unknown> }>('dom.js');
  const node = (): Fake => document.createElement('div') as unknown as Fake;
  const input = node();
  const list = node();
  Object.assign(el, { palInput: input, palList: list, palFilters: node(), palLayer: node() });
  const { state } = await load<{ state: Record<string, unknown> }>('state.js');
  Object.assign(state, { threads: [thread(1)] });
  (await load<{ setRound: (p: object) => void }>('store.js')).setRound(page);
  const found = await load<Palette>('palette.js');
  return { ...found, asked, input, titles: () => found.pal.items.map((i) => i.title), answer: async () => { answer(); await vi.advanceTimersByTimeAsync(0); } };
}

describe('dashboard palette', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('shows what is loaded at once, then the threads a round does not ask for, keeping the chosen row and the typed text', async () => {
    const p = await palette({ every: 4000, asks: ['status', 'inbox'] });
    p.openPalette();
    expect(p.titles()).toContain('Thread 1');
    expect(p.titles()).not.toContain('Thread 2');
    expect(p.asked).toEqual(['threads', 'groups']);
    p.input.value = 'thread';
    p.buildPalette(); // as typing does
    p.palKeys({ key: 'ArrowDown', preventDefault() {} });
    p.palKeys({ key: 'ArrowDown', preventDefault() {} });
    const chosen = p.pal.items[p.pal.active]!.title;
    await p.answer();
    expect(p.titles()).toContain('Thread 2');
    expect([p.input.value, p.pal.items[p.pal.active]!.title]).toEqual(['thread', chosen]);
  });

  it.each([
    ['says nothing about its rounds', {}],
    ['asks for both', { every: 4000, asks: ['threads', 'groups'] }],
  ])('loads nothing on a page that %s', async (_, page) => {
    const p = await palette(page);
    p.openPalette();
    expect(p.asked).toEqual([]);
  });
});
