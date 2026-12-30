import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeResizeObserver } from './fixtures/dom.js';

// Where each address of a thread lands beside its column, and how Back and Escape leave it. Drawing is the other modules'.
class Node {
  kids: Node[] = [];
  parent: Node | null = null;
  inert = false;
  classList = { add: (...names: string[]) => { this.marks.push(...names); } };
  marks: string[] = [];
  open = false;
  focused = 0;
  constructor(readonly attrs: Record<string, unknown> = {}) {}
  append(...kids: unknown[]): void { for (const k of kids.filter((x) => x instanceof Node) as Node[]) { k.parent = this; this.kids.push(k); } }
  replaceChildren(...kids: unknown[]): void { this.kids = []; this.append(...kids); }
  replaceWith(): void {}
  insertBefore(k: Node, at: Node | null = null): void {
    this.append(k);
    if (at) this.kids.splice(this.kids.indexOf(at), 0, this.kids.pop()!);
  }
  remove(): void { this.parent!.kids = this.parent!.kids.filter((k) => k !== this); }
  contains(other: Node | null): boolean { return other !== null && (other === this || this.kids.some((k) => k.contains(other))); }
  get children(): Node[] { return this.kids; }
  getBoundingClientRect(): { top: number; bottom: number } { return { top: 0, bottom: 1 }; }
  addEventListener(): void {}
  scrollIntoView(): void {}
  scrollTo(): void {}
  focus(): void { this.focused++; }
  getClientRects(): object[] { return [{}]; }
  find(sel: string): Node | null {
    if (sel.startsWith('#') ? this.attrs.id === sel.slice(1) : String(this.attrs.class ?? '').split(' ').includes(sel.replace(/^\./, ''))) return this;
    for (const k of this.kids) { const found = k.find(sel); if (found) return found; }
    return null;
  }
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

const M = (id: number, threadId = 1, inReplyTo: number | null = null) => ({ id, threadId, inReplyTo, sender: 'ann', seq: id, createdAt: id });
// Thread 1 has the rows 10 and 20; 21 answers 20; 5 is an older row; 3 and its reply 4 are in the part before, thread 9.
const CONVERSATIONS = [[M(10)], [M(20), M(21, 1, 20)], [M(5)], [M(3, 9), M(4, 9, 3)]];

interface Keys { key: string; defaultPrevented: boolean; preventDefault: () => void }
type Msg = ReturnType<typeof M> & { joins?: number };
async function at(path: string, state: object | null = null, search = '') {
  const page = path.startsWith('/group') ? 'group' : 'chat';
  const location = { pathname: path, search, href: 'http://localhost' + path, hash: '' };
  const history = { state, back: vi.fn(), pushState: vi.fn((s: object, _t: string, to: string) => go(s, to)), replaceState: vi.fn((s: object, _t: string, to: string) => go(s, to)) };
  function go(s: object, to: string): void { history.state = s; [location.pathname, location.search = ''] = to.split('?') as [string, string?]; if (location.search) location.search = '?' + location.search; }
  const keys: Array<(e: Keys) => void> = [];
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', history);
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener: () => undefined }), addEventListener: () => undefined });
  const page_ = { activeElement: null as Node | null };
  vi.stubGlobal('document', { get activeElement() { return page_.activeElement; }, body: null, documentElement: { dataset: { root: '/' } }, querySelector: () => null, addEventListener: (_t: string, fn: (e: Keys) => void) => keys.push(fn) });
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => fn());
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  const view = new Node();
  const tv = new Node({ class: 'tv' });
  view.append(tv);
  for (const id of [10, 20]) tv.append(new Node({ id: 'm-' + id }));
  const calls = { scrolled: [] as number[], chatTo: [] as unknown[], reread: 0, toasts: [] as string[], aimed: [] as number[] };
  vi.doMock('../dashboard/dom.js', () => ({ el: { view }, $: (sel: string, root: Node) => root.find(sel), elsewhere: () => false, icon: () => null,
    h: (_tag: string, attrs: Record<string, unknown>, ...kids: unknown[]) => { const n = new Node(attrs ?? {}); n.append(...kids.flat()); return n; },
    nearBottom: () => true, reduced: true, skCard: () => null }));
  vi.doMock('../dashboard/api.js', () => ({ api: async (url: string) => {
    // Message 70 stands in thread 2.
    const asked = /messageId=(\d+)/.exec(url);
    if (asked && asked[1] === '70') return { threadId: 2 };
    if (asked) throw Object.assign(new Error('no'), { code: 'unknown_message' });
    const root = Number(/root=(\d+)/.exec(url)![1]);
    const found = CONVERSATIONS.find((list) => list.some((m) => m.id === root));
    if (!found) throw Object.assign(new Error('no'), { code: 'bad_request' });
    return { messages: found };
  } }));
  // Chat shows what a new address asks for; another thread it loads anew.
  let asChat = async (): Promise<void> => undefined;
  let talkOf: { add: (root: number, m: Msg) => void; sync: () => Promise<void> } | null = null;
  // What a question took in stands in its card, which the real cards.js draws.
  const folded = (list: Msg[]) => {
    const before = new Map(list.flatMap((m) => (m.joins ? [[m.id, list.find((x) => x.id === m.joins)!]] : [])));
    return { shown: list.filter((m) => ![...before.values()].includes(m)), before };
  };
  vi.doMock('../dashboard/cards.js', () => ({ addressOf: (id: number, o: { c?: number; m?: number } = {}) => {
    const tail = o.c ? 'c' : o.m ? 'm' : '';
    if (page !== 'chat') return location.pathname + (tail && '?' + tail + '=' + (o.c ?? o.m));
    return '/chat/t' + id + (tail && '/' + tail + (o.c ?? o.m));
  }, card: (m: Msg, o: { before?: Msg }) => {
    const n = new Node({ id: 'c-' + m.id });
    if (o.before) n.append(new Node({ id: 'c-' + o.before.id, class: 'msg-before' }), new Node({ class: 'summary' }));
    else n.append(new Node({ class: 'button' }));
    return n;
  }, fit: () => undefined, folded, linkTalk: (t: typeof talkOf) => { talkOf = t; }, sinceLine: () => undefined, takeFresh: () => undefined }));
  vi.doMock('../dashboard/dock.js', () => ({ buildDock: () => ({ node: new Node({ class: 'dock' }), handle: { aim: (m: Msg) => calls.aimed.push(m.id), reply: () => undefined } }) }));
  vi.doMock('../dashboard/jump.js', () => ({ chatTo: (to: string, o: { replace?: boolean; conv?: boolean }) => { calls.chatTo.push([to, o]); go(o.replace ? history.state ?? {} : o.conv ? { conv: true } : {}, to); if (to.startsWith('/chat/t1')) queueMicrotask(() => void asChat()); },
    scrollToMsg: (id: number) => calls.scrolled.push(id) }));
  vi.doMock('../dashboard/nav.js', () => ({ paintFolds: () => undefined }));
  vi.doMock('../dashboard/windows.js', () => ({ layers: [], openedPop: null, toast: (text: string) => calls.toasts.push(text) }));
  vi.doMock('../dashboard/waiting.js', () => ({ paintWaiting: () => undefined, phonePill: () => new Node({ id: 'conv-wait' }) }));
  vi.doMock('../dashboard/store.js', () => ({ isWaiting: () => false, setConversation: (t: { conv: unknown }, conv: unknown) => { t.conv = conv; } }));
  const load = <T>(file: string): Promise<T> => import(new URL('../dashboard/' + file, import.meta.url).href) as Promise<T>;
  const { state: app } = await load<{ state: { thread: unknown; owner: string } }>('state.js');
  app.owner = 'sam';
  const thread = { id: 1, mode: 'latest', conv: null as null | { root: number }, roots: new Map(), messages: [M(10), M(20)] };
  app.thread = thread;
  const talk = await load<{ route: () => Promise<void>; open: (root: number, o?: object) => void; back: () => void; linkReload: (fn: () => Promise<void>) => void }>('conversation.js');
  asChat = talk.route;
  talk.linkReload(async () => { calls.reread++; });
  const shown = () => (view.find('#tv-conv') ? thread.conv!.root : null);
  const settle = () => new Promise((done) => { setTimeout(done, 0); });
  const escape = () => { for (const fn of keys) fn({ key: 'Escape', defaultPrevented: false, preventDefault: () => undefined }); };
  return { thread, talk, calls, shown, settle, escape, history, location, view, add: (root: number, m: Msg) => talkOf!.add(root, m), sync: () => talkOf!.sync(), focus: page_ };
}

describe('where an address of a thread lands', () => {
  it.each<[string, string, string, number | null, number[]]>([
    ['the thread alone', '/chat/t1', '', null, []],
    ['a starting message: in the column', '/chat/t1/m20', '', null, [20]],
    ['a reply: its conversation, its row in view', '/chat/t1/m21', '', 20, [20]],
    ['a conversation', '/chat/t1/c20', '', 20, []],
    ['a conversation by one of its replies', '/chat/t1/c21', '', 20, []],
    ['a reply in an earlier part of a full thread', '/chat/t1/m4', '', 3, []],
    ['a conversation where the view is lent', '/group/api/conversation', '?c=20', 20, []],
    ['a reply where the view is lent', '/group/api/conversation', '?m=21', 20, [20]],
  ])('shows %s', async (_n, path, search, conversation, scrolled) => {
    const page = await at(path, null, search);
    await page.talk.route();
    await page.settle();
    expect([page.shown(), page.calls.scrolled]).toEqual([conversation, scrolled]);
  });

  it('reads the column again around a starting message older than its rows', async () => {
    const page = await at('/chat/t1/m5');
    await page.talk.route();
    expect([page.calls.reread, page.shown()]).toEqual([1, null]);
  });

  it('marks a starting message the column was read around', async () => {
    const page = await at('/chat/t1/m20');
    page.thread.mode = 'around';
    await page.talk.route();
    expect(page.view.find('#m-20')!.marks).toEqual(['hit']);
  });

  it('goes to the earlier part for a starting message of it, and reads nothing again', async () => {
    const page = await at('/chat/t1/m3');
    await page.talk.route();
    expect(page.calls.chatTo).toEqual([['/chat/t9/m3', { replace: true }]]);
    expect(page.calls.reread).toBe(0);
  });

  it('goes on to the thread of a message that a reference link names', async () => {
    const page = await at('/chat/t1/m70');
    await page.talk.route();
    expect([page.calls.chatTo, page.calls.toasts]).toEqual([[['/chat/t2/m70', { replace: true }]], []]);
  });

  it('says that a message is not in the thread', async () => {
    const page = await at('/chat/t1/m999');
    await page.talk.route();
    expect([page.calls.toasts, page.shown()]).toEqual([['m999 is not in t1.'], null]);
  });
});

describe('opening and leaving a conversation', () => {
  it.each<[string, string, string]>([['in Chat', '/chat/t1', '/chat/t1/c20'], ['where the view is lent', '/group/api/conversation', '/group/api/conversation?c=20']])(
    'adds one step to the history %s, and Back takes it', async (_n, path, address) => {
      const page = await at(path);
      page.talk.open(20);
      await page.settle();
      expect([page.location.pathname + page.location.search, page.shown()]).toEqual([address, 20]);
      page.escape();
      expect(page.history.back).toHaveBeenCalledTimes(1);
    });

  it.each<[string, string, string, string]>([['in Chat', '/chat/t1/c20', '', '/chat/t1'], ['where the view is lent', '/group/api/conversation', '?c=20', '/group/api/conversation']])(
    'leaves an address that was opened cold %s for the thread without it', async (_n, path, search, bare) => {
      const page = await at(path, null, search);
      await page.talk.route();
      page.escape();
      await page.settle();
      expect([page.location.pathname, page.location.search, page.history.back.mock.calls.length]).toEqual([bare, '', 0]);
    });

  it.each<[string, string, string, string]>([['in Chat', '/chat/t1/c20', '', '/chat/t1'], ['where the view is lent', '/group/api/conversation', '?c=20', '/group/api/conversation']])(
    'puts another conversation in the place of one that was opened cold %s, and leaves both at once', async (_n, path, search, bare) => {
      const page = await at(path, null, search);
      await page.talk.route();
      page.talk.open(10);
      await page.settle();
      expect([page.shown(), page.history.pushState.mock.calls.length]).toEqual([10, 0]);
      page.escape();
      await page.settle();
      expect([page.location.pathname, page.location.search, page.history.back.mock.calls.length]).toEqual([bare, '', 0]);
    });

  it('takes no Escape while none is open', async () => {
    const page = await at('/chat/t1');
    page.escape();
    expect(page.history.back).not.toHaveBeenCalled();
  });
});

describe('a question that comes in while its conversation is open', () => {
  it.each<[string, boolean]>([['with the focus elsewhere', false], ['with the focus on what was sent before', true]])(
    'takes the card of what was sent before it %s', async (_n, held) => {
      const page = await at('/chat/t1/c20');
      await page.talk.route();
      await page.settle();
      const col = page.view.find('#conv-col')!;
      const card = col.find('#c-21')!;
      page.focus.activeElement = held ? card : null;
      page.add(20, { ...M(22, 1, 20), joins: 21 });
      const question = col.find('#c-22')!;
      expect([col.kids.includes(card), question.find('#c-21') !== null, question.find('.summary')!.focused]).toEqual([false, true, held ? 1 : 0]);
    });

  it('opens what is folded when a link names it', async () => {
    const page = await at('/chat/t1/c20');
    await page.talk.route();
    await page.settle();
    page.add(20, { ...M(22, 1, 20), joins: 21 });
    page.location.pathname = '/chat/t1/m21';
    await page.talk.route();
    await page.settle();
    expect(page.view.find('#c-22')!.find('#c-21')!.open).toBe(true);
  });
});

describe('a question that gives back what it took in', () => {
  it.each<[string, boolean]>([['with the focus elsewhere', false], ['with the focus in the fold', true]])('gets it a card of its own again %s', async (_n, held) => {
    const page = await at('/chat/t1/c20');
    await page.talk.route();
    await page.settle();
    page.add(20, { ...M(22, 1, 20), joins: 21 });
    const col = page.view.find('#conv-col')!;
    const fold = col.find('#c-22')!.find('#c-21')!;
    page.focus.activeElement = held ? fold : null;
    CONVERSATIONS[1]!.push(M(22, 1, 20));
    page.calls.aimed.length = 0;
    await page.sync();
    // The box is told whom it answers now; it decides itself whether to follow.
    expect(page.calls.aimed).toHaveLength(1);
    CONVERSATIONS[1]!.pop();
    const card = col.kids.find((n) => n.attrs.id === 'c-21')!;
    expect([col.find('#c-22')!.find('#c-21'), card.find('.button')!.focused]).toEqual([null, held ? 1 : 0]);
    expect(col.kids.indexOf(card)).toBeLessThan(col.kids.indexOf(col.find('#c-22')!));
  });
});
