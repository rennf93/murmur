// What of Chat is folded away: painted before the page, and never acted on or focused out of sight.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Fake, fakeBrowser, page } from './fixtures/dom.js';

const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;

const NARROW = '(max-width: 1023.98px)';
const COLUMN = '(min-width: 1280px)';
const WIDE = '(min-width: 1600px)';

interface Nav { keepAt: () => void; restoreAt: (scroll: object) => void; setReturning: (v: boolean) => void; watchFolds: () => void; toggleInfo: () => void; listSeen: () => boolean }

/** nav.js over a fake page whose window matches `on`; `resize` changes what it matches. */
async function chat(on: string[], stored: Record<string, string> = {}) {
  vi.resetModules();
  fakeBrowser();
  const matches = new Set(on);
  const listeners: Array<() => void> = [];
  vi.stubGlobal('window', { matchMedia: (q: string) => ({ get matches() { return matches.has(q); }, addEventListener: (_: string, fn: () => void) => listeners.push(fn) }) });
  for (const [k, v] of Object.entries(stored)) localStorage.setItem(k, v);
  const node = (cls = ''): Fake => { const n = document.createElement('div') as unknown as Fake; n.className = cls; return n; };
  const [app, viewPane, view, foldList, row, back, listBtn, infoBtn, info, inInfo] = [node(), node(), node(), node(), node(), node('back'), node('list'), node('info-btn'), node('info'), node()];
  const byId: Record<string, Fake> = { '.back-btn': back, '#tv-list-btn': listBtn, '#tv-info-btn': infoBtn, '#tv-info': info };
  view.querySelector = (s: string) => byId[s] ?? null;
  app.dataset.pane = 'list';
  viewPane.append(view);
  Object.assign(view, { parentElement: viewPane });
  foldList.append(row);
  info.append(inInfo);
  const { el } = await load<{ el: Record<string, unknown> }>('dom.js');
  Object.assign(el, { app, viewPane, view, foldList });
  const nav = await load<Nav>('nav.js');
  const resize = (now: string[]): void => { matches.clear(); now.forEach((q) => matches.add(q)); listeners.forEach((fn) => fn()); };
  return { nav, app, row, back, listBtn, infoBtn, info, inInfo, resize, folds: () => document.documentElement.dataset };
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('theme.js, before the first paint', () => {
  const script = readFileSync(new URL('../dashboard/theme.js', import.meta.url), 'utf8');
  it.each([
    ['nothing kept, a wide window', {}, true, 'open', 'open'],
    ['nothing kept, a narrower window', {}, false, 'open', 'shut'],
    ['both folded', { 'murmur-list-open': '0', 'murmur-info-open': '0' }, true, 'shut', 'shut'],
    ['details opened by hand', { 'murmur-info-open': '1' }, false, 'open', 'open'],
  ])('says what is folded: %s', (_, kept: Record<string, string>, wide, list, info) => {
    const dataset: Record<string, string> = {};
    runInNewContext(script, { window: { matchMedia: () => ({ matches: wide }) }, document: { documentElement: { dataset } }, localStorage: { getItem: (k: string) => kept[k] ?? null } });
    expect(dataset).toMatchObject({ list, info });
  });
});

describe('what a key may reach', () => {
  it.each([
    ['the list is open', [], {}, 'list', false, true],
    ['the list is folded', [], { 'murmur-list-open': '0' }, 'list', false, false],
    ['People is open', [], {}, 'list', true, false],
    ['one pane, on the list', [NARROW], { 'murmur-list-open': '0' }, 'list', false, true],
    ['one pane, on a thread', [NARROW], {}, 'view', false, false],
  ])('the picked threads only when seen: %s', async (_, on, stored, pane, people, seen) => {
    const c = await chat(on, stored);
    c.app.dataset.pane = pane;
    const { state } = await load<{ state: Record<string, unknown> }>('state.js');
    Object.assign(state, { people, picked: new Set([7]), thread: { id: 3 } });
    location.pathname = '/chat';
    const { targetThreads } = await load<{ targetThreads: () => number[] }>('bulk.js');
    expect(c.nav.listSeen()).toBe(seen);
    expect(targetThreads()).toEqual(seen ? [7] : [3]);
  });

  it.each([['list', 'shut'], ['view', 'open']])('] on one pane showing the %s leaves the details %s', async (pane, info) => {
    const c = await chat([NARROW]);
    c.nav.watchFolds();
    c.app.dataset.pane = pane;
    let pressed = 0;
    c.infoBtn.addEventListener('click', () => { pressed++; });
    c.nav.toggleInfo();
    expect(pressed).toBe(info === 'open' ? 1 : 0);
  });
});

describe('the focus when the window closes a side', () => {
  it.each([
    ['the details close by their width', [COLUMN, WIDE], {}, [COLUMN], 'inInfo', 'infoBtn'],
    ['the column goes', [COLUMN], { 'murmur-info-open': '1' }, [], 'inInfo', 'infoBtn'],
    ['one pane hides the list', [], {}, [NARROW], 'row', 'back'],
    ['the folded list returns', [NARROW], { 'murmur-list-open': '0' }, [], 'row', 'listBtn'],
    ['one pane takes the list button away', [], {}, [NARROW], 'listBtn', 'back'],
  ] as const)('goes to what opens it: %s', async (_, before, stored, after, from, to) => {
    const c = await chat([...before], stored);
    c.nav.watchFolds();
    c.app.dataset.pane = 'view';
    c[from].focus();
    c.resize([...after]);
    expect(page.activeElement).toBe(c[to]);
  });
});

describe('where the reader was on a page', () => {
  it('is kept for each of its views, not for its path alone', async () => {
    const c = await chat([]);
    const main = { scrollTop: 900 };
    const { el } = await load<{ el: Record<string, unknown> }>('dom.js');
    el.main = main;
    const go = (search: string): void => { Object.assign(location, { pathname: '/usage', search }); };
    go('');
    c.nav.keepAt();
    go('?session=bob');
    main.scrollTop = 0;
    c.nav.keepAt();
    go('');
    c.nav.setReturning(true);
    c.nav.restoreAt(main);
    expect(main.scrollTop).toBe(900);
  });
});

describe('a name that may be cut', () => {
  it.each([
    ['in two parts', 'api-builder', ['api', '-builder']],
    ['in one', 'reviewer', ['reviewer']],
  ])('is read once, whole: %s', async (_, name, parts) => {
    vi.resetModules();
    fakeBrowser();
    const { cutName } = await load<{ cutName: (name: string) => Fake }>('dom.js');
    const spans = cutName(name).children;
    expect(spans.filter((s) => s.getAttribute('aria-hidden') === 'true').map((s) => s.textContent)).toEqual(parts);
    expect(spans.filter((s) => s.getAttribute('aria-hidden') === null).map((s) => [s.className, s.textContent])).toEqual([['sr-only', name]]);
  });
});
