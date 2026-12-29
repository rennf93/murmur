import { describe, expect, it } from 'vitest';

// The source export-source.js makes of the dashboard server's routes, with a stub in place of the server.
const { apiSource } = await import(new URL('../dashboard/export-source.js', import.meta.url).href) as {
  apiSource: (get: (path: string) => Promise<unknown>) => Record<string, (...args: unknown[]) => Promise<any>>;
};
const asking = (answer: (path: string) => unknown = () => ({ total: 0, hits: [] })): { source: ReturnType<typeof apiSource>; asked: string[] } => {
  const asked: string[] = [];
  return { asked, source: apiSource(async (path) => { asked.push(path); return answer(path); }) };
};

describe('an export in the browser asks', () => {
  it.each<[string, unknown[], string]>([
    ['threads', [{}], '/api/threads?limit=50'],
    ['threads', [{ group: 'api', participant: 'ann', before: { lastAt: 0, threadId: 7 } }], '/api/threads?limit=50&group=api&participant=ann&beforeAt=0&beforeId=7'],
    ['thread', [3], '/api/thread?threadId=3&since=-1&full=1'],
    ['search', [{ query: 'a b', sort: 'new' }, 0], '/api/search?q=a+b&sort=new&offset=0&limit=50'],
    ['search', [{ query: '', group: 'api', kinds: ['decision', 'pivot'], sender: 'ann', threadId: 2, sinceMs: 5, current: true }, 50],
      '/api/search?group=api&kinds=decision%2Cpivot&sender=ann&threadId=2&since=5&current=1&offset=50&limit=50'],
    ['status', [], '/api/status'],
    ['groups', [], '/api/groups'],
    ['usage', [{ days: 0, group: null, session: null }], '/api/usage?days=0'],
    ['usage', [{ days: 7, group: 'api', session: 'ann' }], '/api/usage?days=7&group=api&session=ann'],
    ['usage', [{ days: 7, day: '2026-12-18' }], '/api/usage?days=7&day=2026-12-18'],
    ['health', [], '/api/health'],
    ['map', [0], '/api/map?since=0'],
    ['map', [0, true], '/api/map?since=0&tree=1'],
    ['inbox', ['ann'], '/api/inbox?handle=ann'],
    ['commits', [{ thread: 3 }], '/api/commits?thread=3'],
    ['commits', [{ session: 'ann' }], '/api/commits?session=ann'],
    ['commit', [{ repo: 'studio/api', sha: 'abc', title: 'x' }], '/api/commit?repo=studio%2Fapi&sha=abc'],
  ])('for %s with %j', async (what, args, path) => {
    const { source, asked } = asking();
    await source[what]!(...args);
    expect(asked).toEqual([path]);
  });

  it('for what was replaced, every page of each thread, wherever the newer message stands', async () => {
    const pages: Record<string, unknown> = {
      '1:0': { total: 2, hits: [{ id: 2, supersededBy: 9 }] }, '1:1': { total: 2, hits: [{ id: 1 }] },
      '4:0': { total: 0, hits: [] },
    };
    const { source, asked } = asking((path) => {
      const q = new URL(path, 'http://x/').searchParams;
      return pages[q.get('threadId') + ':' + q.get('offset')];
    });
    expect(await source.replaced!([{ threadId: 1 }, { threadId: 4 }])).toEqual(new Map([[2, 9]]));
    expect(asked).toHaveLength(3);
  });

  it.each<[string, unknown[]]>([['search', [{ query: 'a' }, 0]], ['replaced', [[{ threadId: 1 }]]]])(
    'a broker too old to page, which gives no total, to be restarted: %s', async (what, args) => {
      const { source } = asking(() => ({ hits: [] }));
      await expect(source[what]!(...args)).rejects.toThrow('Restart the broker to use this.');
    });
});
