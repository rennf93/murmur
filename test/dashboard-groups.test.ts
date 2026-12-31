import { afterEach, describe, expect, it, vi } from 'vitest';
import { Fake, fakeBrowser } from './fixtures/dom.js';

// Who starts threads in a group: what Settings, the New group window, the Groups page and Health say and send.
const load = async <T>(name: string): Promise<T> => await import(new URL('../dashboard/' + name, import.meta.url).href) as T;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(10); };
const WHO = 'Who starts threads';
const EVERYONE = 'Members and you start threads.';
const ONLY_YOU = 'Members reply and write in your threads, and cannot start one.';

interface Group { name: string; members: string[]; createdAt: number; threadId: null; starters?: 'owner'; lastAt?: null; description?: string; note?: string }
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
const peer = (handle: string, more: object = {}): object => ({ handle, presence: 'idle', client: 'claude', machine: 'studio.lan', unanswered: 3, archived: false, ...more });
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
    expect(about(s.host).map((n) => n.disabled)).toEqual([true, true, true]);
  });
});

/** The description, the note and their Save button. */
const about = (host: Fake): Fake[] => {
  const form = host.querySelector('.group-about')!;
  return [form.querySelector('input')!, form.querySelector('textarea')!, form.querySelector('button')!];
};

describe('what a group is for', () => {
  async function section(of: Group): Promise<Browser & { fields: Fake[]; form: Fake; refresh: () => void }> {
    const b = await browser([of]);
    const { aboutSection } = await load<{ aboutSection: (at: object, stale: boolean) => { el: Fake; refresh: () => void } }>('group-about.js');
    const { el, refresh } = aboutSection({ name: of.name }, false);
    const host = document.createElement('div') as unknown as Fake;
    host.append(el);
    b.body.append(host);
    refresh();
    return { ...b, form: el, fields: about(host), refresh };
  }

  it('is saved with the button, only what changed, and an empty field clears', async () => {
    const s = await section(group({ description: 'The shop', note: 'Be brief.' }));
    const [description, note, save] = s.fields as [Fake, Fake, Fake];
    expect([description.value, note.value, save.disabled]).toEqual(['The shop', 'Be brief.', true]);
    description.type(' The shop API ');
    expect(save.disabled).toBe(false);
    s.answer.post = () => { s.state.groups = [group({ description: 'The shop API', note: 'Be brief.' })]; return json([]); };
    s.form.dispatch('submit');
    note.type('');
    s.form.dispatch('submit');
    await settle();
    expect(s.posts[0]).toEqual({ action: 'about', name: 'news', description: 'The shop API' });
    expect(s.toasts()).toContain('Saved what @news is for');
    s.form.dispatch('submit');
    await settle();
    expect(s.posts.at(-1)).toMatchObject({ action: 'about', note: null });
  });

  it('follows the broker again in a field saved with spaces around it', async () => {
    const kept = group({ description: 'The shop' });
    const s = await section(kept);
    const [description] = s.fields as [Fake, Fake, Fake];
    description.type(' The shop API ');
    s.answer.post = () => { kept.description = 'The shop API'; return json([]); };
    s.form.dispatch('submit');
    await settle();
    expect(description.value).toBe('The shop API');
    s.state.groups = [group({ description: 'The app' })];
    s.refresh();
    expect(description.value).toBe('The app');
  });

  it('leaves a field alone that was typed in while it was saved', async () => {
    const s = await section(group());
    const [description] = s.fields as [Fake, Fake, Fake];
    description.type('The shop');
    s.form.dispatch('submit');
    description.type('The shop API');
    await settle();
    expect(description.value).toBe('The shop API');
  });

  it('keeps what is being typed when the group changes elsewhere', async () => {
    const s = await section(group({ description: 'The shop' }));
    const [description, note, save] = s.fields as [Fake, Fake, Fake];
    note.type('Name the endpoint.');
    s.state.groups = [group({ description: 'The shop API', note: 'Be brief.' })];
    s.refresh();
    expect([description.value, note.value, save.disabled]).toEqual(['The shop API', 'Name the endpoint.', false]);
    s.state.groups = [];
    s.refresh();
    expect([description.value, note.value]).toEqual(['', 'Name the endpoint.']);
  });

  it.each([
    ['an older broker', 'action must be one of: create, list', 'Restart the broker to use this.'],
    ['a refusal', 'description must be 1 to 160 characters', 'description must be 1 to 160 characters'],
  ])('says why after %s, beside the button or as a notice once the page is left', async (_, message, said) => {
    const s = await section(group());
    s.answer.post = () => json({ error: { code: 'bad_request', message } }, 400);
    s.fields[0]!.type('The shop');
    s.form.dispatch('submit');
    await settle();
    expect(s.form.querySelector('.err')!.textContent).toBe(said);
    expect(s.fields[2]!.disabled).toBe(false);
    s.fields[0]!.type('The shop API');
    expect(s.form.querySelector('.err')!.textContent).toBe('');
    s.form.dispatch('submit');
    s.form.parent!.remove();
    await settle();
    expect(s.toasts()).toContain('Could not save what @news is for: ' + said);
  });

  it('sends nothing where nothing changed', async () => {
    const s = await section(group({ description: 'The shop' }));
    s.form.dispatch('submit');
    await settle();
    expect(s.posts).toEqual([]);
  });

  it('stands under its name with the note, which opens where it is longer than two lines', async () => {
    let seen = (): void => {};
    await browser([]);
    vi.stubGlobal('ResizeObserver', class { constructor(fn: () => void) { seen = fn; } observe(): void {} });
    const { aboutHead } = await load<{ aboutHead: (g: Group) => Fake[] }>('group-about.js');
    const [line, note] = aboutHead(group({ description: 'The shop', note: 'Name the endpoint.' }));
    expect(line!.textContent).toBe('The shop');
    const [words, all] = [note!.querySelectorAll('p')[0]!, note!.querySelector('button')!];
    Object.assign(words, { scrollHeight: 60, clientHeight: 40 });
    seen();
    expect(all.hidden).toBe(false);
    all.click();
    seen();
    expect([words.className, all.textContent, all.attrs['aria-expanded'], all.hidden]).toEqual(['', 'Show less', 'true', false]);
    all.click();
    Object.assign(words, { scrollHeight: 40 });
    seen();
    expect([words.className, all.textContent, all.hidden]).toEqual(['two-lines', 'Show all', true]);
  });

  it('offers to add a description where there is none, and leads to the field', async () => {
    await browser([]);
    const { aboutHead } = await load<{ aboutHead: (g: Group) => Array<Fake | null> }>('group-about.js');
    const [line, note] = aboutHead(group());
    const link = line!.querySelector('a')!;
    expect([link.textContent, link.attrs.href, note]).toEqual(['Add a description', '/group/news/settings', null]);
    link.dispatch('click', { metaKey: true });
    expect(sessionStorage.getItem('murmur-next')).toBeNull();
    link.dispatch('click', { button: 0 });
    expect(JSON.parse(sessionStorage.getItem('murmur-next')!)).toEqual({ describe: true });
    const field = document.createElement('input') as unknown as Fake;
    document.body.append(field as unknown as Node);
    Object.assign(document, { querySelector: () => field });
    link.dispatch('click', { button: 0 });
    expect(document.activeElement).toBe(field);
  });

  it.each([['The shop', '0 members \u00b7 The shop'], [undefined, 'Group \u00b7 0 members']])('stands after the number of members where recipients are chosen: %s', async (description, said) => {
    await browser([group({ description })]);
    const { makePicker } = await load<{ makePicker: (cfg: object) => { el: Fake; input: Fake } }>('picker.js');
    const picker = makePicker({ groups: true, exclude: () => [], onError: () => undefined, onPick: () => undefined });
    picker.input.type('@news');
    expect(picker.el.querySelector('.opt-sub')!.textContent).toBe(said);
  });

  it('is in the tip of its badge, also when it is written later', async () => {
    const b = await browser([group({ description: 'The shop' })]);
    const { groupBadge, groupItem } = await load<{ groupBadge: (name: string, says?: string) => Fake; groupItem: (name: string) => { tip: string } }>('people.js');
    const badge = groupBadge('news', 'Sent to the whole group');
    expect(badge.dataset.tip).toBe('The shop \u00b7 Sent to the whole group');
    expect(groupItem('news').tip).toBe('The shop \u00b7 Open this group\u2019s page');
    b.state.groups = [group()];
    badge.dispatch('pointerenter');
    expect(badge.dataset.tip).toBe('Sent to the whole group');
  });
});

describe('a page of one group', () => {
  it('brings its tab into view when it opens and never again, so a reader further down stays there', async () => {
    await browser([group()]);
    const brought = vi.spyOn(Fake.prototype, 'scrollIntoView');
    interface Shown { open: (host: Fake, args: string[]) => Promise<void>; refresh: () => Promise<void> }
    let shown: Shown | undefined;
    vi.doMock('../dashboard/frame.js', () => ({ start: (it: Shown) => { shown = it; } }));
    const { el } = await load<{ el: Record<string, Fake> }>('dom.js');
    el.pageTitle = document.createElement('h1') as unknown as Fake;
    document.title = 'Group - murmur';
    await load('pages/group.js');
    const host = document.createElement('main') as unknown as Fake;
    document.body.append(host as unknown as Node);
    await shown!.open(host, ['news', 'settings']);
    await settle();
    expect(brought.mock.contexts.map((n) => (n as Fake).dataset.k)).toEqual(['settings']);
    await shown!.refresh();
    await settle();
    expect(brought).toHaveBeenCalledTimes(1);
    await shown!.open(host, ['news', 'members']);
    await settle();
    expect(brought.mock.contexts.map((n) => (n as Fake).dataset.k)).toEqual(['settings', 'members']);
  });
});

describe('the New group window', () => {
  it.each<[string, string | null, string, object[]]>([
    ['as it opens', null, '', [{ action: 'create', name: 'news' }]],
    ['with only you', 'Only you', '', [{ action: 'create', name: 'news' }, { action: 'starters', name: 'news', starters: 'owner' }]],
    ['with a description', null, ' The shop ', [{ action: 'create', name: 'news' }, { action: 'about', name: 'news', description: 'The shop' }]],
  ])('makes a group %s', async (_, choice, description, sent) => {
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
    const [name, what] = inside.querySelectorAll('input') as [Fake, Fake];
    name.type('news');
    what.type(description);
    inside.querySelectorAll('button').find((x) => x.textContent === 'Create group')!.click();
    await settle();
    expect(b.posts).toEqual(sent);
  });
});

describe('the Groups page', () => {
  it.each(['table', 'cards'])('marks the group you start threads in, as %s', async (layout) => {
    await browser([group({ starters: 'owner', description: 'The shop' }), group({ name: 'lab' })]);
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
    expect(host.textContent).toContain('newsThe shop');
    // Cut with its sign where the column is narrow; a cut line says all of itself when pointed at.
    const lines = host.querySelectorAll('small').filter((s) => s.textContent.includes('you start'));
    expect(lines.map((s) => s.className)).toEqual(layout === 'table' ? ['clip'] : []);
  });
});

describe('the Members tab of a group', () => {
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
    const limited = peer('alpha', { stopped: 'Limit until 11pm' });
    Object.assign(b.state, { peers: [limited], peerMap: new Map([['alpha', limited]]) });
    tab.refresh();
    const now = tab.el.querySelectorAll(tag).find((r) => r.dataset.go === '/session/alpha')!.querySelector('.pres')!;
    expect([now.textContent, now.dataset.tip]).toEqual(['Stopped', 'Limit until 11pm']);
  });
});

describe('a session that an error stopped', () => {
  const limited = peer('beta', { stopped: 'Limit until 11pm' });

  it('has its own place in the list of people', async () => {
    const b = await browser([]);
    const { el } = await load<{ el: Record<string, Fake> }>('dom.js');
    Object.assign(el, { people: document.createElement('div'), sideFoot: document.createElement('div') });
    const { renderPeers } = await load<{ renderPeers: () => void }>('sidebar.js');
    Object.assign(b.state, { peers: [peer('alpha'), limited], loading: {}, peerQ: '' });
    renderPeers();
    const heads = el.people!.querySelectorAll('.group').map((g) => [g.attrs['aria-label'], g.querySelectorAll('.peer').map((p) => p.dataset.handle)]);
    expect(heads.filter(([, who]) => who!.length > 0)).toEqual([['Stopped', ['beta']], ['Idle', ['alpha']]]);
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
