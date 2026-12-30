// The broker's side of a handoff: what a fresh session needs to go on where another stopped. Read only, and nothing only the owner may read.

import { sizeText, wordOf } from './files.js';
import { hostname } from 'node:os';
import { askOf } from './hooks.js';
import { clean, cleanLines } from './models.js';
import { HANDOFF_ASKED, HANDOFF_DAYS, HANDOFF_DAYS_MAX, HANDOFF_ITEMS, HANDOFF_LAST, HANDOFF_SAID, HANDOFF_SHORT, HANDOFF_TEXT, HANDOFF_TOLD, MurmurError } from './protocol.js';
import type { CliName, HandoffLine, HandoffList, HandoffMessage, HandoffResult, HandoffWait, MessageKind, PeerStatus } from './protocol.js';
import type { PeriodRow, Store } from './store.js';

const DAY_MS = 86_400_000;
const OWN = 10;

type Field = 'session' | 'thread' | 'group' | 'days' | 'machine';
export type HandoffAsk = { [K in Field]?: HandoffMessage[K] | undefined };

// What only the broker knows.
export interface HandoffBroker {
  peers: PeerStatus[];
  machineKey: (host: { machine?: string }) => string | null;
  // The group's name without @, or unknown_group.
  group: (name: string) => string;
}

interface Scope {
  what: HandoffResult['what'];
  name: string;
  threadId?: number;
  // The session it is of.
  handle?: string;
  // The messages that were sent to it.
  got?: Set<number>;
  threads: number[];
  since: number;
  until: number;
}

const bad = (message: string): MurmurError => new MurmurError('bad_request', message);

// Without keys, cut after hiding them: a key cut in half is not recognized any more.
function short(text: string, max = HANDOFF_TEXT, tidy = clean): { text: string; cut?: true } {
  const line = tidy(text);
  if (line.length <= max) {
    return { text: line };
  }
  // Never half of a surrogate pair.
  const end = /[\ud800-\udbff]/.test(line.charAt(max - 1)) ? max - 1 : max;
  return { text: line.slice(0, end), cut: true };
}

// What a reply asks, as the question a short answer to it gets.
export function questionOf(text: string): { re?: string } {
  const asked = askOf(cleanLines(text))?.split('\n')[0];
  return asked === undefined ? {} : { re: clean(asked) };
}

function title(store: Store, threadId: number): string {
  return short(store.threadMeta(threadId)?.name || (store.threadHeading(threadId)?.first ?? '')).text;
}

const capped = <T, U>(all: T[], shown: (entry: T) => U): HandoffList<U> => ({ total: all.length, items: all.slice(0, HANDOFF_ITEMS).map(shown) });

// As capped, but the oldest stays when the list is cut.
const keepOldest = <T>(all: T[]): T[] => (all.length > HANDOFF_ITEMS ? [...all.slice(0, HANDOFF_ITEMS - 1), all.at(-1) as T] : all);

function line(store: Store, id: number, max?: number, tidy?: typeof clean): HandoffLine {
  const m = store.messageById(id)!;
  const said = short(m.body, max, tidy);
  // Name, type and size of its files, never their content.
  const files = store.filesOf(id).map((f) => clean(f.name) + ', ' + wordOf(f.type) + ', ' + sizeText(f.size));
  if (files.length > 0) {
    said.text += ' (files: ' + files.join('; ') + ')';
  }
  return { id, threadId: m.threadId, from: m.sender, kind: m.kind as MessageKind | null, at: m.createdAt, ...said };
}

function ownerLine(store: Store, id: number): HandoffLine {
  const m = store.messageById(id)!;
  const answers = m.body.length < HANDOFF_SHORT ? m.inReplyTo : null;
  return { ...line(store, id), ...(answers === null ? {} : questionOf(store.messageById(answers)!.body)) };
}

function waits(store: Store, of: 'recipient' | 'sender' | 'threads', value: string): HandoffList<HandoffWait> {
  const on = new Map<number, string[]>();
  for (const row of store.openWaits(of, value)) {
    on.set(row.id, [...(on.get(row.id) ?? []), row.on]);
  }
  const all = [...on];
  return { total: all.length, items: keepOldest(all).map(([id, who]) => ({ ...line(store, id), on: who })) };
}

function scope(store: Store, broker: HandoffBroker, caller: string | null, ask: HandoffAsk, now: number): Scope {
  const { thread, group, days } = ask;
  let session = ask.session;
  const named = [session, thread, group].filter((v) => v !== undefined).length;
  if (named > 1) {
    throw bad('name one of a session, a thread or a group');
  }
  if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= HANDOFF_DAYS_MAX)) {
    throw bad('days must be a whole number from 1 to ' + String(HANDOFF_DAYS_MAX));
  }
  if (named === 0) {
    if (caller === null || store.getPeer(caller)?.isOwner === true) {
      throw bad('name a session, a thread or a group');
    }
    session = caller;
  }
  const back = (days ?? HANDOFF_DAYS) * DAY_MS;
  if (session !== undefined) {
    const peer = store.getPeer(session);
    if (peer === null) {
      throw new MurmurError('unknown_handle', 'unknown handle: ' + session);
    }
    if (peer.isOwner) {
      throw bad('the owner is not a session');
    }
    const seen = store.seenBy(session);
    const last = (of: typeof seen): number => of.reduce((at, m) => Math.max(at, m.at), 0);
    const until = last(seen) || now;
    // Back from the last one it wrote: what others still send to a session that ended would push its own work out.
    const since = seen.length === 0 ? now : (last(seen.filter((m) => m.sent)) || until) - back;
    const threads = [...new Set(seen.filter((m) => m.at >= since).map((m) => m.threadId))];
    const got = new Set(seen.filter((m) => !m.sent).map((m) => m.id));
    return { what: 'session', name: session, handle: session, got, threads, since, until };
  }
  if (thread !== undefined && store.threadMeta(thread) === null) {
    throw new MurmurError('unknown_thread', 'unknown thread: ' + String(thread));
  }
  const name = thread === undefined ? broker.group(group!) : title(store, thread);
  const threads = thread === undefined ? store.groupThreads(name) : store.threadParts(thread);
  const span = store.threadsSpan(threads);
  const until = span.last ?? now;
  // A thread without days is read whole.
  const since = span.last === null ? now : thread !== undefined && days === undefined ? span.first! : until - back;
  return { what: thread === undefined ? 'group' : 'thread', name, ...(thread === undefined ? {} : { threadId: thread }), threads, since, until };
}

// What only a handoff of a session says about it.
function about(store: Store, broker: HandoffBroker, handle: string, machine: string | undefined, since: number): NonNullable<HandoffResult['session']> {
  const peer = store.getPeer(handle)!;
  // The newest run comes first.
  const runs = store.sessionsForHandle(handle);
  const run = runs[0];
  const asking = broker.machineKey({ ...(machine === undefined ? {} : { machine }) });
  const here = run !== undefined && run.hostMachine === asking;
  // Not only the newest: a fresh session often takes the old name first and asks then.
  const transcripts = runs.filter((r) => r.client === 'claude' && r.updatedAt >= since && r.hostMachine === asking).flatMap((r) => r.transcriptPath ?? []);
  return {
    role: peer.role === null ? null : short(peer.role).text,
    groups: store.listGroups().filter((g) => g.members.includes(handle)).map((g) => g.name),
    client: (run?.client as CliName | undefined) ?? null,
    cwd: run?.cwd ?? null,
    // As status says it: a run on the broker's own machine keeps no label.
    machine: run === undefined ? null : (run.hostLabel ?? (run.hostMachine === null ? hostname() : null)),
    here,
    // status has a row for every peer.
    presence: broker.peers.find((p) => p.handle === handle)!.presence,
    transcripts: [...new Set(transcripts)].slice(0, HANDOFF_ITEMS),
  };
}

function people(store: Store, broker: HandoffBroker, rows: PeriodRow[], self: string | undefined): HandoffResult['people'] {
  const counts = new Map<string, number>();
  for (const m of rows) {
    counts.set(m.sender, (counts.get(m.sender) ?? 0) + 1);
  }
  if (self !== undefined) {
    counts.delete(self);
  }
  const others = [...counts].filter(([handle]) => store.getPeer(handle)?.isOwner !== true).sort((a, b) => b[1] - a[1]);
  return capped(others, ([handle, messages]) => {
    const peer = broker.peers.find((p) => p.handle === handle);
    const role = peer?.role ?? null;
    return { handle, role: role === null ? null : short(role).text, presence: peer?.presence ?? 'offline', messages };
  });
}

function threadsOf(store: Store, rows: PeriodRow[]): HandoffResult['threads'] {
  const found = new Map<number, { at: number; messages: number }>();
  // Newest first, so the first of a thread is its last.
  for (const m of rows) {
    const thread = found.get(m.threadId) ?? { at: m.at, messages: 0 };
    thread.messages += 1;
    found.set(m.threadId, thread);
  }
  return capped([...found], ([threadId, t]) => ({ threadId, title: title(store, threadId), ...t }));
}

const isPath = (ref: string): boolean => !ref.includes('://') && !/\s/.test(ref) && (ref.includes('/') || /\.[a-z][a-z0-9]{0,7}$/i.test(ref));

function filesOf(rows: PeriodRow[]): string[] {
  const named = new Set(rows.flatMap((m) => (JSON.parse(m.refs) as string[]).filter(isPath)));
  return [...new Set([...named].map((ref) => short(ref).text))].slice(0, HANDOFF_ITEMS);
}

// The newest, and the one that began the work: it names the contract, and the replies after it would push it out.
function orders(store: Store, all: PeriodRow[]): HandoffList<HandoffLine> {
  const shown = all.slice(0, HANDOFF_ASKED);
  const opening = all.find((m) => m.reply === 0);
  if (opening !== undefined && !shown.includes(opening)) {
    shown.splice(-1, 1, opening);
  }
  return { total: all.length, items: shown.map((m) => line(store, m.id, HANDOFF_TEXT, cleanLines)) };
}

const decides = (m: PeriodRow): boolean => m.kind === 'decision' || m.kind === 'pivot';

export function handoff(store: Store, broker: HandoffBroker, caller: string | null, ask: HandoffAsk, now: number): HandoffResult {
  const { what, name, threadId, handle, got, threads, since, until } = scope(store, broker, caller, ask, now);
  const rows = store.periodMessages(threads, since, until);
  const owners = new Set(store.listPeers().filter((p) => p.isOwner).map((p) => p.handle));
  const lines = (kept: PeriodRow[]): HandoffList<HandoffLine> => capped(kept, (m) => line(store, m.id));
  const own = rows.filter((m) => m.sender === handle);
  const others = rows.filter((m) => !owners.has(m.sender) && !decides(m));
  const told = new Set(own.filter((m) => m.kind !== 'question').slice(0, HANDOFF_TOLD));
  return {
    what,
    name,
    ...(threadId === undefined ? {} : { threadId }),
    madeAt: now,
    since,
    until,
    ...(handle === undefined ? {} : { session: about(store, broker, handle, ask.machine, since) }),
    ...(handle === undefined ? {} : { own: { total: own.length, items: own.filter((m, i) => i < OWN || told.has(m)).map((m) => line(store, m.id, HANDOFF_SAID, cleanLines)) } }),
    ...(got === undefined ? {} : { asked: orders(store, rows.filter((m) => m.kind === 'action' && got.has(m.id) && !owners.has(m.sender))) }),
    ...(handle === undefined ? { last: { total: others.length, items: others.slice(0, HANDOFF_LAST).map((m) => line(store, m.id, HANDOFF_TEXT, cleanLines)) } } : {}),
    owner: capped(rows.filter((m) => owners.has(m.sender)), (m) => ownerLine(store, m.id)),
    decisions: lines(rows.filter((m) => decides(m) && m.current === 1)),
    ...(handle === undefined
      ? { waits: waits(store, 'threads', JSON.stringify(threads)) }
      : { waits: waits(store, 'recipient', handle), waitsFor: waits(store, 'sender', handle) }),
    people: people(store, broker, rows, handle),
    threads: threadsOf(store, rows),
    files: filesOf(rows),
  };
}
