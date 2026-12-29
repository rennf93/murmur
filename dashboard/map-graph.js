/* What the map shows, out of the period's answer: points, lines, and who is around whom. */
import { MAX_POINTS } from './map-layout.js';

export const threadId = (id) => 't' + id;
export const PERIODS = { hour: 3600000, '': 86400000, week: 7 * 86400000, all: 0 };
/** What a count of messages covers. */
export const DURING = { hour: ' in the last hour', '': ' in the last day', week: ' in the last week', all: ' so far' };
/** How many thread names show around what is chosen; the others show on hover and in the list. */
export const NAMED_THREADS = 8;

/** What the address after /map/ names: a session, `@group`, `t12`, or nothing. */
export function chosenFrom(at) {
  if (!at) return null;
  // `:direct` and `:none` are the tree's own: a handle cannot hold a colon.
  if (at.startsWith(':')) return { id: at, kind: at.slice(1) };
  if (at.startsWith('@')) return { id: at, kind: 'group', name: at.slice(1) };
  const t = /^t([1-9]\d*)$/.exec(at);
  return t ? { id: at, kind: 'thread', thread: Number(t[1]) } : { id: at, kind: 'session', name: at };
}
/** Three steps by order of size: counts go from 1 to over a thousand. */
export const lineWidth = (count) => (count >= 100 ? 4.5 : count >= 10 ? 2.5 : 1.2);
const size = (sent, top) => Math.sqrt(sent / top);

function sessionPoints(data, chosen) {
  const sent = new Map(data.sessions.map((s) => [s.handle, s.sent]));
  for (const p of data.pairs) for (const h of [p.a, p.b]) if (!sent.has(h)) sent.set(h, 0);
  if (chosen?.kind === 'session' && !sent.has(chosen.id)) sent.set(chosen.id, 0);
  const threads = new Map(data.sessions.map((s) => [s.handle, s.threads]));
  const top = Math.max(1, ...sent.values());
  return [...sent].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_POINTS)
    .map(([id, n]) => {
      const share = size(n, top);
      return { id, kind: 'session', r: 10 + 14 * share, weight: 1 + share, sent: n, threads: threads.get(id) ?? 0 };
    });
}
/** `opts`: { groups: the broker's groups, showGroups, threads: those to show as points, chosen, during: one of DURING }. */
export function buildGraph(data, opts) {
  const by = new Map(sessionPoints(data, opts.chosen).map((p) => [p.id, { ...p, during: opts.during }]));
  const lines = [];
  const line = (a, b, kind, length, pull, more) => {
    const x = by.get(a);
    const y = by.get(b);
    if (x && y) lines.push({ key: kind + ' ' + a + ' ' + b, a: x, b: y, kind, length, pull, ...more });
  };
  for (const p of data.pairs) {
    const pull = 0.1 + 0.05 * Math.log10(1 + p.count);
    line(p.a, p.b, 'talk', 90, pull, { count: p.count, at: p.at, during: opts.during });
  }
  for (const g of opts.groups) {
    const id = '@' + g.name;
    const here = g.members.filter((m) => by.get(m)?.kind === 'session');
    if (!(opts.showGroups && here.length) && opts.chosen?.id !== id) continue;
    by.set(id, { id, kind: 'group', r: 11, weight: 1.2, sent: 0, members: g.members.length, threads: g.threads });
    for (const m of here) line(id, m, 'member', 70, 0.06);
  }
  for (const t of opts.threads) {
    const id = threadId(t.threadId);
    if (by.has(id) || by.size >= MAX_POINTS) continue;
    by.set(id, { id, kind: 'thread', r: 4, weight: 0.4, sent: 0, title: t.title, at: t.at, messages: t.messages, during: opts.during });
    for (const h of t.participants) line(id, h, 'in', 50, 0.04);
    if (t.group) line(id, '@' + t.group, 'in', 60, 0.03);
  }
  return { points: [...by.values()], lines };
}
/** The point and what a line ties to it. */
export function around(lines, id) {
  const out = new Set([id]);
  for (const { a, b } of lines) {
    if (a.id === id) out.add(b.id);
    if (b.id === id) out.add(a.id);
  }
  return out;
}
/** Of the points around something, those whose name shows: every other one, and the newest threads. */
export function namedAround(points, near) {
  const threads = points.filter((p) => p.kind === 'thread' && near.has(p.id)).sort((a, b) => b.at - a.at);
  const later = new Set(threads.slice(NAMED_THREADS).map((p) => p.id));
  return new Set([...near].filter((id) => !later.has(id)));
}
/** Whom a session talked with, most messages first. */
export const talksWith = (data, handle) => data.pairs.filter((p) => p.a === handle || p.b === handle)
  .map((p) => ({ handle: p.a === handle ? p.b : p.a, count: p.count, threads: p.threads }))
  .sort((a, b) => b.count - a.count || a.handle.localeCompare(b.handle));
