import { describe, expect, it } from 'vitest';

interface Thread { threadId: number; parent: number | null; group: string | null; direct?: string; state: string; archived: boolean; at: number; waitsFor: string[] }
interface Node { key: string; kind: string; cls?: string; name?: string | null; count?: number; waiting?: number; yours?: number; thread?: Thread; kids: Node[] }
type Talks = (id: number) => { roots?: Array<{ id: number }>; more?: number; error?: string } | undefined;
const tree = await import(new URL('../dashboard/map-tree.js', import.meta.url).href) as {
  QUIET_AFTER: number;
  hitOf: (words: string, chosen: object | null, nameOf: (h: string) => string) => ((n: object) => boolean) | null;
  buildTree: (threads: Thread[], now: number) => Node[];
  childrenOf: (node: object, talks: Talks) => Array<{ key: string; kind: string }>;
  light: (roots: Node[], hit: (n: Node) => boolean, talks: Talks) => { lit: Set<string>; way: Set<string> };
  openTop: (roots: Node[], o: { chosen: object | null; picked?: string | null; marks: { lit: Set<string>; way: Set<string> } | null }) => string | null;
  step: (items: Array<{ level: number; open: boolean | null }>, at: number, key: string) => object | null;
};

const NOW = 10 * tree.QUIET_AFTER;
const thread = (threadId: number, more: Partial<Thread> = {}): Thread => ({
  threadId, parent: null, group: 'api', state: 'open', archived: false, at: NOW - threadId, waitsFor: [], ...more,
});
const old = { at: 0 };
/** Every node as `key` with its kids, in order. */
const shape = (nodes: Node[]): unknown[] => nodes.map((n) => (n.kids.length ? [n.key, shape(n.kids)] : n.key));
const threadIds = (nodes: Node[]): number[] => nodes.flatMap((n) => [...(n.kind === 'thread' ? [n.thread!.threadId] : []), ...threadIds(n.kids)]);

describe('the tree of the map', () => {
  it.each<[string, Thread[], unknown[]]>([
    ['teams by name, then direct channels, then no team, newest first', [
      thread(3, { group: null }), thread(2, { group: null, direct: 'ann' }), thread(5, { group: 'web' }), thread(4), thread(1),
    ], [['g:api', ['t1', 't4']], ['g:web', ['t5']], ['direct', ['t2']], ['none', ['t3']]]],
    ['a sub-thread under its parent, five deep', [1, 2, 3, 4, 5].map((n) => thread(n, { parent: n === 1 ? null : n - 1 })),
      [['g:api', [['t1', [['t2', [['t3', [['t4', ['t5']]]]]]]]]]]],
    ['two that name each other stand alone, and what grew out of one stays under it', [
      thread(1, { parent: 2 }), thread(2, { parent: 1 }), thread(3, { parent: 1 }), thread(4, { parent: 4 }),
    ], [['g:api', [['t1', ['t3']], 't2', 't4']]]],
    ['a parent that is not in the period leaves the thread where its team is', [thread(2, { parent: 99 })], [['g:api', ['t2']]]],
    ['quiet, resolved and archived fold, and a team of quiet ones keeps its fold', [
      thread(1, old), thread(2, old), thread(3, { group: 'web', state: 'resolved' }), thread(4, { group: 'web', archived: true, state: 'resolved' }),
    ], [['g:api', [['g:api:quiet', ['t2', 't1']]]], ['g:web', [['g:web:resolved', ['t3']], ['g:web:archived', ['t4']]]]]],
    ['a quiet one somebody waits in stays, and so does the parent of a live one', [
      thread(1, { ...old, waitsFor: ['ann'] }), thread(2, old), thread(3, { parent: 2 }), thread(4, { parent: 2, ...old }),
    ], [['g:api', [['t2', ['t3', ['t2:quiet', ['t4']]]], 't1']]]],
  ])('%s', (_, threads, expected) => {
    expect(shape(tree.buildTree(threads, NOW))).toEqual(expected);
  });

  it('misses none of 500 threads and has none twice', () => {
    const groups = ['api', 'web', null];
    const threads = Array.from({ length: 500 }, (_, i) => {
      const id = i + 1;
      // Chains five deep, one ring of two, a parent outside the answer, a team with only quiet threads.
      const parent = id <= 2 ? 3 - id : id === 3 ? 9999 : id > 200 && id % 5 !== 0 ? id - 1 : null;
      if (id > 460) return thread(id, { group: 'still', ...old });
      return thread(id, {
        group: groups[id % 3]!, parent, at: id % 4 === 0 ? 0 : NOW - id, state: id % 7 === 0 ? 'resolved' : 'open',
        archived: id % 11 === 0, waitsFor: id % 13 === 0 ? ['ann'] : [],
      });
    });
    const built = tree.buildTree(threads, NOW);
    expect(threadIds(built).sort((a, b) => a - b)).toEqual(threads.map((t) => t.threadId));
    expect(built.reduce((n, top) => n + top.count!, 0)).toBe(500);
    expect(built.find((n) => n.name === 'still')!.kids.map((n) => [n.cls, n.count])).toEqual([['quiet', 40]]);
  });

  it('says on a team how many threads wait', () => {
    const [team] = tree.buildTree([thread(1, { waitsFor: ['a'] }), thread(2, { parent: 1, waitsFor: ['b'] }), thread(3)], NOW, 'b');
    expect([team!.name, team!.count, team!.waiting, team!.yours]).toEqual(['api', 3, 2, 1]);
  });
});

const none: Talks = () => undefined;
const one = (threads: Thread[]): Node => tree.buildTree(threads, NOW)[0]!.kids[0]!;
const keys = (nodes: Array<{ key: string }>): string[] => nodes.map((n) => n.key);

describe('what stands under a node of the tree', () => {
  it.each<[string, Talks, string[]]>([
    ['not loaded yet', none, ['t1:wait']],
    ['failed', () => ({ error: 'gone' }), ['t1:fail']],
    ['the conversations', () => ({ roots: [{ id: 7 }, { id: 4 }], more: 0 }), ['t1:m7', 't1:m4']],
    ['the conversations and the earlier ones', () => ({ roots: [{ id: 7 }], more: 3 }), ['t1:m7', 't1:more']],
    ['what was loaded and why the rest was not', () => ({ roots: [{ id: 7 }], more: 3, error: 'gone' }), ['t1:m7', 't1:fail']],
  ])('of a thread: %s', (_, talks, expected) => {
    expect(keys(tree.childrenOf(one([thread(1)]), talks))).toEqual(expected);
  });

  it('keeps the conversations in a node of their own beside sub-threads', () => {
    const under = tree.childrenOf(one([thread(1), thread(2, { parent: 1 })]), none);
    expect(keys(under)).toEqual(['t1:c', 't2']);
    expect(keys(tree.childrenOf(under[0]!, none))).toEqual(['t1:wait']);
  });

  it('is nothing for a leaf', () => {
    expect(tree.childrenOf({ key: 't1:wait', kind: 'wait' }, none)).toEqual([]);
  });

  it('lights what was found and opens the way to it, loaded conversations too', () => {
    const talks: Talks = (id) => (id === 2 ? { roots: [{ id: 7 }], more: 0 } : undefined);
    const built = tree.buildTree([thread(1), thread(2, { parent: 1, ...old }), thread(3, old)], NOW);
    const found = tree.light(built, (n) => n.key === 't2:m7' || n.key === 't3', talks);
    expect([...found.lit].sort()).toEqual(['t2:m7', 't3']);
    expect([...found.way].sort()).toEqual(['g:api', 'g:api:quiet', 't1', 't1:quiet', 't2']);
  });

  it.each<[string, object | null, boolean, number[]]>([
    ['all of it while nothing is looked for', null, false, [1, 2, 3]],
    ['what was found and the way to it', { lit: new Set(['t1']), way: new Set(['t3']) }, false, [1, 3]],
    ['all that stands under what was found', { lit: new Set(), way: new Set() }, true, [1, 2, 3]],
    ['nothing where nothing was found', { lit: new Set(), way: new Set() }, false, []],
  ])('shows %s', (_what, marks, under, expected) => {
    expect(tree.shownOf([1, 2, 3].map((n) => ({ key: 't' + String(n), n })), marks, under).map((x: { n: number }) => x.n)).toEqual(expected);
  });
});

/** A team, open: a shut thread, an open thread with one leaf. */
const shown = [{ level: 1, open: true }, { level: 2, open: false }, { level: 2, open: true }, { level: 3, open: null }];

describe('the keys of the tree', () => {
  it.each<[string, number, object | null]>([
    ['ArrowDown', 0, { to: 1 }], ['ArrowDown', 3, null], ['ArrowUp', 1, { to: 0 }], ['ArrowUp', 0, null],
    ['Home', 3, { to: 0 }], ['End', 0, { to: 3 }],
    ['ArrowRight', 1, { toggle: true }], ['ArrowRight', 2, { to: 3 }], ['ArrowRight', 3, null],
    ['ArrowLeft', 2, { toggle: true }], ['ArrowLeft', 3, { to: 2 }], ['ArrowLeft', 1, { to: 0 }], ['a', 0, null],
  ])('%s at %i', (key, at, expected) => {
    expect(tree.step(shown, at, key)).toEqual(expected);
  });

  it('goes nowhere to the right of an open node with nothing under it, or left of the top', () => {
    expect(tree.step([{ level: 1, open: true }], 0, 'ArrowRight')).toBeNull();
    expect(tree.step([{ level: 1, open: false }], 0, 'ArrowLeft')).toBeNull();
  });
});

describe('what lights a node of the tree', () => {
  const t = { threadId: 12, title: 'Port map', group: 'api', participants: ['ann'] };
  const node = { kind: 'thread', thread: t };
  const named = (h: string): string => h.toUpperCase() + ' Lee';

  it.each<[string, string, object | null, object, boolean]>([
    ['the title', 'port', null, node, true], ['the number', 't12', null, node, true], ['the group', '@api', null, node, true],
    ['a name', 'ann lee', null, node, true], ['other words', 'zzz', null, node, false], ['no thread', 'port', null, { kind: 'fold' }, false],
    ['a conversation', 'hello', null, { kind: 'conv', root: { firstLine: 'Hello all' } }, true],
    ['the chosen session', '', { kind: 'session', name: 'ann' }, node, true],
    ['the chosen thread', '', { kind: 'thread', thread: 12 }, node, true],
    ['only threads, for what is chosen', '', { kind: 'thread', thread: 12 }, { kind: 'conv', thread: t }, false],
    ['a thread with no group', '@api', null, { kind: 'thread', thread: { ...t, group: null } }, false],
  ])('%s', (_, words, chosen, on, expected) => {
    expect(tree.hitOf(words, chosen, named)!(on)).toBe(expected);
  });

  it.each<[string, object | null]>([
    ['nothing chosen', null], ['a group', { kind: 'group', name: 'api' }], ['the direct channels', { kind: 'direct' }], ['no team', { kind: 'none' }],
  ])('is nothing with no words and %s', (_, chosen) => {
    expect(tree.hitOf('  ', chosen, named)).toBeNull();
  });
});

describe('which group of the tree is open', () => {
  const tops = [{ key: 'g:api' }, { key: 'g:web' }, { key: 'direct' }] as Node[];
  const web = { kind: 'group', name: 'web' };
  const marks = (...way: string[]): { lit: Set<string>; way: Set<string> } => ({ lit: new Set(), way: new Set(way) });

  it.each<[string, object | null, string | null | undefined, ReturnType<typeof marks> | null, string | null]>([
    ['none with nothing chosen', null, undefined, null, null],
    ['the chosen group', web, undefined, null, 'g:web'],
    ['the direct channels', { kind: 'direct' }, undefined, null, 'direct'],
    ['none for a group that is not there', { kind: 'group', name: 'gone' }, undefined, null, null],
    ['none for a session', { kind: 'session', name: 'ann' }, undefined, null, null],
    ['the first with a find', null, undefined, marks('g:web', 'direct'), 'g:web'],
    ['the chosen one if something was found in it', web, undefined, marks('g:api', 'g:web'), 'g:web'],
    ['another where nothing was found in the chosen one', web, undefined, marks('direct'), 'direct'],
    ['the one clicked since', web, 'direct', marks('g:web', 'direct'), 'direct'],
    ['none once shut', web, null, marks('g:web'), null],
    ['none where nothing was found', web, undefined, marks(), null],
  ])('%s', (_, chosen, picked, found, expected) => {
    expect(tree.openTop(tops, { chosen, picked, marks: found })).toBe(expected);
  });
});
