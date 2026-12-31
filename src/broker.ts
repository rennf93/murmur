import { chmodSync, closeSync, existsSync, openSync, readFileSync, readSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Server, Socket, createConnection, createServer } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { readToken } from './config.js';
import { parseWireMachine, validBootId } from './machine.js';
import type { MurmurPaths } from './config.js';
import { isLive, wordsOf, type MurmurCore, type PushTarget } from './core.js';
import { nativeSend } from './native.js';
import { Assistant, BAD_KEY, validKey } from './assistant.js';
import { Commits } from './commits.js';
import { handoff } from './handoff.js';
import { FILES_TOTAL_MAX, FILE_MAX, FILE_PIECE, UNSENT_MS, cleanName, clearOld, diskName, keepFile, shaOf, sizeText, typeOf } from './files.js';
import { RULES as SUMMARY_RULES, SCHEMA as SUMMARY_SCHEMA, summaryOf } from './handoff-summary.js';
import { PROVIDERS } from './models.js';
import type { Models, ToolOptions } from './models.js';
import { Ntfy } from './ntfy.js';
import type { NativeSendResult } from './native.js';
import { ProofWatcher } from './proof.js';
import type { MessageRow, SessionRow, Store, ThreadFilters } from './store.js';
import { defaultWake } from './wake.js';
import type { WakeFn } from './wake.js';
import {
  LineReader,
  MESSAGE_KINDS,
  MurmurError,
  NOTIFY_BATCH_MS,
  PEER_ACTIONS,
  PROTOCOL_VERSION,
  USAGE_PARTS,
  USAGE_PERIODS,
  REFUSALS_KEPT,
  REFUSAL_CODES,
  STOPPED_CHARS,
  THREADS_DEFAULT,
  THREAD_FILTERS,
  THREADS_MAX,
  WAIT_MAX_MS,
  bellText,
  encodeLine,
  noticeText,
  MAX_BODY_CHARS,
  ASSISTANT_ACTIONS,
  CLI_NAMES,
  COMMITS_ACTIONS,
  HANDOFF_PAGE,
} from './protocol.js';
import type {
  AckResult,
  CliName,
  ClientKind,
  CollectResult,
  DeliveredResult,
  DeliveryMode,
  ErrorCode,
  FetchPushResult,
  FileGetResult,
  FilePutResult,
  GroupAction,
  GroupsResult,
  HandoffResult,
  HandoffSummaryResult,
  HealthResult,
  MapResult,
  HookEvent,
  HostRef,
  InboxResult,
  MessageKind,
  OwnerBy,
  NotificationEvent,
  NotificationPayload,
  PeerResult,
  PinsResult,
  PushEvent,
  PruneResult,
  PushPayload,
  ReadResult,
  RecipientMatrix,
  Refusal,
  RefusalCode,
  RegisterResult,
  ReplyResult,
  ServedKind,
  SearchResult,
  SendResult,
  SessionResult,
  StatusResult,
  TailResult,
  ThreadFilter,
  ThreadInfo,
  ThreadListEntry,
  ThreadResult,
  ThreadState,
  UsageDay,
  UsageListResult,
  UsagePartResult,
  UsageReport,
  UsageResult,
  Verdict,
  WaitReply,
  WaitResult,
  WaitUntil,
  AssistantModelsResult,
  AssistantState,
  AssistantTryResult,
  CommitDetail,
  CommitOpenResult,
  CommitsResult,
  DeeperResult,
  AssistantUndoResult,
  NtfyState,
  NtfyTestResult,
} from './protocol.js';

// The Unix socket server. Newline-delimited JSON, one shared token from the
// token file, per-connection auth, presence tracking, push execution after
// sends, batched notifications, and waiters. All policy lives in MurmurCore;
// the broker drives it and owns the sockets.

export interface BrokerOptions {
  // The most the contents of all files may take; the tests set it low.
  fileTotalMax?: number;
  paths: MurmurPaths;
  store: Store;
  core: MurmurCore;
  nativeSend?: (socketPath: string, token: string, text: string) => Promise<NativeSendResult>;
  wake?: WakeFn;
  proofPollMs?: number;
  // What the assistant asks; default: openModels of the home.
  models?: Models;
  // Where git and entire are looked for; default: the broker's own environment.
  tools?: ToolOptions;
}

interface ConnState {
  socket: Socket;
  decoder: StringDecoder;
  reader: LineReader;
  authenticated: boolean;
  // Handle this connection speaks as, or null. A second register (or
  // session) on one connection rebinds.
  handle: string | null;
  // The names this connection was bound to before a rename, which an adapter may still send.
  formerly: Set<string>;
  // The session the owner typed in, for an owner register that named its
  // ancestors; stamped on every message this connection sends.
  via: string | null;
  // The dashboard's own registration, gone with the next binding: it never passes to another identity.
  dashboard: boolean;
  // An export's connection, as its last register said: nothing it gets counts as served.
  export: boolean;
  // The command line's, as its last register said.
  cli: boolean;
  // Long-lived connections (mcp, adapter) count as presence; cli and hook
  // connections only carry an identity for their own requests.
  live: boolean;
  // An adapter that turns push events into user messages in its session.
  listening: boolean;
  // A session start was answered and its pull is still to come: the length of the start text.
  intro?: number;
  // It announced its session over this connection while listening: an adapter
  // that lives exactly as long as its session (hummin, opencode).
  ownsSession: boolean;
  // An MCP server whose session has not announced itself yet: bound as soon
  // as a session event arrives for this host, or created on first use.
  pendingHost: { host: HostRef; client: CliName; cwd?: string } | null;
  // The host process this connection runs under, when it said so. An open
  // long-lived connection keeps that host's session alive (core.hostConnected).
  host: HostRef | null;
  // The file being uploaded over this connection; it goes with it.
  upload: { name: string; size: number; got: number; pieces: Buffer[] } | null;
  // Bytes of the not yet complete trailing line, for the 1 MiB line guard.
  pendingBytes: number;
  // Waiters registered by this connection, so close can clear their timers.
  waiters: Set<Waiter>;
  // Lines are processed strictly in order; each link awaits the previous
  // handler, so one connection cannot interleave its own requests.
  chain: Promise<void>;
}

interface Waiter {
  conn: ConnState;
  id: number;
  threadId: number;
  until: WaitUntil;
  timer: NodeJS.Timeout;
  // Ids of replies held back for this wait; the handover returns them even if the latest ask moved on.
  held: Set<number>;
  // timeoutMs 0 asks for the state now; it never waited, so its result carries no timeout note.
  snapshot: boolean;
}

interface NotifyEntry {
  payloads: NotificationPayload[];
  timer: NodeJS.Timeout;
}

const CLIENT_KINDS: readonly ClientKind[] = ['mcp', 'cli', 'hook', 'adapter'];
const HOOK_EVENTS: readonly HookEvent[] = ['session-start', 'prompt', 'stop', 'session-end'];
// A session message also reports a failed turn and the question window.
const SESSION_EVENTS: readonly HookEvent[] = [...HOOK_EVENTS, 'stop-failure', 'ask', 'answered'];
const DELIVERY_MODES: readonly DeliveryMode[] = ['push', 'notify', 'silent'];
const THREAD_STATES: readonly ThreadState[] = ['open', 'resolved'];
const VERDICTS: readonly Verdict[] = ['agree', 'disagree', 'info', 'choice'];
const GROUP_ACTIONS: readonly GroupAction[] = ['create', 'list', 'add', 'remove', 'delete', 'rename', 'conversation', 'starters', 'about'];
const WAIT_UNTILS: readonly WaitUntil[] = ['all_replied', 'any_replied'];

// What each answer counts as; a request not listed counts nothing.
const ANSWER_KINDS: Partial<Record<string, ServedKind>> = {
  thread: 'lookup',
  threads: 'read',
  search: 'read',
  read: 'read',
  inbox: 'read',
  wait: 'read',
  collect: 'read',
  send: 'result',
  reply: 'result',
  ack: 'result',
  groups: 'result',
  status: 'result',
};

// What a refusal keeps of its targets: at most this many, each cut to the length of a handle.
const TARGETS_KEPT = 20;
const TARGET_CHARS = 48;

// No report counts more than this, so that sums of counts stay exact.
const COUNT_MAX = 1_000_000_000_000;

// Wire guard: no single request line may exceed 1 MiB.
const MAX_LINE_BYTES = 1024 * 1024;
const SWEEP_FILES_MS = 60 * 60_000;

function badRequest(message: string): MurmurError {
  return new MurmurError('bad_request', message);
}

function reqString(rec: Record<string, unknown>, key: string): string {
  const value = rec[key];
  if (typeof value !== 'string') {
    throw badRequest(key + ' must be a string');
  }
  return value;
}

function optString(rec: Record<string, unknown>, key: string): string | undefined {
  if (rec[key] === undefined) {
    return undefined;
  }
  return reqString(rec, key);
}

function reqNumber(rec: Record<string, unknown>, key: string): number {
  const value = rec[key];
  if (typeof value !== 'number') {
    throw badRequest(key + ' must be a number');
  }
  return value;
}

function optNumber(rec: Record<string, unknown>, key: string): number | undefined {
  if (rec[key] === undefined) {
    return undefined;
  }
  return reqNumber(rec, key);
}

// A real calendar day as YYYY-MM-DD: Date rolls 30 February over, so it is read back.
function optDay(rec: Record<string, unknown>): string | undefined {
  const day = optString(rec, 'day');
  if (day !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().startsWith(day))) {
    throw badRequest('day must be a date, YYYY-MM-DD');
  }
  return day;
}

function reqNumberOrNull(rec: Record<string, unknown>, key: string): number | null {
  const value = rec[key];
  if (value === null) {
    return null;
  }
  return reqNumber(rec, key);
}

function reqBool(rec: Record<string, unknown>, key: string): boolean {
  const value = rec[key];
  if (typeof value !== 'boolean') {
    throw badRequest(key + ' must be a boolean');
  }
  return value;
}

function reqStringArray(rec: Record<string, unknown>, key: string): string[] {
  const value = rec[key];
  if (!Array.isArray(value)) {
    throw badRequest(key + ' must be an array of strings');
  }
  for (const item of value) {
    if (typeof item !== 'string') {
      throw badRequest(key + ' must be an array of strings');
    }
  }
  return value;
}

function optStringArray(rec: Record<string, unknown>, key: string): string[] | undefined {
  if (rec[key] === undefined) {
    return undefined;
  }
  return reqStringArray(rec, key);
}

function optKinds(rec: Record<string, unknown>): MessageKind[] | undefined {
  const kinds = optStringArray(rec, 'kinds');
  if (kinds !== undefined && kinds.some((k) => !MESSAGE_KINDS.includes(k as MessageKind))) {
    throw badRequest('kinds must be among: ' + MESSAGE_KINDS.join(', '));
  }
  return kinds as MessageKind[] | undefined;
}

function reqNumberArray(rec: Record<string, unknown>, key: string): number[] {
  const value = rec[key];
  if (!Array.isArray(value)) {
    throw badRequest(key + ' must be an array of numbers');
  }
  for (const item of value) {
    if (typeof item !== 'number') {
      throw badRequest(key + ' must be an array of numbers');
    }
  }
  return value;
}

function optNumberArray(rec: Record<string, unknown>, key: string): number[] | undefined {
  if (rec[key] === undefined) {
    return undefined;
  }
  return reqNumberArray(rec, key);
}

function optBool(rec: Record<string, unknown>, key: string): boolean | undefined {
  if (rec[key] === undefined) {
    return undefined;
  }
  return reqBool(rec, key);
}

function reqObject(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    throw badRequest(name + ' must be an object');
  }
  return value as Record<string, unknown>;
}

// The whole report is checked before any of it is stored.
function reqUsageReport(value: unknown): UsageReport {
  const rec = reqObject(value, 'report');
  const record = reqString(rec, 'record');
  if (record.length < 1 || record.length > 200) {
    throw badRequest('record must be 1 to 200 characters');
  }
  const model = rec.model === null ? null : reqString(rec, 'model');
  if (model !== null && model.length > 200) {
    throw badRequest('model must be at most 200 characters');
  }
  if (!Array.isArray(rec.days)) {
    throw badRequest('days must be an array');
  }
  const days = rec.days.map((entry: unknown): UsageDay => {
    const d = reqObject(entry, 'days entry');
    const day = reqString(d, 'day');
    const at = Date.parse(day);
    // Date.parse rolls 02-30 over into March, so the day has to come back as it was.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(at) || !new Date(at).toISOString().startsWith(day)) {
      throw badRequest('day must be YYYY-MM-DD');
    }
    const count = (key: string): number => {
      const n = reqNumber(d, key);
      if (!Number.isSafeInteger(n) || n < 0) {
        throw badRequest(key + ' must be a non-negative integer');
      }
      if (n > COUNT_MAX) {
        throw badRequest(key + ' must be at most ' + String(COUNT_MAX));
      }
      return n;
    };
    return { day, fresh: count('fresh'), cached: count('cached'), intro: count('intro'), ...(d.compactions === undefined ? {} : { compactions: count('compactions') }) };
  });
  const context = rec.context === undefined ? undefined : reqNumber(rec, 'context');
  if (context !== undefined && (!Number.isSafeInteger(context) || context < 0 || context > COUNT_MAX)) {
    throw badRequest('context must be a non-negative integer of at most ' + String(COUNT_MAX));
  }
  return { record, model, days, ...(context === undefined ? {} : { context }) };
}

function reqHost(value: unknown): HostRef {
  if (typeof value !== 'object' || value === null) {
    throw badRequest('host must be an object');
  }
  const rec = value as Record<string, unknown>;
  // A machine that is not a boot id in shape reads as absent, and the label, the
  // uptime and the fingerprint mean something only next to one.
  return {
    hostPid: reqNumber(rec, 'hostPid'),
    hostStart: reqString(rec, 'hostStart'),
    ...parseWireMachine(rec),
  };
}

function reqEnum<T extends string>(rec: Record<string, unknown>, key: string, allowed: readonly T[]): T {
  const value = rec[key];
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw badRequest(key + ' must be one of: ' + allowed.join(', '));
  }
  return value as T;
}

function optEnum<T extends string>(rec: Record<string, unknown>, key: string, allowed: readonly T[]): T | undefined {
  if (rec[key] === undefined) {
    return undefined;
  }
  return reqEnum(rec, key, allowed);
}

const rungKey = (messageId: number, recipient: string): string => String(messageId) + ' ' + recipient;

export class Broker {
  private readonly server: Server;
  private readonly paths: MurmurPaths;
  private readonly store: Store;
  private readonly core: MurmurCore;
  private readonly nativeSendFn: (socketPath: string, token: string, text: string) => Promise<NativeSendResult>;
  private readonly wakeFn: WakeFn;
  private readonly proof: ProofWatcher;
  // Live bindings: handle to its long-lived connection (mcp or adapter).
  private readonly presence = new Map<string, ConnState>();
  private readonly conns = new Set<ConnState>();
  // Recipient to pending notification payloads, one flush timer per recipient.
  private readonly notifyQueue = new Map<string, NotifyEntry>();
  // Thread id to waiters registered against that thread.
  private readonly waiters = new Map<number, Set<Waiter>>();
  // Deliveries a push is sending right now: no other path hands them over. A
  // rename meanwhile changes the recipient here too.
  private readonly inFlight = new Set<{ messageId: number; recipient: string }>();
  // Rung and not yet pulled, by rungKey; true once a prompt pull had no room for it, so the Stop hook may bring it.
  private readonly rung = new Map<string, boolean>();
  // The whole body of each reply a wait hands over, for the count made once it was sent.
  private readonly fullBodies = new WeakMap<WaitReply, string>();
  // Newest first, in memory: it starts empty with the broker.
  private readonly refusals: Refusal[] = [];
  private refusedTotal = 0;
  private readonly version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
  private stopped = false;
  private readonly filesDir: string;
  private readonly fileTotalMax: number;
  private sweeping: NodeJS.Timeout | undefined;
  // Told of changes by whoever builds core's events.
  readonly ntfy: Ntfy;
  readonly assistant: Assistant;
  readonly commits: Commits;
  private stopPromise: Promise<void> | null = null;

  private constructor(opts: BrokerOptions, server: Server) {
    this.server = server;
    this.paths = opts.paths;
    this.store = opts.store;
    this.core = opts.core;
    this.ntfy = new Ntfy(opts.paths.home, opts.store);
    this.assistant = new Assistant(opts.paths.home, opts.store, opts.models);
    this.commits = new Commits(opts.paths.home, opts.store, opts.core, this.assistant, opts.tools);
    this.nativeSendFn = opts.nativeSend ?? nativeSend;
    this.wakeFn = opts.wake ?? defaultWake;
    this.core.hasTools = (handle) => this.presence.has(handle);
    this.filesDir = join(opts.paths.home, 'files');
    this.fileTotalMax = opts.fileTotalMax ?? FILES_TOTAL_MAX;
    this.core.filePath = (file) => join(this.filesDir, diskName(file.sha, file.type));
    this.core.hostConnected = (host) =>
      [...this.conns].some((c) => c.live && c.host !== null && this.atRow(c.host, host));
    this.proof = new ProofWatcher((messageId, recipient) => this.onProof(messageId, recipient), opts.proofPollMs);
  }

  static async start(opts: BrokerOptions): Promise<Broker> {
    const server = createServer();
    let broker: Broker | null = null;
    // Attached before listen so no connection can arrive unhandled.
    server.on('connection', (socket: Socket) => {
      if (broker === null) {
        socket.destroy();
        return;
      }
      broker.onConnection(socket);
    });
    await clearStaleSocket(opts.paths.socketPath);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(opts.paths.socketPath, () => resolve());
    });
    try {
      chmodSync(opts.paths.socketPath, 0o600);
    } catch (err) {
      server.close();
      throw new Error(
        'murmur: cannot set mode 0600 on socket ' + opts.paths.socketPath + ': ' + (err as Error).message,
      );
    }
    // Yield two macrotask turns before the instance exists: a client that
    // dials the socket in this window is accepted and then destroyed by the
    // guard above, so it retries against a fully started broker instead of a
    // half-built one.
    for (let i = 0; i < 2; i += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
    broker = new Broker(opts, server);
    // Server errors after a successful listen are rare; swallow them so an
    // idle accept failure cannot crash the process. Connection cleanup runs
    // through each socket's own close handler.
    server.on('error', () => {
      // no-op
    });
    broker.ntfy.start();
    broker.assistant.start();
    broker.commits.reload();
    broker.sweepFiles();
    broker.sweeping = setInterval(broker.sweepFiles.bind(broker), SWEEP_FILES_MS);
    broker.sweeping.unref();
    return broker;
  }

  async stop(): Promise<void> {
    if (this.stopPromise !== null) {
      return this.stopPromise;
    }
    this.stopPromise = this.stopInner();
    return this.stopPromise;
  }

  private async stopInner(): Promise<void> {
    this.stopped = true;
    this.proof.stop();
    clearInterval(this.sweeping);
    // Both take no new work from here on, but may wait long for a call under way: no session is served meanwhile.
    const ended = Promise.all([this.ntfy.stop(), this.assistant.stop(), this.commits.stop()]);
    for (const set of this.waiters.values()) {
      for (const waiter of set) {
        clearTimeout(waiter.timer);
        waiter.conn.waiters.delete(waiter);
      }
    }
    this.waiters.clear();
    for (const entry of this.notifyQueue.values()) {
      clearTimeout(entry.timer);
    }
    this.notifyQueue.clear();
    for (const conn of [...this.conns]) {
      conn.socket.destroy();
    }
    this.conns.clear();
    this.presence.clear();
    const closed = new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
    // Whoever closes the store waits for this: both write what their last call cost.
    await Promise.all([ended, closed]);
  }

  // Connection lifecycle.

  private onConnection(socket: Socket): void {
    const conn: ConnState = {
      socket,
      decoder: new StringDecoder('utf8'),
      reader: new LineReader(),
      authenticated: false,
      handle: null,
      formerly: new Set<string>(),
      via: null,
      dashboard: false,
      export: false,
      cli: false,
      live: false,
      listening: false,
      ownsSession: false,
      pendingHost: null,
      host: null,
      upload: null,
      pendingBytes: 0,
      waiters: new Set<Waiter>(),
      chain: Promise.resolve(),
    };
    this.conns.add(conn);
    socket.on('data', (chunk: Buffer) => {
      this.onSocketData(conn, chunk);
    });
    socket.on('error', () => {
      // Socket errors surface as a close; cleanup happens there.
    });
    socket.on('close', () => {
      this.onSocketClose(conn);
    });
  }

  private onSocketData(conn: ConnState, chunk: Buffer): void {
    // Byte exact line length guard: every complete line in this chunk, plus
    // the trailing partial line, must stay under 1 MiB.
    let offset = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, offset);
      if (nl === -1) {
        break;
      }
      if (conn.pendingBytes + (nl - offset) > MAX_LINE_BYTES) {
        this.rejectOversizedLine(conn);
        return;
      }
      conn.pendingBytes = 0;
      offset = nl + 1;
    }
    conn.pendingBytes += chunk.byteLength - offset;
    if (conn.pendingBytes > MAX_LINE_BYTES) {
      this.rejectOversizedLine(conn);
      return;
    }
    const text = conn.decoder.write(chunk);
    for (const line of conn.reader.feed(text)) {
      conn.chain = conn.chain.then(() => this.dispatchLine(conn, line));
    }
  }

  private rejectOversizedLine(conn: ConnState): void {
    this.replyErr(conn.socket, 0, 'internal', 'line exceeds the 1 MiB limit');
    conn.socket.destroy();
  }

  private onSocketClose(conn: ConnState): void {
    this.conns.delete(conn);
    const unresolved = conn.waiters.size > 0;
    for (const waiter of [...conn.waiters]) {
      clearTimeout(waiter.timer);
      this.removeWaiter(waiter);
    }
    if (conn.handle !== null && this.presence.get(conn.handle) === conn) {
      this.presence.delete(conn.handle);
    }
    // Replies held for the closed wait have no result to ride on: push them now.
    if (unresolved && conn.handle !== null && !this.stopped) {
      this.pushLater(conn.handle);
    }
    // An adapter (hummin, opencode) holds this connection for its session's
    // whole life, so it closing is the goodbye a killed process never sends;
    // a session of another machine would otherwise keep its name for the lease.
    // Not an MCP server: it reconnects by registering, which revives nothing.
    if (conn.ownsSession && conn.host !== null && !this.stopped) {
      try {
        const row = this.core.sessionForHost(conn.host);
        if (row !== null && row.state !== 'ended' && !this.core.hostConnected(row)) {
          this.core.sessionEvent({ event: 'session-end', client: row.client as CliName, cliSessionId: row.cliSessionId, host: conn.host });
        }
      } catch {
        // A close handler must not take the broker down; the lease still ends the session.
      }
    }
    // Stamp nothing on close; only register refreshes last_seen_at. Only a
    // long-lived connection going away means the peer went away.
    if (conn.handle !== null && conn.live && !this.stopped) {
      this.notifyPeerOffline(conn.handle);
    }
  }

  private async dispatchLine(conn: ConnState, line: string): Promise<void> {
    if (this.stopped || conn.socket.destroyed) {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      this.replyErr(conn.socket, 0, 'bad_request', 'line is not valid JSON: ' + (err as Error).message);
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      this.replyErr(conn.socket, 0, 'bad_request', 'line must be a JSON object');
      return;
    }
    const rec = parsed as Record<string, unknown>;
    const id = typeof rec.id === 'number' ? rec.id : 0;
    if (!conn.authenticated) {
      this.handleAuthLine(conn, rec, id);
      return;
    }
    try {
      await this.handleMessage(conn, rec, id);
    } catch (err) {
      if (err instanceof MurmurError) {
        this.noteRefusal(conn, rec, err);
        this.replyErr(conn.socket, id, err.code, err.message);
      } else {
        this.replyErr(conn.socket, id, 'internal', err instanceof Error ? err.message : String(err));
      }
    }
  }

  // A limit refuses only after the request was read whole, so its fields are sound here.
  private noteRefusal(conn: ConnState, rec: Record<string, unknown>, { code, full }: MurmurError): void {
    if ((rec.type !== 'send' && rec.type !== 'reply') || !REFUSAL_CODES.includes(code)) {
      return;
    }
    const from = conn.handle as string;
    // Kept as handles, so that archive, rename and merge find them.
    const typed = ((rec.to ?? []) as string[]).slice(0, TARGETS_KEPT).map((t) => this.core.namedHandle(t));
    const to = rec.type === 'send' ? typed : [...new Set([...this.core.replyTo(rec.messageId as number, from), ...typed])];
    // Copied: a cut string would keep all of what was typed in memory.
    const kept = (handles: string[]): string[] => handles.slice(0, TARGETS_KEPT).map((t) => Buffer.from(t.slice(0, TARGET_CHARS)).toString());
    this.refusedTotal += 1;
    this.refusals.unshift({
      at: Date.now(),
      from,
      to: kept(to),
      code: code as RefusalCode,
      ...(full === undefined ? {} : { full: kept(full) }),
    });
    this.refusals.length = Math.min(this.refusals.length, REFUSALS_KEPT);
  }

  private handleAuthLine(conn: ConnState, rec: Record<string, unknown>, id: number): void {
    const type = typeof rec.type === 'string' ? rec.type : '';
    if (type !== 'auth') {
      this.replyErr(conn.socket, id, 'auth_required', 'authenticate with a token before anything else');
      conn.socket.destroy();
      return;
    }
    let expected: string;
    try {
      expected = readToken(this.paths);
    } catch (err) {
      const code: ErrorCode = err instanceof MurmurError ? err.code : 'internal';
      this.replyErr(conn.socket, id, code, err instanceof Error ? err.message : String(err));
      conn.socket.destroy();
      return;
    }
    const token = rec.token;
    if (typeof token !== 'string' || token !== expected) {
      this.replyErr(conn.socket, id, 'bad_token', 'invalid token');
      conn.socket.destroy();
      return;
    }
    conn.authenticated = true;
    this.replyOk(conn.socket, id, null);
  }

  // Dispatch by type. Every handler path is inside the caller's try, so an
  // unexpected throw lands in the wrap: MurmurError keeps its code, anything
  // else becomes internal.
  private async handleMessage(conn: ConnState, rec: Record<string, unknown>, id: number): Promise<void> {
    const type = typeof rec.type === 'string' ? rec.type : '';
    switch (type) {
      case 'auth':
        throw badRequest('connection is already authenticated');
      case 'register':
        this.replyOk(conn.socket, id, await this.handleRegister(conn, rec));
        return;
      case 'hook':
        this.replyOk(conn.socket, id, this.handleHook(conn, rec));
        return;
      case 'session': {
        const result = await this.handleSession(conn, rec);
        this.replyOk(conn.socket, id, result);
        return;
      }
      case 'delivered':
        this.replyOk(conn.socket, id, this.handleDelivered(conn, rec));
        return;
      case 'native-register':
        this.replyOk(conn.socket, id, this.handleNativeRegister(rec));
        return;
      case 'send': {
        const result = await this.handleSend(conn, rec);
        this.answer(conn, id, type, result);
        return;
      }
      case 'reply': {
        const result = await this.handleReply(conn, rec);
        this.answer(conn, id, type, result);
        return;
      }
      case 'ack':
        this.answer(conn, id, type, this.handleAck(conn, rec));
        return;
      case 'read':
        this.answer(conn, id, type, this.handleRead(conn, rec));
        return;
      case 'inbox':
        this.answer(conn, id, type, this.handleInbox(conn, rec));
        return;
      case 'threads':
        this.answer(conn, id, type, this.handleThreads(conn, rec));
        return;
      case 'thread':
        this.answer(conn, id, type, this.handleThread(conn, rec));
        return;
      case 'file-put':
        this.replyOk(conn.socket, id, this.handleFilePut(conn, rec));
        return;
      case 'file-get':
        this.replyOk(conn.socket, id, this.handleFileGet(conn, rec));
        return;
      case 'pin':
        this.answer(conn, id, type, this.handlePin(conn, rec));
        return;
      case 'thread-update': {
        const result = await this.handleThreadUpdate(conn, rec);
        this.ntfy.poke();
        this.assistant.poke();
        this.replyOk(conn.socket, id, result);
        return;
      }
      case 'search':
        this.answer(conn, id, type, this.handleSearch(conn, rec));
        return;
      case 'tail':
        this.replyOk(conn.socket, id, this.handleTail(conn, rec));
        return;
      case 'collect':
        this.answer(conn, id, type, this.handleCollect(conn, rec));
        return;
      case 'wait':
        // Replies itself: immediately when met, otherwise from a timer.
        this.handleWait(conn, rec, id);
        return;
      case 'groups':
        this.answer(conn, id, type, this.handleGroups(conn, rec));
        return;
      case 'status':
        this.answer(conn, id, type, this.handleStatus(rec));
        return;
      // Not answer(): a handoff counts nothing as served.
      case 'handoff':
        this.replyOk(conn.socket, id, this.handleHandoff(conn, rec));
        return;
      case 'handoff_summary':
        this.replyOk(conn.socket, id, await this.handleHandoffSummary(conn, rec));
        return;
      case 'health':
        this.replyOk(conn.socket, id, this.handleHealth(conn));
        return;
      case 'ntfy':
        this.replyOk(conn.socket, id, await this.handleNtfy(conn, rec));
        return;
      case 'assistant':
        this.replyOk(conn.socket, id, await this.handleAssistant(conn, rec));
        return;
      case 'commits':
        this.replyOk(conn.socket, id, await this.handleCommits(conn, rec));
        return;
      case 'work':
        this.replyOk(conn.socket, id, this.commits.report(conn.handle, rec));
        return;
      case 'peer':
        this.replyOk(conn.socket, id, this.handlePeer(conn, rec));
        return;
      case 'prune':
        this.replyOk(conn.socket, id, this.handlePrune());
        return;
      case 'usage':
        this.replyOk(conn.socket, id, this.handleUsage(conn, rec));
        return;
      case 'map':
        this.replyOk(conn.socket, id, this.handleMap(conn, rec));
        return;
      case 'fetch-push':
        this.replyOk(conn.socket, id, this.handleFetchPush(conn, rec));
        return;
      default:
        throw badRequest('unknown message type: ' + String(rec.type));
    }
  }

  // Handlers.

  // See RegisterMessage for the identity rules.
  private async handleRegister(conn: ConnState, rec: Record<string, unknown>): Promise<RegisterResult> {
    const kind = reqEnum<ClientKind>(rec, 'clientKind', CLIENT_KINDS);
    const handle = optString(rec, 'handle');
    const display = optString(rec, 'display');
    const role = optString(rec, 'role');
    const host = rec.host === undefined ? undefined : reqHost(rec.host);
    const ancestors = optNumberArray(rec, 'ancestors');
    const machine = validBootId(rec.machine);
    const client = optEnum<CliName>(rec, 'client', CLI_NAMES) ?? 'other';
    const cwd = optString(rec, 'cwd');
    const owner = optBool(rec, 'owner') === true;
    const live = kind === 'mcp' || kind === 'adapter';
    let resolved: string;
    conn.via = null;
    conn.export = optBool(rec, 'export') === true;
    conn.cli = kind === 'cli';
    // A rename registers again without these, so only a given value changes them.
    const listen = optBool(rec, 'listen');
    if (host !== undefined) {
      conn.host = host;
    }
    if (live && listen !== undefined) {
      conn.listening = listen;
    }
    if (owner) {
      resolved = this.ownerHandle();
      if (ancestors !== undefined) {
        conn.via = this.core.sessionForAncestors(ancestors, machine)?.handle ?? null;
      }
    } else if (host !== undefined) {
      const session = this.core.sessionForHost(host);
      if (session === null) {
        if (handle !== undefined) {
          throw badRequest('this session has not announced itself yet (no hook has run); name it after its first prompt');
        }
        // No hook announced this host yet: bind when one does, or on first use.
        conn.live = live;
        conn.pendingHost = { host, client, ...(cwd !== undefined ? { cwd } : {}) };
        return { handle: '', owner: false };
      }
      resolved = handle === undefined ? session.handle : this.core.renameSession(session, handle);
      this.rebind(session.handle, resolved, session);
    } else if (ancestors !== undefined && handle === undefined) {
      resolved = this.core.sessionForAncestors(ancestors, machine)?.handle ?? this.ownerHandle();
    } else if (handle !== undefined) {
      resolved = this.core.register({ handle }).handle;
    } else {
      throw badRequest('register needs a handle, a host, ancestors or owner');
    }
    if (display !== undefined || role !== undefined) {
      const peer = this.store.getPeer(resolved);
      this.store.upsertPeer(resolved, display ?? null, role ?? null, peer?.isOwner === true, Date.now());
    }
    this.bind(conn, resolved, live);
    conn.dashboard = owner && optBool(rec, 'dashboard') === true;
    this.core.touchSeen(resolved);
    if (live && listen === true) {
      // A listener that comes (back) up gets what waited for it.
      await this.pushQueued(resolved);
    }
    return { handle: resolved, owner: this.store.getPeer(resolved)?.isOwner === true };
  }

  private ownerHandle(): string {
    const owner = this.store.listPeers().find((peer) => peer.isOwner);
    if (owner === undefined) {
      throw badRequest('no owner peer; run murmur init');
    }
    return owner.handle;
  }

  private handleHook(conn: ConnState, rec: Record<string, unknown>): null {
    const event = reqEnum<HookEvent>(rec, 'event', HOOK_EVENTS);
    const handle = reqString(rec, 'handle');
    // sessionHint rides on the wire; core.hookState has no use for it.
    optString(rec, 'sessionHint');
    // hookState creates the peer row when the handle is new (ensurePeer).
    this.core.hookState(handle, event);
    this.bind(conn, handle, false);
    return null;
  }

  // A connection's host reference against a stored session host: pid, start
  // and machine (null is this broker's own machine).
  private atRow(ref: HostRef, row: { hostPid: number; hostStart: string; hostMachine: string | null }): boolean {
    return ref.hostPid === row.hostPid && ref.hostStart === row.hostStart && this.core.machineKey(ref) === row.hostMachine;
  }

  private sameRef(a: HostRef, b: HostRef): boolean {
    return a.hostPid === b.hostPid && a.hostStart === b.hostStart && this.core.machineKey(a) === this.core.machineKey(b);
  }

  private async handleSession(conn: ConnState, rec: Record<string, unknown>): Promise<SessionResult> {
    const event = reqEnum<HookEvent>(rec, 'event', SESSION_EVENTS);
    const client = reqEnum<CliName>(rec, 'client', CLI_NAMES);
    const cliSessionId = rec.cliSessionId === null ? null : reqString(rec, 'cliSessionId');
    const host = reqHost(rec.host);
    const transcriptPath = optString(rec, 'transcriptPath');
    const cwd = optString(rec, 'cwd');
    const handle = optString(rec, 'handle');
    const title = optString(rec, 'title');
    const listen = optBool(rec, 'listen') === true;
    const ask = rec.ask === null ? null : optString(rec, 'ask')?.slice(0, MAX_BODY_CHARS);
    const typed = optBool(rec, 'typed') === true;
    const compacted = optBool(rec, 'compacted') === true;
    const stopped = optString(rec, 'stopped')?.slice(0, STOPPED_CHARS);
    const { start } = rec;
    if (start !== undefined && start !== 'kept' && !Number.isInteger(start)) {
      throw badRequest('start must be a message id or kept');
    }
    let native: { socketPath: string; token: string } | undefined;
    if (rec.native !== undefined) {
      if (typeof rec.native !== 'object' || rec.native === null) {
        throw badRequest('native must be an object');
      }
      const nat = rec.native as Record<string, unknown>;
      native = { socketPath: reqString(nat, 'socketPath'), token: reqString(nat, 'token') };
    }
    // A title can rename the session, so find the name it had before.
    const before = (cliSessionId === null ? null : this.store.sessionByCliId(client, cliSessionId)) ?? this.core.sessionForHost(host, undefined, { cliSessionId, ...(cwd !== undefined ? { cwd } : {}) });
    const session = this.core.sessionEvent({
      event,
      client,
      cliSessionId,
      host,
      ...(transcriptPath !== undefined ? { transcriptPath } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(handle !== undefined ? { handle } : {}),
      ...(native !== undefined ? { native } : {}),
      ...(stopped !== undefined ? { stopped } : {}),
      compacted,
    });
    // A goodbye that changed nothing: the session runs on in another process, and nobody is told it left.
    if (event === 'session-end' && session.state !== 'ended') {
      return { handle: session.handle };
    }
    if (before !== null) {
      this.rebind(before.handle, session.handle, session);
    }
    conn.listening = listen;
    conn.ownsSession = listen;
    conn.host = host;
    this.bind(conn, session.handle, listen);
    // MCP servers of this session that registered before it announced itself.
    for (const other of this.conns) {
      const pending = other.pendingHost;
      if (pending !== null && this.sameRef(pending.host, host)) {
        this.bind(other, session.handle, other.live);
      }
    }
    if (event === 'prompt') {
      this.core.startTurn(session.id, typed ? null : (start as number | 'kept' | undefined) ?? null);
    }
    await this.keepAsk(session.id, event, ask, typed);
    if (event === 'session-end') {
      this.notifyPeerOffline(session.handle);
      return { handle: session.handle };
    }
    this.proof.recheck(session.handle);
    // Before the pushes: what the start text says, no pushed message says again.
    const said = event === 'session-start' ? this.groupsAtStart(session.handle) : {};
    if (event === 'session-start') {
      conn.intro = said.intro?.length ?? 0;
    }
    if (event === 'session-start' || listen) {
      // A session that comes (back) up gets what waited for it.
      await this.pushQueued(session.handle);
    }
    const work = event === 'stop' ? this.commits.askAt(session) : undefined;
    return { handle: session.handle, ...said, ...(work === undefined ? {} : { work }) };
  }

  // The open question of a session in the owner's inbox. It must never fail a
  // hook, and a refusal is not counted: nobody sent anything.
  private async keepAsk(sessionId: number, event: HookEvent, ask: string | null | undefined, typed: boolean): Promise<void> {
    try {
      if ((event === 'stop' || event === 'ask') && typeof ask === 'string' && ask !== '') {
        const sent = this.core.askOwner(sessionId, ask, event === 'ask');
        if (sent !== null) {
          await this.executePushes(sent.pushes);
        }
      } else if ((event === 'prompt' && typed) || event === 'answered' || event === 'session-end') {
        // The closing window answers what it asked, not what a stop asked.
        this.core.settleAsk(sessionId, event === 'answered');
      }
    } catch {
      // The session stays as it was.
    }
  }

  // An adapter reports that its session accepted these pushed messages.
  private handleDelivered(conn: ConnState, rec: Record<string, unknown>): DeliveredResult {
    const handle = this.requireBoundHandle(conn);
    const ids = reqNumberArray(rec, 'ids');
    const delivered: number[] = [];
    for (const messageId of ids) {
      // The MCP server took the bell; only the pull proves the words arrived.
      if (!this.rung.has(rungKey(messageId, handle)) && this.markDeliveredHop(messageId, handle)) {
        delivered.push(messageId);
      }
    }
    return { delivered };
  }

  // Never requireBoundHandle here: it creates a session, and asking must not.
  private handleUsage(conn: ConnState, rec: Record<string, unknown>): UsageResult | UsageListResult | UsagePartResult {
    if (optBool(rec, 'list') === true) {
      this.requireOwner(conn, 'reads usage');
      const days = reqNumber(rec, 'days');
      if (!USAGE_PERIODS.includes(days)) {
        throw badRequest('days must be 7, 14 or 0');
      }
      const day = optDay(rec);
      const handle = optString(rec, 'handle');
      const only = { ...(day === undefined ? {} : { day }), ...(handle === undefined ? {} : { handle }) };
      const of = optEnum(rec, 'of', USAGE_PARTS);
      return of === undefined ? this.core.usageList(days, optString(rec, 'group'), only) : this.core.usagePart(of, days, optString(rec, 'group'), only);
    }
    if (rec.report !== undefined) {
      const report = reqUsageReport(rec.report);
      if (conn.handle === null || this.store.getPeer(conn.handle)?.isOwner === true) {
        throw badRequest('report needs a session connection');
      }
      this.store.putSpent(conn.handle, report, Date.now());
    }
    const row = conn.host === null ? null : this.core.sessionForHost(conn.host);
    if (row === null || row.cliSessionId === null || row.transcriptPath === null) {
      return { record: null };
    }
    return { record: { id: row.cliSessionId, client: row.client, path: row.transcriptPath } };
  }

  private handleNativeRegister(rec: Record<string, unknown>): null {
    const handle = reqString(rec, 'handle');
    const socketPath = reqString(rec, 'socketPath');
    const token = reqString(rec, 'token');
    this.core.registerNative({ handle, socketPath, token });
    return null;
  }

  private async handleSend(conn: ConnState, rec: Record<string, unknown>): Promise<SendResult> {
    const sender = this.requireBoundHandle(conn);
    const threadId = reqNumberOrNull(rec, 'threadId');
    const to = reqStringArray(rec, 'to');
    const body = reqString(rec, 'body');
    const references = optStringArray(rec, 'references');
    const mode = optEnum<DeliveryMode>(rec, 'mode', DELIVERY_MODES);
    const kind = optEnum<MessageKind>(rec, 'kind', MESSAGE_KINDS);
    const supersedes = optNumber(rec, 'supersedes');
    const newThread = optBool(rec, 'newThread');
    const arg: {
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
      files?: number[];
      via: string | null;
      dashboard: boolean;
    } = {
      threadId,
      to,
      body,
      via: conn.via,
      dashboard: conn.dashboard,
    };
    if (references !== undefined) {
      arg.references = references;
    }
    if (mode !== undefined) {
      arg.mode = mode;
    }
    if (kind !== undefined) {
      arg.kind = kind;
    }
    if (supersedes !== undefined) {
      arg.supersedes = supersedes;
    }
    if (newThread !== undefined) {
      arg.newThread = newThread;
    }
    const topic = optString(rec, 'topic');
    if (topic !== undefined) {
      arg.topic = topic;
    }
    const purpose = optString(rec, 'purpose');
    if (purpose !== undefined) {
      arg.purpose = purpose;
    }
    const files = optNumberArray(rec, 'files');
    if (files !== undefined) {
      arg.files = files;
    }
    const { result, pushes } = this.core.send(sender, arg);
    // Pushes run before the reply so the sender sees the states they left.
    await this.executePushes(pushes);
    result.deliveries = this.core.deliveriesOf(result.messageId);
    // Notify mode (kind fyi or status defaults to it) sends no notice to anyone: a notice
    // would start a model turn, so the message waits as a card for the next prompt.
    this.checkWaiters(result.threadId);
    return result;
  }

  private async handleReply(conn: ConnState, rec: Record<string, unknown>): Promise<ReplyResult> {
    const sender = this.requireBoundHandle(conn);
    const messageId = reqNumber(rec, 'messageId');
    const body = reqString(rec, 'body');
    const verdict = optEnum<Verdict>(rec, 'verdict', VERDICTS);
    const references = optStringArray(rec, 'references');
    const kind = optEnum<MessageKind>(rec, 'kind', MESSAGE_KINDS);
    const arg: { messageId: number; body: string; verdict?: Verdict; references?: string[]; kind?: MessageKind; via: string | null; to?: string[]; files?: number[]; dashboard: boolean } = {
      messageId,
      body,
      via: conn.via,
      dashboard: conn.dashboard,
    };
    if (kind !== undefined) {
      arg.kind = kind;
    }
    if (verdict !== undefined) {
      arg.verdict = verdict;
    }
    if (references !== undefined) {
      arg.references = references;
    }
    const to = optStringArray(rec, 'to');
    if (to !== undefined) {
      arg.to = to;
    }
    const files = optNumberArray(rec, 'files');
    if (files !== undefined) {
      arg.files = files;
    }
    const { result, pushes } = this.core.reply(sender, arg);
    // Notify-mode replies wait as cards for the next prompt, with no notice.
    await this.executePushes(pushes);
    this.checkWaiters(result.threadId);
    return result;
  }

  private handleAck(conn: ConnState, rec: Record<string, unknown>): AckResult {
    const handle = this.requireBoundHandle(conn);
    const ids = reqNumberArray(rec, 'ids');
    // Mirror core.ack's eligibility filter (a delivery row for this handle in
    // delivered or sent) so the reply can carry the acknowledged ids, which
    // is the shape AckResult promises.
    const acknowledged: number[] = [];
    const threadIds = new Set<number>();
    for (const messageId of ids) {
      const message = this.store.messageById(messageId);
      if (message === null) {
        continue;
      }
      const delivery = this.store.getDeliveries(messageId).find((d) => d.recipient === handle);
      if (delivery === undefined || (delivery.state !== 'delivered' && delivery.state !== 'sent')) {
        continue;
      }
      acknowledged.push(messageId);
      threadIds.add(message.threadId);
    }
    this.core.ack(handle, ids);
    for (const threadId of threadIds) {
      this.checkWaiters(threadId);
    }
    return { acknowledged };
  }

  private handleRead(conn: ConnState, rec: Record<string, unknown>): ReadResult {
    const handle = this.requireBoundHandle(conn);
    const ids = reqNumberArray(rec, 'ids');
    const messages = this.core.read(handle, ids);
    for (const message of messages) {
      this.checkWaiters(message.threadId);
    }
    return { messages: this.withFileLines(conn, messages, false) };
  }

  private handleInbox(conn: ConnState, rec: Record<string, unknown>): InboxResult {
    const handle = this.requireBoundHandle(conn);
    const unreadOnly = reqBool(rec, 'unreadOnly');
    const other = optString(rec, 'handle');
    if (other === undefined || other === handle) {
      return this.forDashboard(conn, this.core.inbox(handle, unreadOnly));
    }
    this.requireOwner(conn, 'reads another inbox');
    if (this.store.getPeer(other) === null) {
      throw new MurmurError('unknown_handle', 'unknown handle: ' + other);
    }
    return this.forDashboard(conn, this.core.inbox(other, unreadOnly, true));
  }

  private forDashboard(conn: ConnState, result: InboxResult): InboxResult {
    if (!conn.dashboard) {
      return result;
    }
    const threads = result.threads.map((t) => {
      const { group, name, direct, general } = this.store.threadMeta(t.threadId)!;
      return { ...t, group, name, ...(direct === undefined ? {} : { direct }), ...(general === undefined ? {} : { general }), ...this.core.titled(t.threadId) };
    });
    const waits = result.handle === conn.handle
      ? { waits: this.store.waitingOwner(result.handle).map(({ conversation, id, root }) => ({ conversation, id, ...(root === undefined ? {} : { root }) })) }
      : {};
    return { ...result, threads, upTo: this.store.newestMessageId(), ...waits };
  }

  private handleThread(conn: ConnState, rec: Record<string, unknown>): ThreadResult {
    const sinceSeq = reqNumberOrNull(rec, 'sinceSeq');
    const messageId = optNumber(rec, 'messageId');
    let threadId: number;
    if (rec.threadId === null && messageId !== undefined) {
      const message = this.store.messageById(messageId);
      if (message === null) {
        throw new MurmurError('unknown_message', 'unknown message: ' + String(messageId));
      }
      threadId = message.threadId;
    } else {
      threadId = reqNumber(rec, 'threadId');
    }
    const around = optNumber(rec, 'around');
    const roots = optBool(rec, 'roots') === true;
    const before = optNumber(rec, 'before');
    const root = optNumber(rec, 'root');
    if (roots || root !== undefined) {
      this.requireOwner(conn, 'reads conversations');
    }
    const view = root !== undefined ? this.core.conversationView(threadId, root)
      : this.core.threadView(threadId, sinceSeq, reqBool(rec, 'full'), messageId, around, optNumber(rec, 'radius'));
    if (roots) {
      Object.assign(view, { messages: [] }, this.core.roots(threadId, before));
    }
    // Its newest rows, or all since a seq.
    if (messageId === undefined && around === undefined && conn.handle !== null && !conn.export) {
      this.core.sawThread(conn.handle, threadId, view.latestSeq);
    }
    // The command line prints no purpose and no note, so a read of it tells none.
    if (conn.handle !== null && !conn.export && !conn.cli) {
      this.core.readAbout(conn.handle, view);
    }
    if (messageId !== undefined && optBool(rec, 'replyTo') === true) {
      view.replyTo = this.core.replyTo(messageId, this.requireBoundHandle(conn));
    }
    if (optBool(rec, 'mentions') === true) {
      view.mentions = this.core.mentions(threadId);
      view.attached = this.core.attached(threadId);
    }
    const radius = optNumber(rec, 'radius') ?? 10;
    const first = (sinceSeq !== null && sinceSeq < 0) || (around !== undefined && around <= radius);
    const shown = !this.isOwner(conn) ? { ...view, ...this.core.handoffView(threadId, conn.handle, first && !conn.export) } : {
      ...view,
      ...this.core.handoffView(threadId, null, true),
      ...this.core.titled(threadId),
      ...(messageId === undefined ? {} : { root: this.core.rootOf(messageId) }),
      ...(view.direct === undefined ? {} : { earlier: this.core.earlier(view.direct) }),
    };
    shown.messages = this.withFileLines(conn, shown.messages, optBool(rec, 'away') === true);
    const marked = this.isOwner(conn) ? this.core.withPins(shown, threadId) : shown;
    return optBool(rec, 'deliveries') === true ? this.core.withDeliveries(marked, threadId) : marked;
  }

  // A session reads each file of a message under its text; the owner and an export take the files field.
  // away: what a connection without a handle says of its own machine.
  private withFileLines<T extends ThreadResult['messages'][number]>(conn: ConnState, messages: T[], away: boolean): T[] {
    if (conn.export || this.isOwner(conn)) {
      return messages;
    }
    const far = conn.handle === null ? away : !this.core.here(conn.handle);
    return messages.map((m) => (m.files === undefined || !('body' in m) ? m : { ...m, body: String(m.body) + this.core.fileLines(m.id, far) }));
  }

  private handleFilePut(conn: ConnState, rec: Record<string, unknown>): FilePutResult {
    const by = this.requireBoundHandle(conn);
    const name = reqString(rec, 'name');
    const size = reqNumber(rec, 'size');
    const offset = reqNumber(rec, 'offset');
    const data = reqString(rec, 'data');
    if (offset === 0) {
      conn.upload = null;
      if (size === 0) {
        throw badRequest('an empty file is refused');
      }
      if (size > FILE_MAX) {
        throw badRequest('a file is at most ' + sizeText(FILE_MAX));
      }
      if (!Number.isInteger(size) || size < 0) {
        throw badRequest('size must be a whole number of bytes');
      }
      conn.upload = { name: cleanName(name), size, got: 0, pieces: [] };
    }
    const upload = conn.upload;
    if (upload === null || offset !== upload.got) {
      throw badRequest('offset must be ' + String(upload?.got ?? 0) + ', what has arrived');
    }
    const piece = Buffer.from(data, 'base64');
    if (upload.got + piece.length > upload.size) {
      conn.upload = null;
      throw badRequest('more bytes than the size said');
    }
    upload.pieces.push(piece);
    upload.got += piece.length;
    if (upload.got < upload.size) {
      return { got: upload.got };
    }
    conn.upload = null;
    const bytes = Buffer.concat(upload.pieces);
    const sha = shaOf(bytes);
    const type = typeOf(bytes);
    if (!this.store.hasContent(sha) && this.store.contentBytes() + bytes.length > this.fileTotalMax) {
      throw badRequest('the files are full: ' + sizeText(this.fileTotalMax) + ' in all');
    }
    keepFile(this.filesDir, diskName(sha, type), bytes);
    const file = { name: upload.name, type, size: bytes.length };
    const id = this.store.addFile({ sha, by, ...file }, Date.now());
    return { got: bytes.length, file: { id, ...file } };
  }

  // Whoever may read a message may read its files, and every connection with the token reads every thread.
  // Before it is sent, only who uploaded it.
  private handleFileGet(conn: ConnState, rec: Record<string, unknown>): FileGetResult {
    const fileId = reqNumber(rec, 'fileId');
    const offset = reqNumber(rec, 'offset');
    const found = this.store.fileById(fileId);
    if (found === null || !(found.by === conn.handle || this.store.fileInMessage(fileId))) {
      throw new MurmurError('unknown_file', 'unknown file: ' + String(fileId));
    }
    const { id, name, type, size, sha } = found;
    if (!Number.isInteger(offset) || offset < 0 || offset > size) {
      throw badRequest('offset must be 0 to ' + String(size));
    }
    const piece = Buffer.alloc(Math.min(FILE_PIECE, size - offset));
    const fd = openSync(this.core.filePath(found), 'r');
    try {
      readSync(fd, piece, 0, piece.length, offset);
    } finally {
      closeSync(fd);
    }
    return { file: { id, name, type, size }, sha, data: piece.toString('base64'), end: offset + piece.length === size };
  }

  // Only what was never sent goes, a day after its upload; content goes with its last row.
  private sweepFiles(): void {
    const before = Date.now() - UNSENT_MS;
    for (const gone of this.store.dropUnsentFiles(before)) {
      // force: already gone is fine.
      rmSync(this.core.filePath(gone), { force: true });
    }
    clearOld(this.filesDir, before, (name) => name.endsWith('.tmp'));
  }

  private async handleThreadUpdate(conn: ConnState, rec: Record<string, unknown>): Promise<ThreadInfo> {
    const caller = this.requireBoundHandle(conn);
    const threadId = reqNumber(rec, 'threadId');
    const state = optEnum<ThreadState>(rec, 'state', THREAD_STATES);
    const archived = optBool(rec, 'archived');
    const left = optBool(rec, 'left');
    const handle = optString(rec, 'handle');
    if (rec.name !== undefined && rec.name !== null && typeof rec.name !== 'string') {
      throw badRequest('name must be a string or null');
    }
    for (const field of ['group', 'purpose', 'note']) {
      if (rec[field] !== undefined && rec[field] !== null && typeof rec[field] !== 'string') {
        throw badRequest(field + ' must be a string or null');
      }
    }
    const { info, pushes } = this.core.updateThread(caller, {
      threadId,
      via: conn.via,
      ...(rec.name === undefined ? {} : { name: rec.name as string | null }),
      ...(state === undefined ? {} : { state }),
      ...(archived === undefined ? {} : { archived }),
      ...(rec.group === undefined ? {} : { group: rec.group as string | null }),
      ...(rec.purpose === undefined ? {} : { purpose: rec.purpose as string | null }),
      ...(rec.note === undefined ? {} : { note: rec.note as string | null }),
      ...(left === undefined ? {} : { left }),
      ...(handle === undefined ? {} : { handle }),
    });
    await this.executePushes(pushes);
    this.checkWaiters(threadId);
    return this.isOwner(conn) ? { ...info, ...this.core.titled(threadId) } : info;
  }

  private handleMap(conn: ConnState, rec: Record<string, unknown>): MapResult {
    this.requireOwner(conn, 'reads the map');
    const sinceMs = reqNumber(rec, 'sinceMs');
    if (sinceMs < 0) {
      throw badRequest('sinceMs must be 0 or more');
    }
    const handle = optString(rec, 'handle');
    const group = optString(rec, 'group');
    const tree = optBool(rec, 'tree') === true;
    return this.core.map({ sinceMs, tree, ...(handle === undefined ? {} : { handle }), ...(group === undefined ? {} : { group }) });
  }

  private handleSearch(conn: ConnState, rec: Record<string, unknown>): SearchResult {
    const kinds = optKinds(rec);
    const arg: Parameters<MurmurCore['search']>[0] = { query: reqString(rec, 'query') };
    if (kinds !== undefined) {
      arg.kinds = kinds;
    }
    const sender = optString(rec, 'sender');
    if (sender !== undefined) {
      arg.sender = sender;
    }
    const threadId = optNumber(rec, 'threadId');
    if (threadId !== undefined) {
      arg.threadId = threadId;
    }
    const sinceMs = optNumber(rec, 'sinceMs');
    if (sinceMs !== undefined) {
      arg.sinceMs = sinceMs;
    }
    const group = optString(rec, 'group');
    if (group !== undefined) {
      arg.group = group;
    }
    const current = optBool(rec, 'current');
    if (current !== undefined) {
      arg.current = current;
    }
    const limit = optNumber(rec, 'limit');
    if (limit !== undefined) {
      arg.limit = limit;
    }
    const offset = optNumber(rec, 'offset');
    const sort = optString(rec, 'sort');
    if (sort !== undefined) {
      if (sort !== 'new') {
        throw badRequest('sort must be new');
      }
      arg.sort = sort;
    }
    if (offset !== undefined) {
      this.requireOwner(conn, 'pages through a search');
      if (!Number.isSafeInteger(offset) || offset < 0) {
        throw badRequest('offset must be a whole number, 0 or more');
      }
      arg.offset = offset;
    }
    const found = this.core.search(arg);
    // An agent may go on to Entire with words; a narrowed search and an id stay here.
    const narrowed = [kinds, sender, threadId, current === true ? current : undefined].some((v) => v !== undefined);
    const deeper = this.isOwner(conn) || narrowed || /^\s*[mt]?\d+\s*$/.test(arg.query) ? undefined : this.commits.places();
    return deeper === undefined ? found : { ...found, deeper };
  }

  private handleTail(conn: ConnState, rec: Record<string, unknown>): TailResult {
    return this.core.tail(reqNumber(rec, 'afterId'), optNumber(rec, 'limit'), optNumber(rec, 'changedAfter'), this.isOwner(conn));
  }

  private handleThreads(conn: ConnState, rec: Record<string, unknown>): ThreadListEntry[] {
    const limit = rec.limit === undefined ? THREADS_DEFAULT : reqNumber(rec, 'limit');
    if (!Number.isInteger(limit) || limit < 1) {
      throw badRequest('limit must be a positive integer');
    }
    let before: { lastAt: number; threadId: number } | undefined;
    if (rec.before !== undefined) {
      if (typeof rec.before !== 'object' || rec.before === null) {
        throw badRequest('before must be an object with lastAt and threadId');
      }
      const b = rec.before as Record<string, unknown>;
      before = { lastAt: reqNumber(b, 'lastAt'), threadId: reqNumber(b, 'threadId') };
    }
    const pendingFor = optBool(rec, 'pending') === true ? this.requireBoundHandle(conn) : undefined;
    const group = optString(rec, 'group');
    const filter = optEnum<ThreadFilter>(rec, 'filter', THREAD_FILTERS);
    const participant = optString(rec, 'participant');
    const kinds = optKinds(rec);
    const text = optString(rec, 'text');
    const words = wordsOf(optString(rec, 'words') ?? '');
    return this.threadRows(conn, Math.min(limit, THREADS_MAX), before, pendingFor, {
      ...(group === undefined ? {} : { group }),
      ...(filter === undefined ? {} : { filter }),
      ...(participant === undefined ? {} : { participant }),
      ...(kinds === undefined ? {} : { kinds }),
      ...(text === undefined ? {} : { text }),
      ...(words.length === 0 ? {} : { words }),
    });
  }

  // The rows of a thread list; the owner's carry titles.
  private threadRows(conn: ConnState, limit: number, before: { lastAt: number; threadId: number } | undefined, pendingFor: string | undefined, filters: ThreadFilters): ThreadListEntry[] {
    const owner = this.isOwner(conn);
    const listed = this.core.threadList(limit, before, pendingFor, { ...(owner ? { titles: true as const } : {}), ...filters });
    return owner ? listed.map((t) => ({ ...t, ...this.core.titled(t.threadId) })) : listed;
  }

  private handlePin(conn: ConnState, rec: Record<string, unknown>): PinsResult {
    this.requireOwner(conn, 'pins');
    const threadId = optNumber(rec, 'threadId');
    const messageId = optNumber(rec, 'messageId');
    const on = optBool(rec, 'on');
    if (threadId !== undefined || messageId !== undefined) {
      if (on === undefined || (threadId !== undefined && messageId !== undefined)) {
        throw badRequest('a pin takes threadId or messageId, not both, and on');
      }
      this.core.pin(threadId, messageId, on);
    }
    // The rows carry pending and kinds, as the dashboard's thread list asks for them.
    return { pins: this.core.pins((ids) => this.threadRows(conn, ids.length, undefined, conn.handle!, { ids })) };
  }

  private handleCollect(conn: ConnState, rec: Record<string, unknown>): CollectResult {
    const threadId = reqNumber(rec, 'threadId');
    return this.core.collect(threadId, conn.handle);
  }

  private handleGroups(conn: ConnState, rec: Record<string, unknown>): GroupsResult[] {
    const action = reqEnum<GroupAction>(rec, 'action', GROUP_ACTIONS);
    if (action === 'rename' || action === 'conversation') {
      this.requireOwner(conn, 'renames a group or picks its conversation');
    }
    if (action === 'starters') {
      this.requireOwner(conn, 'sets who starts threads in a group');
    }
    const about: { description?: string | null; note?: string | null } = {};
    if (action === 'about') {
      this.requireOwner(conn, 'changes what a group is for');
      for (const field of ['description', 'note'] as const) {
        const value = rec[field];
        if (value !== undefined && value !== null && typeof value !== 'string') {
          throw badRequest(field + ' must be a string or null');
        }
        if (value !== undefined) {
          about[field] = value;
        }
      }
    }
    const starters = action === 'starters' ? reqEnum(rec, 'starters', ['all', 'owner'] as const) : undefined;
    const name = optString(rec, 'name');
    // Deleted and made again, the group would have lost its setting.
    if (action === 'delete' && this.core.ownerStarts(name)) {
      this.requireOwner(conn, 'deletes a group in which only they start threads');
    }
    if (action === 'delete' && this.core.hasAbout(name)) {
      this.requireOwner(conn, 'deletes a group that has a description or a note');
    }
    const members = optStringArray(rec, 'members');
    const to = optString(rec, 'to');
    const detail = optBool(rec, 'detail');
    const listed = this.core.groups(action, name, members, {
      ...(to === undefined ? {} : { to }),
      ...(rec.threadId === undefined ? {} : { threadId: reqNumberOrNull(rec, 'threadId') }),
      ...(detail === undefined ? {} : { detail }),
      ...(starters === undefined ? {} : { starters }),
      ...about,
    });
    // The group's topic goes with its name, or with the group.
    const bare = (v: string): string => v.replace(/^@/, '');
    if (action === 'rename') {
      this.ntfy.renameGroup(bare(name!), bare(to!));
    } else if (action === 'delete') {
      this.ntfy.dropGroup(bare(name!));
    }
    return listed;
  }

  private async handleNtfy(conn: ConnState, rec: Record<string, unknown>): Promise<NtfyState | NtfyTestResult> {
    this.requireOwner(conn, 'sets up ntfy');
    if (!conn.dashboard) {
      throw badRequest('only the dashboard sets up ntfy');
    }
    const action = reqEnum(rec, 'action', ['reload', 'state', 'test'] as const);
    if (action === 'test') {
      return this.ntfy.test(rec.group === null ? null : reqString(rec, 'group'));
    }
    if (action === 'reload') {
      this.ntfy.reload();
    }
    return this.ntfy.state();
  }

  private async handleAssistant(conn: ConnState, rec: Record<string, unknown>): Promise<AssistantState | AssistantModelsResult | AssistantTryResult | AssistantUndoResult> {
    this.requireOwner(conn, 'sets up the assistant');
    if (!conn.dashboard) {
      throw badRequest('only the dashboard sets up the assistant');
    }
    const action = reqEnum(rec, 'action', ASSISTANT_ACTIONS);
    if (action === 'models') {
      if (rec.key !== undefined && !validKey(rec.key)) {
        throw badRequest(BAD_KEY);
      }
      return this.assistant.models(reqEnum(rec, 'provider', PROVIDERS), optString(rec, 'address') ?? null, rec.key);
    }
    if (action === 'try') {
      return this.assistant.try();
    }
    if (action === 'undo') {
      return { undone: this.assistant.undo(reqNumber(rec, 'change')) };
    }
    if (action === 'reload') {
      this.assistant.reload();
    }
    const state = this.assistant.state();
    return { ...state, changes: state.changes.map((c) => ({ ...c, label: this.core.titled(c.threadId).label })) };
  }

  private async handleCommits(conn: ConnState, rec: Record<string, unknown>): Promise<CommitsResult | CommitDetail | CommitOpenResult | DeeperResult | ReturnType<Commits['work']> | ReturnType<Commits['sessions']>> {
    this.requireOwner(conn, 'reads the commits');
    const action = reqEnum(rec, 'action', COMMITS_ACTIONS);
    // An export reads what it writes to files, and asks nothing of anybody.
    if (!conn.dashboard && !(conn.export && (action === 'list' || action === 'one'))) {
      throw badRequest('only the dashboard reads the commits');
    }
    if (action === 'list') {
      return this.commits.list({ thread: optNumber(rec, 'thread'), session: optString(rec, 'session'), hash: optString(rec, 'hash'), repo: optString(rec, 'repo'), branch: optString(rec, 'branch') });
    }
    if (action === 'sessions') {
      return this.commits.sessions(reqStringArray(rec, 'ids'));
    }
    if (action === 'one') {
      return this.commits.one(reqString(rec, 'repo'), reqString(rec, 'sha'), !conn.export);
    }
    if (action === 'open') {
      return this.commits.open(reqString(rec, 'repo'), reqString(rec, 'sha'));
    }
    if (action === 'deeper') {
      const query = reqString(rec, 'query').trim();
      if (query === '') {
        throw badRequest('query must be a non-empty string');
      }
      return this.commits.deeper(query);
    }
    if (action === 'reload') {
      this.commits.reload();
    }
    return this.commits.work();
  }

  // The owner's answers alone carry what people read in place of a thread's name.
  private isOwner(conn: ConnState): boolean {
    return conn.handle !== null && this.store.getPeer(conn.handle)?.isOwner === true;
  }

  private handleStatus(rec: Record<string, unknown>): StatusResult {
    const status = this.core.status((handle) => ({ online: this.presence.has(handle) }), optBool(rec, 'detail') === true);
    if (optBool(rec, 'live') !== true) {
      return status;
    }
    const peers = status.peers.filter((p) => isLive(p.presence));
    return { ...status, peers, offline: status.peers.length - peers.length };
  }

  private handleHandoff(conn: ConnState, rec: Record<string, unknown>): HandoffResult {
    const ask = {
      session: optString(rec, 'session'),
      thread: optNumber(rec, 'thread'),
      group: optString(rec, 'group'),
      days: optNumber(rec, 'days'),
      machine: validBootId(rec.machine),
    };
    return handoff(this.store, {
      peers: this.handleStatus({}).peers,
      machineKey: (host) => this.core.machineKey(host),
      group: (name) => this.core.requireGroup(name),
    }, conn.handle, ask, Date.now());
  }

  // Nothing is stored; the assistant records the call as any other.
  private async handleHandoffSummary(conn: ConnState, rec: Record<string, unknown>): Promise<HandoffSummaryResult> {
    this.requireOwner(conn, 'asks for a summary');
    if (!conn.dashboard) {
      throw badRequest('only the dashboard asks for a summary');
    }
    const page = reqString(rec, 'page');
    if (page.length > HANDOFF_PAGE) {
      throw badRequest('page must be at most ' + String(HANDOFF_PAGE) + ' characters');
    }
    const got = await this.assistant.read({ rules: SUMMARY_RULES, schema: SUMMARY_SCHEMA, body: page }, summaryOf);
    return got.ok ? { ok: true, summary: { ...got.value, model: got.model, tokens: got.tokens } } : got;
  }

  private handleHealth(conn: ConnState): HealthResult {
    this.requireOwner(conn, 'reads health');
    const waits = [...this.waiters.values()]
      .flatMap((set) => [...set])
      .filter((w) => w.conn.handle !== null)
      .map((w) => ({ handle: w.conn.handle as string, threadId: w.threadId }));
    const found = this.core.health((handle) => ({ online: this.presence.has(handle) }), waits, this.refusals);
    return { ...found, version: this.version, refused: { total: this.refusedTotal, last: found.refused } };
  }

  private groupsAtStart(handle: string): Pick<SessionResult, 'intro'> {
    const { named, notes } = this.core.groupsAtStart(handle);
    if (named.length === 0) {
      return {};
    }
    return { intro: 'murmur: you are ' + handle + ', in ' + named.join(', ') + '. Write to a group by that name.' + notes };
  }

  private requireOwner(conn: ConnState, does: string): void {
    if (!this.isOwner(conn)) {
      throw badRequest('only the owner ' + does);
    }
  }

  private handlePeer(conn: ConnState, rec: Record<string, unknown>): PeerResult {
    this.requireOwner(conn, 'manages sessions');
    const action = reqEnum(rec, 'action', PEER_ACTIONS);
    const handle = optString(rec, 'handle');
    switch (action) {
      case 'rename':
      case 'merge': {
        const to = action === 'rename' ? this.core.renamePeerByOwner(handle, reqString(rec, 'to')) : this.core.mergeByOwner(handle, reqString(rec, 'into'));
        // No session holds the old name any more, so every connection of it moves.
        this.rebind(handle as string, to, { hostPid: 0, hostStart: '', hostMachine: null });
        // A merge can drop a delivery a wait was counting.
        for (const threadId of [...this.waiters.keys()]) {
          this.checkWaiters(threadId);
        }
        // An idle session would otherwise sleep on what now waits for it.
        if (this.core.holdsHandle(to)) {
          this.pushLater(to);
        }
        return { handle: to };
      }
      case 'role':
        return { handle: this.core.setRole(handle, reqString(rec, 'role')) };
      case 'clear':
        return { cleared: this.core.clear(reqStringArray(rec, 'handles')) };
      default:
        return { handles: this.core.setArchive(reqStringArray(rec, 'handles'), action === 'archive') };
    }
  }

  // Every handle with a connection, so a peer someone is talking through is
  // never pruned.
  private handlePrune(): PruneResult {
    const connected = new Set<string>();
    for (const conn of this.conns) {
      if (conn.handle !== null) {
        connected.add(conn.handle);
      }
    }
    return { removed: this.core.prune(connected) };
  }

  private handleFetchPush(conn: ConnState, rec: Record<string, unknown>): FetchPushResult {
    const asked = reqString(rec, 'handle');
    const handle = conn.formerly.has(asked) ? (conn.handle as string) : asked;
    const limit = reqNumber(rec, 'limit');
    if (!Number.isInteger(limit) || limit < 0) {
      throw badRequest('limit must be a non-negative integer');
    }
    // Everything the pull hands out was queued, so each one tells its
    // sender it finally arrived.
    const cards = optNumber(rec, 'cards') ?? 0;
    if (!Number.isInteger(cards) || cards < 0) {
      throw badRequest('cards must be a non-negative integer');
    }
    const news = optBool(rec, 'news') === true;
    // Without cards it is the Stop hook: the bell starts the next turn, whose prompt hook brings the words.
    const stop = rec.cards === undefined;
    const { room, ...result } = this.core.pendingPush(handle, limit, (id) => this.isInFlight(id, handle) || (stop && this.rung.get(rungKey(id, handle)) === false), conn.intro);
    delete conn.intro;
    if (cards > 0) {
      result.cards = this.core.pendingCards(handle, cards, room);
    }
    if (news) {
      const text = this.core.news(handle, room - (result.cards ?? []).join('').length);
      if (text !== undefined) {
        (result as FetchPushResult).news = text;
      }
    }
    const [first] = result.messages;
    const session = this.liveSessionOf(handle);
    // What the Stop hook hands out is what the next turn is about.
    if (stop && first !== undefined && session !== null) {
      this.core.startTurn(session.id, first.id);
    }
    for (const message of result.messages) {
      // A rung message did not wait, so its sender hears nothing.
      if (this.rung.delete(rungKey(message.id, handle))) {
        this.checkWaiters(message.threadId);
        continue;
      }
      this.enqueueNotification(message.sender, {
        kind: 'queued_delivered',
        threadId: message.threadId,
        fromHandle: handle,
        detail:
          'queued message ' + String(message.id) + ' in thread ' + String(message.threadId) +
          ' was delivered to ' + handle,
      });
      this.checkWaiters(message.threadId);
    }
    for (const key of stop ? [] : this.rung.keys()) {
      if (key.endsWith(' ' + handle)) {
        this.rung.set(key, true);
      }
    }
    return result;
  }

  // Push execution after core.send and core.reply, best transport first:
  // an adapter listening in the recipient's session, then the session's
  // native messaging socket, then the CLI's own command transport. A target
  // no transport takes stays queued and surfaces through the hook pull.
  // sent means a transport accepted it; delivered needs evidence from the
  // receiving side (adapter ack, transcript proof, hook pull, read).
  private async executePushes(pushes: PushTarget[]): Promise<void> {
    for (const target of pushes) {
      if (this.stopped) {
        return;
      }
      if (target.kind === 'queued' || this.heldForWait(target.message, target.recipient)) {
        continue;
      }
      await this.pushOne(target.message.id, target.message.threadId, target.recipient, target.text, {
        message: target.message,
        mode: 'push',
        footer: target.footer,
        text: target.text,
      });
    }
  }

  // A reply answering the latest ask of a recipient that has a murmur_wait
  // open on that thread stays queued; the wait result carries it. Any other
  // reply (a correction, one that adds the recipient with to) is pushed.
  private heldForWait(message: { id: number; isReply: boolean; threadId: number; inReplyTo: number | null }, recipient: string): boolean {
    if (!message.isReply || this.ownAsk(message.threadId, recipient) !== message.inReplyTo) {
      return false;
    }
    let held = false;
    for (const w of this.waiters.get(message.threadId) ?? []) {
      if (w.conn.handle === recipient) {
        w.held.add(message.id);
        held = true;
      }
    }
    return held;
  }

  // The id of the latest ask this handle made in the thread (latestAsk alone
  // falls back to someone else's), so nobody collects answers to another's ask.
  private ownAsk(threadId: number, handle: string | null): number | undefined {
    const ask = this.store.latestAsk(threadId, handle);
    return ask !== null && (ask.sender === handle || ask.via === handle) ? ask.id : undefined;
  }

  private async pushOne(
    messageId: number,
    threadId: number,
    recipient: string,
    text: string,
    payload: PushPayload,
  ): Promise<void> {
    // Another push can have taken it, or a rename its name, since the caller read it.
    if (this.isInFlight(messageId, recipient) || this.store.getDeliveries(messageId).find((d) => d.recipient === recipient)?.state !== 'queued') {
      return;
    }
    const listener = this.presence.get(recipient);
    // Claude Code calls a socket message another agent's, so the owner's words go through its prompt hook instead.
    if (payload.message.owner === 'dashboard' && this.liveSessionOf(recipient)?.client === 'claude') {
      await this.ring(recipient, payload, listener);
      return;
    }
    if (listener !== undefined && listener.listening && !listener.socket.destroyed) {
      const event: PushEvent = { v: PROTOCOL_VERSION, type: 'event', event: 'push', payload };
      this.writeLine(listener.socket, encodeLine(event));
      this.markSent(messageId, threadId, recipient, payload.text);
      return;
    }
    const flight = { messageId, recipient };
    this.inFlight.add(flight);
    try {
      await this.pushVia(threadId, flight, text);
    } finally {
      this.inFlight.delete(flight);
    }
  }

  // Once per message and recipient; the delivery stays queued until the hook pulls it. Not in flight, so the pull can
  // run before the socket closes.
  private async ring(recipient: string, payload: PushPayload, listener: ConnState | undefined): Promise<void> {
    const key = rungKey(payload.message.id, recipient);
    if (this.rung.has(key)) {
      return;
    }
    this.rung.set(key, false);
    const text = bellText(payload.message.id);
    let accepted = false;
    let toExport = false;
    if (listener !== undefined && listener.listening && !listener.socket.destroyed) {
      toExport = listener.export;
      const event: PushEvent = { v: PROTOCOL_VERSION, type: 'event', event: 'push', payload: { ...payload, text } };
      this.writeLine(listener.socket, encodeLine(event));
      accepted = true;
    } else {
      const transport = this.store.getNativeTransport(recipient);
      if (transport !== null) {
        accepted = await this.nativeSendFn(transport.socketPath, transport.token, text).then((sent) => sent.ok, () => false);
      }
    }
    if (!accepted) {
      this.rung.delete(key);
    } else if (!toExport) {
      this.core.countServed(recipient, 'notice', text.length, text.length, 0);
    }
  }

  private isInFlight(messageId: number, recipient: string): boolean {
    return [...this.inFlight].some((f) => f.messageId === messageId && f.recipient === recipient);
  }

  private async pushVia(threadId: number, flight: { messageId: number; recipient: string }, text: string): Promise<void> {
    const { messageId, recipient } = flight;
    const session = this.liveSessionOf(recipient);
    const transcript = session?.transcriptPath ?? null;
    const offset = transcript === null ? 0 : ProofWatcher.offsetOf(transcript);
    let accepted = false;
    const transport = this.store.getNativeTransport(recipient);
    if (transport !== null) {
      try {
        accepted = (await this.nativeSendFn(transport.socketPath, transport.token, text)).ok;
      } catch {
        // A throwing transport counts as a failed send: leave queued.
      }
    } else if (session !== null) {
      accepted = await this.wakeFn(session, text).catch(() => false);
    }
    if (!accepted || this.stopped) {
      return;
    }
    this.markSent(messageId, threadId, flight.recipient, text);
    if (transcript !== null) {
      this.proof.watch(messageId, flight.recipient, transcript, offset);
    }
  }

  // For callers that do not wait: what fails to go stays queued.
  private pushLater(handle: string): void {
    void this.pushQueued(handle).catch(() => {});
  }

  // Pushes every queued push-mode message waiting for this handle, oldest
  // first, through whatever transport it has now.
  private async pushQueued(handle: string): Promise<void> {
    const waiting = this.store.pendingPushFor(handle, 50).reverse();
    for (const { message } of waiting) {
      if (this.heldForWait(message, handle)) {
        continue;
      }
      const recipients = this.store.getDeliveries(message.id).map((d) => d.recipient);
      const shown = this.core.rendered(message, handle, recipients);
      await this.pushOne(message.id, message.threadId, handle, shown.text, { ...shown, mode: 'push' });
    }
  }

  private liveSessionOf(handle: string): SessionRow | null {
    return this.store.sessionsForHandle(handle).find((row) => row.state !== 'ended') ?? null;
  }

  private markSent(messageId: number, threadId: number, recipient: string, text: string): void {
    const delivery = this.store.getDeliveries(messageId).find((d) => d.recipient === recipient);
    if (delivery === undefined || delivery.state !== 'queued') {
      return;
    }
    this.store.updateDelivery(messageId, recipient, { state: 'sent', sentAt: Date.now() });
    this.core.told(messageId, recipient);
    this.core.countMessage(recipient, 'push', this.store.messageById(messageId) as MessageRow, text);
    this.checkWaiters(threadId);
  }

  private onProof(messageId: number, recipient: string): void {
    if (!this.stopped) {
      this.markDeliveredHop(messageId, recipient);
    }
  }

  // queued or sent to delivered, with the queued_delivered notice to the
  // sender when the message had been waiting. False when not applicable.
  private markDeliveredHop(messageId: number, recipient: string, notifySender = true): boolean {
    const message = this.store.messageById(messageId);
    const delivery = this.store.getDeliveries(messageId).find((d) => d.recipient === recipient);
    if (message === null || delivery === undefined || (delivery.state !== 'queued' && delivery.state !== 'sent')) {
      return false;
    }
    this.store.markDelivered(messageId, recipient, Date.now());
    if (delivery.state === 'queued' && notifySender) {
      this.enqueueNotification(message.sender, {
        kind: 'queued_delivered',
        threadId: message.threadId,
        fromHandle: recipient,
        detail: 'queued message ' + String(messageId) + ' in thread ' + String(message.threadId) + ' was delivered to ' + recipient,
      });
    }
    this.checkWaiters(message.threadId);
    return true;
  }

  // Notifications.

  private enqueueNotification(recipient: string, payload: NotificationPayload): void {
    if (this.stopped) {
      return;
    }
    let entry = this.notifyQueue.get(recipient);
    if (entry === undefined) {
      entry = {
        payloads: [],
        timer: setTimeout(() => this.flushNotifications(recipient), NOTIFY_BATCH_MS),
      };
      this.notifyQueue.set(recipient, entry);
    }
    entry.payloads.push(payload);
  }

  private flushNotifications(recipient: string): void {
    const entry = this.notifyQueue.get(recipient);
    if (entry === undefined) {
      return;
    }
    this.notifyQueue.delete(recipient);
    clearTimeout(entry.timer);
    if (this.stopped || entry.payloads.length === 0) {
      return;
    }
    const event: NotificationEvent = {
      v: PROTOCOL_VERSION,
      type: 'event',
      event: 'notification',
      payload: entry.payloads,
    };
    const text = noticeText(entry.payloads);
    const count = (): void => this.core.countServed(recipient, 'notice', text.length, text.length, 0);
    const peer = this.presence.get(recipient);
    if (peer !== undefined && peer.listening && !peer.socket.destroyed) {
      this.writeLine(peer.socket, encodeLine(event));
      if (!peer.export) count();
      return;
    }
    // No listening adapter: fall back to the native transport as plain text
    // when one exists, otherwise drop the batch (the data stays in the DB).
    const transport = this.store.getNativeTransport(recipient);
    if (transport === null) {
      return;
    }
    this.nativeSendFn(transport.socketPath, transport.token, text)
      .then((sent) => {
        if (sent.ok) {
          count();
        }
      })
      .catch(() => {
        // Notifications are best effort; the data stays in the DB.
      });
  }

  // On disconnect: the peers still waiting on this handle learn it went
  // offline. A notified peer is the sender of a message the departed handle
  // has not yet consumed (queued or sent delivery), one per thread per sender.
  private notifyPeerOffline(handle: string): void {
    const seen = new Set<string>();
    for (const row of this.store.inboxFor(handle, false).messages) {
      const delivery = this.store.getDeliveries(row.id).find((d) => d.recipient === handle);
      if (delivery === undefined || (delivery.state !== 'queued' && delivery.state !== 'sent')) {
        continue;
      }
      if (row.sender === handle) {
        continue;
      }
      const key = String(row.threadId) + '\u0000' + row.sender;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      this.enqueueNotification(row.sender, {
        kind: 'peer_offline',
        threadId: row.threadId,
        fromHandle: handle,
        detail: 'peer ' + handle + ' went offline with undelivered messages in thread ' + String(row.threadId),
      });
    }
  }

  // Waiters.

  private handleWait(conn: ConnState, rec: Record<string, unknown>, id: number): void {
    const until = reqEnum<WaitUntil>(rec, 'until', WAIT_UNTILS);
    const timeoutMs = reqNumber(rec, 'timeoutMs');
    if (timeoutMs < 0) {
      throw badRequest('timeoutMs must not be negative');
    }
    if (timeoutMs > WAIT_MAX_MS) {
      throw badRequest('timeoutMs exceeds the cap of ' + String(WAIT_MAX_MS) + 'ms');
    }
    const threadId = reqNumber(rec, 'threadId');
    if (this.conditionHolds(threadId, until, conn.handle)) {
      this.answer(conn, id, 'wait', {
        threadId,
        conditionMet: true,
        timedOut: false,
        matrix: this.matrixFor(threadId, conn.handle),
        replies: this.takeReplies(threadId, conn.handle),
      });
      return;
    }
    const waiter: Waiter = {
      conn,
      id,
      threadId,
      until,
      held: new Set<number>(),
      snapshot: timeoutMs === 0,
      timer: setTimeout(() => this.resolveTimedOut(waiter), timeoutMs),
    };
    conn.waiters.add(waiter);
    let set = this.waiters.get(threadId);
    if (set === undefined) {
      set = new Set<Waiter>();
      this.waiters.set(threadId, set);
    }
    set.add(waiter);
  }

  // The condition is evaluated against the thread's latest ask: all_replied
  // wants every recipient delivery replied, any_replied wants at least one.
  // Nobody waits for a session that is out of the thread, so a wait on such ones alone ends.
  // An ask with no recipients (or no ask at all) never holds.
  private conditionHolds(threadId: number, until: WaitUntil, by: string | null): boolean {
    const ask = this.store.latestAsk(threadId, by);
    if (ask === null) {
      return false;
    }
    const deliveries = this.store.getDeliveries(ask.id);
    if (deliveries.length === 0) {
      return false;
    }
    if (until === 'any_replied' && deliveries.some((d) => d.state === 'replied')) {
      return true;
    }
    const left = this.store.leftThread(threadId);
    return deliveries.every((d) => d.state === 'replied' || left.has(d.recipient));
  }

  // The replies still queued for this handle in the thread, handed over in the
  // wait result and marked delivered (the wait result is the receiving-side proof).
  private takeReplies(threadId: number, handle: string | null, held?: Set<number>): WaitReply[] {
    const replies: WaitReply[] = [];
    const ask = this.ownAsk(threadId, handle);
    for (const row of this.store.threadMessages(threadId, null)) {
      const delivery = this.store.getDeliveries(row.id).find((d) => d.recipient === handle);
      if (((row.isReply && row.inReplyTo === ask) || held?.has(row.id) === true) && delivery?.state === 'queued' && !this.isInFlight(row.id, delivery.recipient)) {
        // A reply held for this wait never waited on a session that was down:
        // no queued_delivered notice, which would wake the replier for nothing.
        this.markDeliveredHop(row.id, delivery.recipient, held?.has(row.id) !== true);
        const files = this.store.filesOf(row.id).map(({ id, name, type, size }) => ({ id, name, type, size }));
        const lines = this.store.getPeer(delivery.recipient)?.isOwner === true ? '' : this.core.fileLines(row.id, !this.core.here(delivery.recipient));
        const reply = {
          id: row.id, seq: row.seq, sender: row.sender, ...(row.ownerBy === null ? {} : { owner: row.ownerBy as OwnerBy }), verdict: row.verdict as Verdict | null,
          body: row.deliveredBody + lines, ...(files.length === 0 ? {} : { files }),
        };
        this.fullBodies.set(reply, row.body);
        replies.push(reply);
      }
    }
    return replies;
  }

  // The collect matrix for a WaitResult. A thread without messages or without
  // an ask collects nothing, which degrades to an empty matrix.
  private matrixFor(threadId: number, by: string | null): RecipientMatrix[] {
    try {
      return this.core.collect(threadId, by).recipients;
    } catch (err) {
      if (err instanceof MurmurError) {
        return [];
      }
      throw err;
    }
  }

  // Called after every mutation the broker drives (sends, replies, acks,
  // reads, fetch-push, push state hops), which together cover every append
  // and state change in the process, so a waiter resolves as soon as the
  // condition starts to hold.
  private checkWaiters(threadId: number): void {
    const set = this.waiters.get(threadId);
    if (set === undefined) {
      return;
    }
    for (const waiter of [...set]) {
      if (this.stopped) {
        return;
      }
      // A handover below re-enters checkWaiters and may already have answered this waiter.
      if (!set.has(waiter) || !this.conditionHolds(threadId, waiter.until, waiter.conn.handle)) {
        continue;
      }
      this.removeWaiter(waiter);
      clearTimeout(waiter.timer);
      this.answer(waiter.conn, waiter.id, 'wait', {
        threadId,
        conditionMet: true,
        timedOut: false,
        matrix: this.matrixFor(threadId, waiter.conn.handle),
        replies: this.takeReplies(threadId, waiter.conn.handle, waiter.held),
      });
    }
  }

  private resolveTimedOut(waiter: Waiter): void {
    this.removeWaiter(waiter);
    if (this.stopped) {
      return;
    }
    try {
      const matrix = this.matrixFor(waiter.threadId, waiter.conn.handle);
      const note = waiter.snapshot ? null : timeoutNote(matrix);
      this.answer(waiter.conn, waiter.id, 'wait', {
        threadId: waiter.threadId,
        conditionMet: false,
        timedOut: true,
        matrix,
        ...(note === null ? {} : { note }),
        replies: this.takeReplies(waiter.threadId, waiter.conn.handle, waiter.held),
      });
    } catch {
      // Never let a timer callback crash the process.
    }
  }

  // Only called for a registered waiter: checkWaiters checks set.has, a close
  // walks conn.waiters, and a timeout fires only while the timer was never cleared.
  private removeWaiter(waiter: Waiter): void {
    const set = this.waiters.get(waiter.threadId) as Set<Waiter>;
    set.delete(waiter);
    if (set.size === 0) {
      this.waiters.delete(waiter.threadId);
    }
    waiter.conn.waiters.delete(waiter);
  }

  // Presence and replies.

  // Sets the connection's identity. Only long-lived connections take the
  // presence slot, so a short CLI or hook connection never unseats a live
  // session's MCP server or adapter.
  private bind(conn: ConnState, handle: string, live: boolean): void {
    if (conn.handle !== null && this.presence.get(conn.handle) === conn) {
      this.presence.delete(conn.handle);
    }
    conn.handle = handle;
    conn.dashboard = false;
    conn.live = live;
    conn.pendingHost = null;
    if (live) {
      this.presence.set(handle, conn);
    }
  }

  // A session's name changed: connections still bound to the old one (its MCP
  // server, an adapter) follow it, unless another live session still holds
  // it. Ended sessions left on the old name do not count.
  // While another session still holds the old name, only the connections of
  // the renamed session's own process follow.
  private rebind(from: string, to: string, moved: { hostPid: number; hostStart: string; hostMachine: string | null }): void {
    const shared = this.core.holdsHandle(from);
    if (from === to || (!shared && !this.core.claimable(from, null))) {
      return;
    }
    for (const conn of this.conns) {
      // The owner's messages are stamped with the session they were typed in.
      if (conn.via === from) {
        conn.via = to;
      }
      if (conn.handle === from && (!shared || (conn.host !== null && this.atRow(conn.host, moved)))) {
        const { dashboard } = conn;
        this.bind(conn, to, conn.live);
        conn.dashboard = dashboard;
        conn.formerly.add(from);
      }
    }
    // A whole-identity rename moved the deliveries; pending proof and
    // batched notifications follow them.
    if (this.store.getPeer(from) === null) {
      this.proof.rename(from, to);
      for (const refusal of this.refusals) {
        if (refusal.from === from) {
          refusal.from = to;
        }
        const renamed = (target: string): string => (target === from ? to : target);
        refusal.to = refusal.to.map(renamed);
        if (refusal.full !== undefined) {
          refusal.full = refusal.full.map(renamed);
        }
      }
      for (const [key, left] of [...this.rung]) {
        const [id, recipient] = key.split(' ');
        if (recipient === from) {
          this.rung.delete(key);
          this.rung.set(rungKey(Number(id), to), left);
        }
      }
      for (const flight of this.inFlight) {
        if (flight.recipient === from) {
          flight.recipient = to;
        }
      }
      const entry = this.notifyQueue.get(from);
      if (entry !== undefined) {
        clearTimeout(entry.timer);
        this.notifyQueue.delete(from);
        for (const payload of entry.payloads) {
          this.enqueueNotification(to, payload);
        }
      }
    }
  }

  private requireBoundHandle(conn: ConnState): string {
    if (conn.handle === null && conn.pendingHost !== null) {
      const { host, client, cwd } = conn.pendingHost;
      const session = this.core.sessionForHost(host, { client, ...(cwd !== undefined ? { cwd } : {}) }) as SessionRow;
      this.bind(conn, session.handle, conn.live);
    }
    if (conn.handle === null) {
      throw badRequest('no handle is registered on this connection');
    }
    return conn.handle;
  }

  // Sends the reply first and counts after it, so counting adds nothing to the wait.
  private answer(conn: ConnState, id: number, type: string, result: unknown): void {
    this.replyOk(conn.socket, id, result);
    const kind = ANSWER_KINDS[type];
    if (kind === undefined || conn.socket.destroyed || conn.handle === null || conn.export) {
      return;
    }
    const chars = JSON.stringify(result).length;
    let plain = 0;
    if (kind === 'read') {
      // A wait hands over replies cut for delivery; without murmur the full ones were read.
      const cut = type === 'wait' ? (result as WaitResult).replies : [];
      plain = cut.reduce((n, r) => n + JSON.stringify(this.fullBodies.get(r)).length - JSON.stringify(r.body).length, chars);
    } else if (kind === 'lookup') {
      plain = JSON.stringify(this.core.threadView((result as ThreadResult).threadId, null, true)).length;
    }
    // A thread read may carry the handoff murmur wrote.
    this.core.countServed(conn.handle, kind, chars, kind === 'result' ? chars : (result as ThreadResult).handoff?.length ?? 0, plain);
  }

  private replyOk(socket: Socket, id: number, result: unknown): void {
    this.writeLine(socket, encodeLine({ v: PROTOCOL_VERSION, id, ok: true, result }));
  }

  private replyErr(socket: Socket, id: number, code: ErrorCode, message: string): void {
    this.writeLine(socket, encodeLine({ v: PROTOCOL_VERSION, id, ok: false, error: { code, message } }));
  }

  private writeLine(socket: Socket, line: string): void {
    if (socket.destroyed) {
      return;
    }
    try {
      socket.write(line);
    } catch {
      // The socket died mid-write; the close handler finishes cleanup.
    }
  }
}

// A socket file left by a broker that died without cleanup blocks listen
// with EADDRINUSE. Remove it only when the probe proves nothing listens there
// (refused, or not a socket at all: ENOTSOCK on macOS, ECONNREFUSED on Linux).
// Refuse when a live broker answers or when the probe says nothing, such as a
// CLI sandbox denying Unix sockets: removing the file would cut a live broker
// off from every new client.
const STALE_PROBE_CODES = new Set(['ECONNREFUSED', 'ENOTSOCK']);

async function clearStaleSocket(socketPath: string): Promise<void> {
  if (!existsSync(socketPath)) {
    return;
  }
  const probeError = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
    const probe = createConnection(socketPath);
    probe.once('connect', () => {
      probe.destroy();
      resolve(null);
    });
    probe.once('error', (err: NodeJS.ErrnoException) => resolve(err));
  });
  if (probeError === null) {
    throw new Error('murmur: a broker is already listening on ' + socketPath);
  }
  if (!STALE_PROBE_CODES.has(String(probeError.code))) {
    throw new Error('murmur: cannot probe ' + socketPath + ' (' + String(probeError.code) + '); not removing it');
  }
  unlinkSync(socketPath);
}

// What a timed-out asker is told: who has the message but is silent, whose receipt
// is unproven (queued or sent), and not to start work that could overlap theirs.
// Null when everyone replied.
function timeoutNote(matrix: RecipientMatrix[]): string | null {
  const names = (states: string[]): string[] => matrix.filter((m) => states.includes(m.state)).map((m) => m.recipient);
  const silent = names(['delivered', 'acknowledged']);
  const unreached = names(['queued', 'sent']);
  const clauses: string[] = [];
  if (silent.length > 0) {
    const v = silent.length > 1 ? 'have' : 'has';
    clauses.push(`${silent.join(', ')} ${v} the message but ${v} not replied`);
  }
  if (unreached.length > 0) {
    clauses.push(`${unreached.join(', ')} ${unreached.length > 1 ? 'have' : 'has'} not confirmed receipt`);
  }
  if (clauses.length === 0) {
    return null;
  }
  return `timed out: ${clauses.join('; ')}. Do not start work that could overlap theirs: ask the user, or murmur_wait again.`;
}
