/* Usage: what the sessions spent, and what murmur saved or cost them. Counted when the page opens, when the period or
   the group changes and on request, never on an event: the broker needs up to 100 ms for it on a large bus. */
import { empty, h, radioGroup } from '../dom.js';
import { state } from '../state.js';
import { DATE_SHORT, SHORT, TIME, clientName, fmtN, nameOf, peerOf, plural } from '../format.js';
import { api } from '../api.js';
import { openMenu } from '../windows.js';
import { session } from '../links.js';
import { avatar } from '../people.js';
import { draw, failure, muted, restartNote, rowLink, skeleton } from '../rows.js';
import { start } from '../frame.js';
import { bars, dayTable } from '../usage-chart.js';

const KEPT_AS = 'murmur-usage';
const view = { days: 14, group: null, sort: 'fresh', table: false };
try { Object.assign(view, JSON.parse(sessionStorage.getItem(KEPT_AS))); } catch (_) { /* private mode */ }
const keep = () => { try { sessionStorage.setItem(KEPT_AS, JSON.stringify(view)); } catch (_) { /* private mode */ } };

let host = null;
let body = null;
let data = null;
let failed = null;
let countedAt = 0;
let asked = 0;
let renders = 0;
let drawn = false;

/** Characters become tokens here and nowhere else: an estimate, and every number made this way says so. */
const tokens = (chars) => Math.round(chars / 4);
const LONG_AGO = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' });
const dateOf = (day) => (day.slice(0, 4) === String(new Date().getFullYear()) ? DATE_SHORT : LONG_AGO).format(new Date(day + 'T00:00'));
const dayAfter = (day) => new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
/** null is what nobody reported, and never a zero. */
const num = (n) => (n == null ? muted('Not reported') : h('span', { class: 'num', title: fmtN(n), text: SHORT.format(n) }));
const sum = (list) => list.reduce((a, b) => (b == null ? a : (a || 0) + b), null);
const net = (left) => left.lookup + left.card + left.shortened - left.own;

async function count() {
  const mine = ++asked;
  keep();
  const qs = '?days=' + view.days + (view.group ? '&group=' + encodeURIComponent(view.group) : '');
  try {
    const found = await api('/api/usage' + qs);
    if (mine !== asked) return;
    data = found;
    failed = null;
    countedAt = Date.now();
  } catch (e) {
    if (mine !== asked) return;
    failed = e;
  }
  paint();
}

const panel = (title, extra, ...kids) => h('section', { class: 'panel', 'aria-label': title },
  h('div', { class: 'panel-h' }, h('h2', { text: title }), h('span', { class: 'spacer' }), extra), ...kids);
const estimate = () => h('span', { class: 'badge', text: 'Estimate' });
const how = (text) => h('details', { class: 'how' }, h('summary', { 'data-k': 'how:' + text.slice(0, 8), text: 'How this is counted' }), h('p', { text }));

function tile(label, value, kind, line) {
  return h('div', { class: 'kpi' }, h('small', { text: label }), h('b', null, value),
    h('span', null, h('em', { class: 'badge ' + (kind === 'Measured' ? 'ok' : ''), text: kind }), ' ', h('span', { class: 'kpi-say', text: line })));
}
function tiles() {
  const n = tokens(net(data.left));
  return h('div', { class: 'kpis' },
    tile('New tokens', num(sum(data.days.map((d) => d.fresh))), 'Measured', 'Read or written for the first time'),
    tile('Read again from cache', num(sum(data.days.map((d) => d.cached))), 'Measured', 'Re-read at every step, priced lower'),
    tile('Read through murmur', num(tokens(data.served.chars)), 'Estimate', 'What murmur put in front of your sessions'),
    n < 0 ? tile('Added by murmur', num(-n), 'Estimate', 'murmur cost more tokens than it left out')
      : tile('Left out by murmur', num(n), 'Estimate', 'Tokens not read, after murmur\'s own text'));
}

function chartPanel() {
  const swap = h('button', { type: 'button', class: 'text-btn', 'data-k': 'table', 'aria-pressed': String(view.table),
    text: view.table ? 'Show as chart' : 'Show as table', onclick: () => { view.table = !view.table; keep(); paint(); } });
  const el = panel('New tokens per day', [h('span', { class: 'badge ok', text: 'Measured' }), swap], h('div', { class: 'panel-b' },
    view.table ? dayTable(data.days, data.since, dateOf, num) : bars(data.days, data.since, dateOf, (n) => SHORT.format(n), !drawn),
    how('Each session reports the token counts its own CLI writes down. Only numbers leave the session, never text. '
      + 'Subagents count toward the session that started them.')));
  el.classList.add('u-days');
  return el;
}

function barRow(label, value, max, line, cls) {
  const width = (Math.abs(value) / max) * 100;
  return h('div', { class: 'sv' + (value < 0 ? ' neg' : '') + (cls ? ' ' + cls : '') },
    h('div', { class: 'sv-l' }, h('b', { text: label }), h('span', { class: 'num', text: (value < 0 ? '-' : '') + SHORT.format(Math.abs(value)) })),
    h('i', { 'aria-hidden': 'true', style: { width: width + '%' } }), line ? h('small', { text: line }) : null);
}
function leftPanel() {
  const { left } = data;
  const rows = [['Lookups', tokens(left.lookup), 'Read one question and its replies instead of the last 50 messages'],
    ['One-line cards', tokens(left.card), 'fyi and status arrive as their first line'],
    ['Shortened messages', tokens(left.shortened), 'Only the first 4,000 characters are sent'],
    ['murmur itself', -tokens(left.own), 'Its headers, reminders and tool descriptions']];
  const total = tokens(net(left));
  const max = Math.max(1, Math.abs(total), ...rows.map((r) => Math.abs(r[1])));
  const said = total < 0 ? 'murmur added ' + SHORT.format(-total) + ' more than it left out' : 'Net left out';
  return panel('Left out by murmur', estimate(), h('div', { class: 'panel-b u-left' },
    rows.map(([label, value, line]) => barRow(label, value, max, line)), barRow(said, total, max, null, 'net'),
    how('murmur knows how many characters it served and how many the full text had. The difference, divided by 4, is the estimate '
      + 'in tokens. It can go below zero in a quiet week, and then this page says so.')));
}

function otherPanel() {
  const { other, since } = data;
  if (!other) {
    return panel('The same conversations, other ways', estimate(), h('div', { class: 'panel-b' },
      h('p', { class: 'muted', text: 'This comparison starts with the first full day of counting, ' + dateOf(dayAfter(since)) + '.' })));
  }
  const rows = [['With murmur', other.murmur, 'Pushes, cards and lookups, as served', 'me'],
    ['Every message in full, once to each reader', other.once, 'The least any tool could do. No lookups, no way to find anything again'],
    ['A shared log, last 50 messages read each time', other.last50, 'What agents do with a shared file or chat'],
    ['The whole conversation read each time', other.whole, 'A ceiling that no session reaches. A few very long threads make up most of it']];
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return panel('The same conversations, other ways', estimate(), h('div', { class: 'panel-b' },
    h('p', { class: 'muted', text: 'Since ' + dateOf(other.since) + ', the first full day of counting. Fewer tokens is better.' }),
    rows.map(([label, chars, line, cls]) => h('div', { class: 'cmp' + (cls ? ' ' + cls : '') },
      h('div', null, h('b', { text: label }), h('small', { text: line })),
      h('div', { class: 'cmp-b' }, h('i', { 'aria-hidden': 'true', style: { width: Math.max(0.6, (chars / max) * 80) + '%' } }),
        num(tokens(chars)))))));
}

const SORTS = [['fresh', 'New'], ['cached', 'From cache'], ['chars', 'Through murmur'], ['left', 'Left out'], ['handle', 'Name']];
const byName = (a, b) => a.handle.localeCompare(b.handle);
/** The largest first, what nobody reported last. */
const sorted = (rows) => [...rows].sort(view.sort === 'handle' ? byName
  : (a, b) => (b[view.sort] ?? -Infinity) - (a[view.sort] ?? -Infinity) || byName(a, b));

function chip(key, text, label, items) {
  return h('button', { type: 'button', class: 'chip', 'data-k': key, 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onclick: (e) => openMenu(e.currentTarget, items(), { label }) }, text);
}
const groupChip = () => chip('group', view.group ? '@' + view.group : 'Any group', 'Group', () => [null, ...state.groups.map((g) => g.name)]
  .map((g) => ({ label: g || 'Any group', checked: view.group === g, run: () => { view.group = g; count(); } })));
const sortChip = () => chip('sort', 'Sort: ' + SORTS.find((s) => s[0] === view.sort)[1], 'Sort by', () => SORTS
  .map(([id, label]) => ({ label, checked: view.sort === id, run: () => { view.sort = id; keep(); paint(); } })));

function sessionRow(s) {
  const peer = peerOf(s.handle);
  const cell = (label, ...kids) => h('td', { 'data-l': label, class: label === 'Model' ? null : 'r' }, kids);
  // On a phone there is no heading row, so the value itself says it is an estimate.
  const estimated = (label, chars) => cell(label, h('span', null, num(tokens(chars)), h('span', { class: 'u-est muted', text: ' estimate' })));
  const row = h('tr', null,
    h('td', { class: 'who-cell' }, h('div', { class: 'who' }, avatar(s.handle, '', peer?.presence), h('div', null,
      h('a', { class: 'who-name', href: session(s.handle), 'data-k': 's:' + s.handle }, h('span', { class: 'clip', text: nameOf(s.handle) })),
      h('small', { class: 'clip', text: clientName(s.client) || 'Unknown client' })))),
    cell('Model', s.model ? s.model : muted('Not reported')), cell('New', num(s.fresh)), cell('From cache', num(s.cached)),
    estimated('Through murmur', s.chars), estimated('Left out', s.left));
  return rowLink(row, session(s.handle));
}
function sessionPanel() {
  const th = (text, cls) => h('th', { class: cls || null, scope: 'col' }, text);
  const table = () => h('table', { class: 'tbl' }, h('thead', null, h('tr', null, th('Session'), th('Model'), th('New', 'r'), th('From cache', 'r'),
    th('Through murmur (estimate)', 'r'), th('Left out (estimate)', 'r'))), h('tbody', null, sorted(data.sessions).map(sessionRow)));
  return panel('By session', [h('span', { class: 'num muted', text: fmtN(data.sessions.length) }), sortChip(), groupChip()],
    data.sessions.length ? h('div', { class: 'u-sessions' }, table())
      : h('p', { class: 'rows-none', text: view.group ? 'Nothing counted for @' + view.group + ' in this period.' : 'Nothing counted in this period.' }));
}

function countedLine() {
  const since = data.since ? ' Counting since ' + dateOf(data.since) + ': nothing earlier is in these numbers.' : '';
  return h('p', { class: 'u-counted muted' }, (failed ? 'murmur cannot be reached. ' : '') + 'Counted at ' + TIME.format(countedAt) + '.' + since
    + (view.group ? ' Only the ' + plural(data.sessions.length, 'session', 'sessions') + ' of @' + view.group + '.' : '') + ' ',
  h('button', { type: 'button', class: 'text-btn', 'data-k': 'again', text: 'Count again', onclick: () => count() }));
}

function content() {
  if (!data) return failed ? failure(failed, count) : skeleton();
  if (data.days === null) return restartNote();
  if (data.since === null) {
    return h('div', { class: 'panel' }, empty('chart', 'Nothing counted yet', 'Numbers are only counted from the day the new broker runs.',
      { label: 'Count again', run: () => count() }));
  }
  return [countedLine(), tiles(), h('div', { class: 'two' }, chartPanel(), leftPanel()), otherPanel(), sessionPanel()];
}
function paint() {
  host.classList.toggle('away', !!(failed && data));
  draw(body, String(++renders), content);
  if (data?.since) drawn = true;
}

start({
  id: 'usage',
  open(main) {
    host = main;
    body = h('div', { class: 'u-body' });
    const periods = radioGroup([{ label: '7 days', value: 7 }, { label: '14 days', value: 14 }, { label: 'All', value: 0 }], view.days,
      (v) => { view.days = v; count(); }, 'Period', 'seg2');
    main.replaceChildren(h('div', { class: 'page-in' }, h('div', { class: 'ph' }, h('div', { class: 'ph-t' },
      h('p', { text: 'What your sessions spend, and what murmur saves or costs them.' })), periods), body));
    paint();
    return count();
  },
  refresh() {},
});
