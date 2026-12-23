import { afterEach, describe, expect, it, vi } from 'vitest';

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
  visit: (address: string, how?: { replace?: boolean }) => void;
}

const assign = vi.fn();
const replace = vi.fn();

async function links(root: string | undefined, href: string): Promise<Links> {
  vi.resetModules();
  vi.stubGlobal('document', { documentElement: { dataset: { root } } });
  vi.stubGlobal('location', { href, pathname: new URL(href).pathname, assign, replace });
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

  it.each([[false, assign], [true, replace]])('visits, replacing: %s', async (replacing, used) => {
    (await links('/', 'http://x/chat')).visit('/settings', { replace: replacing });
    expect(used).toHaveBeenCalledExactlyOnceWith('/settings');
  });
});
