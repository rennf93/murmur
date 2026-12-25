/* The tables and charts of an export, made from the broker's answers. No DOM: the dashboard and `murmur export` use it. */
import { dayRows, daysSvg, partsSvg } from './export-charts.js';
import { tokens, ways } from './usage-ways.js';

/* A column is [name, type, get, place]. Type id: a number that names a message or a thread, written without separators.
   place: a folder, a machine or a session id, left out with noPaths. */
function sheet(ctx, title, rows, columns, note) {
  const kept = columns.filter((c) => !(ctx.noPaths && c[3] === 'place'));
  return {
    kind: 'sheet', title, ...(note === undefined ? {} : { note }), columns: kept.map(([name, type]) => ({ name, type })),
    rows: rows.map((row) => kept.map((c) => c[2](row) ?? null)),
  };
}
const yes = (v) => (v ? 'yes' : 'no');
const replacedBy = (m) => (m.supersededBy === undefined ? '' : 'm' + String(m.supersededBy));

/** at: the status and groups answers; its now is the broker's clock, which the ages in peers are counted back from. */
export function sessionSheet(ctx, at, title, peers) {
  return sheet(ctx, title, peers, [
    ['Handle', 'text', (p) => p.handle], ['Name', 'text', (p) => p.display], ['Role', 'text', (p) => p.role], ['Client', 'text', (p) => p.client],
    ['State', 'text', (p) => p.presence], ['Waiting messages', 'number', (p) => p.unread],
    ['Last active', 'time', (p) => (p.lastActivityAgeMs === null ? null : at.now - p.lastActivityAgeMs)],
    ['First seen', 'time', (p) => p.createdAt], ['Archived', 'text', (p) => yes(p.archived)],
    ['Groups', 'text', (p) => at.groups.filter((g) => g.members.includes(p.handle)).map((g) => g.name).join(', ')],
    ['Folder', 'text', (p) => p.cwd, 'place'], ['Machine', 'text', (p) => p.machine, 'place'], ['Session id', 'text', (p) => p.sessionId, 'place'],
  ]);
}

export function groupSheet(ctx, at) {
  return sheet(ctx, 'Groups', at.groups, [
    ['Group', 'text', (g) => g.name], ['Members', 'number', (g) => g.members.length], ['Created', 'time', (g) => g.createdAt],
    ['Conversation', 'id', (g) => g.threadId], ['Threads', 'number', (g) => g.threads], ['Decisions', 'number', (g) => g.decisions],
    ['Threads waiting', 'number', (g) => g.waiting], ['Messages in 7 days', 'number', (g) => g.week], ['Last message', 'time', (g) => g.lastAt],
    ['Who starts threads', 'text', (g) => g.starters ?? 'all'],
  ]);
}

/** The groups one session is in. */
export const joinedSheet = (ctx, groups) => sheet(ctx, 'Groups', groups, [['Group', 'text', (g) => g.name], ['Members', 'number', (g) => g.members.length]]);

export function memberSheet(ctx, at, groups) {
  const peers = new Map(at.peers.map((p) => [p.handle, p]));
  const rows = groups.flatMap((g) => g.members.map((handle) => ({ group: g.name, handle, peer: peers.get(handle) })));
  return sheet(ctx, 'Members', rows, [
    ['Group', 'text', (r) => r.group], ['Handle', 'text', (r) => r.handle], ['Name', 'text', (r) => r.peer?.display],
    ['State', 'text', (r) => r.peer?.presence], ['Archived', 'text', (r) => yes(r.peer?.archived)],
  ]);
}

export function threadSheet(ctx, threads) {
  return sheet(ctx, 'Threads', threads, [
    ['Thread', 'id', (t) => t.threadId], ['Title', 'text', (t) => t.name || t.first], ['Group', 'text', (t) => t.group],
    ['State', 'text', (t) => t.state], ['Messages', 'number', (t) => t.messages], ['Last message', 'time', (t) => t.lastAt],
    ['Participants', 'text', (t) => t.participants.join(', ')],
  ]);
}

export function decisionSheet(ctx, hits) {
  return sheet(ctx, 'Decisions', hits, [
    ['Message', 'id', (m) => m.id], ['Thread', 'id', (m) => m.threadId], ['Time', 'time', (m) => m.createdAt],
    ['From', 'text', (m) => m.sender], ['Kind', 'text', (m) => m.kind], ['First line', 'text', (m) => m.firstLine],
    ['Replaced by', 'text', replacedBy],
  ]);
}

/** What Overview's "Since you left" lists. */
export function sinceSheet(ctx, hits) {
  return sheet(ctx, 'Since you left', hits, [
    ['Message', 'id', (m) => m.id], ['Thread', 'id', (m) => m.threadId], ['Time', 'time', (m) => m.createdAt],
    ['From', 'text', (m) => m.sender], ['Kind', 'text', (m) => m.kind], ['First line', 'text', (m) => m.firstLine],
  ]);
}

/** Overview's "Right now": the sessions shown, with who each talked to among pairs, the last hour's. */
export function rightNowSheet(ctx, at, pairs, peers) {
  const of = (p) => pairs.filter((x) => x.a === p.handle || x.b === p.handle);
  return sheet(ctx, 'Right now', peers, [
    ['Session', 'text', (p) => p.handle], ['State', 'text', (p) => (p.isOwner ? null : p.presence)], ['Folder', 'text', (p) => p.cwd, 'place'],
    ['Talks with', 'text', (p) => of(p).map((x) => (x.a === p.handle ? x.b : x.a)).join(', ')],
    ['Messages', 'number', (p) => of(p).reduce((n, x) => n + x.count, 0)],
  ]);
}

/** text: the whole text of a hit, which carries its first line only. */
export function hitsSheet(ctx, hits, text, note) {
  return sheet(ctx, 'Messages', hits, [
    ['Message', 'id', (m) => m.id], ['Thread', 'id', (m) => m.threadId], ['Time', 'time', (m) => m.createdAt],
    ['From', 'text', (m) => m.sender], ['Kind', 'text', (m) => m.kind], ['Verdict', 'text', (m) => m.verdict],
    ['References', 'text', (m) => m.references.join(', ')], ['Replaced by', 'text', replacedBy], ['Text', 'text', text],
  ], note);
}

const NARROW = 360;
const bars = (rows) => ({ svg: partsSvg(rows), narrow: partsSvg(rows, 'light', NARROW) });

/** u: the period. one, day: the numbers of the chosen day and its date; without one they are the period's. */
function usageCharts(u, days, one, day, of) {
  const { left, other } = one;
  const net = left.lookup + left.card + left.shortened - left.own;
  // With what was written on both sides, as the Usage page compares them.
  const compared = other === null ? [] : ways(other).map(([, label, chars]) => ({ label, value: tokens(chars) }));
  return [
    { kind: 'chart', title: 'New tokens per day', svg: daysSvg(u.days, u.since), narrow: partsSvg(dayRows(days, u.since), 'light', NARROW) },
    {
      kind: 'chart', title: of('Left out by murmur, part by part (tokens, estimate)'),
      ...bars([
        { label: 'Lookups', value: tokens(left.lookup) }, { label: 'One-line cards', value: tokens(left.card) },
        { label: 'Shortened messages', value: tokens(left.shortened) }, { label: 'murmur itself', value: 0 - tokens(left.own) },
        { label: 'Net left out', value: tokens(net) },
      ]),
    },
    // The comparison is made over a period, not one day.
    ...(day ? [] : [{
      kind: 'chart', title: 'The same conversations, other ways (tokens, estimate)',
      ...(other === null ? { note: 'No full day has been counted yet.' } : {}), ...bars(compared),
    }]),
  ];
}

/** The charts, then the tables; the newest day first in a table. What is of one day ends with it. */
export function usageParts(ctx, u, one = u, day = '') {
  const days = [...u.days].reverse();
  const of = (title) => (day ? title + ', ' + day : title);
  return [
    ...usageCharts(u, days, one, day, of),
    sheet(ctx, 'Tokens per day', days, [['Day', 'day', (d) => d.day], ['New', 'number', (d) => d.fresh], ['From cache', 'number', (d) => d.cached]]),
    sheet(ctx, of('By session'), one.sessions, [
      ['Session', 'text', (s) => s.handle], ['Client', 'text', (s) => s.client], ['Model', 'text', (s) => s.model],
      ['New', 'number', (s) => s.fresh], ['From cache', 'number', (s) => s.cached],
      ['Through murmur (estimate)', 'number', (s) => tokens(s.chars)], ['Left out (estimate)', 'number', (s) => tokens(s.left)],
    ]),
  ];
}

const cut = (shown, total) => (total > shown ? 'The first ' + String(shown) + ' of ' + String(total) + ': the broker lists no more.' : undefined);

export function healthSheets(ctx, h) {
  const sheets = [
    sheet(ctx, 'Who is waiting', h.waiting, [
      ['From', 'text', (w) => w.from], ['Waits on', 'text', (w) => w.on.join(', ')], ['Message', 'id', (w) => w.messageId],
      ['Thread', 'id', (w) => w.threadId], ['Subject', 'text', (w) => w.subject], ['Since', 'time', (w) => w.since],
      ['Paused', 'text', (w) => yes(w.paused)],
    ], cut(h.waiting.length, h.waitingTotal)),
    sheet(ctx, 'Waiting to be delivered', h.undelivered.list, [['Session', 'text', (u) => u.handle], ['Messages', 'number', (u) => u.messages]],
      cut(h.undelivered.list.length, h.undelivered.sessions)),
    sheet(ctx, 'Close to a limit', h.near.sessions, [
      ['Session', 'text', (s) => s.handle], ['Messages', 'number', (s) => s.backlog], ['Limit', 'number', (s) => s.limit],
      ['Groups', 'text', (s) => s.groups.join(', ')],
    ]),
    sheet(ctx, 'Refused', h.refused.last, [
      ['At', 'time', (r) => r.at], ['From', 'text', (r) => r.from], ['To', 'text', (r) => r.to.join(', ')], ['Reason', 'text', (r) => r.code],
      ['Full inboxes', 'text', (r) => r.full?.join(', ')],
    ], cut(h.refused.last.length, h.refused.total)),
    sheet(ctx, 'Who wrote to whom in the last hour', h.pairs, [
      ['One', 'text', (p) => p.a], ['Other', 'text', (p) => p.b], ['Messages', 'number', (p) => p.count], ['Last', 'time', (p) => p.at],
      ['Thread', 'id', (p) => p.threadId], ['Message', 'id', (p) => p.messageId], ['Subject', 'text', (p) => p.subject],
    ]),
  ];
  // Nothing in this table but machine names.
  if (!ctx.noPaths) {
    sheets.push(sheet(ctx, 'Machines', h.machines, [
      ['Machine', 'text', (m) => m.name], ['Live sessions', 'number', (m) => m.live], ['Last heard', 'time', (m) => m.heardAt],
      ['Holds the bus', 'text', (m) => yes(m.bus)],
    ]));
  }
  return sheets;
}

export function mapSheet(ctx, map) {
  return sheet(ctx, 'Map pairs', map.pairs, [
    ['One', 'text', (p) => p.a], ['Other', 'text', (p) => p.b], ['Messages', 'number', (p) => p.count], ['Threads', 'number', (p) => p.threads],
    ['Last message', 'time', (p) => p.at],
  ]);
}
