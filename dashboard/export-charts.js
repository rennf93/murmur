/* The charts of an export, drawn from the numbers as SVG. Each row is a label, its value and a bar: readable at any width, for any number of days. */

const THEMES = {
  light: { bg: '#ffffff', fg: '#16181d', muted: '#5c606b', bar: '#3448b4', less: '#a8501a' },
  dark: { bg: '#111318', fg: '#f1f2f5', muted: '#b4b8c2', bar: '#8ea0f5', less: '#e9a066' },
};
const WIDE = 360;
const ROW = 34;
// What XML does not allow at all, not even as a reference.
const BAD = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const xml = (v) => String(v).replace(BAD, '\uFFFD').replace(/[&<>"']/g, (c) => ENTITY[c]);
const said = new Intl.NumberFormat('en-US');

/** A page that shows the chart may set --chart-bg and the rest; a file of its own gets the theme's colors. */
const paint = (theme, name) => 'style="fill:var(--chart-' + name + ',' + THEMES[Object.hasOwn(THEMES, theme) ? theme : 'light'][name] + ')"';

/** rows: { label, value: number or null, note? }. A negative value gets the other color. */
export function partsSvg(rows, theme = 'light') {
  const top = rows.reduce((most, r) => Math.max(most, Math.abs(r.value ?? 0)), 1);
  const height = Math.max(1, rows.length) * ROW + 8;
  const drawn = rows.map((r, i) => {
    const y = 8 + i * ROW;
    const value = r.value === null ? r.note || 'not reported' : said.format(r.value);
    const wide = r.value ? Math.max(1, (Math.abs(r.value) / top) * (WIDE - 16)) : 0;
    return '<text x="8" y="' + (y + 10) + '" ' + paint(theme, 'fg') + '>' + xml(r.label) + '</text>'
      + '<text x="' + (WIDE - 8) + '" y="' + (y + 10) + '" text-anchor="end" ' + paint(theme, r.value === null ? 'muted' : 'fg') + '>'
      + xml(value) + '</text>'
      + (wide ? '<rect x="8" y="' + (y + 16) + '" width="' + wide.toFixed(1) + '" height="8" rx="2" '
        + paint(theme, r.value < 0 ? 'less' : 'bar') + '/>' : '');
  });
  if (!rows.length) drawn.push('<text x="8" y="26" ' + paint(theme, 'muted') + '>nothing counted yet</text>');
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + WIDE + '" height="' + height + '" viewBox="0 0 ' + WIDE + ' ' + height
    + '" font-family="system-ui,sans-serif" font-size="12" role="img">'
    + '<rect width="100%" height="100%" ' + paint(theme, 'bg') + '/>' + drawn.join('') + '</svg>';
}
/** New tokens per day, in the order given. A day without a number says why: before counting began, or nobody reported it. */
export function daysSvg(days, since, theme = 'light') {
  return partsSvg(days.map((d) => ({ label: d.day, value: d.fresh, note: !since || d.day < since ? 'not counted' : 'not reported' })), theme);
}
