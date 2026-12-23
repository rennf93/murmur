/* Overview: what needs the owner, and what is going on. */
import { h, icon, rolls, sk, skRow } from '../dom.js';
import { onRedraw, state } from '../state.js';
import { ago, fmtN, folderOf, isLive, machineOf, momentOf, nameOf, plural, rel, subjectParts, timeEl } from '../format.js';
import { api, brokerAway } from '../api.js';
import { chat, group, groups as allGroups, health, session, sessions, thread, usage } from '../links.js';
import { hand } from '../handover.js';
import { healthSoon, loadInbox, loadThreads, problems, reloadAll } from '../store.js';
import { atMostEvery, notOlderThan } from '../pace.js';
import { counted, sinceLine, sinceTotal } from '../overview-rules.js';
import { avatar } from '../people.js';
import { openKinds } from '../palette.js';
import { draw, failure, note } from '../rows.js';
import { unsettled } from '../group-facts.js';
import { start } from '../frame.js';
import { owed, paintAttention } from '../overview-attention.js';
import { paintMap, travel } from '../overview-map.js';
import { short, usageSums } from '../usage-sums.js';

const SKELETON_AFTER = 150;
// The frame's timer ticks every 10 s, so this asks on the sixth tick.
const USAGE_EVERY = 55 * 1000;
const SINCE_KINDS = ['decision', 'blocker', 'pivot'];
const SINCE_SHOWN = 5;

/** The parts of the document, filled as their answers arrive. */
let parts = null;
const got = { since: null, hits: null, counts: undefined, usage: null, usageAt: 0, inbox: null, missed: false, unnamed: new Set() };

function panel(title, link) {
  const count = h('span', { class: 'num' });
  const body = h('div', { class: 'panel-rows' });
  const node = h('section', { class: 'panel', 'aria-label': title, hidden: true },
    h('div', { class: 'panel-h' }, h('h2', { text: title, tabindex: '-1' }), count, h('span', { class: 'spacer' }), link), body);
  return { node, body, count };
}
const headLink = (text, href) => h('a', { class: 'lk', href, text });
function number(label, href, onclick) {
  const value = h('b');
  const line = h('span');
  return { node: h('a', { class: 'kpi', href, onclick }, h('small', { text: label }), value, line), value, line };
}
function setNumber(k, key, value, line) {
  k.value.textContent = value;
  k.line.textContent = line;
  rolls(k.value, key);
}
function paintNumbers() {
  const { need, working, waiting, trouble } = parts;
  const list = owed();
  const total = state.inbox.unreadTotal;
  setNumber(need, 'ov-need', fmtN(total), list.length ? 'oldest from ' + ago(list[0].createdAt) : 'nothing waiting');
  const live = state.peers.filter((p) => !p.isOwner && isLive(p));
  const busy = live.filter((p) => p.presence === 'busy').length;
  setNumber(working, 'ov-busy', fmtN(busy), 'of ' + plural(live.length, 'live session', 'live sessions'));
  const a = state.health;
  if (a && a.version === null) {
    setNumber(waiting, 'ov-wait', '-', 'restart the broker');
  } else if (a) {
    const oldest = Math.min(...a.waiting.map((w) => w.since));
    setNumber(waiting, 'ov-wait', fmtN(a.waitingTotal), a.waiting.length ? 'longest since ' + ago(oldest) : 'nobody is waiting');
  }
  if (a || state.healthError) setNumber(trouble, 'ov-bad', a?.version === null ? '-' : fmtN(problems()), troubleLine());
}
function troubleLine() {
  const a = state.health;
  if ((state.healthError && brokerAway(state.healthError))) return 'the broker is not running';
  if (!a) return '';
  if (a.version === null) return 'restart the broker';
  const near = a.near.sessions.length;
  if (near) return near > 1 ? fmtN(near) + ' inboxes are nearly full' : 'an inbox is nearly full';
  return a.version === a.dashboard ? 'all is well' : 'the broker needs a restart';
}
const age = (ts) => (ts ? timeEl(ts, 'muted num') : null);
function paintWorking() {
  const { working } = parts.panels;
  const busy = state.peers.filter((p) => !p.isOwner && p.presence === 'busy').sort((a, b) => a.handle.localeCompare(b.handle));
  working.node.hidden = false;
  working.count.textContent = fmtN(busy.length);
  draw(working.body, JSON.stringify(busy.map((p) => [p.handle, p.cwd, p.machine, p.busySince])), () => (busy.length ? busy.map((p) =>
    h('a', { class: 'att', href: session(p.handle), 'data-k': p.handle }, avatar(p.handle, '', p.presence),
      h('div', { class: 'att-t' }, h('b', { text: nameOf(p.handle) }),
        h('small', { text: [folderOf(p.cwd), machineOf(p.machine)].filter(Boolean).join(' on ') })), age(p.busySince)))
    : [h('p', { class: 'lead muted', text: 'Nobody is working right now.' })]));
}
const openIn = (g) => {
  const { n, word } = unsettled(g);
  return n ? h('span', { class: 'badge waiting num', text: fmtN(n) + ' ' + word }) : null;
};
function paintGroups() {
  const { groups } = parts.panels;
  const list = state.groups.slice().sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
  groups.node.hidden = !list.length;
  groups.count.textContent = fmtN(list.length);
  draw(groups.body, JSON.stringify(list.map((g) => [g.name, g.lastAt, g.last, unsettled(g)])), () => list.map((g) =>
    h('a', { class: 'att', href: group(g.name), 'data-k': g.name }, h('span', { class: 'att-i you' }, icon('users', 's')),
      h('div', { class: 'att-t' }, h('b', { text: g.name }),
        h('small', { text: g.last ? nameOf(g.last.sender) + ': ' + g.last.firstLine : 'No messages yet' })), openIn(g), age(g.lastAt))));
}
/** "api-lead in Release 2.4", where the thread's name is known. */
function saidIn(m) {
  const t = state.index.get(m.threadId);
  const name = t && (t.name || subjectParts(null, t.first).text);
  const own = !name || name === subjectParts(null, m.firstLine).text;
  return nameOf(m.sender) + (own ? '' : ' in ' + name);
}
function paintSince() {
  const { since } = parts.panels;
  since.node.hidden = !got.since || !got.hits;
  if (since.node.hidden) return;
  const hits = got.hits.slice().sort((a, b) => b.createdAt - a.createdAt);
  const at = momentOf(got.since);
  // saidIn names threads from the list, which no round asks for here: once for each thread it does not know.
  const unknown = hits.slice(0, SINCE_SHOWN).filter((m) => !state.index.has(m.threadId) && !got.unnamed.has(m.threadId));
  if (unknown.length) {
    unknown.forEach((m) => got.unnamed.add(m.threadId));
    loadThreads().then(paint, () => {});
  }
  const total = sinceTotal(hits, got.counts);
  since.count.textContent = total ? fmtN(total) : '';
  const said = sinceLine(hits, got.counts);
  const piece = (p) => (p.all ? h('a', { class: 'lk', href: chat(), 'data-k': 'all', onclick: () => hand({ view: 'all' }), text: p.text })
    : p.bold ? h('b', { text: p.text }) : p.text);
  const lead = () => (said ? h('p', { class: 'lead' }, at.charAt(0).toUpperCase() + at.slice(1) + ' to now: ', said.map(piece))
    : h('p', { class: 'lead', text: 'Nothing new since ' + at + '.' }));
  draw(since.body, JSON.stringify([at, got.counts, hits.map((m) => [m.id, saidIn(m)])]), () => [
    lead(),
    ...hits.slice(0, SINCE_SHOWN).map((m) => h('a', { class: 'att', href: thread(m.threadId, m.id), 'data-k': 'm' + m.id },
      h('span', { class: 'kcol' }, h('span', { class: 'badge k-' + m.kind, text: m.kind })),
      h('div', { class: 'att-t' }, h('b', { text: subjectParts(null, m.firstLine).text }), h('small', { text: saidIn(m) })),
      h('span', { class: 'muted num', text: rel(m.createdAt) }))),
    total > SINCE_SHOWN ? h('button', { type: 'button', class: 'att att-more', 'data-k': 'more', onclick: () => openKinds(SINCE_KINDS) },
      'All ' + fmtN(total) + ' decisions, blockers and pivots') : null].filter(Boolean));
}
function paintUsage() {
  const { spent } = parts.panels;
  spent.node.hidden = !counted(got.usage);
  if (spent.node.hidden) return;
  const sums = usageSums(got.usage);
  const top = Math.max(1, ...sums.days.map((v) => v || 0));
  const fresh = sums.fresh === null ? 'not reported' : short(sums.fresh);
  const net = sums.left < 0 ? 'Added by murmur' : 'Left out by murmur';
  const amount = short(Math.abs(sums.left));
  draw(spent.body, JSON.stringify(sums), () => [h('a', { class: 'ucard', href: usage(), 'data-k': 'usage' },
  h('span', { class: 'spark', 'aria-hidden': 'true' }, sums.days.map((v, i) => h('i', { class: i === sums.days.length - 1 ? 'now' : '',
    style: { height: ((v || 0) / top) * 100 + '%' } }))),
  h('span', { class: 'upair' }, h('span', null, h('small', { text: 'New tokens' }), h('b', { text: fresh })),
    h('span', null, h('small', { text: net }), h('b', { text: amount }), h('em', { text: 'estimate' }))))]);
}
function paintMapPanel() {
  const { map } = parts.panels;
  const live = state.peers.filter((p) => !p.isOwner && isLive(p)).length;
  map.count.textContent = fmtN(live) + ' live';
  map.node.hidden = !paintMap(map.body, state.health?.pairs || []);
}
function paintAway() {
  const down = (state.healthError && brokerAway(state.healthError)) || state.stale;
  // What was sent meanwhile never arrived here.
  if (down) got.missed = true;
  parts.host.classList.toggle('broker-away', down);
  parts.away.hidden = !down;
}
function paint() {
  if (!parts) return;
  if (state.inbox !== got.inbox) {
    got.inbox = state.inbox;
    inboxLoaded();
  }
  const ready = !!state.inbox && !state.loading.peers;
  if (!ready) {
    if (state.healthError && !parts.failed) {
      parts.failed = failure(state.healthError, () => reloadAll());
      parts.wait.replaceChildren(parts.failed);
    }
    return;
  }
  parts.wait.replaceChildren();
  parts.all.hidden = false;
  paintAway();
  paintNumbers();
  parts.panels.attention.node.hidden = false;
  parts.panels.attention.count.textContent = fmtN(paintAttention(parts.panels.attention.body));
  paintSince();
  paintMapPanel();
  paintUsage();
  paintWorking();
  paintGroups();
}
// Every load of the inbox counts, a round's too: only when none came for a while is it asked for here.
const inboxLoaded = notOlderThan(9500, () => (document.hidden ? Promise.resolve() : loadInbox()));
async function loadHits() {
  if (!got.since) return;
  const found = await api('/api/search?q=&kinds=' + SINCE_KINDS.join(',') + '&since=' + got.since + '&limit=50');
  got.hits = found.hits;
  got.counts = found.counts;
  paint();
}
const hitsSoon = atMostEvery(5000, () => loadHits().catch(() => { got.missed = true; }));
/** Only as the page opens and as its tab is seen again: a visit is written down. */
async function visited() {
  try {
    got.since = (await api('/api/visit', { method: 'POST', body: {} })).since;
    hitsSoon();
  } catch (_) { got.missed = true; }
}
async function loadUsage() {
  if (Date.now() - got.usageAt < USAGE_EVERY) return;
  got.usageAt = Date.now();
  got.usage = await api('/api/usage?days=14');
}
/* What fails keeps what it showed; the next round asks again. */
async function refresh() {
  // With the broker away nothing arrives, so nothing else would ask.
  if (state.stale || state.healthError) healthSoon();
  paint();
  if (got.missed && !state.stale && !state.healthError) {
    got.missed = false;
    if (got.since) hitsSoon(); else visited();
  }
  await loadUsage().catch(() => {});
  paint();
}
function build() {
  const need = number('Need you', chat(), () => hand({ view: 'waiting' }));
  const working = number('Working now', sessions());
  const waiting = number('Waiting on each other', health());
  const trouble = number('Problems', health());
  const panels = {
    attention: panel('Needs attention'),
    since: panel('Since you left', h('button', { type: 'button', class: 'text-btn lk', onclick: () => openKinds(['decision']) }, 'All decisions')),
    map: panel('Right now', h('span', { class: 'muted map-note', text: 'Lines: last hour' })),
    spent: panel('Usage, last 14 days', headLink('Details', usage())),
    working: panel('Working now', headLink('All sessions', sessions())),
    groups: panel('Groups', headLink('All groups', allGroups())),
  };
  const col = (name, ...of) => h('div', { class: 'col ' + name }, of.map((x) => x.node));
  const all = h('div', { class: 'ov-all', hidden: true }, h('div', { class: 'kpis' }, need.node, working.node, waiting.node, trouble.node),
    h('div', { class: 'cols' }, col('c1', panels.attention, panels.since), col('c2', panels.map, panels.spent),
      col('c3', panels.working, panels.groups)));
  const away = note('The broker is not running. This is what was loaded before.');
  away.hidden = true;
  away.classList.add('ov-away');
  return { need, working, waiting, trouble, panels, all, away, wait: h('div', { class: 'ov-wait' }), failed: null };
}
start({
  id: 'overview',
  every: 4000,
  asks: ['status', 'inbox', 'groups'],
  open(host) {
    parts = Object.assign(build(), { host });
    host.replaceChildren(h('div', { class: 'page-in' }, parts.away, parts.wait, parts.all));
    setTimeout(() => {
      if (parts.all.hidden && !parts.wait.childElementCount) parts.wait.replaceChildren(h('div', { class: 'panel' }, sk('100%', '64px'), skRow(), skRow()));
    }, SKELETON_AFTER);
    inboxLoaded();
    return Promise.all([visited(), refresh()]);
  },
  refresh,
});
onRedraw('list', paint);
onRedraw('people', paint);
onRedraw('health', paint);
onRedraw('message', travel);
onRedraw('message', () => hitsSoon());
document.addEventListener('visibilitychange', () => { if (!document.hidden && parts) visited(); });
