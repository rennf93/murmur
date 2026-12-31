import { randomBytes } from 'node:crypto';
import type { Mode, Own, Place } from './entire.js';
import type { Upload } from './entire-record.js';
import type { Provider } from './models.js';

// Wire protocol constants. Newline-delimited JSON over a Unix domain socket.
export const PROTOCOL_VERSION = 2;
export const MAX_BODY_CHARS = 4000;
export const RATE_WINDOW_MS = 60000;
export const RATE_MAX_SENDS = 20;
export const DUP_WINDOW_MS = 60000;
export const THREAD_CAP = 500;
export const UNREAD_CAP = 200;
export const NOTIFY_BATCH_MS = 60000;
export const WAIT_MAX_MS = 300000;
export const WAIT_DEFAULT_MS = 110000;
export const FIRST_LINE_MAX = 120;
export const HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const GROUP_NAME_RE = /^@?[a-z0-9][a-z0-9-]{1,31}$/;
// Tags of their own (@team, @everyone), so no session or group may have one.
export const RESERVED_NAMES: readonly string[] = ['team', 'everyone'];
export const EVERYONE_IS_THE_OWNERS = '@everyone works from the dashboard only: name a session or a group';
// How long the broker keeps polling a receiver's transcript for proof after
// a push; later hook events of that session re-check without a deadline.
export const PROOF_POLL_MS = 120000;

export type DeliveryState = 'queued' | 'sent' | 'delivered' | 'acknowledged' | 'replied';
export type Verdict = 'agree' | 'disagree' | 'info' | 'choice';
export type DeliveryMode = 'push' | 'notify' | 'silent';
export type PresenceKind = 'online' | 'busy' | 'idle' | 'offline' | 'presumed-offline';
export type ClientKind = 'mcp' | 'cli' | 'hook' | 'adapter';
export type CliName = 'claude' | 'codex' | 'gemini' | 'zcode' | 'opencode' | 'hummin' | 'other';
export const CLI_NAMES: readonly CliName[] = ['claude', 'codex', 'gemini', 'zcode', 'opencode', 'hummin', 'other'];
export type HookEvent = 'session-start' | 'prompt' | 'stop' | 'stop-failure' | 'session-end' | 'ask' | 'answered';
// How much of the error that stopped a session is kept.
export const STOPPED_CHARS = 200;
export type GroupAction = 'create' | 'list' | 'add' | 'remove' | 'delete' | 'rename' | 'conversation' | 'starters' | 'about';
export type WaitUntil = 'all_replied' | 'any_replied';
export type MessageKind = 'decision' | 'pivot' | 'action' | 'question' | 'answer' | 'status' | 'blocker' | 'fyi';
export const MESSAGE_KINDS: readonly MessageKind[] = ['decision', 'pivot', 'action', 'question', 'answer', 'status', 'blocker', 'fyi'];
// Kinds that default to notify mode: delivered as a one-line card on the next prompt, never a wake.
export const CARD_KINDS: readonly MessageKind[] = ['fyi', 'status'];
export const CARDS_PER_PULL = 20;
// Claude Code swaps hook text over 10,000 characters for a file path and a preview; the rest is for the heads and the intro.
export const PULL_CHARS = 9000;
export const SEARCH_DEFAULT = 10;
export const SEARCH_MAX = 50;
export const SEARCH_MAX_TERMS = 32;
// Older queued notify messages stay readable in the thread but never become cards.
export const CARD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const THREAD_WINDOW_DEFAULT = 50;
export const RADIUS_DEFAULT = 10;
export const RADIUS_MAX = 50;
export const TAIL_MAX = 200;

// What murmur served a session, and what the session's own record says it used.
export type ServedKind = 'push' | 'card' | 'notice' | 'lookup' | 'read' | 'result';
// fresh: tokens read or written for the first time; cached: read again from
// cache; intro: characters of murmur's own instructions loaded.
// compactions: how often the main record was compacted that day; absent where the CLI's record does not say.
export interface UsageDay { day: string; fresh: number; cached: number; intro: number; compactions?: number }
// context: the tokens in the newest answer of the main record.
export interface UsageReport { record: string; model: string | null; days: UsageDay[]; context?: number }
export interface UsageRecord { id: string; client: string; path: string }
export interface UsageResult { record: UsageRecord | null }

// The owner's list: the days it can cover, today included; 0 is everything counted.
export const USAGE_PERIODS: readonly number[] = [7, 14, 0];
// The numbers of the list that can be opened: the first five are of messages, the last three of threads.
export type UsagePart = 'tools' | 'copies' | 'quiet' | 'waited' | 'asked' | 'once' | 'last50' | 'whole';
export const USAGE_PARTS: readonly UsagePart[] = ['tools', 'copies', 'quiet', 'waited', 'asked', 'once', 'last50', 'whole'];
export const USAGE_PART_MAX = 8;
// n: deliveries, readers, readers, wait in ms, 1 answered or 0 open, then characters. total: every row there is.
export interface UsagePartResult {
  of: UsagePart;
  total: number;
  rows: Array<{ threadId: number; id?: number; sender?: string; first: string; at?: number; n: number }>;
}
export interface UsageListResult {
  // Set when the request named one: every number is of that day or session.
  day?: string;
  handle?: string;
  // The first day anything was counted; nothing before it is in any number.
  since: string | null;
  // Tokens, measured. Every day of the period, null on a day nobody reported.
  days: Array<{ day: string; fresh: number | null; cached: number | null }>;
  // The assistant's tokens by day and model; absent without any, and for a group or a session.
  assistant?: Array<{ day: string; model: string; tokens: number }>;
  // Everything else is in characters. served.chars: what reached the sessions.
  served: { chars: number };
  // lookup + card + shortened - own is what murmur left out; own is what it added.
  left: { lookup: number; card: number; shortened: number; own: number };
  // What reached a session since the first full day of counting, four ways: as
  // murmur served it, in full once, with the last 50 messages, with the whole
  // thread. null while there is no full day.
  // written and copied are by sender: each body once, and once for each reader.
  other: { since: string; murmur: number; once: number; last50: number; whole: number; written: number; copied: number } | null;
  // What SendMessage could not do with the same messages, counted over the period or the day; all 0 before counting.
  versus: {
    messages: number; copies: number; tools: number; quiet: number; waited: number; longestMs: number; asked: number; answered: number; found: number;
  };
  // left is this session's share of the net. fresh and cached are null without a report.
  // parts: the session's share of left, of versus.found, and in full of other.murmur.
  sessions: Array<{
    handle: string; client: string | null; model: string | null; fresh: number | null; cached: number | null; chars: number; left: number;
    parts: { lookup: number; card: number; shortened: number; own: number; found: number; full: number };
  }>;
}

const DAY_FORMAT = new Intl.DateTimeFormat('sv-SE');

// The local calendar day, as 2026-12-22.
export function dayOf(ms: number): string {
  return DAY_FORMAT.format(ms);
}

export type ErrorCode =
  | 'auth_required'
  | 'bad_token'
  | 'broker_closed'
  | 'broker_down'
  | 'socket_denied'
  | 'unknown_handle'
  | 'unknown_group'
  | 'unknown_thread'
  | 'unknown_message'
  | 'unknown_file'
  | 'duplicate'
  | 'rate_limited'
  | 'cap_inbox'
  | 'owner_starts'
  | 'bad_request'
  | 'timeout'
  | 'native_failed'
  | 'internal';

export type OwnerBy = 'dashboard' | 'command';

export interface MessageSummary {
  // Only in the owner's thread answer.
  pinned?: true;
  // Only for the owner: the message this question took in, the one its session sent just before it in the same turn.
  joins?: number;
  id: number;
  threadId: number;
  seq: number;
  sender: string;
  firstLine: string;
  truncated: boolean;
  references: string[];
  isReply: boolean;
  inReplyTo: number | null;
  verdict: Verdict | null;
  // The session the owner typed this in (a /murmur message), else null.
  via: string | null;
  // Set on what the owner wrote: on the dashboard, or by a command, which an agent can run too.
  owner?: OwnerBy;
  // Set when the owner's @everyone sent it to every session.
  everyone?: true;
  kind: MessageKind | null;
  // The earlier decision or pivot this message replaces.
  supersedes: number | null;
  // The groups it was sent to (canonical names, no @); empty for a reply or an older message.
  groups: string[];
  createdAt: number;
  // In the order they were given; left out without any.
  files?: FileInfo[];
}

export interface FileInfo {
  id: number;
  name: string;
  type: string;
  size: number;
}

export interface MessageFull extends MessageSummary {
  body: string;
}

export interface DeliveryInfo {
  recipient: string;
  state: DeliveryState;
  sentAt: number | null;
  deliveredAt: number | null;
  ackedAt: number | null;
  repliedAt: number | null;
  latencyMs: number | null;
}

export interface SendResult {
  messageId: number;
  threadId: number;
  seq: number;
  via: string | null;
  deliveries: DeliveryInfo[];
  // Set when the send was moved: the full thread its thread goes on from.
  continues?: number;
  // Group members left out because their inbox is full.
  fullInbox?: string[];
  // Whole lines a client shows as they are: where it landed, who is gone.
  notes?: string[];
  // Who got it only because the text names them with @ (not the list of @everyone).
  tagged?: string[];
  // Set when @everyone in the text sent it to every session.
  everyone?: true;
}

export interface ReplyResult {
  messageId: number;
  threadId: number;
  seq: number;
  // Every handle that got a delivery row, the asker first. Absent from an older broker, which ignores to.
  recipients?: string[];
  // Group members left out because their inbox is full.
  fullInbox?: string[];
  // As on a send.
  tagged?: string[];
  everyone?: true;
  notes?: string[];
}

export interface InboxThread {
  threadId: number;
  latestSeq: number;
  unread: number;
  messages: MessageSummary[];
  // Both only for the dashboard's own connection.
  group?: string | null;
  name?: string | null;
  // As ThreadAbout, and only there too.
  direct?: string;
  general?: true;
  // And with them, as ThreadTitle.
  title?: string;
  theme?: string;
  titleBy?: 'assistant';
  undo?: number;
  label?: string;
}

export interface InboxResult {
  handle: string;
  unreadTotal: number;
  threads: InboxThread[];
  // Both only for the dashboard: the newest message of the bus when this was read, and in the owner's own inbox
  // the newest message that waits for an answer in each conversation, named by the first thread of it.
  upTo?: number;
  // In a direct channel or a general thread each conversation waits by itself: root is its first message, conversation -root.
  waits?: Array<{ conversation: number; id: number; root?: number }>;
}

// Digest by default: summaries only. full: true adds every body.
export type ThreadState = 'open' | 'resolved';
// waiting: an unread question, action or blocker whose recipient has written nothing there since.
export type ThreadFilter = 'unarchived' | 'open' | 'resolved' | 'archived' | 'waiting';
export const THREAD_FILTERS: readonly ThreadFilter[] = ['unarchived', 'open', 'resolved', 'archived', 'waiting'];

// Only in answers to the owner. title and titleBy: the assistant's, absent when there is none or the owner named
// the thread. theme: its word for a thread without a team. undo: the change to name in an undo. label: what people
// read, a name the owner gave, else the title, the topic or the first line.
export interface ThreadTitle {
  title?: string;
  theme?: string;
  titleBy?: 'assistant';
  undo?: number;
  label?: string;
  // Which part it is of a conversation that went on in new threads.
  part?: number;
}

// What a thread is for. Each only when set.
export interface ThreadAbout {
  // The session whose one channel with the owner this is.
  direct?: string;
  // Opened without a topic: the same people go on here.
  general?: true;
  purpose?: string;
  // The owner's pinned note.
  note?: string;
}

export interface ThreadInfo extends ThreadTitle, ThreadAbout {
  threadId: number;
  name: string | null;
  state: ThreadState;
  stateAt: number | null;
  stateBy: string | null;
  archived: boolean;
  // The group the thread belongs to, and the thread of that group it grew out of.
  group: string | null;
  parent: number | null;
  // Only when someone is: who is out of it, and whether the owner removed them or they left.
  left?: Array<{ handle: string; removed: boolean }>;
}

// A message that answers nothing, with what was written below it.
export interface RootRow extends MessageFull {
  deliveries: Array<{ recipient: string; state: DeliveryState }>;
  replies: number;
  lastReplyAt: number | null;
  // Who replied, the last one first.
  repliers: string[];
  // Who still owes an answer somewhere in it.
  waitsFor: string[];
}

export interface ThreadResult extends ThreadInfo {
  latestSeq: number;
  // The full thread this one goes on from, and the one it goes on in.
  continues?: number;
  continuedBy?: number;
  messages: Array<MessageSummary & { body?: string; deliveries?: Array<{ recipient: string; state: DeliveryState }> }>;
  // Default view only: how many older rows were left out.
  omitted?: number;
  // Only when asked for: who a reply from the caller would reach, the asker first.
  replyTo?: string[];
  // With deliveries, for a thread that began with an announcement: everyone who wrote there.
  writers?: string[];
  // Only when asked for: every reference in the thread, newest first, each once, at most 50.
  mentions?: string[];
  // With mentions: every file on a message of the thread, newest message first.
  attached?: Array<FileInfo & { messageId: number }>;
  // Only when asked for, on the owner's connection: the starting messages, newest first, and how many are older.
  roots?: RootRow[];
  moreRoots?: number;
  // With messageId: the first message of its conversation.
  root?: number;
  // What murmur wrote at the start of a part that goes on from a full thread: always for the owner, a session with the first rows.
  handoff?: string;
  // On a direct channel, for the owner: the private threads from before it, newest first.
  earlier?: Array<{ threadId: number; first: string; messages: number; lastAt: number }>;
}

export interface SearchHit extends MessageSummary {
  snippet: string;
  // Only when a group is searched: the message that replaced this one.
  supersededBy?: number;
  // Only when a group is searched and the thread asked it: the thread's group, null for none.
  asked?: string | null;
}

export interface SearchResult {
  hits: SearchHit[];
  // With no words and sinceMs: messages since then by kind, 'none' for those without one.
  counts?: Record<string, number>;
  // The rest only when the request had offset. total: every match, not only this page.
  total?: number;
  // No message has every word: these have some of them.
  any?: true;
  // For agents: which places a search may go on to when no message here has every word. Absent: none.
  deeper?: Deeper;
  // The threads of the hits; title is the name, else the opening line.
  threads?: Record<string, { title: string; group: string | null; state: ThreadState; archived: boolean; messages: number }>;
}

// Brain is on the computer that searches; online sends the question to Entire.
export interface Deeper {
  brain: boolean;
  online: boolean;
}

export const MAP_THREADS = 150;
export const TREE_THREADS = 500;
// The longest handoff a full thread leaves its next part.
export const HANDOFF_PART = 3500;
export interface MapResult {
  // Who wrote to whom, both ways together; threads: in how many threads.
  pairs: Array<{ a: string; b: string; count: number; threads: number; at: number }>;
  // What each session (and the owner) sent, and in how many threads it wrote or was written to.
  sessions: Array<{ handle: string; sent: number; threads: number; at: number }>;
  // Newest first, at most MAP_THREADS with a message in the period; handle or group narrows this list only.
  // conversations: starting messages in the period. With tree, at most TREE_THREADS.
  threads: Array<{
    threadId: number; title: string; group: string | null; state: ThreadState; archived: boolean; messages: number; at: number; participants: string[];
    parent: number | null; direct?: string; general?: true; purpose?: string; part?: number; conversations: number; waitsFor: string[];
  }>;
  threadsTotal: number;
}

export interface TailResult {
  messages: Array<MessageFull & { recipients: string[] }>;
  // The number to name as changedAfter next.
  change: number;
  changed?: Array<MessageFull & { recipients: string[] }>;
}

// One line per thread for murmur_thread without a threadId; lastAt is epoch ms.
export interface ThreadListEntry extends ThreadTitle, ThreadAbout {
  threadId: number;
  latestSeq: number;
  lastAt: number;
  participants: string[];
  messages: number;
  first: string;
  // The newest message's sender and first line, and the groups the opening message went to.
  latest: { sender: string; firstLine: string };
  groups: string[];
  name: string | null;
  state: ThreadState;
  archived: boolean;
  group: string | null;
  parent: number | null;
  // Who has an unread question, action or blocker here and has written nothing since.
  waitsFor: string[];
  // Only when a group is listed and the thread asked it: the thread's group, null for none.
  asked?: string | null;
  // Only when a group is listed, on its own threads: the groups the thread asked.
  asks?: string[];
  // With pending: messages here delivered to the caller and not yet
  // acknowledged or replied to, and the kinds used in the thread.
  pending?: number;
  kinds?: MessageKind[];
  // With words: the newest message here that contains them all, each between \u0002 and \u0003 in the snippet.
  hit?: { id: number; sender: string; snippet: string };
}

export const THREADS_DEFAULT = 10;
export const THREADS_MAX = 50;

export interface RecipientMatrix {
  recipient: string;
  state: DeliveryState;
  verdict: Verdict | null;
  repliedLatencyMs: number | null;
  p50ReplyMs: number | null;
  p95ReplyMs: number | null;
  // Out of the thread: no answer comes from it, and a wait does not hold for one.
  left?: true;
}

export interface CollectResult {
  threadId: number;
  askMessageId: number;
  recipients: RecipientMatrix[];
  verdictTally: Record<Verdict, number>;
}

export interface PeerStatus {
  handle: string;
  display: string | null;
  role: string | null;
  isOwner: boolean;
  presence: PresenceKind;
  client: CliName | null;
  busySince: number | null;
  idleSince: number | null;
  // Only for an idle session whose last turn an error ended, for example a usage limit: what its CLI said.
  stopped?: string;
  lastActivityAgeMs: number | null;
  unread: number;
  // Where the peer's newest live session was started, and on which machine (host label).
  cwd: string | null;
  machine: string | null;
  // Only with detail: what waits for its answer, by the rule of the waiting filter.
  unanswered?: number;
  // Only with detail: deliveries that count toward the inbox cap, whether it
  // is archived, when it was first seen, how many sessions held the name and
  // the CLI's own id of the one it stands on now (the live one, else the newest).
  backlog?: number;
  archived?: boolean;
  createdAt?: number;
  runs?: number;
  sessionId?: string | null;
  // Only with detail, and only where its CLI's record says so: how often it was compacted, and the tokens in its newest answer.
  compactions?: number;
  context?: number;
  // Only with detail, and only once it is there: the thread that is its direct channel with the owner.
  channel?: number;
}

export interface StatusResult {
  now: number;
  peers: PeerStatus[];
  // How many peers a live status left out.
  offline?: number;
  // This broker follows @ tags in a text; an older one does not say so.
  tags?: true;
}

export type RefusalCode = 'duplicate' | 'rate_limited' | 'cap_inbox' | 'owner_starts';
export const REFUSAL_CODES: readonly string[] = ['duplicate', 'rate_limited', 'cap_inbox', 'owner_starts'];
export const REFUSALS_KEPT = 100;
// A send or reply a limit or a group's setting turned down: never its text. full: the recipients whose inbox was full (cap_inbox).
export interface Refusal { at: number; from: string; to: string[]; code: RefusalCode; full?: string[] }

export interface HealthResult {
  now: number;
  version: string;
  startedAt: number;
  // The name of the machine that holds the bus.
  machine: string;
  machines: Array<{ name: string; live: number; heardAt: number | null; bus: boolean }>;
  // list: most messages first, at most 100.
  undelivered: { messages: number; sessions: number; list: Array<{ handle: string; messages: number }> };
  // Paused rows first, then longest first, at most 100; waitingTotal counts them before the cut.
  waiting: Array<{ from: string; on: string[]; messageId: number; threadId: number; subject: string; since: number; paused: boolean }>;
  waitingTotal: number;
  near: {
    sessions: Array<{ handle: string; backlog: number; limit: number; groups: string[] }>;
  };
  // Newest first; total counts since the broker started.
  refused: { total: number; last: Refusal[] };
  // Who wrote to whom in the last hour, both ways together; the rest is of the
  // newest message between the two.
  pairs: Array<{ a: string; b: string; count: number; at: number; threadId: number; messageId: number; subject: string }>;
}

export interface GroupsResult {
  name: string;
  members: string[];
  createdAt: number;
  // The group's current conversation, continued by a send to just this group.
  threadId: number | null;
  // Set when only the owner starts threads in the group.
  starters?: 'owner';
  // What the group is for, and the owner's note to its members.
  description?: string;
  note?: string;
  // The rest only with detail. The latest message and how many in the last 7
  // days are of the group's own threads; unanswered counts what waits there and
  // in threads that asked it for the answer of a member.
  lastAt?: number | null;
  last?: { sender: string; firstLine: string } | null;
  week?: number;
  unanswered?: number;
  archived?: string[];
  // Its own threads that are not archived; own and asked threads that wait for
  // someone; the current decisions a search of the group lists.
  threads?: number;
  waiting?: number;
  decisions?: number;
}

export interface ReadResult {
  messages: MessageFull[];
}

export interface AckResult {
  acknowledged: number[];
}

export interface FetchPushResult {
  messages: MessageFull[];
  // The rendered delivery text per message, same order.
  texts?: string[];
  // One line per queued notify-mode message, oldest first.
  cards?: string[];
  // Replies to others in the handle's threads, one line a thread; only when asked for.
  news?: string;
}

export interface RegisterResult {
  handle: string;
  owner: boolean;
}

export interface PruneResult {
  removed: string[];
}

export interface SessionResult {
  handle: string;
  // At session-start: its name and its groups in one line, for the model. Absent in no group.
  intro?: string;
  // At a hook's stop, with the switch for commits on: what to look up where the session runs.
  work?: WorkAsk;
}

export interface WorkAsk {
  since: number;
  // Hash-like words of messages in the session's threads that nobody found a commit for yet.
  hashes: string[];
}

export const WORK_COMMITS_MAX = 50;
export const WORK_FILES_MAX = 50;
export const WORK_TEXT_MAX = 200;
export const WORK_HASHES_MAX = 100;

export interface WorkCommit {
  // owner/name from the origin address, never its login data, else the folder's name.
  repo: string;
  sha: string;
  title: string;
  at: number;
  branch: string | null;
  // At most WORK_FILES_MAX; filesTotal counts them all.
  files: string[];
  filesTotal: number;
  checkpoint: string | null;
  // The CLI sessions its checkpoint names; empty without one.
  sessions: string[];
  // As UsageDay counts them; null without a checkpoint.
  fresh: number | null;
  cached: number | null;
  // The origin is on github.com.
  github?: true;
}

export interface DeliveredResult {
  delivered: number[];
}

// A reply held back from push while its recipient waited, handed over in the
// wait result instead. body is the delivered body (with the truncation pointer).
export interface WaitReply {
  id: number;
  seq: number;
  sender: string;
  owner?: OwnerBy;
  verdict: Verdict | null;
  body: string;
  files?: FileInfo[];
}

export interface WaitResult {
  threadId: number;
  conditionMet: boolean;
  timedOut: boolean;
  matrix: RecipientMatrix[];
  replies: WaitReply[];
  // Only on a timed-out wait with a recipient still unreplied: who to wait for and what not to do.
  note?: string;
}

export interface PushPayload {
  message: MessageFull;
  mode: DeliveryMode;
  footer: string;
  // The exact text a session should see: tag line, body, reply footer. The
  // tag is what delivery proof searches for in the receiver's transcript.
  text: string;
}

export interface NotificationPayload {
  kind: 'reply_arrived' | 'queued_delivered' | 'peer_offline';
  threadId: number | null;
  fromHandle: string | null;
  detail: string;
}

// A notification batch as the plain text a session reads.
export function noticeText(payloads: NotificationPayload[]): string {
  return '[murmur notice] ' + payloads.map((p) => p.detail).join('; ');
}

// Client messages. Every member carries the protocol version and a
// per-connection monotonic request id. The first line on any connection
// must be auth, before anything else.
export interface AuthMessage {
  v: number;
  id: number;
  type: 'auth';
  token: string;
}

// The agent CLI process a murmur client runs under (see proc.ts). pid plus
// start time, so a recycled pid never matches.
export interface HostRef {
  hostPid: number;
  hostStart: string;
  // The machine the process runs on (src/machine.ts): its boot id, and its
  // host name as a label. Absent from a client that predates it or cannot
  // read a boot id: the broker then reads it as its own machine.
  machine?: string;
  machineName?: string;
  // Seconds since that machine booted, at the time of the event (hooks and
  // adapters send it with a session event).
  machineUptime?: number;
  // A hash that names the machine across reboots (src/machine.ts readFingerprint).
  machineFingerprint?: string;
}

// Identity, three ways. handle alone: that exact handle (scripts, --as,
// tests). host: the session running under that host process, created on the
// spot when no hook announced it yet; a handle given with host renames that
// session. ancestors (CLI): the nearest live session host among them, else
// the owner. owner: true forces the owner (the human surface); with ancestors
// it also records the live session among them as the via of its sends.
// listen (mcp and adapter only): push and notification events for the handle
// arrive on this connection, as with session listen.
export interface RegisterMessage {
  v: number;
  id: number;
  type: 'register';
  handle?: string;
  display?: string;
  role?: string;
  clientKind: ClientKind;
  host?: HostRef;
  ancestors?: number[];
  // The machine the ancestors are pids of; absent reads as the broker's own.
  machine?: string;
  machineName?: string;
  client?: CliName;
  cwd?: string;
  owner?: boolean;
  // The dashboard's own owner registration: @everyone counts only on such a connection.
  dashboard?: boolean;
  // `murmur export` writes files nobody reads in a session: nothing on this connection counts as served.
  export?: boolean;
  listen?: boolean;
}

// Sent by hooks (one per lifecycle event) and by in-process adapters. Finds
// or creates the session, keeps its handle across resume and clear, and
// binds the connection to that handle. listen: push events for the handle
// arrive on this connection (adapters only).
export interface SessionMessage {
  v: number;
  id: number;
  type: 'session';
  event: HookEvent;
  client: CliName;
  cliSessionId: string | null;
  host: HostRef;
  transcriptPath?: string;
  // The name the user gave the session in its CLI (Claude's /rename).
  title?: string;
  cwd?: string;
  handle?: string;
  native?: { socketPath: string; token: string };
  // At session-start: the CLI only compacted its context, so the session is as busy as it was.
  compacted?: boolean;
  listen?: boolean;
  // What the turn that just ended asks its user (null: nothing), or the open question window.
  ask?: string | null;
  // A person typed this prompt.
  typed?: boolean;
  // The message that started the turn of a prompt no person typed; kept: the same as before.
  start?: number | 'kept';
  // At stop-failure: what the CLI said of the error that ended the turn, for example a usage limit.
  stopped?: string;
}

// An adapter confirms its host session accepted these pushed messages.
export interface DeliveredMessage {
  v: number;
  id: number;
  type: 'delivered';
  ids: number[];
}

export interface SendMessage {
  v: number;
  id: number;
  type: 'send';
  threadId: number | null;
  to: string[];
  body: string;
  references?: string[];
  mode?: DeliveryMode;
  kind?: MessageKind;
  supersedes?: number;
  // A send to one group continues that group's conversation unless this is true.
  newThread?: boolean;
  // Goes on in the thread of this name of the sender's group, or starts it.
  topic?: string;
  // With a topic that is not there yet: one line on what belongs in it.
  purpose?: string;
  // 1 to 5 files the sender uploaded with file-put.
  files?: number[];
}

export interface ReplyMessage {
  v: number;
  id: number;
  type: 'reply';
  messageId: number;
  body: string;
  verdict?: Verdict;
  references?: string[];
  kind?: MessageKind;
  // Handles, session names or groups to add to the ones waiting.
  to?: string[];
  files?: number[];
}

// One piece of an upload. offset 0 starts one; the next offset is what has arrived.
export interface FilePutMessage {
  v: number;
  id: number;
  type: 'file-put';
  name: string;
  size: number;
  offset: number;
  // base64
  data: string;
}

export interface FilePutResult {
  got: number;
  // With the last byte.
  file?: FileInfo;
}

export interface FileGetMessage {
  v: number;
  id: number;
  type: 'file-get';
  fileId: number;
  offset: number;
}

export interface FileGetResult {
  file: FileInfo;
  // Of the whole content: its name on disk, and what a fetch checks.
  sha: string;
  data: string;
  end: boolean;
}

export interface AckMessage {
  v: number;
  id: number;
  type: 'ack';
  ids: number[];
}

export interface ReadMessage {
  v: number;
  id: number;
  type: 'read';
  ids: number[];
}

export interface InboxMessage {
  v: number;
  id: number;
  type: 'inbox';
  unreadOnly: boolean;
  // What waits for another session's answer; for the owner's connection only.
  handle?: string;
}

export interface ThreadMessage {
  v: number;
  id: number;
  type: 'thread';
  // Null only with messageId: that message's own thread.
  threadId: number | null;
  sinceSeq: number | null;
  full: boolean;
  // Only this message and the replies to it, full delivered bodies.
  messageId?: number;
  // A window of seqs around this one, radius each side.
  around?: number;
  radius?: number;
  // Each message also lists its recipients and their delivery states.
  deliveries?: boolean;
  // With messageId: the result also says who a reply to it would reach.
  replyTo?: boolean;
  mentions?: boolean;
  // The owner only: a page of starting messages, those older than the seq before; or one conversation by its first message.
  roots?: boolean;
  before?: number;
  root?: number;
  // Set by a CLI on another machine that reads without registering: file lines name the command, not a path.
  away?: boolean;
}

export interface SearchMessage {
  v: number;
  id: number;
  type: 'search';
  query: string;
  kinds?: MessageKind[];
  sender?: string;
  threadId?: number;
  sinceMs?: number;
  // Only messages of this group's threads, and of those that asked it (there, only its members' decisions).
  group?: string;
  // Drop messages a later message supersedes.
  current?: boolean;
  limit?: number;
  // The owner only: one page from here, with total and threads; sort only with it.
  offset?: number;
  sort?: 'new';
}

// Every message with an id above afterId, oldest first (the dashboard's feed).
export interface TailMessage {
  v: number;
  id: number;
  type: 'tail';
  afterId: number;
  limit?: number;
  // Also the messages rewritten after this change.
  changedAfter?: number;
}

export interface ThreadsMessage {
  v: number;
  id: number;
  type: 'threads';
  limit?: number;
  // Keyset page: only threads older than this one in the list order.
  before?: { lastAt: number; threadId: number };
  pending?: boolean;
  // Only this group's threads and those that asked it (with or without @).
  group?: string;
  filter?: ThreadFilter;
  // Threads where this handle wrote or received; that hold one of the kinds; whose
  // name or opening line contains the text, or whose id it is (t123 or 123).
  participant?: string;
  kinds?: MessageKind[];
  text?: string;
  // Widens text to the threads where one message contains every word, half-typed ones too, and each names its newest.
  words?: string;
}

// Names, resolves or moves a thread, takes someone out of it, or archives it (owner only). An absent key changes nothing.
export interface ThreadUpdateMessage {
  v: number;
  id: number;
  type: 'thread-update';
  threadId: number;
  name?: string | null;
  state?: ThreadState;
  archived?: boolean;
  // The group it belongs to from now on, null for none.
  group?: string | null;
  // true: handle (the caller without one) gets nothing more there. false: back in. Anything but one's own leaving is the owner's.
  left?: boolean;
  handle?: string;
  // The owner only; null clears.
  purpose?: string | null;
  note?: string | null;
}

// Owner only. With neither id: the pins. With one id and on: sets or takes off, then the pins.
export interface PinMessage {
  v: number;
  id: number;
  type: 'pin';
  threadId?: number;
  messageId?: number;
  on?: boolean;
}

export interface Pin {
  at: number;
  // The newest part of the pinned chain, and its row as threads lists it.
  threadId: number;
  thread: ThreadListEntry;
  // Every part of a pinned thread that has more than one, oldest first.
  parts?: number[];
  // Set for a pinned message; threadId is the part it stands in.
  message?: { id: number; threadId: number; sender: string; createdAt: number; firstLine: string };
}

export interface PinsResult {
  pins: Pin[];
}

export interface CollectMessage {
  v: number;
  id: number;
  type: 'collect';
  threadId: number;
}

export interface WaitMessage {
  v: number;
  id: number;
  type: 'wait';
  threadId: number;
  until: WaitUntil;
  timeoutMs: number;
}

export interface GroupsMessage {
  v: number;
  id: number;
  type: 'groups';
  action: GroupAction;
  name?: string;
  members?: string[];
  // rename: the new name. conversation: the thread, or null for a new one.
  to?: string;
  threadId?: number | null;
  // starters: who starts threads in the group.
  starters?: 'all' | 'owner';
  // about, the owner only: null clears, a field left out stays.
  description?: string | null;
  note?: string | null;
  // Each group also has lastAt, last, week, unanswered and archived.
  detail?: boolean;
}

export interface StatusMessage {
  v: number;
  id: number;
  type: 'status';
  // Only peers that are busy, idle or online, plus a count of the rest.
  live?: boolean;
  // Each peer also has unanswered.
  detail?: boolean;
}

// The owner's connection only.
export interface HealthMessage {
  v: number;
  id: number;
  type: 'health';
}

export type PeerAction = 'rename' | 'merge' | 'role' | 'clear' | 'archive' | 'unarchive';
export const PEER_ACTIONS: readonly PeerAction[] = ['rename', 'merge', 'role', 'clear', 'archive', 'unarchive'];

// The owner's connection only. rename, merge and role take handle; clear,
// archive and unarchive take handles.
export interface PeerMessage {
  v: number;
  id: number;
  type: 'peer';
  action: PeerAction;
  handle?: string;
  handles?: string[];
  to?: string;
  into?: string;
  role?: string;
}

// { handle } for rename, merge and role; { cleared } for clear; { handles },
// the ones that changed, for archive and unarchive.
export type PeerResult = { handle: string } | { cleared: number } | { handles: string[] };

export interface PruneMessage {
  v: number;
  id: number;
  type: 'prune';
}

export interface HookMessage {
  v: number;
  id: number;
  type: 'hook';
  event: HookEvent;
  handle?: string;
  sessionHint?: string;
}

export interface NativeRegisterMessage {
  v: number;
  id: number;
  type: 'native-register';
  handle: string;
  socketPath: string;
  token: string;
}

export interface FetchPushMessage {
  v: number;
  id: number;
  type: 'fetch-push';
  handle: string;
  limit: number;
  // How many notify-mode cards to hand over; absent or 0 means none.
  cards?: number;
  // Also the line on replies to others, in the room the cards leave.
  news?: boolean;
}

export interface UsageMessage {
  v: number;
  id: number;
  type: 'usage';
  report?: UsageReport;
  // The owner only: the list over days (one of USAGE_PERIODS), of one group.
  list?: boolean;
  days?: number;
  group?: string;
  // With list: that day alone (YYYY-MM-DD), that session alone.
  day?: string;
  handle?: string;
  // With list: only what is behind this number, answered with UsagePartResult.
  of?: UsagePart;
}

// The owner's connection only. sinceMs 0 is everything.
export interface MapMessage {
  v: number;
  id: number;
  type: 'map';
  sinceMs: number;
  handle?: string;
  group?: string;
  // The longer list of threads, for the tree.
  tree?: boolean;
}

// The dashboard's own connection only.
export interface NtfyMessage {
  v: number;
  id: number;
  type: 'ntfy';
  action: 'reload' | 'state' | 'test';
  // With test: the group, null for the threads without one.
  group?: string | null;
}

export const ASSISTANT_ACTIONS = ['state', 'reload', 'models', 'try', 'undo'] as const;

// The dashboard's own connection only.
export interface AssistantMessage {
  v: number;
  id: number;
  type: 'assistant';
  action: (typeof ASSISTANT_ACTIONS)[number];
  // With models: the provider, and for local the address.
  provider?: Provider;
  address?: string | null;
  // With models: a key for that address. Left out, the stored one, if the address is the stored one too.
  key?: string | null;
  // With undo, as change: the change to take back.
  change?: number;
}

// What assistant.json holds beside since, and the dashboard may change: POST /api/assistant takes any of these.
export interface AssistantSettings {
  on: boolean;
  provider: Provider;
  model: string;
  // Only the local provider has one.
  address: string | null;
  // For the server at that address and no other. It is written and never shown: a view says hasKey.
  key: string | null;
  // Tokens a day, over all calls to models that are not local.
  limit: number;
}

export interface AssistantChange {
  id: number;
  threadId: number;
  at: number;
  model: string;
  titleWas: string | null;
  title: string | null;
  groupWas: string | null;
  // The team the thread was filed under, null when it was only titled.
  groupNow: string | null;
  undoneAt: number | null;
  // What the thread is called now.
  label: string;
}

export interface AssistantState {
  on: boolean;
  // Tokens today, local calls left out.
  used: number;
  // Newest first, at most 50.
  changes: AssistantChange[];
  // Until when nothing is asked after a failure.
  pausedUntil?: number;
  // The last failed call, in the provider's words.
  error?: { at: number; provider: Provider; model: string; message: string };
  // Why it is off, when the setup file cannot be used.
  reason?: string;
}

// GET and POST /api/assistant. {remote}: this home belongs to a broker elsewhere. Without here (another device), no
// address, error or reason. local: the model costs no tokens at a provider, so it has no limit. old: the broker is too
// old, and used and changes are missing, as when it is down.
export type AssistantView =
  | { remote: true }
  | (Partial<AssistantState> & Omit<AssistantSettings, 'address' | 'key'> & { here: boolean; local: boolean; hasKey: boolean; address?: string | null; old?: true });

// POST /api/assistant/models takes { provider, address?, key? } and /try takes {}.
export type AssistantModelsResult = { models: string[] } | { reason: string };
export type AssistantTryResult =
  | { ok: true; threads: Array<{ threadId: number; title: string; team: string | null; theme: string }>; tokens: number; ms: number }
  | { ok: false; reason: string };
// POST /api/assistant/undo takes { change: id of an AssistantChange or the undo of a thread }.
export interface AssistantUndoResult {
  undone: boolean;
}

// From the machine a session runs on, after a turn: the commits found there.
export interface WorkMessage {
  v: number;
  id: number;
  type: 'work';
  client: CliName;
  cliSessionId: string;
  commits: WorkCommit[];
  // The asked hashes that are commits, each with the commit it stands for, which is among commits.
  found: Array<{ hash: string; repo: string; sha: string }>;
  // Why there is no checkpoint data, when there is a checkpoint.
  reason?: string;
}

// The dashboard's commits, all the owner's alone. A commit is its repo and sha.

// An AGREE or DISAGREE whose own text, or the message it answers, names the commit; the newest of each sender.
export interface CommitVerdict {
  sender: string;
  verdict: 'agree' | 'disagree';
  threadId: number;
  messageId: number;
  at: number;
  // The message names more than one commit, and counts for each.
  several?: true;
  // It was given to an earlier version of the commit.
  earlier?: true;
}

export interface CommitThread {
  threadId: number;
  label: string;
  // A message of it names the commit; else a session made the commit while it took part.
  named: boolean;
}

export interface CommitInfo extends Pick<WorkCommit, 'repo' | 'sha' | 'title' | 'at' | 'branch' | 'files' | 'filesTotal' | 'checkpoint' | 'fresh' | 'cached' | 'github'> {
  // Handles.
  sessions: string[];
  threads: CommitThread[];
  verdicts: CommitVerdict[];
  // Commits with the same checkpoint and title that this one, the newest, stands for.
  earlier: number;
  // Only in the list of a thread: a message of the thread names it, or an earlier version of it.
  named?: true;
}

// GET /api/commits?thread=ID or ?session=HANDLE or ?hash=HEX, newest first. reason: why there is no checkpoint data.
export interface CommitsResult {
  on: boolean;
  commits: CommitInfo[];
  reason?: string;
}

// What stayed open and what was tried and dropped, as the assistant read the sessions of a commit.
export interface OpenPoints {
  model: string;
  at: number;
  tokens: number;
  open: string[];
  dropped: string[];
}

// GET /api/commit?repo=R&sha=S.
export interface CommitDetail extends CommitInfo {
  // Kept from the last time it was asked.
  points?: OpenPoints;
  // The likely tokens of asking; absent when it cannot be asked, and why says why. An export gets neither.
  cost?: number;
  why?: string;
}

// POST /api/commit/open takes { repo, sha }, from the computer that runs murmur.
export type CommitOpenResult = { ok: true; points: OpenPoints } | { ok: false; reason: string };

// What work.json holds; POST /api/work takes any of these.
export interface WorkSwitches {
  commits: boolean;
  brain: boolean;
  online: boolean;
}

// GET and POST /api/work, as AssistantView. known: commits murmur has, missing when the broker is down or too old.
export type WorkView =
  | { remote: true }
  | (WorkSwitches & { here: boolean; known?: number; reason?: string; old?: true });

// GET /api/entire. words: from this computer as they are, elsewhere how many; null when they cannot be read.
export interface EntireRow { shared: string; name: string; dir: string; place: Place; remote?: string; since: number; own: Own; last?: Upload; lost?: { event: string; at: number; why: string } }
export interface EntireView {
  here: boolean;
  mode: Mode;
  limitMb: number;
  repos: EntireRow[];
  folders: string[];
  // Not picked, but sessions of the last 7 days were started there: the one with the most of them first.
  others: Array<{ name: string; dir: string; own: Own }>;
  words: string[] | number | null;
  // Sessions over the size limit.
  long: Array<{ session: string; mb: number }>;
  // Mode off only: files that could not be put back.
  notBack: string[];
  // entire.json cannot be read.
  damaged?: true;
}
// POST /api/entire/look. records: something records here already. folders.repos: their `shared`.
export interface EntireLook {
  version: string | null;
  recentEnough: boolean;
  records: boolean;
  folders: Array<{ folder: string; names: string[]; repos: string[]; picked: boolean }>;
  // place, remote and whole are what Enter keeps in the terminal; with asIs, "as-is" is the only choice.
  repos: Array<{ shared: string; name: string; dir: string; own: Own; picked: boolean; asIs: boolean; place: Place; remote?: string; whole: boolean }>;
}
// POST /api/entire/plan and POST /api/entire take it. seen: for the second, the lines the first gave.
export interface EntireAnswer { mode: 'compare' | 'record'; folders: string[]; repos: Array<{ shared: string; place?: Place; remote?: string; whole?: boolean }>; words?: string[]; seen?: string[] }
export interface EntireDone { view: EntireView; problems: Array<{ name: string; why: string; lines?: string[] }> }

// POST /api/deeper takes { query }.
export interface DeeperResult {
  lines: string[];
  notes: string[];
}

export interface WorkResult {
  stored: number;
}

export const COMMITS_ACTIONS = ['list', 'one', 'open', 'work', 'reload', 'deeper', 'sessions'] as const;

// The dashboard's own connection only.
export interface CommitsMessage {
  v: number;
  id: number;
  type: 'commits';
  action: (typeof COMMITS_ACTIONS)[number];
  // With list, one of the three, or repo and branch.
  thread?: number;
  session?: string;
  hash?: string;
  branch?: string;
  // With one and open, and list with branch, where the case of its letters does not count.
  repo?: string;
  sha?: string;
  // With deeper.
  query?: string;
  // With sessions: the ids their own CLIs gave them. The answer is { handles }, by id.
  ids?: string[];
}

// What a session leaves for the one that goes on: `murmur handoff` writes one page of it.
export const HANDOFF_DAYS = 2;
export const HANDOFF_DAYS_MAX = 30;
// The most entries of one list in an answer, and of one text in them; the page shows fewer.
export const HANDOFF_ITEMS = 100;
export const HANDOFF_TEXT = 300;
// One closing text or one own message.
export const HANDOFF_SAID = 900;
// The newest notes of a session about its own work.
export const HANDOFF_NOTES = 3000;
// A shorter reply gets the question it answers.
export const HANDOFF_SHORT = 60;
// So many headlines of a session's own messages stand on its page, without its questions.
export const HANDOFF_TOLD = 7;
// And so many of what it was asked to do.
export const HANDOFF_ASKED = 3;
// And so many of the newest messages on the page of a thread or a group.
export const HANDOFF_LAST = 8;

// The longest page of a handoff.
export const HANDOFF_PAGE = 12_000;

// A model's few sentences over a finished page. The dashboard's own connection only; nothing is stored.
export interface HandoffSummaryMessage { v: number; id: number; type: 'handoff_summary'; page: string }
export interface HandoffSummary { about: string; stands: string; next: string; open: string[]; model: string; tokens: number }
export type HandoffSummaryResult = { ok: true; summary: HandoffSummary } | { ok: false; reason: string };

// Of a session, a thread with all its parts, or a group's own threads. None of the three: the caller's own session.
export interface HandoffMessage {
  v: number;
  id: number;
  type: 'handoff';
  session?: string;
  thread?: number;
  group?: string;
  // Back from the last message, for a session the last one it wrote. Without it: HANDOFF_DAYS, and a thread whole.
  days?: number;
  // The computer that asks, as in a register: only there can the session's folder and transcript be read.
  machine?: string;
}

// total counts all of them, also those that are not in items.
export interface HandoffList<T> { total: number; items: T[] }
// text: one line (in own with its line breaks), without what looks like a key. cut: the message says more.
// re: only on a short reply of the owner, the question of the message it answers.
export interface HandoffLine { id: number; threadId: number; from: string; kind: MessageKind | null; at: number; text: string; cut?: true; re?: string }
// on: who has not answered.
export interface HandoffWait extends HandoffLine { on: string[] }

export interface HandoffResult {
  what: 'session' | 'thread' | 'group';
  // The handle, the group, or the thread's name, else its first line.
  name: string;
  threadId?: number;
  madeAt: number;
  since: number;
  until: number;
  // Only of a session. here: its newest run was on the computer that asks. transcripts: of its Claude Code runs on that
  // computer, active since `since`, newest first.
  session?: {
    role: string | null; groups: string[]; client: CliName | null; cwd: string | null; machine: string | null; here: boolean;
    presence: PresenceKind; transcripts: string[];
  };
  // Only of a session: its own newest messages in the period, 10 of them and, past those, what makes HANDOFF_TOLD that are no question.
  own?: HandoffList<HandoffLine>;
  // Only of a session: the newest HANDOFF_ASKED that others, not the owner, sent it as an action, answered or not, with line breaks. The last one is
  // the newest that is no reply when none of them is: it began the work.
  asked?: HandoffList<HandoffLine>;
  // Only of a thread or a group: the newest HANDOFF_LAST, with line breaks, without the owner's and without decisions and pivots.
  last?: HandoffList<HandoffLine>;
  // Newest first. In waits and waitsFor the oldest is always the last one.
  owner: HandoffList<HandoffLine>;
  decisions: HandoffList<HandoffLine>;
  // What waits for the session, else all that waits in these threads.
  waits: HandoffList<HandoffWait>;
  // Only of a session: what it waits for.
  waitsFor?: HandoffList<HandoffWait>;
  // The others who wrote there, most messages first, without the owner.
  people: HandoffList<{ handle: string; role: string | null; presence: PresenceKind; messages: number }>;
  // The one with the newest message first.
  threads: HandoffList<{ threadId: number; title: string; at: number; messages: number }>;
  // References that look like paths, last named first; whether they exist only the asking computer knows.
  files: string[];
}

// One worktree. commits: newest first. files: what is not committed, missing where it was not looked at.
export interface HandoffTree { repo: string; dir: string; branch: string | null; commits: Array<{ sha: string; title: string }>; files?: HandoffList<string> }
// What the computer of the session adds. typed: missing when none of its transcripts can be read there.
export interface HandoffLocal {
  // re: the question before a short one. picked: an answer in a question window.
  typed?: HandoffList<{ at: number; text: string; cut?: true; re?: string; picked?: true }>;
  // Newest first, from the transcripts: the Markdown pages it wrote that are still there, and how its turns ended.
  pages: HandoffList<{ at: number; path: string }>;
  said: HandoffList<{ at: number; text: string; cut?: true }>;
  // What it wrote for itself when its context was shortened last.
  notes?: { at: number; text: string; cut?: true };
  // Those with a commit in the period, newest first.
  trees: HandoffTree[];
  // How many repositories have none, and the names of those git took too long for.
  quiet: number;
  unread: string[];
  files: HandoffList<string>;
}

export type ClientMessage =
  | AuthMessage
  | RegisterMessage
  | SessionMessage
  | DeliveredMessage
  | SendMessage
  | ReplyMessage
  | AckMessage
  | PinMessage
  | FilePutMessage
  | FileGetMessage
  | ReadMessage
  | InboxMessage
  | ThreadMessage
  | ThreadsMessage
  | ThreadUpdateMessage
  | SearchMessage
  | TailMessage
  | CollectMessage
  | WaitMessage
  | GroupsMessage
  | StatusMessage
  | HealthMessage
  | PeerMessage
  | PruneMessage
  | HookMessage
  | NativeRegisterMessage
  | FetchPushMessage
  | UsageMessage
  | MapMessage
  | NtfyMessage
  | WorkMessage
  | AssistantMessage
  | CommitsMessage
  | HandoffMessage
  | HandoffSummaryMessage;

export interface OkReply {
  v: number;
  id: number;
  ok: true;
  result: unknown;
}

export interface ErrReply {
  v: number;
  id: number;
  ok: false;
  error: {
    code: ErrorCode;
    message: string;
  };
}

export type ServerReply = OkReply | ErrReply;

export interface PushEvent {
  v: number;
  type: 'event';
  event: 'push';
  payload: PushPayload;
}

export interface NotificationEvent {
  v: number;
  type: 'event';
  event: 'notification';
  payload: NotificationPayload[];
}

export type ServerEvent = PushEvent | NotificationEvent;

export class MurmurError extends Error {
  readonly code: ErrorCode;
  // With cap_inbox, every recipient whose inbox is full. It stays in the broker: the wire carries code and message.
  full?: string[];

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'MurmurError';
    this.code = code;
  }
}

// Who got a reply sent with to.
export function recipientsOf(result: ReplyResult): string[] {
  if (result.recipients === undefined) {
    throw new MurmurError(
      'internal',
      'm' + String(result.messageId) + ' reached only the asker: the running broker is older than this client and ignored to. ' +
        'Restart the broker, and do not send the same text again.',
    );
  }
  return result.recipients;
}

export function encodeLine(msg: unknown): string {
  return JSON.stringify(msg) + '\n';
}

export class LineReader {
  private buffer = '';

  // Buffers text across calls and returns every complete line that has
  // arrived so far. Lines are stripped of surrounding whitespace and empty
  // lines are dropped.
  feed(chunk: string): string[] {
    this.buffer += chunk;
    const lines: string[] = [];
    let idx = this.buffer.indexOf('\n');
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line.length > 0) {
        lines.push(line);
      }
      idx = this.buffer.indexOf('\n');
    }
    return lines;
  }
}

export function firstLine(body: string): string {
  const nl = body.indexOf('\n');
  const line = (nl === -1 ? body : body.slice(0, nl)).trim();
  if (line.length > FIRST_LINE_MAX) {
    return line.slice(0, FIRST_LINE_MAX);
  }
  return line;
}

// The cut names the call that gives the message whole.
export function truncateForDelivery(body: string, messageId: number): { delivered: string; truncated: boolean } {
  if (body.length <= MAX_BODY_CHARS) {
    return { delivered: body, truncated: false };
  }
  return {
    delivered: body.slice(0, MAX_BODY_CHARS) + '\n[truncated: full body stored, read it with murmur_thread messageId ' + String(messageId) + ']',
    truncated: true,
  };
}

export function newToken(): string {
  return randomBytes(32).toString('hex');
}

// The search key for delivery proof. The trailing space keeps m42 from
// matching m420.
export function deliveryTag(messageId: number): string {
  return '[murmur m' + String(messageId) + ' ';
}

// shell is false for a recipient with murmur tools: Codex's sandbox blocks the
// socket the shell route needs, so it only offers the tools. added is true for
// a session a reply names in to: told to answer, it would answer every one.
export function replyFooter(m: { id: number; threadId: number }, shell = true, added = false): string {
  if (added) {
    return (
      '(you were added to this reply, not asked: act on what it changes for you. Use murmur_reply messageId ' + String(m.id) +
      (shell ? ' (or from a shell: murmur reply ' + String(m.id) + ' <text>)' : '') +
      ' only if it asks you something, or to disagree or report a blocker; plain text never reaches the sender)'
    );
  }
  return (
    '(answer only with murmur_reply messageId ' + String(m.id) +
    (shell ? ', or from a shell: murmur reply ' + String(m.id) + ' <text>' : '') + '; plain text never reaches the sender)'
  );
}

// A CLI may present every message as another agent's, so the text itself says when a person wrote it.
const OWNER_WROTE: Record<OwnerBy, string> = {
  dashboard: 'Your user typed this on the murmur dashboard:',
  command: 'Sent in your user\'s name by a command, which an agent can run too. Before a step that is hard to undo, ask your user in this session:',
};

// Nobody sees what another session asks its user, so only one may ask.
export const ONE_ANSWERS = 'Sent to several of you: if one is enough, only who takes it answers or asks your user, and the others stay silent.';

const CARD_BY: Record<OwnerBy, string> = { dashboard: ', your user', command: ', by command' };

export const BELL = 'murmur: this line is only a bell, ';

// What goes over the socket in place of the owner's words. No delivery tag: the proof watcher would take it for the message.
export function bellText(messageId: number): string {
  return (
    BELL + 'any note about who sent it is about the bell. Your user wrote to you on the murmur dashboard (m' + String(messageId) +
    '), and murmur\'s hook adds their words to this conversation. If they are not there, read them with murmur_thread messageId ' + String(messageId) + '.'
  );
}

// One line for a notify-mode message that rides along on the next prompt
// instead of waking anyone.
export function renderCard(m: MessageSummary): string {
  const files = m.files === undefined ? '' : String(m.files.length) + (m.files.length === 1 ? ' file; ' : ' files; ');
  return (
    '[murmur m' + String(m.id) + ' t' + String(m.threadId) + ' ' + (m.kind === null ? 'FYI' : m.kind.toUpperCase()) +
    ' from ' + m.sender + (m.owner === undefined ? '' : CARD_BY[m.owner]) + '] ' + m.firstLine + '  (' + files + 'full: murmur_thread ' + String(m.threadId) + ' messageId ' + String(m.id) + ')'
  );
}

// What a session sees for one message, on every transport: a tag line with
// ids, sender and recipients, the (possibly truncated) body, references, and
// how to reply. several is true when it went to more than one session.
export function renderDelivery(m: MessageSummary, deliveredBody: string, to: string[], shell = true, added = false, group: string | null = null, several = false, about = ''): string {
  let head = deliveryTag(m.id) + 't' + String(m.threadId) + ' s' + String(m.seq) + ' from ' + m.sender;
  if (m.via !== null) {
    head += ' via ' + m.via;
  }
  if (m.inReplyTo !== null) {
    head += ' re m' + String(m.inReplyTo);
  }
  if (m.kind !== null) {
    head += ' ' + m.kind.toUpperCase();
  }
  if (m.verdict !== null) {
    head += ' ' + m.verdict.toUpperCase();
  }
  head += ' to ' + (m.everyone === true ? 'everyone' : to.join(', ') + (group === null ? '' : ' in @' + group)) + ']' + about;
  const refs = m.references.length > 0 ? '\nrefs: ' + m.references.join(', ') : '';
  const wrote = m.owner === undefined ? '' : '\n' + OWNER_WROTE[m.owner];
  const one = m.owner !== undefined && several ? '\n' + ONE_ANSWERS : '';
  return head + wrote + '\n' + deliveredBody + refs + one + '\n' + replyFooter(m, shell, added);
}

// What the broker says about the phone notifications. Never the server, a topic or the token.
export interface NtfyState {
  on: boolean;
  pausedUntil?: number;
  // group null: the threads without one.
  failures: Array<{ group: string | null; reason: string; until: number }>;
  // Why it is off, when the setup file cannot be used.
  reason?: string;
}

export type NtfyTestResult = { sent: true } | { sent: false; reason: string };
