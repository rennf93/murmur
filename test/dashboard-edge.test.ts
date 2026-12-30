import { afterEach, describe, expect, it, vi } from 'vitest';
import { Fake, fakeBrowser } from './fixtures/dom.js';
import type { FakeEvent } from './fixtures/dom.js';

// The handle that pulls a side panel wider: its arithmetic, its pointer and keys, and the width kept for the next page.
const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
interface Panel { side: number; least: number; most: number }
interface Edge {
  PANELS: Record<'list' | 'info' | 'conv' | 'map', Panel>;
  mostNow: (p: Panel, windowRem: number, roomRem: number, over: boolean) => number;
  pressed: (kept: number | null, p: Panel) => number | null;
  keyed: (key: string, shift: boolean, now: number, p: Panel, most: number) => number | 'press' | null;
  edge: (name: string, panel: Fake) => Fake;
}

afterEach(() => { vi.unstubAllGlobals(); });

async function browser(wide = true): Promise<{ lib: Edge; props: Map<string, string>; escape: (e: FakeEvent) => void; resize: () => void }> {
  vi.resetModules();
  fakeBrowser();
  const props = new Map<string, string>();
  Object.assign(document.documentElement, { style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) } });
  window.matchMedia = () => ({ matches: wide }) as MediaQueryList;
  vi.stubGlobal('innerWidth', 1600);
  let heard: (e: FakeEvent) => void = () => {};
  vi.stubGlobal('addEventListener', (_: string, fn: (e: FakeEvent) => void) => { heard = fn; });
  vi.stubGlobal('removeEventListener', () => {});
  let resize = (): void => {};
  vi.stubGlobal('ResizeObserver', class { constructor(fn: () => void) { resize = fn; } observe(): void { resize(); } });
  return { lib: await load<Edge>('edge.js'), props, escape: (e) => heard(e), resize: () => resize() };
}

describe('how wide a panel may be', () => {
  it.each([
    ['the list, a share of the window', 'list', 100, 0, false, 36],
    ['the list, its own most', 'list', 200, 0, false, 40],
    ['the details, what the messages leave', 'info', 100, 54, false, 30],
    ['the details, never under its least', 'info', 100, 20, false, 15],
    ['the conversation beside the messages', 'conv', 200, 120, false, 60],
    ['the conversation over them', 'conv', 80, 40, true, 40],
    ['the list beside the map', 'map', 64, 0, false, 28.8],
  ] as const)('%s', async (_, name, win, room, over, most) => {
    const { lib } = await browser();
    expect(lib.mostNow(lib.PANELS[name], win, room, over)).toBeCloseTo(most);
  });

  it.each([
    ['ArrowRight', false, 'list', 23], ['ArrowLeft', true, 'list', 18], ['ArrowLeft', false, 'info', 23], ['ArrowRight', true, 'info', 18],
    ['ArrowRight', true, 'conv', 22], ['Home', false, 'list', 15], ['End', false, 'list', 30], ['Enter', false, 'list', 'press'], ['a', false, 'list', null],
  ] as const)('%s with Shift %s on %s is %s', async (key, shift, name, to) => {
    const { lib } = await browser();
    expect(lib.keyed(key, shift, 22, lib.PANELS[name], 30)).toBe(to);
  });

  it('is by a press the widest from the usual, and the usual from any other', async () => {
    const { lib } = await browser();
    expect([null, 22, 40].map((kept) => lib.pressed(kept, lib.PANELS.list))).toEqual([40, null, null]);
  });
});

describe('the handle', () => {
  async function handle(name = 'list', width = 352, wide = true) {
    const b = await browser(wide);
    const panel = new Fake('section');
    panel.id = 'fold-list';
    panel.width = width;
    const node = b.lib.edge(name, panel);
    const at = (type: string, clientX = 0, button = 0): void => node.dispatch(type, { clientX, button, pointerId: 1 });
    const said = (): string[] => ['min', 'now', 'max'].map((k) => node.attrs['aria-value' + k]!);
    const kept = (): [string | undefined, string | null] => [b.props.get('--w-' + name), localStorage.getItem('murmur-w-' + name)];
    return { ...b, node, panel, at, said, kept };
  }

  it('is a separator that says its panel and its widths, also after the panel changed', async () => {
    const h = await handle();
    expect(h.node.attrs).toMatchObject({ role: 'separator', tabindex: '0', 'aria-controls': 'fold-list', 'aria-orientation': 'vertical' });
    expect(h.said()).toEqual(['15', '22', '36']);
    h.panel.width = 480;
    h.resize();
    expect(h.said()).toEqual(['15', '30', '36']);
  });

  it.each([
    ['beside the messages', true, '23'],
    ['over them', false, '47'],
  ])('leaves the messages their room %s', async (_, wide, most) => {
    const h = await handle('conv', 420, wide);
    Object.assign(h.panel, { closest: () => ({ getBoundingClientRect: () => ({ width: 752 }) }) });
    h.resize();
    expect(h.said()[2]).toBe(most);
  });

  it('raises what it says it may be when the window grows, until its panel is gone', async () => {
    const h = await browser();
    let follow = (): void => {};
    let gone = 0;
    window.addEventListener = ((_: string, fn: () => void) => { follow = fn; }) as typeof window.addEventListener;
    window.removeEventListener = (() => { gone += 1; }) as typeof window.removeEventListener;
    const panel = new Fake('section');
    panel.width = 352;
    const node = h.lib.edge('list', panel);
    document.body.append(node as never);
    vi.stubGlobal('innerWidth', 2000);
    follow();
    expect([node.attrs['aria-valuemax'], gone]).toEqual(['40', 0]);
    node.remove();
    follow();
    expect(gone).toBe(1);
  });

  it.each(['End', 'ArrowRight'])('keeps a wider choice than a small window shows on %s', async (key) => {
    const h = await handle('list', 576);
    localStorage.setItem('murmur-w-list', '40');
    h.node.dispatch('keydown', { key, preventDefault: () => {} });
    expect(localStorage.getItem('murmur-w-list')).toBe('40');
  });

  it('follows a drag and keeps where it ended', async () => {
    const h = await handle();
    h.at('pointermove', 200); // nothing is held
    h.at('pointerdown', 352);
    h.at('pointermove', 354);
    expect(h.kept()).toEqual([undefined, null]);
    h.at('pointermove', 432);
    expect([...h.kept(), document.documentElement.dataset.edging]).toEqual(['27rem', null, '']);
    h.at('pointerup', 432);
    h.at('pointerup', 432);
    expect([...h.kept(), document.documentElement.dataset.edging]).toEqual(['27rem', '27', undefined]);
  });

  it('takes a press for the widest, the next for the usual, and a press of another button for nothing', async () => {
    const h = await handle();
    const press = (button = 0): void => { h.at('pointerdown', 352, button); h.at('pointerup', 353, button); };
    press(2);
    expect(h.kept()).toEqual([undefined, null]);
    press();
    expect(h.kept()).toEqual(['40rem', '40']);
    press();
    expect(h.kept()).toEqual([undefined, null]);
  });

  it.each(['Escape', 'lostpointercapture'])('goes back to where the drag began on %s', async (how) => {
    const h = await handle();
    localStorage.setItem('murmur-w-list', '20');
    h.at('pointerdown', 352);
    h.at('pointermove', 500);
    const stopped: string[] = [];
    h.escape({ key: 'a' });
    if (how === 'Escape') h.escape({ key: 'Escape', preventDefault: () => stopped.push('default'), stopPropagation: () => stopped.push('way') });
    else h.at('lostpointercapture');
    h.at('pointerup', 500);
    h.at('lostpointercapture');
    h.escape({ key: 'Escape' });
    expect([...h.kept(), document.documentElement.dataset.edging]).toEqual(['20rem', '20', undefined]);
    expect(stopped).toEqual(how === 'Escape' ? ['default', 'way'] : []);
  });

  it('takes the keys of a separator and leaves the others', async () => {
    const h = await handle();
    let taken = 0;
    const key = (name: string): void => h.node.dispatch('keydown', { key: name, preventDefault: () => { taken += 1; } });
    key('Tab');
    expect([taken, ...h.kept()]).toEqual([0, undefined, null]);
    key('ArrowRight');
    expect([taken, ...h.kept()]).toEqual([1, '23rem', '23']);
    key('Enter');
    expect([taken, ...h.kept()]).toEqual([2, undefined, null]);
  });
});

describe('a kept width before the first paint', () => {
  it('sets those that are numbers, and no other', async () => {
    const { props } = await browser();
    localStorage.setItem('murmur-w-list', '30');
    localStorage.setItem('murmur-w-info', 'wide');
    localStorage.setItem('murmur-w-conv', 'Infinity');
    await load('theme.js');
    expect([...props]).toEqual([['--w-list', '30rem']]);
  });
});
