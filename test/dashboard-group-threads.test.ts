import { describe, expect, it } from 'vitest';

// A group's Threads tab: which thread stands where.
interface T { threadId: number; lastAt: number; parent?: number | null; asked?: string | null }
interface Order {
  arrange: (waiting: T[], rows: T[], main: number | null) => { own: Array<{ t: T; sub: boolean }>; asked: T[] };
}
const order = await import(new URL('../dashboard/thread-order.js', import.meta.url).href) as Order;
const t = (threadId: number, more: Partial<T> = {}): T => ({ threadId, lastAt: 100 - threadId, parent: null, ...more });
const shown = (waiting: T[], rows: T[], main: number | null = null) =>
  order.arrange(waiting, rows, main).own.map((r) => (r.sub ? '+' : '') + String(r.t.threadId));

describe('the threads of a group', () => {
  it.each([
    ['the waiting ones first, then by last message', [t(3)], [t(1), t(2), t(3)], null, ['3', '1', '2']],
    ['the main conversation in no second place', [t(2)], [t(1), t(2)], 2, ['1']],
    ['a sub-thread under its parent, where the newer of the two belongs', [], [t(1, { parent: 3 }), t(2), t(3)], null, ['3', '+1', '2']],
    ['a pair with a waiting child among the waiting', [t(4, { parent: 2 })], [t(1), t(2), t(4, { parent: 2 })], null, ['2', '+4', '1']],
    ['one level deep under the first of the chain', [], [t(1, { parent: 2 }), t(2, { parent: 3 }), t(3)], null, ['3', '+1', '+2']],
    ['a sub-thread alone while its parent is not loaded', [], [t(1, { parent: 9 })], null, ['1']],
    ['each once when two name each other', [], [t(1, { parent: 2 }), t(2, { parent: 1 })], null, ['1', '2']],
  ])('shows %s', (_, waiting, rows, main, expected) => {
    expect(shown(waiting, rows, main)).toEqual(expected);
  });

  it('keeps the ones asked from other groups apart, the waiting first', () => {
    const mine = order.arrange([t(3, { asked: null })], [t(1), t(2, { asked: 'team-api' }), t(3, { asked: null })], null);
    expect([mine.own.map((r) => r.t.threadId), mine.asked.map((x) => x.threadId)]).toEqual([[1], [3, 2]]);
  });
});
