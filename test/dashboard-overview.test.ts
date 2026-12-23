import { describe, expect, it } from 'vitest';

interface Item { key: string; ask?: object }
interface Piece { text: string; bold?: boolean; all?: boolean }
interface Rules { sinceLine: (hits: Array<{ kind: string }>, counts?: Record<string, number>) => Piece[] | null; sinceTotal: (hits: Array<{ kind: string }>, counts?: Record<string, number>) => number; cut: (all: Item[], unseen: number, most: number) => { shown: Item[]; more: number; toOwner: boolean } }
const rules = async (): Promise<Rules> => await import(new URL('../dashboard/overview-rules.js', import.meta.url).href) as Rules;

describe('dashboard overview "And N more"', () => {
  const row = (key: string, ask = false): Item => (ask ? { key, ask: {} } : { key });
  it.each([
    ['nothing left', [row('a', true), row('b')], 0, 0, false],
    ['only problems left', [row('a', true), row('b'), row('c')], 0, 1, false],
    ['a message for the owner left', [row('a'), row('b'), row('c', true)], 0, 1, true],
    ['messages for the owner not listed', [row('a')], 4, 4, true],
  ])('%s', async (_, all, unseen, more, toOwner) => {
    const found = (await rules()).cut(all, unseen, 2);
    expect(found).toEqual({ shown: all.slice(0, 2), more, toOwner });
  });
});

describe('dashboard overview "Since you left"', () => {
  it.each([
    ['the three kinds and the rest', ['pivot'], { pivot: 1, blocker: 2, decision: 1, none: 40, question: 6 }, '1 decision, 2 blockers, 1 pivot and 46 other messages.', '46 other messages', 4],
    ['more decisions than the list holds', ['decision'], { decision: 120 }, '120 decisions.', undefined, 120],
    ['one other message', ['decision'], { decision: 1, none: 1 }, '1 decision and 1 other message.', '1 other message', 1],
    ['none of the kinds', [], { status: 46 }, '46 messages, no decision, pivot or blocker.', '46 messages', 0],
    ['a broker that counts nothing', ['decision', 'blocker', 'pivot'], undefined, '1 decision, 1 blocker and 1 pivot.', undefined, 3],
    ['nothing at all', [], {}, undefined, undefined, 0],
  ])('says %s', async (_, kinds, counts, said, link, total) => {
    const hits = kinds.map((kind) => ({ kind }));
    const pieces = (await rules()).sinceLine(hits, counts);
    expect((await rules()).sinceTotal(hits, counts)).toBe(total);
    expect(pieces?.map((p) => p.text).join('')).toBe(said);
    expect(pieces?.find((p) => p.all)?.text).toBe(link);
  });
});
