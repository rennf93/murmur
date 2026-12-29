/* Usage: what the sessions spent, and what murmur saved or cost them. Counted when the page opens, when what it shows
   changes and on request, never on an event: the broker needs up to 100 ms for it on a large bus. */
import { empty, h, radioGroup } from '../dom.js';
import { onRedraw, state } from '../state.js';
import { MEASURED_SAYS, ESTIMATE_SAYS, SESSION_SAYS, DATE_SHORT, SHORT, TIME, clientName, fmtN, nameOf, nameTip, peerOf, plural } from '../format.js';
import { api } from '../api.js';
import { CHART_SAYS, PAGE, PICTURE, TABLE, downloadBtn } from '../download.js';
import { copyBtn, openMenu } from '../windows.js';
import { asked, session, usage, withAsked } from '../links.js';
import { avatar } from '../people.js';
import { clip, draw, failure, groupOf, landAt, layoutSwitch, muted, none, restartNote, rowLink, skeleton, tileLink, tileNum } from '../rows.js';
import { prefs } from '../prefs.js';
import { behind } from '../usage-behind.js';
import { why } from '../explain.js';
import { start } from '../frame.js';
import { bars, dayTable } from '../usage-chart.js';
import { sheet, tokens, usageSums } from '../usage-sums.js';
import { sum, ways } from '../usage-ways.js';
import { leadLine, storyPanel } from '../usage-story.js';

const view = { days: 14, group: null, session: null, sort: 'fresh', table: false, day: null };

let host = null;
let body = null;
let save = null;
/** The answers on screen: period for the chart, data for the rest (the chosen day's, else the same one). */
let period = null;
let data = null;
let dayShown = null;
/** The address of the numbers in data. */
let shown = null;
let failed = null;
let countedAt = 0;
let latest = 0;
let renders = 0;
let drawn = false;
let faced = false;
let sessionsHead = null;
let leftHead = null;

const LONG_AGO = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' });
const dateOf = (day) => (day.slice(0, 4) === String(new Date().getFullYear()) ? DATE_SHORT : LONG_AGO).format(new Date(day + 'T00:00'));
const dayAfter = (day) => new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
/** The days the numbers on screen are of, as words. */
const span = () => (dayShown ? dateOf(dayShown) : dateOf(period.days[0].day) + ' to ' + dateOf(period.days.at(-1).day));
/** null is what nobody reported, and never a zero. */
const num = (n, what = 'tokens', when = span()) => (n == null ? muted('Not reported')
  : h('span', { class: 'num', tip: fmtN(Math.abs(n)) + ' ' + (n < 0 ? 'tokens added' : what) + ', ' + when, text: SHORT.format(n) }));

/** A day that is one: written as the broker writes it, and in the calendar. */
const isDay = (d) => /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
function readView() {
  const a = asked();
  view.days = a.days === '7' ? 7 : a.days === 'all' ? 0 : 14;
  view.session = a.session || null;
  view.group = (!view.session && a.group) || null;
  view.sort = SORTS.some(([id]) => id === a.sort) ? a.sort : 'fresh';
  view.table = a.view === 'table';
  view.day = a.day && isDay(a.day) ? a.day : null;
}
/** The address of this view with `change` made; what is as the page opens is left out. */
function address(change = {}) {
  const v = { ...view, ...change };
  return withAsked(usage(), { days: v.days === 14 ? null : v.days || 'all', group: v.group, session: v.session, sort: v.sort === 'fresh' ? null : v.sort,
    view: v.table ? 'table' : null, day: v.day });
}
const say = () => history.replaceState(history.state, '', address());
function change(to) {
  Object.assign(view, to);
  say();
  paint();
}
/** Another period, group, session or day: the old numbers stay until the new ones are in. */
function show(to) {
  change(to);
  return count();
}
const pick = (day) => show({ day: day === view.day ? null : day });

async function count() {
  const mine = ++latest;
  const day = view.day;
  // A group that is not there is no filter.
  if (view.group && state.groups.length && !groupOf(view.group)) change({ group: null });
  const query = (more) => String(new URLSearchParams({ days: view.days, ...(view.group ? { group: view.group } : {}),
    ...(view.session ? { session: view.session } : {}), ...more }));
  const of = (more) => api('/api/usage?' + query(more));
  const asking = { query: query(day ? { day } : {}), days: view.days, group: view.group, narrow: !!(day || view.session) };
  try {
    const [all, one] = await Promise.all([of({}), day ? of({ day }) : null]);
    if (mine !== latest) return;
    period = all;
    data = one || all;
    dayShown = day;
    shown = asking;
    failed = null;
    countedAt = Date.now();
  } catch (e) {
    if (mine !== latest) return;
    failed = e;
  }
  paint();
}

/** An export holds the period, group, session and day on screen, the sessions in their order. A broker that knows the period only
    has no sessions of a day. */
const readUsage = (read, ctx, day = dayShown) => read.usage(ctx, { days: view.days, group: view.group, session: view.session, day },
  data.sessions && sorted(data.sessions).map((s) => s.handle));
const tableBtn = (what, title) => downloadBtn(what, TABLE, async (read, ctx) => read.only(await readUsage(read, ctx), title));
/** A chart as the command draws it. table: the sheet of its numbers, where the same button saves that too. */
// The one with a table is of the days, which are the period's: it asks for no day.
const chartBtn = (what, chart, table) => downloadBtn(what, table ? [...TABLE, ...PICTURE] : PICTURE, async (read, ctx, as) =>
  read.only(await readUsage(read, ctx, table ? null : dayShown), PICTURE.includes(as) ? chart : table), { subs: CHART_SAYS });
const panel = (title, explain, extra, ...kids) => h('section', { class: 'panel', 'aria-label': title },
  h('div', { class: 'panel-h' }, h('h2', { text: title, tabindex: '-1' }), explain, h('span', { class: 'spacer' }), extra), ...kids);
const estimate = () => h('span', { class: 'badge', tip: ESTIMATE_SAYS, text: 'Estimate' });

function tile(label, value, kind, line, explain, to) {
  const about = why(label, ...explain);
  // A panel may carry the same title: this key keeps the focus on the tile's own button.
  about.setAttribute('data-k', 'why:kpi:' + label);
  // With the keys held, so that a Cmd-click still opens a tab.
  // The number is a link of its own.
  const through = (e) => !e.target.closest('a') && e.target.closest('.num, .badge')
    && e.currentTarget.querySelector('.kpi-go').dispatchEvent(new MouseEvent('click', e));
  return h('div', { class: 'kpi', onclick: through }, h('small', null, tileLink(label, to.href, to.go), about), h('b', null, tileNum(to.href, to.go, value)),
    h('span', null, h('em', { class: 'badge ' + (kind === 'Measured' ? 'ok' : ''), tip: kind === 'Measured' ? MEASURED_SAYS : ESTIMATE_SAYS, text: kind }),
      ' ', h('span', { class: 'kpi-say', text: line })));
}
const bySort = (sort) => ({ href: address({ sort }), go: () => { change({ sort }); landAt(sessionsHead); } });
function tiles() {
  const { fresh, left: n } = usageSums(data);
  const toLeft = { href: address(), go: () => landAt(leftHead) };
  return h('div', { class: 'kpis' },
    tile('New tokens', num(fresh, 'new tokens'), 'Measured', 'Read or written for the first time', ['Tokens your sessions read or wrote for the first time, '
      + 'as their CLIs report them.', 'A day nobody reported is not counted as zero.'], bySort('fresh')),
    tile('Read again from cache', num(sum(data.days.map((d) => d.cached)), 'tokens from cache'), 'Measured', 'Re-read at every step, priced lower',
      ['Tokens the model read again from its cache, as the CLIs report them.', 'They are priced lower than new tokens.'], bySort('cached')),
    tile('Read through murmur', num(tokens(data.served.chars), 'tokens through murmur'), 'Estimate', 'What murmur put in front of your sessions',
      ['Everything murmur put in front of your sessions: messages, cards, lookups and its own notes.', 'Counted in characters, four to a token.'],
      bySort('chars')),
    n < 0 ? tile('Added by murmur', num(-n, 'tokens added'), 'Estimate', 'murmur cost more tokens than it left out',
      ['murmur\'s own text was more than what it left out.', 'The panel Left out by murmur shows the parts.'], toLeft)
      : tile('Left out by murmur', num(n, 'tokens left out'), 'Estimate', 'Tokens not read, after murmur\'s own text',
        ['What your sessions did not have to read, minus the text murmur added.', 'Its panel shows the parts.'], toLeft));
}

function chartPanel() {
  const swap = h('button', { type: 'button', class: 'text-btn', 'data-k': 'table', 'aria-pressed': String(view.table),
    text: view.table ? 'Show as chart' : 'Show as table',
    tip: 'The same numbers, ' + (view.table ? 'as bars' : 'as a list of days'), onclick: () => change({ table: !view.table }) });
  const chosen = { chosen: view.day, pick };
  const was = body.querySelector('.u-scroll');
  const el = panel('New tokens per day', why('New tokens per day', 'Each session reports the token counts its own CLI writes down. '
    + 'Only numbers leave the session, never text.', 'Subagents count toward the session that started them. Choose a day to see it alone.'),
  [h('span', { class: 'badge ok', tip: MEASURED_SAYS, text: 'Measured' }), swap, copyBtn('daily numbers', () => sheet([['Day', 'New', 'From cache'],
    ...period.days.toReversed().map((d) => [d.day, d.fresh, d.cached])])),
  chartBtn('the daily numbers', 'New tokens per day', 'Tokens per day')], h('div', { class: 'panel-b' },
    view.table ? dayTable(period.days, period.since, dateOf, num, chosen)
      : bars(period.days, period.since, dateOf, (n) => SHORT.format(n), { animate: !drawn, was, ...chosen })));
  el.classList.add('u-days');
  return el;
}

/** Opens what is behind a number of the ones on screen. */
const opener = (name, cls, ...kids) => behind(name, { ...shown, data, counted: countedAt, here: address(),
  to: (handle) => address({ session: handle, group: null }) }, cls, ...kids);
const bar = (width) => h('i', { 'aria-hidden': 'true', style: { width: width + '%' } });
function barRow(name, label, value, max, line, cls) {
  return h('div', { class: 'sv' + (value < 0 ? ' neg' : '') + (cls ? ' ' + cls : '') }, opener(name, 'sv-b',
    h('span', { class: 'sv-l' }, h('b', { text: label }), h('span', { class: 'num',
      tip: fmtN(Math.abs(value)) + (value < 0 ? ' tokens added, ' : ' tokens, ') + span(),
      text: (value < 0 ? '-' : '') + SHORT.format(Math.abs(value)) })),
    value ? bar((Math.abs(value) / max) * 100) : null, line ? h('small', { text: line }) : null));
}
function leftPanel() {
  const { left } = data;
  const rows = [['lookup', 'Lookups', tokens(left.lookup), 'Read one question and its replies instead of the last 50 messages'],
    ['card', 'One-line cards', tokens(left.card), 'fyi and status arrive as their first line'],
    ['shortened', 'Shortened messages', tokens(left.shortened), 'Only the first 4,000 characters are sent'],
    ['own', 'murmur itself', -tokens(left.own), 'Its headers, reminders and tool descriptions']];
  const total = usageSums(data).left;
  const max = Math.max(1, Math.abs(total), ...rows.map((r) => Math.abs(r[2])));
  const said = total < 0 ? 'murmur added ' + SHORT.format(-total) + ' more than it left out' : 'Net left out';
  const el = panel('Left out by murmur', why('Left out, part by part', 'murmur knows how many characters it served and how many the full '
    + 'text had. The difference, divided by 4, is the estimate in tokens.', 'It can go below zero in a quiet week, and then this page says so. '
    + 'Choose a row to see what is behind it.'),
  [estimate(), chartBtn('the chart of what was left out', 'Left out by murmur, part by part (tokens, estimate)')], h('div', { class: 'panel-b u-left' },
    rows.map(([name, label, value, line]) => barRow(name, label, value, max, line)), barRow('net', said, total, max, null, 'net')));
  leftHead = el.querySelector('h2');
  return el;
}

const otherWhy = () => why('The same conversations, other ways', 'What the messages that reached your sessions would have cost other ways, '
  + 'counted from the stored text.', 'Reading and writing are both counted.', 'What only you received is not counted. Choose a row to see what is behind it.');
function otherPanel() {
  const { other, since } = data;
  if (!other) {
    return panel('The same conversations, other ways', otherWhy(), estimate(), h('div', { class: 'panel-b' },
      none(dayShown ? 'The comparison is made over a period, not one day.'
        : 'This comparison starts with the first full day of counting, ' + dateOf(dayAfter(since)) + '.')));
  }
  // An older broker does not count what was written.
  const { written, copied } = other;
  const wrote = (n) => (n == null ? '' : ', ' + SHORT.format(tokens(n)) + ' written');
  const read = (chars) => SHORT.format(tokens(chars)) + ' read';
  // What stands under the label of each way, and the look of its row.
  const under = {
    murmur: [read(other.murmur) + wrote(written) + ': pushes, cards and lookups, and each message once', 'me'],
    once: [read(other.once) + wrote(copied) + '. The least it could be: no lookups, nothing found again'],
    last50: ['What agents do with a shared file or chat'],
    whole: ['A ceiling that no session reaches. A few very long threads make up most of it'],
  };
  const rows = ways(other).map(([name, label, chars]) => [name, label, chars, ...under[name]]);
  const max = Math.max(1, ...rows.map((r) => r[2]));
  return panel('The same conversations, other ways', otherWhy(), [estimate(),
    chartBtn('the chart of other ways', 'The same conversations, other ways (tokens, estimate)')], h('div', { class: 'panel-b' },
    h('p', { class: 'muted', text: 'Since ' + dateOf(other.since) + (other.since === dayAfter(since) ? ', the first full day of counting' : '')
      + '. Fewer tokens is better.' }),
    rows.map(([name, label, chars, line, cls]) => h('div', { class: 'cmp' + (cls ? ' ' + cls : '') }, opener(name, 'cmp-btn',
      h('span', null, h('b', { text: label }), h('small', { text: line })),
      h('span', { class: 'cmp-b' }, bar(Math.max(0.6, (chars / max) * 80)), num(tokens(chars), 'tokens', 'since ' + dateOf(other.since))))))));
}

const SORTS = [['fresh', 'New'], ['cached', 'From cache'], ['chars', 'Through murmur'], ['left', 'Left out'], ['handle', 'Name']];
const byName = (a, b) => a.handle.localeCompare(b.handle);
/** The largest first, what nobody reported last. */
const sorted = (rows) => [...rows].sort(view.sort === 'handle' ? byName
  : (a, b) => (b[view.sort] ?? -Infinity) - (a[view.sort] ?? -Infinity) || byName(a, b));

function chip(key, text, label, items, tip) {
  return h('button', { type: 'button', class: 'chip', 'data-k': key, 'aria-haspopup': 'menu', 'aria-expanded': 'false', tip,
    onclick: (e) => openMenu(e.currentTarget, items(), { label }) }, text);
}
const groupChip = () => chip('group', view.group ? '@' + view.group : 'Any group', 'Group', () => [null, ...state.groups.map((g) => g.name)]
  // A group and one session are not combined: choosing one leaves the other.
  .map((g) => ({ label: g || 'Any group', checked: view.group === g, run: () => show({ group: g, session: null }) })), 'Show the sessions of one group');
const sortChip = () => chip('sort', 'Sort: ' + SORTS.find((s) => s[0] === view.sort)[1], 'Sort by', () => SORTS
  .map(([id, label]) => ({ label, checked: view.sort === id, run: () => change({ sort: id }) })), 'Change the order of the sessions');

/** The row of the session already shown leads on to its own page. */
const sessionTo = (s) => (view.session ? session(s.handle) : address({ session: s.handle, group: null }));
function sessionWho(s) {
  return h('div', { class: 'who' }, avatar(s.handle, '', peerOf(s.handle)?.presence), h('div', null,
    h('a', { class: 'who-name', href: sessionTo(s), 'data-k': 's:' + s.handle, tip: nameTip(s.handle) || (view.session ? null : 'Show this session alone') },
      clip(nameOf(s.handle))),
    h('small', { class: 'clip', text: clientName(s.client) || 'Unknown client' })));
}
const modelOf = (s) => (s.model ? clip(s.model) : muted('Not reported'));
function sessionRow(s) {
  const cell = (label, ...kids) => h('td', { 'data-l': label, class: label === 'Model' ? null : 'r' }, kids);
  // On a phone there is no heading row, so the value itself says it is an estimate.
  const estimated = (label, chars, what) => cell(label, h('span', null, num(tokens(chars), what), h('span', { class: 'u-est muted', text: ' estimate' })));
  const row = h('tr', null, h('td', { class: 'who-cell' }, sessionWho(s)),
    cell('Model', modelOf(s)), cell('New', num(s.fresh, 'new tokens')), cell('From cache', num(s.cached, 'tokens from cache')),
    estimated('Through murmur', s.chars, 'tokens through murmur'), estimated('Left out', s.left, 'tokens left out'));
  return rowLink(row, sessionTo(s));
}
function sessionCard(s) {
  const fact = (label, value) => [h('dt', { text: label }), h('dd', null, value)];
  const card = h('article', { class: 'panel card-box' }, h('div', { class: 'card-h' }, sessionWho(s)), h('dl', { class: 'card-facts' },
    fact('Model', modelOf(s)), fact('New', num(s.fresh, 'new tokens')), fact('From cache', num(s.cached, 'tokens from cache')),
    fact('Through murmur (estimate)', num(tokens(s.chars), 'tokens through murmur')),
    fact('Left out (estimate)', num(tokens(s.left), 'tokens left out'))));
  return rowLink(card, sessionTo(s));
}
function sessionTable(list) {
  const th = (text, cls) => h('th', { class: cls || null, scope: 'col' }, text);
  return h('div', { class: 'u-sessions' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, th('Session'), th('Model'), th('New', 'r'),
    th('From cache', 'r'), th('Through murmur (estimate)', 'r'), th('Left out (estimate)', 'r'))), h('tbody', null, list.map(sessionRow))));
}
function sessionList() {
  if (!data.sessions.length) return none(nothing());
  const list = sorted(data.sessions);
  return prefs.layout.usage === 'cards' ? h('div', { class: 'card-grid' }, list.map(sessionCard)) : sessionTable(list);
}
const sessionSheet = () => sheet([['Session', 'Model', 'New', 'From cache', 'Through murmur (estimate)', 'Left out (estimate)'],
  ...sorted(data.sessions).map((s) => [s.handle, s.model, s.fresh, s.cached, tokens(s.chars), tokens(s.left)])]);
function sessionPanel() {
  const box = h('div', null, sessionList());
  const el = panel('By session', why('By session', 'One row for each session that read or reported something in the time shown.',
    'Choose a row to see that session alone.'), [h('span', { class: 'num muted', tip: 'Sessions listed below', text: fmtN(data.sessions.length) }),
      sortChip(), groupChip(),
    layoutSwitch('usage', box, () => box.replaceChildren(sessionList())), data.sessions.length
      ? [copyBtn('session numbers', sessionSheet), tableBtn('the session numbers', 'By session')] : null], box);
  sessionsHead = el.querySelector('h2');
  return el;
}
const nothing = () => 'Nothing counted' + (view.group ? ' for @' + view.group : view.session ? ' for ' + nameOf(view.session) : '')
  + (dayShown ? ' on ' + dateOf(dayShown) : ' in this period') + '.';

function countedLine() {
  const since = data.since ? ' Counting since ' + dateOf(data.since) + ': nothing earlier is in these numbers.' : '';
  return h('p', { class: 'u-counted muted' }, (failed ? 'murmur cannot be reached. ' : '') + 'Counted at ' + TIME.format(countedAt) + '.' + since
    + (view.group ? ' Only the ' + plural(data.sessions.length, 'session', 'sessions') + ' of @' + view.group + '.' : '') + ' ',
  h('button', { type: 'button', class: 'text-btn', 'data-k': 'again', text: 'Count again', tip: 'Read the numbers again', onclick: () => count() }));
}

function whoHead(handle) {
  const peer = peerOf(handle);
  faced = !!peer;
  return h('div', { class: 'u-who' }, avatar(handle, '', peer?.presence), h('h2', { text: nameOf(handle) }),
    h('a', { class: 'btn btn-outline btn-s', href: session(handle), 'data-k': 'open', tip: SESSION_SAYS, text: 'Open session' }),
    h('a', { class: 'btn btn-ghost btn-s', href: address({ session: null }), 'data-k': 'allsessions', tip: 'Show every session again', text: 'All sessions' }));
}
function dayLine(day) {
  // The button goes with the day: the focus moves to the bar or row that was chosen.
  const whole = () => { body.querySelector('[data-k="bar:' + day + '"], [data-k="day:' + day + '"]')?.focus(); show({ day: null }); };
  return h('p', { class: 'u-day' }, h('b', { text: 'Showing ' + dateOf(day) + ' only.' }),
    h('button', { type: 'button', class: 'btn btn-outline btn-s', 'data-k': 'whole', text: 'Whole period', tip: 'Show every day again', onclick: whole }));
}
/** The assistant's own tokens, newest day first. They are in no number above: those are your sessions'. */
function assistantPanel() {
  const th = (text, cls) => h('th', { class: cls || null, scope: 'col' }, text);
  return panel('Assistant', why('Assistant', 'The tokens murmur\'s assistant used to name your threads, as the model reports them.',
    'A local model\'s are listed too, and do not count toward the daily limit.'), [h('span', { class: 'badge ok', tip: MEASURED_SAYS, text: 'Measured' })],
  h('div', { class: 'panel-b' }, h('div', { class: 'u-table', tabindex: '0', role: 'region', 'aria-label': 'Tokens of the assistant by day and model' },
    h('table', { class: 'tbl asst' }, h('thead', null, h('tr', null, th('Day'), th('Model'), th('Tokens', 'r'))),
      h('tbody', null, data.assistant.toReversed().map((r) => h('tr', null, h('td', { text: dateOf(r.day) }),
        h('td', { 'data-l': 'Model', text: r.model }),
          h('td', { 'data-l': 'Tokens', class: 'r' }, num(r.tokens, 'tokens of the assistant', dateOf(r.day))))))))));
}
function numbers() {
  if (!period) return failed ? failure(failed, count) : skeleton();
  if (period.days === null) return restartNote();
  if (period.since === null) {
    return h('div', { class: 'panel' }, empty('chart', 'Nothing counted yet', 'Numbers are only counted from the day the new broker runs.',
      { label: 'Count again', tip: 'Read the numbers again', run: () => count() }));
  }
  const day = dayShown ? [dayLine(dayShown)] : [];
  // An older broker knows the period and not one day of it.
  if (data.days === null) return [...day, restartNote(), chartPanel()];
  const story = storyPanel(data, opener, tableBtn('the murmur or SendMessage table', 'murmur or SendMessage'));
  return [countedLine(), leadLine(data, view.session), ...day, tiles(), story, h('div', { class: 'two' }, chartPanel(), leftPanel()),
    data.assistant ? assistantPanel() : null, otherPanel(), sessionPanel()];
}
const content = () => [view.session ? whoHead(view.session) : null, numbers()];
function paint() {
  // Nothing counted, or a broker that does not count: nothing to save.
  save.hidden = !(data?.days && period.since !== null);
  host.classList.toggle('away', !!(failed && data));
  draw(body, String(++renders), content);
  if (period?.since) drawn = true;
}
// The face and name of the one session may arrive after its numbers.
onRedraw('people', () => { if (period && view.session && !faced && peerOf(view.session)) paint(); });

// On the document: Safari gives a clicked bar no focus.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && view.day && !e.defaultPrevented && !document.querySelector('.layer.open, .menu')) show({ day: null });
});

start({
  id: 'usage',
  every: 4000,
  asks: ['status', 'inbox', 'groups'],
  open(main) {
    host = main;
    body = h('div', { class: 'u-body' });
    readView();
    say();
    const periods = radioGroup([{ label: '7 days', value: 7, tip: 'The last seven days' }, { label: '14 days', value: 14, tip: 'The last two weeks' },
      { label: 'All', value: 0, tip: 'Everything counted' }], view.days,
      (v) => show({ days: v, day: null }), 'Period', 'seg2');
    save = downloadBtn('usage', PAGE, (read, ctx) => readUsage(read, ctx));
    main.replaceChildren(h('div', { class: 'page-in' }, h('div', { class: 'ph' }, h('div', { class: 'ph-t' },
      h('p', { text: 'What your sessions spend, and what murmur saves or costs them.' })), h('div', { class: 'ph-btns' }, periods, save)), body));
    paint();
    return count();
  },
  refresh() {},
});
