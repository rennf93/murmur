import { describe, expect, it } from 'vitest';

// The SVG export-charts.js draws from the numbers.
const charts = await import(new URL('../dashboard/export-charts.js', import.meta.url).href) as {
  daysSvg: (days: Array<{ day: string; fresh: number | null }>, since: string | null, theme?: string) => string;
  partsSvg: (rows: Array<{ label: string; value: number | null; note?: string }>, theme?: string) => string;
};
const texts = (svg: string): string[] => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1] as string);
const bars = (svg: string): string[] => [...svg.matchAll(/<rect x="8"[^>]*width="([\d.]+)"/g)].map((m) => m[1] as string);

describe('a chart', () => {
  it('has a row for each part, the largest bar across it, and a negative one in its own color', () => {
    const svg = charts.partsSvg([{ label: 'a', value: 2000 }, { label: 'b', value: -1000 }, { label: 'c', value: 0 }, { label: 'd', value: null }]);
    expect(texts(svg)).toEqual(['a', '2,000', 'b', '-1,000', 'c', '0', 'd', 'not reported']);
    expect(bars(svg)).toEqual(['344.0', '172.0']);
    expect(svg).toContain('var(--chart-less,#a8501a)');
  });

  it('takes more rows than a call takes arguments', () => {
    const svg = charts.partsSvg(Array.from({ length: 150_000 }, () => ({ label: 'a', value: 1 })));
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  it('escapes its labels and drops what XML does not allow', () => {
    const svg = charts.partsSvg([{ label: '<a b="c">&\'\0\u0001\uD800\u{1F600}', value: 1 }]);
    expect(texts(svg)[0]).toBe('&lt;a b=&quot;c&quot;&gt;&amp;&#39;\uFFFD\uFFFD\uFFFD\u{1F600}');
  });

  it('says so when there is nothing to draw', () => {
    expect(texts(charts.partsSvg([]))).toEqual(['nothing counted yet']);
  });

  it.each([['light', '#ffffff'], ['dark', '#111318'], ['mauve', '#ffffff'], ['constructor', '#ffffff']])('takes the colors of the theme %s', (theme, ground) => {
    expect(charts.partsSvg([], theme)).toContain('var(--chart-bg,' + ground + ')');
  });

  it('says for a day without a number whether it was counted', () => {
    const days = [{ day: '2026-12-22', fresh: 3 }, { day: '2026-12-21', fresh: null }, { day: '2026-12-19', fresh: null }];
    expect(texts(charts.daysSvg(days, '2026-12-20'))).toEqual(['2026-12-22', '3', '2026-12-21', 'not reported', '2026-12-19', 'not counted']);
    expect(texts(charts.daysSvg(days.slice(1, 2), null, 'dark'))).toEqual(['2026-12-21', 'not counted']);
  });
});
