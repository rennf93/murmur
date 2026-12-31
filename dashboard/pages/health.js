/* Health: is anything stuck, full or refused. */
import { h, icon, rolls, sk, skRow } from '../dom.js';
import { brokerAway } from '../api.js';
import { onRedraw, state } from '../state.js';
import { PAGE, TABLE, downloadBtn } from '../download.js';
import { SESSION_SAYS, ago, fmtN, machineOf, momentOf, nameOf, peerOf, plural, rel } from '../format.js';
import { chat, session, sessions, withAsked } from '../links.js';
import { healthSoon } from '../store.js';
import { avatar, personItem, plusBtn } from '../people.js';
import { archive, live, setRepaint } from '../session-actions.js';
import { OLD, draw, landAt, none, restartNote, rowLink, tileLink, tileNum } from '../rows.js';
import { why } from '../explain.js';
import { queuedRow, refusedRow, waitRow } from '../health-rows.js';
import { start } from '../frame.js';

const START = 'murmur serve --daemon';
const SAID = { duplicate: ['repeat', 'repeats'], rate_limited: ['too fast', 'too fast'], cap_inbox: ['to a full inbox', 'to full inboxes'],
  owner_starts: ['only you start', 'only you start'] };

/** The parts of the document, filled when the answer is in. */
let parts = null;

/** "3 days", "2 hours": how long the broker has run. */
function lasted(ms) {
  const minutes = Math.max(1, Math.floor(ms / 60000));
  if (minutes < 60) return plural(minutes, 'minute', 'minutes');
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? plural(hours, 'hour', 'hours') : plural(Math.floor(hours / 24), 'day', 'days');
}
const ABOUT = {
  broker: ['Broker', 'The one program that holds the bus and delivers the messages.',
    'The time is how long it has run since its last start. Choose it to see the machine it runs on.'],
  machines: ['Machines', 'Every machine with a session on this bus, and the one that holds it.', 'Choose a machine below to see its sessions.'],
  undelivered: ['Waiting to be delivered', 'Messages pushed to sessions that have not reached them yet.',
    'They are kept until they do. Your own inbox is not counted.'],
  refused: ['Refused', 'Sends and replies a limit turned down since the broker started.', 'A refused row below says what to do.'],
  waiting: ['Who is waiting on whom',
    'A session paused until it gets a reply, or a question, action or blocker of the last day still unread after five minutes.',
    'Paused ones come first, then the oldest. Open a row to see the question and who has answered.'],
  near: ['Close to a limit', 'Sessions with 150 or more messages still on their way to them. At 200, new messages to one are refused.',
    'It goes down as the session takes them in, or when you clear them on its page.'],
};
/** The sheet of each panel, as export-tables.js titles it. */
const SHEETS = { waiting: 'Who is waiting', near: 'Close to a limit', machines: 'Machines', undelivered: 'Waiting to be delivered', refused: 'Refused' };
const tableBtn = (key) => downloadBtn(key === 'waiting' ? 'the list of who is waiting' : 'the ' + SHEETS[key] + ' list', TABLE,
  async (read, ctx) => read.only(await read.health(ctx), SHEETS[key]));
const COUNTS = { waiting: 'Sessions that wait for a reply', near: 'Sessions close to the limit', machines: 'Machines on this bus',
  undelivered: 'Messages still on their way', refused: 'Refused since the broker started' };
/** `to` is the panel the tile leads to, `spot` the place in it when that is not its heading. */
function number(key, to, spot = () => parts.panels[to].head) {
  const [label, ...lines] = ABOUT[key];
  const value = tileNum('#hl-' + to, () => landAt(spot()));
  const line = h('span');
  const name = tileLink(label, '#hl-' + to, () => landAt(spot()));
  return { node: h('div', { class: 'kpi' }, h('small', null, name, why(label, ...lines)), h('b', null, value), line), value, line };
}
function setNumber(k, key, value, line) {
  k.value.textContent = value;
  k.line.textContent = line;
  rolls(k.value, key);
}
function panel(key, title, explain, note) {
  const count = h('span', { class: 'num', tip: COUNTS[key] });
  const body = h('div', { class: 'panel-rows' });
  const said = note ? h('span', { class: 'muted map-note', text: note }) : null;
  const head = h('h2', { id: 'hl-' + key, text: title, tabindex: '-1' });
  return { count, body, said, head, node: h('section', { class: 'panel', 'aria-label': title },
    h('div', { class: 'panel-h' }, head, why(title, ...explain), count, h('span', { class: 'spacer' }), said, tableBtn(key)), body) };
}
/** Only the last ones are kept, so with more refused the breakdown says which it covers. */
function refusedBy({ total, last }) {
  const by = Object.entries(SAID).flatMap(([code, [one, many]]) => {
    const n = last.filter((r) => r.code === code).length;
    return n ? [fmtN(n) + ' ' + (n === 1 ? one : many)] : [];
  }).join(', ');
  return by && total > last.length ? 'Of the last ' + fmtN(last.length) + ': ' + by : by;
}
function paintNumbers(a, down) {
  const { broker, machines, undelivered, refused } = parts.numbers;
  broker.node.classList.toggle('bad', down);
  setNumber(broker, 'hl-broker', down ? 'Not running' : 'Running', (down ? '' : lasted(a.now - a.startedAt) + ', ') + 'version ' + a.version);
  setNumber(machines, 'hl-machines', fmtN(a.machines.length), a.machines.map((m) => m.name).join(', '));
  const u = a.undelivered;
  setNumber(undelivered, 'hl-undelivered', fmtN(u.messages), u.sessions ? 'across ' + plural(u.sessions, 'session', 'sessions') : 'nothing is queued');
  setNumber(refused, 'hl-refused', fmtN(a.refused.total), refusedBy(a.refused) || 'since the broker started');
}
/** The first `most` rows and, until it is pressed, a row that opens the rest where they are. */
function upTo(name, list, most, row) {
  if (parts.open.has(name) || list.length <= most) return list.map(row);
  return [...list.slice(0, most).map(row), h('button', { type: 'button', class: 'att att-more', 'data-k': 'all', tip: 'List the rest here', onclick: () => {
    parts.open.add(name);
    paint();
    // The button went: the focus goes to the first row it brought, or to what that row opens.
    const first = parts.panels[name].body.children[most];
    (first.querySelector('a') || first.querySelector('button') || first).focus();
  } }, 'Show all ' + fmtN(list.length))];
}
function paintWaiting(a) {
  const { waiting } = parts.panels;
  waiting.count.textContent = fmtN(a.waitingTotal);
  const more = a.waitingTotal - a.waiting.length;
  const open = parts.open.has('waiting');
  draw(waiting.body, JSON.stringify([a.waiting, more, open, state.peers.length]), () => (a.waiting.length
    ? upTo('waiting', a.waiting, 8, waitRow).concat(more > 0 && (open || a.waiting.length <= 8)
      ? [h('p', { class: 'lead muted', text: 'And ' + fmtN(more) + ' more.' })] : [])
    : [none('Nobody is waiting on anybody.')]));
}
/** Open, and Archive for a session that is away. The owner's own row has neither, and leads to what waits in Chat. */
function nearRow(s) {
  const p = peerOf(s.handle);
  const own = s.handle === state.owner;
  const to = own ? chat() : session(s.handle);
  const row = h('div', { class: 'att' }, avatar(s.handle),
    h('a', { class: 'att-t', href: to, 'data-k': 'n:' + s.handle, tip: own ? 'See what waits for you in Chat' : SESSION_SAYS }, h('b',
      { text: own ? 'You' : nameOf(s.handle) }),
      h('small', { text: fmtN(s.backlog) + ' of ' + fmtN(s.limit) + ' messages waiting' })),
    h('span', { class: 'fill', 'aria-hidden': 'true' }, h('i', { style: { width: Math.min(100, (s.backlog / s.limit) * 100) + '%' } })),
    own || !p || live(p) ? null : h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'a' + s.handle,
      'aria-label': 'Archive ' + nameOf(s.handle), tip: 'Hide this session from the lists', onclick: () => archive([s.handle]) }, 'Archive'),
    own ? null : h('a', { class: 'btn btn-outline btn-s', href: to, 'data-k': 'o' + s.handle,
      'aria-label': 'Open ' + nameOf(s.handle), tip: SESSION_SAYS }, 'Open'));
  return rowLink(row, to);
}
function paintNear(a) {
  const { near } = parts.panels;
  const list = a.near.sessions;
  near.count.textContent = fmtN(list.length);
  draw(near.body, JSON.stringify(list.map((s) => [s, s.handle === state.owner, peerOf(s.handle)?.presence, peerOf(s.handle)?.stopped])),
    () => (list.length ? [...list.map(nearRow), h('p', { class: 'lead muted', text: 'At the limit, new messages to a session are refused. '
      + 'It goes down as the session takes them in, or when you clear them on its page.' })] : [none('Nothing is close to a limit.')]));
}
function paintRefused(a) {
  const { refused } = parts.panels;
  const { last, total } = a.refused;
  refused.count.textContent = fmtN(total);
  refused.said.textContent = total > last.length ? 'The last ' + fmtN(last.length) : 'Since the broker started';
  draw(refused.body, JSON.stringify([last, parts.open.has('refused'), state.peers.length]),
    () => (last.length ? upTo('refused', last, 6, refusedRow) : [none('Nothing was refused.')]));
}
/** The broker's own machine is running whether or not a session on it was heard. */
function heard(m) {
  if (!m.heardAt) return m.bus ? 'running now' : 'not yet';
  return rel(m.heardAt) === 'now' ? 'just now' : ago(m.heardAt);
}
function machineRow(m) {
  const on = state.peers.filter((p) => !p.isOwner && live(p) && p.machine === m.name).map((p) => p.handle);
  const when = m.heardAt ? 'heard ' + heard(m) : heard(m);
  const sub = m.bus ? 'Holds the bus, ' + when : m.heardAt ? 'Heard ' + heard(m) : 'Not heard yet';
  const to = withAsked(sessions(), { machine: machineOf(m.name) });
  const row = h('div', { class: 'att mach' }, h('span', { class: 'att-i' }, icon('screen', 's')),
    h('a', { class: 'att-t', href: to, 'data-k': 'm:' + m.name, tip: 'Show the sessions on this machine' }, h('b', { text: m.name }), h('small',
      { text: sub })),
    h('span', { class: 'stack' }, on.slice(0, 4).map((x) => avatar(x)),
      on.length > 4 ? plusBtn(on.length - 4, 'Sessions', () => on.map(personItem), 'more') : null),
    h('span', { class: 'muted num', tip: 'Sessions running there now', text: fmtN(m.live) + ' live' }));
  return rowLink(row, to);
}
function paintQueued(a) {
  const { undelivered } = parts.panels;
  const { list, sessions: total, messages } = a.undelivered;
  undelivered.count.textContent = fmtN(messages);
  const more = list ? total - list.length : 0;
  draw(undelivered.body, JSON.stringify([list, total, parts.open.has('undelivered'), state.peers.map((p) => [p.handle, p.presence, p.stopped])]), () => {
    // An older broker counts them and does not list them.
    if (!list) return [none(OLD)];
    if (!list.length) return [none('Nothing is waiting to be delivered.')];
    return upTo('undelivered', list, 6, queuedRow).concat(more > 0 && (parts.open.has('undelivered') || list.length <= 6)
      ? [h('p', { class: 'lead muted', text: 'And ' + plural(more, 'more session', 'more sessions') + '.' })] : []);
  });
}
function paintMachines(a) {
  const { machines } = parts.panels;
  machines.count.textContent = fmtN(a.machines.length);
  draw(machines.body, JSON.stringify([a.machines.map((m) => ({ ...m, heardAt: heard(m) })),
    state.peers.map((p) => [p.handle, p.machine, p.presence])]), () => a.machines.map(machineRow));
}
/** Broker away, or of another version: what to run, above everything. */
function paintTop(a, down) {
  const other = !down && a && a.version !== null && a.version !== a.dashboard;
  const sig = down ? 'down' : other ? 'version ' + a.version : '';
  draw(parts.top, sig, () => {
    if (down) return [restartNote('The broker is not running. Noticed ' + momentOf(parts.downSince) + '. Start it with:', START)];
    return other ? [restartNote('The broker still runs ' + a.version + '. Restart it to use everything on this page.')] : [];
  });
}
function paint() {
  if (!parts) return;
  const a = state.health;
  const down = (state.healthError && brokerAway(state.healthError));
  parts.downSince = down ? parts.downSince || Date.now() + state.skew : 0;
  parts.host.classList.toggle('broker-away', down);
  parts.save.hidden = !a || a.version === null;
  if (a && a.version === null) {
    parts.wait.replaceChildren(restartNote());
    parts.all.hidden = true;
    return;
  }
  paintTop(a, down);
  if (!a) {
    // Nothing to show yet: once the request has failed, no skeleton either; the note above says why when the broker is away.
    if (state.healthError) parts.wait.replaceChildren(...(down ? [] : [h('p', { class: 'note-l', text: state.healthError.message })]));
    return;
  }
  parts.wait.replaceChildren();
  parts.all.hidden = false;
  paintNumbers(a, down);
  paintWaiting(a);
  paintNear(a);
  paintQueued(a);
  paintRefused(a);
  paintMachines(a);
}
function build() {
  const numbers = { broker: number('broker', 'machines', () => parts.panels.machines.body.querySelector('.att-t')),
    machines: number('machines', 'machines'), undelivered: number('undelivered', 'undelivered'),
    refused: number('refused', 'refused') };
  const explain = (key) => ABOUT[key].slice(1);
  const panels = { waiting: panel('waiting', 'Who is waiting on whom', explain('waiting')), near: panel('near', 'Close to a limit', explain('near')),
    machines: panel('machines', 'Machines', explain('machines')),
    undelivered: panel('undelivered', 'Waiting to be delivered', explain('undelivered')),
    refused: panel('refused', 'Refused messages', explain('refused'), 'Since the broker started') };
  panels.waiting.node.classList.add('tiled');
  panels.waiting.body.classList.add('tiles');
  const col = (...of) => h('div', { class: 'col' }, of.map((p) => p.node));
  const all = h('div', { class: 'hl-all', hidden: true }, h('div', { class: 'kpis' }, Object.values(numbers).map((k) => k.node)),
    panels.waiting.node, h('div', { class: 'duo' }, col(panels.near, panels.machines), col(panels.undelivered, panels.refused)));
  return { numbers, panels, all, open: new Set(), top: h('div', { class: 'hl-top' }), wait: h('div', { class: 'ov-wait' }), downSince: 0 };
}
/* A refusal sends no event, and with the broker away nothing arrives: the frame's ten seconds ask again. */
function refresh() {
  healthSoon();
  paint();
}
setRepaint(() => { healthSoon(); paint(); });
onRedraw('health', paint);
onRedraw('people', paint);
start({
  id: 'health',
  every: 4000,
  asks: ['status', 'inbox'],
  open(host) {
    parts = Object.assign(build(), { host, save: downloadBtn('the health page', PAGE, (read, ctx) => read.health(ctx)) });
    host.replaceChildren(h('div', { class: 'page-in' },
      h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'Is everything being delivered, and is anyone stuck?' })), parts.save),
      parts.top, parts.wait, parts.all));
    setTimeout(() => {
      if (parts.all.hidden && !parts.wait.childElementCount && !state.healthError) {
        parts.wait.replaceChildren(h('div', { class: 'panel' }, sk('100%', '4rem'), skRow(), skRow()));
      }
    }, 150);
    paint();
  },
  refresh,
});
