import { afterEach, describe, expect, it, vi } from 'vitest';
import { Fake, fakeBrowser } from './fixtures/dom.js';

// Who starts threads in a group: what Settings, the New group window, the Groups page and Health say and send.
const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(10); };
const WHO = 'Who starts threads';
const EVERYONE = 'Members and you start threads.';
const ONLY_YOU = 'Members reply and write in your threads, and cannot start one.';

interface Group { name: string; members: string[]; createdAt: number; threadId: null; starters?: 'owner'; lastAt?: null }
const group = (more: Partial<Group> = {}): Group => ({ name: 'news', members: [], createdAt: 1, threadId: null, lastAt: null, ...more });

interface Browser { body: Fake; posts: object[]; toasts: () => string; state: Record<string, unknown>; answer: { post: () => Response } }
async function browser(groups: Group[]): Promise<Browser> {
  vi.useFakeTimers();
  vi.resetModules();
  const body = fakeBrowser();
  const posts: object[] = [];
  const answer = { post: (): Response => json(groups) };
  vi.stubGlobal('fetch', async (url: string, o: { method: string; body?: string }) => {
    if (o.method === 'GET') return json(url.includes('groups') ? groups : url.includes('status') ? { peers: [], now: 1 } : []);
    posts.push(JSON.parse(o.body!) as object);
    return answer.post();
  });
  const { el } = await load<{ el: Record<string, Fake> }>('dom.js');
  const box = (): HTMLElement => document.createElement('div');
  Object.assign(el, { signin: Object.assign(box(), { hidden: true }), toasts: box(), live: box(), view: box() });
  body.append(el.toasts!);
  const { state } = await load<{ state: Record<string, unknown> }>('state.js');
  Object.assign(state, { groups, owner: 'you' });
  return { body, posts, state, answer, toasts: () => el.toasts!.textContent };
}
const radios = (host: Fake): Fake[] => host.querySelectorAll('button').filter((b) => b.attrs.role === 'radio');
const checked = (host: Fake): string[] => radios(host).filter((b) => b.attrs['aria-checked'] === 'true').map((b) => b.textContent);
const press = (host: Fake, name: string): void => radios(host).find((b) => b.textContent === name)!.click();

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('../dashboard/frame.js');
});

describe('the Settings tab of a group', () => {
  async function settings(of: Group): Promise<Browser & { host: Fake }> {
    const b = await browser([of]);
    const { settingsTab } = await load<{ settingsTab: (at: object, drop: () => void) => { el: Fake } }>('group-settings.js');
    const host = settingsTab({ name: of.name, born: 1 }, () => undefined).el;
    b.body.append(host);
    return { ...b, host };
  }

  it('shows who starts threads and saves a choice at once', async () => {
    const s = await settings(group());
    expect(s.host.textContent).toContain(WHO + EVERYONE);
    expect(checked(s.host)).toEqual(['Everyone in it']);
    press(s.host, 'Only you');
    await settle();
    expect(s.posts).toEqual([{ action: 'starters', name: 'news', starters: 'owner' }]);
    expect(s.toasts()).toContain('Only you start threads in @news');
    expect(s.host.textContent).toContain(WHO + ONLY_YOU);
  });

  it.each([
    ['an older broker', 'action must be one of: create, list', 'Restart the broker to use this.'],
    ['a refusal', 'unknown group: news', 'unknown group: news'],
  ])('goes back to what is set and says why after %s', async (_, message, said) => {
    const s = await settings(group({ starters: 'owner' }));
    s.answer.post = () => json({ error: { code: 'bad_request', message } }, 400);
    press(s.host, 'Everyone in it');
    await settle();
    expect(checked(s.host)).toEqual(['Only you']);
    expect(s.host.textContent).toContain(WHO + ONLY_YOU);
    expect(s.toasts()).toContain('Could not change who starts threads in @news: ' + said);
  });

  it('takes no choice with a broker too old to answer', async () => {
    const old = group();
    delete old.lastAt;
    const s = await settings(old);
    expect(radios(s.host).map((b) => b.disabled)).toEqual([true, true]);
    expect(s.host.textContent).toContain('Restart the broker to use this.');
  });
});

describe('the New group window', () => {
  it.each<[string, string | null, object[]]>([
    ['as it opens', null, [{ action: 'create', name: 'news' }]],
    ['with only you', 'Only you', [{ action: 'create', name: 'news' }, { action: 'starters', name: 'news', starters: 'owner' }]],
  ])('makes a group %s', async (_, choice, sent) => {
    const b = await browser([]);
    const layer = document.createElement('div') as unknown as Fake;
    const title = document.createElement('h2') as unknown as Fake;
    const inside = document.createElement('div') as unknown as Fake;
    inside.className = 'win-body';
    layer.append(title, inside);
    b.body.append(layer);
    Object.assign(document, { getElementById: () => layer });
    const { newGroup } = await load<{ newGroup: () => void }>('new-group.js');
    newGroup();
    expect(checked(inside)).toEqual(['Everyone in it']);
    if (choice) press(inside, choice);
    expect(inside.textContent).toContain(choice ? ONLY_YOU : EVERYONE);
    inside.querySelector('input')!.type('news');
    inside.querySelectorAll('button').find((x) => x.textContent === 'Create group')!.click();
    await settle();
    expect(b.posts).toEqual(sent);
  });
});

describe('the Groups page', () => {
  it.each(['table', 'cards'])('marks the group you start threads in, as %s', async (layout) => {
    await browser([group({ starters: 'owner' }), group({ name: 'lab' })]);
    let shown: { open: (host: Fake) => Promise<void> } | undefined;
    vi.doMock('../dashboard/frame.js', () => ({ start: (it: typeof shown) => { shown = it; } }));
    const { prefs } = await load<{ prefs: { layout: Record<string, string> } }>('prefs.js');
    prefs.layout.groups = layout;
    await load('pages/groups.js');
    const host = document.createElement('main') as unknown as Fake;
    document.body.append(host as unknown as Node);
    await shown!.open(host);
    await settle();
    expect(host.textContent.split('you start threads')).toHaveLength(2);
    expect(host.textContent.indexOf('you start threads')).toBeLessThan(host.textContent.indexOf('lab'));
  });
});

describe('the Members tab of a group', () => {
  const peer = (handle: string, more: object = {}): object => ({ handle, presence: 'idle', client: 'claude', machine: 'studio.lan', unanswered: 3, archived: false, ...more });

  it.each([['table', 'tr'], ['cards', 'article']])('says the same of each member as %s, and takes one out', async (layout, tag) => {
    const b = await browser([group({ members: ['alpha', 'gone'] })]);
    Object.assign(b.state, { peers: [peer('alpha')], peerMap: new Map([['alpha', peer('alpha')], ['gone', peer('gone', { archived: true })]]) });
    const { membersTab } = await load<{ membersTab: (at: object) => { el: Fake; refresh: () => void } }>('group-tabs.js');
    const tab = membersTab({ name: 'news' });
    b.body.append(tab.el);
    tab.refresh();
    press(tab.el, 'Table');
    press(tab.el, layout === 'cards' ? 'Cards' : 'Table');
    const rows = tab.el.querySelectorAll(tag).filter((r) => r.dataset.go !== undefined);
    expect(rows.map((r) => r.dataset.go)).toEqual(['/session/alpha', '/session/gone']);
    for (const said of ['alpha', 'Idle', 'studio', '3', 'Remove']) expect(rows[0]!.textContent).toContain(said);
    expect(rows.map((r) => r.textContent.includes('Archived'))).toEqual([false, true]);
    rows[0]!.querySelectorAll('button').find((x) => x.textContent === 'Remove')!.click();
    await settle();
    expect(b.posts).toEqual([{ action: 'remove', name: 'news', members: ['alpha'] }]);
  });
});

describe('Health, a refused start of a thread', () => {
  it('says why and what to do', async () => {
    await browser([]);
    const { refusedRow } = await load<{ refusedRow: (r: object) => Fake }>('health-rows.js');
    const row = refusedRow({ at: 1, from: 'ann', to: ['@news'], code: 'owner_starts' });
    expect(row.textContent).toContain('Only you start threads in this group');
    row.querySelector('button')!.click();
    expect(row.textContent).toContain('It can write in an open thread of the group.');
  });
});
