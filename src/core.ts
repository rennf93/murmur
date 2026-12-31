import { hostname } from 'node:os';
import { basename } from 'node:path';
import { thisMachine } from './machine.js';
import { isAlive, liveTable } from './proc.js';
import type { ProcTable } from './proc.js';
import { Store, groupForStarter, groupOfMembers, type SearchFilters, type ThreadFilters, type Told, type ToldNote } from './store.js';
import type { DeliveryRow, MessageRow, PeerRow, SessionRow, ThreadMeta } from './store.js';
import {
  DUP_WINDOW_MS,
  CARD_KINDS,
  EVERYONE_IS_THE_OWNERS,
  RESERVED_NAMES,
  GROUP_NAME_RE,
  HANDLE_RE,
  MESSAGE_KINDS,
  MurmurError,
  RADIUS_DEFAULT,
  RADIUS_MAX,
  RATE_MAX_SENDS,
  RATE_WINDOW_MS,
  MAP_THREADS,
  TREE_THREADS, HANDOFF_PART,
  SEARCH_DEFAULT,
  SEARCH_MAX,
  SEARCH_MAX_TERMS,
  CARD_MAX_AGE_MS,
  PULL_CHARS,
  TAIL_MAX,
  THREAD_CAP,
  THREAD_WINDOW_DEFAULT,
  UNREAD_CAP,
  dayOf,
  firstLine,
  renderCard,
  renderDelivery,
  replyFooter,
  truncateForDelivery,
  type Pin,
} from './protocol.js';
import { handoff } from './handoff.js';
import { FILES_A_MESSAGE, fileLine } from './files.js';
import { tagsIn } from './tags.js';
import type {
  MapResult,
  CliName,
  CollectResult,
  DeliveryInfo,
  DeliveryMode,
  DeliveryState,
  FetchPushResult,
  GroupAction,
  GroupsResult,
  HealthResult,
  HookEvent,
  HostRef,
  InboxResult,
  InboxThread,
  MessageFull,
  MessageKind,
  MessageSummary,
  OwnerBy,
  PeerStatus,
  PresenceKind,
  RecipientMatrix,
  Refusal,
  RegisterResult,
  ReplyResult,
  SearchResult,
  SendResult,
  ServedKind,
  StatusResult,
  TailResult,
  ThreadInfo,
  ThreadListEntry,
  ThreadResult,
  RootRow,
  HandoffResult,
  ThreadState,
  UsageListResult,
  UsagePart,
  UsagePartResult,
  Verdict,
} from './protocol.js';

// The service layer owns every policy decision: recipient resolution, the
// rate, duplicate and cap limits, delivery state transitions, ask collection
// with reply latency percentiles, presence, and groups. It owns no sockets;
// the broker drives it and relays the returned push targets.

export interface CoreEvents {
  onAppend(arg: { threadId: number; messageId: number; isReply: boolean; sender: string }): void;
  onStateChange(arg: { threadId: number; recipient: string; from: string; to: string }): void;
}

export interface PushTarget {
  recipient: string;
  kind: 'native' | 'connection' | 'queued';
  message: MessageFull;
  footer: string;
  text: string;
}

export interface SessionEventArg {
  event: HookEvent;
  client: CliName;
  cliSessionId: string | null;
  host: HostRef;
  transcriptPath?: string;
  // The name the user gave the session in its CLI.
  title?: string;
  cwd?: string;
  handle?: string;
  native?: { socketPath: string; token: string };
  compacted?: boolean;
  stopped?: string;
}

export { HANDLE_RE };
// The page's own file, as the CLI and the dashboard server load it.
const { partHandoff } = (await import(new URL('../dashboard/handoff-text.js', import.meta.url).href)) as {
  partHandoff: (result: HandoffResult, zone: string, room: number) => string;
};
const { offered } = (await import(new URL('../dashboard/answers.js', import.meta.url).href)) as { offered: (text: string) => string[] | null };
const VERDICTS: readonly string[] = ['agree', 'disagree', 'info', 'choice'];
const UNREAD_STATES: string[] = ['queued', 'sent', 'delivered'];
// Longest thread name, in characters.
const THREAD_NAME_MAX = 120;
// The share of words two questions have in common. In 117 real ones every pair from here up was a repeat.
const SAME_QUESTION = 0.55;
const ASKED_BEFORE = 'Asked before: ';
const OFFLINE_AFTER_MS = 5 * 60 * 1000;
// A session of another machine counts as alive this long after its last event
// (its hooks only fire on a prompt or a stop, so an idle session is quiet).
const REMOTE_LEASE_MS = 12 * 60 * 60 * 1000;
// Clients that reach the broker only through an adapter's long-lived connection.
const ADAPTER_CLIENTS: readonly string[] = ['hummin', 'opencode'];
// After a broker start the connections that kept sessions of other machines
// alive are gone until their MCP servers reconnect, which they do within 5
// seconds (20 attempts, 250 ms apart); a minute covers that twelve times over
// and is short enough not to hold the handle of a session that is really gone.
const STARTUP_GRACE_MS = 60 * 1000;

const MENTIONS_MAX = 50;
const ROOTS_PAGE = 40;
const EARLIER_MAX = 50;
const GROUPS_NAMED_MAX = 10;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
// What the health answer warns of and lists.
const BACKLOG_NEAR = 150;
const WAITING_MAX = 100;
const UNANSWERED_AFTER_MS = 5 * 60 * 1000;
const UNANSWERED_FOR_MS = 24 * 60 * 60 * 1000;
const PAIRS_FOR_MS = 60 * 60 * 1000;

// The one way to say who counts as live, from the presence status gives.
export function isLive(presence: PresenceKind): boolean {
  return presence !== 'offline' && presence !== 'presumed-offline';
}

// A session title as a handle: lowercase, runs of anything else become one
// hyphen, trimmed, cut to the handle limit. Not necessarily a valid handle.
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
}

// Linear interpolation over an ascending list. Null for an empty list.
// fraction 0.5 gives the median, 0.95 the p95.
export function percentile(sortedValues: number[], fraction: number): number | null {
  if (sortedValues.length === 0) {
    return null;
  }
  const pos = (sortedValues.length - 1) * fraction;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const loValue = sortedValues[lo];
  const hiValue = sortedValues[hi];
  if (loValue === undefined || hiValue === undefined) {
    return null;
  }
  if (lo === hi) {
    return loValue;
  }
  return loValue + (hiValue - loValue) * (pos - lo);
}

function parseRefs(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === 'string');
    }
  } catch {
    // The store always writes valid JSON; unparsable refs degrade to none.
  }
  return [];
}

function parseVerdict(value: string | null): Verdict | null {
  return value !== null && VERDICTS.includes(value) ? (value as Verdict) : null;
}

function parseKind(value: string | null): MessageKind | null {
  return value !== null && (MESSAGE_KINDS as readonly string[]).includes(value) ? (value as MessageKind) : null;
}

// Every term is a double-quoted FTS5 string (inner quotes doubled), so no FTS
// operator, column filter or NEAR can come from user text. A trailing * makes a prefix term.
export function ftsMatch(query: string, op: 'AND' | 'OR' = 'AND'): string {
  const terms = new Map<string, string>();
  // A NUL ends an SQLite string early, so control characters never reach MATCH.
  for (const raw of query.replace(/\p{Cc}/gu, ' ').split(/\s+/)) {
    const stem = raw.replace(/\*+$/, '');
    // A term with no letter or digit tokenizes to nothing, and an empty phrase would match no row.
    if (!/[\p{L}\p{N}]/u.test(stem)) {
      continue;
    }
    const term = '"' + stem.replace(/"/g, '""') + '"' + (stem.length < raw.length ? '*' : '');
    // Repeated terms make FTS5 cost grow fast (160 copies of one word took 3 s), so each counts once, up to a cap.
    terms.set(term.toLowerCase(), term);
    if (terms.size === SEARCH_MAX_TERMS) {
      break;
    }
  }
  if (terms.size === 0) {
    throw new MurmurError('bad_request', 'query must contain a search term');
  }
  return [...terms.values()].join(' ' + op + ' ');
}

// The words a list is searched by: each once, up to the cap of a search.
// shortcut: folds ASCII only, as lower() in SQLite does; register a function there when other alphabets must match in any case.
export function wordsOf(text: string): string[] {
  return [...new Set(text.replace(/[A-Z]+/g, (s) => s.toLowerCase()).split(/\s+/).filter(Boolean))].slice(0, SEARCH_MAX_TERMS);
}

// One line of a message from shortly before the first of the words, each of them marked.
export function lineAround(body: string, words: string[]): string {
  const line = body.replace(/\s+/g, ' ').trim();
  const longFirst = [...words].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const marks = new RegExp(longFirst.join('|'), 'gi');
  const at = line.search(marks);
  const gap = line.indexOf(' ', at - 16) + 1;
  const from = at <= 16 ? 0 : gap > 0 && gap <= at ? gap : at - 12;
  return (from > 0 ? '...' : '') + line.slice(from, from + 100).replace(marks, '\u0002$&\u0003') + (line.length > from + 100 ? '...' : '');
}

function normalizeHookState(value: string | null): 'busy' | 'idle' | null {
  if (value === 'busy' || value === 'idle') {
    return value;
  }
  return null;
}

function freshestOf(a: number | null, b: number | null): number | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  return Math.max(a, b);
}

function refuseReserved(name: string): void {
  if (RESERVED_NAMES.includes(name)) {
    throw new MurmurError('bad_request', 'reserved name: ' + name);
  }
}

function stripGroupPrefix(name: string): string {
  return name.startsWith('@') ? name.slice(1) : name;
}

function summaryOf(row: MessageRow): MessageSummary {
  return {
    id: row.id,
    threadId: row.threadId,
    seq: row.seq,
    sender: row.sender,
    firstLine: firstLine(row.body),
    truncated: row.truncated,
    references: parseRefs(row.refsJson),
    isReply: row.isReply,
    inReplyTo: row.inReplyTo,
    verdict: parseVerdict(row.verdict),
    via: row.via,
    ...(row.ownerBy === null ? {} : { owner: row.ownerBy as OwnerBy }),
    ...(row.toAll ? { everyone: true as const } : {}),
    kind: parseKind(row.kind),
    supersedes: row.supersedes,
    groups: row.groupsJson === null ? [] : parseRefs(row.groupsJson),
    createdAt: row.createdAt,
  };
}

export function fullOf(row: MessageRow): MessageFull {
  return { ...summaryOf(row), body: row.body };
}

function deliveryInfoOf(row: DeliveryRow): DeliveryInfo {
  return {
    recipient: row.recipient,
    state: row.state as DeliveryState,
    sentAt: row.sentAt,
    deliveredAt: row.deliveredAt,
    ackedAt: row.ackedAt,
    repliedAt: row.repliedAt,
    latencyMs: row.latencyMs,
  };
}

const UNDELIVERED_MAX = 100;
const NEWS_THREADS = 3;
const NEWS_HEAD_CHARS = 60;
const AWAY_AFTER_MS = 60 * 60 * 1000;

const PURPOSE_MAX = 160;
const NOTE_MAX = 500;

// A purpose is one line; a note may have line breaks.
function checkAbout(what: 'purpose' | 'note' | 'description', text: string, max: number): void {
  const bad = what === 'note' ? /[\u0000-\u0008\u000b-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
  if (text.trim() === '' || text.length > max || bad.test(text)) {
    throw new MurmurError('bad_request', what + ' must be 1 to ' + String(max) + ' characters' + (what === 'note' ? '' : ' without control characters'));
  }
}

// Brackets and what looks like them, and what each gives way to: in words that stand in parentheses, the parentheses.
const SQUARE: Array<[RegExp, string]> = [[/[[\uFE47\uFF3B]/g, '('], [/[\]\uFE48\uFF3D]/g, ')']];
const ROUND: Array<[RegExp, string]> = [[/[(\u207D\u208D\uFE35\uFE59\uFF08]/g, '['], [/[)\u207E\u208E\uFE36\uFE5A\uFF09]/g, ']']];

// What was written, on one line that can neither close its mark nor open another. Nothing else of it is changed.
const marked = (text: string, pairs = SQUARE): string =>
  pairs.reduce((t, [from, to]) => t.replace(from, to), text).replace(/\s*\n\s*/g, ' ').replaceAll('\t', ' ');

// What of a change is still to be said to a session: the words once, and again where the same message is drawn again.
// A note taken back ('') is owed to who was told the note, until that was said.
function toSay(seen: Told | undefined, at: number, messageId: number | null, note: string | undefined): { words: boolean; note: string | undefined; told: ToldNote } {
  const again = seen !== undefined && messageId !== null && seen.message === messageId;
  const words = seen === undefined || seen.at < at || again;
  if (note === '' && (seen?.note === 1 || (again && seen.note === 2))) {
    return { words, note: 'taken back', told: 2 };
  }
  return words && note ? { words, note: marked(note), told: 1 } : { words, note: undefined, told: 0 };
}

// What goes under a message's head, and the record of it once that message left.
interface Said {
  text: string;
  record: () => void;
}

// A topic is the name of a thread: the same rules, with its spacing tidied.
function topicName(topic: string, threadId: number | null): string {
  const name = topic.trim().replace(/ +/g, ' ');
  if (threadId !== null) {
    throw new MurmurError('bad_request', 'topic and threadId cannot go together');
  }
  if (name === '' || name.length > THREAD_NAME_MAX || /[\u0000-\u001f\u007f]/.test(topic)) {
    throw new MurmurError('bad_request', 'topic must be 1 to ' + String(THREAD_NAME_MAX) + ' characters without control characters');
  }
  return name;
}

// At most three names, then how many more.
function namesOf(people: string[]): string {
  return people.slice(0, 3).join(', ') + (people.length > 3 ? ' and ' + String(people.length - 3) + ' more' : '');
}

// What people read for a thread: the channel or the people of a general one, else a name the owner gave, the
// assistant's title, the topic, the first line.
function labelOf(t: { direct: string | null; general: string[] | null; name: string | null; ownName: boolean; title: string | null; first: string }): string {
  if (t.direct !== null) {
    return 'Direct: ' + t.direct;
  }
  if (t.general !== null) {
    return 'General: ' + namesOf(t.general);
  }
  return (t.ownName ? t.name : (t.title ?? t.name)) ?? firstLine(t.first).slice(0, 100);
}

// A line of a message as a thread name.
function asName(line: string): string {
  // The last replace drops the half of a pair the cut left.
  return line.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, THREAD_NAME_MAX).replace(/[\ud800-\udbff]$/, '');
}

const wordsIn = (line: string): Set<string> => new Set(line.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
const numbersIn = (words: Set<string>): string => [...words].filter((w) => /\d/.test(w)).sort().join(' ');
const holds = (line: string, earlier: string): boolean => [...wordsIn(earlier)].every((w) => wordsIn(line).has(w));

// Two questions of one session. Another number is another matter: a pull request, a version, a round.
function sameQuestion(a: string, b: string): boolean {
  const [x, y] = [wordsIn(a), wordsIn(b)];
  const both = [...x].filter((w) => y.has(w)).length;
  return a === b || (both / (x.size + y.size - both) >= SAME_QUESTION && numbersIn(x) === numbersIn(y));
}

function sameTopic(a: string, b: string): boolean {
  const key = (s: string): string => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  return key(a) === key(b);
}

// For a list or search of one group: another's thread names its group, null for none.
function askedBy(group: string | undefined, own: string | null): { asked?: string | null } {
  return group === undefined || own === group ? {} : { asked: own };
}

// The local midnight that starts the day `after` days past `day`.
function midnight(day: string, after: number): number {
  const at = new Date(day + 'T00:00');
  return at.setDate(at.getDate() + after);
}

// What the owner's answers carry beside a thread's name.
export interface Titled {
  title?: string;
  theme?: string;
  titleBy?: 'assistant';
  undo?: number;
  label: string;
  part?: number;
}

export class MurmurCore {
  private readonly store: Store;
  private readonly events: CoreEvents;
  private readonly nowFn: () => number;
  // Sliding send-rate window per sender and duplicate fingerprints. Both are
  // in-memory by design: limits reset when the broker restarts.
  private readonly sendTimes = new Map<string, number[]>();
  private readonly dupTimes = new Map<string, number[]>();
  // Current hook presence. The peers table columns hook_state and
  // last_hook_activity_at have no writer method in Store, so hook events are
  // tracked here for the process lifetime and status() falls back to the
  // persisted row values when no override exists.
  private readonly hookOverrides = new Map<string, { state: 'busy' | 'idle'; at: number }>();
  // Set by the broker: does the handle have a live mcp or adapter connection.
  hasTools: (handle: string) => boolean = () => false;
  // Set by the broker, which knows the home: where a file's content is on its machine.
  filePath: (file: { sha: string; type: string }) => string = String;
  // Set by the broker: is a live mcp or adapter connection open from this
  // host. A session on another machine has no process here to look up, so
  // that connection is its liveness.
  hostConnected: (host: { hostPid: number; hostStart: string; hostMachine: string | null }) => boolean = () => false;
  // Process table source for session liveness, asked only for the pids that
  // matter; injectable for tests.
  private readonly procTable: (pids: number[]) => ProcTable;
  // Where the boot id of the machine this broker runs on is read ('' when
  // unreadable): its host references are judged by the process table, every
  // other machine's by a connection, a lease or the startup grace. A function
  // is read each time, since the broker retries a read that failed at start.
  private readonly machineSource: () => string;
  // The own machine as last read, to see it appear.
  private seenMachine: string;
  private readonly startedAt: number;

  constructor(store: Store, events: CoreEvents, now?: () => number, procTable?: (pids: number[]) => ProcTable, machine?: string | (() => string)) {
    this.store = store;
    this.events = events;
    this.nowFn = now ?? Date.now;
    this.procTable = procTable ?? ((pids) => liveTable(pids));
    this.machineSource = typeof machine === 'function' ? machine : machine === undefined ? thisMachine : () => machine;
    this.seenMachine = this.machineSource();
    this.startedAt = this.nowMs();
  }

  private withFiles<T extends MessageSummary>(message: T): T {
    const files = this.store.filesOf(message.id);
    return files.length === 0 ? message : { ...message, files: files.map(({ id, name, type, size }) => ({ id, name, type, size })) };
  }

  private summary(row: MessageRow): MessageSummary {
    return this.withFiles(summaryOf(row));
  }

  private full(row: MessageRow): MessageFull {
    return this.withFiles(fullOf(row));
  }

  // Whether a session is known to run on the broker's machine. Only such a one is shown a path of it.
  here(handle: string): boolean {
    return this.store.sessionsForHandle(handle).find((s) => s.state !== 'ended')?.hostMachine === null;
  }

  // A repeat is the same words with the same files. A command line uploads anew each time, so content and names count, not ids.
  private saidWith(body: string, files: number[] = []): string {
    return body + files.map((id) => { const f = this.store.fileById(id)!; return '\u0000' + f.sha + f.name; }).join('');
  }

  // The lines a session reads under a message's text, one for each file; '' without any. They count toward no limit.
  fileLines(messageId: number, away: boolean): string {
    return this.store.filesOf(messageId)
      .map((f) => '\n' + fileLine(f, away ? 'run murmur file f' + String(f.id) : this.filePath(f)))
      .join('');
  }

  // Before anything is written: a message takes all of its files or none.
  private checkFiles(sender: string, files: number[] | undefined): void {
    if (files === undefined) {
      return;
    }
    if (files.length < 1 || files.length > FILES_A_MESSAGE || new Set(files).size !== files.length) {
      throw new MurmurError('bad_request', 'a message takes 1 to ' + String(FILES_A_MESSAGE) + ' files, each once');
    }
    for (const id of files) {
      if (this.store.fileById(id)?.by !== sender) {
        throw new MurmurError('unknown_file', 'unknown file: ' + String(id));
      }
    }
  }

  // The boot id of this broker's machine. A broker that could not read it at
  // start and now can finds rows that clients wrote under that id while it was
  // taken for another machine: they are its own, so they are re-keyed once, and
  // the process table judges them from then on.
  private ownMachine(): string {
    const read = this.machineSource();
    if (read !== this.seenMachine) {
      // No row is keyed to '', so losing the id re-keys nothing.
      this.store.rekeyMachine(read);
      this.seenMachine = read;
    }
    return read;
  }

  // The machine a host reference names as stored (its boot id): null for this
  // broker's own machine and for a client that sends none (an old client, or one
  // that cannot read a boot id). A broker with no boot id of its own takes every
  // client that sends one for another machine, so handles are never shared.
  // Two names are one machine when their boot ids are; the host name is never
  // compared.
  machineKey(host: { machine?: string }): string | null {
    const own = this.ownMachine();
    return host.machine === undefined || host.machine === own ? null : host.machine;
  }

  // The machine, label and fingerprint to store on an event of a known session.
  // An event that carries no machine at all (a client whose boot id read
  // failed) leaves what the session had; one that carries a machine sets it, and
  // keeps the label and the fingerprint when it carries none for the same
  // machine.
  private machineFields(row: SessionRow, host: HostRef): { hostMachine: string | null; hostLabel: string | null; hostFingerprint: string | null } | Record<string, never> {
    if (host.machine === undefined && row.hostMachine !== null) {
      return {};
    }
    const key = this.machineKey(host);
    const same = key === row.hostMachine;
    return {
      hostMachine: key,
      hostLabel: this.labelOf(host) ?? (same ? row.hostLabel : null),
      hostFingerprint: this.fingerprintOf(host) ?? (same ? row.hostFingerprint : null),
    };
  }

  // The fingerprint stored with a machine other than this broker's.
  private fingerprintOf(host: HostRef): string | null {
    return this.machineKey(host) === null ? null : (host.machineFingerprint ?? null);
  }

  // The host name label stored with a machine other than this broker's.
  private labelOf(host: HostRef): string | null {
    return this.machineKey(host) === null ? null : (host.machineName ?? null);
  }

  // The session of this host process. A client that gains a machine id (an
  // upgrade) finds the row an old client of the same process wrote without one,
  // and a client that sends none (its boot id read failed this once) finds the
  // row that carries one, in both cases only when no live process of this
  // machine has that pid and start and the CLI ids do not conflict (an event and
  // a row that both carry one and differ are two sessions). The row takes the
  // machine of the event when it has one, so one session never becomes two. An
  // event and a row that both carry a folder and differ are two sessions too:
  // the same pid and start second can come up on two machines started from one
  // image.
  private rowAt(host: HostRef, cliSessionId: string | null = null, cwd?: string): SessionRow | null {
    const key = this.machineKey(host);
    const row = this.store.sessionByHost(host.hostPid, host.hostStart, key);
    if (row !== null) {
      return row;
    }
    // The rows of this pid and start that could be this session: rows of one
    // machine only, since the host of an event without a machine could be any.
    const rows = this.store.sessionsOfHost(host.hostPid, host.hostStart).filter((r) => key === null || r.hostMachine === null);
    const table = rows.length === 0 ? new Map() : this.safeProcTable([host.hostPid]);
    const found = rows.filter(
      (r) =>
        r.state !== 'ended' &&
        !(cliSessionId !== null && r.cliSessionId !== null && r.cliSessionId !== cliSessionId) &&
        !(cwd !== undefined && r.cwd !== null && r.cwd !== cwd) &&
        !isAlive(table, r.hostPid, r.hostStart),
    );
    const other = found[0];
    if (other === undefined || found.some((r) => r.hostMachine !== other.hostMachine)) {
      return null;
    }
    if (key !== null) {
      this.store.updateSession(other.id, { hostMachine: key, hostLabel: this.labelOf(host), hostFingerprint: this.fingerprintOf(host) });
    }
    return this.store.sessionById(other.id);
  }

  private nowMs(): number {
    return this.nowFn();
  }

  register(arg: { handle: string; display?: string; role?: string; existing?: string }): RegisterResult {
    if (!HANDLE_RE.test(arg.handle)) {
      throw new MurmurError('bad_request', 'invalid handle: ' + arg.handle);
    }
    refuseReserved(arg.handle);
    if (arg.existing !== undefined && arg.existing !== arg.handle) {
      if (this.store.getPeer(arg.existing) === null) {
        throw new MurmurError('unknown_handle', 'unknown handle: ' + arg.existing);
      }
      try {
        this.store.renamePeer(arg.existing, arg.handle);
      } catch (err) {
        // renamePeer rejects a target handle that is already occupied.
        throw new MurmurError('bad_request', err instanceof Error ? err.message : 'rename failed');
      }
    }
    // Owner is never granted here; owner rows are only created by init.
    this.store.upsertPeer(arg.handle, arg.display ?? null, arg.role ?? null, false, this.nowMs());
    return { handle: arg.handle, owner: false };
  }

  // Expands groups to their members (never the sender, unless named directly),
  // validates every handle, dedups while preserving order, and rejects an empty
  // result. @name is always a group; a bare name is a handle, or a group when
  // no peer has that handle. groups lists the entries that resolved as groups.
  // direct collects the handles named by themselves.
  // allowNone: tags may still bring someone.
  resolveRecipients(to: string[], sender?: string, direct?: Set<string>, allowNone = false): { recipients: string[]; groups: string[] } {
    const out: string[] = [];
    const groups: string[] = [];
    const seen = new Set<string>();
    let emptied: string | undefined;
    const add = (handle: string): void => {
      if (this.store.getPeer(handle) === null) {
        throw new MurmurError('unknown_handle', 'unknown handle: ' + handle);
      }
      if (!seen.has(handle)) {
        seen.add(handle);
        out.push(handle);
      }
    };
    for (const entry of to) {
      const stripped = stripGroupPrefix(entry);
      const group = this.store.listGroups().find((g) => g.name === stripped);
      // @name is the group of that name, else the session.
      const session = group === undefined && entry.startsWith('@') && this.store.getPeer(stripped) !== null;
      if (session || (!entry.startsWith('@') && (group === undefined || this.store.getPeer(entry) !== null))) {
        const name = session ? stripped : entry;
        const handle = this.store.getPeer(name) === null ? this.handleForName(name) : name;
        add(handle);
        direct?.add(handle);
        continue;
      }
      if (group === undefined) {
        throw this.unknownGroup(stripped);
      }
      if (!groups.includes(stripped)) {
        groups.push(stripped);
      }
      const away = this.archivedAmong(group.members);
      for (const member of group.members) {
        if (member === sender) {
          continue;
        }
        if (away.has(member)) {
          emptied ??= stripped;
        } else {
          add(member);
        }
      }
    }
    if (out.length === 0 && allowNone) {
      return { recipients: out, groups };
    }
    if (out.length === 0 && emptied !== undefined) {
      throw new MurmurError('bad_request', 'everyone in @' + emptied + ' is archived; name a session to bring it back');
    }
    if (out.length === 0) {
      throw new MurmurError('bad_request', 'no recipients resolved');
    }
    return { recipients: out, groups };
  }

  // The names a text tags that mean something: a group, a session, the thread's
  // group, or from the dashboard every session. Any other @everyone only earns a line.
  private tagsFor(sender: string, body: string, dashboard = false): { names: string[]; everyone: boolean; notes: string[] } {
    const groups = new Set(this.store.listGroups().map((g) => g.name));
    const tags = tagsIn(body);
    return {
      names: tags.filter((n) => n === 'team' || (n !== sender && n !== 'everyone' && (groups.has(n) || this.store.getPeer(n) !== null))),
      everyone: dashboard && tags.includes('everyone'),
      notes: !dashboard && tags.includes('everyone') ? [EVERYONE_IS_THE_OWNERS] : [],
    };
  }

  // The list a sender wrote plus whom the text tags, by the one rule of a list.
  // team: the group of the thread. direct gets the sessions named by themselves.
  // answered: someone gets the message whatever the tags bring (a reply's asker).
  // A tag that brings nobody refuses nothing: it becomes a line in notes.
  private withTags(
    sender: string,
    written: string[],
    tags: ReturnType<MurmurCore['tagsFor']>,
    team: string | null,
    direct: Set<string>,
    answered = false,
  ): { recipients: string[]; groups: string[]; tagged: string[]; all: string[]; notes: string[] } {
    const entries: string[] = [];
    const notes = [...tags.notes];
    for (const name of tags.names) {
      if (name === 'team' && team === null) {
        notes.push('@team reached nobody: this thread has no group');
        continue;
      }
      const entry = '@' + (name === 'team' ? team : name);
      if (this.resolveRecipients([entry], sender, undefined, true).recipients.length === 0) {
        notes.push('@' + name + ' reached nobody');
      } else {
        entries.push(entry);
      }
    }
    const some = entries.length > 0 || tags.everyone || tags.notes.length > 0;
    const mine = written.length === 0 ? [] : this.resolveRecipients(written, sender, direct, some).recipients;
    const named = written.length + entries.length === 0
      ? { recipients: [], groups: [] }
      : this.resolveRecipients([...written, ...entries], sender, direct, answered || tags.everyone || tags.notes.length > 0);
    let all: string[] = [];
    if (tags.everyone) {
      const peers = this.store.listPeers().filter((p) => !p.isOwner && p.handle !== sender).map((p) => p.handle);
      const away = this.archivedAmong(peers);
      all = peers.filter((h) => !away.has(h) && !named.recipients.includes(h));
    }
    const recipients = [...named.recipients, ...all];
    if (recipients.length === 0 && !answered) {
      throw new MurmurError('bad_request', notes[0] ?? 'no recipients resolved');
    }
    return { recipients, groups: named.groups, tagged: named.recipients.filter((h) => !mine.includes(h)), all, notes };
  }

  private unknownGroup(name: string): MurmurError {
    const names = this.store.listGroups().map((g) => g.name).slice(0, GROUPS_NAMED_MAX);
    return new MurmurError('unknown_group', 'unknown group: ' + name + (names.length === 0 ? '' : '; the groups are: ' + names.join(', ')));
  }

  // The group a list of names stands for: its members listed exactly, else
  // every one of them that is not archived, whether or not the archived are listed.
  private namedGroup(recipients: string[], sender: string): string | null {
    const groups = this.store.listGroups();
    const exact = groupOfMembers(groups, recipients, sender);
    if (exact !== null || recipients.length < 2) {
      return exact;
    }
    // Only a group that holds every listed name, so no stranger is ever left out.
    const holding = groups.filter((g) => recipients.every((h) => g.members.includes(h)));
    const away = this.archivedAmong([...new Set(holding.flatMap((g) => g.members))]);
    const awake = recipients.filter((h) => !away.has(h));
    if (awake.length === 0) {
      return null;
    }
    // Its archived members are listed all or not at all: some of them is naming them.
    const meant = holding.filter((g) => {
      const gone = g.members.filter((m) => away.has(m));
      const listed = gone.filter((m) => recipients.includes(m)).length;
      return listed === 0 || listed === gone.length;
    });
    return groupOfMembers(meant.map((g) => ({ name: g.name, members: g.members.filter((m) => !away.has(m)) })), awake, sender, 1);
  }

  // A bare name that is no handle: a session's display name (case-insensitive)
  // or a name whose slug is a handle. Several matches are ambiguous. No match
  // keeps the plain unknown handle error.
  private handleForName(name: string): string {
    const lower = name.toLowerCase();
    const slug = slugify(name);
    const found = this.store
      .listPeers()
      .filter((p) => p.handle === slug || p.display?.toLowerCase() === lower)
      .map((p) => p.handle);
    if (found.length > 1) {
      throw new MurmurError('bad_request', 'ambiguous name ' + name + ', use one of: ' + found.join(', '));
    }
    return found[0] ?? name;
  }

  // What a resolved target stands for: a group stays as typed, a name becomes
  // its handle. Only for a send or reply whose targets did resolve.
  namedHandle(entry: string): string {
    if (entry.startsWith('@') || this.store.getPeer(entry) !== null || this.store.listGroups().some((g) => g.name === entry)) {
      return entry;
    }
    return this.handleForName(entry);
  }

  // Rate, duplicate and cap checks for one intended send. A send that passes
  // every check consumes one rate slot and one duplicate fingerprint; a send
  // rejected by any check consumes none.
  // asked: the recipients that make a repeat a duplicate; a reply leaves out the ones it adds.
  // place: the message a reply answers or the thread a send names. It counts for the owner alone, whose dashboard takes a
  // refused repeat as arrived. An agent's repeat is refused anywhere: two that answer each other with the same words must stop.
  // repeats: the same words may go out again (a session's question, asked anew).
  checkLimits(sender: string, body: string, recipients: string[], asked = recipients, place = '', repeats = false): void {
    const ts = this.nowMs();
    const times = this.sendTimes.get(sender) ?? [];
    const recent = times.filter((t) => ts - t < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX_SENDS) {
      throw new MurmurError(
        'rate_limited',
        'sender ' + sender + ' already sent ' + String(recent.length) + ' messages within ' + String(RATE_WINDOW_MS) + 'ms',
      );
    }
    const at = this.store.getPeer(sender)?.isOwner === true ? place : '';
    const fingerprint = sender + '\u0000' + body + '\u0000' + JSON.stringify(asked) + '\u0000' + at;
    const dups = this.dupTimes.get(fingerprint) ?? [];
    const freshDups = dups.filter((t) => ts - t < DUP_WINDOW_MS);
    if (freshDups.length > 0 && !repeats) {
      throw new MurmurError(
        'duplicate',
        'identical message from ' + sender + ' already sent within ' + String(DUP_WINDOW_MS) + 'ms',
      );
    }
    // The inbox cap guards the backlog not yet proven in the session: a
    // delivered message is in the session, and counting it would let replies that
    // are never acked fill the cap and block every later reply to the asker.
    const full = recipients.filter((h) => this.store.backlog(h) >= UNREAD_CAP);
    const [first] = full;
    if (first !== undefined) {
      const waiting = String(this.store.backlog(first));
      const refused = new MurmurError('cap_inbox', 'recipient ' + first + ' already has ' + waiting + ' deliveries waiting (queued or sent)');
      refused.full = full;
      throw refused;
    }
    recent.push(ts);
    this.sendTimes.set(sender, recent);
    freshDups.push(ts);
    this.dupTimes.set(fingerprint, freshDups);
  }

  // The group a thread the starter sends to these groups belongs to.
  groupFor(starter: string, sentTo: string[]): string | null {
    return groupForStarter(this.store.listGroups(), this.store.getPeer(starter)?.isOwner === true, starter, sentTo);
  }

  send(
    sender: string,
    arg: {
      threadId: number | null;
      to: string[];
      body: string;
      references?: string[];
      mode?: DeliveryMode;
      kind?: MessageKind;
      supersedes?: number;
      newThread?: boolean;
      topic?: string;
      purpose?: string;
      via?: string | null;
      // Sent from the dashboard's own connection: only there does @everyone count.
      dashboard?: boolean;
      // The body quotes a session's reply: a name or message id in it tags and links nothing, it may repeat, and a new
      // thread takes the sender's one group.
      quoted?: boolean;
      files?: number[];
    },
  ): { result: SendResult; pushes: PushTarget[] } {
    this.checkKind(arg.kind);
    this.checkFiles(sender, arg.files);
    const topic = arg.topic === undefined ? undefined : topicName(arg.topic, arg.threadId);
    if (arg.purpose !== undefined) {
      checkAbout('purpose', arg.purpose, PURPOSE_MAX);
    }
    if (arg.supersedes !== undefined) {
      if (arg.kind !== 'decision' && arg.kind !== 'pivot') {
        throw new MurmurError('bad_request', 'supersedes needs kind decision or pivot');
      }
      if (this.store.messageById(arg.supersedes) === null) {
        throw new MurmurError('bad_request', 'supersedes names an unknown message: ' + String(arg.supersedes));
      }
    }
    let mode: DeliveryMode = arg.mode ?? (arg.kind !== undefined && CARD_KINDS.includes(arg.kind) ? 'notify' : 'push');
    const direct = new Set<string>();
    const tags = arg.quoted === true ? { names: [], everyone: false, notes: [] } : this.tagsFor(sender, arg.body, arg.dashboard);
    // An announcement wakes, whatever its kind: a card would lapse.
    mode = tags.everyone ? arg.mode ?? 'push' : mode;
    // The written list alone says where the message goes; tags only add readers.
    const some = tags.names.length > 0 || tags.everyone || tags.notes.length > 0;
    const resolved = arg.to.length === 0 && some ? { recipients: [], groups: [] } : this.resolveRecipients(arg.to, sender, direct, some);
    // Naming one group's members is talking to the group: it leaves the archived
    // ones asleep, and with no thread named it is a send to that group.
    const match = resolved.groups.length === 0 ? this.namedGroup(resolved.recipients, sender) : null;
    // The owner picking those names is naming them: nobody is left out.
    const away = match === null || this.store.getPeer(sender)?.isOwner === true ? null : this.archivedAmong(resolved.recipients);
    const awake = away === null ? [] : resolved.recipients.filter((h) => !away.has(h));
    const written = awake.length === 0 ? resolved.recipients : awake;
    const plain = arg.threadId === null && arg.newThread !== true && topic === undefined;
    const named = plain ? match : null;
    const groups = named === null ? resolved.groups : [named];
    // With a new thread asked for, naming a group's members still talks to it.
    // A group only the owner starts threads in, named or named by its members, stays the thread's, so the send is refused.
    const mine = this.groupsOf(sender);
    const sentGroups = match === null ? resolved.groups : [match];
    const aimed = sentGroups.filter((g) => mine.includes(g));
    const owned = aimed.length === 1 && this.onlyOwnerStarts(sender, aimed[0] as string)
      ? (aimed[0] as string)
      // One the sender is not in never becomes the thread's.
      : this.groupFor(sender, mine.length === 0 ? sentGroups : sentGroups.filter((g) => !this.onlyOwnerStarts(sender, g)));
    // What goes to the owner alone, and what the owner writes to one session alone, goes to that session's channel.
    const channel = arg.threadId !== null || tags.everyone || resolved.groups.length > 0 ? null : this.channelFor(sender, arg, written, tags.names, topic);
    // A send to one group, with no thread named, continues that group's conversation,
    // unless the sender belongs to other groups only.
    const group = channel === null && plain && groups.length === 1 && this.writesInto(sender, groups[0] as string) ? (groups[0] as string) : null;
    let existing = channel === null ? arg.threadId : this.store.channelOf(channel);
    let closedTopic = false;
    if (channel !== null) {
      // A channel is always found, closed or not: the message reopens it.
    } else if (topic !== undefined) {
      const named = (of: string | null) => this.store.namedThreads(of, sender).find((t) => sameTopic(t.name, topic));
      // A session whose only group is such a one still finds its open topics.
      const theirs = mine.length === 1 && this.onlyOwnerStarts(sender, mine[0] as string) ? named(mine[0] as string) : undefined;
      const found = theirs?.open === true ? theirs : named(owned);
      closedTopic = found?.open === false;
      existing = found?.id ?? null;
    } else if (group !== null) {
      existing = this.openGroupThread(group);
    }
    let passed: number[] = [];
    let continues: number | undefined;
    ({ existing, continues, passed } = this.pastFull(existing));
    // Going on from a full conversation must not bring a closed one back.
    if (group !== null && existing !== null && !this.continuable(existing)) {
      existing = null;
    }
    const team = existing ?? continues;
    const target = channel !== null ? null : team === undefined ? owned : this.store.threadMeta(team)?.group ?? null;
    // What a session asks its user goes out from everywhere.
    if (team !== undefined && arg.quoted !== true) {
      this.checkIn(team, sender);
    }
    const full = this.withTags(sender, arg.to, tags, target, direct);
    // Sessions the written list leaves asleep stay asleep unless the text names them.
    const wanted = [...new Set([...written, ...full.recipients.filter((h) => full.tagged.includes(h) || full.all.includes(h))])];
    // Without a topic the same people go on in the thread they have. An announcement starts its own.
    const general = channel === null && plain && group === null && !tags.everyone;
    const people = [...new Set([sender, ...wanted])];
    if (general) {
      ({ existing, continues, passed } = this.pastFull(this.store.generalThread(owned, people)));
    }
    const at = existing ?? continues;
    const begins = (existing === null && continues === undefined) || closedTopic;
    // A channel belongs to no group, also where its session is all of one.
    const sentTo = channel === null ? [...groups, ...full.groups] : [];
    this.checkStarts(sender, [...(begins ? [target] : []), ...(plain ? sentTo : sentTo.filter((g) => g !== target))]);
    const here = this.within(at, sender, wanted, (h) => direct.has(h));
    const recipients = here.names;
    if (recipients.length === 0) {
      throw new MurmurError('bad_request', here.notes.join('. ') || 'everyone you named is out of this thread');
    }
    const announced = new Set(tags.everyone ? recipients : []);
    const fullInbox = this.leftOut(recipients, (h) => announced.has(h) || (match === null && direct.has(h)));
    const reached = recipients.filter((h) => !fullInbox.includes(h));
    this.checkLimits(sender, this.saidWith(arg.body, arg.files), reached.filter((h) => !announced.has(h)), some ? arg.to : recipients, 't' + String(arg.threadId) + (topic ?? ''), arg.quoted);
    this.store.setArchived(reached, null);
    here.back.forEach((h) => this.store.setLeft(at as number, h, null));
    const ts = this.nowMs();
    let threadId: number;
    let left: string | null = null;
    if (existing === null) {
      // A channel has no name, and a general thread with one would pass for a topic.
      const from = continues === undefined ? undefined : { threadId: continues, name: this.isLane(continues) ? '' : this.titleOf(continues) };
      // Before the next part exists: the page is of the parts so far.
      left = continues === undefined ? null : this.handoffFor(continues);
      threadId = this.store.createThread(sender, ts, from, from === undefined && channel === null ? owned : null);
      if (topic !== undefined && from === undefined) {
        if (channel === null) {
          this.store.updateThread(threadId, { name: topic, namedBy: sender });
        }
      }
      if (topic !== undefined && from === undefined && channel === null && arg.purpose !== undefined) {
        this.store.setAbout(threadId, { purpose: arg.purpose }, ts);
        this.store.sawAbout(sender, threadId, ts);
      }
      if (left !== null) {
        this.store.setHandoff(threadId, left);
        this.store.sawHandoff(sender, threadId);
      }
      // One that goes on from a full thread takes its marks over.
      if (from === undefined && (channel !== null || general)) {
        this.store.setLane(threadId, channel);
      }
    } else {
      if (this.store.messageCount(existing) === 0) {
        throw new MurmurError('unknown_thread', 'unknown thread: ' + String(existing));
      }
      threadId = existing;
    }
    const appended = this.append({
      threadId,
      sender,
      body: arg.body,
      refs: arg.references ?? [],
      mode,
      isReply: false,
      inReplyTo: null,
      verdict: null,
      via: arg.via ?? null,
      kind: arg.kind ?? null,
      supersedes: arg.supersedes ?? null,
      groups: [...new Set(sentTo)],
      toAll: tags.everyone,
      ownerBy: this.ownerBy(sender, arg.dashboard),
      createdAt: ts,
    });
    this.store.attachFiles(appended.id, arg.files ?? []);
    if (tags.everyone) {
      this.store.dropOlderAnnouncements(threadId, appended.id, reached, ts);
    }
    if (existing === null && continues === undefined && arg.quoted !== true && channel === null) {
      this.store.linkParent(threadId, arg.body, arg.references ?? []);
    }
    if (existing !== null) {
      this.reopen(threadId, sender, ts);
    } else if (group !== null) {
      // Only once the message is stored, so the pointer never names an empty thread.
      this.store.setGroupThread(group, threadId);
    }
    for (const id of passed) {
      this.store.moveGroupThread(id, threadId);
    }
    this.store.addDeliveries(appended.id, reached, ts);
    this.events.onAppend({ threadId, messageId: appended.id, isReply: false, sender });
    const row = this.store.messageById(appended.id);
    if (row === null) {
      throw new MurmurError('internal', 'appended message vanished: ' + String(appended.id));
    }
    const deliveries = this.store.getDeliveries(appended.id).map(deliveryInfoOf);
    const tagged = full.tagged.filter((h) => reached.includes(h));
    // An announcement would list everyone who is gone.
    const dropped = channel !== null && this.store.getPeer(sender)?.isOwner !== true && (arg.topic !== undefined || arg.purpose !== undefined || arg.newThread === true)
      ? ['topic left out: what you write to ' + recipients[0]! + ' alone goes to your direct channel']
      : [];
    // The next part of a full one is no new channel or thread.
    const opened = existing === null && continues === undefined;
    const lane = channel !== null ? this.channelNote(sender, channel, opened) : general ? this.generalNote(sender, threadId, opened, people) : null;
    const notes = [...dropped, ...(lane ?? this.placeNote(sender, threadId, existing === null)), ...this.awayNotes(tags.everyone ? recipients.filter((h) => written.includes(h)) : recipients, ts), ...full.notes, ...here.notes, ...this.aboutNote(sender, threadId, appended.id),
      ...(left === null ? [] : ['t' + String(continues) + ' was full, this goes on in t' + String(threadId) + ', which begins with a handoff'])];
    return {
      result: {
        messageId: appended.id,
        threadId,
        seq: appended.seq,
        via: row.via,
        deliveries,
        ...(continues === undefined ? {} : { continues }),
        ...(fullInbox.length === 0 ? {} : { fullInbox }),
        ...(notes.length === 0 ? {} : { notes }),
        ...(tagged.length === 0 ? {} : { tagged }),
        ...(tags.everyone ? { everyone: true as const } : {}),
      },
      pushes: this.pushesFor(row, reached, mode),
    };
  }

  // The session whose channel a send without a thread goes to: it names the owner alone, or it is the owner's to one
  // session alone without a topic or a new thread asked for.
  private channelFor(sender: string, arg: { newThread?: boolean }, written: string[], tagged: string[], topic: string | undefined): string | null {
    const named = [...new Set([...written, ...tagged.filter((n) => n !== 'team')])];
    const peer = named.length === 1 && named[0] !== sender ? this.store.getPeer(named[0] as string) : null;
    if (peer === null || this.store.listGroups().some((g) => g.name === peer.handle)) {
      return null;
    }
    if (this.store.getPeer(sender)?.isOwner === true) {
      return topic === undefined && arg.newThread !== true ? peer.handle : null;
    }
    return peer.isOwner ? sender : null;
  }

  // The part that still takes messages: past the full ones, null when the last of them is full too.
  private pastFull(threadId: number | null): { existing: number | null; continues: number | undefined; passed: number[] } {
    let existing = threadId;
    const passed: number[] = [];
    while (existing !== null && this.store.messageCount(existing) >= THREAD_CAP) {
      passed.push(existing);
      existing = this.store.continuationOf(existing);
    }
    return { existing, continues: passed.at(-1), passed };
  }

  // Where a message landed is news only when the channel was just opened.
  private channelNote(sender: string, channel: string, created: boolean): string[] {
    if (!created) {
      return [];
    }
    const owner = this.store.listPeers().find((p) => p.isOwner)!.handle;
    return [sender === channel ? 'opened your direct channel with ' + owner : 'opened the direct channel of ' + channel];
  }

  // For a general thread: that it was just opened, or that more people read it than were named.
  private generalNote(sender: string, threadId: number, created: boolean, named: string[]): string[] {
    const people = this.store.threadPeople(threadId);
    if (!created) {
      return people.length > named.length ? ['went on in the general thread of ' + namesOf(people)] : [];
    }
    const { group } = this.store.threadMeta(threadId) as ThreadMeta;
    const opened = 'opened a general thread of ' + namesOf(people);
    if (group === null) {
      return [opened, ...this.placeNote(sender, threadId, true)];
    }
    const asked = this.store.askedGroups(threadId);
    const open = this.store.namedThreads(group, sender).filter((t) => t.open).slice(0, 3).map((t) => t.name);
    const across = asked.length === 0 ? '' : ', asked of ' + asked.join(', ') + ': reply here or send with threadId ' + String(threadId) + ' to go on, topic for another piece of work';
    return [opened + ' in ' + group + across + (open.length === 0 ? '' : '. Open topics: ' + open.join(', '))];
  }

  // Who of these names is still in the thread. The others get nothing, and a sender who meant one of them is told;
  // the owner meaning one of them brings it back.
  private within(threadId: number | undefined, sender: string, names: string[], meant: (handle: string) => boolean): { names: string[]; back: string[]; notes: string[] } {
    const left = threadId === undefined ? new Map<string, boolean>() : this.store.leftThread(threadId);
    const owner = this.store.getPeer(sender)?.isOwner === true;
    const named = names.filter((h) => left.has(h) && meant(h));
    return {
      names: names.filter((h) => !left.has(h) || (owner && meant(h))),
      back: owner ? named : [],
      notes: owner ? [] : named.map((h) => h + (left.get(h) === true ? ' was removed from' : ' left') + ' this thread and did not get this; only the owner can add it back'),
    };
  }

  private checkIn(threadId: number, sender: string): void {
    const removed = this.store.leftThread(threadId).get(sender);
    if (removed !== undefined) {
      throw new MurmurError('bad_request', 'you ' + (removed ? 'were removed from' : 'left') + ' thread ' + String(threadId) +
        '; only the owner can add you back. To write elsewhere, set another topic');
    }
  }

  // The groups a session is in; the owner counts as in none.
  groupsOf(handle: string): string[] {
    return this.store.getPeer(handle)?.isOwner === true ? [] : this.store.listGroups().filter((g) => g.members.includes(handle)).map((g) => g.name);
  }

  private writesInto(sender: string, group: string): boolean {
    const mine = this.groupsOf(sender);
    return mine.length === 0 || mine.includes(group);
  }

  // Notices murmur posts in the owner's name are not their words and carry no mark.
  private ownerBy(sender: string, dashboard = false): OwnerBy | null {
    return this.store.getPeer(sender)?.isOwner !== true ? null : dashboard ? 'dashboard' : 'command';
  }

  // The one rule of a group set to "only the owner starts threads".
  private onlyOwnerStarts(sender: string, group: string | null): boolean {
    return group !== null && this.store.getPeer(sender)?.isOwner !== true && this.ownerStarts(group);
  }

  ownerStarts(name = ''): boolean {
    return this.store.listGroups().some((g) => g.name === stripGroupPrefix(name) && g.starters === 'owner');
  }

  hasAbout(name: string | undefined): boolean {
    return name !== undefined && this.store.listGroups().some((g) => g.name === stripGroupPrefix(name) && (g.description !== undefined || g.note !== undefined));
  }

  private checkStarts(sender: string, groups: Array<string | null>): void {
    const group = groups.find((g) => this.onlyOwnerStarts(sender, g));
    if (group === undefined) {
      return;
    }
    const owner = this.store.listPeers().find((p) => p.isOwner)!.handle;
    const open = this.store.openThreads(group as string, 3).map((id) => 't' + String(id) + ' ' + this.titleOf(id));
    throw new MurmurError('owner_starts', 'only ' + owner + ' starts threads in @' + String(group) + (open.length === 0
      ? ': it has no open thread yet'
      : ': write in one of its open threads, ' + open.join(', ')));
  }

  answerOnly(handle: string): string[] {
    return this.groupsOf(handle).filter((g) => this.onlyOwnerStarts(handle, g));
  }

  // The answer's one line on where the message landed.
  private placeNote(sender: string, threadId: number, created: boolean): string[] {
    const { group, name } = this.store.threadMeta(threadId) as ThreadMeta;
    if (group === null) {
      const mine = this.groupsOf(sender);
      return created && mine.length > 1
        ? ['in no group: you are in ' + mine.slice(0, -1).join(', ') + ' and ' + String(mine.at(-1)) + ', send to one of them or set the group of the thread']
        : [];
    }
    const count = this.store.messageCount(threadId);
    const size = ' (' + String(count) + (count === 1 ? ' message)' : ' messages)');
    if (this.store.listGroups().some((g) => g.name === group && g.threadId === threadId)) {
      return ['in ' + group + ', main conversation' + size];
    }
    if (name !== null) {
      return ['in ' + group + ', topic ' + name + size];
    }
    const asked = this.store.askedGroups(threadId);
    const across = asked.length > 0 ? 'in ' + group + ', asked of ' + asked.join(', ') : null;
    if (!created) {
      return across === null ? [] : [across];
    }
    const open = this.store.namedThreads(group, sender).filter((t) => t.open).slice(0, 3).map((t) => t.name);
    // A follow-up to another group would otherwise open one more thread each time.
    const line = across === null
      ? 'in ' + group + ', new thread without a topic'
      : across + ': reply here or send with threadId ' + String(threadId) + ' to go on, topic for another piece of work';
    return [line + (open.length === 0 ? '' : '. Open topics: ' + open.join(', '))];
  }

  // One line per recipient whose session ended or went silent over an hour ago.
  // The process table is read once, and only when someone looks gone.
  private awayNotes(recipients: string[], ts: number): string[] {
    const since = new Map<string, number>();
    for (const handle of recipients) {
      const peer = this.store.getPeer(handle) as PeerRow;
      if (peer.isOwner || this.hasTools(handle)) {
        continue;
      }
      const row = this.store.sessionsForHandle(handle)[0];
      // A handle that never ran a session has no end to date.
      if (row === undefined) {
        continue;
      }
      const heard = Math.max(row.updatedAt, Number(peer.lastSeenAt), Number(peer.lastHookActivityAt));
      if (ts - heard > AWAY_AFTER_MS) {
        since.set(handle, heard);
      }
    }
    if (since.size === 0) {
      return [];
    }
    const running = this.running([...since.keys()]);
    return [...since].filter(([handle]) => !running.has(handle)).map(([handle, at]) => {
      const waiting = this.store.backlog(handle);
      return handle + ' is offline since ' + new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ', ' +
        String(waiting) + (waiting === 1 ? ' message waits for it' : ' messages wait for it');
    });
  }

  // The group's conversation thread when a send may still continue it, full or
  // not: it is not resolved and not archived.
  private openGroupThread(group: string): number | null {
    const id = (this.store.listGroups().find((g) => g.name === group) as { threadId: number | null }).threadId;
    return id !== null && this.continuable(id) ? id : null;
  }

  private continuable(threadId: number): boolean {
    const meta = this.store.threadMeta(threadId);
    return meta !== null && meta.state === 'open' && !meta.archived;
  }

  // The recipients a full inbox drops: not the ones to keep, and nobody when none would remain.
  private leftOut(recipients: string[], keep: (handle: string) => boolean): string[] {
    const full = recipients.filter((h) => !keep(h) && this.store.backlog(h) >= UNREAD_CAP);
    return full.length < recipients.length ? full : [];
  }

  // Whether it is a direct channel or a general thread: neither has a name.
  private isLane(threadId: number): boolean {
    const { direct, general } = this.store.threadMeta(threadId) as ThreadMeta;
    return direct !== undefined || general !== undefined;
  }

  // What the thread that goes on from a full one is called: its name, else its first line.
  private titleOf(threadId: number): string {
    const name = this.store.threadMeta(threadId)!.name;
    if (name !== null) {
      return name;
    }
    const first = (this.store.threadRange(threadId, 0, 0)[0] as MessageRow).body.trim().split('\n')[0] as string;
    return asName(first);
  }

  // A new message brings a resolved or archived thread back.
  private reopen(threadId: number, by: string, ts: number): void {
    const meta = this.store.threadMeta(threadId) as ThreadMeta;
    if (meta.state !== 'open' || meta.archived) {
      this.store.updateThread(threadId, { state: null, stateAt: ts, stateBy: by, archivedAt: null });
    }
  }

  private checkKind(kind: MessageKind | undefined): void {
    if (kind !== undefined && !MESSAGE_KINDS.includes(kind)) {
      throw new MurmurError('bad_request', 'invalid kind: ' + String(kind));
    }
  }

  deliveriesOf(messageId: number): DeliveryInfo[] {
    return this.store.getDeliveries(messageId).map(deliveryInfoOf);
  }

  private pushesFor(row: MessageRow, recipients: string[], mode: DeliveryMode): PushTarget[] {
    return recipients.map((recipient) => ({ recipient, kind: this.pushKindFor(recipient, mode), ...this.rendered(row, recipient, recipients) }));
  }

  // One message as one recipient sees it, the same on every delivery path.
  rendered(row: MessageRow, recipient: string, recipients: string[]): Pick<PushTarget, 'message' | 'footer' | 'text'> {
    const message = this.full(row);
    const shell = !this.hasTools(recipient);
    const added = this.wasAdded(row, recipient);
    const { to, group } = this.addressed(row, message.groups, recipients);
    const text = renderDelivery(message, row.deliveredBody + this.fileLines(row.id, !this.here(recipient)), to, shell, added, group, recipients.length > 1, [...this.groupsOn(row, recipient), ...this.aboutOn(row, recipient)].map((said) => said.text).join('') + this.handoffOn(row, recipient));
    return { message, footer: replyFooter(message, shell, added), text };
  }

  // A group's description and note on the first of its messages that reaches a member after either changed. Cards carry none.
  private groupsOn(row: MessageRow, recipient: string): Said[] {
    if (row.mode !== 'push' || this.store.getPeer(recipient)?.isOwner === true) {
      return [];
    }
    const sentTo = row.groupsJson === null ? [] : JSON.parse(row.groupsJson) as string[];
    return this.store.listGroups()
      .filter((g) => g.aboutAt !== undefined && row.createdAt >= g.aboutAt && g.members.includes(recipient) &&
        (sentTo.includes(g.name) || this.store.threadHasGroup(row.threadId, g.name)))
      .flatMap(({ name, description, note, noteGone, aboutAt }) => {
        const say = toSay(this.store.knowsGroup(recipient, name), aboutAt!, row.id, noteGone === true ? '' : note);
        const text = (say.words && description !== undefined ? ' [@' + name + ', from ' + this.ownerName() + ': ' + marked(description) + ']' : '') +
          (say.note === undefined ? '' : this.groupNote(name, say.note));
        return text === '' ? [] : [{ text, record: () => this.store.sawGroup(recipient, name, aboutAt!, row.id, say.told) }];
      });
  }

  private ownerName(): string {
    return String(this.store.listPeers().find((p) => p.isOwner)?.handle);
  }

  private groupNote(group: string, note: string): string {
    return ' [note from ' + this.ownerName() + ' to @' + group + ': ' + note + ']';
  }

  // What a session hears of its groups at its start: each name with what it is for, then the notes. Counts as seen.
  groupsAtStart(handle: string): { named: string[]; notes: string } {
    const owner = this.ownerName();
    const answerOnly = this.answerOnly(handle);
    const mine = this.groupsOf(handle);
    const named: string[] = [];
    let notes = '';
    for (const { name, description, note, noteGone, aboutAt } of this.store.listGroups().filter((g) => mine.includes(g.name))) {
      const why = [
        ...(description === undefined ? [] : [marked(description, ROUND)]),
        ...(answerOnly.includes(name) ? ['only ' + owner + ' starts threads there'] : []),
      ];
      named.push('@' + name + (why.length === 0 ? '' : ' (' + why.join('; ') + ')'));
      if (aboutAt !== undefined) {
        // A start says everything, whatever was said before.
        const say = toSay(this.store.knowsGroup(handle, name), Infinity, null, noteGone === true ? '' : note);
        notes += say.note === undefined ? '' : this.groupNote(name, say.note);
        this.store.sawGroup(handle, name, aboutAt, null, say.told);
      }
    }
    return { named, notes };
  }

  // The thread's purpose and note on the first message that reaches a session after either changed. Cards carry none.
  private aboutOn(row: MessageRow, recipient: string): Said[] {
    const at = this.store.aboutAt(row.threadId);
    if (at === null || row.mode !== 'push' || row.createdAt < at || this.store.getPeer(recipient)?.isOwner === true) {
      return [];
    }
    return this.aboutLine(recipient, row.threadId, at, row.id);
  }

  // A message's text left for this session: what of purposes and notes it carried counts as told.
  told(messageId: number, recipient: string): void {
    const row = this.store.messageById(messageId) as MessageRow;
    for (const said of [...this.groupsOn(row, recipient), ...this.aboutOn(row, recipient)]) {
      said.record();
    }
  }

  // A view shows what the thread is for. A take-back it cannot show, so that stays owed.
  readAbout(handle: string, view: Pick<ThreadResult, 'threadId' | 'purpose' | 'note'>): void {
    const at = this.store.aboutAt(view.threadId);
    if (at !== null && (view.purpose !== undefined || view.note !== undefined) && this.store.getPeer(handle)?.isOwner !== true) {
      this.store.sawAbout(handle, view.threadId, at, null, view.note === undefined ? 0 : 1);
    }
  }

  // The handoff of the full thread before, under the head of the first message a session is delivered from the next part.
  private handoffOn(row: MessageRow, recipient: string): string {
    const text = this.store.handoffOf(row.threadId);
    if (text === null || row.mode !== 'push' || this.store.getPeer(recipient)?.isOwner === true || this.store.knowsHandoff(recipient, row.threadId, row.id)) {
      return '';
    }
    // The text holds no square bracket, so only this line can end it.
    return '\n' + text + '\n[end of the handoff, the message follows]';
  }

  // Null when it cannot be made: a send never waits on a handoff.
  private handoffFor(threadId: number): string | null {
    try {
      const found = handoff(this.store, {
        // Who is online is left out of the page: it is kept, and would be old when read.
        peers: this.status(() => ({ online: false })).peers,
        machineKey: this.machineKey.bind(this),
        group: String,
      }, null, { thread: threadId }, this.nowMs());
      return partHandoff(found, Intl.DateTimeFormat().resolvedOptions().timeZone, HANDOFF_PART);
    } catch {
      return null;
    }
  }

  // What the thread view says of it. A session is shown it when it asks for the first rows, and then has it.
  handoffView(threadId: number, reader: string | null, first: boolean): Pick<ThreadResult, 'handoff'> {
    const text = this.store.handoffOf(threadId);
    if (text === null || !first) {
      return {};
    }
    if (reader !== null) {
      this.store.sawHandoff(reader, threadId);
    }
    return { handoff: text };
  }

  private aboutLine(reader: string, threadId: number, at: number, messageId: number): Said[] {
    const { purpose, note } = this.store.threadMeta(threadId) as ThreadMeta;
    const say = toSay(this.store.knowsAbout(reader, threadId), at, messageId, this.store.noteTakenBack(threadId) ? '' : note);
    // A session wrote the purpose: it can neither close its mark nor open one that reads as the owner's, in wide brackets neither.
    const text = (say.words && purpose !== undefined ? ' [thread: ' + marked(purpose) + ']' : '') +
      (say.note === undefined ? '' : ' [note from ' + this.ownerName() + ': ' + say.note + ']');
    return text === '' ? [] : [{ text, record: () => this.store.sawAbout(reader, threadId, at, messageId, say.told) }];
  }

  // The same as a note of the answer to the session's own send or reply there, messageId.
  private aboutNote(sender: string, threadId: number, messageId: number): string[] {
    const at = this.store.aboutAt(threadId);
    if (at === null || this.store.getPeer(sender)?.isOwner === true) {
      return [];
    }
    return this.aboutLine(sender, threadId, at, messageId).map((said) => {
      said.record();
      return said.text.trim();
    });
  }

  // Groups by name, so that readers learn it, then the sessions in none of them; last the thread's own group unless named.
  // A group one of whose members did not get the message is not named: its readers would take it as told. Archived ones aside.
  private addressed(row: MessageRow, groups: string[], recipients: string[]): { to: string[]; group: string | null } {
    const told = (h: string): boolean => h === row.sender || recipients.includes(h) || (this.store.getPeer(h)?.archivedAt ?? null) !== null;
    const named = this.store.listGroups().filter((g) => groups.includes(g.name) && g.members.every(told));
    const { group } = this.store.threadMeta(row.threadId) as ThreadMeta;
    return {
      to: [...named.map((g) => '@' + g.name), ...recipients.filter((r) => !named.some((g) => g.members.includes(r)))],
      group: named.some((g) => g.name === group) ? null : group,
    };
  }

  // True for a session that only a reply's to brought in. A correction keeps
  // the standing each recipient had in the message it corrects.
  private wasAdded(row: MessageRow, recipient: string): boolean {
    if (row.inReplyTo === null || !row.isReply) {
      return false;
    }
    const parent = this.store.messageById(row.inReplyTo) as MessageRow;
    return !this.awaiting(parent, row.sender).has(recipient) || (parent.sender === row.sender && this.wasAdded(parent, recipient));
  }

  // The ones waiting for a reply to parent: its author plus the session it was
  // typed in. A reply inside its own thread (the replier wrote the parent)
  // goes to the parent's recipients.
  private awaiting(parent: MessageRow, replier: string): Set<string> {
    return new Set(
      parent.sender === replier
        ? this.store.getDeliveries(parent.id).map((d) => d.recipient)
        : [parent.sender, ...(parent.via === null ? [] : [parent.via])],
    );
  }

  // Who a reply from the replier reaches, the asker first.
  private askedBy(parent: MessageRow, replier: string): string[] {
    return [...this.awaiting(parent, replier)].filter((handle) => handle !== replier && this.store.getPeer(handle) !== null);
  }

  // The same for a message that exists, before anything is written.
  replyTo(messageId: number, replier: string): string[] {
    const parent = this.store.messageById(messageId) as MessageRow;
    return this.within(parent.threadId, replier, this.askedBy(parent, replier), () => parent.sender !== replier).names;
  }

  // Native transport row means the broker can hand the message to the
  // recipient's own messaging socket; otherwise a push still travels over
  // the recipient's live client connection. Non-push modes stay queued and
  // only surface through notifications or the hook pull.
  private pushKindFor(recipient: string, mode: DeliveryMode): PushTarget['kind'] {
    if (mode !== 'push') {
      return 'queued';
    }
    return this.store.getNativeTransport(recipient) !== null ? 'native' : 'connection';
  }

  // A reply is stored once in the thread; only the ones waiting for it (in the
  // parent's delivery mode) and the ones it names in to (pushed) are delivered
  // it. Everyone else in the thread reads it with the thread view.
  reply(
    sender: string,
    arg: { messageId: number; body: string; verdict?: Verdict; references?: string[]; kind?: MessageKind; via?: string | null; to?: string[]; dashboard?: boolean; files?: number[] },
  ): { result: ReplyResult; pushes: PushTarget[] } {
    this.checkKind(arg.kind);
    this.checkFiles(sender, arg.files);
    if (arg.verdict !== undefined && !VERDICTS.includes(arg.verdict)) {
      throw new MurmurError('bad_request', 'invalid verdict: ' + arg.verdict);
    }
    const parent = this.store.messageById(arg.messageId);
    if (parent === null) {
      throw new MurmurError('unknown_message', 'unknown message: ' + String(arg.messageId));
    }
    this.checkIn(parent.threadId, sender);
    const direct = new Set<string>();
    const tags = this.tagsFor(sender, arg.body, arg.dashboard);
    const to = arg.to ?? [];
    const asked = this.askedBy(parent, sender);
    const home = this.store.threadMeta(parent.threadId)!.group;
    const full = to.length === 0 && tags.names.length === 0 && !tags.everyone
      ? null
      : this.withTags(sender, to, tags, home, direct, asked.some((h) => h !== sender));
    this.checkStarts(sender, (full?.groups ?? []).filter((g) => g !== home));
    const added = full?.recipients ?? [];
    // Whoever is being answered is meant; a correction of one's own message answers nobody.
    const meant = (h: string): boolean => direct.has(h) || (parent.sender !== sender && asked.includes(h));
    const here = this.within(parent.threadId, sender, [...new Set([...asked, ...added])].filter((handle) => handle !== sender), meant);
    const notes = [...(full?.notes ?? tags.notes), ...here.notes];
    const named = here.names;
    const announced = new Set(tags.everyone ? named : []);
    const fullInbox = this.leftOut(named, (h) => announced.has(h) || meant(h));
    const recipients = named.filter((h) => !fullInbox.includes(h));
    this.checkLimits(sender, this.saidWith(arg.body, arg.files), recipients.filter((h) => !announced.has(h)), asked, 'm' + String(parent.id));
    this.store.setArchived(recipients, null);
    here.back.forEach((h) => this.store.setLeft(parent.threadId, h, null));
    const mode: DeliveryMode = added.length > 0 || tags.everyone ? 'push' : (parent.mode as DeliveryMode);
    const ts = this.nowMs();
    const appended = this.append({
      threadId: parent.threadId,
      sender,
      body: arg.body,
      refs: arg.references ?? [],
      mode,
      isReply: true,
      inReplyTo: parent.id,
      verdict: arg.verdict ?? null,
      via: arg.via ?? null,
      kind: arg.kind ?? null,
      supersedes: null,
      toAll: tags.everyone,
      ownerBy: this.ownerBy(sender, arg.dashboard),
      createdAt: ts,
    });
    this.store.attachFiles(appended.id, arg.files ?? []);
    if (tags.everyone) {
      this.store.dropOlderAnnouncements(parent.threadId, appended.id, recipients, ts);
    }
    this.reopen(parent.threadId, sender, ts);
    // The sender's own delivery row on the parent message closes the loop:
    // replied, with latency measured from the parent's creation.
    const latencyMs = ts - parent.createdAt;
    for (const delivery of this.store.getDeliveries(parent.id)) {
      if (delivery.recipient !== sender) {
        continue;
      }
      this.store.markReplied(parent.id, sender, ts, latencyMs);
      this.events.onStateChange({
        threadId: parent.threadId,
        recipient: sender,
        from: delivery.state,
        to: 'replied',
      });
    }
    this.store.addDeliveries(appended.id, recipients, ts);
    this.events.onAppend({ threadId: parent.threadId, messageId: appended.id, isReply: true, sender });
    const row = this.store.messageById(appended.id) as MessageRow;
    const tagged = (full?.tagged ?? []).filter((h) => recipients.includes(h) && !asked.includes(h));
    notes.push(...this.aboutNote(sender, parent.threadId, appended.id));
    return {
      result: {
        messageId: appended.id,
        threadId: parent.threadId,
        seq: appended.seq,
        recipients,
        ...(fullInbox.length === 0 ? {} : { fullInbox }),
        ...(tagged.length === 0 ? {} : { tagged }),
        ...(tags.everyone ? { everyone: true as const } : {}),
        ...(notes.length === 0 ? {} : { notes }),
      },
      pushes: this.pushesFor(row, recipients, mode),
    };
  }

  // Marks acknowledged each id with a delivery row for this handle that sits
  // in delivered or sent. Returns the count actually acknowledged.
  ack(handle: string, ids: number[]): number {
    const ts = this.nowMs();
    let count = 0;
    for (const id of ids) {
      const message = this.store.messageById(id);
      if (message === null) {
        continue;
      }
      const delivery = this.store.getDeliveries(id).find((d) => d.recipient === handle);
      if (delivery === undefined || (delivery.state !== 'delivered' && delivery.state !== 'sent')) {
        continue;
      }
      this.store.markAcked(id, handle, ts);
      this.events.onStateChange({
        threadId: message.threadId,
        recipient: handle,
        from: delivery.state,
        to: 'acknowledged',
      });
      count += 1;
    }
    return count;
  }

  // Copies what a session asks its user into the owner's inbox. One is open per session and thread: a new one there
  // replaces it, the same text leaves it and its age alone unless its thread was closed.
  askOwner(sessionId: number, body: string, window = false): { threadId: number; pushes: PushTarget[] } | null {
    const row = this.store.sessionById(sessionId)!;
    const owner = this.store.listPeers().find((p) => p.isOwner)!.handle;
    const start = row.start === null ? null : this.store.messageById(row.start);
    const under = start !== null && !this.store.leftThread(start.threadId).has(row.handle) ? start : null;
    const loose = under === null;
    const again = this.askedAgain(row, owner, body, window, loose);
    if (again !== undefined) {
      return again;
    }
    const open = this.store.openQuestions(sessionId);
    // Under a message, the open one of its conversation; under nothing, the last open one that was under nothing.
    let held: (typeof open)[number] | undefined;
    if (under !== null) {
      const { direct, general } = this.store.threadMeta(under.threadId)!;
      const root = direct === undefined && general === undefined ? 0 : under.root;
      held = open.find((q) => q.threadId === under.threadId && q.root === root);
    } else {
      held = open.filter((q) => q.loose).at(-1);
    }
    const before = held === undefined ? null : this.store.messageById(held.messageId);
    if (before !== null && this.continuable(before.threadId) && this.waitsOn(before.id, owner)) {
      // Asked again in the same turn and the same way, with nothing after it: the copy takes the new words.
      if (held!.fresh && held!.window === window && this.store.latestSeqOf(before) === before.seq) {
        this.rewrite(row.handle, owner, before, body);
        this.store.putOpenQuestion(sessionId, before.threadId, before.id, window, loose);
        return { threadId: before.threadId, pushes: [] };
      }
    }
    // One item for the owner: under a message, what was said in its conversation; under nothing, an answer in the
    // channel, and the question goes under what that answered.
    const said = this.lastSaid(row, owner);
    const joined = said !== null && (under !== null
      ? said.threadId === under.threadId && said.root === under.root
      // Not where another question waits: the one item would stand in that one's conversation.
      : said.inReplyTo !== null && this.store.threadMeta(said.threadId)!.direct === row.handle &&
        !open.some((q) => q !== held && q.threadId === said.threadId && q.root === said.root && this.waitsOn(q.messageId, owner))) ? said : null;
    const parent = under ?? (joined === null ? null : this.store.messageById(joined.inReplyTo!)!);
    // Every other question under nothing goes to the channel.
    const { result, pushes } = parent !== null
      ? this.askUnder(row.handle, owner, parent, body)
      : this.send(row.handle, { threadId: null, to: [owner], body, kind: 'question', quoted: true });
    // Only now: a refused question leaves the open one and what was said.
    if (held !== undefined) {
      this.done(sessionId, held);
    }
    if (joined !== null) {
      this.store.setJoins(result.messageId, joined.id);
      this.markDone(owner, joined.id);
    }
    this.store.putOpenQuestion(sessionId, result.threadId, result.messageId, window, loose);
    return { threadId: result.threadId, pushes };
  }

  // The last message the session sent in the turn that runs, where it went to the owner alone, is still unread,
  // asks nothing, offers no answer buttons and has nothing after it. None while two sessions share the handle: the
  // other one may have sent it.
  private lastSaid(row: SessionRow, owner: string): MessageRow | null {
    const last = row.turnFrom === null || this.sharesHandle(row) ? null : this.store.lastSentSince(row.handle, row.turnFrom);
    if (last === null || last.kind === 'question' || last.kind === 'blocker' || last.kind === 'action' || offered(last.body)?.length) {
      return null;
    }
    // One delivery, and the owner's waits: it went to them alone.
    return this.store.getDeliveries(last.id).length === 1 && this.waitsOn(last.id, owner) && this.store.latestSeqOf(last) === last.seq ? last : null;
  }

  // The same question in any thread of this session, still waiting: its copy takes the new words, and no second one is made.
  // Words cannot tell a repeat from a similar question for certain, so an earlier line that the new one does not hold is kept.
  private askedAgain(row: SessionRow, owner: string, body: string, window: boolean, loose: boolean): { threadId: number; pushes: PushTarget[] } | null | undefined {
    const line = firstLine(body);
    const held = this.store.openQuestions(row.id).find((q) => q.window === window && this.continuable(q.threadId) && this.waitsOn(q.messageId, owner) &&
      sameQuestion(firstLine(this.store.messageById(q.messageId)!.body), line));
    if (held === undefined) {
      return undefined;
    }
    const open = this.store.messageById(held.messageId)!;
    const [first, ...rest] = open.body.split('\n');
    const earlier = [...rest.filter((l) => l.startsWith(ASKED_BEFORE)), ASKED_BEFORE + first!].filter((l) => !holds(line, l.slice(ASKED_BEFORE.length)));
    const next = [body, ...new Set(earlier)].join('\n\n');
    if (next === open.body) {
      return null;
    }
    this.rewrite(row.handle, owner, open, next);
    this.store.putOpenQuestion(row.id, open.threadId, open.id, window, loose);
    return { threadId: open.threadId, pushes: [] };
  }

  private rewrite(sender: string, owner: string, open: MessageRow, body: string): void {
    this.checkLimits(sender, body, [], [owner], 't' + String(open.threadId), true);
    const truncation = truncateForDelivery(body, open.id);
    this.store.editMessage(open.id, body, truncation.delivered, truncation.truncated);
  }

  // Stores a message, then cuts what is delivered of it: the cut names the message's id.
  private append(args: Omit<Parameters<Store['appendMessage']>[0], 'deliveredBody' | 'truncated'>): { id: number; seq: number } {
    const appended = this.store.appendMessage({ ...args, deliveredBody: args.body, truncated: false });
    const cut = truncateForDelivery(args.body, appended.id);
    if (cut.truncated) {
      this.store.cutMessage(appended.id, cut.delivered);
    }
    return appended;
  }

  private waitsOn(messageId: number, owner: string): boolean {
    return this.store.getDeliveries(messageId).some((d) => d.recipient === owner && UNREAD_STATES.includes(d.state));
  }

  // A question under the message that started the turn. It answers nothing, so no delivery is marked replied, and
  // it is no reply, so it keeps waiting once it arrived. The thread takes it even when full, as it takes a reply.
  private askUnder(sender: string, owner: string, parent: MessageRow, body: string): { result: { messageId: number; threadId: number }; pushes: PushTarget[] } {
    const { threadId } = parent;
    this.checkLimits(sender, body, [owner], [owner], 't' + String(threadId), true);
    const ts = this.nowMs();
    const { id } = this.append({
      threadId,
      sender,
      body,
      refs: [],
      mode: 'push',
      isReply: false,
      inReplyTo: parent.id,
      verdict: null,
      via: null,
      kind: 'question',
      supersedes: null,
      createdAt: ts,
    });
    this.reopen(threadId, sender, ts);
    this.store.addDeliveries(id, [owner], ts);
    this.events.onAppend({ threadId, messageId: id, isReply: false, sender });
    return { result: { messageId: id, threadId }, pushes: this.pushesFor(this.store.messageById(id) as MessageRow, [owner], 'push') };
  }

  // A prompt, or what the Stop hook hands out, begins a turn. A message counts as its start only if it came to this session.
  startTurn(sessionId: number, start: number | 'kept' | null): void {
    this.store.turnOver(sessionId);
    this.store.updateSession(sessionId, { turnFrom: this.store.lastMessageId() });
    if (start === 'kept') {
      return;
    }
    const { handle } = this.store.sessionById(sessionId)!;
    const sent = start !== null && this.store.getDeliveries(start).some((d) => d.recipient === handle);
    this.store.updateSession(sessionId, { start: sent ? start : null });
  }

  // Marks the open questions done, of the question window alone when asked so.
  settleAsk(sessionId: number, windowOnly = false): void {
    for (const open of this.store.openQuestions(sessionId)) {
      if (open.window || !windowOnly) {
        this.done(sessionId, open);
      }
    }
  }

  // Marks the owner's copy done, as their ack would.
  private done(sessionId: number, open: { threadId: number; root: number; messageId: number }): void {
    const owner = this.store.listPeers().find((p) => p.isOwner)!.handle;
    this.takeBack(owner, open.messageId);
    this.markDone(owner, open.messageId);
    this.store.dropOpenQuestion(sessionId, open.threadId, open.root);
  }

  // A question the owner never dealt with is closed for them: what it took in waits again, as if never taken.
  private takeBack(owner: string, questionId: number): void {
    const joins = this.store.joinsOf([questionId]).get(questionId);
    if (joins === undefined || !this.waitsOn(questionId, owner) || !this.store.unread(joins, owner)) {
      return;
    }
    this.store.unjoin(questionId, joins);
    const { threadId } = this.store.messageById(joins)!;
    this.events.onStateChange({ threadId, recipient: owner, from: 'acknowledged', to: 'queued' });
  }

  private markDone(owner: string, messageId: number): void {
    // Nothing pulls the owner's mail, so it may still be queued, which ack passes over.
    this.read(owner, [messageId]);
    this.ack(owner, [messageId]);
  }

  // Full bodies for the requested messages the handle was addressed in,
  // moving queued or sent deliveries to delivered on the way.
  read(handle: string, ids: number[]): MessageFull[] {
    const ts = this.nowMs();
    const out: MessageFull[] = [];
    for (const row of this.store.readMessages(handle, ids)) {
      const delivery = this.store.getDeliveries(row.id).find((d) => d.recipient === handle);
      if (delivery !== undefined && (delivery.state === 'queued' || delivery.state === 'sent')) {
        this.store.markDelivered(row.id, handle, ts);
        this.events.onStateChange({
          threadId: row.threadId,
          recipient: handle,
          from: delivery.state,
          to: 'delivered',
        });
      }
      out.push(this.full(row));
    }
    return out;
  }

  // Messages delivered to the handle, grouped by thread, most recently
  // active thread first. Per-thread unread counts come from the current
  // delivery states, so the sum matches unreadTotal in both filter modes.
  // answerable is the view of someone else: only what waits for the session's answer.
  inbox(handle: string, unreadOnly: boolean, answerable = false): InboxResult {
    const found = this.store.inboxFor(handle, unreadOnly);
    const waits = answerable ? this.store.unansweredFor(handle) : null;
    const messages = waits === null ? found.messages : found.messages.filter((m) => waits.includes(m.id));
    const unreadTotal = waits?.length ?? found.unreadTotal;
    const byThread = new Map<number, MessageRow[]>();
    for (const row of messages) {
      const existing = byThread.get(row.threadId);
      if (existing === undefined) {
        byThread.set(row.threadId, [row]);
      } else {
        existing.push(row);
      }
    }
    const threads: InboxThread[] = [];
    for (const [threadId, rows] of byThread) {
      let unread = 0;
      let latestSeq = -1;
      const summaries: MessageSummary[] = [];
      for (const row of rows) {
        const delivery = this.store.getDeliveries(row.id).find((d) => d.recipient === handle);
        if (delivery !== undefined && UNREAD_STATES.includes(delivery.state)) {
          unread += 1;
        }
        summaries.push(this.summary(row));
        if (row.seq > latestSeq) {
          latestSeq = row.seq;
        }
      }
      threads.push({ threadId, latestSeq, unread, messages: summaries });
    }
    threads.sort((a, b) => b.latestSeq - a.latestSeq);
    return { handle, unreadTotal, threads };
  }

  // With pendingFor, each thread also counts what waits on that handle and lists its kinds. With words, each with
  // a message that contains them names its newest.
  threadList(limit: number, before?: { lastAt: number; threadId: number }, pendingFor?: string, opts: ThreadFilters = {}): ThreadListEntry[] {
    const group = opts.group === undefined ? undefined : stripGroupPrefix(opts.group);
    const listed = this.store.threadList(limit, before, { ...opts, ...(group === undefined ? {} : { group }) });
    const words = opts.words ?? [];
    const hits = words.length === 0 ? null : this.store.newestWith(words, listed.map((t) => t.threadId));
    const hitOf = (hit?: { id: number; sender: string; body: string }): Pick<ThreadListEntry, 'hit'> =>
      (hit === undefined ? {} : { hit: { id: hit.id, sender: hit.sender, snippet: lineAround(hit.body, words) } });
    // Purpose and note are for the owner's lists; a session is shown them with the thread itself.
    return listed.map(({ firstBody, firstGroups, latestSender, latestBody, purpose, note, ...t }) => ({
      ...t,
      ...(opts.titles !== true ? {} : { ...(purpose === undefined ? {} : { purpose }), ...(note === undefined ? {} : { note }) }),
      ...askedBy(group, t.group),
      ...(group === undefined || t.group !== group ? {} : { asks: this.store.askedGroups(t.threadId) }),
      first: firstLine(firstBody).slice(0, 100),
      latest: { sender: latestSender, firstLine: firstLine(latestBody).slice(0, 100) },
      groups: firstGroups,
      ...(pendingFor === undefined
        ? {}
        : {
          pending: this.store.threadDeliveryCount(t.threadId, pendingFor, UNREAD_STATES),
          kinds: MESSAGE_KINDS.filter((k) => this.store.threadKinds(t.threadId).includes(k)),
        }),
      ...hitOf(hits?.get(t.threadId)),
    }));
  }

  threadInfo(threadId: number): ThreadInfo {
    const left = [...this.store.leftThread(threadId)].map(([handle, removed]) => ({ handle, removed }));
    return { threadId, ...(this.store.threadMeta(threadId) as ThreadMeta), ...(left.length === 0 ? {} : { left }) };
  }

  // A view also links the threads it goes on from and in.
  private viewHead(threadId: number): ThreadInfo & Pick<ThreadResult, 'continues' | 'continuedBy'> {
    const continues = this.store.continuesOf(threadId);
    const continuedBy = this.store.continuationOf(threadId);
    return { ...this.threadInfo(threadId), ...(continues === null ? {} : { continues }), ...(continuedBy === null ? {} : { continuedBy }) };
  }

  // Exactly one of the two ids is given.
  pin(threadId: number | undefined, messageId: number | undefined, on: boolean): void {
    let thread = threadId;
    if (messageId !== undefined) {
      const message = this.store.messageById(messageId);
      if (message === null) {
        throw new MurmurError('unknown_message', 'unknown message: ' + String(messageId));
      }
      thread = message.threadId;
    } else if (this.store.threadMeta(thread!) === null) {
      throw new MurmurError('unknown_thread', 'unknown thread: ' + String(thread));
    }
    this.store.setPin(thread!, messageId ?? 0, on, this.nowMs());
  }

  pins(rowsOf: (ids: number[]) => ThreadListEntry[]): Pin[] {
    const found = this.store.listPins().map((p) => ({ ...p, threadId: p.parts.at(-1)! }));
    if (found.length === 0) {
      return [];
    }
    const rows = new Map(rowsOf([...new Set(found.map((p) => p.threadId))]).map((t) => [t.threadId, t]));
    return found.map(({ threadId, parts, messageId, at }) => {
      const m = messageId === 0 ? null : this.store.messageById(messageId)!;
      return {
        at,
        threadId,
        thread: rows.get(threadId)!,
        ...(m === null ? (parts.length > 1 ? { parts } : {}) : { message: { id: m.id, threadId: m.threadId, sender: m.sender, createdAt: m.createdAt, firstLine: firstLine(m.body).slice(0, 100) } }),
      };
    });
  }

  private withJoins<T extends { id: number }>(m: T, joins: Map<number, number>): T {
    const taken = joins.get(m.id);
    return taken === undefined ? m : { ...m, joins: taken };
  }

  // For the owner's answers alone.
  withPins(view: ThreadResult, threadId: number): ThreadResult {
    const pinned = this.store.pinnedMessages(threadId);
    const joins = this.store.joinsOf([...view.messages, ...(view.roots ?? [])].map((m) => m.id));
    const mark = <T extends { id: number }>(m: T): T => this.withJoins(pinned.has(m.id) ? { ...m, pinned: true as const } : m, joins);
    return { ...view, messages: view.messages.map(mark), ...(view.roots === undefined ? {} : { roots: view.roots.map(mark) }) };
  }

  // What the dashboard asks of a thread view: who got each message, and who wrote where it began with an announcement.
  withDeliveries(view: ThreadResult, threadId: number): ThreadResult {
    const writers = this.store.announcedWriters(threadId);
    return {
      ...view,
      ...(writers.length === 0 ? {} : { writers }),
      messages: view.messages.map((m) => ({ ...m, deliveries: this.deliveryStates(m.id) })),
    };
  }

  // Without sinceSeq, messageId or around, only the newest THREAD_WINDOW_DEFAULT
  // rows come back and omitted counts the older ones; around is a seq, with radius rows each side.
  threadView(
    threadId: number,
    sinceSeq: number | null,
    full = true,
    messageId?: number,
    around?: number,
    radius = RADIUS_DEFAULT,
  ): ThreadResult {
    const latestSeq = this.store.threadLatestSeq(threadId);
    if (latestSeq === null) {
      throw new MurmurError('unknown_thread', 'unknown thread: ' + String(threadId));
    }
    if (messageId !== undefined) {
      const asked = this.store.messageAndReplies(threadId, messageId);
      if (!asked.some((row) => row.id === messageId)) {
        throw new MurmurError('bad_request', 'message ' + String(messageId) + ' is not in thread ' + String(threadId));
      }
      // The one asked for comes whole, as its cut says; its replies as they were sent.
      return { ...this.viewHead(threadId), latestSeq, messages: asked.map((row) => ({ ...this.summary(row), body: row.id === messageId ? row.body : row.deliveredBody })) };
    }
    const render = (row: MessageRow): MessageSummary => (full ? this.full(row) : this.summary(row));
    if (around !== undefined) {
      const r = Math.min(Math.max(Math.trunc(radius), 0), RADIUS_MAX);
      return { ...this.viewHead(threadId), latestSeq, messages: this.store.threadRange(threadId, around - r, around + r).map(render) };
    }
    if (sinceSeq !== null) {
      return { ...this.viewHead(threadId), latestSeq, messages: this.store.threadMessages(threadId, sinceSeq).map(render) };
    }
    const rows = this.store.threadTail(threadId, THREAD_WINDOW_DEFAULT);
    const omitted = this.store.messageCount(threadId) - rows.length;
    return { ...this.viewHead(threadId), latestSeq, messages: rows.map(render), ...(omitted > 0 ? { omitted } : {}) };
  }

  // A page of the starting messages of a thread, those before the seq.
  roots(threadId: number, before = Number.MAX_SAFE_INTEGER): Pick<ThreadResult, 'roots' | 'moreRoots'> {
    const rows = this.store.rootsOf(threadId, before, ROOTS_PAGE);
    const roots = rows.map((row): RootRow => {
      const replies = this.store.conversation(row.id).filter((m) => m.id !== row.id);
      return {
        ...this.full(row),
        deliveries: this.deliveryStates(row.id),
        replies: replies.length,
        lastReplyAt: replies.at(-1)?.createdAt ?? null,
        repliers: [...new Set(replies.map((m) => m.sender).reverse())],
        waitsFor: this.store.conversationWaits(row.id),
      };
    });
    return { roots, moreRoots: this.store.rootCount(threadId, rows.at(-1)?.seq ?? before) };
  }

  // One conversation of the thread, named by any message of it, oldest first and whole.
  conversationView(threadId: number, messageId: number): ThreadResult {
    const asked = this.store.messageById(messageId);
    const parts = new Set(this.store.threadParts(threadId));
    if (asked === null || !parts.has(asked.threadId)) {
      throw new MurmurError('bad_request', 'message ' + String(messageId) + ' is not in thread ' + String(threadId));
    }
    return {
      ...this.viewHead(threadId),
      latestSeq: this.store.threadLatestSeq(threadId)!,
      messages: this.store.conversation(asked.root).map((row) => ({ ...this.full(row), deliveries: this.deliveryStates(row.id) })),
    };
  }

  rootOf(messageId: number): number {
    return this.store.messageById(messageId)!.root;
  }

  // What a session's channel was preceded by.
  earlier(session: string): NonNullable<ThreadResult['earlier']> {
    const owner = this.store.listPeers().find((p) => p.isOwner)!.handle;
    return this.store.privateThreads(session, owner, EARLIER_MAX).map((t) => ({ ...t, first: firstLine(t.first).slice(0, 100) }));
  }

  private deliveryStates(messageId: number): Array<{ recipient: string; state: DeliveryState }> {
    return this.store.getDeliveries(messageId).map((d) => ({ recipient: d.recipient, state: d.state as DeliveryState }));
  }

  mentions(threadId: number): string[] {
    return this.store.threadReferences(threadId, MENTIONS_MAX);
  }

  attached(threadId: number): NonNullable<ThreadResult['attached']> {
    return this.store.threadFiles(threadId);
  }

  // An empty query with kinds lists them, newest first.
  search(arg: {
    query: string;
    kinds?: MessageKind[];
    sender?: string;
    threadId?: number;
    sinceMs?: number;
    group?: string;
    current?: boolean;
    limit?: number;
    offset?: number;
    sort?: 'new';
  }): SearchResult {
    const kinds = arg.kinds;
    if (kinds !== undefined) {
      kinds.forEach((k) => this.checkKind(k));
    }
    const limit = Math.min(Math.max(Math.trunc(arg.limit ?? SEARCH_DEFAULT), 1), SEARCH_MAX);
    const query = { ...arg, ...(arg.group === undefined ? {} : { group: stripGroupPrefix(arg.group) }), current: arg.current === true, limit };
    if (arg.offset === undefined) delete query.sort;
    const hit = ({ message, snippet }: { message: MessageRow; snippet: string }): SearchResult['hits'][number] => {
      const by = query.group === undefined && arg.offset === undefined ? null : this.store.supersededBy(message.id);
      const asked = query.group === undefined ? {} : askedBy(query.group, this.store.threadMeta(message.threadId)!.group);
      return { ...this.summary(message), snippet, ...(by === null ? {} : { supersededBy: by }), ...asked };
    };
    if (arg.offset !== undefined) {
      const filtered = (kinds?.length ?? 0) > 0 || [arg.sender, arg.group, arg.threadId, arg.sinceMs].some((v) => v !== undefined);
      // Only the owner pages through a search, so a title may be found here.
      const titled = wordsOf(arg.query.replace(/[*"]/g, ' '));
      const { total, any, match, named } = this.searchMatch(query, arg.query === '' && filtered, titled);
      const plain = (rows: Array<{ message: MessageRow }>) => rows.map(({ message }) => ({ message, snippet: firstLine(message.body) }));
      // Threads found by their title alone come first, the messages after them.
      const head = named === 0 ? [] : plain(this.store.search({ ...query, titled, notMatch: match as string }));
      const rest = limit - head.length;
      const body = rest === 0 ? [] : this.store.search({ ...query, limit: rest, offset: Math.max(0, arg.offset - named), ...(match === undefined ? {} : { match, marked: true }) });
      const found = [...head, ...(match === undefined ? plain(body) : body)];
      return {
        hits: found.map(hit),
        total,
        ...(any ? { any: true as const } : {}),
        threads: Object.fromEntries(found.map(({ message: { threadId } }) => {
          const { group, state, archived } = this.store.threadMeta(threadId)!;
          return [threadId, { title: this.subject(threadId), group, state, archived, messages: this.store.messageCount(threadId) }];
        })),
      };
    }
    if (arg.query === '' && kinds !== undefined && kinds.length > 0) {
      const counts = query.sinceMs === undefined ? {} : { counts: this.store.countByKind(query.sinceMs, query.threadId, query.group) };
      return { hits: this.store.search(query).map(({ message }) => hit({ message, snippet: firstLine(message.body) })), ...counts };
    }
    const hits = this.store.search({ ...query, match: ftsMatch(arg.query) });
    const exact = hits.length;
    // A question in plain words rarely has every word in the answer: top up with any-word matches.
    if (hits.length < limit) {
      const seen = new Set(hits.map((h) => h.message.id));
      hits.push(...this.store.search({ ...query, match: ftsMatch(arg.query, 'OR') }).filter((h) => !seen.has(h.message.id)).slice(0, limit - hits.length));
    }
    // Says that no message has every word, which the filled up list does not show.
    return { hits: hits.map(hit), ...(exact === 0 && hits.length > 0 ? { any: true } : {}) };
  }

  // Only messages with every word; when none has them all, those with any.
  // named: the threads of the total that only their title finds.
  private searchMatch(query: Omit<SearchFilters, 'match'> & { query: string }, listed: boolean, titled: string[]): { total: number; named: number; any: boolean; match?: string } {
    if (listed) {
      return { total: this.store.searchCount(query), named: 0, any: false };
    }
    const match = ftsMatch(query.query);
    const named = this.store.searchCount({ ...query, titled, notMatch: match });
    const total = this.store.searchCount({ ...query, match }) + named;
    if (total > 0) {
      return { total, named, any: false, match };
    }
    const loose = ftsMatch(query.query, 'OR');
    const some = this.store.searchCount({ ...query, match: loose });
    return { total: some, named: 0, any: some > 0, match: loose };
  }

  map(arg: { sinceMs: number; handle?: string; group?: string; tree?: boolean }): MapResult {
    const away = this.archivedAmong(this.store.listPeers().map((p) => p.handle));
    const { total, threads } = this.store.mapThreads(arg.sinceMs, arg.tree === true ? TREE_THREADS : MAP_THREADS, {
      ...(arg.handle === undefined ? {} : { handle: arg.handle }),
      ...(arg.group === undefined ? {} : { group: stripGroupPrefix(arg.group) }),
    });
    const names = this.store.headings(threads.map((t) => t.threadId));
    return {
      pairs: this.store.mapPairs(arg.sinceMs).filter((p) => !away.has(p.a) && !away.has(p.b)),
      sessions: this.store.mapSessions(arg.sinceMs).filter((s) => !away.has(s.handle)),
      threads: threads.map((t) => ({ ...t, ...this.partOf(t.threadId), title: labelOf(names.get(t.threadId)!), participants: t.participants.filter((h) => !away.has(h)) })),
      threadsTotal: total,
    };
  }

  // The dashboard feed: every message above afterId, oldest first, with who it went to.
  // With changedAfter, also the messages rewritten since that change; change is the one to ask from next.
  tail(afterId: number, limit = TAIL_MAX, changedAfter?: number, owner = false): TailResult {
    const most = Math.min(Math.max(Math.trunc(limit), 1), TAIL_MAX);
    const shown = ({ message, recipients }: { message: MessageRow; recipients: string[] }) => ({ ...this.full(message), body: message.deliveredBody, recipients });
    const changed = changedAfter === undefined ? [] : this.store.changedAfter(changedAfter, most);
    const added = this.store.messagesAfter(afterId, most);
    const joins = owner ? this.store.joinsOf([...added, ...changed].map((c) => c.message.id)) : new Map<number, number>();
    const seen = (rows: typeof added) => rows.map((row) => this.withJoins(shown(row), joins));
    return {
      messages: seen(added),
      change: changed.at(-1)?.change ?? this.store.lastChange(),
      ...(changed.length === 0 ? {} : { changed: seen(changed) }),
    };
  }

  // Matrix for the thread's latest ask: each recipient's delivery state,
  // their verdict and reply latency when they answered the ask in the
  // thread, and their all-time reply latency percentiles.
  collect(threadId: number, by: string | null = null): CollectResult {
    const all = this.store.threadMessages(threadId, null);
    if (all.length === 0) {
      throw new MurmurError('unknown_thread', 'unknown thread: ' + String(threadId));
    }
    const ask = this.store.latestAsk(threadId, by);
    if (ask === null) {
      throw new MurmurError('bad_request', 'thread ' + String(threadId) + ' has no ask yet');
    }
    const recipients: RecipientMatrix[] = [];
    const seen = new Set<string>();
    const left = this.store.leftThread(threadId);
    for (const delivery of this.store.getDeliveries(ask.id)) {
      if (seen.has(delivery.recipient)) {
        continue;
      }
      seen.add(delivery.recipient);
      // Latest reply by this recipient aimed at this ask, if any.
      let reply: MessageRow | null = null;
      for (const row of all) {
        if (row.isReply && row.sender === delivery.recipient && row.inReplyTo === ask.id) {
          reply = row;
        }
      }
      const latencies = this.store.replyLatencies(delivery.recipient).sort((a, b) => a - b);
      recipients.push({
        recipient: delivery.recipient,
        state: delivery.state as DeliveryState,
        verdict: reply === null ? null : parseVerdict(reply.verdict),
        repliedLatencyMs: reply === null ? null : delivery.latencyMs,
        p50ReplyMs: percentile(latencies, 0.5),
        p95ReplyMs: percentile(latencies, 0.95),
        ...(left.has(delivery.recipient) ? { left: true as const } : {}),
      });
    }
    const verdictTally: Record<Verdict, number> = { agree: 0, disagree: 0, info: 0, choice: 0 };
    for (const row of all) {
      if (!row.isReply) {
        continue;
      }
      const verdict = parseVerdict(row.verdict);
      if (verdict !== null) {
        verdictTally[verdict] += 1;
      }
    }
    return { threadId, askMessageId: ask.id, recipients, verdictTally };
  }

  // Presence per peer, first match wins: a live session (its host process
  // is running) reports busy or idle from its last lifecycle event, or
  // online before any; then a live connection; then the legacy hook state;
  // then the five minute window over last_seen_at, then presumed-offline.
  // shownRows, when given, gets the session row each peer's folder and machine come from.
  status(live: (handle: string) => { online: boolean }, detail = false, shownRows?: Map<string, SessionRow>): StatusResult {
    this.ownMachine();
    const ts = this.nowMs();
    const byHandle = new Map<string, SessionRow[]>();
    for (const row of this.store.listSessions()) {
      const held = byHandle.get(row.handle);
      if (held === undefined) {
        byHandle.set(row.handle, [row]);
      } else {
        held.push(row);
      }
    }
    const table = this.safeProcTable(
      [...byHandle.values()].flat().filter((row) => row.state !== 'ended').map((row) => row.hostPid),
    );
    const peers: PeerStatus[] = [];
    for (const peer of this.store.listPeers()) {
      const override = this.hookOverrides.get(peer.handle);
      const hookState = override !== undefined ? override.state : normalizeHookState(peer.hookState);
      const hookAt = override !== undefined ? override.at : peer.lastHookActivityAt;
      const sessions = byHandle.get(peer.handle) ?? [];
      const session = sessions.find((row) => row.state !== 'ended' && this.alive(table, row));
      const shown = sessions.find((row) => row.state !== 'ended') ?? sessions.find((row) => this.hostConnected(row)) ?? sessions[0];
      if (shown !== undefined) {
        shownRows?.set(peer.handle, shown);
      }
      let presence: PresenceKind;
      let busySince: number | null = null;
      let idleSince: number | null = null;
      if (session !== undefined && session.state === 'busy') {
        presence = 'busy';
        busySince = session.stateAt;
      } else if (session !== undefined && session.state === 'idle') {
        presence = 'idle';
        idleSince = session.stateAt;
      } else if (session !== undefined || live(peer.handle).online) {
        presence = 'online';
      } else if (hookState === 'busy') {
        presence = 'busy';
        busySince = hookAt;
      } else if (hookState === 'idle') {
        presence = 'idle';
        idleSince = hookAt;
      } else if (peer.lastSeenAt === null || ts - peer.lastSeenAt > OFFLINE_AFTER_MS) {
        presence = 'offline';
      } else {
        presence = 'presumed-offline';
      }
      const lastActivity = freshestOf(freshestOf(peer.lastSeenAt, hookAt), sessions[0]?.updatedAt ?? null);
      const channel = detail === true ? this.store.channelOf(peer.handle) : null;
      peers.push({
        handle: peer.handle,
        display: peer.display,
        role: peer.role,
        isOwner: peer.isOwner,
        presence,
        client: (sessions[0]?.client as CliName | undefined) ?? null,
        busySince,
        idleSince,
        ...(session?.stopped ? { stopped: session.stopped } : {}),
        lastActivityAgeMs: lastActivity === null ? null : ts - lastActivity,
        unread: this.store.deliveryStatesForRecipient(peer.handle, UNREAD_STATES),
        ...(detail
          ? {
            unanswered: this.store.unansweredFor(peer.handle).length,
            backlog: this.store.backlog(peer.handle),
            archived: peer.archivedAt !== null && session === undefined && !live(peer.handle).online,
            createdAt: peer.createdAt,
            runs: sessions.length,
            sessionId: (session ?? sessions[0])?.cliSessionId ?? null,
            ...(this.store.contextOf(peer.handle) ?? {}),
            ...(channel === null ? {} : { channel }),
          }
          : {}),
        cwd: shown?.cwd ?? null,
        // A session of the broker's own machine keeps no label: it is this host.
        machine: shown === undefined ? null : (shown.hostLabel ?? (shown.hostMachine === null ? hostname() : null)),
      });
    }
    return { now: ts, tags: true, peers };
  }

  // What is stuck, full or refused, for the owner. Archived sessions are in none
  // of the lists. waits are the open ones, which only the broker knows.
  health(
    live: (handle: string) => { online: boolean },
    waits: Array<{ handle: string; threadId: number }>,
    refused: Refusal[],
  ): Omit<HealthResult, 'version' | 'refused'> & { refused: Refusal[] } {
    const shown = new Map<string, SessionRow>();
    const { now, peers } = this.status(live, true, shown);
    const away = new Set(peers.filter((p) => p.archived === true).map((p) => p.handle));
    const kept = peers.filter((p) => !away.has(p.handle));
    // Nothing pulls the owner's mail: it waits to be read, not to be delivered.
    const sessions = new Set(kept.filter((p) => !p.isOwner).map((p) => p.handle));
    const undelivered = this.store.undeliveredPushes().filter((u) => sessions.has(u.handle));
    const groups = this.store.listGroups();
    return {
      now,
      startedAt: this.startedAt,
      machine: hostname(),
      machines: this.machines(kept, shown, away),
      undelivered: {
        messages: undelivered.reduce((n, u) => n + u.messages, 0),
        sessions: undelivered.length,
        list: [...undelivered].sort((a, b) => b.messages - a.messages || a.handle.localeCompare(b.handle)).slice(0, UNDELIVERED_MAX),
      },
      ...this.waitingRows(waits, away, now),
      near: {
        sessions: kept.filter((p) => (p.backlog as number) >= BACKLOG_NEAR).map((p) => ({
          handle: p.handle,
          backlog: p.backlog as number,
          limit: UNREAD_CAP,
          groups: groups.filter((g) => g.members.includes(p.handle)).map((g) => g.name),
        })),
      },
      refused: refused.flatMap((r) => {
        const to = r.to.filter((h) => !away.has(h));
        const full = r.full === undefined ? {} : { full: r.full.filter((h) => !away.has(h)) };
        return away.has(r.from) || (to.length === 0 && r.to.length > 0) ? [] : [{ ...r, to, ...full }];
      }),
      pairs: this.store.pairsSince(now - PAIRS_FOR_MS).filter((p) => !away.has(p.a) && !away.has(p.b))
        .map((p) => ({ ...p, subject: this.subject(p.threadId) })),
    };
  }

  private machines(peers: PeerStatus[], shown: Map<string, SessionRow>, away: Set<string>): HealthResult['machines'] {
    // A boot id changes with every reboot, so a machine that sends a fingerprint is told by that and its name.
    const at = (row: SessionRow): string =>
      row.hostMachine === null ? '' : row.hostFingerprint === null ? row.hostMachine : row.hostFingerprint + ' ' + String(row.hostLabel);
    const found = new Map<string, HealthResult['machines'][number]>([['', { name: hostname(), live: 0, heardAt: null, bus: true }]]);
    // Newest first, so the first row of a machine says when it was last heard.
    for (const row of this.store.listSessions()) {
      if (away.has(row.handle)) {
        continue;
      }
      const machine = found.get(at(row));
      if (machine === undefined) {
        found.set(at(row), { name: row.hostLabel ?? 'unknown', live: 0, heardAt: row.updatedAt, bus: false });
      } else {
        machine.heardAt ??= row.updatedAt;
      }
    }
    for (const peer of peers) {
      const row = shown.get(peer.handle);
      if (row !== undefined && isLive(peer.presence)) {
        found.get(at(row))!.live += 1;
      }
    }
    return [...found.values()];
  }

  // Open waits and unanswered questions as one list, paused rows first, then
  // longest first: one asker and answerer once, with the oldest of what stands
  // between them.
  private waitingRows(waits: Array<{ handle: string; threadId: number }>, away: Set<string>, now: number): Pick<HealthResult, 'waiting' | 'waitingTotal'> {
    const found: Array<{ from: string; on: string; messageId: number; threadId: number; since: number }> = [];
    const paused = new Set<string>();
    // What a waiting asker's own wait already stands for.
    const covered = new Set<string>();
    for (const { handle, threadId } of waits) {
      const ask = this.store.latestAsk(threadId, handle);
      if (ask === null) {
        continue;
      }
      const left = this.store.leftThread(threadId);
      for (const { recipient, state } of this.store.getDeliveries(ask.id)) {
        if (state === 'replied' || recipient === handle || away.has(recipient) || left.has(recipient)) {
          continue;
        }
        paused.add(handle + ' ' + recipient);
        if (ask.sender === handle || ask.via === handle) {
          covered.add(String(ask.id) + ' ' + recipient);
        }
        found.push({ from: handle, on: recipient, messageId: ask.id, threadId, since: ask.createdAt });
      }
    }
    const old = this.store.unanswered(now - UNANSWERED_FOR_MS, now - UNANSWERED_AFTER_MS);
    found.push(...old.filter((u) => !covered.has(String(u.messageId) + ' ' + u.on)));
    found.sort((a, b) => a.since - b.since || a.messageId - b.messageId);
    const pairs = new Set<string>();
    const rows = new Map<string, Omit<HealthResult['waiting'][number], 'subject'>>();
    for (const { from, on, messageId, threadId, since } of found) {
      const pair = from + ' ' + on;
      if (away.has(from) || pairs.has(pair)) {
        continue;
      }
      pairs.add(pair);
      const key = from + ' ' + String(messageId);
      let row = rows.get(key);
      if (row === undefined) {
        row = { from, on: [], messageId, threadId, since, paused: false };
        rows.set(key, row);
      }
      row.on.push(on);
      row.paused ||= paused.has(pair);
    }
    // The sort is stable, so each half stays longest first.
    const ordered = [...rows.values()].sort((a, b) => Number(b.paused) - Number(a.paused));
    return { waiting: ordered.slice(0, WAITING_MAX).map((row) => ({ ...row, subject: this.subject(row.threadId) })), waitingTotal: ordered.length };
  }

  // A thread's name, else its first line cut as the thread list cuts it.
  private subject(threadId: number): string {
    return this.titled(threadId).label;
  }

  private partOf(threadId: number): { part?: number } {
    const part = this.store.partOf(threadId);
    return part === null ? {} : { part };
  }

  // For the owner's answers alone: agents never see a title. label is what people read: a name the owner
  // gave, the assistant's title, the topic, the first line.
  titled(threadId: number): Titled {
    const meta = this.store.threadMeta(threadId) as ThreadMeta;
    const part = this.partOf(threadId);
    if (meta.direct !== undefined || meta.general !== undefined) {
      return { ...part, label: labelOf({ direct: meta.direct ?? null, general: meta.general === undefined ? null : this.store.threadPeople(threadId), name: null, ownName: false, title: null, first: '' }) };
    }
    const { name, ownName, title, theme, undo } = this.store.titles(threadId);
    const shown = ownName || title === null ? null : title;
    return {
      ...part,
      ...(shown === null ? {} : { title: shown, titleBy: 'assistant' as const }),
      ...(theme === null ? {} : { theme }),
      ...(undo === null ? {} : { undo }),
      label: labelOf({ direct: null, general: null, name, ownName, title, first: ownName || title !== null || name !== null ? '' : this.store.threadHeading(threadId).first }),
    };
  }

  // Names, resolves, reopens, moves or archives a thread, or takes someone out of it. Resolving
  // first tells the other participants (a status notice that does not reopen the thread), then
  // marks the caller's own waiting deliveries in it read and acknowledged.
  updateThread(
    caller: string,
    arg: { threadId: number; name?: string | null; state?: ThreadState; archived?: boolean; group?: string | null; left?: boolean; handle?: string; purpose?: string | null; note?: string | null; via?: string | null },
  ): { info: ThreadInfo; pushes: PushTarget[] } {
    const meta = this.store.threadMeta(arg.threadId);
    if (meta === null) {
      throw new MurmurError('unknown_thread', 'unknown thread: ' + String(arg.threadId));
    }
    const name = arg.name === undefined ? undefined : (arg.name ?? '').trim();
    if (name !== undefined && (name.length > THREAD_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name))) {
      throw new MurmurError('bad_request', 'name must be 1 to ' + String(THREAD_NAME_MAX) + ' characters without control characters');
    }
    const owner = this.store.getPeer(caller)?.isOwner === true;
    const about = { ...(arg.purpose === undefined ? {} : { purpose: arg.purpose }), ...(arg.note === undefined ? {} : { note: arg.note }) };
    if (Object.keys(about).length > 0 && !owner) {
      throw new MurmurError('bad_request', 'only the owner changes the purpose or the note of a thread');
    }
    if (typeof arg.purpose === 'string') {
      checkAbout('purpose', arg.purpose, PURPOSE_MAX);
    }
    if (typeof arg.note === 'string') {
      checkAbout('note', arg.note, NOTE_MAX);
    }
    if (arg.archived !== undefined && !owner) {
      throw new MurmurError('bad_request', 'only the owner archives threads');
    }
    if ((name !== undefined || arg.state !== undefined || arg.group !== undefined) && !owner && !this.store.threadParticipants(arg.threadId).includes(caller)) {
      throw new MurmurError('bad_request', 'only the thread\'s participants or the owner name, resolve, reopen or move it');
    }
    // Sending the name a thread already has is no change.
    if (name !== undefined && !owner && (name || null) !== meta.name && this.store.titles(arg.threadId).ownName) {
      throw new MurmurError('bad_request', 'the name of this thread counts as the owner\'s, and only the owner changes it; leave name out');
    }
    if (meta.direct !== undefined) {
      this.checkChannel(owner, name, arg);
    }
    const group = arg.group === undefined || arg.group === null ? arg.group : this.requireGroup(arg.group);
    if (group !== meta.group) {
      this.checkStarts(caller, [group ?? null]);
    }
    const mover = arg.handle ?? caller;
    if (arg.left !== undefined) {
      this.checkLeft(caller, owner, arg.threadId, mover, arg.left);
    }
    const ts = this.nowMs();
    let pushes: PushTarget[] = [];
    if (name !== undefined) {
      const next = name === '' ? null : name;
      // Sending the name a thread already has does not take it over from the owner.
      this.store.updateThread(arg.threadId, { name: next, ...(owner || next !== meta.name ? { namedBy: caller } : {}) });
      if (next !== null && meta.general !== undefined) {
        this.store.endGeneral(arg.threadId);
      }
    }
    if (group !== undefined) {
      this.store.setThreadGroup(arg.threadId, group, caller);
    }
    if (arg.state === 'resolved') {
      if (meta.state !== 'resolved') {
        pushes = this.postResolveNotice(caller, arg.threadId, arg.via ?? null, ts);
      }
      this.store.updateThread(arg.threadId, { state: 'resolved', stateAt: ts, stateBy: caller });
      this.settle(arg.threadId, caller);
    } else if (arg.state === 'open') {
      this.store.updateThread(arg.threadId, { state: null, stateAt: ts, stateBy: caller });
    }
    this.store.setAbout(arg.threadId, about, ts);
    if (arg.archived !== undefined) {
      this.store.updateThread(arg.threadId, { archivedAt: arg.archived ? ts : null });
    }
    if (arg.left !== undefined && this.store.leftThread(arg.threadId).has(mover) !== arg.left) {
      pushes.push(...this.takeOut(caller, arg.threadId, mover, arg.left, arg.via ?? null, ts));
    }
    return { info: this.threadInfo(arg.threadId), pushes };
  }

  // A channel is between one session and the owner, and stays that.
  private checkChannel(owner: boolean, name: string | undefined, arg: { state?: ThreadState; group?: string | null; left?: boolean }): void {
    const refused = name !== undefined && name !== '' ? 'a direct channel has no name'
      : arg.group !== undefined && arg.group !== null ? 'a direct channel belongs to no group'
      : arg.left !== undefined ? 'nobody leaves a direct channel'
      : arg.state !== undefined && !owner ? 'only the owner resolves or reopens a direct channel'
      : null;
    if (refused !== null) {
      throw new MurmurError('bad_request', refused);
    }
  }

  private checkLeft(caller: string, owner: boolean, threadId: number, handle: string, left: boolean): void {
    this.requirePeers([handle]);
    if (!owner && (!left || handle !== caller)) {
      throw new MurmurError('bad_request', left ? 'only the owner removes another session from a thread' : 'only the owner adds a session back to a thread');
    }
    if (this.store.getPeer(handle)?.isOwner === true) {
      throw new MurmurError('bad_request', 'the owner stays in every thread');
    }
    if (left && !this.store.leftThread(threadId).has(handle) && !this.store.threadParticipants(threadId).includes(handle)) {
      throw new MurmurError('bad_request', handle + ' is not in this thread');
    }
  }

  // What waits on a session there is done once it is out. The notice goes out while a removed one still gets it.
  private takeOut(caller: string, threadId: number, handle: string, left: boolean, via: string | null, ts: number): PushTarget[] {
    if (!left) {
      this.store.setLeft(threadId, handle, null);
      return this.tellOthers(caller, threadId, 'Added ' + handle + ' back to this thread.', via, ts);
    }
    this.settle(threadId, handle);
    const removed = handle !== caller;
    const pushes = this.tellOthers(caller, threadId, removed ? 'Removed ' + handle + ' from this thread.' : 'Left this thread.', via, ts);
    this.store.setLeft(threadId, handle, removed);
    return pushes;
  }

  // Marks what waits on the handle in the thread read and acknowledged.
  private settle(threadId: number, handle: string): void {
    const ids = this.store.threadUnreadIds(threadId, handle);
    this.read(handle, ids);
    this.ack(handle, ids);
  }

  private postResolveNotice(caller: string, threadId: number, via: string | null, ts: number): PushTarget[] {
    return this.tellOthers(caller, threadId, 'Resolved this thread.', via, ts);
  }

  private tellOthers(caller: string, threadId: number, body: string, via: string | null, ts: number): PushTarget[] {
    const recipients = this.store.threadAudience(threadId).filter((h) => h !== caller && this.store.getPeer(h) !== null);
    const away = this.archivedAmong(recipients);
    return this.postNotice(caller, threadId, recipients.filter((h) => !away.has(h)), body, via, ts);
  }

  // A status note in a thread that wakes nobody and does not reopen it.
  private postNotice(caller: string, threadId: number, recipients: string[], body: string, via: string | null, ts: number): PushTarget[] {
    if (recipients.length === 0) {
      return [];
    }
    // Rate, duplicate and inbox limits apply, and a full thread still takes it;
    // over a limit what it tells of still happens, only without the notice.
    try {
      this.checkLimits(caller, body, recipients, recipients, 't' + String(threadId));
    } catch {
      return [];
    }
    const appended = this.store.appendMessage({
      threadId,
      sender: caller,
      body,
      deliveredBody: body,
      truncated: false,
      refs: [],
      mode: 'notify',
      isReply: false,
      inReplyTo: null,
      verdict: null,
      via,
      kind: 'status',
      supersedes: null,
      createdAt: ts,
    });
    this.store.addDeliveries(appended.id, recipients, ts);
    this.events.onAppend({ threadId, messageId: appended.id, isReply: false, sender: caller });
    return this.pushesFor(this.store.messageById(appended.id) as MessageRow, recipients, 'notify');
  }

  // Group membership and each group's conversation pointer; deleting one
  // touches neither threads nor message history.
  groups(action: GroupAction, name?: string, members?: string[], opts: { to?: string; threadId?: number | null; detail?: boolean; starters?: 'all' | 'owner'; description?: string | null; note?: string | null } = {}): GroupsResult[] {
    const ts = this.nowMs();
    switch (action) {
      case 'create': {
        const group = this.newGroupName(name);
        // Checked before anything is written: the group with its members, or nothing.
        const handles = [...new Set(members ?? [])];
        this.requirePeers(handles);
        this.store.createGroup(group, ts);
        for (const handle of handles) {
          this.store.addMember(group, handle, ts);
        }
        break;
      }
      case 'delete': {
        this.store.deleteGroup(this.requireGroup(name));
        break;
      }
      case 'add':
      case 'remove': {
        const group = this.requireGroup(name);
        const handles = this.requireMembers(members);
        this.requirePeers(handles);
        if (action === 'add') {
          const found = this.store.listGroups().find((g) => g.name === group);
          const current = found === undefined ? new Set<string>() : new Set(found.members);
          for (const handle of handles) {
            // Adding an existing member is a no-op, not an error.
            if (!current.has(handle)) {
              this.store.addMember(group, handle, ts);
            }
          }
        } else {
          for (const handle of handles) {
            // Removing a non-member is a no-op, not an error.
            this.store.removeMember(group, handle);
          }
        }
        break;
      }
      case 'rename': {
        const from = this.requireGroup(name);
        const to = this.newGroupName(opts.to);
        // The rename rewrites stored names, so it would merge the two histories for good.
        if (this.store.groupInHistory(to)) {
          throw new MurmurError('bad_request', 'the name ' + to + ' belongs to a deleted group that has messages');
        }
        this.renameGroup(from, to, ts);
        break;
      }
      case 'conversation': {
        const group = this.requireGroup(name);
        const threadId = opts.threadId;
        if (threadId === undefined) {
          throw new MurmurError('bad_request', 'threadId required, null for a new conversation');
        }
        if (threadId !== null && !this.store.threadHasGroup(threadId, group)) {
          throw new MurmurError('bad_request', 'thread ' + String(threadId) + ' is not a conversation of @' + group);
        }
        this.store.setGroupThread(group, threadId);
        break;
      }
      case 'starters':
        this.store.setStarters(this.requireGroup(name), opts.starters === 'owner' ? 'owner' : null);
        break;
      case 'about': {
        const group = this.requireGroup(name);
        const { description, note } = opts;
        if (typeof description === 'string') {
          checkAbout('description', description, PURPOSE_MAX);
        }
        if (typeof note === 'string') {
          checkAbout('note', note, NOTE_MAX);
        }
        this.store.setGroupAbout(group, { ...(description === undefined ? {} : { description }), ...(note === undefined ? {} : { note }) }, ts);
        break;
      }
      case 'list':
        break;
    }
    const listed = this.store.listGroups();
    const away = opts.detail === true ? this.archivedAmong([...new Set(listed.flatMap((g) => g.members))]) : null;
    const asked = away === null ? null : this.store.askedByGroup();
    const waiting = away === null ? '' : this.store.waitingThreads();
    return listed.map((g) => ({
      name: g.name,
      members: [...g.members].sort(),
      createdAt: g.createdAt,
      threadId: g.threadId,
      ...(g.starters === undefined ? {} : { starters: g.starters }),
      ...(g.description === undefined ? {} : { description: g.description }),
      ...(g.note === undefined ? {} : { note: g.note }),
      ...(away === null ? {} : this.groupDetail(g.name, g.members, away, ts, asked!.get(g.name) ?? '[]', waiting)),
    }));
  }

  private groupDetail(name: string, members: string[], away: Set<string>, ts: number, asked: string, waiting: string): Pick<GroupsResult, 'lastAt' | 'last' | 'week' | 'unanswered' | 'archived' | 'threads' | 'waiting' | 'decisions'> {
    const { latest, since, unanswered } = this.store.groupStats(name, members, ts - WEEK_MS, asked);
    return {
      lastAt: latest?.createdAt ?? null,
      last: latest === null ? null : { sender: latest.sender, firstLine: firstLine(latest.body).slice(0, 100) },
      week: since,
      unanswered,
      archived: members.filter((m) => away.has(m)).sort(),
      ...this.store.groupCounts(name, asked, waiting),
    };
  }

  private renameGroup(from: string, to: string, ts: number): void {
    this.store.renameGroup(from, to);
    const group = this.store.listGroups().find((g) => g.name === to)!;
    const owner = this.store.listPeers().find((p) => p.isOwner)?.handle;
    if (group.threadId === null || owner === undefined) {
      return;
    }
    // A member with a full inbox must not keep the others from hearing of it.
    const away = this.archivedAmong(group.members);
    const recipients = group.members.filter((h) => h !== owner && !away.has(h) && this.store.backlog(h) < UNREAD_CAP);
    this.postNotice(owner, group.threadId, recipients, '@' + from + ' is now @' + to + '.', null, ts);
  }

  private newGroupName(name: string | undefined): string {
    if (name === undefined || !GROUP_NAME_RE.test(name)) {
      throw new MurmurError('bad_request', 'invalid group name: ' + String(name));
    }
    const stripped = stripGroupPrefix(name);
    refuseReserved(stripped);
    if (this.store.listGroups().some((g) => g.name === stripped)) {
      throw new MurmurError('bad_request', 'group already exists: ' + stripped);
    }
    return stripped;
  }

  private requirePeers(handles: string[]): void {
    for (const handle of handles) {
      if (this.store.getPeer(handle) === null) {
        throw new MurmurError('unknown_handle', 'unknown handle: ' + handle);
      }
    }
  }

  requireGroup(name: string | undefined): string {
    if (name === undefined) {
      throw new MurmurError('bad_request', 'group name required');
    }
    const stripped = stripGroupPrefix(name);
    if (!this.store.listGroups().some((g) => g.name === stripped)) {
      throw this.unknownGroup(stripped);
    }
    return stripped;
  }

  private requireMembers(members: string[] | undefined): string[] {
    if (members === undefined || members.length === 0) {
      throw new MurmurError('bad_request', 'members required');
    }
    return members;
  }

  // A lifecycle event from a hook or an adapter. Finds the session by the
  // CLI's own session id (so resume keeps the handle), else by the host
  // process (so clear, which mints a new id in the same process, keeps it
  // too), else creates it. Returns the session and its handle.
  sessionEvent(arg: SessionEventArg): SessionRow {
    const ts = this.nowMs();
    let row = arg.cliSessionId === null ? null : this.store.sessionByCliId(arg.client, arg.cliSessionId);
    row ??= this.rowAt(arg.host, arg.cliSessionId, arg.cwd);
    if (arg.event === 'session-end' && row !== null && this.runsElsewhere(row, arg.host)) {
      return row;
    }
    // Before a new row takes a handle, so it can have the handle of a session that a reboot ended.
    this.endRebootedSessions(row?.id ?? -1, arg.host, ts);
    if (row === null) {
      const explicit = arg.handle !== undefined && this.claimable(arg.handle, null);
      const slug = arg.title === undefined ? '' : slugify(arg.title);
      const named = explicit ? (arg.handle as string) : this.claimable(slug, null) ? slug : null;
      const handle = named ?? this.allocateHandle(arg.client, arg.cwd);
      this.ensurePeer(handle);
      // A free handle can have been another session's: its name does not come with it.
      if (named === null) {
        this.store.clearDisplay(handle);
      }
      const id = this.store.insertSession({
        client: arg.client,
        cliSessionId: arg.cliSessionId,
        handle,
        hostPid: arg.host.hostPid,
        hostStart: arg.host.hostStart,
        hostMachine: this.machineKey(arg.host),
        hostLabel: this.labelOf(arg.host),
        hostFingerprint: this.fingerprintOf(arg.host),
        transcriptPath: arg.transcriptPath ?? null,
        cwd: arg.cwd ?? null,
        now: ts,
      });
      row = this.store.sessionById(id) as SessionRow;
      if (explicit) {
        this.store.updateSession(id, { pinned: 1 });
      }
    } else {
      // A session that comes back after another took its handle must not share it.
      if (row.state === 'ended' && arg.event !== 'session-end' && this.liveHolders(row.handle, row.id).length > 0) {
        const handle = this.allocateHandle(arg.client, arg.cwd ?? row.cwd ?? undefined, true);
        this.ensurePeer(handle);
        this.store.reassignSession(row.id, row.handle, handle, false);
        this.store.updateSession(row.id, { displacedFrom: row.displacedFrom ?? row.handle });
        row = this.store.sessionById(row.id) as SessionRow;
      } else if (row.displacedFrom !== null && arg.event !== 'session-end' && this.provablyFree(row.displacedFrom, row.id, arg.host)) {
        // Its senders still write to the old name, so it goes back as soon as the taker is gone,
        // and the stand-in name was this session all along: what reached it or left from it goes too.
        const standIn = row.handle;
        this.moveSession(row, row.displacedFrom);
        if (this.store.sessionsForHandle(standIn).length === 0) {
          this.store.mergePeer(standIn, row.displacedFrom);
        }
        row = this.store.sessionById(row.id) as SessionRow;
      }
      this.store.updateSession(row.id, {
        client: arg.client,
        hostPid: arg.host.hostPid,
        hostStart: arg.host.hostStart,
        ...this.machineFields(row, arg.host),
        updatedAt: ts,
        ...(arg.cliSessionId !== null ? { cliSessionId: arg.cliSessionId } : {}),
        ...(arg.transcriptPath !== undefined ? { transcriptPath: arg.transcriptPath } : {}),
        ...(arg.cwd !== undefined ? { cwd: arg.cwd } : {}),
      });
      if (arg.handle !== undefined && arg.handle !== row.handle && !this.renamedAway(row, arg.handle) && this.claimable(arg.handle, row.id)) {
        this.renameSession(row, arg.handle);
      }
    }
    // A question window opens and closes inside a turn, and a CLI compacts inside one too.
    if (arg.event !== 'ask' && arg.event !== 'answered' && !(arg.compacted && row.state !== 'ended')) {
      const state = arg.event === 'prompt' ? 'busy' : arg.event === 'session-end' ? 'ended' : 'idle';
      this.store.updateSession(row.id, { state, stateAt: ts, stopped: arg.stopped ?? null });
    }
    // A goodbye is not a return.
    if (arg.event !== 'session-end') {
      this.store.setArchived([this.store.sessionById(row.id)!.handle], null);
    }
    let fresh = this.store.sessionById(row.id) as SessionRow;
    if (arg.title !== undefined) {
      fresh = this.followTitle(fresh, arg.title);
    }
    if (arg.native !== undefined) {
      if (!this.sharesHandle(fresh)) {
        this.store.upsertNativeTransport(fresh.handle, arg.native.socketPath, arg.native.token, ts);
      }
    }
    if (arg.event === 'session-end') {
      if (!this.sharesHandle(fresh)) {
        this.store.deleteNativeTransport(fresh.handle);
      }
    }
    return fresh;
  }

  // The session is open in another process than this one, and that process still runs: a goodbye of this one is not its own.
  private runsElsewhere(row: SessionRow, host: HostRef): boolean {
    const same = row.hostPid === host.hostPid && row.hostStart === host.hostStart && (host.machine === undefined || this.machineKey(host) === row.hostMachine);
    return !same && (row.hostMachine === null ? this.alive(this.safeProcTable([row.hostPid]), row) : this.hostConnected(row));
  }

  // The session shows its CLI title as its display name, and takes the title's
  // slug as its handle while the handle is automatic (not pinned by an explicit
  // name) and no other live session holds the slug.
  private followTitle(row: SessionRow, title: string): SessionRow {
    let current = row;
    const slug = slugify(title);
    if (!row.pinned && slug !== row.handle && this.claimable(slug, row.id)) {
      this.moveSession(row, slug);
      current = this.store.sessionById(row.id) as SessionRow;
    }
    // A session the owner renamed keeps showing its new name, not the CLI's title.
    this.store.upsertPeer(current.handle, row.renamedFrom ? null : title, null, false, this.nowMs());
    return current;
  }

  // An event that carries a boot id other than the one stored for sessions of
  // the same machine means that machine rebooted, which ended every process on
  // it: those sessions end at once. The same machine is the same fingerprint
  // (a hash of the id the system keeps for itself) and the same host name label:
  // a host name alone is no evidence, two machines can share one (raspberrypi,
  // localhost) and then each one's events would look like a reboot of the other.
  // Without a fingerprint on the event or on the row, or with a changed host
  // name, nothing says it is the same machine and the lease applies. The old
  // sessions must also have been last heard from before the new boot (the
  // uptime), and none of their hosts may be connected. While the broker has just
  // started, connections are still coming back and nothing can be told from
  // their absence.
  private endRebootedSessions(id: number, host: HostRef, ts: number): void {
    const key = this.machineKey(host);
    const label = this.labelOf(host);
    const fingerprint = this.fingerprintOf(host);
    if (key === null || label === null || fingerprint === null) {
      return;
    }
    if (host.machineUptime === undefined || ts - this.startedAt <= STARTUP_GRACE_MS) {
      return;
    }
    const bootedAt = ts - host.machineUptime * 1000;
    for (const old of this.store.rebootedSessions(fingerprint, label, key, id)) {
      if (this.hostConnected(old) || old.updatedAt >= bootedAt) {
        continue;
      }
      this.store.updateSession(old.id, { state: 'ended', stateAt: ts });
      this.settleAsk(old.id);
      if (!this.sharesHandle(old)) {
        this.store.deleteNativeTransport(old.handle);
      }
    }
  }

  // The session running under this exact host process, if one announced
  // itself. With create, a missing session is made on the spot (an MCP
  // server whose hooks never ran still gets an identity). With match, the CLI
  // id and the folder of the event it is a lookup for, so that a lookup adopts
  // no row that the event itself would not.
  sessionForHost(host: HostRef, create?: { client: CliName; cwd?: string }, match?: { cliSessionId: string | null; cwd?: string }): SessionRow | null {
    const row = this.rowAt(host, match?.cliSessionId ?? null, match?.cwd);
    if (row !== null || create === undefined) {
      return row;
    }
    return this.sessionEvent({ event: 'session-start', client: create.client, cliSessionId: null, host, ...(create.cwd !== undefined ? { cwd: create.cwd } : {}) });
  }

  // The nearest live session whose host is one of these ancestors (nearest
  // first), or null: a shell command run by an agent speaks as its session.
  sessionForAncestors(ancestors: number[], machine?: string): SessionRow | null {
    const at = this.machineKey({ ...(machine !== undefined ? { machine } : {}) });
    const candidates = this.store
      .listSessions()
      .filter((row) => row.state !== 'ended' && row.hostMachine === at && ancestors.includes(row.hostPid));
    const table = this.safeProcTable(candidates.map((row) => row.hostPid));
    const live = candidates.filter((row) => this.alive(table, row));
    for (const pid of ancestors) {
      const match = live.find((row) => row.hostPid === pid);
      if (match !== undefined) {
        return match;
      }
    }
    return null;
  }

  // Gives the session a new name. A free name renames the identity with all
  // its history; a name held by a peer with no live session is taken over
  // (the session joins that identity, its groups and inbox); a live or
  // owner handle is refused. An explicit name pins the handle against the
  // CLI's title.
  renameSession(row: SessionRow, handle: string): string {
    if (this.renamedAway(row, handle)) {
      throw new MurmurError('bad_request', 'the owner renamed this session from ' + handle);
    }
    const named = this.moveSession(row, handle);
    this.store.updateSession(row.id, { pinned: 1 });
    return named;
  }

  private renamedAway(row: SessionRow, handle: string): boolean {
    return row.renamedFrom !== null && row.renamedFrom.split(' ').includes(handle);
  }

  private moveSession(row: SessionRow, handle: string): string {
    if (!HANDLE_RE.test(handle)) {
      throw new MurmurError('bad_request', 'invalid handle: ' + handle);
    }
    if (handle === row.handle) {
      return handle;
    }
    refuseReserved(handle);
    if (!this.claimable(handle, row.id)) {
      throw new MurmurError('bad_request', 'handle ' + handle + ' is taken by a live session or the owner');
    }
    // A handle the session moves to on purpose (or back to) ends any claim on the one it lost.
    if (row.displacedFrom !== null) {
      this.store.updateSession(row.id, { displacedFrom: null });
    }
    // A handle can still be held by several sessions at once (a client that
    // sends no machine id looks dead to this broker when it runs elsewhere).
    // Renaming the identity would carry them all along and rewrite their
    // history, so while another live session holds the old handle, only this
    // session moves.
    const others = this.store.sessionsForHandle(row.handle).filter((r) => r.id !== row.id);
    const shared = this.liveHolders(row.handle, row.id).length > 0;
    if (!shared && this.store.getPeer(handle) === null) {
      this.store.renamePeer(row.handle, handle);
      return handle;
    }
    this.ensurePeer(handle);
    this.store.reassignSession(row.id, row.handle, handle, !shared);
    this.store.moveMemberships(row.handle, handle, shared);
    if (others.length === 0 && !this.store.peerHasHistory(row.handle)) {
      this.store.moveUsage(row.handle, handle);
      this.store.deletePeer(row.handle);
    }
    return handle;
  }

  // Those with a long-lived connection or a running session. One read of the
  // process table for all of them: one per handle costs a ps each.
  private running(handles: string[]): Set<string> {
    this.ownMachine();
    const rows = handles.flatMap((h) => this.store.sessionsForHandle(h).filter((r) => r.state !== 'ended'));
    const table = this.safeProcTable(rows.map((r) => r.hostPid));
    return new Set([...handles.filter((h) => this.hasTools(h)), ...rows.filter((r) => this.alive(table, r)).map((r) => r.handle)]);
  }

  // Archiving never touches presence: a live session is not archived, whatever the column says.
  private archivedAmong(handles: string[]): Set<string> {
    const marked = handles.filter((h) => (this.store.getPeer(h)?.archivedAt ?? null) !== null);
    const running = this.running(marked);
    return new Set(marked.filter((h) => !running.has(h)));
  }

  archived(handle: string): boolean {
    return this.archivedAmong([handle]).has(handle);
  }

  private requireSession(handle: string | undefined): string {
    if (handle === undefined) {
      throw new MurmurError('bad_request', 'handle required');
    }
    const peer = this.store.getPeer(handle);
    if (peer === null) {
      throw new MurmurError('unknown_handle', 'unknown handle: ' + handle);
    }
    if (peer.isOwner) {
      throw new MurmurError('bad_request', 'the owner is not a session');
    }
    return handle;
  }

  // What the owner may do to sessions, and to their own name. The caller checks that it is the owner.
  renamePeerByOwner(handle: string | undefined, to: string): string {
    const own = handle !== undefined && this.store.getPeer(handle)?.isOwner === true;
    const from = own ? handle : this.requireSession(handle);
    if (to === from) {
      return to;
    }
    if (!HANDLE_RE.test(to)) {
      throw new MurmurError('bad_request', 'invalid handle: ' + to);
    }
    refuseReserved(to);
    const holder = this.store.getPeer(to);
    if (holder !== null) {
      const taken = holder.isOwner || this.running([to]).has(to);
      const why = own ? ' is taken' : taken ? ' is taken by a live session or the owner' : ' already exists: merge into it instead';
      throw new MurmurError('bad_request', 'handle ' + to + why);
    }
    this.store.ownerNames(from, to);
    this.store.renamePeer(from, to);
    // The owner keeps the display name they chose; only the one made from the old handle goes.
    if (!own || this.store.getPeer(to)?.display === from + ' (owner)') {
      this.store.clearDisplay(to);
    }
    return to;
  }

  // The session joins the offline one and takes its name.
  mergeByOwner(handle: string | undefined, into: string): string {
    const from = this.requireSession(handle);
    this.requireSession(into);
    if (from === into) {
      throw new MurmurError('bad_request', 'merge needs two different sessions');
    }
    if (this.running([into]).has(into)) {
      throw new MurmurError('bad_request', into + ' is live: only an offline session can be merged into');
    }
    this.store.ownerNames(from, into);
    // The socket of the offline one is dead; the one that joins brings its own.
    this.store.deleteNativeTransport(into);
    this.store.mergePeer(from, into);
    this.store.setArchived([into], null);
    return into;
  }

  setRole(handle: string | undefined, role: string): string {
    const session = this.requireSession(handle);
    this.store.setRole(session, role.trim() === '' ? null : role.trim());
    return session;
  }

  clear(handles: string[]): number {
    const ts = this.nowMs();
    return handles.map((h) => this.requireSession(h)).reduce((n, h) => n + this.store.clearWaiting(h, ts), 0);
  }

  // Returns the ones that changed; a live session is left out of archiving.
  setArchive(handles: string[], archive: boolean): string[] {
    const sessions = handles.map((h) => this.requireSession(h));
    const running = this.running(archive ? sessions : []);
    const changed = sessions.filter((h) => (this.store.getPeer(h)!.archivedAt === null) === archive && !running.has(h));
    this.store.setArchived(changed, archive ? this.nowMs() : null);
    if (archive) {
      for (const row of changed.flatMap((h) => this.store.sessionsForHandle(h))) {
        this.settleAsk(row.id);
      }
    }
    return changed;
  }

  // Deletes peers nothing refers to: not the owner, no session, no message,
  // delivery or group membership, and no live connection (v0.1 left such
  // rows behind). Returns the removed handles.
  prune(connected: ReadonlySet<string>): string[] {
    const removed: string[] = [];
    for (const peer of this.store.listPeers()) {
      const used =
        peer.isOwner ||
        connected.has(peer.handle) ||
        this.store.sessionsForHandle(peer.handle).length > 0 ||
        this.store.peerHasHistory(peer.handle);
      if (!used) {
        this.store.deletePeer(peer.handle);
        removed.push(peer.handle);
      }
    }
    return removed;
  }

  // True when a session that has not ended holds the handle, whether or not
  // this machine can see its process.
  holdsHandle(handle: string): boolean {
    this.ownMachine();
    return this.liveHolders(handle, null).length > 0;
  }

  // True while another live session holds this session's handle:
  // the handle's one native transport is theirs too, so neither may replace
  // or delete it.
  private sharesHandle(row: SessionRow): boolean {
    return this.liveHolders(row.handle, row.id).length > 0;
  }

  // The live sessions holding the handle, other than exceptId.
  private liveHolders(handle: string, exceptId: number | null): SessionRow[] {
    const rows = this.store.sessionsForHandle(handle).filter((r) => r.id !== exceptId && r.state !== 'ended');
    const table = this.safeProcTable(rows.map((r) => r.hostPid));
    return rows.filter((r) => this.alive(table, r));
  }

  // A handle can be claimed when it is valid, not the owner's, and no live
  // session other than exceptId holds it.
  claimable(handle: string, exceptId: number | null): boolean {
    this.ownMachine();
    if (!HANDLE_RE.test(handle) || RESERVED_NAMES.includes(handle)) {
      return false;
    }
    const peer = this.store.getPeer(handle);
    if (peer !== null && peer.isOwner) {
      return false;
    }
    const holders = this.store.sessionsForHandle(handle).filter((r) => r.id !== exceptId && r.state !== 'ended');
    const table = this.safeProcTable(holders.map((r) => r.hostPid));
    return !holders.some((r) => this.alive(table, r));
  }

  // Stricter than claimable, since it is asked on every event: every other
  // holder has ended or is a process of this machine that the process table,
  // read without error, no longer shows. A session of another machine that has
  // not ended may only be quiet.
  // A failed ps reads as a missing process, so a read only counts when it also
  // shows the asker, whose process just sent this event, and the holder must be
  // missing from claimable's read and two more: ps runs once per pid for a few
  // pids, and one of those runs can fail alone.
  private provablyFree(handle: string, exceptId: number, asker: HostRef): boolean {
    if (!this.claimable(handle, exceptId)) {
      return false;
    }
    const holders = this.store.sessionsForHandle(handle).filter((r) => r.id !== exceptId && r.state !== 'ended');
    if (holders.length === 0) {
      return true;
    }
    if (this.machineKey(asker) !== null || holders.some((r) => r.hostMachine !== null || this.hostConnected(r))) {
      return false;
    }
    const goneIn = (): boolean => {
      const table = this.safeProcTable([asker.hostPid, ...holders.map((r) => r.hostPid)]);
      return isAlive(table, asker.hostPid, asker.hostStart) && !holders.some((r) => isAlive(table, r.hostPid, r.hostStart));
    };
    return goneIn() && goneIn();
  }

  // <client>-<cwd basename>, then -2, -3, ... until no live session holds
  // it. A handle whose sessions are all gone is reused, so a restarted
  // session in the same folder rejoins its groups. A fresh handle has never
  // been used at all: a stand-in that is later folded back must carry
  // nothing of anyone else's.
  private allocateHandle(client: CliName, cwd: string | undefined, fresh = false): string {
    const folder = cwd === undefined ? '' : basename(cwd).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const base = (folder.length > 0 ? client + '-' + folder : client).slice(0, 28).replace(/-+$/, '');
    const usable = (h: string): boolean => this.claimable(h, null) && (!fresh || (this.store.getPeer(h) === null && this.store.sessionsForHandle(h).length === 0));
    let handle = base;
    for (let n = 2; !usable(handle); n += 1) {
      handle = base + '-' + String(n);
    }
    return handle;
  }

  // A session of this machine is alive while its process is, as the process
  // table shows it. This broker cannot see the process of another machine's
  // session, so that one is alive while a connection of its host is open or for
  // a lease after its last event; an adapter client holds its connection for its
  // whole life, so without one it is gone and gets no lease. Callers pass
  // sessions that have not ended.
  private alive(table: ProcTable, row: SessionRow): boolean {
    if (this.hostConnected(row)) {
      return true;
    }
    if (row.hostMachine === null) {
      return isAlive(table, row.hostPid, row.hostStart);
    }
    // Right after this broker starts no connection has come back yet, so every
    // session of another machine counts as alive until they have had time to.
    const lease = ADAPTER_CLIENTS.includes(row.client) ? 0 : REMOTE_LEASE_MS;
    return this.nowMs() - row.updatedAt <= lease || this.nowMs() - this.startedAt <= STARTUP_GRACE_MS;
  }

  private safeProcTable(pids: number[]): ProcTable {
    try {
      return this.procTable(pids);
    } catch {
      return new Map();
    }
  }

  // Records a hook lifecycle event. prompt means the session is working
  // (busy); session-start and stop leave it idle. Fires nothing.
  hookState(handle: string, event: HookEvent): void {
    this.ensurePeer(handle);
    const state = event === 'prompt' ? 'busy' : 'idle';
    this.hookOverrides.set(handle, { state, at: this.nowMs() });
    this.store.setArchived([handle], null);
  }

  registerNative(arg: { handle: string; socketPath: string; token: string }): void {
    this.ensurePeer(arg.handle);
    this.store.upsertNativeTransport(arg.handle, arg.socketPath, arg.token, this.nowMs());
  }

  // The hook injection pull: queued push-mode messages, newest first,
  // marked delivered as they are handed out, each with its rendered text.
  // room is what they leave of PULL_CHARS; what does not fit stays queued, but one always goes.
  // After a session start, intro is the length of its start text: that comes out of the room, and nothing goes over it.
  pendingPush(handle: string, limit: number, skip: (messageId: number) => boolean = () => false, intro?: number): FetchPushResult & { texts: string[]; room: number } {
    const ts = this.nowMs();
    const messages: MessageFull[] = [];
    const texts: string[] = [];
    let room = PULL_CHARS - (intro ?? 0);
    // No SQL limit (-1): skipped ones must not use it up.
    for (const { message: row } of this.store.pendingPushFor(handle, -1).filter((r) => !skip(r.message.id)).slice(0, limit)) {
      const { message, text } = this.rendered(row, handle, this.store.getDeliveries(row.id).map((d) => d.recipient));
      if ((intro !== undefined || texts.length > 0) && text.length > room) {
        break;
      }
      room -= text.length;
      this.told(row.id, handle);
      this.store.markDelivered(row.id, handle, ts);
      this.events.onStateChange({ threadId: row.threadId, recipient: handle, from: 'queued', to: 'delivered' });
      messages.push(message);
      texts.push(text);
      this.countMessage(handle, 'push', row, text);
    }
    return { messages, texts, room };
  }

  // One line per queued notify-mode message, oldest first. The pull is the
  // delivery proof, as for pushes; the sender is not told (cards never wake anyone).
  pendingCards(handle: string, limit: number, room: number): string[] {
    const ts = this.nowMs();
    const lines: string[] = [];
    for (const row of this.store.pendingNotifyFor(handle, limit, ts - CARD_MAX_AGE_MS)) {
      const line = renderCard(this.summary(row));
      room -= line.length;
      if (room < 0) {
        break;
      }
      this.store.markDelivered(row.id, handle, ts);
      this.events.onStateChange({ threadId: row.threadId, recipient: handle, from: 'queued', to: 'delivered' });
      this.countMessage(handle, 'card', row, line);
      lines.push(line);
    }
    return lines;
  }

  // One line for each thread of three or more with replies this session did not get, at most NEWS_THREADS. It
  // waits where it does not fit in room; only a listed thread's mark moves.
  news(handle: string, room: number): string | undefined {
    if (this.store.getPeer(handle)?.isOwner === true) {
      return undefined;
    }
    const byThread = new Map<number, MessageRow[]>();
    for (const row of this.store.unheardReplies(handle, this.nowMs() - CARD_MAX_AGE_MS)) {
      byThread.set(row.threadId, [...(byThread.get(row.threadId) ?? []), row]);
    }
    const threads = [...byThread].filter(([threadId]) => {
      const audience = this.store.threadAudience(threadId);
      return audience.length >= 3 && audience.includes(handle);
    });
    if (threads.length === 0) {
      return undefined;
    }
    const listed = threads.slice(0, NEWS_THREADS).map(([threadId, rows]) => {
      const last = rows[0]!;
      const to = this.store.getDeliveries(last.id);
      const asks = last.kind === 'question' && to.length === 1 && this.store.getPeer(to[0]!.recipient)?.isOwner === true;
      // The last replace drops the half of a pair the cut left.
      const head = firstLine(last.body).slice(0, NEWS_HEAD_CHARS).replace(/[\ud800-\udbff]$/, '');
      const line = 't' + String(threadId) + ', ' + String(rows.length) + ' new, m' + String(last.id) + ' from ' + last.sender +
        (asks ? ' asks the user' : '') + ': ' + head;
      return { threadId, last, head, line };
    });
    const more = threads.length - listed.length;
    const text = [
      'murmur: replies to others in your threads',
      ...listed.map((t) => t.line),
      ...(more === 0 ? [] : ['and ' + String(more) + ' more thread' + (more === 1 ? '' : 's')]),
    ].join('\n');
    if (text.length > room) {
      return undefined;
    }
    for (const { threadId, last, head, line } of listed) {
      this.store.sawThread(handle, threadId, last.seq);
      this.countMessage(handle, 'card', last, line, head);
    }
    return text;
  }

  // A session that reads a thread's newest has nothing left to be told of it. The owner has no marks.
  sawThread(handle: string, threadId: number, seq: number): void {
    if (this.store.getPeer(handle)?.isOwner !== true) {
      this.store.sawThread(handle, threadId, seq);
    }
  }

  // chars reached the session, own is murmur's part of them, plain is what the
  // same content costs without murmur. The owner is not a session.
  countServed(handle: string, kind: ServedKind, chars: number, own: number, plain: number): void {
    try {
      if (this.store.getPeer(handle)?.isOwner === true) {
        return;
      }
      this.store.addServed({ day: dayOf(this.nowMs()), handle, kind, chars, own, plain });
    } catch {
      // Counting must never fail a session: a failed write drops this count.
    }
  }

  // The days and the sessions a usage request counts, the same for the list and for what is behind a number.
  private usageSpan(days: number, group: string | undefined, only: { day?: string; handle?: string }) {
    const { day: one, handle } = only;
    const today = dayOf(this.nowMs());
    const since = this.store.firstServedDay();
    const shift = (day: string, by: number): string => new Date(Date.parse(day) + by * 86_400_000).toISOString().slice(0, 10);
    const start = one ?? (days === 0 ? (since ?? today) : shift(today, 1 - days));
    // With nothing counted, from is tomorrow and no row is in the period.
    const from = since === null ? shift(today, 1) : since > start ? since : start;
    // The first counted day began part way through: what was sent before it did
    // is stored and was not counted, so the comparison starts a day later.
    const second = since === null ? from : shift(since, 1);
    const full = second > start ? second : start;
    const name = group?.replace(/^@/, '');
    const inGroup = name === undefined ? null : (this.store.listGroups().find((g) => g.name === name)?.members ?? []);
    const members = handle === undefined ? inGroup : (inGroup?.filter((h) => h === handle) ?? [handle]);
    return { today, since, start, from, full, members, shift };
  }

  // What is behind one number of the usage list: at most USAGE_PART_MAX messages or threads.
  usagePart(of: UsagePart, days: number, group?: string, only: { day?: string; handle?: string } = {}): UsagePartResult {
    const { day: one } = only;
    const { today, from, full, members } = this.usageSpan(days, group, only);
    if (of === 'once' || of === 'last50' || of === 'whole') {
      // The comparison is of a period, never of one day.
      const threads = one === undefined ? this.store.readThreads(of, midnight(full, 0), members) : [];
      return { of, total: threads[0]?.total ?? 0, rows: threads.map(({ threadId, n }) => ({ threadId, first: this.subject(threadId).slice(0, 100), n })) };
    }
    const found = this.store.versusMessages(of, midnight(from, 0), midnight(one ?? today, 1), members);
    return {
      of,
      total: found[0]?.total ?? 0,
      rows: found.map(({ threadId, id, sender, body, at, n }) => ({ threadId, id, sender, first: firstLine(body).slice(0, 100), at, n })),
    };
  }

  // What the sessions spent and what murmur left out, over the period that ends
  // today. Every number starts at the first counted day, and the rows add up:
  // each kind's left out is plain minus the part of chars that is not murmur's
  // own, and own is taken off once.
  usageList(days: number, group?: string, only: { day?: string; handle?: string } = {}): UsageListResult {
    const { day: one } = only;
    const { today, since, start, from, full, members, shift } = this.usageSpan(days, group, only);
    // A machine ahead in time zone has already begun a day the broker has not: it is shown too.
    const spent = since === null ? [] : this.store.spentSums(from, one ?? shift(today, 2));
    const end = one ?? spent.reduce((day, r) => (r.day > day ? r.day : day), today);
    const byDay = new Map<string, { day: string; fresh: number | null; cached: number | null }>();
    // The day after 9999-12-31 sorts below it, so the end is checked before the step.
    for (let day = start; ; day = shift(day, 1)) {
      byDay.set(day, { day, fresh: null, cached: null });
      if (day >= end) break;
    }
    const served = { chars: 0 };
    let murmur = 0;
    let found = 0;
    const left = { lookup: 0, card: 0, shortened: 0, own: 0 };
    const sessions = new Map<string, UsageListResult['sessions'][number]>();
    const models = new Map<string, Map<string, number>>();
    const session = (handle: string): UsageListResult['sessions'][number] => {
      let found = sessions.get(handle);
      if (found === undefined) {
        const client = this.store.sessionsForHandle(handle)[0]?.client ?? null;
        const parts = { lookup: 0, card: 0, shortened: 0, own: 0, found: 0, full: 0 };
        found = { handle, client, model: null, fresh: null, cached: null, chars: 0, left: 0, parts };
        sessions.set(handle, found);
      }
      return found;
    };
    const counted = (handle: string): boolean => members === null || members.includes(handle);
    for (const row of this.store.servedSums(from, full, one ?? today).filter((r) => counted(r.handle))) {
      const out = row.plain - (row.chars - row.own);
      served.chars += row.chars;
      murmur += row.fullChars;
      const looked = row.kind === 'lookup' || row.kind === 'read' ? row.count : 0;
      const part = row.kind === 'lookup' || row.kind === 'card' ? row.kind : 'shortened';
      found += looked;
      left[part] += out;
      left.own += row.own;
      const s = session(row.handle);
      s.parts[part] += out;
      s.parts.own += row.own;
      s.parts.found += looked;
      s.parts.full += row.fullChars;
      s.chars += row.chars;
      s.left += out - row.own;
    }
    for (const row of spent.filter((r) => counted(r.handle))) {
      // intro is characters already, as the session's adapter measured its own text.
      left.own += row.intro;
      const s = session(row.handle);
      s.left -= row.intro;
      s.parts.own += row.intro;
      s.fresh = (s.fresh ?? 0) + row.fresh;
      s.cached = (s.cached ?? 0) + row.cached;
      const day = byDay.get(row.day) as UsageListResult['days'][number];
      day.fresh = (day.fresh ?? 0) + row.fresh;
      day.cached = (day.cached ?? 0) + row.cached;
      if (row.model !== null) {
        const own = models.get(row.handle) ?? new Map<string, number>();
        models.set(row.handle, own.set(row.model, (own.get(row.model) ?? 0) + row.fresh));
      }
    }
    for (const [handle, own] of models) {
      session(handle).model = [...own].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    }
    const versus = since === null
      ? { messages: 0, copies: 0, tools: 0, quiet: 0, waited: 0, longestMs: 0, asked: 0, answered: 0 }
      : this.store.versus(midnight(from, 0), midnight(one ?? today, 1), members);
    // The assistant is no session and in no group.
    const assistant = group === undefined && only.handle === undefined
      ? this.assistantDays(one === undefined && days === 0 ? 0 : midnight(one ?? start, 0), midnight(one ?? today, 1))
      : [];
    return {
      ...only,
      ...(assistant.length === 0 ? {} : { assistant }),
      since,
      days: [...byDay.values()],
      served,
      left,
      other: one !== undefined || since === null || full > today ? null : { since: full, murmur, ...this.store.otherWays(midnight(full, 0), members) },
      versus: { ...versus, found },
      sessions: [...sessions.values()].sort((a, b) => a.handle.localeCompare(b.handle)),
    };
  }

  private assistantDays(fromMs: number, toMs: number): NonNullable<UsageListResult['assistant']> {
    const days = new Map<string, NonNullable<UsageListResult['assistant']>[number]>();
    for (const { at, model, tokens } of this.store.assistantSpent(fromMs, toMs)) {
      const day = dayOf(at);
      const row = days.get(day + ' ' + model) ?? { day, model, tokens: 0 };
      days.set(day + ' ' + model, { ...row, tokens: row.tokens + tokens });
    }
    return [...days.values()];
  }

  // The sender's part of a push is the delivered body; of a card, the first line as shown.
  countMessage(handle: string, kind: 'push' | 'card', row: MessageRow, text: string,
    theirs = kind === 'card' ? firstLine(row.body) : row.deliveredBody): void {
    this.countServed(handle, kind, text.length, text.length - theirs.length, row.body.length);
  }

  // Stamps last_seen_at on authenticated activity. upsertPeer refreshes
  // display, role and last_seen_at, so the current values are passed back
  // to keep them intact.
  touchSeen(handle: string): void {
    const peer: PeerRow | null = this.store.getPeer(handle);
    if (peer === null) {
      return;
    }
    this.store.upsertPeer(handle, peer.display, peer.role, peer.isOwner, this.nowMs());
    this.store.setArchived([handle], null);
  }

  // Creates the peer row only when it is missing; an existing row is left
  // untouched so its display, role and last_seen_at survive.
  private ensurePeer(handle: string): void {
    if (this.store.getPeer(handle) === null) {
      this.store.upsertPeer(handle, null, null, false, this.nowMs());
    }
  }
}
