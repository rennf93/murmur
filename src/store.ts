import { chmodSync, existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import { isLocal } from './models.js';
import type { Provider } from './models.js';
import { CARD_KINDS, WORK_HASHES_MAX } from './protocol.js';
import type { AssistantChange, OpenPoints, ThreadAbout, WorkCommit } from './protocol.js';
import {
  THREAD_WINDOW_DEFAULT, USAGE_PART_MAX, type ServedKind, type ThreadFilter, type UsageListResult, type UsagePart, type UsageReport,
} from './protocol.js';

// SQLite persistence layer for the murmur broker. better-sqlite3 is fully
// synchronous, so every method here is sync. All timestamps are epoch
// milliseconds stored as INTEGER. Booleans are stored as 0/1 because SQLite
// has no boolean type and better-sqlite3 refuses to bind JS booleans.

export interface PeerRow {
  handle: string;
  display: string | null;
  role: string | null;
  isOwner: boolean;
  createdAt: number;
  lastSeenAt: number | null;
  lastHookActivityAt: number | null;
  hookState: string | null;
  // When the owner archived it; it counts only while no live session holds the handle.
  archivedAt: number | null;
}

export interface SessionRow {
  id: number;
  client: string;
  cliSessionId: string | null;
  handle: string;
  hostPid: number;
  hostStart: string;
  // The machine of the host process, or null for the broker's own (and for a
  // row written before machines existed).
  hostMachine: string | null;
  // The host name of that machine when the row was last written, a label.
  hostLabel: string | null;
  // A hash that names that machine across reboots; never shown to a client.
  hostFingerprint: string | null;
  transcriptPath: string | null;
  cwd: string | null;
  // busy, idle or ended; null until a lifecycle event says otherwise.
  state: string | null;
  stateAt: number | null;
  // True once the session was named explicitly; a pinned handle ignores the CLI's title.
  pinned: boolean;
  // The handle a live session took while this one was away; it goes back to it once that name is free.
  displacedFrom: string | null;
  // The names the owner renamed this session away from, space separated; it cannot claim them back.
  renamedFrom: string | null;
  // The message that started the turn, or null.
  start: number | null;
  // The newest message when the turn that runs began; null: none began since this is kept.
  turnFrom: number | null;
  startedAt: number;
  updatedAt: number;
}

export interface DeliveryRow {
  messageId: number;
  recipient: string;
  state: string;
  sentAt: number | null;
  deliveredAt: number | null;
  ackedAt: number | null;
  repliedAt: number | null;
  latencyMs: number | null;
}

export interface StoredFile {
  id: number;
  sha: string;
  name: string;
  type: string;
  size: number;
  by: string;
}

export interface MessageRow {
  id: number;
  threadId: number;
  seq: number;
  sender: string;
  body: string;
  deliveredBody: string;
  truncated: boolean;
  refsJson: string;
  mode: string;
  isReply: boolean;
  inReplyTo: number | null;
  verdict: string | null;
  via: string | null;
  kind: string | null;
  supersedes: number | null;
  // JSON array of the group names the message was sent to, null when none.
  groupsJson: string | null;
  // Set when the owner's @everyone sent it.
  toAll: boolean;
  // 'dashboard' or 'command' on what the owner wrote, else null.
  ownerBy: string | null;
  // The first message of its conversation: its own id when it answers nothing.
  root: number;
  createdAt: number;
}

export interface ThreadMeta extends ThreadAbout {
  name: string | null;
  state: 'open' | 'resolved';
  stateAt: number | null;
  stateBy: string | null;
  archived: boolean;
  // The group the thread belongs to, and the thread of that group it grew out of.
  group: string | null;
  parent: number | null;
}

// Raw row shapes as they come back from SQLite (snake_case, 0/1 booleans).
interface PeerRecord {
  handle: string;
  display: string | null;
  role: string | null;
  is_owner: number;
  created_at: number;
  last_seen_at: number | null;
  last_hook_activity_at: number | null;
  hook_state: string | null;
  archived_at: number | null;
}

interface GroupRecord {
  name: string;
  created_at: number;
  thread_id: number | null;
  starters: 'owner' | null;
  description: string | null;
  note: string | null;
  about_at: number | null;
}

interface HandleRecord {
  handle: string;
}

interface MessageRecord {
  id: number;
  thread_id: number;
  seq: number;
  sender: string;
  body: string;
  delivered_body: string;
  truncated: number;
  refs_json: string;
  mode: string;
  is_reply: number;
  in_reply_to: number | null;
  verdict: string | null;
  via: string | null;
  kind: string | null;
  supersedes: number | null;
  groups_json: string | null;
  to_all: number;
  owner_by: string | null;
  root: number;
  created_at: number;
}

interface ThreadRecord {
  name: string | null;
  state: string | null;
  state_at: number | null;
  state_by: string | null;
  archived_at: number | null;
  group_name: string | null;
  parent: number | null;
  direct: string | null;
  general: number | null;
  purpose: string | null;
  note: string | null;
}

interface DeliveryRecord {
  message_id: number;
  recipient: string;
  state: string;
  sent_at: number | null;
  delivered_at: number | null;
  acked_at: number | null;
  replied_at: number | null;
  latency_ms: number | null;
}

interface NativeTransportRecord {
  owner: string;
  socket_path: string;
  token: string;
}

interface SessionRecord {
  id: number;
  client: string;
  cli_session_id: string | null;
  handle: string;
  host_pid: number;
  host_start: string;
  host_machine: string | null;
  host_label: string | null;
  host_fingerprint: string | null;
  transcript_path: string | null;
  cwd: string | null;
  state: string | null;
  state_at: number | null;
  pinned: number;
  displaced_from: string | null;
  renamed_from: string | null;
  start: number | null;
  turn_from: number | null;
  started_at: number;
  updated_at: number;
}

interface NextSeqRecord {
  next_seq: number;
}

interface CountRecord {
  n: number;
}

interface LatencyRecord {
  latency_ms: number | null;
}

interface AppendMessageArgs {
  threadId: number;
  sender: string;
  body: string;
  deliveredBody: string;
  truncated: boolean;
  refs: string[];
  mode: string;
  isReply: boolean;
  inReplyTo: number | null;
  verdict: string | null;
  via: string | null;
  kind: string | null;
  supersedes: number | null;
  groups?: string[];
  toAll?: boolean;
  ownerBy?: string | null;
  createdAt: number;
}

export interface SearchFilters {
  // Left out: every message that passes the filters, newest first, with no snippet.
  match?: string;
  kinds?: string[];
  sender?: string;
  threadId?: number;
  sinceMs?: number;
  group?: string;
  current: boolean;
  // The opening messages of the threads with all these words in the title.
  titled?: string[];
  // Without the messages that match this.
  notMatch?: string;
}

export interface ThreadFilters {
  // Only these threads.
  ids?: number[];
  group?: string;
  filter?: ThreadFilter;
  participant?: string;
  kinds?: string[];
  text?: string;
  // Lower case in ASCII, at least one.
  words?: string[];
  // Also by title: for the owner alone.
  titles?: true;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS peers (
  handle TEXT PRIMARY KEY,
  display TEXT,
  role TEXT,
  is_owner INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  last_hook_activity_at INTEGER,
  hook_state TEXT
);
CREATE TABLE IF NOT EXISTS groups (
  name TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_members (
  group_name TEXT NOT NULL,
  handle TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (group_name, handle)
);
CREATE TABLE IF NOT EXISTS threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL
);
-- Who is out of a thread, kept under the first part of its chain. removed: by the owner, else it left.
CREATE TABLE IF NOT EXISTS thread_left (
  thread_id INTEGER NOT NULL,
  handle TEXT NOT NULL,
  removed INTEGER NOT NULL,
  PRIMARY KEY (thread_id, handle)
);
-- The owner's copies that are still open, one for each session and conversation (root: 0 where the whole thread is one).
-- fresh: copied in the turn that is running; window: the question window opened it.
CREATE TABLE IF NOT EXISTS open_questions (
  session_id INTEGER NOT NULL,
  thread_id INTEGER NOT NULL,
  root INTEGER NOT NULL DEFAULT 0,
  message_id INTEGER NOT NULL,
  fresh INTEGER NOT NULL,
  window INTEGER NOT NULL,
  PRIMARY KEY (session_id, thread_id, root)
);
-- What of a thread's purpose and note (kept under its first part) a session was shown in an answer to it, or read.
CREATE TABLE IF NOT EXISTS about_seen (
  handle TEXT NOT NULL,
  thread_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (handle, thread_id)
);
-- Which version of a group's description and note a session was told at its start.
CREATE TABLE IF NOT EXISTS group_seen (
  group_name TEXT NOT NULL,
  handle TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (group_name, handle)
);
-- What the owner pinned, under the first part of a chain. message_id 0: the thread itself.
CREATE TABLE IF NOT EXISTS pins (
  thread_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (thread_id, message_id)
);
-- One row for each upload; its content is in files/ under its sha.
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sha TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  by TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS message_files (
  message_id INTEGER NOT NULL,
  file_id INTEGER NOT NULL,
  place INTEGER NOT NULL,
  PRIMARY KEY (message_id, place)
);
CREATE INDEX IF NOT EXISTS idx_message_files_file ON message_files (file_id);
-- The last notification the phone got for a conversation (a thread's first part). topic '': cleared since.
CREATE TABLE IF NOT EXISTS ntfy_sent (
  conversation INTEGER PRIMARY KEY,
  message_id INTEGER NOT NULL,
  topic TEXT NOT NULL,
  at INTEGER NOT NULL
);
-- The last message of a thread a session was told of, or has read; at first the one that brought it in.
CREATE TABLE IF NOT EXISTS told (
  handle TEXT NOT NULL,
  thread_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (handle, thread_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  delivered_body TEXT NOT NULL,
  truncated INTEGER NOT NULL,
  refs_json TEXT NOT NULL,
  mode TEXT NOT NULL,
  is_reply INTEGER NOT NULL,
  in_reply_to INTEGER,
  verdict TEXT,
  via TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (thread_id, seq)
);
CREATE TABLE IF NOT EXISTS deliveries (
  message_id INTEGER NOT NULL,
  recipient TEXT NOT NULL,
  state TEXT NOT NULL,
  sent_at INTEGER,
  delivered_at INTEGER,
  acked_at INTEGER,
  replied_at INTEGER,
  latency_ms INTEGER,
  PRIMARY KEY (message_id, recipient)
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client TEXT NOT NULL,
  cli_session_id TEXT,
  handle TEXT NOT NULL,
  host_pid INTEGER NOT NULL,
  host_start TEXT NOT NULL,
  transcript_path TEXT,
  cwd TEXT,
  state TEXT,
  state_at INTEGER,
  pinned INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (client, cli_session_id)
);
CREATE TABLE IF NOT EXISTS native_transports (
  owner TEXT PRIMARY KEY,
  socket_path TEXT NOT NULL,
  token TEXT NOT NULL,
  registered_at INTEGER NOT NULL
);
-- chars reached the session, own is murmur's own part of it, plain is what the
-- same content costs without murmur.
CREATE TABLE IF NOT EXISTS usage_served (
  day TEXT NOT NULL,
  handle TEXT NOT NULL,
  kind TEXT NOT NULL,
  count INTEGER NOT NULL,
  chars INTEGER NOT NULL,
  own INTEGER NOT NULL,
  plain INTEGER NOT NULL,
  PRIMARY KEY (day, handle, kind)
);
CREATE TABLE IF NOT EXISTS usage_spent (
  record TEXT NOT NULL,
  day TEXT NOT NULL,
  handle TEXT NOT NULL,
  model TEXT,
  fresh INTEGER NOT NULL,
  cached INTEGER NOT NULL,
  intro INTEGER NOT NULL,
  PRIMARY KEY (record, day)
);
-- The tokens in a session's newest answer. A row also says that its CLI's record tells how often it was compacted.
CREATE TABLE IF NOT EXISTS usage_context (
  handle TEXT PRIMARY KEY,
  tokens INTEGER NOT NULL,
  at INTEGER NOT NULL
);
-- What the assistant changed, and what each of its calls cost.
CREATE TABLE IF NOT EXISTS assistant_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  model TEXT NOT NULL,
  title_was TEXT,
  title TEXT,
  group_was TEXT,
  group_now TEXT,
  undone_at INTEGER
);
CREATE TABLE IF NOT EXISTS assistant_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  threads INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  ms INTEGER NOT NULL,
  error TEXT
);
CREATE TABLE IF NOT EXISTS commits (
  repo TEXT NOT NULL,
  sha TEXT NOT NULL,
  title TEXT NOT NULL,
  at INTEGER NOT NULL,
  branch TEXT,
  files_json TEXT NOT NULL,
  files_n INTEGER NOT NULL,
  checkpoint TEXT,
  fresh INTEGER,
  cached INTEGER,
  machine TEXT,
  github INTEGER,
  PRIMARY KEY (repo, sha)
);
CREATE TABLE IF NOT EXISTS commit_sessions (
  repo TEXT NOT NULL,
  sha TEXT NOT NULL,
  cli_session_id TEXT NOT NULL,
  PRIMARY KEY (repo, sha, cli_session_id)
);
-- Every hash-like word of a message; sha once a commit starting with it is known, '' when several different ones do.
CREATE TABLE IF NOT EXISTS commit_refs (
  hash TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  repo TEXT,
  sha TEXT,
  PRIMARY KEY (hash, message_id)
);
CREATE TABLE IF NOT EXISTS commit_open (
  repo TEXT NOT NULL,
  sha TEXT NOT NULL,
  model TEXT NOT NULL,
  at INTEGER NOT NULL,
  text_json TEXT NOT NULL,
  tokens INTEGER NOT NULL,
  PRIMARY KEY (repo, sha)
);
CREATE INDEX IF NOT EXISTS idx_commits_sha ON commits (sha);
CREATE INDEX IF NOT EXISTS idx_commit_refs_message ON commit_refs (message_id, sha);
CREATE INDEX IF NOT EXISTS idx_commit_refs_sha ON commit_refs (sha) WHERE sha != '';
CREATE INDEX IF NOT EXISTS idx_commits_newest ON commits (at DESC, sha);
CREATE INDEX IF NOT EXISTS idx_commits_version ON commits (repo, checkpoint, title);
CREATE INDEX IF NOT EXISTS idx_sessions_cli ON sessions (cli_session_id);
CREATE INDEX IF NOT EXISTS idx_commit_sessions_session ON commit_sessions (cli_session_id);
CREATE INDEX IF NOT EXISTS idx_deliveries_recipient_state ON deliveries (recipient, state);
CREATE INDEX IF NOT EXISTS idx_sessions_handle ON sessions (handle, updated_at, id);
CREATE INDEX IF NOT EXISTS idx_sessions_host ON sessions (host_pid, host_start, updated_at, id);
CREATE INDEX IF NOT EXISTS idx_ntfy_standing ON ntfy_sent (conversation) WHERE topic != '';
`;

// Columns added after 0.2.1. CREATE TABLE IF NOT EXISTS leaves an older
// database as it was, so each one is added when PRAGMA table_info lacks it.
const ADDED_COLUMNS: Array<[table: string, column: string, ddl: string]> = [
  ['messages', 'via', 'TEXT'],
  ['messages', 'kind', 'TEXT'],
  ['messages', 'supersedes', 'INTEGER'],
  ['messages', 'groups_json', 'TEXT'],
  ['messages', 'to_all', 'INTEGER NOT NULL DEFAULT 0'],
  ['messages', 'owner_by', 'TEXT'],
  ['groups', 'thread_id', 'INTEGER'],
  // 'owner': only the owner starts threads in the group. null: everyone.
  ['groups', 'starters', 'TEXT'],
  ['threads', 'name', 'TEXT'],
  ['threads', 'state', 'TEXT'],
  ['threads', 'state_at', 'INTEGER'],
  ['threads', 'state_by', 'TEXT'],
  ['threads', 'archived_at', 'INTEGER'],
  ['sessions', 'pinned', 'INTEGER NOT NULL DEFAULT 0'],
  ['sessions', 'host_machine', 'TEXT'],
  ['sessions', 'host_label', 'TEXT'],
  ['sessions', 'host_fingerprint', 'TEXT'],
  ['sessions', 'displaced_from', 'TEXT'],
  ['sessions', 'renamed_from', 'TEXT'],
  ['peers', 'archived_at', 'INTEGER'],
  // The full thread this one goes on from.
  ['threads', 'continues', 'INTEGER'],
  ['threads', 'group_name', 'TEXT'],
  // The thread the opening message named; it counts only while both are in one group.
  ['threads', 'parent', 'INTEGER'],
  // Only an older version writes it; open_questions takes it over.
  ['sessions', 'ask_id', 'INTEGER'],
  // The message that started the session's turn.
  ['sessions', 'start', 'INTEGER'],
  // The last time the session reported its commits.
  ['sessions', 'worked_at', 'INTEGER'],
  // Rises with each rewrite of a message's words, so the dashboard can ask what changed.
  ['messages', 'changed', 'INTEGER'],
  // The last question a session asked its user that was copied into this thread.
  ['threads', 'ask_id', 'INTEGER'],
  // The assistant's: titled_n is the message count when it last looked, -1 once undone.
  ['threads', 'title', 'TEXT'],
  ['threads', 'theme', 'TEXT'],
  ['threads', 'titled_n', 'INTEGER'],
  // Who named it or set its group through thread-update.
  ['threads', 'named_by', 'TEXT'],
  ['threads', 'filed_by', 'TEXT'],
  // The first message of its conversation.
  ['messages', 'root', 'INTEGER'],
  // Told of a purpose, description or note: with which message (null: by a start or a view), and of the note 0 nothing,
  // 1 its words, 2 that it was taken back.
  ['about_seen', 'message_id', 'INTEGER'],
  ['about_seen', 'note', 'INTEGER NOT NULL DEFAULT 0'],
  ['group_seen', 'message_id', 'INTEGER'],
  ['group_seen', 'note', 'INTEGER NOT NULL DEFAULT 0'],
  // The newest message when the turn began.
  ['sessions', 'turn_from', 'INTEGER'],
  // The message a question to the owner took in.
  ['messages', 'joins', 'INTEGER'],
  // 1: the question was asked under no message, which its parent no longer tells once it took one in.
  ['open_questions', 'loose', 'INTEGER NOT NULL DEFAULT 0'],
  // The session whose one channel with the owner the thread is.
  ['threads', 'direct', 'TEXT'],
  // Opened without a topic.
  ['threads', 'general', 'INTEGER'],
  ['threads', 'purpose', 'TEXT'],
  ['threads', 'note', 'TEXT'],
  // When purpose or note last changed.
  ['threads', 'about_at', 'INTEGER'],
  ['usage_spent', 'compactions', 'INTEGER NOT NULL DEFAULT 0'],
  ['threads', 'handoff', 'TEXT'],
  // What the group is for and the owner's note to its members.
  ['groups', 'description', 'TEXT'],
  ['groups', 'note', 'TEXT'],
  // When either last changed.
  ['groups', 'about_at', 'INTEGER'],
];

// Each rootless reply gets the root of what it answers, down every chain; the rest are their own.
// The + keeps the recursive step off the index on root, which would read every unfilled row once a step.
const FILL_ROOTS_SQL =
  'WITH RECURSIVE r(id, root) AS (' +
  'SELECT m.id, coalesce(p.root, m.id) FROM messages m LEFT JOIN messages p ON p.id = m.in_reply_to WHERE m.root IS NULL AND (p.id IS NULL OR p.root IS NOT NULL) ' +
  'UNION ALL SELECT m.id, r.root FROM r JOIN messages m ON m.in_reply_to = r.id WHERE +m.root IS NULL) ' +
  'UPDATE messages SET root = r.root FROM r WHERE messages.id = r.id';

// In a direct channel or a general thread t, each conversation counts as a thread of its own.
const CONV_SQL = '(t.direct IS NOT NULL OR t.general IS NOT NULL)';

// External-content index over messages, kept whole by triggers: messages are
// inserted, deleted and, for a question asked again, given a new body. 'rebuild'
// backfills a database that predates it.
const FTS_SQL = `
CREATE VIRTUAL TABLE messages_fts USING fts5(body, refs_json, content='messages', content_rowid='id', tokenize='porter unicode61');
CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, body, refs_json) VALUES (new.id, new.body, new.refs_json);
END;
CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body, refs_json) VALUES ('delete', old.id, old.body, old.refs_json);
END;
`;

// A question, action or blocker (m) still unread by a recipient (d) that has
// written nothing in the thread (t), or the one that goes on from it, since. In a
// channel or a general thread only what it wrote in the same conversation counts.
// A resolved or archived thread asks nothing.
const OWED_SQL =
  "m.to_all = 0 AND m.kind IN ('question', 'action', 'blocker') AND d.state IN ('queued','sent','delivered') " +
  'AND NOT EXISTS (SELECT 1 FROM messages a WHERE a.thread_id = m.thread_id AND a.seq > m.seq AND a.sender = d.recipient AND (a.is_reply = 1 OR a.in_reply_to IS NULL) AND (NOT ' + CONV_SQL + ' OR a.root = m.root)) ' +
  'AND NOT EXISTS (SELECT 1 FROM threads c JOIN messages a ON a.thread_id = c.id WHERE c.continues = m.thread_id AND a.id > m.id AND a.sender = d.recipient ' +
  'AND (a.is_reply = 1 OR a.in_reply_to IS NULL) AND (NOT ' + CONV_SQL + ' OR a.root = m.root)) ' +
  'AND m.sender != d.recipient AND t.state IS NULL AND t.archived_at IS NULL';

// Each of the thread ids bound here (as JSON) with every part of its chain before it, itself included.
const UP_SQL =
  'WITH RECURSIVE up(t, id) AS (SELECT value, value FROM json_each(?) UNION SELECT up.t, x.continues FROM up JOIN threads x ON x.id = up.id WHERE x.continues IS NOT NULL) ';

// The same, and nobody waits for an archived session.
const WAITING_SQL = OWED_SQL + ' AND NOT EXISTS (SELECT 1 FROM peers p WHERE p.handle = d.recipient AND p.archived_at IS NOT NULL)';

// What a session sent or was sent, for a handoff. Parameters: the handle twice.
// shortcut: the first half reads every message, there is no index by sender; add one when a handoff gets slow.
const SEEN_SQL =
  'SELECT id, thread_id AS threadId, created_at AS at, 1 AS sent FROM messages WHERE sender = ? ' +
  'UNION ALL SELECT m.id, m.thread_id, m.created_at, 0 FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE d.recipient = ?';

// The first part of the thread bound here.
const FIRST_PART_SQL =
  '(WITH RECURSIVE up(id) AS (VALUES (?) UNION SELECT t.continues FROM threads t JOIN up ON t.id = up.id WHERE t.continues IS NOT NULL) SELECT MIN(id) FROM up)';

// Every part of the conversation a thread belongs to.
const PARTS_SQL = '(WITH RECURSIVE c(id) AS (SELECT ' + FIRST_PART_SQL + ' UNION SELECT t.id FROM threads t JOIN c ON t.continues = c.id) SELECT id FROM c)';

// 7 to 40 of 0-9a-f with a digit and a letter, not part of a longer word, a path or a file name.
const HASH_LIKE = /(?<![0-9a-zA-Z/_.-])(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![0-9a-zA-Z_-])/g;
const HASHES_A_MESSAGE = 100;
// A commit made this long after a session's last message in a thread still belongs to it.
const MADE_AFTER_MS = 60 * 60_000;

export type StoredCommit = Pick<WorkCommit, 'repo' | 'sha' | 'title' | 'at' | 'branch' | 'files' | 'filesTotal' | 'checkpoint' | 'fresh' | 'cached' | 'github'>;

// What tells two commits apart before their details are read.
// named: in the list of a thread, one its messages name.
export type CommitKey = Pick<WorkCommit, 'repo' | 'sha' | 'title' | 'at' | 'checkpoint'> & { named?: true };
export interface Span {
  first: number;
  last: number;
}
// A thread with the parts that go on from it, and from when to when anything was said there.
interface Conversation extends Span {
  parts: number[];
}
// What one list or detail works out once: every conversation by any of its threads, and who took part when.
export interface ThreadMemo {
  conversations?: Map<number, Conversation>;
  spans: Map<string, Span | null>;
}
export const threadMemo = (): ThreadMemo => ({ spans: new Map() });
const KEY_COLUMNS = 'c.repo, c.sha, c.title, c.at, c.checkpoint';

interface CommitRecord {
  repo: string;
  sha: string;
  title: string;
  at: number;
  branch: string | null;
  files_json: string;
  files_n: number;
  checkpoint: string | null;
  fresh: number | null;
  cached: number | null;
  github: number | null;
}

const WAITING_FROM_SQL = 'FROM messages m JOIN deliveries d ON d.message_id = m.id LEFT JOIN threads t ON t.id = m.thread_id';

const THREAD_FILTER_SQL: Record<ThreadFilter, string> = {
  unarchived: 't.archived_at IS NULL',
  open: 't.archived_at IS NULL AND t.state IS NULL',
  resolved: "t.archived_at IS NULL AND t.state = 'resolved'",
  archived: 't.archived_at IS NOT NULL',
  waiting: 'm.thread_id IN (SELECT m.thread_id ' + WAITING_FROM_SQL + ' WHERE ' + WAITING_SQL + ')',
};

// Threads whose title holds every one of the words (lower case) and shows: a name the owner gave hides it.
const TITLED_SQL = (words: number): string =>
  'SELECT id FROM threads WHERE ' + 'instr(lower(title), ?) > 0 AND '.repeat(words) +
  '(name IS NULL OR named_by IS NULL OR named_by NOT IN (SELECT handle FROM peers WHERE is_owner = 1))';

// The same with the threads that go on from them.
const TITLED_CHAIN_SQL = (words: number): string =>
  'WITH RECURSIVE c(id) AS (' + TITLED_SQL(words) + ' UNION SELECT t.id FROM threads t JOIN c ON t.continues = c.id) SELECT id FROM c';

// The threads that belong to a group.
const GROUP_THREADS_SQL = 'SELECT id FROM threads WHERE group_name = ?';

// Another group's thread (a), or one of no group that no member of group g started.
const ELSEWHERE_SQL = (g: string): string =>
  'a.group_name IS NOT ' + g + ' AND (a.group_name IS NOT NULL OR NOT EXISTS (SELECT 1 FROM group_members z WHERE z.group_name = ' + g + ' AND z.handle = a.created_by))';

// Who asked whom: a group g and a thread of others where something was sent to it,
// or to a member of it who is not in the thread's group, no earlier than the group
// and the membership began. One rule for both sides.
const ASKS_SQL =
  'SELECT x.group_name AS g, r.thread_id AS thread_id FROM group_members x JOIN deliveries d ON d.recipient = x.handle ' +
  'JOIN messages r ON r.id = d.message_id JOIN threads a ON a.id = r.thread_id ' +
  'WHERE r.to_all = 0 AND r.created_at >= x.added_at AND ' + ELSEWHERE_SQL('x.group_name') + ' AND NOT EXISTS (SELECT 1 FROM group_members y WHERE y.group_name = a.group_name AND y.handle = d.recipient) ' +
  'UNION SELECT j.value, r.thread_id FROM messages r JOIN json_each(r.groups_json) j JOIN groups n ON n.name = j.value JOIN threads a ON a.id = r.thread_id ' +
  'WHERE r.created_at >= n.created_at AND ' + ELSEWHERE_SQL('j.value');

// The threads of others that asked a group.
const ASKED_THREADS_SQL = 'SELECT thread_id FROM (' + ASKS_SQL + ') WHERE g = ?';

// The same ids as one JSON list, for a caller that worked them out for every group at once.
const LISTED_THREADS_SQL = 'SELECT value FROM json_each(?)';

// A group's threads and those that asked it; takes the group, then what asked takes (the group or the list).
const OWN_OR_ASKED_SQL = (column: string, asked = ASKED_THREADS_SQL): string =>
  '(' + column + ' IN (' + GROUP_THREADS_SQL + ') OR ' + column + ' IN (' + asked + '))';

// A thread's own columns as a view shows them; p is its parent.
const THREAD_META_SQL = 't.name, t.state, t.state_at, t.state_by, t.archived_at, t.group_name, t.direct, t.general, t.purpose, t.note, ' +
  'CASE WHEN p.group_name = t.group_name THEN t.parent END AS parent';

const PARENT_JOIN_SQL = 'LEFT JOIN threads p ON p.id = t.parent';

// The messages a group search covers: the group, what asked takes, the group. In a
// thread that asked the group, only what its members decided is its decision.
const GROUP_MESSAGES_SQL = (asked = ASKED_THREADS_SQL): string =>
  '(m.thread_id IN (' + GROUP_THREADS_SQL + ') OR (m.thread_id IN (' + asked + ') AND ' +
  "(coalesce(m.kind, '') NOT IN ('decision', 'pivot') OR m.sender IN (SELECT handle FROM group_members WHERE group_name = ?))))";

// What a delivery counts as, in versus and in what is behind its numbers. m is the message, d the delivery.
const VERSUS_TOOLS = '(m.sender IN other OR d.recipient IN other)';
const VERSUS_QUIET = "(m.mode <> 'push' AND (m.kind IN ('fyi', 'status') OR (m.in_reply_to IS NULL AND coalesce(m.kind, '') <> 'question')))";
const VERSUS_WAIT = "CASE WHEN m.mode = 'push' THEN d.sent_at - m.created_at END";
// other: the sessions that are not Claude Code; a session runs the client of its newest row. Parameters: fromMs.
const VERSUS_WITH =
  "WITH other AS MATERIALIZED (SELECT handle FROM sessions WHERE id IN (SELECT MAX(id) FROM sessions GROUP BY handle) AND client <> 'claude'), " +
  'm AS MATERIALIZED (SELECT id, sender, mode, kind, created_at, in_reply_to, is_reply FROM messages WHERE created_at >= ?), ' +
  'q AS MATERIALIZED (SELECT DISTINCT asked.id FROM m JOIN messages asked ON asked.id = m.in_reply_to AND asked.sender <> m.sender AND m.is_reply = 1) ';
// Parameters: toMs, then the members as JSON or null, three times.
const VERSUS_FROM =
  'FROM m CROSS JOIN deliveries d ON d.message_id = m.id WHERE m.created_at < ? ' +
  'AND m.sender NOT IN (SELECT handle FROM peers WHERE is_owner = 1) AND d.recipient NOT IN (SELECT handle FROM peers WHERE is_owner = 1) ' +
  'AND (? IS NULL OR m.sender IN (SELECT value FROM json_each(?)) OR d.recipient IN (SELECT value FROM json_each(?)))';
// What the number of each message is, which messages count and which come first.
const VERSUS_PARTS = {
  tools: { n: 'SUM(' + VERSUS_TOOLS + ')', counts: 'n > 0', order: '' },
  copies: { n: 'COUNT(*)', counts: 'n > 1', order: 'n DESC, ' },
  quiet: { n: 'SUM(' + VERSUS_QUIET + ')', counts: 'n > 0', order: '' },
  waited: { n: 'MAX(' + VERSUS_WAIT + ')', counts: 'n > 60000', order: 'n DESC, ' },
  asked: { n: "MAX(CASE WHEN m.kind = 'question' THEN m.id IN q END)", counts: 'n IS NOT NULL', order: 'n, ' },
};
export type VersusPart = keyof typeof VERSUS_PARTS;
export type ReadPart = Exclude<UsagePart, VersusPart>;
// Every message with what reading it takes three ways, and the deliveries that count. Parameters: sinceMs, members twice.
const SIZES_WITH =
  'WITH sizes AS (SELECT id, created_at, thread_id, n AS once, ' +
  `SUM(n) OVER (t ROWS ${String(THREAD_WINDOW_DEFAULT - 1)} PRECEDING) AS last50, ` +
  'SUM(n) OVER (t ROWS UNBOUNDED PRECEDING) AS whole ' +
  'FROM (SELECT id, created_at, thread_id, seq, LENGTH(body) AS n FROM messages) WINDOW t AS (PARTITION BY thread_id ORDER BY seq)) ';
const READ_FROM =
  'FROM deliveries JOIN sizes ON sizes.id = deliveries.message_id WHERE sizes.created_at >= ? ' +
  "AND deliveries.state NOT IN ('queued', 'sent') AND recipient NOT IN (SELECT handle FROM peers WHERE is_owner = 1) " +
  'AND (? IS NULL OR recipient IN (SELECT value FROM json_each(?)))';
// A message nothing has replaced.
const CURRENT_SQL = 'NOT EXISTS (SELECT 1 FROM messages s WHERE s.supersedes = m.id)';

// How far a delivery has come, the least first.
const DELIVERY_RANK_SQL = (column: string): string =>
  'CASE ' + column + " WHEN 'queued' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'acknowledged' THEN 3 ELSE 4 END";

// The messages of some threads in a period, newest first, without their words. Parameters: the thread ids as JSON, from, to.
const PERIOD_SQL =
  'SELECT m.id, m.thread_id AS threadId, m.sender, m.kind, m.created_at AS at, m.is_reply AS reply, m.refs_json AS refs, ' + CURRENT_SQL + ' AS current ' +
  'FROM messages m WHERE m.thread_id IN (SELECT value FROM json_each(?)) AND m.created_at BETWEEN ? AND ? ORDER BY m.created_at DESC, m.id DESC';

// Whose waits: what waits for a session, what it waits for, or all in some threads (their ids as JSON).
const WAITS_OF = {
  recipient: 'd.recipient = ?',
  sender: 'm.sender = ?',
  threads: 'm.thread_id IN (SELECT value FROM json_each(?))',
};

export interface SeenRow { id: number; threadId: number; at: number; sent: 0 | 1 }
export interface PeriodRow { id: number; threadId: number; sender: string; kind: string | null; at: number; reply: 0 | 1; refs: string; current: number }

// Delivery states that still count as unread for inbox purposes.
const UNREAD_STATES_SQL = "('queued','sent','delivered')";

function toPeerRow(r: PeerRecord): PeerRow {
  return {
    handle: r.handle,
    display: r.display,
    role: r.role,
    isOwner: r.is_owner === 1,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
    lastHookActivityAt: r.last_hook_activity_at,
    hookState: r.hook_state,
    archivedAt: r.archived_at,
  };
}

function toSessionRow(r: SessionRecord): SessionRow {
  return {
    id: r.id,
    client: r.client,
    cliSessionId: r.cli_session_id,
    handle: r.handle,
    hostPid: r.host_pid,
    hostStart: r.host_start,
    hostMachine: r.host_machine,
    hostLabel: r.host_label,
    hostFingerprint: r.host_fingerprint,
    transcriptPath: r.transcript_path,
    cwd: r.cwd,
    state: r.state,
    stateAt: r.state_at,
    pinned: r.pinned === 1,
    displacedFrom: r.displaced_from,
    renamedFrom: r.renamed_from,
    start: r.start,
    turnFrom: r.turn_from,
    startedAt: r.started_at,
    updatedAt: r.updated_at,
  };
}

function toMessageRow(r: MessageRecord): MessageRow {
  return {
    id: r.id,
    threadId: r.thread_id,
    seq: r.seq,
    sender: r.sender,
    body: r.body,
    deliveredBody: r.delivered_body,
    truncated: r.truncated === 1,
    refsJson: r.refs_json,
    mode: r.mode,
    isReply: r.is_reply === 1,
    inReplyTo: r.in_reply_to,
    verdict: r.verdict,
    via: r.via,
    kind: r.kind,
    supersedes: r.supersedes,
    groupsJson: r.groups_json,
    toAll: r.to_all === 1,
    ownerBy: r.owner_by,
    root: r.root,
    createdAt: r.created_at,
  };
}

// Who had a pushed message of a thread since its purpose or note changed, under the first part of the chain.
const FILL_ABOUT_SEEN_SQL =
  'WITH RECURSIVE part(id, first) AS (SELECT id, id FROM threads WHERE continues IS NULL UNION ALL SELECT t.id, p.first FROM threads t JOIN part p ON t.continues = p.id) ' +
  'INSERT INTO about_seen (handle, thread_id, at) SELECT d.recipient, p.first, MAX(t.about_at) FROM part p JOIN threads t ON t.id = p.id ' +
  "JOIN messages m ON m.thread_id = t.id JOIN deliveries d ON d.message_id = m.id WHERE m.mode = 'push' AND m.created_at >= t.about_at AND d.state != 'queued' " +
  'GROUP BY d.recipient, p.first ON CONFLICT (handle, thread_id) DO UPDATE SET at = MAX(at, excluded.at); ' +
  'UPDATE about_seen SET note = 1 WHERE EXISTS (SELECT 1 FROM threads t WHERE t.id = about_seen.thread_id AND t.note IS NOT NULL)';

// A note taken back is kept as '', so that who was told it can be told so. null: there never was one.
const NEXT_NOTE_SQL = "CASE WHEN @value IS NULL AND note IS NOT NULL THEN '' ELSE @value END";

// What a session was told of a purpose, description or note.
export interface Told {
  at: number;
  message: number | null;
  note: number;
}
export type ToldNote = 0 | 1 | 2;

// The word index stores stems, so a half-typed word misses it ("deploym" finds no "deployment").
// shortcut: reads every message (25 ms for 7,500), add a trigram index when that gets slow.
const CONTAINS_SQL = (words: string[]): string =>
  words.map(() => "instr(lower(w.body || ' ' || COALESCE((SELECT group_concat(value, ' ') FROM json_each(w.refs_json)), '')), ?) > 0").join(' AND ');

// Each only when set.
function about(r: ThreadRecord): ThreadAbout {
  return {
    ...(r.direct === null ? {} : { direct: r.direct }),
    ...(r.general === null ? {} : { general: true as const }),
    ...(r.purpose === null ? {} : { purpose: r.purpose }),
    ...(r.note ? { note: r.note } : {}),
  };
}

function toThreadMeta(r: ThreadRecord): ThreadMeta {
  return {
    name: r.name,
    state: r.state === 'resolved' ? 'resolved' : 'open',
    stateAt: r.state_at,
    stateBy: r.state_by,
    archived: r.archived_at !== null,
    group: r.group_name,
    parent: r.parent,
    ...about(r),
  };
}

function toDeliveryRow(r: DeliveryRecord): DeliveryRow {
  return {
    messageId: r.message_id,
    recipient: r.recipient,
    state: r.state,
    sentAt: r.sent_at,
    deliveredAt: r.delivered_at,
    ackedAt: r.acked_at,
    repliedAt: r.replied_at,
    latencyMs: r.latency_ms,
  };
}

function placeholders(n: number): string {
  // Array.from with length 0 yields an empty list and join yields '', so the
  // empty case needs no separate branch.
  return Array.from({ length: n }, () => '?').join(', ');
}

export interface ConversationPart {
  id: number;
  name: string | null;
  ownName: boolean;
  group: string | null;
  filedBy: string | null;
  archived: boolean;
  title: string | null;
  titledN: number | null;
}

export interface Waiting {
  // Only in a channel or a general thread.
  root?: number;
  conversation: number;
  threadId: number;
  id: number;
  sender: string;
  group: string | null;
  body: string;
  createdAt: number;
}

export interface Sent {
  conversation: number;
  messageId: number;
  topic: string;
  at: number;
}

// The one group whose members are exactly these recipients (two or more), the
// sender counted when it is a member: naming a group's members is talking to it.
export function groupOfMembers(groups: Array<{ name: string; members: string[] }>, recipients: string[], sender: string, least = 2): string | null {
  if (recipients.length < least) {
    return null;
  }
  const hits = groups.filter((g) => {
    const all = new Set(recipients);
    if (g.members.includes(sender)) {
      all.add(sender);
    }
    return all.size === g.members.length && g.members.every((m) => all.has(m));
  });
  return hits.length === 1 ? (hits[0] as { name: string }).name : null;
}

// The group a new thread belongs to: the starter's one group; of several, the
// one it sends to. A starter in none, and the owner, give it the group it sends
// to. A group where only the owner starts threads is not one of the starter's.
export function groupForStarter(groups: Array<{ name: string; members: string[]; starters?: 'owner' | null }>, isOwner: boolean, starter: string, sentTo: string[]): string | null {
  const mine = isOwner ? [] : groups.filter((g) => g.members.includes(starter) && g.starters !== 'owner').map((g) => g.name);
  if (mine.length === 1) {
    return mine[0] as string;
  }
  const named = mine.length === 0 ? sentTo : sentTo.filter((name) => mine.includes(name));
  return named.length === 1 ? (named[0] as string) : null;
}

// A thread stands under the first thread of its group that its opening message
// names (m1234), in the body and then in the references.
function linkParent(db: Database.Database, threadId: number, body: string, refs: string[]): void {
  const named = db.prepare(
    'SELECT m.thread_id AS n FROM messages m JOIN threads o ON o.id = m.thread_id JOIN threads t ON t.id = ? ' +
    'WHERE m.id = ? AND o.group_name = t.group_name AND o.id != t.id',
  );
  for (const [, id] of [body, ...refs].join(' ').matchAll(/\bm(\d+)\b/g)) {
    const found = named.get(threadId, Number(id)) as { n: number } | undefined;
    if (found !== undefined) {
      db.prepare('UPDATE threads SET parent = ? WHERE id = ?').run(found.n, threadId);
      return;
    }
  }
}

// Threads from before threads had groups. A group's conversation is its own, a
// thread that goes on from another takes over its group, and every other one
// goes by who started it, among the groups that existed then.
function backfillThreadGroups(db: Database.Database): void {
  const groups = (db.prepare('SELECT name, created_at, thread_id FROM groups').all() as GroupRecord[]).map((g) => ({
    ...g,
    members: (db.prepare('SELECT handle FROM group_members WHERE group_name = ?').all(g.name) as HandleRecord[]).map((m) => m.handle),
  }));
  const owners = new Set((db.prepare('SELECT handle FROM peers WHERE is_owner = 1').all() as HandleRecord[]).map((p) => p.handle));
  const threads = db.prepare(
    'SELECT t.id, t.created_at, t.created_by, t.continues, m.body, m.refs_json, m.groups_json ' +
    'FROM threads t JOIN messages m ON m.thread_id = t.id AND m.seq = 0 ORDER BY t.id',
  ).all() as Array<{ id: number; created_at: number; created_by: string; continues: number | null; body: string; refs_json: string; groups_json: string | null }>;
  const set = db.prepare('UPDATE threads SET group_name = ? WHERE id = ?');
  for (const t of threads) {
    const existed = groups.filter((g) => g.created_at <= t.created_at);
    const own = groups.find((g) => g.thread_id === t.id)?.name;
    if (own !== undefined) {
      set.run(own, t.id);
    } else if (t.continues !== null) {
      db.prepare('UPDATE threads SET group_name = (SELECT group_name FROM threads WHERE id = ?) WHERE id = ?').run(t.continues, t.id);
    } else {
      const sentTo = t.groups_json === null ? [] : (JSON.parse(t.groups_json) as string[]).filter((name) => existed.some((g) => g.name === name));
      set.run(groupForStarter(existed, owners.has(t.created_by), t.created_by, sentTo), t.id);
      linkParent(db, t.id, t.body, JSON.parse(t.refs_json) as string[]);
    }
  }
}

// Messages from before sends recorded their group: one a group's members got,
// sent after the group existed, counts as sent to it, and the group's
// conversation is the earliest such thread.
function backfillGroups(db: Database.Database): void {
  const groups = (db.prepare('SELECT name, created_at, thread_id FROM groups').all() as GroupRecord[]).map((g) => ({
    ...g,
    members: (db.prepare('SELECT handle FROM group_members WHERE group_name = ?').all(g.name) as HandleRecord[]).map((m) => m.handle),
  }));
  const rows = db.prepare('SELECT id, thread_id, sender, created_at FROM messages WHERE is_reply = 0 AND groups_json IS NULL ORDER BY id').all() as Array<{
    id: number; thread_id: number; sender: string; created_at: number;
  }>;
  const recipientsOf = db.prepare('SELECT recipient FROM deliveries WHERE message_id = ?');
  const tag = db.prepare('UPDATE messages SET groups_json = ? WHERE id = ?');
  const first = new Map<string, number>();
  for (const row of rows) {
    const recipients = (recipientsOf.all(row.id) as Array<{ recipient: string }>).map((r) => r.recipient);
    const name = groupOfMembers(groups.filter((g) => g.created_at <= row.created_at), recipients, row.sender);
    if (name !== null) {
      tag.run(JSON.stringify([name]), row.id);
      if (!first.has(name)) {
        first.set(name, row.thread_id);
      }
    }
  }
  for (const g of groups) {
    const thread = first.get(g.name);
    if (g.thread_id === null && thread !== undefined) {
      db.prepare('UPDATE groups SET thread_id = ? WHERE name = ?').run(thread, g.name);
    }
  }
}

export class Store {
  private readonly db: Database.Database;
  // Set while the switch for commits is on: the hash-like words of a new message are kept.
  namesCommits = false;
  // Serialized once in the constructor: appendMessage runs inside a
  // transaction that computes the per-thread seq.
  private readonly appendMessageTx: (arg: AppendMessageArgs) => { id: number; seq: number };
  private readonly addDeliveriesTx: (messageId: number, recipients: string[]) => void;
  // Prepared once per SQL text. Preparing costs about as much as running a
  // point query, and a send runs dozens of them.
  private readonly statements = new Map<string, Database.Statement>();

  private constructor(db: Database.Database) {
    this.db = db;
    this.appendMessageTx = db.transaction((arg: AppendMessageArgs) => this.appendMessageInner(arg));
    this.addDeliveriesTx = db.transaction((messageId: number, recipients: string[]) => {
      const insert = this.stmt(
        `INSERT INTO deliveries (message_id, recipient, state, sent_at, delivered_at, acked_at, replied_at, latency_ms)
         VALUES (?, ?, 'queued', NULL, NULL, NULL, NULL, NULL)`,
      );
      for (const recipient of recipients) {
        insert.run(messageId, recipient);
        this.markFirst(recipient, messageId);
      }
    });
  }

  private stmt(sql: string): Database.Statement {
    let statement = this.statements.get(sql);
    if (statement === undefined) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  static open(dbPath: string): Store {
    const db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.exec(SCHEMA_SQL);
    // Immediate: take the write lock before the check, so a second process
    // opening the same old database waits instead of hitting a duplicate column.
    db.transaction(() => {
      for (const [table, column, ddl] of ADDED_COLUMNS) {
        const columns = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string }>;
        if (!columns.some((c) => c.name === column)) {
          db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + ddl);
        }
      }
      // Here, after the column exists: without it, leaving out replaced decisions reads every message once per decision.
      // Every open: an older version may have written in between.
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_root ON messages (root, thread_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_rootless ON messages (id) WHERE root IS NULL');
      db.exec(FILL_ROOTS_SQL);
      db.exec('CREATE INDEX IF NOT EXISTS idx_threads_direct ON threads (direct) WHERE direct IS NOT NULL');
      db.exec('CREATE INDEX IF NOT EXISTS idx_threads_general ON threads (group_name) WHERE general IS NOT NULL');
      // The key of an older one has no conversation in it.
      if (!(db.prepare('PRAGMA table_info(open_questions)').all() as Array<{ name: string }>).some((c) => c.name === 'root')) {
        db.exec('ALTER TABLE open_questions RENAME TO open_questions_old');
        db.exec(
          'CREATE TABLE open_questions (session_id INTEGER NOT NULL, thread_id INTEGER NOT NULL, root INTEGER NOT NULL DEFAULT 0, ' +
          'message_id INTEGER NOT NULL, fresh INTEGER NOT NULL, window INTEGER NOT NULL, loose INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (session_id, thread_id, root))',
        );
        db.exec('INSERT INTO open_questions (session_id, thread_id, message_id, fresh, window) SELECT session_id, thread_id, message_id, fresh, window FROM open_questions_old');
        db.exec('DROP TABLE open_questions_old');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_usage_spent_handle ON usage_spent (handle)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_supersedes ON messages (supersedes) WHERE supersedes IS NOT NULL');
      const hasFts = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'messages_fts'").get() !== undefined;
      if (!hasFts) {
        db.exec(FTS_SQL);
        db.exec("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')");
      }
      // Apart from the table: a database that has the index lacks this one.
      db.exec(
        'CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF body ON messages BEGIN ' +
        "INSERT INTO messages_fts(messages_fts, rowid, body, refs_json) VALUES ('delete', old.id, old.body, old.refs_json); " +
        'INSERT INTO messages_fts(rowid, body, refs_json) VALUES (new.id, new.body, new.refs_json); END',
      );
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_replies ON messages (created_at) WHERE in_reply_to IS NOT NULL');
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_changed ON messages (changed) WHERE changed IS NOT NULL');
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_answers ON messages (in_reply_to) WHERE in_reply_to IS NOT NULL');
      if ((db.pragma('user_version', { simple: true }) as number) < 1) {
        backfillGroups(db);
        db.pragma('user_version = 1');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_threads_group ON threads (group_name)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_threads_continues ON threads (continues) WHERE continues IS NOT NULL');
      db.exec('CREATE INDEX IF NOT EXISTS idx_messages_kind ON messages (kind, thread_id) WHERE kind IS NOT NULL');
      if ((db.pragma('user_version', { simple: true }) as number) < 2) {
        backfillThreadGroups(db);
        db.pragma('user_version = 2');
      }
      // Every question of a session used to share one name; without it a thread shows its first question.
      if ((db.pragma('user_version', { simple: true }) as number) < 3) {
        db.exec(
          "UPDATE threads SET name = NULL WHERE substr(name, 1, 15) = 'Questions from ' AND length(name) > 15 AND instr(substr(name, 16), ' ') = 0 " +
          "AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id AND m.seq = 0 AND m.kind = 'question' " +
          'AND m.sender NOT IN (SELECT handle FROM peers WHERE is_owner = 1) ' +
          'AND (SELECT COUNT(*) FROM deliveries d WHERE d.message_id = m.id) = 1 ' +
          'AND EXISTS (SELECT 1 FROM deliveries d JOIN peers p ON p.handle = d.recipient WHERE d.message_id = m.id AND p.is_owner = 1))',
        );
        db.pragma('user_version = 3');
      }
      // An older version keeps the one open question of a session in its row. Each time, for it may run in between.
      db.exec(
        'INSERT OR REPLACE INTO open_questions (session_id, thread_id, message_id, fresh, window, loose) ' +
        'SELECT s.id, m.thread_id, m.id, 0, 0, m.in_reply_to IS NULL FROM sessions s JOIN messages m ON m.id = s.ask_id; ' +
        'UPDATE sessions SET ask_id = NULL WHERE ask_id IS NOT NULL',
      );
      if ((db.pragma('user_version', { simple: true }) as number) < 4) {
        // What is stored counts as seen: nobody hears of old replies.
        db.exec(
          'INSERT OR IGNORE INTO told (handle, thread_id, seq) SELECT p.handle, p.thread_id, (SELECT MAX(seq) FROM messages m WHERE m.thread_id = p.thread_id) ' +
          'FROM (SELECT sender AS handle, thread_id FROM messages UNION SELECT d.recipient, m.thread_id FROM deliveries d JOIN messages m ON m.id = d.message_id) p ' +
          'WHERE p.handle NOT IN (SELECT handle FROM peers WHERE is_owner = 1)',
        );
        db.pragma('user_version = 4');
      }
      // Nobody recorded who named a thread: one the owner takes part in counts as named by them.
      if ((db.pragma('user_version', { simple: true }) as number) < 5) {
        db.exec(
          'UPDATE threads SET named_by = (SELECT handle FROM peers WHERE is_owner = 1) WHERE name IS NOT NULL AND EXISTS (' +
          'SELECT 1 FROM messages m WHERE m.thread_id = threads.id AND (m.sender IN (SELECT handle FROM peers WHERE is_owner = 1) ' +
          'OR (m.to_all = 0 AND EXISTS (SELECT 1 FROM deliveries d JOIN peers p ON p.handle = d.recipient WHERE d.message_id = m.id AND p.is_owner = 1))))',
        );
        db.pragma('user_version = 5');
      }
      // Step 6 is the roots, the channels and the purposes above; 7 the pins, what groups are for and the files.
      if ((db.pragma('user_version', { simple: true }) as number) < 7) {
        // Told used to be read from the deliveries too: recorded once, so nobody is told twice.
        db.exec(FILL_ABOUT_SEEN_SQL);
        db.exec('UPDATE open_questions SET loose = 1 WHERE EXISTS (SELECT 1 FROM messages WHERE id = message_id AND in_reply_to IS NULL)');
        db.pragma('user_version = 7');
      }
      // Replies an older version left at delivered count as read. Idempotent.
      db.exec(
        "UPDATE deliveries SET state = 'acknowledged', acked_at = COALESCE(acked_at, delivered_at) " +
        "WHERE state = 'delivered' AND message_id IN (SELECT id FROM messages WHERE is_reply = 1)",
      );
    }).immediate();
    // The database holds every message and each session's native messaging
    // token: owner-only, like the token file.
    for (const file of [dbPath, dbPath + '-wal', dbPath + '-shm']) {
      if (existsSync(file)) {
        chmodSync(file, 0o600);
      }
    }
    return new Store(db);
  }

  close(): void {
    this.db.close();
  }

  // Inserts the peer or refreshes last_seen_at on the existing row; a null
  // display or role keeps the stored one. is_owner can only flip false to
  // true, never back.
  upsertPeer(handle: string, display: string | null, role: string | null, isOwner: boolean, now: number): void {
    this.stmt(
      `INSERT INTO peers (handle, display, role, is_owner, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(handle) DO UPDATE SET
         display = COALESCE(excluded.display, peers.display),
         role = COALESCE(excluded.role, peers.role),
         last_seen_at = excluded.last_seen_at,
         is_owner = MAX(peers.is_owner, excluded.is_owner)`,
    ).run(handle, display, role, isOwner ? 1 : 0, now, now);
  }

  // upsertPeer keeps the old value on null, so dropping a display name is its own write.
  clearDisplay(handle: string): void {
    this.stmt('UPDATE peers SET display = NULL WHERE handle = ?').run(handle);
  }

  // A group of this name has messages, whether or not it still exists.
  groupInHistory(name: string): boolean {
    return this.stmt('SELECT 1 FROM messages WHERE instr(groups_json, ?) > 0 LIMIT 1').get(JSON.stringify(name)) !== undefined;
  }

  // A handle is a name for one identity, so a rename moves every reference
  // with it (peer row, sessions, native transport, group membership,
  // deliveries, sent messages, created threads, usage counts), atomically. Throws a plain
  // Error when a peer already occupies the target handle.
  renamePeer(oldHandle: string, newHandle: string): void {
    if (oldHandle !== newHandle) {
      const dup = this.stmt('SELECT handle FROM peers WHERE handle = ?').get(newHandle);
      if (dup !== undefined) {
        throw new Error('peer handle already exists: ' + newHandle);
      }
    }
    const move = this.db.transaction(() => {
      this.stmt('UPDATE peers SET handle = ? WHERE handle = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE native_transports SET owner = ? WHERE owner = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE sessions SET handle = ? WHERE handle = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE group_members SET handle = ? WHERE handle = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE thread_left SET handle = ? WHERE handle = ?').run(newHandle, oldHandle);
      // Replaced: a pruned peer of that name may have left marks behind.
      this.stmt('UPDATE OR REPLACE told SET handle = ? WHERE handle = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE OR REPLACE about_seen SET handle = ? WHERE handle = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE OR REPLACE group_seen SET handle = ? WHERE handle = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE files SET by = ? WHERE by = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE threads SET direct = ? WHERE direct = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE deliveries SET recipient = ? WHERE recipient = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE messages SET sender = ? WHERE sender = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE messages SET via = ? WHERE via = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE threads SET created_by = ? WHERE created_by = ?').run(newHandle, oldHandle);
      this.stmt('UPDATE threads SET state_by = ? WHERE state_by = ?').run(newHandle, oldHandle);
      this.moveNamers(oldHandle, newHandle);
      this.moveUsage(oldHandle, newHandle);
    });
    move();
  }

  // Folds one identity into another that already exists: everything addressed
  // to, sent by or held by `from` becomes `into`'s, and `from` is deleted. Where
  // both hold a membership, `into`'s row is kept (from the earlier start), and of a delivery the one that
  // came further. What one sent to the other is no longer anyone's to answer.
  mergePeer(from: string, into: string): void {
    const merge = this.db.transaction(() => {
      this.stmt('DELETE FROM native_transports WHERE owner = ? AND EXISTS (SELECT 1 FROM native_transports WHERE owner = ?)').run(into, from);
      this.stmt('UPDATE native_transports SET owner = ? WHERE owner = ?').run(into, from);
      this.stmt('UPDATE sessions SET handle = ? WHERE handle = ?').run(into, from);
      this.stmt(
        'UPDATE group_members SET added_at = MIN(added_at, coalesce((SELECT f.added_at FROM group_members f ' +
        'WHERE f.group_name = group_members.group_name AND f.handle = ?), added_at)) WHERE handle = ?',
      ).run(from, into);
      this.stmt('UPDATE OR IGNORE group_members SET handle = ? WHERE handle = ?').run(into, from);
      this.stmt('DELETE FROM group_members WHERE handle = ?').run(from);
      this.stmt('UPDATE OR IGNORE thread_left SET handle = ? WHERE handle = ?').run(into, from);
      this.stmt('DELETE FROM thread_left WHERE handle = ?').run(from);
      this.stmt(
        'INSERT INTO told (handle, thread_id, seq) SELECT ?, thread_id, seq FROM told WHERE handle = ? ' +
        'ON CONFLICT (handle, thread_id) DO UPDATE SET seq = MAX(seq, excluded.seq)',
      ).run(into, from);
      this.stmt('DELETE FROM told WHERE handle = ?').run(from);
      this.stmt(
        'INSERT INTO about_seen (handle, thread_id, at, message_id, note) SELECT ?, thread_id, at, message_id, note FROM about_seen WHERE handle = ? ' +
        'ON CONFLICT (handle, thread_id) DO UPDATE SET at = MAX(at, excluded.at), note = MAX(note, excluded.note)',
      ).run(into, from);
      this.stmt('DELETE FROM about_seen WHERE handle = ?').run(from);
      this.stmt(
        'INSERT INTO group_seen (group_name, handle, at, message_id, note) SELECT group_name, ?, at, message_id, note FROM group_seen WHERE handle = ? ' +
        'ON CONFLICT (group_name, handle) DO UPDATE SET at = MAX(at, excluded.at), note = MAX(note, excluded.note)',
      ).run(into, from);
      this.stmt('DELETE FROM group_seen WHERE handle = ?').run(from);
      this.stmt('UPDATE files SET by = ? WHERE by = ?').run(into, from);
      // Of two channels the target's stays. The other keeps counting by conversation, so nothing in it is answered by the change.
      this.stmt('UPDATE threads SET general = 1, direct = NULL WHERE direct = ? AND EXISTS (SELECT 1 FROM threads WHERE direct = ?)').run(from, into);
      this.stmt('UPDATE threads SET direct = ? WHERE direct = ?').run(into, from);
      this.stmt(
        'DELETE FROM deliveries WHERE (recipient = ? AND message_id IN (SELECT id FROM messages WHERE sender = ?)) ' +
        'OR (recipient = ? AND message_id IN (SELECT id FROM messages WHERE sender = ?))',
      ).run(from, into, into, from);
      this.stmt(
        'DELETE FROM deliveries WHERE recipient = ? AND EXISTS (SELECT 1 FROM deliveries f WHERE f.message_id = deliveries.message_id ' +
        'AND f.recipient = ? AND ' + DELIVERY_RANK_SQL('f.state') + ' > ' + DELIVERY_RANK_SQL('deliveries.state') + ')',
      ).run(into, from);
      this.stmt('UPDATE OR IGNORE deliveries SET recipient = ? WHERE recipient = ?').run(into, from);
      this.stmt('DELETE FROM deliveries WHERE recipient = ?').run(from);
      this.stmt('UPDATE messages SET sender = ? WHERE sender = ?').run(into, from);
      this.stmt('UPDATE messages SET via = ? WHERE via = ?').run(into, from);
      this.stmt('UPDATE threads SET created_by = ? WHERE created_by = ?').run(into, from);
      this.stmt('UPDATE threads SET state_by = ? WHERE state_by = ?').run(into, from);
      this.moveNamers(from, into);
      this.stmt("UPDATE peers SET role = (SELECT role FROM peers WHERE handle = ?) WHERE handle = ? AND coalesce(role, '') = ''").run(from, into);
      this.stmt('DELETE FROM peers WHERE handle = ?').run(from);
      this.moveUsage(from, into);
    });
    merge();
  }

  private moveNamers(from: string, to: string): void {
    this.stmt('UPDATE threads SET named_by = ? WHERE named_by = ?').run(to, from);
    this.stmt('UPDATE threads SET filed_by = ? WHERE filed_by = ?').run(to, from);
  }

  // The target can hold counts already (a removed session's), so served rows
  // are added into them rather than renamed.
  moveUsage(from: string, into: string): void {
    if (from === into) return;
    const move = this.db.transaction(() => {
      this.stmt(
        `INSERT INTO usage_served (day, handle, kind, count, chars, own, plain)
         SELECT day, ?, kind, count, chars, own, plain FROM usage_served WHERE handle = ?
         ON CONFLICT(day, handle, kind) DO UPDATE SET
           count = count + excluded.count,
           chars = chars + excluded.chars,
           own = own + excluded.own,
           plain = plain + excluded.plain`,
      ).run(into, from);
      this.stmt('DELETE FROM usage_served WHERE handle = ?').run(from);
      this.stmt('UPDATE usage_spent SET handle = ? WHERE handle = ?').run(into, from);
      // The newer of two says how full the session is.
      this.stmt(
        'INSERT INTO usage_context (handle, tokens, at) SELECT ?, tokens, at FROM usage_context WHERE handle = ? ' +
        'ON CONFLICT (handle) DO UPDATE SET tokens = excluded.tokens, at = excluded.at WHERE excluded.at > usage_context.at',
      ).run(into, from);
      this.stmt('DELETE FROM usage_context WHERE handle = ?').run(from);
    });
    move();
  }

  addServed(arg: { day: string; handle: string; kind: ServedKind; chars: number; own: number; plain: number }): void {
    this.stmt(
      `INSERT INTO usage_served (day, handle, kind, count, chars, own, plain)
       VALUES (?, ?, ?, 1, ?, ?, ?)
       ON CONFLICT(day, handle, kind) DO UPDATE SET
         count = count + 1,
         chars = chars + excluded.chars,
         own = own + excluded.own,
         plain = plain + excluded.plain`,
    ).run(arg.day, arg.handle, arg.kind, arg.chars, arg.own, arg.plain);
  }

  // A report carries running totals, so the larger number wins: a repeat adds
  // nothing, and a record the CLI trimmed cannot lower what was counted.
  putSpent(handle: string, report: UsageReport, now: number): void {
    const put = this.db.transaction(() => {
      for (const d of report.days) {
        this.stmt(
          `INSERT INTO usage_spent (record, day, handle, model, fresh, cached, intro, compactions)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(record, day) DO UPDATE SET
             handle = excluded.handle,
             model = excluded.model,
             fresh = MAX(fresh, excluded.fresh),
             cached = MAX(cached, excluded.cached),
             intro = MAX(intro, excluded.intro),
             compactions = MAX(compactions, excluded.compactions)`,
        ).run(report.record, d.day, handle, report.model, d.fresh, d.cached, d.intro, d.compactions ?? 0);
      }
      if (report.context !== undefined) {
        this.stmt('INSERT OR REPLACE INTO usage_context (handle, tokens, at) VALUES (?, ?, ?)').run(handle, report.context, now);
      }
    });
    put();
  }

  // Null where the session's CLI does not say.
  contextOf(handle: string): { context: number; compactions: number } | null {
    return (this.stmt(
      'SELECT c.tokens AS context, (SELECT COALESCE(SUM(compactions), 0) FROM usage_spent WHERE handle = c.handle) AS compactions FROM usage_context c WHERE c.handle = ?',
    ).get(handle) as { context: number; compactions: number } | undefined) ?? null;
  }

  // The day counting began: a report reaches further back and does not say so.
  firstServedDay(): string | null {
    const rec = this.stmt('SELECT MIN(day) AS day FROM usage_served').get() as { day: string | null };
    return rec.day;
  }

  // fullChars: the part of chars that was served on fullFrom or later.
  servedSums(from: string, fullFrom: string, to: string): Array<{ handle: string; kind: ServedKind; count: number; chars: number; fullChars: number; own: number; plain: number }> {
    return this.stmt(
      `SELECT handle, kind, SUM(count) AS count, SUM(chars) AS chars, SUM(CASE WHEN day >= ? THEN chars ELSE 0 END) AS fullChars, SUM(own) AS own, SUM(plain) AS plain
       FROM usage_served WHERE day BETWEEN ? AND ? GROUP BY handle, kind`,
    ).all(fullFrom, from, to) as Array<{ handle: string; kind: ServedKind; count: number; chars: number; fullChars: number; own: number; plain: number }>;
  }

  spentSums(from: string, to: string): Array<{ handle: string; day: string; model: string | null; fresh: number; cached: number; intro: number }> {
    return this.stmt(
      `SELECT handle, day, model, SUM(fresh) AS fresh, SUM(cached) AS cached, SUM(intro) AS intro
       FROM usage_spent WHERE day BETWEEN ? AND ? GROUP BY handle, day, model ORDER BY handle, day, model`,
    ).all(from, to) as Array<{ handle: string; day: string; model: string | null; fresh: number; cached: number; intro: number }>;
  }

  // What the deliveries that reached a session, of the messages since sinceMs,
  // would have cost in characters: each body once, with the last THREAD_WINDOW_DEFAULT messages of
  // its thread up to it, and with the whole thread up to it. members null is
  // every session; the owner is none.
  // written and copied are the same deliveries by sender: each body once, and once for each reader.
  otherWays(sinceMs: number, members: string[] | null): { once: number; last50: number; whole: number; written: number; copied: number } {
    const only = members === null ? null : JSON.stringify(members);
    const sent = this.stmt(
      `SELECT coalesce(SUM(n), 0) AS written, coalesce(SUM(n * readers), 0) AS copied
       FROM (SELECT LENGTH(body) AS n, COUNT(*) AS readers
         FROM messages JOIN deliveries ON deliveries.message_id = messages.id
         WHERE messages.created_at >= ?
           AND deliveries.state NOT IN ('queued', 'sent')
           AND recipient NOT IN (SELECT handle FROM peers WHERE is_owner = 1)
           AND sender NOT IN (SELECT handle FROM peers WHERE is_owner = 1)
           AND (? IS NULL OR sender IN (SELECT value FROM json_each(?)))
         GROUP BY messages.id)`,
    ).get(sinceMs, only, only) as { written: number; copied: number };
    const read = this.stmt(
      SIZES_WITH + 'SELECT coalesce(SUM(once), 0) AS once, coalesce(SUM(last50), 0) AS last50, coalesce(SUM(whole), 0) AS whole ' + READ_FROM,
    ).get(sinceMs, only, only) as { once: number; last50: number; whole: number };
    return { ...read, ...sent };
  }

  // The threads behind one of the reading numbers of otherWays, the largest first.
  readThreads(of: ReadPart, sinceMs: number, members: string[] | null): Array<{ threadId: number; n: number; total: number }> {
    const only = members === null ? null : JSON.stringify(members);
    return this.stmt(
      SIZES_WITH + `SELECT sizes.thread_id AS threadId, SUM(${of}) AS n, COUNT(*) OVER () AS total ` + READ_FROM +
      ' GROUP BY sizes.thread_id ORDER BY n DESC, threadId LIMIT ?',
    ).all(sinceMs, only, only, USAGE_PART_MAX) as Array<{ threadId: number; n: number; total: number }>;
  }

  // The messages of fromMs up to toMs between sessions, and what SendMessage could not do with them.
  // MATERIALIZED and no EXISTS: 15 ms against 2.3 s on 3,900 messages.
  versus(fromMs: number, toMs: number, members: string[] | null): Omit<UsageListResult['versus'], 'found'> {
    const only = members === null ? null : JSON.stringify(members);
    return this.stmt(
      VERSUS_WITH +
      `SELECT COUNT(DISTINCT m.id) AS messages, COUNT(*) AS copies,
         coalesce(SUM(${VERSUS_TOOLS}), 0) AS tools,
         coalesce(SUM(${VERSUS_QUIET}), 0) AS quiet,
         COUNT(DISTINCT CASE WHEN ${VERSUS_WAIT} > 60000 THEN m.id END) AS waited,
         coalesce(MAX(${VERSUS_WAIT}), 0) AS longestMs,
         COUNT(DISTINCT CASE WHEN m.kind = 'question' THEN m.id END) AS asked,
         COUNT(DISTINCT CASE WHEN m.kind = 'question' AND m.id IN q THEN m.id END) AS answered ` + VERSUS_FROM,
    ).get(fromMs, toMs, only, only, only) as Omit<UsageListResult['versus'], 'found'>;
  }

  // The messages behind one of versus's numbers. The texts are read last, for the few rows that are shown.
  versusMessages(of: VersusPart, fromMs: number, toMs: number, members: string[] | null): Array<{
    threadId: number; id: number; sender: string; body: string; at: number; n: number; total: number;
  }> {
    const only = members === null ? null : JSON.stringify(members);
    const { n, counts, order } = VERSUS_PARTS[of];
    return this.stmt(
      VERSUS_WITH + `, g AS (SELECT m.id, m.created_at AS at, ${n} AS n ` + VERSUS_FROM + ' GROUP BY m.id), ' +
      `top AS (SELECT id, at, n, COUNT(*) OVER () AS total FROM g WHERE ${counts} ORDER BY ${order}at DESC, id DESC LIMIT ?) ` +
      'SELECT x.thread_id AS threadId, x.id, x.sender, x.body, top.at, top.n, top.total ' +
      `FROM top JOIN messages x ON x.id = top.id ORDER BY ${order}top.at DESC, x.id DESC`,
    ).all(fromMs, toMs, only, only, only, USAGE_PART_MAX) as Array<{
      threadId: number; id: number; sender: string; body: string; at: number; n: number; total: number;
    }>;
  }

  // Before an owner's rename or merge moves the sessions: they keep the new name
  // against the CLI's title, a configured handle and a name lost earlier.
  ownerNames(from: string, to: string): void {
    this.stmt(
      `UPDATE sessions SET pinned = 1, displaced_from = NULL,
         renamed_from = trim(replace(' ' || coalesce(renamed_from, '') || ' ', ' ' || ? || ' ', ' ') || ' ' || ?)
       WHERE handle = ?`,
    ).run(to, from, from);
    this.stmt('UPDATE sessions SET displaced_from = NULL WHERE displaced_from = ?').run(from);
  }

  // A null time brings the peers back.
  setArchived(handles: string[], at: number | null): void {
    this.stmt('UPDATE peers SET archived_at = ? WHERE handle IN (SELECT value FROM json_each(?))').run(at, JSON.stringify(handles));
  }

  setRole(handle: string, role: string | null): void {
    this.stmt('UPDATE peers SET role = ? WHERE handle = ?').run(role, handle);
  }

  // The deliveries that count toward the inbox cap.
  // An announcement to everyone takes none of the room left for others.
  backlog(handle: string): number {
    return (this.stmt(
      "SELECT COUNT(*) AS n FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE d.recipient = ? AND d.state IN ('queued','sent') AND m.to_all = 0",
    ).get(handle) as CountRecord).n;
  }

  // Of a thread's announcements before this one, those a session has not been
  // handed yet count as handled: it gets the last one only.
  dropOlderAnnouncements(threadId: number, messageId: number, recipients: string[], now: number): void {
    this.stmt(
      "UPDATE deliveries SET state = 'acknowledged', acked_at = ? WHERE state = 'queued' " +
      'AND message_id IN (SELECT id FROM messages WHERE thread_id = ? AND to_all = 1 AND id < ?) AND recipient IN (SELECT value FROM json_each(?))',
    ).run(now, threadId, messageId, JSON.stringify(recipients));
  }

  // Everything waiting for the handle counts as handled. Returns how many.
  clearWaiting(handle: string, now: number): number {
    return this.stmt("UPDATE deliveries SET state = 'acknowledged', acked_at = ? WHERE recipient = ? AND state IN " + UNREAD_STATES_SQL)
      .run(now, handle).changes;
  }

  getPeer(handle: string): PeerRow | null {
    const rec = this.stmt('SELECT * FROM peers WHERE handle = ?').get(handle) as PeerRecord | undefined;
    return rec === undefined ? null : toPeerRow(rec);
  }

  listPeers(): PeerRow[] {
    const recs = this.stmt('SELECT * FROM peers ORDER BY handle ASC').all() as PeerRecord[];
    return recs.map(toPeerRow);
  }

  createGroup(name: string, now: number): void {
    this.stmt('INSERT INTO groups (name, created_at) VALUES (?, ?)').run(name, now);
  }

  // Deletes the group and its membership rows together so a recreated group
  // of the same name does not inherit stale members.
  deleteGroup(name: string): void {
    const drop = this.db.transaction(() => {
      this.stmt('DELETE FROM group_members WHERE group_name = ?').run(name);
      this.stmt('DELETE FROM group_seen WHERE group_name = ?').run(name);
      // Cleared by hand, so never filed again. The mark is the owner's: who asks for a delete is not passed this far.
      this.stmt('UPDATE threads SET group_name = NULL, filed_by = coalesce(filed_by, (SELECT handle FROM peers WHERE is_owner = 1)) WHERE group_name = ?').run(name);
      this.moveLoggedGroup(name, null);
      this.stmt('DELETE FROM groups WHERE name = ?').run(name);
    });
    drop();
  }

  addMember(group: string, handle: string, now: number): void {
    this.stmt('INSERT INTO group_members (group_name, handle, added_at) VALUES (?, ?, ?)').run(group, handle, now);
  }

  removeMember(group: string, handle: string): void {
    this.stmt('DELETE FROM group_members WHERE group_name = ? AND handle = ?').run(group, handle);
  }

  listGroups(): { name: string; createdAt: number; threadId: number | null; starters?: 'owner'; description?: string; note?: string; aboutAt?: number; members: string[]; noteGone?: true }[] {
    const groups = this.stmt('SELECT name, created_at, thread_id, starters, description, note, about_at FROM groups ORDER BY name ASC').all() as GroupRecord[];
    const membersStmt = this.stmt(
      'SELECT handle FROM group_members WHERE group_name = ? ORDER BY added_at ASC, handle ASC',
    );
    return groups.map((g) => {
      const members = membersStmt.all(g.name) as HandleRecord[];
      return { name: g.name, createdAt: g.created_at, threadId: g.thread_id, ...(g.starters === null ? {} : { starters: g.starters }), ...(g.description === null ? {} : { description: g.description }), ...(g.note === null ? {} : g.note === '' ? { noteGone: true as const } : { note: g.note }), ...(g.about_at === null ? {} : { aboutAt: g.about_at }), members: members.map((m) => m.handle) };
    });
  }

  // null clears; a field left out stays. at: kept unless a value really changes.
  setGroupAbout(name: string, patch: { description?: string | null; note?: string | null }, at: number): void {
    for (const [field, value] of Object.entries(patch)) {
      const [column, next] = field === 'note' ? ['note', NEXT_NOTE_SQL] : ['description', '@value'];
      this.stmt('UPDATE groups SET ' + column + ' = ' + next + ', about_at = @at WHERE name = @name AND ' + column + ' IS NOT (' + next + ')').run({ value, at, name });
    }
  }

  knowsGroup(handle: string, group: string): Told | undefined {
    return this.stmt('SELECT at, message_id AS message, note FROM group_seen WHERE group_name = ? AND handle = ?').get(group, handle) as Told | undefined;
  }

  // note 0 says nothing of the note: what was told of it stays.
  sawGroup(handle: string, group: string, at: number, message: number | null = null, note: ToldNote = 0): void {
    this.stmt(
      'INSERT INTO group_seen (group_name, handle, at, message_id, note) VALUES (?, ?, ?, ?, ?) ON CONFLICT (group_name, handle) DO UPDATE SET ' +
      'at = excluded.at, message_id = excluded.message_id, note = CASE WHEN excluded.note = 0 THEN note ELSE excluded.note END',
    ).run(group, handle, at, message, note);
  }

  setStarters(group: string, starters: 'owner' | null): void {
    this.stmt('UPDATE groups SET starters = ? WHERE name = ?').run(starters, group);
  }

  // A group's open threads, the one written to last first.
  openThreads(group: string, limit: number): number[] {
    const rows = this.stmt(
      'SELECT id FROM threads t WHERE group_name = ? AND ask_id IS NULL AND state IS NULL AND archived_at IS NULL ' +
      'ORDER BY (SELECT MAX(m.id) FROM messages m WHERE m.thread_id = t.id) DESC LIMIT ?',
    ).all(group, limit) as Array<{ id: number }>;
    return rows.map((r) => r.id);
  }

  // The name stored with past messages moves too, so the history stays the group's.
  renameGroup(from: string, to: string): void {
    const move = this.db.transaction(() => {
      this.stmt('UPDATE groups SET name = ? WHERE name = ?').run(to, from);
      this.stmt('UPDATE group_members SET group_name = ? WHERE group_name = ?').run(to, from);
      this.stmt('UPDATE OR REPLACE group_seen SET group_name = ? WHERE group_name = ?').run(to, from);
      this.stmt('UPDATE threads SET group_name = ? WHERE group_name = ?').run(to, from);
      this.moveLoggedGroup(from, to);
      this.stmt(
        'UPDATE messages SET groups_json = (SELECT json_group_array(CASE value WHEN ? THEN ? ELSE value END) FROM json_each(messages.groups_json)) ' +
        'WHERE groups_json IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(messages.groups_json) WHERE value = ?)',
      ).run(from, to, from);
    });
    move();
  }

  private moveLoggedGroup(from: string, to: string | null): void {
    this.stmt('UPDATE assistant_log SET group_was = ? WHERE group_was = ?').run(to, from);
    this.stmt('UPDATE assistant_log SET group_now = ? WHERE group_now = ?').run(to, from);
  }

  threadHasGroup(threadId: number, group: string): boolean {
    return this.stmt('SELECT 1 FROM threads WHERE id = ? AND group_name = ?').get(threadId, group) !== undefined;
  }

  // What happened in a group's own threads; unanswered counts the members' deliveries, there and in the threads that asked it.
  groupStats(group: string, members: string[], sinceMs: number, asked: string): { latest: MessageRow | null; since: number; unanswered: number } {
    const latest = this.stmt('SELECT * FROM messages WHERE thread_id IN (' + GROUP_THREADS_SQL + ') ORDER BY created_at DESC, id DESC LIMIT 1')
      .get(group) as MessageRecord | undefined;
    const since = this.stmt('SELECT COUNT(*) AS n FROM messages WHERE thread_id IN (' + GROUP_THREADS_SQL + ') AND created_at >= ?')
      .get(group, sinceMs) as CountRecord;
    const unanswered = this.stmt(
      'SELECT COUNT(*) AS n FROM deliveries d JOIN messages m ON m.id = d.message_id ' +
      'WHERE ' + OWN_OR_ASKED_SQL('m.thread_id', LISTED_THREADS_SQL) + ' AND d.recipient IN (SELECT value FROM json_each(?)) AND d.state IN ' + UNREAD_STATES_SQL +
      ' AND m.to_all = 0 AND (m.kind IS NULL OR m.kind NOT IN (' + placeholders(CARD_KINDS.length) + '))',
    ).get(group, asked, JSON.stringify(members), ...CARD_KINDS) as CountRecord;
    return { latest: latest === undefined ? null : toMessageRow(latest), since: since.n, unanswered: unanswered.n };
  }

  // A group's own threads that are not archived, the threads that wait for someone
  // there or where it was asked, and the decisions a search of the group lists.
  groupCounts(group: string, asked: string, waiting: string): { threads: number; waiting: number; decisions: number } {
    const count = (sql: string, ...params: string[]): number => (this.stmt(sql).get(...params) as CountRecord).n;
    return {
      threads: count('SELECT COUNT(*) AS n FROM threads WHERE group_name = ? AND archived_at IS NULL', group),
      waiting: count('SELECT COUNT(*) AS n FROM json_each(?) WHERE ' + OWN_OR_ASKED_SQL('value', LISTED_THREADS_SQL), waiting, group, asked),
      decisions: count("SELECT COUNT(*) AS n FROM messages m WHERE m.kind IN ('decision', 'pivot') AND " + GROUP_MESSAGES_SQL(LISTED_THREADS_SQL) + ' AND ' + CURRENT_SQL, group, asked, group),
    };
  }

  // Every thread that waits for someone, as a JSON list.
  waitingThreads(): string {
    return (this.stmt('SELECT json_group_array(DISTINCT m.thread_id) AS ids ' + WAITING_FROM_SQL + ' WHERE ' + WAITING_SQL).get() as { ids: string }).ids;
  }

  // For every group at once, the threads that asked it, as a JSON list: one pass instead of one per count.
  askedByGroup(): Map<string, string> {
    const rows = this.stmt('SELECT g, json_group_array(thread_id) AS ids FROM (' + ASKS_SQL + ') GROUP BY g').all() as Array<{ g: string; ids: string }>;
    return new Map(rows.map((r) => [r.g, r.ids]));
  }

  // The groups a thread asked.
  askedGroups(threadId: number): string[] {
    return (this.stmt('SELECT DISTINCT g AS handle FROM (' + ASKS_SQL + ') WHERE thread_id = ? ORDER BY g').all(threadId) as HandleRecord[]).map((r) => r.handle);
  }

  // The newest message that supersedes this one.
  supersededBy(id: number): number | null {
    return (this.stmt('SELECT MAX(id) AS n FROM messages WHERE supersedes = ?').get(id) as { n: number | null }).n;
  }

  // The group's current conversation: a send to just that group continues it.
  setGroupThread(name: string, threadId: number | null): void {
    this.stmt('UPDATE groups SET thread_id = ? WHERE name = ?').run(threadId, name);
  }

  // A thread that goes on from another takes over its group, and holds a session's questions where that one did.
  createThread(createdBy: string, now: number, from?: { threadId: number; name: string }, group: string | null = null): number {
    const info = this.stmt(
      'INSERT INTO threads (created_at, created_by, continues, name, group_name, ask_id, named_by, filed_by, direct, general, purpose, note, about_at) ' +
      'VALUES (@now, @createdBy, @from, @name, coalesce((SELECT group_name FROM threads WHERE id = @from), @group), (SELECT ask_id FROM threads WHERE id = @from), ' +
      // A cleared name is nobody's: the part's own first line would pass for it.
      '(SELECT named_by FROM threads WHERE id = @from AND name IS NOT NULL), (SELECT filed_by FROM threads WHERE id = @from), ' +
      '(SELECT direct FROM threads WHERE id = @from), (SELECT general FROM threads WHERE id = @from), (SELECT purpose FROM threads WHERE id = @from), ' +
      '(SELECT note FROM threads WHERE id = @from), (SELECT about_at FROM threads WHERE id = @from))',
    ).run({ now, createdBy, from: from?.threadId ?? null, name: from?.name || null, group });
    return Number(info.lastInsertRowid);
  }

  linkParent(threadId: number, body: string, refs: string[]): void {
    linkParent(this.db, threadId, body, refs);
  }

  // Purpose and note of every part; null clears. at: when either last changed.
  setAbout(threadId: number, patch: { purpose?: string | null; note?: string | null }, at: number): void {
    for (const [field, value] of Object.entries(patch)) {
      const [column, next] = field === 'note' ? ['note', NEXT_NOTE_SQL] : ['purpose', '@value'];
      this.stmt('UPDATE threads SET ' + column + ' = ' + next + ', about_at = @at WHERE id IN ' + PARTS_SQL).run(threadId, { value, at });
    }
  }

  aboutAt(threadId: number): number | null {
    return (this.stmt('SELECT about_at AS n FROM threads WHERE id = ?').get(threadId) as { n: number | null }).n;
  }

  noteTakenBack(threadId: number): boolean {
    return this.stmt("SELECT 1 FROM threads WHERE id = ? AND note = ''").get(threadId) !== undefined;
  }

  knowsAbout(handle: string, threadId: number): Told | undefined {
    return this.stmt('SELECT at, message_id AS message, note FROM about_seen WHERE handle = ? AND thread_id = ' + FIRST_PART_SQL).get(handle, threadId) as Told | undefined;
  }

  // As sawGroup.
  sawAbout(handle: string, threadId: number, at: number, message: number | null = null, note: ToldNote = 0): void {
    this.stmt(
      'INSERT INTO about_seen (handle, thread_id, at, message_id, note) VALUES (?, ' + FIRST_PART_SQL + ', ?, ?, ?) ON CONFLICT (handle, thread_id) DO UPDATE SET ' +
      'at = MAX(at, excluded.at), message_id = excluded.message_id, note = CASE WHEN excluded.note = 0 THEN note ELSE excluded.note END',
    ).run(handle, threadId, at, message, note);
  }

  addFile(file: Omit<StoredFile, 'id'>, at: number): number {
    const { sha, name, type, size, by } = file;
    return Number(this.stmt('INSERT INTO files (sha, name, type, size, by, at) VALUES (?, ?, ?, ?, ?, ?)').run(sha, name, type, size, by, at).lastInsertRowid);
  }

  fileById(id: number): StoredFile | null {
    return (this.stmt('SELECT id, sha, name, type, size, by FROM files WHERE id = ?').get(id) as StoredFile | undefined) ?? null;
  }

  // In their order on the message.
  filesOf(messageId: number): StoredFile[] {
    return this.stmt('SELECT f.id, f.sha, f.name, f.type, f.size, f.by FROM message_files m JOIN files f ON f.id = m.file_id WHERE m.message_id = ? ORDER BY m.place')
      .all(messageId) as StoredFile[];
  }

  // Every file on a message of the thread, newest message first.
  threadFiles(threadId: number): Array<Omit<StoredFile, 'sha' | 'by'> & { messageId: number }> {
    return this.stmt('SELECT m.message_id AS messageId, f.id, f.name, f.type, f.size FROM messages t JOIN message_files m ON m.message_id = t.id ' +
      'JOIN files f ON f.id = m.file_id WHERE t.thread_id = ? ORDER BY t.seq DESC, m.place')
      .all(threadId) as Array<Omit<StoredFile, 'sha' | 'by'> & { messageId: number }>;
  }

  attachFiles(messageId: number, fileIds: number[]): void {
    fileIds.forEach((id, place) => this.stmt('INSERT INTO message_files (message_id, file_id, place) VALUES (?, ?, ?)').run(messageId, id, place));
  }

  // Whether it stands in a message that can still be read.
  fileInMessage(fileId: number): boolean {
    return this.stmt('SELECT 1 FROM message_files f JOIN messages m ON m.id = f.message_id WHERE f.file_id = ? LIMIT 1').get(fileId) !== undefined;
  }

  hasContent(sha: string): boolean {
    return this.stmt('SELECT 1 FROM files WHERE sha = ? LIMIT 1').get(sha) !== undefined;
  }

  // What the contents take, each once.
  contentBytes(): number {
    return (this.stmt('SELECT coalesce(sum(size), 0) AS n FROM (SELECT max(size) AS size FROM files GROUP BY sha)').get() as CountRecord).n;
  }

  // Drops what was uploaded before `before` and never sent; returns the contents no row holds any more.
  dropUnsentFiles(before: number): Array<{ sha: string; type: string }> {
    const gone = this.stmt('DELETE FROM files WHERE at < ? AND NOT EXISTS (SELECT 1 FROM message_files m WHERE m.file_id = files.id) RETURNING sha, type')
      .all(before) as Array<{ sha: string; type: string }>;
    return gone.filter((f) => !this.hasContent(f.sha));
  }

  setPin(threadId: number, messageId: number, on: boolean, at: number): void {
    if (on) {
      this.stmt('INSERT OR IGNORE INTO pins (thread_id, message_id, at) VALUES (' + FIRST_PART_SQL + ', ?, ?)').run(threadId, messageId, at);
    } else {
      this.stmt('DELETE FROM pins WHERE thread_id = ' + FIRST_PART_SQL + ' AND message_id = ?').run(threadId, messageId);
    }
  }

  // Newest pin first; parts: the threads of the chain, oldest first.
  listPins(): Array<{ parts: number[]; messageId: number; at: number }> {
    const rows = this.stmt(
      'SELECT (WITH RECURSIVE c(id) AS (SELECT p.thread_id UNION SELECT t.id FROM threads t JOIN c ON t.continues = c.id) SELECT group_concat(id) FROM c) AS parts, ' +
      'p.message_id AS messageId, p.at FROM pins p ORDER BY p.at DESC, p.rowid DESC',
    ).all() as Array<{ parts: string; messageId: number; at: number }>;
    return rows.map((r) => ({ ...r, parts: r.parts.split(',').map(Number).sort((a, b) => a - b) }));
  }

  pinnedMessages(threadId: number): Set<number> {
    const rows = this.stmt('SELECT message_id AS n FROM pins WHERE thread_id = ' + FIRST_PART_SQL).all(threadId) as CountRecord[];
    return new Set(rows.map((r) => r.n));
  }

  setHandoff(threadId: number, text: string): void {
    this.stmt('UPDATE threads SET handoff = ? WHERE id = ?').run(text, threadId);
  }

  handoffOf(threadId: number): string | null {
    return (this.stmt('SELECT handoff AS t FROM threads WHERE id = ?').get(threadId) as { t: string | null }).t;
  }

  // Shown once a session and part. The mark stands in about_seen under the negative thread id, so a rename and a merge keep it.
  sawHandoff(handle: string, threadId: number): void {
    this.stmt('INSERT OR IGNORE INTO about_seen (handle, thread_id, at) VALUES (?, ?, 0)').run(handle, -threadId);
  }

  // Also had with a message that was delivered to it from this part before beforeId.
  knowsHandoff(handle: string, threadId: number, beforeId: number): boolean {
    return this.stmt('SELECT 1 FROM about_seen WHERE handle = ? AND thread_id = ?').get(handle, -threadId) !== undefined || this.stmt(
      "SELECT 1 FROM messages m JOIN deliveries d ON d.message_id = m.id AND d.recipient = ? WHERE m.thread_id = ? AND m.id < ? AND m.mode = 'push' LIMIT 1",
    ).get(handle, threadId, beforeId) !== undefined;
  }

  // The newest part of a session's channel with the owner.
  channelOf(handle: string): number | null {
    return (this.stmt('SELECT MAX(id) AS n FROM threads WHERE direct = ?').get(handle) as { n: number | null }).n;
  }

  // A new thread is the channel of a session, or, without one, a general thread.
  setLane(threadId: number, direct: string | null): void {
    this.stmt('UPDATE threads SET direct = ?, general = ? WHERE id = ?').run(direct, direct === null ? 1 : null, threadId);
  }

  // A general thread that got a name is a topic thread, in every part.
  endGeneral(threadId: number): void {
    this.stmt('UPDATE threads SET general = NULL WHERE id IN ' + PARTS_SQL).run(threadId);
  }

  // Who a general thread was opened by and sent to: its people.
  threadPeople(threadId: number): string[] {
    const recs = this.stmt(
      'SELECT m.sender AS handle FROM messages m WHERE m.thread_id = ' + FIRST_PART_SQL + ' AND m.seq = 0 UNION ' +
      'SELECT d.recipient FROM messages m JOIN deliveries d ON d.message_id = m.id WHERE m.thread_id = ' + FIRST_PART_SQL + ' AND m.seq = 0 ORDER BY 1',
    ).all(threadId, threadId) as HandleRecord[];
    return recs.map((r) => r.handle);
  }

  // The open general thread of a group for these people: the one of exactly them, else the smallest one that holds
  // them all and has at most twice as many, the newest among equals. Not one any of them left.
  generalThread(group: string | null, people: string[]): number | null {
    const open = this.stmt(
      'SELECT t.id FROM threads t WHERE t.general IS NOT NULL AND t.group_name IS ? AND t.state IS NULL AND t.archived_at IS NULL ' +
      'AND NOT EXISTS (SELECT 1 FROM threads c WHERE c.continues = t.id) ORDER BY t.id DESC',
    ).all(group) as Array<{ id: number }>;
    let best: { id: number; size: number } | null = null;
    for (const { id } of open) {
      const of = new Set(this.threadPeople(id));
      if (of.size > 2 * people.length || (best !== null && of.size >= best.size) || !people.every((h) => of.has(h))) continue;
      const left = this.leftThread(id);
      if (people.some((h) => left.has(h))) continue;
      best = { id, size: of.size };
      if (of.size === people.length) break;
    }
    return best?.id ?? null;
  }

  // Whether anything was said since in what a message belongs to: its conversation in a channel or a general thread.
  latestSeqOf(message: { threadId: number; root: number }): number {
    const meta = this.threadMeta(message.threadId)!;
    if (meta.direct === undefined && meta.general === undefined) {
      return this.threadLatestSeq(message.threadId)!;
    }
    return (this.stmt('SELECT MAX(seq) AS s FROM messages WHERE root = ? AND thread_id = ?').get(message.root, message.threadId) as { s: number }).s;
  }

  // The named threads of a group, the one with the newest message first; without
  // a group, those of none that the participant wrote or received in.
  namedThreads(group: string | null, participant: string): Array<{ id: number; name: string; open: boolean }> {
    const mine = group !== null ? '' :
      ' AND t.id IN (SELECT thread_id FROM messages WHERE sender = ? UNION SELECT r.thread_id FROM deliveries d JOIN messages r ON r.id = d.message_id WHERE d.recipient = ?)';
    const rows = this.stmt(
      'SELECT t.id, t.name, t.state, t.archived_at FROM threads t WHERE t.group_name IS ? AND t.name IS NOT NULL AND t.ask_id IS NULL AND t.direct IS NULL AND t.general IS NULL' + mine +
      ' ORDER BY (SELECT MAX(m.id) FROM messages m WHERE m.thread_id = t.id) DESC',
    ).all(group, ...(group !== null ? [] : [participant, participant])) as Array<{ id: number; name: string; state: string | null; archived_at: number | null }>;
    return rows.map((r) => ({ id: r.id, name: r.name, open: r.state === null && r.archived_at === null }));
  }

  // Both names are in the groups of from: the new one gets them too, and the old one leaves unless it stays in use.
  moveMemberships(from: string, to: string, keep: boolean): void {
    this.stmt('INSERT OR IGNORE INTO group_members (group_name, handle, added_at) SELECT group_name, ?, added_at FROM group_members WHERE handle = ?').run(to, from);
    if (!keep) {
      this.stmt('DELETE FROM group_members WHERE handle = ?').run(from);
    }
  }

  // The thread's group, or none, for every part of its chain; the group pointer
  // of another group no longer names one of them.
  setThreadGroup(threadId: number, group: string | null, filedBy?: string): void {
    const parts = (this.stmt(
      'WITH RECURSIVE chain(id) AS (VALUES (?) ' +
      'UNION SELECT t.continues FROM threads t JOIN chain c ON t.id = c.id WHERE t.continues IS NOT NULL ' +
      'UNION SELECT t.id FROM threads t JOIN chain c ON t.continues = c.id) SELECT json_group_array(id) AS ids FROM chain',
    ).get(threadId) as { ids: string }).ids;
    this.stmt('UPDATE threads SET group_name = ?, filed_by = coalesce(?, filed_by) WHERE id IN (SELECT value FROM json_each(?))').run(group, filedBy ?? null, parts);
    this.stmt('UPDATE groups SET thread_id = NULL WHERE thread_id IN (SELECT value FROM json_each(?)) AND name IS NOT ?').run(parts, group);
  }

  // The thread this one goes on from.
  continuesOf(threadId: number): number | null {
    const rec = this.stmt('SELECT continues AS n FROM threads WHERE id = ?').get(threadId) as { n: number | null } | undefined;
    return rec?.n ?? null;
  }

  // Which part of a conversation that went on in new threads this one is; null for a thread alone.
  partOf(threadId: number): number | null {
    const { n, more } = this.stmt(
      'WITH RECURSIVE up(id) AS (VALUES (?) UNION SELECT t.continues FROM threads t JOIN up ON t.id = up.id WHERE t.continues IS NOT NULL) ' +
      'SELECT COUNT(*) AS n, EXISTS (SELECT 1 FROM threads WHERE continues = ?) AS more FROM up',
    ).get(threadId, threadId) as { n: number; more: number };
    return n === 1 && more === 0 ? null : n;
  }

  newestMessageId(): number {
    return (this.stmt('SELECT COALESCE(MAX(id), 0) AS n FROM messages').get() as CountRecord).n;
  }

  // The newest thread that goes on from this one.
  continuationOf(threadId: number): number | null {
    return (this.stmt('SELECT MAX(id) AS n FROM threads WHERE continues = ?').get(threadId) as { n: number | null }).n;
  }

  // Every group whose conversation is from gets to.
  moveGroupThread(from: number, to: number): void {
    this.stmt('UPDATE groups SET thread_id = ? WHERE thread_id = ?').run(to, from);
  }

  appendMessage(arg: {
    threadId: number;
    sender: string;
    body: string;
    deliveredBody: string;
    truncated: boolean;
    refs: string[];
    mode: string;
    isReply: boolean;
    inReplyTo: number | null;
    verdict: string | null;
    via: string | null;
    kind: string | null;
    supersedes: number | null;
    groups?: string[];
    toAll?: boolean;
    ownerBy?: string | null;
    createdAt: number;
  }): { id: number; seq: number } {
    return this.appendMessageTx(arg);
  }

  private appendMessageInner(arg: AppendMessageArgs): { id: number; seq: number } {
    const seqRec = this.stmt('SELECT COALESCE(MAX(seq), -1) + 1 AS next_seq FROM messages WHERE thread_id = ?')
      .get(arg.threadId) as NextSeqRecord | undefined;
    const seq = seqRec === undefined ? 0 : seqRec.next_seq;
    const info = this.stmt(
      `INSERT INTO messages (thread_id, seq, sender, body, delivered_body, truncated, refs_json, mode, is_reply, in_reply_to, verdict, via, kind, supersedes, groups_json, to_all, owner_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      arg.threadId,
      seq,
      arg.sender,
      arg.body,
      arg.deliveredBody,
      arg.truncated ? 1 : 0,
      JSON.stringify(arg.refs),
      arg.mode,
      arg.isReply ? 1 : 0,
      arg.inReplyTo,
      arg.verdict,
      arg.via,
      arg.kind,
      arg.supersedes,
      arg.groups === undefined || arg.groups.length === 0 ? null : JSON.stringify(arg.groups),
      arg.toAll === true ? 1 : 0,
      arg.ownerBy ?? null,
      arg.createdAt,
    );
    const id = Number(info.lastInsertRowid);
    this.stmt('UPDATE messages SET root = coalesce((SELECT root FROM messages WHERE id = ?), id) WHERE id = ?').run(arg.inReplyTo, id);
    if (this.namesCommits) {
      this.addRefs(id, arg.body);
    }
    this.markFirst(arg.sender, id);
    return { id, seq };
  }

  addDeliveries(messageId: number, recipients: string[], now: number): void {
    // now is accepted for interface symmetry; queued rows carry no timestamp.
    void now;
    this.addDeliveriesTx(messageId, recipients);
  }

  // Applies only the keys present in the patch; absent keys keep their
  // current values.
  updateDelivery(
    messageId: number,
    recipient: string,
    patch: {
      state?: string;
      sentAt?: number;
      deliveredAt?: number;
      ackedAt?: number;
      repliedAt?: number;
      latencyMs?: number;
    },
  ): void {
    const sets: string[] = [];
    const params: (string | number)[] = [];
    if (patch.state !== undefined) {
      sets.push('state = ?');
      params.push(patch.state);
    }
    if (patch.sentAt !== undefined) {
      sets.push('sent_at = ?');
      params.push(patch.sentAt);
    }
    if (patch.deliveredAt !== undefined) {
      sets.push('delivered_at = ?');
      params.push(patch.deliveredAt);
    }
    if (patch.ackedAt !== undefined) {
      sets.push('acked_at = ?');
      params.push(patch.ackedAt);
    }
    if (patch.repliedAt !== undefined) {
      sets.push('replied_at = ?');
      params.push(patch.repliedAt);
    }
    if (patch.latencyMs !== undefined) {
      sets.push('latency_ms = ?');
      params.push(patch.latencyMs);
    }
    if (sets.length === 0) {
      return;
    }
    params.push(messageId, recipient);
    this.stmt('UPDATE deliveries SET ' + sets.join(', ') + ' WHERE message_id = ? AND recipient = ?')
      .run(...params);
  }

  getDeliveries(messageId: number): DeliveryRow[] {
    const recs = this.stmt('SELECT * FROM deliveries WHERE message_id = ? ORDER BY recipient ASC')
      .all(messageId) as DeliveryRecord[];
    return recs.map(toDeliveryRow);
  }

  threadMessages(threadId: number, sinceSeq: number | null): MessageRow[] {
    const sql =
      'SELECT * FROM messages WHERE thread_id = ?' +
      (sinceSeq === null ? '' : ' AND seq > ?') +
      ' ORDER BY seq ASC';
    const stmt = this.stmt(sql);
    const recs = (sinceSeq === null ? stmt.all(threadId) : stmt.all(threadId, sinceSeq)) as MessageRecord[];
    return recs.map(toMessageRow);
  }

  // The newest `limit` rows, oldest first.
  threadTail(threadId: number, limit: number): MessageRow[] {
    const recs = this.stmt(
      'SELECT * FROM (SELECT * FROM messages WHERE thread_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC',
    ).all(threadId, limit) as MessageRecord[];
    return recs.map(toMessageRow);
  }

  threadRange(threadId: number, fromSeq: number, toSeq: number): MessageRow[] {
    const recs = this.stmt('SELECT * FROM messages WHERE thread_id = ? AND seq BETWEEN ? AND ? ORDER BY seq ASC')
      .all(threadId, fromSeq, toSeq) as MessageRecord[];
    return recs.map(toMessageRow);
  }

  // Null for a thread with no messages.
  threadLatestSeq(threadId: number): number | null {
    const rec = this.stmt('SELECT MAX(seq) AS s FROM messages WHERE thread_id = ?').get(threadId) as { s: number | null };
    return rec.s;
  }

  // The starting messages of a thread older than the seq, newest first.
  rootsOf(threadId: number, before: number, limit: number): MessageRow[] {
    return (this.stmt('SELECT * FROM messages WHERE thread_id = ? AND seq < ? AND root = id ORDER BY seq DESC LIMIT ?').all(threadId, before, limit) as MessageRecord[])
      .map(toMessageRow);
  }

  rootCount(threadId: number, before: number): number {
    return (this.stmt('SELECT COUNT(*) AS n FROM messages WHERE thread_id = ? AND seq < ? AND root = id').get(threadId, before) as CountRecord).n;
  }

  // A conversation whole, across the parts of a full thread, oldest first.
  conversation(root: number): MessageRow[] {
    return (this.stmt('SELECT * FROM messages WHERE root = ? ORDER BY id').all(root) as MessageRecord[]).map(toMessageRow);
  }

  // Who still owes an answer somewhere in it.
  conversationWaits(root: number): string[] {
    return (this.stmt('SELECT DISTINCT d.recipient AS handle ' + WAITING_FROM_SQL + ' WHERE m.root = ? AND ' + WAITING_SQL + ' ORDER BY 1').all(root) as HandleRecord[])
      .map((r) => r.handle);
  }

  // The threads only this session and the owner ever wrote or received in, the channel's own aside, newest first.
  privateThreads(handle: string, owner: string, limit: number): Array<{ threadId: number; first: string; messages: number; lastAt: number }> {
    return this.stmt(
      'SELECT m.thread_id AS threadId, (SELECT o.body FROM messages o WHERE o.thread_id = m.thread_id AND o.seq = 0) AS first, COUNT(*) AS messages, MAX(m.created_at) AS lastAt ' +
      'FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.direct IS NULL AND m.thread_id IN (SELECT thread_id FROM messages WHERE sender = ? UNION ' +
      'SELECT r.thread_id FROM deliveries d JOIN messages r ON r.id = d.message_id WHERE d.recipient = ?) ' +
      'AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.thread_id = m.thread_id AND (x.sender NOT IN (?, ?) OR ' +
      'EXISTS (SELECT 1 FROM deliveries y WHERE y.message_id = x.id AND y.recipient NOT IN (?, ?)))) ' +
      'GROUP BY m.thread_id ORDER BY lastAt DESC, threadId DESC LIMIT ?',
    ).all(handle, handle, handle, owner, handle, owner, limit) as Array<{ threadId: number; first: string; messages: number; lastAt: number }>;
  }

  // Whether the message sits in the thread, and the rows that are it or reply to it.
  messageAndReplies(threadId: number, messageId: number): MessageRow[] {
    const recs = this.stmt('SELECT * FROM messages WHERE thread_id = ? AND (id = ? OR in_reply_to = ?) ORDER BY seq ASC')
      .all(threadId, messageId, messageId) as MessageRecord[];
    return recs.map(toMessageRow);
  }

  // match is an FTS5 expression the caller has already quoted; it is bound as a
  // parameter, never spliced into the SQL.
  search(arg: SearchFilters & {
    limit: number;
    offset?: number;
    sort?: 'new';
    // Hits are marked by \u0002 and \u0003 in a longer snippet, not by brackets.
    marked?: boolean;
  }): Array<{ message: MessageRow; snippet: string }> {
    const { from, params } = this.searchFrom(arg);
    const snippet = arg.match === undefined ? "''" : 'snippet(messages_fts, 0, ' + (arg.marked === true ? "char(2), char(3), '...', 32)" : "'[', ']', '...', 16)");
    const order = ' ORDER BY ' + (arg.match === undefined || arg.sort === 'new' ? '' : 'bm25(messages_fts) ASC, ') + 'm.created_at DESC, m.id DESC';
    // A snippet is costly and SQLite makes one for every row it sorts, so with a match the page is chosen first.
    const only = arg.match === undefined ? from : ' FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid' +
      ' WHERE messages_fts MATCH ? AND messages_fts.rowid IN (SELECT m.id' + from + order + ' LIMIT ? OFFSET ?)';
    const page = [arg.limit, arg.offset ?? 0];
    const recs = this.db.prepare('SELECT m.*, ' + snippet + ' AS snippet' + only + order + (arg.match === undefined ? ' LIMIT ? OFFSET ?' : ''))
      .all(...(arg.match === undefined ? [] : [arg.match]), ...params, ...page) as Array<MessageRecord & { snippet: string }>;
    return recs.map((r) => ({ message: toMessageRow(r), snippet: r.snippet }));
  }

  searchCount(arg: SearchFilters): number {
    const { from, params } = this.searchFrom(arg);
    return (this.db.prepare('SELECT COUNT(*) AS n' + from).get(...params) as CountRecord).n;
  }

  private searchFrom(arg: SearchFilters): { from: string; params: (string | number)[] } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (arg.match !== undefined) {
      where.push('messages_fts MATCH ?');
      params.push(arg.match);
    }
    if (arg.kinds !== undefined && arg.kinds.length > 0) {
      where.push('m.kind IN (' + placeholders(arg.kinds.length) + ')');
      params.push(...arg.kinds);
    }
    if (arg.sender !== undefined) {
      where.push('m.sender = ?');
      params.push(arg.sender);
    }
    if (arg.threadId !== undefined) {
      where.push('m.thread_id = ?');
      params.push(arg.threadId);
    }
    if (arg.sinceMs !== undefined) {
      where.push('m.created_at >= ?');
      params.push(arg.sinceMs);
    }
    if (arg.group !== undefined) {
      where.push(GROUP_MESSAGES_SQL());
      params.push(arg.group, arg.group, arg.group);
    }
    if (arg.current) {
      where.push(CURRENT_SQL);
    }
    if (arg.titled !== undefined) {
      where.push('m.seq = 0 AND m.thread_id IN (' + TITLED_SQL(arg.titled.length) + ')');
      params.push(...arg.titled);
    }
    if (arg.notMatch !== undefined) {
      where.push('m.id NOT IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)');
      params.push(arg.notMatch);
    }
    const tables = arg.match === undefined ? ' FROM messages m' : ' FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid';
    return { from: tables + (where.length === 0 ? '' : ' WHERE ' + where.join(' AND ')), params };
  }

  // The newest message with all the words in each of these threads.
  newestWith(words: string[], threadIds: number[]): Map<number, { id: number; sender: string; body: string }> {
    const recs = this.db.prepare(
      'SELECT thread_id, id, sender, body FROM messages WHERE id IN (SELECT MAX(w.id) FROM messages w WHERE w.thread_id IN (' +
      placeholders(threadIds.length) + ') AND ' + CONTAINS_SQL(words) + ' GROUP BY w.thread_id)',
    ).all(...threadIds, ...words) as Array<{ thread_id: number; id: number; sender: string; body: string }>;
    return new Map(recs.map(({ thread_id, ...message }) => [thread_id, message]));
  }

  // Messages since then by kind, 'none' for those without one, in the same thread and group as a search.
  countByKind(sinceMs: number, threadId?: number, group?: string): Record<string, number> {
    const where = ['created_at >= ?'];
    const params: (string | number)[] = [sinceMs];
    if (threadId !== undefined) {
      where.push('thread_id = ?');
      params.push(threadId);
    }
    if (group !== undefined) {
      where.push(GROUP_MESSAGES_SQL());
      params.push(group, group, group);
    }
    const rows = this.db.prepare("SELECT COALESCE(kind, 'none') AS kind, COUNT(*) AS n FROM messages m WHERE " + where.join(' AND ') + ' GROUP BY 1')
      .all(...params) as Array<{ kind: string; n: number }>;
    return Object.fromEntries(rows.map((r) => [r.kind, r.n]));
  }

  // Messages with an id above afterId, oldest first, each with its recipients.
  messagesAfter(afterId: number, limit: number): Array<{ message: MessageRow; recipients: string[] }> {
    const recs = this.stmt('SELECT * FROM messages WHERE id > ? ORDER BY id ASC LIMIT ?')
      .all(afterId, limit) as MessageRecord[];
    return recs.map((r) => ({
      message: toMessageRow(r),
      recipients: this.getDeliveries(r.id).map((d) => d.recipient),
    }));
  }

  // What recipients are sent of a body too long to deliver whole.
  cutMessage(id: number, deliveredBody: string): void {
    this.stmt('UPDATE messages SET delivered_body = ?, truncated = 1 WHERE id = ?').run(deliveredBody, id);
  }

  editMessage(id: number, body: string, deliveredBody: string, truncated: boolean): void {
    this.stmt('UPDATE messages SET body = ?, delivered_body = ?, truncated = ?, changed = (SELECT COALESCE(MAX(changed), 0) + 1 FROM messages WHERE changed IS NOT NULL) WHERE id = ?')
      .run(body, deliveredBody, truncated ? 1 : 0, id);
  }

  // The condition is what lets the partial index answer; without it every row is read, at each poll.
  lastChange(): number {
    return (this.stmt('SELECT COALESCE(MAX(changed), 0) AS n FROM messages WHERE changed IS NOT NULL').get() as CountRecord).n;
  }

  changedAfter(change: number, limit: number): Array<{ message: MessageRow; recipients: string[]; change: number }> {
    const recs = this.stmt('SELECT * FROM messages WHERE changed > ? ORDER BY changed ASC LIMIT ?')
      .all(change, limit) as Array<MessageRecord & { changed: number }>;
    return recs.map((r) => ({ message: toMessageRow(r), recipients: this.getDeliveries(r.id).map((d) => d.recipient), change: r.changed }));
  }

  // With by, that handle's own latest ask (sent by it or typed through it):
  // a group thread holds several askers, and each waits on its own question.
  // A reply of a kind that wants an answer is such a question too.
  // A handle that asked nothing there falls back to the thread's latest ask,
  // where only what opens something counts.
  latestAsk(threadId: number, by: string | null = null): MessageRow | null {
    const own = by === null
      ? undefined
      : (this.stmt(
        'SELECT * FROM messages WHERE thread_id = ? AND ((is_reply = 0 AND in_reply_to IS NULL) ' +
        "OR (is_reply = 1 AND kind IN ('question', 'action', 'blocker'))) AND (sender = ? OR via = ?) ORDER BY seq DESC LIMIT 1")
        .get(threadId, by, by) as MessageRecord | undefined);
    const rec = own ?? (this.stmt('SELECT * FROM messages WHERE thread_id = ? AND is_reply = 0 AND in_reply_to IS NULL ORDER BY seq DESC LIMIT 1')
      .get(threadId) as MessageRecord | undefined);
    return rec === undefined ? null : toMessageRow(rec);
  }

  // Most recently active threads first. Participants are the thread's audience,
  // every recipient too where it began with an announcement; first is the body of the opening message. group keeps the
  // threads where some message went to that group; filter is by thread state
  // (open and resolved exclude archived ones). participant wrote or received
  // there, kinds are any of the thread's messages, and text is part of the name
  // or the opening line, or the thread's id. words widens text to the threads
  // where one message contains them all.
  threadList(limit: number, before?: { lastAt: number; threadId: number }, opts: ThreadFilters = {}): Array<{
    threadId: number;
    latestSeq: number;
    lastAt: number;
    messages: number;
    participants: string[];
    firstBody: string;
    firstGroups: string[];
    latestSender: string;
    latestBody: string;
    name: string | null;
    state: 'open' | 'resolved';
    archived: boolean;
    group: string | null;
    parent: number | null;
    waitsFor: string[];
  } & ThreadAbout> {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (opts.group !== undefined) {
      where.push(OWN_OR_ASKED_SQL('m.thread_id'));
      params.push(opts.group, opts.group);
    }
    if (opts.ids !== undefined) {
      where.push('m.thread_id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(opts.ids));
    }
    if (opts.filter !== undefined) {
      where.push(THREAD_FILTER_SQL[opts.filter]);
    }
    if (opts.participant !== undefined) {
      where.push(
        'm.thread_id IN (SELECT thread_id FROM messages WHERE sender = ? UNION ' +
        'SELECT r.thread_id FROM deliveries d JOIN messages r ON r.id = d.message_id WHERE d.recipient = ?)',
      );
      params.push(opts.participant, opts.participant);
    }
    if (opts.kinds !== undefined && opts.kinds.length > 0) {
      where.push('m.thread_id IN (SELECT thread_id FROM messages WHERE kind IN (' + placeholders(opts.kinds.length) + '))');
      params.push(...opts.kinds);
    }
    const said: string[] = [];
    if (opts.text !== undefined) {
      // instr, so nothing in the text is a pattern.
      // shortcut: lower() folds ASCII only; register a function when other alphabets must match in any case.
      const id = /^t?(\d+)$/i.exec(opts.text);
      said.push(
        'm.thread_id IN (SELECT o.thread_id FROM messages o LEFT JOIN threads n ON n.id = o.thread_id WHERE o.seq = 0 AND ' +
        "(instr(lower(n.name), lower(?)) > 0 OR instr(lower(substr(o.body, 1, instr(o.body || char(10), char(10)) - 1)), lower(?)) > 0))" +
        (id === null ? '' : ' OR m.thread_id = ?'),
      );
      params.push(opts.text, opts.text, ...(id === null ? [] : [Number(id[1])]));
      if (opts.titles === true) {
        said.push('m.thread_id IN (' + TITLED_CHAIN_SQL(1) + ')');
        params.push(opts.text.replace(/[A-Z]+/g, (s) => s.toLowerCase()));
      }
    }
    if (opts.words !== undefined) {
      said.push('m.thread_id IN (SELECT w.thread_id FROM messages w WHERE ' + CONTAINS_SQL(opts.words) + ')');
      params.push(...opts.words);
      if (opts.titles === true) {
        said.push('m.thread_id IN (' + TITLED_CHAIN_SQL(opts.words.length) + ')');
        params.push(...opts.words);
      }
    }
    if (said.length > 0) {
      where.push('(' + said.join(' OR ') + ')');
    }
    const having: string[] = [];
    if (before !== undefined) {
      having.push('(last_at < ? OR (last_at = ? AND m.thread_id < ?))');
      params.push(before.lastAt, before.lastAt, before.threadId);
    }
    const recs = this.stmt(
      'SELECT m.thread_id, MAX(m.seq) AS latest_seq, MAX(m.created_at) AS last_at, COUNT(*) AS n, ' +
      THREAD_META_SQL + ' FROM messages m LEFT JOIN threads t ON t.id = m.thread_id ' + PARENT_JOIN_SQL +
      (where.length === 0 ? '' : ' WHERE ' + where.join(' AND ')) +
      ' GROUP BY m.thread_id' + (having.length === 0 ? '' : ' HAVING ' + having.join(' AND ')) +
      ' ORDER BY last_at DESC, m.thread_id DESC LIMIT ?',
    ).all(...params, limit) as Array<{
      thread_id: number; latest_seq: number; last_at: number; n: number;
    } & ThreadRecord>;
    return recs.map((r) => {
      const opening = this.stmt('SELECT body, groups_json, to_all FROM messages WHERE thread_id = ? AND seq = 0').get(r.thread_id) as {
        body: string;
        groups_json: string | null;
        to_all: number;
      };
      const latest = this.stmt('SELECT sender, body FROM messages WHERE thread_id = ? AND seq = ?').get(r.thread_id, r.latest_seq) as {
        sender: string;
        body: string;
      };
      return {
        threadId: r.thread_id,
        latestSeq: r.latest_seq,
        lastAt: r.last_at,
        messages: r.n,
        participants: opening.to_all ? this.threadParticipants(r.thread_id) : this.threadAudience(r.thread_id),
        firstBody: opening.body,
        firstGroups: opening.groups_json === null ? [] : (JSON.parse(opening.groups_json) as string[]),
        latestSender: latest.sender,
        latestBody: latest.body,
        name: r.name,
        state: r.state === 'resolved' ? 'resolved' : 'open',
        archived: r.archived_at !== null,
        group: r.group_name,
        parent: r.parent,
        ...about(r),
        waitsFor: (this.stmt('SELECT DISTINCT d.recipient AS handle ' + WAITING_FROM_SQL + ' WHERE m.thread_id = ? AND ' + WAITING_SQL + ' ORDER BY 1')
          .all(r.thread_id) as HandleRecord[]).map((w) => w.handle),
      };
    });
  }

  // Null for an unknown thread.
  threadMeta(threadId: number): ThreadMeta | null {
    const rec = this.stmt('SELECT ' + THREAD_META_SQL + ' FROM threads t ' + PARENT_JOIN_SQL + ' WHERE t.id = ?')
      .get(threadId) as ThreadRecord | undefined;
    return rec === undefined ? null : toThreadMeta(rec);
  }

  // Applies only the keys present in the patch; null clears a key.
  updateThread(
    threadId: number,
    patch: { name?: string | null; namedBy?: string; state?: 'resolved' | null; stateAt?: number | null; stateBy?: string | null; archivedAt?: number | null },
  ): void {
    const columns: Array<[keyof typeof patch, string]> = [
      ['name', 'name'],
      ['namedBy', 'named_by'],
      ['state', 'state'],
      ['stateAt', 'state_at'],
      ['stateBy', 'state_by'],
      ['archivedAt', 'archived_at'],
    ];
    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    for (const [key, column] of columns) {
      const value = patch[key];
      if (value !== undefined) {
        sets.push(column + ' = ?');
        params.push(value);
      }
    }
    this.stmt('UPDATE threads SET ' + sets.join(', ') + ' WHERE id = ?').run(...params, threadId);
  }

  // What people see of a thread's name; the title and theme are its conversation's.
  titles(threadId: number): { name: string | null; ownName: boolean; title: string | null; theme: string | null; undo: number | null } {
    const rec = this.stmt(
      'SELECT t.name, t.name IS NOT NULL AND t.named_by IN (SELECT handle FROM peers WHERE is_owner = 1) AS own, r.title, r.theme, ' +
      '(SELECT MAX(id) FROM assistant_log l WHERE l.thread_id = r.id AND l.undone_at IS NULL) AS undo ' +
      'FROM (SELECT ? AS id) x LEFT JOIN threads t ON t.id = x.id LEFT JOIN threads r ON r.id = ' + FIRST_PART_SQL.replace('?', 'x.id'),
    ).get(threadId) as { name: string | null; own: number | null; title: string | null; theme: string | null; undo: number | null };
    return { name: rec.name, ownName: rec.own === 1, title: rec.title, theme: rec.theme, undo: rec.undo };
  }

  // Every conversation with a message since then, named by its first part, the one written to last first. Archived parts are left out.
  conversations(sinceMs: number): Array<{ id: number; n: number; lastAt: number; titledN: number | null }> {
    return this.stmt(
      'WITH RECURSIVE c(id, root) AS (SELECT id, id FROM threads WHERE continues IS NULL UNION SELECT t.id, c.root FROM threads t JOIN c ON t.continues = c.id) ' +
      'SELECT c.root AS id, COUNT(*) AS n, MAX(m.created_at) AS lastAt, r.titled_n AS titledN ' +
      'FROM c JOIN messages m ON m.thread_id = c.id JOIN threads t ON t.id = c.id JOIN threads r ON r.id = c.root ' +
      'WHERE t.archived_at IS NULL AND r.direct IS NULL AND r.general IS NULL GROUP BY c.root HAVING lastAt >= ? ORDER BY lastAt DESC, id DESC',
    ).all(sinceMs) as Array<{ id: number; n: number; lastAt: number; titledN: number | null }>;
  }

  // The parts of the conversation that starts here, the first one first. ownName: the owner named it.
  conversationParts(root: number): ConversationPart[] {
    const recs = this.stmt(
      'WITH RECURSIVE c(id) AS (VALUES (?) UNION SELECT t.id FROM threads t JOIN c ON t.continues = c.id) ' +
      'SELECT t.id, t.name, t.group_name, t.filed_by, t.archived_at, t.title, t.titled_n, ' +
      't.name IS NOT NULL AND t.named_by IN (SELECT handle FROM peers WHERE is_owner = 1) AS own FROM threads t JOIN c ON c.id = t.id ORDER BY t.id',
    ).all(root) as Array<{ id: number; name: string | null; group_name: string | null; filed_by: string | null; archived_at: number | null; title: string | null; titled_n: number | null; own: number | null }>;
    return recs.map((r) => ({
      id: r.id, name: r.name, ownName: r.own === 1, group: r.group_name, filedBy: r.filed_by, archived: r.archived_at !== null, title: r.title, titledN: r.titled_n,
    }));
  }

  // The messages of these threads, oldest first. to: nobody for an announcement, which makes nobody take part.
  conversationMessages(threadIds: number[]): Array<{ sender: string; to: string[]; body: string; refs: string[] }> {
    const recs = this.stmt(
      'SELECT sender, body, refs_json, CASE WHEN to_all = 1 THEN \'[]\' ELSE (SELECT json_group_array(recipient) FROM deliveries d WHERE d.message_id = m.id) END AS to_json ' +
      'FROM messages m WHERE thread_id IN (SELECT value FROM json_each(?)) ORDER BY id',
    ).all(JSON.stringify(threadIds)) as Array<{ sender: string; body: string; refs_json: string; to_json: string }>;
    return recs.map((r) => ({ sender: r.sender, body: r.body, to: JSON.parse(r.to_json) as string[], refs: JSON.parse(r.refs_json) as string[] }));
  }

  // The groups that own a thread: a group that only lists sessions is no team. The owner is no member of one:
  // they are in every thread they wrote in, which would tell nothing about whose work it is.
  teams(): Record<string, string[]> {
    const owners = new Set(this.listPeers().filter((p) => p.isOwner).map((p) => p.handle));
    const owning = new Set((this.stmt('SELECT DISTINCT group_name AS handle FROM threads WHERE group_name IS NOT NULL').all() as HandleRecord[]).map((r) => r.handle));
    return Object.fromEntries(this.listGroups().filter((g) => owning.has(g.name)).map((g) => [g.name, g.members.filter((m) => !owners.has(m))]));
  }

  setTitled(threadId: number, n: number): void {
    this.stmt('UPDATE threads SET titled_n = ? WHERE id = ?').run(n, threadId);
  }

  // One change of the assistant's to a conversation, with its log line. group: only where no part has one.
  assistantChange(root: number, change: { at: number; model: string; titleWas: string | null; title: string | null; theme: string | null; group: string | null }): void {
    this.db.transaction(() => {
      this.stmt('UPDATE threads SET title = ?, theme = ? WHERE id = ?').run(change.title, change.theme, root);
      if (change.group !== null) {
        this.setThreadGroup(root, change.group);
      }
      if (change.group !== null || change.title !== change.titleWas) {
        this.stmt('INSERT INTO assistant_log (thread_id, at, model, title_was, title, group_now) VALUES (?, ?, ?, ?, ?, ?)')
          .run(root, change.at, change.model, change.titleWas, change.title, change.group);
      }
    })();
  }

  // Takes back a change and every later one of that conversation, and keeps the assistant away from it for good.
  // A group someone has set since stays. False when there is nothing to take back.
  assistantUndo(id: number, now: number): boolean {
    return this.db.transaction(() => {
      const entry = this.stmt('SELECT thread_id, title_was FROM assistant_log WHERE id = ? AND undone_at IS NULL').get(id) as
        { thread_id: number; title_was: string | null } | undefined;
      if (entry === undefined) {
        return false;
      }
      const root = entry.thread_id;
      this.stmt('UPDATE threads SET title = ?, theme = NULL, titled_n = -1 WHERE id = ?').run(entry.title_was, root);
      const filed = this.stmt('SELECT group_was, group_now FROM assistant_log WHERE thread_id = ? AND id >= ? AND undone_at IS NULL AND group_now IS NOT NULL')
        .get(root, id) as { group_was: string | null; group_now: string } | undefined;
      if (filed !== undefined && this.conversationParts(root).every((p) => p.group === filed.group_now && p.filedBy === null)) {
        this.setThreadGroup(root, filed.group_was);
      }
      this.stmt('UPDATE assistant_log SET undone_at = ? WHERE thread_id = ? AND id >= ? AND undone_at IS NULL').run(now, root, id);
      return true;
    })();
  }

  // Newest first.
  assistantChanges(limit: number): Array<Omit<AssistantChange, 'label'>> {
    return this.stmt(
      'SELECT id, thread_id AS threadId, at, model, title_was AS titleWas, title, group_was AS groupWas, group_now AS groupNow, undone_at AS undoneAt ' +
      'FROM assistant_log ORDER BY id DESC LIMIT ?',
    ).all(limit) as Array<Omit<AssistantChange, 'label'>>;
  }

  assistantCall(call: { at: number; provider: string; model: string; threads: number; tokens: number; ms: number; error: string | null }): void {
    this.stmt('INSERT INTO assistant_calls (at, provider, model, threads, tokens, ms, error) VALUES (@at, @provider, @model, @threads, @tokens, @ms, @error)').run(call);
  }

  // Since then, over the calls that are not local: what they took, and the largest one.
  assistantUsed(sinceMs: number): { used: number; largest: number } {
    const models = this.stmt('SELECT provider, model, SUM(tokens) AS used, MAX(tokens) AS largest FROM assistant_calls WHERE at >= ? GROUP BY provider, model')
      .all(sinceMs) as Array<{ provider: string; model: string; used: number; largest: number }>;
    const paid = models.filter((m) => !isLocal(m.provider, m.model));
    return { used: paid.reduce((sum, m) => sum + m.used, 0), largest: Math.max(0, ...paid.map((m) => m.largest)) };
  }

  assistantError(): { at: number; provider: Provider; model: string; message: string } | null {
    const rec = this.stmt('SELECT at, provider, model, error AS message FROM assistant_calls WHERE error IS NOT NULL ORDER BY id DESC LIMIT 1').get();
    return (rec as { at: number; provider: Provider; model: string; message: string } | undefined) ?? null;
  }

  assistantSpent(fromMs: number, toMs: number): Array<{ at: number; model: string; tokens: number }> {
    return this.stmt('SELECT at, model, tokens FROM assistant_calls WHERE at >= ? AND at < ? ORDER BY id').all(fromMs, toMs) as Array<{ at: number; model: string; tokens: number }>;
  }

  private addRefs(messageId: number, body: string): void {
    for (const hash of [...new Set(body.match(HASH_LIKE))].slice(0, HASHES_A_MESSAGE)) {
      const found = this.stmt("SELECT DISTINCT sha FROM commits WHERE sha >= ? AND sha < ? || 'g' LIMIT 2").all(hash, hash) as Array<{ sha: string }>;
      this.stmt('INSERT OR IGNORE INTO commit_refs (hash, message_id, sha) VALUES (?, ?, ?)').run(hash, messageId, found.length > 1 ? '' : (found[0]?.sha ?? null));
    }
  }

  // The hashes of the next messages from since on, after this id. The last id looked at, null when there is no more.
  fillRefs(sinceMs: number, afterId: number, limit: number): number | null {
    const rows = this.stmt('SELECT id, body FROM messages WHERE id > ? AND created_at >= ? ORDER BY id LIMIT ?').all(afterId, sinceMs, limit) as Array<{ id: number; body: string }>;
    this.db.transaction(() => rows.forEach((r) => this.addRefs(r.id, r.body)))();
    return rows.length < limit ? null : rows.at(-1)!.id;
  }

  // Hashes of messages since then, in open threads the handle wrote or received in, that no known commit starts with.
  // Newest messages first; wanted says which still count, and the first hundred end the search.
  askHashes(handle: string, sinceMs: number, wanted: (hash: string) => boolean): string[] {
    const rows = this.stmt(
      // CROSS JOIN: the messages are walked from the newest, so nothing is sorted and the walk can stop.
      'SELECT r.hash FROM messages m CROSS JOIN commit_refs r ON r.message_id = m.id LEFT JOIN threads t ON t.id = m.thread_id ' +
      'WHERE m.created_at >= @sinceMs AND r.sha IS NULL AND t.state IS NULL AND t.archived_at IS NULL ' +
      'AND +m.thread_id IN (SELECT thread_id FROM messages WHERE sender = @handle ' +
      'UNION SELECT x.thread_id FROM deliveries d JOIN messages x ON x.id = d.message_id WHERE d.recipient = @handle AND x.to_all = 0) ' +
      'ORDER BY m.id DESC',
    ).iterate({ handle, sinceMs }) as IterableIterator<{ hash: string }>;
    const seen = new Set<string>();
    const found: string[] = [];
    for (const { hash } of rows) {
      if (seen.has(hash)) continue;
      seen.add(hash);
      if (wanted(hash) && found.push(hash) === WORK_HASHES_MAX) break;
    }
    return found;
  }

  workedAt(sessionId: number): number | null {
    return (this.stmt('SELECT worked_at FROM sessions WHERE id = ?').get(sessionId) as { worked_at: number | null }).worked_at;
  }

  setWorkedAt(sessionId: number, at: number): void {
    this.stmt('UPDATE sessions SET worked_at = ? WHERE id = ?').run(at, sessionId);
  }

  // What follows from the sha stays as it was first said; what a checkpoint says is added where it was empty.
  saveCommits(commits: WorkCommit[], machine: string | null): void {
    this.db.transaction(() => {
      for (const c of commits) {
        this.stmt(
          'INSERT INTO commits (repo, sha, title, at, branch, files_json, files_n, checkpoint, fresh, cached, machine, github) ' +
          'VALUES (@repo, @sha, @title, @at, @branch, @files, @filesTotal, @checkpoint, @fresh, @cached, @machine, @github) ' +
          'ON CONFLICT (repo, sha) DO UPDATE SET branch = coalesce(branch, excluded.branch), checkpoint = coalesce(checkpoint, excluded.checkpoint), ' +
          'fresh = coalesce(fresh, excluded.fresh), cached = coalesce(cached, excluded.cached)',
        ).run({
          repo: c.repo, sha: c.sha, title: c.title, at: c.at, branch: c.branch, files: JSON.stringify(c.files), filesTotal: c.filesTotal,
          checkpoint: c.checkpoint, fresh: c.fresh, cached: c.cached, machine, github: c.github ? 1 : null,
        });
        for (const session of c.sessions) {
          this.stmt('INSERT OR IGNORE INTO commit_sessions (repo, sha, cli_session_id) VALUES (?, ?, ?)').run(c.repo, c.sha, session);
        }
        // The hashes that are the start of this one. A second commit with the same start takes it from both.
        const starts = JSON.stringify(Array.from({ length: c.sha.length - 6 }, (_, i) => c.sha.slice(0, i + 7)));
        this.stmt("UPDATE commit_refs SET sha = CASE WHEN sha IS NULL THEN @sha ELSE '' END WHERE hash IN (SELECT value FROM json_each(@starts)) AND sha IS NOT @sha")
          .run({ sha: c.sha, starts });
      }
    })();
  }

  private commitRows(where: string, ...args: unknown[]): StoredCommit[] {
    const rows = this.stmt('SELECT * FROM commits c WHERE ' + where + ' ORDER BY c.at DESC, c.sha').all(...args) as CommitRecord[];
    return rows.map((r) => ({
      repo: r.repo, sha: r.sha, title: r.title, at: r.at, branch: r.branch, files: JSON.parse(r.files_json) as string[], filesTotal: r.files_n,
      checkpoint: r.checkpoint, fresh: r.fresh, cached: r.cached, ...(r.github === 1 ? { github: true as const } : {}),
    }));
  }

  commit(repo: string, sha: string): StoredCommit | null {
    return this.commitRows('c.repo = ? AND c.sha = ?', repo, sha)[0] ?? null;
  }

  // Those a rebase or an amend made of one another: the same checkpoint and title. Newest first.
  commitVersions(c: StoredCommit): StoredCommit[] {
    return c.checkpoint === null ? [c] : this.commitRows('c.repo = ? AND c.checkpoint = ? AND c.title = ?', c.repo, c.checkpoint, c.title);
  }

  commitsByHash(hash: string): CommitKey[] {
    return this.stmt('SELECT ' + KEY_COLUMNS + " FROM commits c WHERE c.sha >= ? AND c.sha < ? || 'g' ORDER BY c.at DESC, c.sha").all(hash, hash) as CommitKey[];
  }

  // Whatever the case of the repository's name: a copy of it can have been fetched under another.
  commitsOfBranch(repo: string, branch: string): CommitKey[] {
    return this.stmt('SELECT ' + KEY_COLUMNS + ' FROM commits c WHERE lower(c.repo) = lower(?) AND c.branch = ? ORDER BY c.at DESC, c.sha').all(repo, branch) as CommitKey[];
  }

  // The newest first, one at a time: the caller stops when it has enough.
  commitsOfHandle(handle: string): IterableIterator<CommitKey> {
    return this.stmt(
      'SELECT ' + KEY_COLUMNS + ' FROM sessions s JOIN commit_sessions cs ON cs.cli_session_id = s.cli_session_id ' +
      'JOIN commits c ON c.repo = cs.repo AND c.sha = cs.sha WHERE s.handle = ? ORDER BY c.at DESC, c.sha',
    ).iterate(handle) as IterableIterator<CommitKey>;
  }

  // First those a message of the conversation names, then those a session made while it took part in it (which may
  // repeat a named one). Both newest first.
  *commitsOfThread(threadId: number): Iterable<CommitKey> {
    const memo = threadMemo();
    const conversation = this.talks(memo).get(threadId);
    if (conversation === undefined) return;
    const parts = JSON.stringify(conversation.parts);
    const named = this.stmt(
      'SELECT ' + KEY_COLUMNS + ' FROM commits c WHERE c.sha IN (SELECT r.sha FROM messages m CROSS JOIN commit_refs r ON r.message_id = m.id ' +
      "WHERE r.sha != '' AND m.thread_id IN (SELECT value FROM json_each(?))) ORDER BY c.at DESC, c.sha",
    ).iterate(parts) as IterableIterator<CommitKey>;
    for (const row of named) yield { ...row, named: true as const };
    // Only those who made a commit are asked for: a long thread has far more messages than sessions have commits.
    const committers = this.stmt(
      'SELECT DISTINCT s.handle FROM (SELECT DISTINCT cli_session_id FROM commit_sessions) cs JOIN sessions s ON s.cli_session_id = cs.cli_session_id',
    ).all() as Array<{ handle: string }>;
    const spans = committers.flatMap(({ handle }) => {
      const span = this.spanIn(conversation, handle, memo);
      return span === null ? [] : [[handle, span.first, span.last + MADE_AFTER_MS]];
    });
    // The commits are walked from the newest and the caller stops when it has enough.
    yield* this.stmt(
      'WITH p(handle, first, last) AS (SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?)) ' +
      'SELECT ' + KEY_COLUMNS + ' FROM commits c WHERE EXISTS (SELECT 1 FROM commit_sessions cs JOIN sessions s ON s.cli_session_id = cs.cli_session_id ' +
      'JOIN p ON p.handle = s.handle WHERE cs.repo = c.repo AND cs.sha = c.sha AND c.at BETWEEN p.first AND p.last) ' +
      'ORDER BY c.at DESC, c.sha',
    ).iterate(JSON.stringify(spans)) as IterableIterator<CommitKey>;
  }

  private talks(memo: ThreadMemo): Map<number, Conversation> {
    if (memo.conversations === undefined) {
      const rows = this.stmt(
        'SELECT t.id, t.continues, MIN(m.created_at) AS first, MAX(m.created_at) AS last FROM threads t JOIN messages m ON m.thread_id = t.id GROUP BY t.id ORDER BY t.id',
      ).all() as Array<{ id: number; continues: number | null; first: number; last: number }>;
      memo.conversations = new Map();
      // By id, so a part comes after the one it goes on from.
      for (const row of rows) {
        const whole = (row.continues === null ? undefined : memo.conversations.get(row.continues)) ?? { parts: [], first: row.first, last: row.last };
        whole.parts.push(row.id);
        whole.first = Math.min(whole.first, row.first);
        whole.last = Math.max(whole.last, row.last);
        memo.conversations.set(row.id, whole);
      }
    }
    return memo.conversations;
  }

  // From when to when the handle wrote or received there; an announcement to all takes nobody in. Each part is
  // walked from its ends, so someone who takes part is found at once.
  private spanIn(conversation: Conversation, handle: string, memo: ThreadMemo): Span | null {
    const key = String(conversation.parts[0]) + ' ' + handle;
    let span = memo.spans.get(key);
    if (span === undefined) {
      const end = (part: number, order: string): number | undefined => (this.stmt(
        'SELECT m.created_at AS at FROM messages m WHERE m.thread_id = @part AND (m.sender = @handle OR (m.to_all = 0 AND ' +
        'EXISTS (SELECT 1 FROM deliveries d WHERE d.message_id = m.id AND d.recipient = @handle))) ORDER BY m.seq ' + order + ' LIMIT 1',
      ).get({ part, handle }) as { at: number } | undefined)?.at;
      span = null;
      for (const part of conversation.parts) {
        const first = end(part, 'ASC');
        if (first === undefined) continue;
        const last = end(part, 'DESC')!;
        span = span === null ? { first, last } : { first: Math.min(span.first, first), last: Math.max(span.last, last) };
      }
      memo.spans.set(key, span);
    }
    return span;
  }

  // The parts of the conversations a message of which names the commit (named), or a session of it was in when it was made.
  commitThreads(c: { sha: string; at: number }, handles: string[], memo: ThreadMemo): Array<{ threadId: number; named: boolean }> {
    const talks = this.talks(memo);
    const naming = new Set(this.refsTo(c.sha).map((r) => talks.get(r.threadId)!));
    const listing = new Set(naming);
    // Only a conversation that was going on then can have had a session in it.
    for (const conversation of new Set(talks.values())) {
      if (c.at < conversation.first || c.at > conversation.last + MADE_AFTER_MS || listing.has(conversation)) continue;
      if (handles.some((handle) => {
        const span = this.spanIn(conversation, handle, memo);
        return span !== null && c.at >= span.first && c.at <= span.last + MADE_AFTER_MS;
      })) listing.add(conversation);
    }
    return [...listing].flatMap((conversation) => conversation.parts).sort((a, b) => a - b).map((threadId) => ({ threadId, named: naming.has(talks.get(threadId)!) }));
  }

  // The messages that name a commit.
  refsTo(sha: string): Array<{ messageId: number; threadId: number }> {
    return this.stmt(
      'SELECT DISTINCT m.id AS messageId, m.thread_id AS threadId FROM commit_refs r JOIN messages m ON m.id = r.message_id ' +
      "WHERE r.sha = ? AND r.sha != '' ORDER BY m.id",
    ).all(sha) as Array<{ messageId: number; threadId: number }>;
  }

  // The AGREE and DISAGREE messages that are one of these or answer one, oldest first.
  verdictsOn(messageIds: number[]): Array<{ sender: string; verdict: 'agree' | 'disagree'; threadId: number; messageId: number; at: number; inReplyTo: number | null }> {
    return this.stmt(
      'SELECT sender, verdict, thread_id AS threadId, id AS messageId, created_at AS at, in_reply_to AS inReplyTo FROM messages ' +
      "WHERE verdict IN ('agree', 'disagree') AND id IN (SELECT value FROM json_each(@ids) UNION " +
      'SELECT id FROM messages WHERE in_reply_to IN (SELECT value FROM json_each(@ids))) ORDER BY id',
    ).all({ ids: JSON.stringify(messageIds) }) as ReturnType<Store['verdictsOn']>;
  }

  // How many different commits a message names; versions of one count once.
  commitsNamed(messageId: number): number {
    return (this.stmt(
      'SELECT COUNT(DISTINCT c.repo || char(10) || coalesce(c.checkpoint || c.title, c.sha)) AS n FROM commit_refs r ' +
      'JOIN commits c ON c.sha = r.sha WHERE r.message_id = ?',
    ).get(messageId) as { n: number }).n;
  }

  // The handles of the sessions a commit's checkpoint names, and the folders of those on the broker's own machine.
  commitSessions(shas: Array<{ repo: string; sha: string }>): { handles: string[]; folders: string[] } {
    const rows = shas.flatMap((c) => this.stmt(
      'SELECT s.handle, s.cwd, s.host_machine AS machine FROM commit_sessions cs JOIN sessions s ON s.cli_session_id = cs.cli_session_id ' +
      'WHERE cs.repo = ? AND cs.sha = ? ORDER BY s.handle',
    ).all(c.repo, c.sha) as Array<{ handle: string; cwd: string | null; machine: string | null }>);
    return {
      handles: [...new Set(rows.map((r) => r.handle))],
      folders: [...new Set(rows.flatMap((r) => (r.machine === null && r.cwd !== null ? [r.cwd] : [])))],
    };
  }

  // The handle each of these sessions had last, by the id its CLI gave it.
  handlesOf(ids: string[]): Record<string, string> {
    const rows = this.stmt('SELECT cli_session_id AS id, handle FROM sessions WHERE cli_session_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at, id').all(JSON.stringify(ids)) as Array<{ id: string; handle: string }>;
    return Object.fromEntries(rows.map((r) => [r.id, r.handle]));
  }

  commitCount(): number {
    return (this.stmt('SELECT COUNT(*) AS n FROM commits').get() as { n: number }).n;
  }

  // Folders on the broker's own machine of sessions that reported commits, the latest first.
  workedFolders(): string[] {
    const rows = this.stmt('SELECT cwd FROM sessions WHERE worked_at IS NOT NULL AND host_machine IS NULL AND cwd IS NOT NULL GROUP BY cwd ORDER BY MAX(worked_at) DESC LIMIT 12').all() as Array<{ cwd: string }>;
    return rows.map((r) => r.cwd);
  }

  // The newest first.
  commitRepos(): string[] {
    return (this.stmt('SELECT repo FROM commits GROUP BY repo ORDER BY MAX(at) DESC, repo').all() as Array<{ repo: string }>).map((r) => r.repo);
  }

  openPoints(repo: string, sha: string): OpenPoints | null {
    const rec = this.stmt('SELECT model, at, text_json, tokens FROM commit_open WHERE repo = ? AND sha = ?')
      .get(repo, sha) as { model: string; at: number; text_json: string; tokens: number } | undefined;
    return rec === undefined ? null : { model: rec.model, at: rec.at, tokens: rec.tokens, ...(JSON.parse(rec.text_json) as Pick<OpenPoints, 'open' | 'dropped'>) };
  }

  saveOpenPoints(repo: string, sha: string, points: OpenPoints): void {
    const { model, at, tokens, open, dropped } = points;
    this.stmt('INSERT OR REPLACE INTO commit_open (repo, sha, model, at, text_json, tokens) VALUES (?, ?, ?, ?, ?, ?)')
      .run(repo, sha, model, at, JSON.stringify({ open, dropped }), tokens);
  }

  // root: the conversation in a channel or a general thread, else 0.
  openQuestions(sessionId: number): Array<{ threadId: number; root: number; messageId: number; fresh: boolean; window: boolean; loose: boolean }> {
    const recs = this.stmt('SELECT thread_id, root, message_id, fresh, window, loose FROM open_questions WHERE session_id = ? ORDER BY message_id')
      .all(sessionId) as Array<{ thread_id: number; root: number; message_id: number; fresh: number; window: number; loose: number }>;
    return recs.map((r) => ({ threadId: r.thread_id, root: r.root, messageId: r.message_id, fresh: r.fresh === 1, window: r.window === 1, loose: r.loose === 1 }));
  }

  putOpenQuestion(sessionId: number, threadId: number, messageId: number, window: boolean, loose: boolean): void {
    this.stmt(
      'INSERT OR REPLACE INTO open_questions (session_id, thread_id, root, message_id, fresh, window, loose) VALUES (?, ?, ' +
      'coalesce((SELECT m.root FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ? AND ' + CONV_SQL + '), 0), ?, 1, ?, ?)',
    ).run(sessionId, threadId, messageId, messageId, window ? 1 : 0, loose ? 1 : 0);
  }

  lastMessageId(): number {
    return (this.stmt('SELECT MAX(id) AS n FROM messages').get() as { n: number | null }).n ?? 0;
  }

  // The last message the sender sent after that one.
  lastSentSince(sender: string, after: number): MessageRow | null {
    const rec = this.stmt('SELECT * FROM messages WHERE id > ? AND sender = ? ORDER BY id DESC LIMIT 1').get(after, sender) as MessageRecord | undefined;
    return rec === undefined ? null : toMessageRow(rec);
  }

  // Both changed for a page that shows them.
  unjoin(messageId: number, joins: number): void {
    this.stmt('UPDATE messages SET joins = NULL WHERE id = ?').run(messageId);
    for (const id of [joins, messageId]) {
      this.stmt('UPDATE messages SET changed = (SELECT COALESCE(MAX(changed), 0) + 1 FROM messages WHERE changed IS NOT NULL) WHERE id = ?').run(id);
    }
  }

  setJoins(messageId: number, joins: number): void {
    this.stmt('UPDATE messages SET joins = ? WHERE id = ?').run(joins, messageId);
  }

  // What each of these messages took in, for those that did.
  joinsOf(ids: number[]): Map<number, number> {
    const rows = this.stmt('SELECT id, joins FROM messages WHERE joins IS NOT NULL AND id IN (SELECT value FROM json_each(?))')
      .all(JSON.stringify(ids)) as Array<{ id: number; joins: number }>;
    return new Map(rows.map((r) => [r.id, r.joins]));
  }

  dropOpenQuestion(sessionId: number, threadId: number, root = 0): void {
    this.stmt('DELETE FROM open_questions WHERE session_id = ? AND thread_id = ? AND root = ?').run(sessionId, threadId, root);
  }

  // The next turn began: what is open was copied in an earlier one.
  turnOver(sessionId: number): void {
    this.stmt('UPDATE open_questions SET fresh = 0 WHERE session_id = ?').run(sessionId);
  }

  toldSeq(handle: string, threadId: number): number | null {
    const rec = this.stmt('SELECT seq FROM told WHERE handle = ? AND thread_id = ?').get(handle, threadId) as { seq: number } | undefined;
    return rec === undefined ? null : rec.seq;
  }

  // A mark only moves forward.
  sawThread(handle: string, threadId: number, seq: number): void {
    this.stmt('INSERT INTO told (handle, thread_id, seq) VALUES (?, ?, ?) ON CONFLICT (handle, thread_id) DO UPDATE SET seq = MAX(seq, excluded.seq)')
      .run(handle, threadId, seq);
  }

  // Whoever writes in a thread or is sent something there hears of what comes after it. The owner has no marks.
  private markFirst(handle: string, messageId: number): void {
    this.stmt(
      'INSERT OR IGNORE INTO told (handle, thread_id, seq) SELECT ?, thread_id, seq FROM messages WHERE id = ? ' +
      'AND NOT EXISTS (SELECT 1 FROM peers WHERE handle = ? AND is_owner = 1)',
    ).run(handle, messageId, handle);
  }

  // Replies since sinceMs that the handle did not get and was not told of, newest first. CROSS JOIN and +:
  // by the index on recent replies, never whole threads or the whole table. In a channel or a general thread, only
  // those of conversations it wrote or received in.
  unheardReplies(handle: string, sinceMs: number): MessageRow[] {
    const recs = this.stmt(
      'SELECT m.* FROM messages m CROSS JOIN told s ON s.handle = ? AND s.thread_id = m.thread_id AND m.seq > s.seq ' +
      'WHERE m.in_reply_to IS NOT NULL AND m.created_at >= ? AND m.sender <> ? ' +
      'AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.message_id = m.id AND d.recipient = ?) ' +
      'AND NOT EXISTS (SELECT 1 FROM threads t WHERE t.id = m.thread_id AND ' + CONV_SQL + ' AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.root = m.root ' +
      'AND (x.sender = ? OR EXISTS (SELECT 1 FROM deliveries y WHERE y.message_id = x.id AND y.recipient = ?)))) ' +
      'ORDER BY +m.id DESC',
    ).all(handle, sinceMs, handle, handle, handle, handle) as MessageRecord[];
    return recs.map(toMessageRow);
  }

  // Who is out of the thread, and whether the owner removed them.
  leftThread(threadId: number): Map<string, boolean> {
    const recs = this.stmt('SELECT handle, removed FROM thread_left WHERE thread_id = ' + FIRST_PART_SQL + ' ORDER BY handle')
      .all(threadId) as Array<{ handle: string; removed: number }>;
    return new Map(recs.map((r) => [r.handle, r.removed === 1]));
  }

  // removed null: back in.
  setLeft(threadId: number, handle: string, removed: boolean | null): void {
    if (removed === null) {
      this.stmt('DELETE FROM thread_left WHERE thread_id = ' + FIRST_PART_SQL + ' AND handle = ?').run(threadId, handle);
    } else {
      this.stmt('INSERT INTO thread_left (thread_id, handle, removed) VALUES (' + FIRST_PART_SQL + ', ?, ?)').run(threadId, handle, removed ? 1 : 0);
    }
  }

  // Who closing a thread is news to: whoever wrote in it, and whoever got more than an announcement.
  threadAudience(threadId: number): string[] {
    const recs = this.stmt(
      'SELECT sender AS handle FROM messages WHERE thread_id = ? UNION ' +
      'SELECT d.recipient FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE m.thread_id = ? AND m.to_all = 0 ORDER BY 1',
    ).all(threadId, threadId) as HandleRecord[];
    const left = this.leftThread(threadId);
    return recs.map((r) => r.handle).filter((h) => !left.has(h));
  }

  // Everyone who wrote in a thread that began with an announcement; none in any other.
  announcedWriters(threadId: number): string[] {
    const recs = this.stmt(
      'SELECT DISTINCT sender AS handle FROM messages WHERE thread_id = ? AND ' +
      'EXISTS (SELECT 1 FROM messages o WHERE o.thread_id = ? AND o.seq = 0 AND o.to_all = 1) ORDER BY 1',
    ).all(threadId, threadId) as HandleRecord[];
    return recs.map((r) => r.handle);
  }

  // Every sender and recipient of the thread.
  threadParticipants(threadId: number): string[] {
    const recs = this.stmt(
      'SELECT sender AS handle FROM messages WHERE thread_id = ? UNION ' +
      'SELECT d.recipient FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE m.thread_id = ? ORDER BY 1',
    ).all(threadId, threadId) as HandleRecord[];
    const left = this.leftThread(threadId);
    return recs.map((r) => r.handle).filter((h) => !left.has(h));
  }

  // Ids of the thread's messages that still wait unread on the handle.
  threadUnreadIds(threadId: number, handle: string): number[] {
    const recs = this.stmt(
      'SELECT m.id FROM messages m JOIN deliveries d ON d.message_id = m.id ' +
      'WHERE m.thread_id = ? AND d.recipient = ? AND d.state IN ' + UNREAD_STATES_SQL + ' ORDER BY m.id ASC',
    ).all(threadId, handle) as Array<{ id: number }>;
    return recs.map((r) => r.id);
  }

  // How many messages of the thread reached the handle in one of these states.
  threadDeliveryCount(threadId: number, handle: string, states: string[]): number {
    const rec = this.stmt(
      'SELECT COUNT(*) AS n FROM deliveries d JOIN messages m ON m.id = d.message_id ' +
      'WHERE m.thread_id = ? AND d.recipient = ? AND d.state IN (SELECT value FROM json_each(?))',
    ).get(threadId, handle, JSON.stringify(states)) as CountRecord;
    return rec.n;
  }

  threadKinds(threadId: number): string[] {
    const recs = this.stmt('SELECT DISTINCT kind FROM messages WHERE thread_id = ? AND kind IS NOT NULL').all(threadId) as Array<{ kind: string }>;
    return recs.map((r) => r.kind);
  }

  // Every reference in the thread, once, the newest message's first.
  threadReferences(threadId: number, limit: number): string[] {
    const recs = this.stmt(
      'SELECT j.value AS ref, MAX(m.seq) AS seq, j.key AS at FROM messages m, json_each(m.refs_json) j ' +
      'WHERE m.thread_id = ? GROUP BY j.value ORDER BY seq DESC, at ASC LIMIT ?',
    ).all(threadId, limit) as Array<{ ref: string }>;
    return recs.map((r) => r.ref);
  }

  messageById(id: number): MessageRow | null {
    const rec = this.stmt('SELECT * FROM messages WHERE id = ?').get(id) as MessageRecord | undefined;
    return rec === undefined ? null : toMessageRow(rec);
  }

  messageCount(threadId: number): number {
    const rec = this.stmt('SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?').get(threadId) as
      | CountRecord
      | undefined;
    return rec === undefined ? 0 : rec.n;
  }

  markDelivered(messageId: number, recipient: string, now: number): void {
    // The one rule: a reply needs no answer, so once delivered it is read.
    this.stmt(
      "UPDATE deliveries SET delivered_at = ?, " +
      "state = CASE WHEN (SELECT is_reply FROM messages WHERE id = message_id) = 1 THEN 'acknowledged' ELSE 'delivered' END, " +
      "acked_at = CASE WHEN (SELECT is_reply FROM messages WHERE id = message_id) = 1 THEN ? ELSE acked_at END " +
      "WHERE message_id = ? AND recipient = ?",
    ).run(now, now, messageId, recipient);
  }

  markAcked(messageId: number, recipient: string, now: number): void {
    this.stmt("UPDATE deliveries SET state = 'acknowledged', acked_at = ? WHERE message_id = ? AND recipient = ?")
      .run(now, messageId, recipient);
  }

  // An acknowledged delivery goes back to queued; false where it is in another state.
  unread(messageId: number, recipient: string): boolean {
    return this.stmt("UPDATE deliveries SET state = 'queued', sent_at = NULL, delivered_at = NULL, acked_at = NULL " +
      "WHERE message_id = ? AND recipient = ? AND state = 'acknowledged'").run(messageId, recipient).changes === 1;
  }

  markReplied(messageId: number, recipient: string, now: number, latencyMs: number): void {
    this.stmt(
      "UPDATE deliveries SET state = 'replied', replied_at = ?, latency_ms = ? WHERE message_id = ? AND recipient = ?",
    ).run(now, latencyMs, messageId, recipient);
  }

  // Messages delivered to this handle. unreadTotal is the handle-wide count
  // of unread deliveries; grouping into threads is the caller's job.
  inboxFor(handle: string, unreadOnly: boolean): { messages: MessageRow[]; unreadTotal: number } {
    const unreadTotal = this.deliveryStatesForRecipient(handle, ['queued', 'sent', 'delivered']);
    const sql =
      'SELECT m.* FROM messages m JOIN deliveries d ON d.message_id = m.id WHERE d.recipient = ?' +
      (unreadOnly ? ' AND d.state IN ' + UNREAD_STATES_SQL : '') +
      ' ORDER BY m.created_at ASC, m.id ASC';
    const recs = this.stmt(sql).all(handle) as MessageRecord[];
    return { messages: recs.map(toMessageRow), unreadTotal };
  }

  // Per conversation, the newest message that waits for the owner. In a channel or a general thread a conversation is
  // one root, keyed -root; elsewhere the thread, keyed by its first part.
  waitingOwner(owner: string): Waiting[] {
    // With MAX() the other columns are those of that row.
    const rows = this.stmt(
      'SELECT CASE WHEN ' + CONV_SQL + ' THEN -m.root ELSE ' + FIRST_PART_SQL.replace('?', 'm.thread_id') + ' END AS conversation, ' +
      'CASE WHEN ' + CONV_SQL + ' THEN m.root END AS root, m.thread_id AS threadId, MAX(m.id) AS id, m.sender, ' +
      't.group_name AS "group", m.body, m.created_at AS createdAt ' +
      WAITING_FROM_SQL + ' WHERE d.recipient = ? AND ' + WAITING_SQL + ' GROUP BY 1 ORDER BY 1',
    ).all(owner) as Array<Omit<Waiting, 'root'> & { root: number | null }>;
    return rows.map(({ root, ...w }) => (root === null ? w : { ...w, root }));
  }

  ntfySent(conversation: number): Sent | null {
    return (this.stmt('SELECT conversation, message_id AS messageId, topic, at FROM ntfy_sent WHERE conversation = ?').get(conversation) as Sent | undefined) ?? null;
  }

  ntfyStanding(): Sent[] {
    return this.stmt("SELECT conversation, message_id AS messageId, topic, at FROM ntfy_sent WHERE topic != ''").all() as Sent[];
  }

  ntfyNote(conversation: number, messageId: number, topic: string, at: number): void {
    this.stmt('INSERT OR REPLACE INTO ntfy_sent (conversation, message_id, topic, at) VALUES (?, ?, ?, ?)').run(conversation, messageId, topic, at);
  }

  // Message 0: what still waits there, or waits again, is to be told once more.
  ntfyCleared(conversation: number): void {
    this.stmt("UPDATE ntfy_sent SET topic = '', message_id = 0 WHERE conversation = ?").run(conversation);
  }

  // Returns only the requested messages that also have a delivery row for
  // this recipient, so a peer cannot read messages it was not addressed in.
  readMessages(handle: string, ids: number[]): MessageRow[] {
    if (ids.length === 0) {
      return [];
    }
    // The SQL text varies with the id count, so it is not cached.
    const recs = this.db.prepare(
      'SELECT m.* FROM messages m JOIN deliveries d ON d.message_id = m.id ' +
      'WHERE d.recipient = ? AND m.id IN (' + placeholders(ids.length) + ') ORDER BY m.id ASC',
    ).all(handle, ...ids) as MessageRecord[];
    return recs.map(toMessageRow);
  }

  replyLatencies(handle: string): number[] {
    const recs = this.stmt('SELECT latency_ms FROM deliveries WHERE recipient = ? AND latency_ms IS NOT NULL')
      .all(handle) as LatencyRecord[];
    return recs.map((r) => r.latency_ms).filter((v): v is number => v !== null);
  }

  // Queued push-mode messages for this recipient, newest first. A sent
  // delivery already left through a transport, so pulling it again would
  // put it in the session's context twice.
  pendingPushFor(handle: string, limit: number): { message: MessageRow }[] {
    const recs = this.stmt(
      "SELECT m.* FROM messages m JOIN deliveries d ON d.message_id = m.id " +
      "WHERE d.recipient = ? AND d.state = 'queued' AND m.mode = 'push' " +
      'ORDER BY m.created_at DESC, m.id DESC LIMIT ?',
    ).all(handle, limit) as MessageRecord[];
    return recs.map((r) => ({ message: toMessageRow(r) }));
  }

  // Queued notify-mode messages for this recipient created at or after sinceMs, oldest first.
  pendingNotifyFor(handle: string, limit: number, sinceMs: number): MessageRow[] {
    const recs = this.stmt(
      "SELECT m.* FROM messages m JOIN deliveries d ON d.message_id = m.id " +
      "WHERE d.recipient = ? AND d.state = 'queued' AND m.mode = 'notify' AND m.created_at >= ? " +
      'ORDER BY m.created_at ASC, m.id ASC LIMIT ?',
    ).all(handle, sinceMs, limit) as MessageRecord[];
    return recs.map(toMessageRow);
  }

  deliveryStatesForRecipient(recipient: string, states: string[]): number {
    if (states.length === 0) {
      return 0;
    }
    const rec = this.stmt(
      'SELECT COUNT(*) AS n FROM deliveries WHERE recipient = ? AND state IN (' + placeholders(states.length) + ')',
    ).get(recipient, ...states) as CountRecord | undefined;
    return rec === undefined ? 0 : rec.n;
  }

  // Unread messages that ask for something: all but the kinds that only inform.
  unansweredFor(recipient: string): number {
    const rec = this.stmt(
      'SELECT COUNT(*) AS n FROM deliveries d JOIN messages m ON m.id = d.message_id ' +
      'WHERE d.recipient = ? AND d.state IN ' + UNREAD_STATES_SQL +
      ' AND m.to_all = 0 AND (m.kind IS NULL OR m.kind NOT IN (' + placeholders(CARD_KINDS.length) + '))',
    ).get(recipient, ...CARD_KINDS) as CountRecord;
    return rec.n;
  }

  // Who waits, by the one rule of the waiting filter, for what was sent in the
  // window. One row per recipient, oldest first.
  unanswered(sinceMs: number, beforeMs: number): Array<{ from: string; on: string; messageId: number; threadId: number; since: number }> {
    return this.stmt(
      'SELECT m.sender AS "from", d.recipient AS "on", m.id AS messageId, m.thread_id AS threadId, m.created_at AS since ' +
      WAITING_FROM_SQL + ' WHERE m.created_at >= ? AND m.created_at < ? AND ' + WAITING_SQL + ' ORDER BY m.created_at, m.id, d.recipient',
    ).all(sinceMs, beforeMs) as Array<{ from: string; on: string; messageId: number; threadId: number; since: number }>;
  }

  seenBy(handle: string): SeenRow[] {
    return this.stmt(SEEN_SQL).all(handle, handle) as SeenRow[];
  }

  // Every part of a thread's conversation.
  threadParts(threadId: number): number[] {
    return (this.stmt('SELECT id FROM threads WHERE id IN ' + PARTS_SQL).all(threadId) as Array<{ id: number }>).map((t) => t.id);
  }

  groupThreads(group: string): number[] {
    return (this.stmt(GROUP_THREADS_SQL).all(group) as Array<{ id: number }>).map((t) => t.id);
  }

  // From the first to the last message of these threads, nulls without one.
  threadsSpan(threadIds: number[]): { first: number | null; last: number | null } {
    return this.stmt('SELECT MIN(created_at) AS first, MAX(created_at) AS last FROM messages WHERE thread_id IN (SELECT value FROM json_each(?))')
      .get(JSON.stringify(threadIds)) as { first: number | null; last: number | null };
  }

  periodMessages(threadIds: number[], from: number, to: number): PeriodRow[] {
    return this.stmt(PERIOD_SQL).all(JSON.stringify(threadIds), from, to) as PeriodRow[];
  }

  // Each delivery that is still waited for, the newest message first.
  openWaits(of: keyof typeof WAITS_OF, value: string): Array<{ id: number; on: string }> {
    return this.stmt('SELECT m.id, d.recipient AS "on" ' + WAITING_FROM_SQL + ' WHERE ' + (of === 'recipient' ? OWED_SQL : WAITING_SQL) + ' AND ' + WAITS_OF[of] + ' ORDER BY m.created_at DESC, m.id DESC, d.recipient')
      .all(value) as Array<{ id: number; on: string }>;
  }

  // The thread's name and the opening message's first line, without the rest of its body.
  threadHeading(threadId: number): { name: string | null; first: string } {
    return this.stmt(
      'SELECT t.name, substr(m.body, 1, instr(m.body || char(10), char(10)) - 1) AS first ' +
      'FROM messages m LEFT JOIN threads t ON t.id = m.thread_id WHERE m.thread_id = ? AND m.seq = 0',
    ).get(threadId) as { name: string | null; first: string };
  }

  // Push messages still queued or sent, per recipient: a card or a silent one is never delivered on its own.
  undeliveredPushes(): Array<{ handle: string; messages: number }> {
    return this.stmt(
      'SELECT d.recipient AS handle, COUNT(*) AS messages FROM deliveries d JOIN messages m ON m.id = d.message_id ' +
      "WHERE d.state IN ('queued','sent') AND m.mode = 'push' GROUP BY d.recipient",
    ).all() as Array<{ handle: string; messages: number }>;
  }

  // Messages between two handles since then, both directions together, the busiest
  // pair first. SQLite takes the bare columns from the row of the one MAX(), the newest.
  pairsSince(sinceMs: number): Array<{ a: string; b: string; count: number; at: number; threadId: number; messageId: number }> {
    return this.stmt(
      'SELECT min(m.sender, d.recipient) AS a, max(m.sender, d.recipient) AS b, COUNT(*) AS count, ' +
      'MAX(m.id) AS messageId, m.thread_id AS threadId, m.created_at AS at ' +
      'FROM messages m JOIN deliveries d ON d.message_id = m.id WHERE m.created_at >= ? AND m.sender != d.recipient ' +
      'GROUP BY a, b ORDER BY count DESC, a, b',
    ).all(sinceMs) as Array<{ a: string; b: string; count: number; at: number; threadId: number; messageId: number }>;
  }

  // As pairsSince, for the map: with the number of threads, without the newest message.
  mapPairs(sinceMs: number): Array<{ a: string; b: string; count: number; threads: number; at: number }> {
    return this.stmt(
      'SELECT min(m.sender, d.recipient) AS a, max(m.sender, d.recipient) AS b, COUNT(*) AS count, COUNT(DISTINCT m.thread_id) AS threads, ' +
      'MAX(m.created_at) AS at FROM messages m JOIN deliveries d ON d.message_id = m.id WHERE m.created_at >= ? AND m.sender != d.recipient ' +
      'GROUP BY a, b ORDER BY count DESC, a, b',
    ).all(sinceMs) as Array<{ a: string; b: string; count: number; threads: number; at: number }>;
  }

  mapSessions(sinceMs: number): Array<{ handle: string; sent: number; threads: number; at: number }> {
    return this.stmt(
      'SELECT handle, SUM(sent) AS sent, COUNT(DISTINCT thread_id) AS threads, MAX(created_at) AS at FROM (' +
      'SELECT sender AS handle, thread_id, created_at, 1 AS sent FROM messages WHERE created_at >= ? UNION ALL ' +
      'SELECT d.recipient, m.thread_id, m.created_at, 0 FROM messages m JOIN deliveries d ON d.message_id = m.id WHERE m.created_at >= ?' +
      ') GROUP BY handle ORDER BY handle',
    ).all(sinceMs, sinceMs) as Array<{ handle: string; sent: number; threads: number; at: number }>;
  }

  // The threads with a message since then, newest first; messages and at are of
  // that time. handle wrote or received in it since then.
  mapThreads(sinceMs: number, limit: number, only: { handle?: string; group?: string }): {
    total: number;
    threads: Array<{
      threadId: number; group: string | null; state: 'open' | 'resolved'; archived: boolean; messages: number; at: number; participants: string[];
      parent: number | null; direct?: string; general?: true; purpose?: string; conversations: number; waitsFor: string[];
    }>;
  } {
    const where = ['m.created_at >= ?'];
    const params: Array<string | number> = [sinceMs];
    if (only.handle !== undefined) {
      where.push(
        'm.thread_id IN (SELECT thread_id FROM messages WHERE sender = ? AND created_at >= ? UNION ' +
        'SELECT r.thread_id FROM deliveries d JOIN messages r ON r.id = d.message_id WHERE d.recipient = ? AND r.created_at >= ?)',
      );
      params.push(only.handle, sinceMs, only.handle, sinceMs);
    }
    if (only.group !== undefined) {
      where.push(OWN_OR_ASKED_SQL('m.thread_id'));
      params.push(only.group, only.group);
    }
    const recs = this.stmt(
      'SELECT m.thread_id, COUNT(*) AS n, MAX(m.created_at) AS at, COUNT(*) OVER () AS total, SUM(m.in_reply_to IS NULL) AS starts, ' +
      't.group_name, t.state, t.archived_at, t.direct, t.general, t.purpose, CASE WHEN p.group_name = t.group_name THEN t.parent END AS parent ' +
      'FROM messages m LEFT JOIN threads t ON t.id = m.thread_id ' + PARENT_JOIN_SQL + ' WHERE ' + where.join(' AND ') +
      ' GROUP BY m.thread_id ORDER BY at DESC, m.thread_id DESC LIMIT ?',
    ).all(...params, limit) as Array<{
      thread_id: number; n: number; at: number; total: number; starts: number; group_name: string | null; state: string | null; archived_at: number | null;
      direct: string | null; general: number | null; purpose: string | null; parent: number | null;
    }>;
    const ids = JSON.stringify(recs.map((r) => r.thread_id));
    const people = this.peopleOf(ids);
    const waits = this.byThread(this.stmt(
      'SELECT DISTINCT m.thread_id AS t, d.recipient AS h ' + WAITING_FROM_SQL + ' WHERE m.thread_id IN (SELECT value FROM json_each(?)) AND ' + WAITING_SQL + ' ORDER BY 1, 2',
    ).all(ids) as Array<{ t: number; h: string }>);
    return {
      total: recs[0]?.total ?? 0,
      threads: recs.map((r) => ({
        threadId: r.thread_id,
        group: r.group_name,
        state: r.state === 'resolved' ? 'resolved' as const : 'open' as const,
        archived: r.archived_at !== null,
        messages: r.n,
        at: r.at,
        participants: people.get(r.thread_id) ?? [],
        parent: r.parent,
        ...(r.direct === null ? {} : { direct: r.direct }),
        ...(r.general === null ? {} : { general: true as const }),
        ...(r.purpose === null ? {} : { purpose: r.purpose }),
        conversations: r.starts,
        waitsFor: waits.get(r.thread_id) ?? [],
      })),
    };
  }

  private byThread(rows: Array<{ t: number; h: string }>): Map<number, string[]> {
    const found = new Map<number, string[]>();
    for (const { t, h } of rows) {
      const list = found.get(t);
      if (list === undefined) found.set(t, [h]);
      else list.push(h);
    }
    return found;
  }

  // What threadAudience says of each of these threads (ids as JSON), and threadParticipants of one that began with an announcement.
  private peopleOf(ids: string): Map<number, string[]> {
    const rows = this.stmt(
      'WITH picked(t) AS (SELECT value FROM json_each(?)), ' +
      'all_of(t, h, meant) AS (SELECT m.thread_id, m.sender, 1 FROM picked JOIN messages m ON m.thread_id = picked.t ' +
      'UNION ALL SELECT m.thread_id, d.recipient, m.to_all = 0 FROM picked JOIN messages m ON m.thread_id = picked.t JOIN deliveries d ON d.message_id = m.id) ' +
      'SELECT a.t, a.h FROM all_of a LEFT JOIN messages o ON o.thread_id = a.t AND o.seq = 0 GROUP BY a.t, a.h HAVING MAX(a.meant) = 1 OR MAX(o.to_all) = 1 ORDER BY a.t, a.h',
    ).all(ids) as Array<{ t: number; h: string }>;
    const gone = new Set((this.stmt(UP_SQL + 'SELECT up.t, l.handle AS h FROM up JOIN thread_left l ON l.thread_id = up.id').all(ids) as Array<{ t: number; h: string }>)
      .map((r) => String(r.t) + ' ' + r.h));
    return this.byThread(rows.filter((r) => !gone.has(String(r.t) + ' ' + r.h)));
  }

  // What names each of these threads (ids as JSON): as titles and threadHeading say, and the people of a general one.
  headings(ids: number[]): Map<number, { direct: string | null; general: string[] | null; name: string | null; ownName: boolean; title: string | null; first: string }> {
    const json = JSON.stringify(ids);
    const recs = this.stmt(
      UP_SQL + 'SELECT t.id, t.name, t.direct, t.general, t.name IS NOT NULL AND t.named_by IN (SELECT handle FROM peers WHERE is_owner = 1) AS own, ' +
      'r.title, o.body AS first, s.first_id FROM (SELECT t, MIN(id) AS first_id FROM up GROUP BY t) s JOIN threads t ON t.id = s.t ' +
      'LEFT JOIN threads r ON r.id = s.first_id LEFT JOIN messages o ON o.thread_id = t.id AND o.seq = 0',
    ).all(json) as Array<{ id: number; name: string | null; direct: string | null; general: number | null; own: number | null; title: string | null; first: string | null; first_id: number }>;
    const generals = recs.filter((r) => r.general !== null);
    const people = this.byThread(this.stmt(
      'SELECT m.thread_id AS t, m.sender AS h FROM messages m WHERE m.thread_id IN (SELECT value FROM json_each(?)) AND m.seq = 0 UNION ' +
      'SELECT m.thread_id, d.recipient FROM messages m JOIN deliveries d ON d.message_id = m.id WHERE m.thread_id IN (SELECT value FROM json_each(?)) AND m.seq = 0 ORDER BY 1, 2',
    ).all(...Array<string>(2).fill(JSON.stringify(generals.map((r) => r.first_id)))) as Array<{ t: number; h: string }>);
    return new Map(recs.map((r) => [r.id, {
      direct: r.direct, general: r.general === null ? null : people.get(r.first_id)!,
      name: r.name, ownName: r.own === 1, title: r.title, first: r.first ?? '',
    }]));
  }

  // Every recipient that has a delivery row for any message in the thread.
  threadRecipientHandles(threadId: number): string[] {
    const recs = this.stmt(
      'SELECT DISTINCT d.recipient FROM deliveries d JOIN messages m ON m.id = d.message_id ' +
      'WHERE m.thread_id = ? ORDER BY d.recipient ASC',
    ).all(threadId) as Array<{ recipient: string }>;
    return recs.map((r) => r.recipient);
  }

  sessionByCliId(client: string, cliSessionId: string): SessionRow | null {
    const rec = this.stmt('SELECT * FROM sessions WHERE client = ? AND cli_session_id = ?')
      .get(client, cliSessionId) as SessionRecord | undefined;
    return rec === undefined ? null : toSessionRow(rec);
  }

  // The newest session recorded for this exact host process: pid, start and
  // machine (null is the broker's own machine).
  sessionByHost(hostPid: number, hostStart: string, hostMachine: string | null): SessionRow | null {
    const rec = this.stmt('SELECT * FROM sessions WHERE host_pid = ? AND host_start = ? AND host_machine IS ? ORDER BY updated_at DESC, id DESC LIMIT 1')
      .get(hostPid, hostStart, hostMachine) as SessionRecord | undefined;
    return rec === undefined ? null : toSessionRow(rec);
  }

  // The newest session recorded for this pid and start on any machine.
  sessionOfHost(hostPid: number, hostStart: string): SessionRow | null {
    const rec = this.stmt('SELECT * FROM sessions WHERE host_pid = ? AND host_start = ? ORDER BY updated_at DESC, id DESC LIMIT 1')
      .get(hostPid, hostStart) as SessionRecord | undefined;
    return rec === undefined ? null : toSessionRow(rec);
  }

  // Every session recorded for this pid and start on any machine, newest first.
  sessionsOfHost(hostPid: number, hostStart: string): SessionRow[] {
    const recs = this.stmt('SELECT * FROM sessions WHERE host_pid = ? AND host_start = ? ORDER BY updated_at DESC, id DESC').all(hostPid, hostStart) as SessionRecord[];
    return recs.map(toSessionRow);
  }

  // The sessions that have not ended, of the machine with this fingerprint and
  // host name label, recorded under a boot id other than `machine`: a reboot
  // ended them.
  rebootedSessions(fingerprint: string, label: string, machine: string, exceptId: number): SessionRow[] {
    const recs = this.stmt(
      "SELECT * FROM sessions WHERE host_fingerprint = ? AND host_label = ? AND host_machine IS NOT NULL AND host_machine != ? AND id != ? AND (state IS NULL OR state != 'ended')",
    ).all(fingerprint, label, machine, exceptId) as SessionRecord[];
    return recs.map(toSessionRow);
  }

  // The sessions recorded under this machine are the broker's own: it learned
  // its boot id after they were written. Their machine, label and fingerprint
  // go back to the own-machine form (NULL), which the process table judges.
  rekeyMachine(machine: string): void {
    this.stmt('UPDATE sessions SET host_machine = NULL, host_label = NULL, host_fingerprint = NULL WHERE host_machine = ?').run(machine);
  }

  // Points one session at another, existing handle and moves its native
  // transport along.
  // The target's old transport is stale once the session takes the handle; the
  // session's own transport follows unless the old handle keeps another session.
  reassignSession(id: number, fromHandle: string, toHandle: string, moveTransport = true): void {
    const move = this.db.transaction(() => {
      this.stmt('UPDATE sessions SET handle = ? WHERE id = ?').run(toHandle, id);
      this.stmt('DELETE FROM native_transports WHERE owner = ?').run(toHandle);
      if (moveTransport) {
        this.stmt('UPDATE native_transports SET owner = ? WHERE owner = ?').run(toHandle, fromHandle);
      }
    });
    move();
  }

  // True when anything still references the handle besides its peer row and
  // sessions: messages, deliveries or group membership.
  peerHasHistory(handle: string): boolean {
    const rec = this.stmt(
      `SELECT (SELECT COUNT(*) FROM messages WHERE sender = ? OR via = ?)
            + (SELECT COUNT(*) FROM threads WHERE created_by = ?)
            + (SELECT COUNT(*) FROM deliveries WHERE recipient = ?)
            + (SELECT COUNT(*) FROM group_members WHERE handle = ?) AS n`,
    ).get(handle, handle, handle, handle, handle) as CountRecord;
    return rec.n > 0;
  }

  deletePeer(handle: string): void {
    const drop = this.db.transaction(() => {
      this.stmt('DELETE FROM native_transports WHERE owner = ?').run(handle);
      this.stmt('DELETE FROM peers WHERE handle = ?').run(handle);
    });
    drop();
  }

  sessionById(id: number): SessionRow | null {
    const rec = this.stmt('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRecord | undefined;
    return rec === undefined ? null : toSessionRow(rec);
  }

  sessionsForHandle(handle: string): SessionRow[] {
    const recs = this.stmt('SELECT * FROM sessions WHERE handle = ? ORDER BY updated_at DESC, id DESC')
      .all(handle) as SessionRecord[];
    return recs.map(toSessionRow);
  }

  listSessions(): SessionRow[] {
    const recs = this.stmt('SELECT * FROM sessions ORDER BY updated_at DESC, id DESC').all() as SessionRecord[];
    return recs.map(toSessionRow);
  }

  insertSession(arg: {
    client: string;
    cliSessionId: string | null;
    handle: string;
    hostPid: number;
    hostStart: string;
    hostMachine: string | null;
    hostLabel: string | null;
    hostFingerprint: string | null;
    transcriptPath: string | null;
    cwd: string | null;
    now: number;
  }): number {
    const info = this.stmt(
      `INSERT INTO sessions (client, cli_session_id, handle, host_pid, host_start, host_machine, host_label, host_fingerprint, transcript_path, cwd, state, state_at, started_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    ).run(arg.client, arg.cliSessionId, arg.handle, arg.hostPid, arg.hostStart, arg.hostMachine, arg.hostLabel, arg.hostFingerprint, arg.transcriptPath, arg.cwd, arg.now, arg.now);
    return Number(info.lastInsertRowid);
  }

  // Applies only the keys present in the patch.
  updateSession(
    id: number,
    patch: {
      client?: string;
      cliSessionId?: string | null;
      hostPid?: number;
      hostStart?: string;
      hostMachine?: string | null;
      hostLabel?: string | null;
      hostFingerprint?: string | null;
      transcriptPath?: string | null;
      cwd?: string | null;
      state?: string;
      stateAt?: number;
      pinned?: 0 | 1;
      displacedFrom?: string | null;
      start?: number | null;
      turnFrom?: number;
      updatedAt?: number;
    },
  ): void {
    const columns: Array<[keyof typeof patch, string]> = [
      ['client', 'client'],
      ['cliSessionId', 'cli_session_id'],
      ['hostPid', 'host_pid'],
      ['hostStart', 'host_start'],
      ['hostMachine', 'host_machine'],
      ['hostLabel', 'host_label'],
      ['hostFingerprint', 'host_fingerprint'],
      ['transcriptPath', 'transcript_path'],
      ['cwd', 'cwd'],
      ['state', 'state'],
      ['stateAt', 'state_at'],
      ['pinned', 'pinned'],
      ['displacedFrom', 'displaced_from'],
      ['start', 'start'],
      ['turnFrom', 'turn_from'],
      ['updatedAt', 'updated_at'],
    ];
    const sets: string[] = [];
    const params: Array<string | number | null> = [];
    for (const [key, column] of columns) {
      const value = patch[key];
      if (value !== undefined) {
        sets.push(column + ' = ?');
        params.push(value);
      }
    }
    if (sets.length === 0) {
      return;
    }
    this.stmt('UPDATE sessions SET ' + sets.join(', ') + ' WHERE id = ?').run(...params, id);
  }

  upsertNativeTransport(owner: string, socketPath: string, token: string, now: number): void {
    this.stmt(
      `INSERT INTO native_transports (owner, socket_path, token, registered_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(owner) DO UPDATE SET
         socket_path = excluded.socket_path,
         token = excluded.token,
         registered_at = excluded.registered_at`,
    ).run(owner, socketPath, token, now);
  }

  getNativeTransport(owner: string): { owner: string; socketPath: string; token: string } | null {
    const rec = this.stmt('SELECT owner, socket_path, token FROM native_transports WHERE owner = ?')
      .get(owner) as NativeTransportRecord | undefined;
    return rec === undefined ? null : { owner: rec.owner, socketPath: rec.socket_path, token: rec.token };
  }

  deleteNativeTransport(owner: string): void {
    this.stmt('DELETE FROM native_transports WHERE owner = ?').run(owner);
  }
}
