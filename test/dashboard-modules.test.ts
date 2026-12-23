import { describe, expect, it } from 'vitest';

const DIR = new URL('../dashboard/', import.meta.url);

describe('dashboard redraws', () => {
  it('reach whoever draws the part, in the order they registered, and nobody is fine', async () => {
    const { onRedraw, redraw } = await import(new URL('state.js', DIR).href) as {
      onRedraw: (part: string, fn: (value: string) => void) => void;
      redraw: (part: string, value: string) => void;
    };
    const seen: string[] = [];
    redraw('nobody', 'a');
    onRedraw('foot', (value) => seen.push('first ' + value));
    onRedraw('foot', (value) => seen.push('second ' + value));
    redraw('foot', 'b');
    expect(seen).toEqual(['first b', 'second b']);
  });
});
