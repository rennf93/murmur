import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Fake, fakeBrowser } from './fixtures/dom.js';

// News redraws controls, and a control that changes between press and release gets no click.
type Event = [type: string, event?: object];
const MOUSE: Event = ['pointerdown', { button: 0 }];
let heard: Record<string, Array<(e: object) => void>>;
let news: string[];
let whenCalm: (fn: () => unknown) => unknown;
const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
const fire = ([type, event = {}]: Event): void => { for (const fn of heard[type] ?? []) fn(event); };
const bring = (what: string): void => { whenCalm(() => news.push(what)); };
const after = async (ms: number): Promise<string[]> => { await vi.advanceTimersByTimeAsync(ms); return news; };

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  heard = {};
  news = [];
  fakeBrowser();
  Object.assign(document, { addEventListener: (type: string, fn: (e: object) => void) => { (heard[type] ??= []).push(fn); } });
  const calm = await load<{ whenCalm: typeof whenCalm; watchPresses: () => void }>('calm.js');
  ({ whenCalm } = calm);
  calm.watchPresses();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('news while something is pressed', () => {
  it.each<[string, Event, Event[], number]>([
    ['the click of the mouse', MOUSE, [['pointerup'], ['click']], 0],
    ['the click of the space bar', ['keydown', { key: ' ' }], [['keyup', { key: ' ' }], ['click']], 0],
    ['a release that makes no click', MOUSE, [['pointerup']], 300],
    ['a press the browser takes over', MOUSE, [['pointercancel']], 300],
    ['a press that opens a menu of the system', MOUSE, [['contextmenu']], 300],
    ['five seconds, when the release got lost', MOUSE, [], 5000],
  ])('waits for %s, and comes in its order', async (_, down, ends, ms) => {
    fire(down);
    bring('one');
    bring('two');
    ends.forEach(fire);
    expect(news).toEqual([]);
    if (ms) expect(await after(ms - 1)).toEqual([]);
    expect(await after(1)).toEqual(['one', 'two']);
    bring('three');
    expect(news).toEqual(['one', 'two', 'three']);
  });

  it.each<[string, Event]>([
    ['nothing is pressed', ['click']],
    ['another button of the mouse is pressed', ['pointerdown', { button: 2 }]],
    ['another key is pressed', ['keydown', { key: 'a' }]],
  ])('comes at once when %s', (_, event) => {
    fire(event);
    bring('one');
    expect(news).toEqual(['one']);
  });

  it('waits no longer than that for a key held down', async () => {
    fire(['keydown', { key: ' ' }]);
    bring('one');
    await after(3000);
    fire(['keydown', { key: ' ', repeat: true }]);
    expect(await after(2000)).toEqual(['one']);
  });

  it('goes on waiting when another key is let go, and for the second of two quick presses', async () => {
    fire(MOUSE);
    bring('one');
    fire(['keyup', { key: 'Shift' }]);
    expect(await after(400)).toEqual([]);
    fire(['pointerup']);
    fire(MOUSE);
    expect(await after(400)).toEqual([]);
    fire(['click']);
    expect(await after(0)).toEqual(['one']);
  });
});

describe('what brings the news', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['an answer', async () => ({ ok: true, status: 200, json: async () => ({}) })],
    ['a refusal', async () => ({ ok: false, status: 500, json: async () => ({}) })],
  ])('holds %s of the server until the press is over', async (_, answer) => {
    vi.stubGlobal('fetch', answer);
    const { api } = await load<{ api: (path: string) => Promise<unknown> }>('api.js');
    const ask = (): void => { api('/api/status').then(() => news.push('here'), () => news.push('here')); };
    ask();
    expect(await after(0)).toEqual(['here']);
    fire(MOUSE);
    ask();
    expect(await after(400)).toEqual(['here']);
    fire(['click']);
    expect(await after(0)).toEqual(['here', 'here']);
  });

  it('holds a message of the stream until the press is over', async () => {
    const sent: Record<string, (ev: { data: string }) => void> = {};
    vi.stubGlobal('EventSource', class { addEventListener(type: string, fn: (ev: { data: string }) => void): void { sent[type] = fn; } });
    const { el } = await load<{ el: object }>('dom.js');
    Object.assign(el, { conn: new Fake('i'), connText: new Fake('i') });
    const { onRedraw } = await load<{ onRedraw: (part: string, fn: (what: string) => void) => void }>('state.js');
    (await load<{ connectSSE: () => void }>('stream.js')).connectSSE();
    onRedraw('entire', (part) => news.push(part));
    fire(MOUSE);
    sent.entire!({ data: '{"part":"reviews"}' });
    expect(await after(400)).toEqual([]);
    fire(['click']);
    expect(await after(0)).toEqual(['reviews']);
  });
});
