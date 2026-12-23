import { describe, expect, it } from 'vitest';

interface Item { key: string; ask?: object }
interface Rules { cut: (all: Item[], unseen: number, most: number) => { shown: Item[]; more: number; toOwner: boolean } }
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
