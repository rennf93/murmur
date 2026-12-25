/* New tokens per day: the bars, and the same numbers as a table. */
import { h } from './dom.js';
import { fmtN } from './format.js';

const UNKNOWN = (day, since) => (day < since ? 'Not counted' : 'Nothing reported');
const said = (d, since, dateOf) => dateOf(d.day) + ': ' + (d.fresh == null ? UNKNOWN(d.day, since)
  : fmtN(d.fresh) + ' new tokens, ' + fmtN(d.cached) + ' from cache');

const MONTH = new Intl.DateTimeFormat('en', { month: 'short' });
const monthOf = (day) => MONTH.format(new Date(day + 'T00:00')) + (day.slice(0, 4) === String(new Date().getFullYear()) ? '' : ' ' + day.slice(0, 4));

/** A round number at or above the highest day, so the lines of the scale read well. */
function ceiling(n) {
  const unit = 10 ** Math.floor(Math.log10(Math.max(1, n)));
  return [1, 2, 4, 5, 8, 10].map((x) => x * unit).find((x) => x >= n) || 1;
}

/** One stop for Tab; the arrow keys walk the days. */
function walk(e) {
  const to = { ArrowLeft: e.target.previousElementSibling, ArrowRight: e.target.nextElementSibling }[e.key];
  if (!to) return;
  e.preventDefault();
  e.target.tabIndex = -1;
  to.tabIndex = 0;
  to.focus();
}

export function bars(days, since, dateOf, short, { animate, chosen, pick, was }) {
  const highest = Math.max(0, ...days.map((d) => d.fresh || 0));
  const top = ceiling(highest);
  const step = Math.ceil(days.length / 14);
  const last = days.length - 1;
  const best = days.findIndex((d) => d.fresh === highest);
  const picked = days.find((d) => d.day === chosen);
  const shown = picked || days.findLast((d) => d.fresh != null) || days[last];
  const stop = picked ? days.indexOf(picked) : last;
  // With nothing counted there is no scale to read, only the baseline.
  const mark = (q) => (highest ? short((top * q) / 4) : q ? '' : '0');
  const read = h('p', { class: 'u-read muted', 'aria-live': 'polite', text: said(shown, since, dateOf) });
  const bar = (d, i) => {
    const height = ((d.fresh || 0) / top) * 100;
    const show = () => { read.textContent = said(d, since, dateOf); };
    // A label is kept every `step` days, and on a phone every fourth of those; the last day always has one.
    const nth = (last - i) / step;
    const button = h('button', { type: 'button', class: 'bar', tabindex: i === stop ? '0' : '-1', 'aria-label': said(d, since, dateOf),
      'aria-pressed': String(d.day === chosen), 'data-k': 'bar:' + d.day, tip: said(d, since, dateOf), onclick: () => { show(); pick(d.day); },
      onfocus: show, onmouseenter: show, onkeydown: walk },
    d.fresh ? h('i', { style: { height: height + '%' } }) : null);
    // The texts are drawn by CSS, so the button's name is the whole sentence and nothing else.
    if (d.fresh && i === best) button.dataset.top = short(d.fresh);
    // The day, and under it the month: on the first label and when it changes since the label `back` days before.
    const label = (back) => Number(d.day.slice(8)) + (i < back || d.day.slice(0, 7) !== days[i - back].day.slice(0, 7) ? '\n' + monthOf(d.day) : '');
    if (Number.isInteger(nth)) button.dataset[nth % 4 ? 'more' : 'day'] = label(step);
    // A phone shows every fourth label only, so there the month is compared over that longer step.
    if (Number.isInteger(nth / 4)) button.dataset.phone = label(4 * step);
    button.style.setProperty('--i', String(i));
    button.style.setProperty('--h', height + '%');
    return button;
  };
  const plot = h('div', { class: 'u-bars', role: 'group', 'aria-label': 'New tokens per day, arrow keys move between days' }, days.map(bar));
  plot.style.minWidth = (days.length * 6) + 'px';
  const scroll = h('div', { class: 'u-scroll' }, plot);
  scroll.dataset.of = days[0].day + ' ' + days.length;
  // A redraw of the same days keeps the place the chart was scrolled to; else the newest days show.
  const left = was?.dataset.of === scroll.dataset.of ? was.scrollLeft : undefined;
  requestAnimationFrame(() => { scroll.scrollLeft = left ?? scroll.scrollWidth; });
  return h('div', { class: 'u-plot' }, h('div', { class: 'u-chart' + (animate ? ' u-draw' : '') },
    h('div', { class: 'u-scale', 'aria-hidden': 'true' }, [4, 3, 2, 1, 0].map((q) => h('span', { text: mark(q) }))), scroll), read);
}

export function dayTable(days, since, dateOf, num, { chosen, pick }) {
  const th = (text, cls) => h('th', { class: cls || null, scope: 'col' }, text);
  const cell = (label, d, value, what) => h('td', { 'data-l': label, class: 'r' },
    d.fresh == null ? h('span', { class: 'muted', text: UNKNOWN(d.day, since) }) : num(value, what, dateOf(d.day)));
  return h('div', { class: 'u-table', tabindex: '0', role: 'region', 'aria-label': 'New tokens per day as a table' },
    h('table', { class: 'tbl' }, h('thead', null, h('tr', null, th('Day'), th('New', 'r'), th('From cache', 'r'))),
      h('tbody', null, days.toReversed().map((d) => h('tr', { class: d.day === chosen ? 'on' : null, onclick: () => pick(d.day) },
        h('td', null, h('button', { type: 'button', class: 'lk', 'data-k': 'day:' + d.day, 'aria-pressed': String(d.day === chosen),
          tip: 'Show this day alone', text: dateOf(d.day) })),
        cell('New', d, d.fresh, 'new tokens'), cell('From cache', d, d.cached, 'tokens from cache'))))));
}
