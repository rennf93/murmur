/* Health: is anything stuck, full or refused. */
import { h, rolls, sk, skRow } from '../dom.js';
import { brokerAway } from '../api.js';
import { onRedraw, state } from '../state.js';
import { ago, fmtN, momentOf, nameOf, peerOf, plural, rel, timeEl } from '../format.js';
import { session, thread } from '../links.js';
import { healthSoon } from '../store.js';
import { avatar } from '../people.js';
import { archive, live, setRepaint } from '../session-actions.js';
import { clip, draw, restartNote } from '../rows.js';
import { start } from '../frame.js';

const START = 'murmur serve --daemon';
const REASONS = {
  duplicate: () => 'Same message sent twice within a minute',
  rate_limited: () => 'More than 20 messages in a minute',
  // Only who was full is named: an older broker says only whom it was for, which is enough when that is one.
  cap_inbox: ({ to, full }) => {
    const names = full?.length ? full : to.length === 1 ? to : null;
    return (names ? names.map(nameOf).join(', ') : 'A recipient') + ' had 200 messages waiting';
  },
};
const SAID = { duplicate: ['repeat', 'repeats'], rate_limited: ['too fast', 'too fast'], cap_inbox: ['to a full inbox', 'to full inboxes'] };

/** The parts of the document, filled when the answer is in. */
let parts = null;

const who = (handle) => (handle === state.owner ? 'you' : nameOf(handle));
const none = (text) => h('p', { class: 'lead muted', text });
/** "3 days", "2 hours": how long the broker has run. */
function lasted(ms) {
  const minutes = Math.max(1, Math.floor(ms / 60000));
  if (minutes < 60) return plural(minutes, 'minute', 'minutes');
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? plural(hours, 'hour', 'hours') : plural(Math.floor(hours / 24), 'day', 'days');
}
function number(label) {
  const value = h('b');
  const line = h('span');
  return { node: h('div', { class: 'kpi' }, h('small', { text: label }), value, line), value, line };
}
function setNumber(k, key, value, line) {
  k.value.textContent = value;
  k.line.textContent = line;
  rolls(k.value, key);
}
function panel(title, note) {
  const count = h('span', { class: 'num' });
  const body = h('div', { class: 'panel-rows' });
  const said = note ? h('span', { class: 'muted map-note', text: note }) : null;
  return { count, body, said, node: h('section', { class: 'panel', 'aria-label': title },
    h('div', { class: 'panel-h' }, h('h2', { text: title, tabindex: '-1' }), count, h('span', { class: 'spacer' }),
      said), body) };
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
function waitRow(w) {
  const subject = (w.subject || '(no subject)') + (w.paused ? ', paused until answered' : '');
  const line = nameOf(w.from) + ' waits for ' + w.on.map(who).join(', ');
  return h('div', { class: 'att' }, avatar(w.from),
    h('div', { class: 'att-t' }, h('b', { title: line, text: line }), h('small', { title: subject, text: subject })),
    h('span', { class: 'muted' }, timeEl(w.since, 'num')),
    h('a', { class: 'btn btn-outline btn-s', href: thread(w.threadId, w.messageId), 'data-k': 'w' + w.messageId,
      'aria-label': 'Open: ' + subject }, 'Open'));
}
function paintWaiting(a) {
  const { waiting } = parts.panels;
  waiting.count.textContent = fmtN(a.waitingTotal);
  const more = a.waitingTotal - a.waiting.length;
  draw(waiting.body, JSON.stringify([a.waiting, more, state.peers.length]), () => (a.waiting.length
    ? a.waiting.map(waitRow).concat(more > 0 ? [h('p', { class: 'lead muted', text: 'And ' + fmtN(more) + ' more.' })] : [])
    : [none('Nobody is waiting on anybody.')]));
}
/** Open, and Archive for a session that is away. The owner's own row has neither. */
function nearRow(s) {
  const p = peerOf(s.handle);
  const own = s.handle === state.owner;
  return h('div', { class: 'att' }, avatar(s.handle),
    h('div', { class: 'att-t' }, h('b', { title: s.handle, text: own ? 'You' : nameOf(s.handle) }),
      h('small', { text: fmtN(s.backlog) + ' of ' + fmtN(s.limit) + ' messages waiting' })),
    own || !p || live(p) ? null : h('button', { type: 'button', class: 'btn btn-ghost btn-s', 'data-k': 'a' + s.handle,
      'aria-label': 'Archive ' + nameOf(s.handle), onclick: () => archive([s.handle]) }, 'Archive'),
    own ? null : h('a', { class: 'btn btn-outline btn-s', href: session(s.handle), 'data-k': 'o' + s.handle,
      'aria-label': 'Open ' + nameOf(s.handle) }, 'Open'));
}
function paintNear(a) {
  const { near } = parts.panels;
  const list = a.near.sessions;
  near.count.textContent = fmtN(list.length);
  draw(near.body, JSON.stringify(list.map((s) => [s, s.handle === state.owner, peerOf(s.handle)?.presence])),
    () => (list.length ? list.map(nearRow) : [none('Nothing is close to a limit.')]));
}
const cell = (label, ...kids) => h('td', { 'data-l': label }, ...kids);
const table = (heads, rows) => h('div', { class: 'tw' }, h('table', { class: 'tbl' },
  h('thead', null, h('tr', null, heads.map(([text, cls]) => h('th', { class: cls || null, scope: 'col', text })))), h('tbody', null, rows)));
function paintRefused(a) {
  const { refused } = parts.panels;
  const { last, total } = a.refused;
  refused.count.textContent = fmtN(total);
  refused.said.textContent = total > last.length ? 'The last ' + fmtN(last.length) : 'Since the broker started';
  draw(refused.body, JSON.stringify(last), () => [last.length ? table([['When'], ['From'], ['To'], ['Why']], last.map((r) =>
    h('tr', null, h('td', { text: momentOf(r.at) }), cell('From', clip(nameOf(r.from))), cell('To', clip(r.to.map(nameOf).join(', '))),
      cell('Why', REASONS[r.code] ? REASONS[r.code](r) : r.code))))
    : none('Nothing was refused.')]);
}
/** The broker's own machine is running whether or not a session on it was heard. */
function heard(m) {
  if (!m.heardAt) return m.bus ? 'running now' : 'not yet';
  return rel(m.heardAt) === 'now' ? 'just now' : ago(m.heardAt);
}
function paintMachines(a) {
  const { machines } = parts.panels;
  machines.count.textContent = fmtN(a.machines.length);
  draw(machines.body, JSON.stringify([a.machines.map((m) => [m, m.heardAt && ago(m.heardAt)])]), () => [
    table([['Machine'], ['Live sessions', 'r'], ['Last heard', 'r']], a.machines.map((m) => h('tr', null,
      h('td', null, h('b', null, clip(m.name)), m.bus ? h('span', { class: 'muted', text: ' holds the bus' }) : null),
      h('td', { class: 'r', 'data-l': 'Live sessions', text: fmtN(m.live) }),
      h('td', { class: 'r', 'data-l': 'Last heard', text: heard(m) }))))]);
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
  paintRefused(a);
  paintMachines(a);
}
function build() {
  const numbers = { broker: number('Broker'), machines: number('Machines'), undelivered: number('Waiting to be delivered'), refused: number('Refused') };
  const panels = { waiting: panel('Who is waiting on whom'), near: panel('Close to a limit'),
    refused: panel('Refused messages', 'Since the broker started'), machines: panel('Machines') };
  const all = h('div', { class: 'hl-all', hidden: true }, h('div', { class: 'kpis' }, Object.values(numbers).map((k) => k.node)),
    h('div', { class: 'two' }, panels.waiting.node, panels.near.node), panels.refused.node, panels.machines.node);
  return { numbers, panels, all, top: h('div', { class: 'hl-top' }), wait: h('div', { class: 'ov-wait' }), downSince: 0 };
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
    parts = Object.assign(build(), { host });
    host.replaceChildren(h('div', { class: 'page-in' },
      h('div', { class: 'ph' }, h('div', { class: 'ph-t' }, h('p', { text: 'Is everything being delivered, and is anyone stuck?' }))),
      parts.top, parts.wait, parts.all));
    setTimeout(() => {
      if (parts.all.hidden && !parts.wait.childElementCount && !state.healthError) {
        parts.wait.replaceChildren(h('div', { class: 'panel' }, sk('100%', '64px'), skRow(), skRow()));
      }
    }, 150);
    paint();
  },
  refresh,
});
