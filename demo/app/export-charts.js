/* The charts of an export, drawn from the numbers as SVG: columns for the days, rows of bars for parts. Wide for a page and a file, narrow for a phone. */

const THEMES = {
  light: { bg: '#ffffff', fg: '#16181d', muted: '#5c606b', bar: '#3448b4', less: '#a8501a' },
  dark: { bg: '#111318', fg: '#f1f2f5', muted: '#b4b8c2', bar: '#8ea0f5', less: '#e9a066' },
};
// The wide drawing is shown from 600 px of screen up, scaled to about two thirds there: its letters are large enough for that.
const WIDE = 880;
// What XML does not allow at all, not even as a reference.
const BAD = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const xml = (v) => String(v).replace(BAD, '\uFFFD').replace(/[&<>"']/g, (c) => ENTITY[c]);
const said = new Intl.NumberFormat('en-US');

/** The color is a plain attribute, which every program that draws SVG knows; a page that shows the chart may give the class another.
    own: a class the element already has. */
const paint = (theme, name, own = '') => 'class="' + (own ? own + ' ' : '') + 'c-' + name
  + '" fill="' + THEMES[Object.hasOwn(THEMES, theme) ? theme : 'light'][name] + '"';

const drawing = (width, height, font, theme, drawn) => '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height
  + '" viewBox="0 0 ' + width + ' ' + height + '" font-family="system-ui,sans-serif" font-size="' + font + '">'
  + '<rect width="' + width + '" height="' + height + '" ' + paint(theme, 'bg') + '/>' + drawn.join('') + '</svg>';
const text = (theme, color, x, y, value, attrs = '', own = '') =>
  '<text ' + paint(theme, color, own) + attrs + ' x="' + x.toFixed(1) + '" y="' + y + '">' + xml(value) + '</text>';

/** rows: { label, value: number or null, note? }. A negative value gets the other color. */
export function partsSvg(rows, theme = 'light', width = WIDE) {
  const [font, row] = width > 600 ? [16, 40] : [12, 34];
  const top = rows.reduce((most, r) => Math.max(most, Math.abs(r.value ?? 0)), 1);
  const drawn = [];
  let y = 8;
  for (const r of rows) {
    const value = r.value === null ? r.note || 'not reported' : said.format(r.value);
    // A label that leaves no room for its value beside it has the value on the next line.
    const under = (r.label.length + value.length) * font * 0.56 > width - 24 ? font + 4 : 0;
    drawn.push(text(theme, 'fg', 8, y + font - 2, r.label),
      text(theme, r.value === null ? 'muted' : 'fg', width - 8, y + under + font - 2, value, ' text-anchor="end"'));
    if (r.value) {
      const long = Math.max(1, (Math.abs(r.value) / top) * (width - 16));
      drawn.push('<rect x="8" y="' + (y + under + font + 4) + '" width="' + long.toFixed(1) + '" height="8" rx="2" '
        + paint(theme, r.value < 0 ? 'less' : 'bar') + '/>');
    }
    y += row + under;
  }
  if (!rows.length) drawn.push(text(theme, 'muted', 8, 26, 'nothing counted yet'));
  return drawing(width, rows.length ? y : row + 8, font, theme, drawn);
}

// Before counting began, or nobody reported it.
const why = (day, since) => (!since || day < since ? 'not counted' : 'not reported');
/** The days as rows of partsSvg, for a narrow screen, in the order given. */
export const dayRows = (days, since) => days.map((d) => ({ label: d.day, value: d.fresh, note: why(d.day, since) }));

const short = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The plot: the scale is left of it, and room is left right of it for the half of a label under the last day.
const LEFT = 60;
const SPAN = 780;
const TOP = 28;
const HIGH = 200;
const BASE = TOP + HIGH;
// What a day label needs, with a month and a year under it; a letter is at most this wide.
const APART = 84;
const LETTER = 8.5;
const LINE = 90;

/** A round number at or above the highest day, as the Usage page picks it. */
function ceiling(n) {
  const unit = 10 ** Math.floor(Math.log10(Math.max(1, n)));
  return [1, 2, 4, 5, 8, 10].map((x) => x * unit).find((x) => x >= n);
}

/** Days in a row without a number for the same reason. */
function gaps(days, since) {
  const found = [];
  days.forEach((d, i) => {
    if (d.fresh !== null) return;
    const reason = why(d.day, since);
    const last = found.at(-1);
    if (last && last.reason === reason && last.to === i - 1) last.to = i;
    else found.push({ reason, from: i, to: i });
  });
  return found;
}

/** The runs too narrow to say it themselves, as lines of words under the chart. */
function listed(days, runs) {
  const words = [];
  let reason = null;
  for (const run of runs) {
    const span = days[run.from].day + (run.to > run.from ? ' to ' + days[run.to].day : '');
    if (run.reason !== reason) words.push(run.reason + ': ' + span);
    else words.push(span);
    reason = run.reason;
  }
  const lines = [];
  for (const word of words) {
    const joined = lines.length ? lines.at(-1) + ', ' + word : word;
    // A word with a reason (the only ones with a colon) starts its own line.
    if (lines.length && !word.includes(':') && joined.length < LINE) lines[lines.length - 1] = joined;
    else lines.push(word);
  }
  return lines;
}

/** New tokens per day as columns, the oldest left. days: oldest first. The labels follow the Usage page. */
export function daysSvg(days, since, theme = 'light') {
  const highest = days.reduce((most, d) => Math.max(most, d.fresh || 0), 0);
  const top = ceiling(highest);
  const each = SPAN / Math.max(1, days.length);
  const middle = (i) => LEFT + (i + 0.5) * each;
  const wide = Math.min(48, Math.max(1, each * 0.8));
  const drawn = (highest ? [4, 3, 2, 1, 0] : [0]).map((q) => {
    const y = BASE - (q / 4) * HIGH;
    return '<rect x="' + LEFT + '" y="' + y + '" width="' + SPAN + '" height="1" ' + paint(theme, 'muted') + ' opacity="0.3"/>'
      + text(theme, 'muted', LEFT - 6, y + 5, short.format((top * q) / 4), ' text-anchor="end"', 'scale');
  });
  days.forEach((d, i) => {
    if (!d.fresh) return;
    const high = (d.fresh / top) * HIGH;
    drawn.push('<rect ' + paint(theme, 'bar', 'day') + ' x="' + (middle(i) - wide / 2).toFixed(1) + '" y="' + (BASE - high).toFixed(1)
      + '" width="' + wide.toFixed(1) + '" height="' + high.toFixed(1) + '"/>');
  });
  const best = highest ? days.findIndex((d) => d.fresh === highest) : -1;
  if (best >= 0) {
    const label = short.format(highest);
    drawn.push(text(theme, 'fg', Math.max(LEFT + (label.length * LETTER) / 2, middle(best)), BASE - (highest / top) * HIGH - 6, label,
      ' text-anchor="middle"', 'top'));
  }
  // A label every `step` days, counted back from the last day, which always has one.
  const step = Math.max(1, Math.ceil(APART / each));
  const year = days.at(-1)?.day.slice(0, 4);
  days.forEach((d, i) => {
    if ((days.length - 1 - i) % step) return;
    drawn.push(text(theme, 'muted', middle(i), BASE + 20, Number(d.day.slice(8)), ' text-anchor="middle"', 'date'));
    if (i >= step && d.day.slice(0, 7) === days[i - step].day.slice(0, 7)) return;
    const named = MONTHS[Number(d.day.slice(5, 7)) - 1] + (d.day.slice(0, 4) === year ? '' : ' ' + d.day.slice(0, 4));
    drawn.push(text(theme, 'muted', middle(i), BASE + 40, named, ' text-anchor="middle"', 'month'));
  });
  const below = [];
  for (const run of gaps(days, since)) {
    const room = (run.to - run.from + 1) * each;
    if (room >= run.reason.length * LETTER + 4) {
      drawn.push(text(theme, 'muted', LEFT + run.from * each + room / 2, BASE - 8, run.reason, ' text-anchor="middle"', 'why'));
    } else {
      below.push(run);
    }
  }
  const lines = listed(days, below);
  lines.forEach((line, i) => drawn.push(text(theme, 'muted', 8, BASE + 66 + i * 22, line, '', 'runs')));
  return drawing(WIDE, BASE + 50 + (lines.length ? lines.length * 22 + 8 : 0), 16, theme, drawn);
}
