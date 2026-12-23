/* Health: is anything stuck, full or refused. */
import { h, icon, rolls, sk, skRow } from '../dom.js';
import { brokerAway } from '../api.js';
import { onRedraw, state } from '../state.js';
import { ago, fmtN, momentOf, nameOf, peerOf, plural, rel, timeEl } from '../format.js';
import { session, thread } from '../links.js';
import { healthSoon } from '../store.js';
import { avatar, personItem, plusBtn } from '../people.js';
import { archive, live, setRepaint } from '../session-actions.js';
import { draw, restartNote } from '../rows.js';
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
  const line = (w.from === state.owner ? 'You wait for ' : nameOf(w.from) + ' waits for ') + w.on.map(who).join(', ');
  return h('div', { class: 'att' }, avatar(w.from),
    h('div', { class: 'att-t' }, h('b', { title: line, text: line }), h('small', { title: subject, text: subject })),
    h('span', { class: 'muted' }, timeEl(w.since, 'num')),
    h('a', { class: 'btn btn-outline btn-s', href: thread(w.threadId, w.messageId), 'data-k': 'w' + w.messageId,
      'aria-label': 'Open: ' + subject }, 'Open'));
}
/** The first `most` rows and, until it is pressed, a row that opens the rest where they are. */
function upTo(name, list, most, row) {
  if (parts.open.has(name) || list.length <= most) return list.map(row);
  return [...list.slice(0, most).map(row), h('button', { type: 'button', class: 'att att-more', 'data-k': 'all', onclick: () => {
    parts.open.add(name);
    paint();
    // The button went: the focus goes to the first row it brought, or to what that row opens.
    const first = parts.panels[name].body.children[most];
    (first.querySelector('a') || first).focus();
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
/** Open, and Archive for a session that is away. The owner's own row has neither. */
function nearRow(s) {
  const p = peerOf(s.handle);
  const own = s.handle === state.owner;
  return h('div', { class: 'att' }, avatar(s.handle),
    h('div', { class: 'att-t' }, h('b', { title: s.handle, text: own ? 'You' : nameOf(s.handle) }),
      h('small', { text: fmtN(s.backlog) + ' of ' + fmtN(s.limit) + ' messages waiting' })),
    h('span', { class: 'fill', 'aria-hidden': 'true' }, h('i', { style: { width: Math.min(100, (s.backlog / s.limit) * 100) + '%' } })),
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
function refusedRow(r) {
  const line = nameOf(r.from) + ' to ' + r.to.map(nameOf).join(', ');
  const why = REASONS[r.code] ? REASONS[r.code](r) : r.code;
  return h('div', { class: 'att', tabindex: '-1', 'data-k': 'r:' + r.at + ':' + r.from }, avatar(r.from),
    h('div', { class: 'att-t' }, h('b', { title: line, text: line }), h('small', { title: why, text: why })),
    h('span', { class: 'muted num', text: momentOf(r.at) }));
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
  return h('div', { class: 'att mach' }, h('span', { class: 'att-i' }, icon('screen', 's')),
    h('div', { class: 'att-t' }, h('b', { title: m.name, text: m.name }), h('small', { text: sub })),
    h('span', { class: 'stack' }, on.slice(0, 4).map((x) => avatar(x)),
      on.length > 4 ? plusBtn(on.length - 4, 'Sessions', () => on.map(personItem), 'more') : null),
    h('span', { class: 'muted num', text: fmtN(m.live) + ' live' }));
}
function paintMachines(a) {
  const { machines } = parts.panels;
  machines.count.textContent = fmtN(a.machines.length);
  draw(machines.body, JSON.stringify([a.machines.map((m) => [m, m.heardAt && ago(m.heardAt)]),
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
  for (const { node, body } of [panels.waiting, panels.refused]) {
    node.classList.add('tiled');
    body.classList.add('tiles');
  }
  const col = (p) => h('div', { class: 'col' }, p.node);
  const all = h('div', { class: 'hl-all', hidden: true }, h('div', { class: 'kpis' }, Object.values(numbers).map((k) => k.node)),
    panels.waiting.node, h('div', { class: 'duo' }, col(panels.near), col(panels.machines)), panels.refused.node);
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
