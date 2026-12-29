import { describe, expect, it } from 'vitest';

interface P { x: number; y: number }
const s = await import(new URL('../dashboard/strands.js', import.meta.url).href) as {
  sidesOf: (items: Array<{ key: string; h: number }>, kept: Map<string, number>) => Map<string, number>;
  place: (items: Array<{ key: string; h: number; side: number }>, o: { start: number; stagger: number; gap: number }) => { tops: Map<string, number>; height: number };
  lanes: (count: number, width?: number, step?: number) => number[];
  strand: (from: P, lane: number, to: P, o: { neck: number; turn: number }) => string;
  tassel: (from: P, key: string, count: number, k?: number) => string[];
};
const items = (...hs: number[]): Array<{ key: string; h: number }> => hs.map((h, i) => ({ key: 't' + String(i), h }));

describe('the strands of the tree', () => {
  it.each<[string, Array<[string, number]>, number[], number[]]>([
    ['each new one on the shorter side', [], [50, 90, 30, 20], [-1, 1, -1, -1]],
    ['a kept one where it was, the new one opposite', [['t0', 1], ['t1', 1]], [50, 50, 50], [1, 1, -1]],
  ])('hang %s', (_, kept, heights, sides) => {
    const got = s.sidesOf(items(...heights), new Map(kept));
    expect(items(...heights).map((it) => got.get(it.key))).toEqual(sides);
  });

  it('stand one below the other on their side, the right side lower', () => {
    const placed = s.place([{ key: 'a', h: 40, side: -1 }, { key: 'b', h: 90, side: 1 }, { key: 'c', h: 10, side: -1 }], { start: 60, stagger: 20, gap: 5 });
    expect([[...placed.tops], placed.height]).toEqual([[['a', 60], ['b', 80], ['c', 105]], 170]);
  });

  it.each<[number, number, number[]]>([[0, 48, []], [3, 48, [12, 8, 4]], [7, 12, [12, 12, 12, 8, 8, 4, 4]]])(
    'run %i in lanes of a bundle %i px wide, the first to leave outermost', (count, width, offsets) => {
      expect(s.lanes(count, width)).toEqual(offsets);
    });

  it.each<[string, number, string]>([
    ['with room', 200, 'M0 0C0 42 10 18 10 60L10 150C10 180 46 200 100 200'],
    ['in little room', 40, 'M0 0C0 14 10 6 10 20L10 20C10 32 46 40 100 40'],
  ])('curve from a point into a knot %s', (_, y, path) => {
    expect(s.strand({ x: 0, y: 0 }, 10, { x: 100, y }, { neck: 60, turn: 50 })).toBe(path);
  });

  it.each([[3, 3], [75, 14], [0, 0]])('make a tassel of %i threads with %i ends, the same every time', (count, ends) => {
    const made = s.tassel({ x: 5, y: 5 }, 'g:api', count);
    expect([made.length, made.every((d) => d.startsWith('M5 5C'))]).toEqual([ends, true]);
    expect(s.tassel({ x: 5, y: 5 }, 'g:api', count)).toEqual(made);
  });

  it('make a tassel twice as big where the text is', () => {
    const ends = (k: number): number[] => s.tassel({ x: 0, y: 0 }, 'g:api', 3, k).flatMap((d) => d.slice(5).split(/[ C]/).slice(-2).map(Number));
    expect(ends(2)).toEqual(ends(1).map((n) => n * 2));
  });
});
