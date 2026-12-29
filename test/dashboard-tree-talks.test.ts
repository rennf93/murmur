import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

interface Entry { roots?: Array<{ id: number }>; more?: number; purpose?: string; error?: string | null }
interface Store { get: (id: number) => Entry | undefined; ensure: (t: object) => void; earlier: (t: object) => void; retry: (t: object) => void }

const asked: string[] = [];
let answer: object | Error = {};
let store: () => { talks: Store; settled: () => Promise<void> };

beforeAll(async () => {
  vi.resetModules();
  vi.doMock(new URL('../dashboard/api.js', import.meta.url).pathname, () => ({
    api: async (url: string) => {
      asked.push(url);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  }));
  vi.doMock(new URL('../dashboard/rows.js', import.meta.url).pathname, () => ({ OLD: 'old broker' }));
  const { talkStore } = await import(new URL('../dashboard/tree-talks.js', import.meta.url).href) as { talkStore: (done: () => void) => Store };
  store = () => {
    let done = (): void => {};
    const talks = talkStore(() => done());
    return { talks, settled: () => new Promise<void>((resolve) => { done = resolve; }) };
  };
});
afterAll(() => vi.restoreAllMocks());

const thread = (more: object = {}): object => ({ threadId: 4, at: 1, messages: 2, state: 'open', waitsFor: [], ...more });
const page = (seqs: number[], moreRoots: number): object => ({ roots: seqs.map((seq) => ({ id: seq + 100, seq })), moreRoots, purpose: 'Ports' });
const ids = (e: Entry | undefined): number[] => e!.roots!.map((r) => r.id);

describe('the conversations of the tree', () => {
  it('reads a thread once, and again only when it moved on; earlier pages stay', async () => {
    const { talks, settled } = store();
    const run = async (act: () => void, next: object): Promise<void> => {
      answer = next;
      const arrived = settled();
      act();
      await arrived;
    };
    asked.length = 0;
    await run(() => talks.ensure(thread()), page([9, 8], 7));
    talks.ensure(thread());
    await run(() => talks.earlier(thread()), page([7, 6], 5));
    await run(() => talks.ensure(thread({ messages: 3 })), page([10, 9], 8));
    expect(asked).toEqual(['/api/thread?roots=1&threadId=4', '/api/thread?roots=1&threadId=4&before=8', '/api/thread?roots=1&threadId=4']);
    expect([ids(talks.get(4)), talks.get(4)!.more, talks.get(4)!.purpose]).toEqual([[110, 109, 108, 107, 106], 5, 'Ports']);
  });

  it('reads a thread again when one of two messages that waited for the owner is done', async () => {
    const { state } = await import(new URL('../dashboard/state.js', import.meta.url).href) as { state: { inbox: object | null } };
    const { talks, settled } = store();
    answer = page([9], 0);
    asked.length = 0;
    for (const waits of [[{ id: 1 }, { id: 2 }], [{ id: 2 }], [{ id: 2 }]]) {
      state.inbox = { waits };
      const arrived = asked.length < 2 ? settled() : null;
      talks.ensure(thread({ waitsFor: ['sam'] }));
      await arrived;
    }
    state.inbox = null;
    expect(asked).toHaveLength(2);
  });

  it.each<[string, object | Error, string]>([
    ['the request failed', new Error('gone'), 'gone'],
    ['an older broker answers without them', { messages: [] }, 'old broker'],
  ])('says why when %s, and reads again when asked', async (_, bad, said) => {
    const { talks, settled } = store();
    answer = bad;
    let arrived = settled();
    talks.ensure(thread());
    // While it is read nothing is asked twice.
    talks.ensure(thread({ messages: 9 }));
    talks.earlier(thread());
    await arrived;
    expect(talks.get(4)!.error).toBe(said);
    answer = { roots: [] };
    arrived = settled();
    talks.retry(thread());
    await arrived;
    expect([talks.get(4)!.error, talks.get(4)!.roots, talks.get(4)!.more]).toEqual([null, [], 0]);
  });
});
