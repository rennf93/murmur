import { describe, expect, it } from 'vitest';

// The SVG export-charts.js draws from the numbers.
const charts = await import(new URL('../dashboard/export-charts.js', import.meta.url).href) as {
  daysSvg: (days: Array<{ day: string; fresh: number | null }>, since: string | null, theme?: string) => string;
  dayRows: (days: Array<{ day: string; fresh: number | null }>, since: string | null) => object[];
  partsSvg: (rows: Array<{ label: string; value: number | null; note?: string }>, theme?: string, width?: number) => string;
};
const texts = (svg: string): string[] => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1] as string);
const bars = (svg: string): string[] => [...svg.matchAll(/<rect x="8"[^>]*width="([\d.]+)"/g)].map((m) => m[1] as string);

describe('a chart', () => {
  it('has a row for each part, the largest bar across it, and a negative one in its own color', () => {
    const svg = charts.partsSvg([{ label: 'a', value: 2000 }, { label: 'b', value: -1000 }, { label: 'c', value: 0 }, { label: 'd', value: null }]);
    expect(texts(svg)).toEqual(['a', '2,000', 'b', '-1,000', 'c', '0', 'd', 'not reported']);
    expect(bars(svg)).toEqual(['864.0', '432.0']);
    expect(svg).toContain('class="c-less" fill="#a8501a"');
  });

  it('takes more rows than a call takes arguments', () => {
    const svg = charts.partsSvg(Array.from({ length: 150_000 }, () => ({ label: 'a', value: 1 })));
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  it('puts a value under a label that leaves it no room beside it', () => {
    const rows = [{ label: 'x'.repeat(46), value: 123_456_789 }, { label: 'a', value: 1 }];
    const at = (width: number): number[] => [...charts.partsSvg(rows, 'light', width).matchAll(/<text[^>]* y="(\d+)"/g)].map((m) => Number(m[1]));
    const [label, value, next] = at(360);
    expect(value! - label!).toBeGreaterThanOrEqual(14);
    expect(next!).toBeGreaterThan(value!);
    expect(at(880)[0]).toBe(at(880)[1]);
  });

  it('escapes its labels and drops what XML does not allow', () => {
    const svg = charts.partsSvg([{ label: '<a b="c">&\'\0\u0001\uD800\u{1F600}', value: 1 }]);
    expect(texts(svg)[0]).toBe('&lt;a b=&quot;c&quot;&gt;&amp;&#39;\uFFFD\uFFFD\uFFFD\u{1F600}');
  });

  it('says so when there is nothing to draw', () => {
    expect(texts(charts.partsSvg([]))).toEqual(['nothing counted yet']);
  });

  it.each([['light', '#ffffff'], ['dark', '#111318'], ['mauve', '#ffffff'], ['constructor', '#ffffff']])('takes the colors of the theme %s', (theme, ground) => {
    expect(charts.partsSvg([], theme)).toContain('<rect width="880" height="48" class="c-bg" fill="' + ground + '"/>');
  });

  it('gives the narrow rows of the days, each with why it has no number', () => {
    const days = [{ day: '2026-12-22', fresh: 3 }, { day: '2026-12-21', fresh: null }, { day: '2026-12-19', fresh: null }];
    expect(charts.dayRows(days, '2026-12-20')).toEqual([{ label: '2026-12-22', value: 3, note: 'not reported' },
      { label: '2026-12-21', value: null, note: 'not reported' }, { label: '2026-12-19', value: null, note: 'not counted' }]);
    expect(charts.dayRows(days.slice(1, 2), null)[0]).toMatchObject({ note: 'not counted' });
  });

  it('is 880 wide with larger letters, and as narrow as asked', () => {
    const rows = [{ label: 'a', value: 1 }];
    expect(charts.partsSvg(rows)).toMatch(/width="880"[^>]*font-size="16"/);
    expect(bars(charts.partsSvg(rows))).toEqual(['864.0']);
    expect(charts.partsSvg(rows, 'light', 360)).toMatch(/width="360"[^>]*font-size="12"/);
  });
});

// Days from 2026-12-01 on; null is a day without a number.
const month = (values: Array<number | null>, from = Date.UTC(2026, 11, 1)): Array<{ day: string; fresh: number | null }> =>
  values.map((fresh, i) => ({ day: new Date(from + i * 86_400_000).toISOString().slice(0, 10), fresh }));
const columns = (svg: string): Array<{ x: number; height: number }> =>
  [...svg.matchAll(/<rect class="day c-bar" fill="#\w+" x="([\d.]+)" y="[\d.]+" width="[\d.]+" height="([\d.]+)"/g)].map((m) => ({ x: Number(m[1]), height: Number(m[2]) }));
const under = (svg: string, kind: string): string[] => [...svg.matchAll(new RegExp('<text class="' + kind + ' c-\\w+"[^>]*>([^<]*)</text>', 'g'))].map((m) => m[1] as string);

describe('the chart of the days', () => {
  it('has a column a day, the oldest left, a scale, and the highest day labelled', () => {
    const svg = charts.daysSvg(month([10, 20, 0], Date.UTC(2026, 10, 30)), '2026-11-01');
    const [a, b] = columns(svg);
    expect(columns(svg)).toHaveLength(2);
    expect(a!.x).toBeLessThan(b!.x);
    expect(b!.height).toBeCloseTo(a!.height * 2);
    expect(under(svg, 'scale')).toEqual(['20', '15', '10', '5', '0']);
    expect(under(svg, 'top')).toEqual(['20']);
    expect(under(svg, 'date')).toEqual(['30', '1', '2']);
    expect(under(svg, 'month')).toEqual(['Nov', 'Dec']);
    expect(svg).toContain('width="880"');
  });

  it('names the year of a month that is not the last day\'s', () => {
    expect(under(charts.daysSvg(month([1, 1], Date.UTC(2025, 11, 31)), null), 'month')).toEqual(['Dec 2025', 'Jan']);
  });

  it.each([[1, 1], [7, 7], [31, 8], [90, 9], [400, 10]])('labels %i days with %i day numbers, the last one among them', (n, labels) => {
    const days = month(Array.from({ length: n }, () => 5));
    const said = under(charts.daysSvg(days, '2026-01-01'), 'date');
    expect(said).toHaveLength(labels);
    expect(said.at(-1)).toBe(String(Number(days.at(-1)!.day.slice(8))));
  });

  it('says why once over a long run without numbers, and lists below the runs too short for that', () => {
    const values = Array.from({ length: 31 }, (_, i): number | null => (i < 10 || i === 15 || i === 19 || i === 20 ? null : 5));
    const svg = charts.daysSvg(month(values), '2026-12-11');
    expect(under(svg, 'why')).toEqual(['not counted']);
    expect(under(svg, 'runs')).toEqual(['not reported: 2026-12-16, 2026-12-20 to 2026-12-21']);
  });

  it('starts a line of its own for another reason', () => {
    const svg = charts.daysSvg(month(Array.from({ length: 400 }, (_, i) => (i === 3 || i === 200 ? null : 5))), '2026-12-10');
    expect(under(svg, 'runs')).toEqual(['not counted: 2026-12-04', 'not reported: 2027-06-19']);
  });

  it('wraps a long list of such days, and grows for it', () => {
    const svg = charts.daysSvg(month(Array.from({ length: 400 }, (_, i) => (i % 2 ? 5 : null))), '2026-01-01');
    const lines = under(svg, 'runs');
    expect(lines.length).toBeGreaterThan(10);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(90);
    expect(lines.join(' ').match(/\d{4}-\d\d-\d\d/g)).toHaveLength(200);
    expect(Number(/height="([\d.]+)" viewBox/.exec(svg)![1])).toBeGreaterThan(400);
  });

  it('has only the baseline of the scale where nothing was counted', () => {
    const svg = charts.daysSvg(month([null, null, null, null, null]), null, 'dark');
    expect(under(svg, 'scale')).toEqual(['0']);
    expect(under(svg, 'top')).toEqual([]);
    expect(under(svg, 'why')).toEqual(['not counted']);
  });
});
