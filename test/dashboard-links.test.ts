import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from './fixtures/dom.js';

// The page's addresses: built from the root of the document, and read back.
interface Links {
  ROOT: string;
  thread: (id: number, msg?: number) => string;
  chat: () => string;
  groups: () => string;
  group: (name: string, tab?: string) => string;
  sessions: (archived?: boolean) => string;
  session: (handle: string, rename?: boolean) => string;
  settings: () => string;
  where: () => { page: string; args: string[] };
  forwardTo: (hash: string, last: string | null) => string;
  visit: (address: string, how?: { replace?: boolean }) => void;
}

const assign = vi.fn();
const replace = vi.fn();

async function links(root: string | undefined, href: string): Promise<Links> {
  vi.resetModules();
  vi.stubGlobal('document', { documentElement: { dataset: { root } } });
  vi.stubGlobal('location', { href, origin: new URL(href).origin, pathname: new URL(href).pathname, assign, replace });
  return await import(new URL('../dashboard/links.js', import.meta.url).href) as Links;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('dashboard addresses', () => {
  it.each([
    ['/', 'http://x/group/crew/members', '/'],
    ['../../', 'http://x/demo/app/group/crew/', '/demo/app/'],
    [undefined, 'http://x/demo/app/', '/demo/app/'],
  ])('the root %s at %s is %s', async (root, href, expected) => {
    expect((await links(root, href)).ROOT).toBe(expected);
  });

  it('start with the root', async () => {
    const l = await links('/', 'http://x/chat');
    expect([l.thread(4), l.thread(4, 9), l.chat(), l.groups(), l.group('crew'), l.group('crew', 'members'), l.sessions(), l.sessions(true), l.session('alpha'),
      l.session('alpha', true), l.settings()]).toEqual(['/chat/t4', '/chat/t4/m9', '/chat', '/groups', '/group/crew', '/group/crew/members', '/sessions',
      '/sessions/archived', '/session/alpha', '/session/alpha/rename', '/settings']);
  });

  it.each([
    ['/', 'http://x/chat/t4/m9', 'chat', ['t4', 'm9']],
    ['/', 'http://x/sessions/', 'sessions', []],
    ['../', 'http://x/demo/app/group/crew', 'group', ['crew']],
    ['/', 'http://x/session/a%2Eb', 'session', ['a.b']],
    ['/', 'http://x/', '', []],
  ])('reads under %s the address %s', async (root, href, page, args) => {
    expect((await links(root, href)).where()).toEqual({ page, args });
  });

  it.each([
    ['', null, '/overview'],
    ['', 'chat', '/chat'],
    ['', 'map', '/map'],
    ['', 'search', '/search'],
    ['', 'settings', '/settings'],
    ['', 'missing', '/overview'],
    ['#code=AB-CD', 'groups', '/groups#code=AB-CD'],
    ['#/group/crew/members', 'chat', '/group/crew/members'],
    ['#/', 'sessions', '/sessions'],
    ['#elsewhere', null, '/overview'],
  ])('sends the address / with %j, last on %s, to %s', async (hash, last, expected) => {
    expect((await links('/', 'http://x/')).forwardTo(hash, last)).toBe(expected);
  });

  // An old address is followed only where it stays on this site and below the root.
  it.each([
    ['/', '#//evil.example', null, '/overview'],
    ['/', '#/\\evil.example', 'groups', '/groups'],
    ['/', '#/..//evil.example', null, '/overview'],
    ['/', '#///evil.example/chat', null, '/overview'],
    ['/demo/app/', '#//evil.example', null, '/demo/app//evil.example'],
    ['/demo/app/', '#/../../settings', null, '/demo/app/overview'],
  ])('under %s, sends %j, last on %s, to %s', async (root, hash, last, expected) => {
    const to = (await links(root, 'http://x' + root)).forwardTo(hash, last);
    expect([to, new URL(to, 'http://x/').origin]).toEqual([expected, 'http://x']);
  });

  it.each([[false, assign], [true, replace]])('visits, replacing: %s', async (replacing, used) => {
    (await links('/', 'http://x/chat')).visit('/settings', { replace: replacing });
    expect(used).toHaveBeenCalledExactlyOnceWith('/settings');
  });
});

describe('a name that leads to its page', () => {
  interface Node { tag: string; className: string; textContent: string; attrs: Record<string, string>; children: Node[] }
  type Make = (handle: string, size?: string) => Node;

  async function people(): Promise<{ nameLink: Make; faceLink: Make; groupBadge: (name: string) => Node }> {
    vi.resetModules();
    fakeBrowser();
    vi.doMock('../dashboard/windows.js', () => ({}));
    const load = async (name: string): Promise<unknown> => await import(new URL('../dashboard/' + name, import.meta.url).href);
    const { state } = await load('state.js') as { state: { peerMap: Map<string, object> } };
    state.peerMap = new Map([['alpha', { handle: 'alpha' }], ['sam', { handle: 'sam', isOwner: true }]]);
    return await load('people.js') as { nameLink: Make; faceLink: Make; groupBadge: (name: string) => Node };
  }

  it.each([['alpha', 'a', '/session/alpha', 'alpha'], ['sam', 'span', undefined, 'You'], ['gone', 'span', undefined, 'gone']])(
    'the name %s is a %s to %s, its picture too', async (handle, tag, href, said) => {
      const { nameLink, faceLink } = await people();
      const name = nameLink(handle);
      expect([name.tag, name.attrs.href, name.textContent]).toEqual([tag, href, said]);
      const face = faceLink(handle, 'm');
      expect([face.attrs.href, face.attrs.tabindex]).toEqual([href, href && '-1']);
    });

  it('a group leads to its page', async () => {
    const { groupBadge } = await people();
    expect([groupBadge('crew').attrs.href, groupBadge('crew').textContent]).toEqual(['/group/crew', '@crew']);
  });
});
