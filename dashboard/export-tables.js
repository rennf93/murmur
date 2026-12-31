/* The tables and charts of an export, made from the broker's answers. No DOM: the dashboard and `murmur export` use it. */
import { dayRows, daysSvg, partsSvg } from './export-charts.js';
import { fileList } from './export-files.js';
import { givenName } from './thread-name.js';
import { headline, rowsOf, sum, tokens, usageSums, ways } from './usage-ways.js';

/** What a broker too old for a question is answered with: the words of restartNote (rows.js), which needs a DOM. */
export const OLD = 'Restart the broker to use this.';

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
const stateOf = (p) => (p?.stopped ? 'stopped' : p?.presence);
const replacedBy = (m) => (m.supersededBy === undefined ? '' : 'm' + String(m.supersededBy));

/** at: the status and groups answers; its now is the broker's clock, which the ages in peers are counted back from. */
export function sessionSheet(ctx, at, title, peers) {
  // Only the sheet of one session says how many sessions held its name.
  const runs = title === 'Details' ? [['Runs', 'number', (p) => p.runs]] : [];
  return sheet(ctx, title, peers, [
    ['Handle', 'text', (p) => p.handle], ['Name', 'text', (p) => p.display], ['Role', 'text', (p) => p.role], ['Client', 'text', (p) => p.client],
    ['State', 'text', stateOf], ['Waiting messages', 'number', (p) => p.unread],
    ['Last active', 'time', (p) => (p.lastActivityAgeMs === null ? null : at.now - p.lastActivityAgeMs)],
    ['First seen', 'time', (p) => p.createdAt], ['Compacted', 'number', (p) => p.compactions || null], ['Context tokens', 'number', (p) => p.context || null],
    ['Archived', 'text', (p) => yes(p.archived)],
    ['Groups', 'text', (p) => at.groups.filter((g) => g.members.includes(p.handle)).map((g) => g.name).join(', ')],
    ['Folder', 'text', (p) => p.cwd, 'place'], ['Machine', 'text', (p) => p.machine, 'place'], ['Session id', 'text', (p) => p.sessionId, 'place'], ...runs,
  ]);
}

export function groupSheet(ctx, at, title = 'Groups') {
  return sheet(ctx, title, at.groups, [
    ['Group', 'text', (g) => g.name], ['Members', 'number', (g) => g.members.length], ['Created', 'time', (g) => g.createdAt],
    ['Conversation', 'id', (g) => g.threadId], ['Threads', 'number', (g) => g.threads], ['Decisions', 'number', (g) => g.decisions],
    ['Threads waiting', 'number', (g) => g.waiting], ['Messages in 7 days', 'number', (g) => g.week], ['Last message', 'time', (g) => g.lastAt],
    ['Who starts threads', 'text', (g) => g.starters ?? 'all'],
    ['Description', 'text', (g) => g.description], ['Note', 'text', (g) => g.note],
  ]);
}

/** The groups one session is in. */
export const joinedSheet = (ctx, groups) => sheet(ctx, 'Groups', groups, [['Group', 'text', (g) => g.name], ['Members', 'number', (g) => g.members.length]]);

export function memberSheet(ctx, at, groups) {
  const peers = new Map(at.peers.map((p) => [p.handle, p]));
  const rows = groups.flatMap((g) => g.members.map((handle) => ({ group: g.name, handle, peer: peers.get(handle) })));
  return sheet(ctx, 'Members', rows, [
    ['Group', 'text', (r) => r.group], ['Handle', 'text', (r) => r.handle], ['Name', 'text', (r) => r.peer?.display],
    ['State', 'text', (r) => stateOf(r.peer)], ['Archived', 'text', (r) => yes(r.peer?.archived)],
  ]);
}

/** group: the threads of a group, which also say what is owed, asked and grown out of what. */
export function threadSheet(ctx, threads, group = false) {
  const more = group ? [
    ['Waits for', 'text', (t) => t.waitsFor?.join(', ')], ['Asked', 'text', (t) => t.asks?.join(', ')], ['Began in', 'id', (t) => t.parent],
  ] : [];
  return sheet(ctx, 'Threads', threads, [
    ['Thread', 'id', (t) => t.threadId], ['Title', 'text', (t) => givenName(t) || t.first],
    // Beside a title, the topic the agents use.
    ...(threads.some((t) => t.title) ? [['Topic', 'text', (t) => (t.title ? t.name : null)]] : []), ['Group', 'text', (t) => t.group],
    ['State', 'text', (t) => t.state], ['Messages', 'number', (t) => t.messages], ['Last message', 'time', (t) => t.lastAt],
    ['Participants', 'text', (t) => t.participants.join(', ')], ...more,
  ]);
}

export function decisionSheet(ctx, hits) {
  return sheet(ctx, 'Decisions', hits, [
    ['Message', 'id', (m) => m.id], ['Thread', 'id', (m) => m.threadId], ['Time', 'time', (m) => m.createdAt],
    ['From', 'text', (m) => m.sender], ['Kind', 'text', (m) => m.kind], ['First line', 'text', (m) => m.firstLine],
    ['Replaced by', 'text', replacedBy],
  ]);
}

/** Commits as their details say them. What a folder or a session id would tell stays out with noPaths: file names and checkpoint. */
export function commitSheet(ctx, commits) {
  const said = (c, verdict) => c.verdicts.filter((v) => v.verdict === verdict)
    .map((v) => v.sender + (v.earlier ? ' (earlier version)' : '')).join(', ');
  // A repository without an owner is named after its folder.
  const repo = (c) => (ctx.noPaths && !c.repo.includes('/') ? null : c.repo);
  const talks = (c, named) => c.threads.filter((t) => t.named === named).map((t) => 't' + String(t.threadId)).join(', ');
  // What was asked about a commit, only where something was.
  const asked = commits.some((c) => c.points) ? [
    ['Stayed open', 'text', (c) => c.points?.open.join('\n')], ['Tried and dropped', 'text', (c) => c.points?.dropped.join('\n')],
  ] : [];
  return sheet(ctx, 'Commits', commits, [
    ['Repository', 'text', repo], ['Commit', 'text', (c) => c.sha], ['Title', 'text', (c) => c.title], ['Time', 'time', (c) => c.at],
    ['Branch', 'text', (c) => c.branch], ['Files', 'text', (c) => c.files.join('\n'), 'place'], ['Files changed', 'number', (c) => c.filesTotal],
    ['Sessions', 'text', (c) => c.sessions.join(', ')], ['Threads', 'text', (c) => talks(c, true)],
    ['Made during threads', 'text', (c) => talks(c, false)],
    ['Agreed', 'text', (c) => said(c, 'agree')], ['Disagreed', 'text', (c) => said(c, 'disagree')],
    ['New tokens', 'number', (c) => c.fresh], ['Tokens from cache', 'number', (c) => c.cached], ['Earlier versions', 'number', (c) => c.earlier],
    ['Checkpoint', 'text', (c) => c.checkpoint, 'place'], ...asked,
  ]);
}

/** What waits for one session, newest first. */
export function unansweredSheet(ctx, messages, note) {
  return sheet(ctx, 'Unanswered', messages, [
    ['Message', 'id', (m) => m.id], ['Thread', 'id', (m) => m.threadId], ['Time', 'time', (m) => m.createdAt],
    ['From', 'text', (m) => m.sender], ['Kind', 'text', (m) => m.kind], ['First line', 'text', (m) => m.firstLine],
  ], note);
}

export function overviewSheet(ctx, numbers) {
  return sheet(ctx, 'Overview numbers', [numbers], [
    ['Need you', 'number', (n) => n.need], ['Working now', 'number', (n) => n.working], ['Live sessions', 'number', (n) => n.live],
    ['Waiting on each other', 'number', (n) => n.waiting], ['Problems', 'number', (n) => n.problems],
  ]);
}

/** rows: overview-attention.js's attentionRows. listed, unread: the owner's messages the inbox lists and counts. */
export function attentionSheet(ctx, rows, listed, unread) {
  return sheet(ctx, 'Needs attention', rows, [
    ['What', 'text', (r) => r.what], ['From', 'text', (r) => r.from], ['Kind', 'text', (r) => r.kind], ['Message', 'id', (r) => r.messageId],
    ['Thread', 'id', (r) => r.threadId], ['Since', 'time', (r) => r.since],
  ], cut(listed, unread));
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
    ['Session', 'text', (p) => p.handle], ['State', 'text', (p) => (p.isOwner ? null : stateOf(p))], ['Folder', 'text', (p) => p.cwd, 'place'],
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
    ...(hits.some((m) => m.files) ? [['Files', 'text', (m) => m.files && fileList(m.files)]] : []),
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

/** "murmur or SendMessage" as the Usage page words it; no rows from a broker that does not count it. */
function storySheet(ctx, versus, title) {
  const rows = versus ? rowsOf(versus) : [];
  return sheet(ctx, title, rows, [
    ['What happened', 'text', (r) => r[0]], ['Count', 'number', (r) => r[1]], ['With murmur', 'text', (r) => r[2]],
    ['With SendMessage', 'text', (r) => r[3]],
  ], versus ? headline(versus, rows) : OLD);
}

/** The numbers first, then the charts and the tables; the newest day first in a table. What is of one day ends with it. */
export function usageParts(ctx, u, one = u, day = '') {
  const days = [...u.days].reverse();
  const of = (title) => (day ? title + ', ' + day : title);
  return [
    sheet(ctx, of('Usage numbers'), [one], [
      ['New', 'number', (x) => usageSums(x).fresh], ['From cache', 'number', (x) => sum(x.days.map((d) => d.cached))],
      ['Through murmur (estimate)', 'number', (x) => tokens(x.served.chars)], ['Left out (estimate)', 'number', (x) => usageSums(x).left],
    ]),
    storySheet(ctx, one.versus, of('murmur or SendMessage')),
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
    sheet(ctx, 'Health numbers', [h], [
      ['Version', 'text', (x) => x.version], ['Running since', 'time', (x) => x.startedAt],
      ['Live sessions', 'number', (x) => x.machines.reduce((n, m) => n + m.live, 0)],
      ['Waiting to be delivered', 'number', (x) => x.undelivered.messages], ['Refused', 'number', (x) => x.refused.total],
    ]),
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

export function treeSheet(ctx, map) {
  return sheet(ctx, 'Threads', map.threads, [
    ['Thread', 'id', (t) => t.threadId], ['Title', 'text', (t) => t.title], ['Group', 'text', (t) => t.group],
    ['Kind', 'text', (t) => (t.direct !== undefined ? 'direct' : t.general ? 'general' : 'topic')], ['Under', 'id', (t) => t.parent],
    ['State', 'text', (t) => (t.archived ? 'archived' : t.state)], ['Messages', 'number', (t) => t.messages], ['Last message', 'time', (t) => t.at],
    ['Waits for', 'text', (t) => t.waitsFor.join(', ')], ['People', 'text', (t) => t.participants.join(', ')],
  ]);
}

/** What the list beside the map says of each session, in its order. */
export function mapSessionsSheet(ctx, map) {
  return sheet(ctx, 'Map sessions', [...map.sessions].sort((a, b) => b.sent - a.sent || a.handle.localeCompare(b.handle)), [
    ['Session', 'text', (s) => s.handle], ['Messages sent', 'number', (s) => s.sent], ['Threads', 'number', (s) => s.threads],
    ['Last message', 'time', (s) => s.at],
  ]);
}
