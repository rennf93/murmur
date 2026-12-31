import Database from 'better-sqlite3';
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Server, Socket } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Broker } from '../src/broker.js';
import type { BrokerOptions } from '../src/broker.js';
import { MurmurClient } from '../src/client.js';
import { ensureHome, getPaths, readToken } from '../src/config.js';
import type { MurmurPaths } from '../src/config.js';
import { MurmurCore } from '../src/core.js';
import type { CoreEvents } from '../src/core.js';
import { decide, decisionOf } from '../src/entire-act.js';
import type { Decision } from '../src/entire-act.js';
import type { NativeSendResult } from '../src/native.js';
import type { ProcInfo } from '../src/proc.js';
import {
  FIRST_LINE_MAX,
  LineReader,
  MAX_BODY_CHARS,
  NOTIFY_BATCH_MS,
  PROTOCOL_VERSION,
  STOPPED_CHARS,
  THREAD_CAP,
  UNREAD_CAP,
  bellText,
  WAIT_MAX_MS,
  deliveryTag,
  encodeLine,
  noticeText,
  renderDelivery,
  replyFooter,
} from '../src/protocol.js';
import type {
  AckResult,
  ClientMessage,
  CollectResult,
  FetchPushResult,
  HandoffResult,
  SearchResult,
  TailResult,
  GroupsResult,
  HealthResult,
  MapResult,
  UsageListResult,
  InboxResult,
  NotificationEvent,
  NotificationPayload,
  PushEvent,
  ReadResult,
  RegisterResult,
  ReplyResult,
  SendResult,
  ServerEvent,
  SessionResult,
  StatusResult,
  ThreadInfo,
  ThreadListEntry,
  ThreadResult,
  WaitResult,
  PinsResult,
  FileGetResult,
  FilePutResult,
  FileInfo,
} from '../src/protocol.js';
import { AssistantFile } from '../src/assistant.js';
import { WorkFile } from '../src/commits.js';
import { ModelError } from '../src/models.js';
import type { Models } from '../src/models.js';
import { NtfyFile } from '../src/ntfy.js';
import { Store } from '../src/store.js';
import { fillThread } from './fixtures/full.js';
import { FILE_MAX, FILE_PIECE, downloadFile, filePiece, shaOf, uploadFile } from '../src/files.js';
import { usageRows } from './fixtures/usage.js';
import { ID, detail, entirePage, fakeService, project, signedIn } from './fixtures/entire-service.js';

// Broker tests boot a real Broker on a temp MURMUR_HOME with a real Store and
// Core, then drive it with real MurmurClient connections.

// Pass-through config layer with a fault switch: readToken only ever throws
// MurmurError for real, so the broker's non-murmur fallback in the auth path
// is exercised by making the token store blow up in a weirder way.
const configState = vi.hoisted(() => ({ tokenFailure: null as unknown }));

vi.mock('../src/config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config.js')>();
  return {
    ...actual,
    readToken: (paths: Parameters<typeof actual.readToken>[0]) => {
      if (configState.tokenFailure !== null) {
        const failure = configState.tokenFailure;
        configState.tokenFailure = null;
        throw failure;
      }
      return actual.readToken(paths);
    },
  };
});

type NativeSendFn = NonNullable<BrokerOptions['nativeSend']>;

interface Stack {
  home: string;
  paths: MurmurPaths;
  token: string;
  store: Store;
  core: MurmurCore;
  broker: Broker;
  // The fake process table the core reads liveness from (see hostRef).
  proc: Map<number, ProcInfo>;
  stateChanges: Array<{ threadId: number; recipient: string; from: string; to: string }>;
}

interface Peer {
  client: MurmurClient;
  events: ServerEvent[];
}

async function buildStack(nativeSend?: NativeSendFn, extra: Partial<BrokerOptions> = {}): Promise<Stack> {
  const home = mkdtempSync(join(tmpdir(), 'murmur-broker-'));
  const paths = getPaths(home);
  ensureHome(paths);
  const store = Store.open(paths.dbPath);
  const stateChanges: Stack['stateChanges'] = [];
  const events: CoreEvents = {
    onAppend: () => {},
    onStateChange: (arg) => {
      stateChanges.push(arg);
    },
  };
  const proc = new Map<number, ProcInfo>();
  const core = new MurmurCore(store, events, undefined, () => proc);
  const opts: BrokerOptions = { paths, store, core, ...extra };
  if (nativeSend !== undefined) {
    opts.nativeSend = nativeSend;
  }
  const broker = await Broker.start(opts);
  const stack: Stack = { home, paths, token: readToken(paths), store, core, broker, proc, stateChanges };
  stacks.push(stack);
  return stack;
}

const HOST_START = 'Mon Jan  1 00:00:00 2026';

// A live host process for a session: the fake table reports it as running.
function hostRef(stack: Stack, pid: number): { hostPid: number; hostStart: string } {
  stack.proc.set(pid, { ppid: 1, start: HOST_START, comm: 'claude' });
  return { hostPid: pid, hostStart: HOST_START };
}

// A connection that announces a session and listens for pushes, like an
// adapter running inside the session's CLI.
async function connectAdapter(
  stack: Stack,
  handle: string,
  pid: number,
  extra: Record<string, unknown> = {},
): Promise<Peer> {
  const peer = await connectPeer(stack);
  await req<SessionResult>(peer.client, {
    type: 'session',
    event: 'session-start',
    client: 'claude',
    cliSessionId: 'cli-' + handle,
    host: hostRef(stack, pid),
    handle,
    listen: true,
    ...extra,
  });
  return peer;
}

async function connectPeer(
  stack: Stack,
  register?: { handle: string; display?: string; role?: string },
): Promise<Peer> {
  const events: ServerEvent[] = [];
  const client = await MurmurClient.connect({
    socketPath: stack.paths.socketPath,
    token: stack.token,
    onEvent: (ev: ServerEvent) => {
      events.push(ev);
    },
  });
  clients.push(client);
  if (register !== undefined) {
    const msg: Record<string, unknown> = { type: 'register', handle: register.handle, clientKind: 'mcp' };
    if (register.display !== undefined) {
      msg.display = register.display;
    }
    if (register.role !== undefined) {
      msg.role = register.role;
    }
    await req<RegisterResult>(client, msg);
  }
  return { client, events };
}

// MurmurClient.request types its body as Omit over the union, which keeps
// only common keys; tests send both valid and deliberately malformed
// messages, so the wire body is kept loose here on purpose.
function req<T>(client: MurmurClient, msg: Record<string, unknown>): Promise<T> {
  return client.request<T>(msg as unknown as Omit<ClientMessage, 'v' | 'id'>);
}

function pushesOf(peer: Peer): PushEvent[] {
  return peer.events.filter((ev): ev is PushEvent => ev.event === 'push');
}

function notificationsOf(peer: Peer): NotificationEvent[] {
  return peer.events.filter((ev): ev is NotificationEvent => ev.event === 'notification');
}

async function statusOf(viewer: MurmurClient): Promise<StatusResult> {
  return req<StatusResult>(viewer, { type: 'status' });
}

// Event-loop yield that works under both real timers and fake timers limited
// to setTimeout/clearTimeout: setImmediate stays real, so one turn lets
// pending socket I/O flush.
async function yieldTurn(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

// Polls a predicate (sync or async) across event-loop turns. Works under real
// timers and under fake timers that only fake setTimeout/clearTimeout.
async function settle(pred: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 10000;
  let turns = 0;
  while (!(await pred())) {
    if (Date.now() > deadline || turns > 200000) {
      throw new Error('timed out waiting for ' + label);
    }
    turns += 1;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

// Advances the fake clock window by window until the predicate holds. Used
// for notification flushes so the test passes regardless of whether the
// enqueue happened before or after a particular advance.
async function advanceUntil(pred: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 100 && !pred(); i += 1) {
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS);
  }
  await settle(pred, label);
}

// Fakes only setTimeout/clearTimeout: waiter and notify-batch timers become
// controllable while setImmediate, Date.now and socket I/O stay real.
function fakeWaitWindow(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

// Raw pre-auth socket for guard tests that must bypass MurmurClient.
interface Raw {
  socket: Socket;
  nextLine: () => Promise<string>;
  closed: Promise<void>;
}

function rawConnect(socketPath: string): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    const reader = new LineReader();
    const lines: string[] = [];
    const waiters: Array<(line: string) => void> = [];
    let closedResolve: (() => void) | null = null;
    const closed = new Promise<void>((resolveClose) => {
      closedResolve = resolveClose;
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      for (const line of reader.feed(chunk)) {
        const waiter = waiters.shift();
        if (waiter !== undefined) {
          waiter(line);
        } else {
          lines.push(line);
        }
      }
    });
    socket.on('close', () => {
      for (const waiter of waiters.splice(0)) {
        waiter('');
      }
      if (closedResolve !== null) {
        closedResolve();
      }
    });
    socket.once('connect', () => {
      resolve({
        socket,
        nextLine: () => {
          const line = lines.shift();
          if (line !== undefined) {
            return Promise.resolve(line);
          }
          return new Promise<string>((res, rej) => {
            waiters.push((value: string) => {
              if (value === '') {
                rej(new Error('raw connection closed before a line arrived'));
              } else {
                res(value);
              }
            });
          });
        },
        closed,
      });
    });
    socket.once('error', reject);
  });
}

interface FakeNative {
  calls: Array<{ socketPath: string; token: string; text: string }>;
  mode: 'ok' | 'fail' | 'throw';
  fn: NativeSendFn;
}

function fakeNative(): FakeNative {
  const fake: FakeNative = {
    calls: [],
    mode: 'ok',
    fn: async (socketPath: string, token: string, text: string) => {
      fake.calls.push({ socketPath, token, text });
      if (fake.mode === 'throw') {
        throw new Error('transport exploded');
      }
      if (fake.mode === 'fail') {
        return { ok: false, error: 'peer refused' };
      }
      return { ok: true, error: null };
    },
  };
  return fake;
}

const stacks: Stack[] = [];
const clients: MurmurClient[] = [];
const raws: Raw[] = [];

afterEach(async () => {
  configState.tokenFailure = null;
  for (const client of clients.splice(0)) {
    client.close();
  }
  for (const raw of raws.splice(0)) {
    raw.socket.destroy();
  }
  for (const stack of stacks.splice(0)) {
    await stack.broker.stop();
    stack.store.close();
    rmSync(stack.home, { recursive: true, force: true });
  }
  vi.useRealTimers();
});

describe('auth', () => {
  it('rejects a bad token and destroys the connection', async () => {
    const stack = await buildStack();
    await expect(
      MurmurClient.connect({ socketPath: stack.paths.socketPath, token: 'wrong-token' }),
    ).rejects.toMatchObject({ code: 'bad_token', name: 'MurmurError' });
    // Raw variant also proves the socket is destroyed after the error reply.
    const raw = await rawConnect(stack.paths.socketPath);
    raws.push(raw);
    raw.socket.write(encodeLine({ v: 1, id: 1, type: 'auth', token: 'wrong-token' }));
    const line = await raw.nextLine();
    expect(JSON.parse(line)).toEqual({ v: PROTOCOL_VERSION, id: 1, ok: false, error: { code: 'bad_token', message: 'invalid token' } });
    await raw.closed;
  });

  it('answers a non-auth first line with auth_required and destroys the connection', async () => {
    const stack = await buildStack();
    const raw = await rawConnect(stack.paths.socketPath);
    raws.push(raw);
    raw.socket.write(encodeLine({ v: 1, id: 7, type: 'status' }));
    const line = await raw.nextLine();
    const reply = JSON.parse(line) as { v: number; id: number; ok: boolean; error: { code: string; message: string } };
    expect(reply.ok).toBe(false);
    expect(reply.id).toBe(7);
    expect(reply.error.code).toBe('auth_required');
    await raw.closed;
  });

  it('rejects a non-string token and replies with id 0 when the line has no id', async () => {
    const stack = await buildStack();
    const raw = await rawConnect(stack.paths.socketPath);
    raws.push(raw);
    raw.socket.write(encodeLine({ v: 1, id: 2, type: 'auth', token: 42 }));
    const line = await raw.nextLine();
    expect(JSON.parse(line)).toMatchObject({ id: 2, ok: false, error: { code: 'bad_token' } });
    await raw.closed;
    // A request line without an id is answered under id 0.
    const raw2 = await rawConnect(stack.paths.socketPath);
    raws.push(raw2);
    raw2.socket.write(JSON.stringify({ v: 1, type: 'auth', token: 'nope' }) + '\n');
    const line2 = await raw2.nextLine();
    expect(JSON.parse(line2)).toMatchObject({ id: 0, ok: false, error: { code: 'bad_token' } });
    await raw2.closed;
  });

  it('tolerates a malformed line before auth and still accepts a good auth afterwards', async () => {
    const stack = await buildStack();
    const raw = await rawConnect(stack.paths.socketPath);
    raws.push(raw);
    raw.socket.write('this is not json\n');
    const first = await raw.nextLine();
    expect(JSON.parse(first)).toMatchObject({ id: 0, ok: false, error: { code: 'bad_request' } });
    raw.socket.write(encodeLine({ v: 1, id: 3, type: 'auth', token: stack.token }));
    const second = await raw.nextLine();
    expect(JSON.parse(second)).toEqual({ v: PROTOCOL_VERSION, id: 3, ok: true, result: null });
    // A JSON array is a valid line but not an object.
    raw.socket.write('[1,2,3]\n');
    const third = await raw.nextLine();
    expect(JSON.parse(third)).toMatchObject({
      id: 0,
      ok: false,
      error: { code: 'bad_request', message: 'line must be a JSON object' },
    });
  });

  it('rejects a second auth on an authenticated connection', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await expect(req(alice.client, { type: 'auth', token: stack.token })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'connection is already authenticated',
    });
  });
});

describe('register and presence', () => {
  it('binds the handle so other connections see it online', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice', display: 'Alice', role: 'tester' });
    const result = await req<RegisterResult>(alice.client, {
      type: 'register',
      handle: 'alice',
      clientKind: 'mcp',
      display: 'Alice',
      role: 'tester',
    });
    expect(result).toEqual({ handle: 'alice', owner: false });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const status = await statusOf(bob.client);
    const aliceStatus = status.peers.find((p) => p.handle === 'alice');
    expect(aliceStatus).toBeDefined();
    expect(aliceStatus?.presence).toBe('online');
    expect(aliceStatus?.display).toBe('Alice');
    expect(aliceStatus?.role).toBe('tester');
    const row = stack.store.getPeer('alice');
    expect(row?.display).toBe('Alice');
    expect(row?.isOwner).toBe(false);
  });

  it('rebinds when one connection registers twice', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack, { handle: 'alice' });
    await req(conn.client, { type: 'register', handle: 'alice2', clientKind: 'mcp' });
    const watcher = await connectPeer(stack, { handle: 'watch' });
    const status = await statusOf(watcher.client);
    expect(status.peers.find((p) => p.handle === 'alice')?.presence).not.toBe('online');
    expect(status.peers.find((p) => p.handle === 'alice2')?.presence).toBe('online');
  });

  it('validates register fields', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack);
    await expect(req(conn.client, { type: 'register', handle: 5, clientKind: 'mcp' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'handle must be a string',
    });
    await expect(req(conn.client, { type: 'register', handle: 'x', clientKind: 'mcp', display: 9 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'display must be a string',
    });
    await expect(req(conn.client, { type: 'register', handle: 'x', clientKind: 'mcp', role: [] })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'role must be a string',
    });
    await expect(req(conn.client, { type: 'register', handle: 'x', clientKind: 'robot' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'clientKind must be one of: mcp, cli, hook, adapter',
    });
  });

  it('rejects handle-bound requests before any register and unknown types', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack);
    await expect(req(conn.client, { type: 'send', threadId: null, to: ['x'], body: 'hi' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'no handle is registered on this connection',
    });
    await expect(req(conn.client, { type: 'status' })).resolves.toBeDefined();
    await expect(req(conn.client, { type: 'bogus' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'unknown message type: bogus',
    });
    // A non-string type lands in the same default arm.
    await expect(req(conn.client, { type: 5 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'unknown message type: 5',
    });
  });
});

describe('send and push', () => {
  it('pushes to a listening adapter and marks the delivery sent', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectAdapter(stack, 'bob', 4001);
    const result = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob'],
      body: 'first line\nsecond line',
      references: ['carol'],
    });
    expect(result.seq).toBe(0);
    expect(result.deliveries).toHaveLength(1);
    // Deliveries are re-read after the pushes ran, so the reply already
    // shows the settled state.
    expect(result.deliveries[0]).toMatchObject({ recipient: 'bob', state: 'sent' });
    expect(result.deliveries[0]?.sentAt).not.toBeNull();
    await settle(() => pushesOf(bob).length > 0, 'push event');
    const push = pushesOf(bob)[0];
    expect(push.v).toBe(PROTOCOL_VERSION);
    expect(push.type).toBe('event');
    expect(push.event).toBe('push');
    expect(push.payload.mode).toBe('push');
    expect(push.payload.message.id).toBe(result.messageId);
    expect(push.payload.message.body).toBe('first line\nsecond line');
    expect(push.payload.message.references).toEqual(['carol']);
    expect(push.payload.footer).toBe(replyFooter({ id: result.messageId, threadId: result.threadId }, false));
    expect(push.payload.text).toBe(
      renderDelivery(push.payload.message, 'first line\nsecond line', ['bob'], false),
    );
    expect(push.payload.text).toContain(deliveryTag(result.messageId) + 't' + String(result.threadId) + ' s0 from alice to bob]');
    const row = stack.store.getDeliveries(result.messageId).find((d) => d.recipient === 'bob');
    expect(row?.state).toBe('sent');
    expect(row?.sentAt).not.toBeNull();
    expect(row?.deliveredAt).toBeNull();
  });

  it('leaves the delivery queued for a connected peer that is not listening', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const result = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'mcp only' });
    expect(result.deliveries[0]).toMatchObject({ recipient: 'bob', state: 'queued', sentAt: null });
    expect(pushesOf(bob)).toHaveLength(0);
  });

  it('leaves the delivery queued for a registered peer with no live connection', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bobConn = await connectPeer(stack, { handle: 'bob' });
    bobConn.client.close();
    const watcher = await connectPeer(stack, { handle: 'watch' });
    await settle(async () => {
      const status = await statusOf(watcher.client);
      return status.peers.find((p) => p.handle === 'bob')?.presence !== 'online';
    }, 'bob offline');
    const result = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob'],
      body: 'offline delivery',
    });
    expect(result.deliveries[0]).toMatchObject({ recipient: 'bob', state: 'queued', sentAt: null });
  });

  it('validates send fields', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await expect(req(alice.client, { type: 'send', threadId: null, to: 'bob', body: 'hi' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'to must be an array of strings',
    });
    await expect(req(alice.client, { type: 'send', threadId: null, to: ['bob', 3], body: 'hi' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'to must be an array of strings',
    });
    await expect(req(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 7 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'body must be a string',
    });
    await expect(req(alice.client, { type: 'send', threadId: 'nine', to: ['bob'], body: 'hi' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'threadId must be a number',
    });
    await expect(
      req(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'hi', mode: 'telepathy' }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: 'mode must be one of: push, notify, silent',
    });
    await expect(
      req(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'hi', references: 'bob' }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: 'references must be an array of strings',
    });
  });

  it('rejects unknown recipients and unknown threads', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await expect(req(alice.client, { type: 'send', threadId: null, to: ['nobody'], body: 'hi' })).rejects.toMatchObject({
      code: 'unknown_handle',
    });
    await expect(req(alice.client, { type: 'send', threadId: null, to: ['@nodev'], body: 'hi' })).rejects.toMatchObject({
      code: 'unknown_group',
    });
    await expect(req(alice.client, { type: 'send', threadId: 424242, to: ['alice'], body: 'hi' })).rejects.toMatchObject({
      code: 'unknown_thread',
    });
  });

  it('appends into an existing thread with the next seq', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const first = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'one' });
    const second = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: first.threadId,
      to: ['alice'],
      body: 'two',
    });
    expect(second.threadId).toBe(first.threadId);
    expect(second.seq).toBe(1);
    expect(stack.store.threadMessages(first.threadId, null)).toHaveLength(2);
  });
});

describe('native transport sends', () => {
  it('uses the injected nativeSend on the ok path and marks sent, not delivered', async () => {
    const fake = fakeNative();
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(bob.client, {
      type: 'native-register',
      handle: 'bob',
      socketPath: '/tmp/fake-bob.sock',
      token: 'bob-native-token',
    });
    const result = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob'],
      body: 'via native',
    });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.socketPath).toBe('/tmp/fake-bob.sock');
    expect(fake.calls[0]?.token).toBe('bob-native-token');
    expect(fake.calls[0]?.text).toContain('via native');
    expect(fake.calls[0]?.text).toContain(deliveryTag(result.messageId));
    expect(fake.calls[0]?.text).toContain('murmur_reply messageId ' + String(result.messageId));
    // Native wins over the live connection: no push event arrives.
    expect(pushesOf(bob)).toHaveLength(0);
    expect(result.deliveries[0]).toMatchObject({ recipient: 'bob', state: 'sent' });
    const row = stack.store.getDeliveries(result.messageId).find((d) => d.recipient === 'bob');
    expect(row?.state).toBe('sent');
    expect(row?.sentAt).not.toBeNull();
    expect(row?.deliveredAt).toBeNull();
    const transport = stack.store.getNativeTransport('bob');
    expect(transport).toEqual({ owner: 'bob', socketPath: '/tmp/fake-bob.sock', token: 'bob-native-token' });
  });

  it('keeps the delivery queued when the native peer reports failure', async () => {
    const fake = fakeNative();
    fake.mode = 'fail';
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(bob.client, { type: 'native-register', handle: 'bob', socketPath: '/tmp/fake-bob.sock', token: 't' });
    const result = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'will fail' });
    expect(fake.calls).toHaveLength(1);
    expect(result.deliveries[0]).toMatchObject({ recipient: 'bob', state: 'queued' });
  });

  it('keeps the delivery queued when the native transport throws', async () => {
    const fake = fakeNative();
    fake.mode = 'throw';
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(bob.client, { type: 'native-register', handle: 'bob', socketPath: '/tmp/fake-bob.sock', token: 't' });
    const result = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'will throw' });
    expect(fake.calls).toHaveLength(1);
    expect(result.deliveries[0]).toMatchObject({ recipient: 'bob', state: 'queued' });
  });

  it('hands the truncated delivered body to the native transport', async () => {
    const fake = fakeNative();
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(bob.client, { type: 'native-register', handle: 'bob', socketPath: '/tmp/fake-bob.sock', token: 't' });
    const longBody = 'x'.repeat(MAX_BODY_CHARS + 50);
    const result = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: longBody });
    expect(stack.store.getDeliveries(result.messageId)[0]).toMatchObject({ recipient: 'bob', state: 'sent' });
    expect(stack.store.messageById(result.messageId)?.truncated).toBe(true);
    expect(fake.calls[0]?.text).toContain(
      'x'.repeat(MAX_BODY_CHARS) + '\n[truncated: full body stored, read it with murmur_thread messageId ' + String(result.messageId) + ']',
    );
    expect(fake.calls[0]?.text).not.toContain('x'.repeat(MAX_BODY_CHARS + 1));
  });

  it('validates native-register fields', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack, { handle: 'alice' });
    await expect(req(conn.client, { type: 'native-register', socketPath: '/tmp/x.sock', token: 't' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'handle must be a string',
    });
    await expect(req(conn.client, { type: 'native-register', handle: 'alice', token: 't' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'socketPath must be a string',
    });
    await expect(req(conn.client, { type: 'native-register', handle: 'alice', socketPath: '/tmp/x.sock' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'token must be a string',
    });
  });
});

describe('reply, ack, read and inbox', () => {
  it('marks the ask replied with latency when a recipient replies', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'please decide' });
    const reply = await req<ReplyResult>(bob.client, {
      type: 'reply',
      messageId: ask.messageId,
      body: 'AGREE, ship it',
      verdict: 'agree',
    });
    expect(reply.messageId).not.toBe(ask.messageId);
    expect(reply.threadId).toBe(ask.threadId);
    expect(reply.seq).toBe(1);
    const delivery = stack.store.getDeliveries(ask.messageId).find((d) => d.recipient === 'bob');
    expect(delivery?.state).toBe('replied');
    expect(delivery?.latencyMs).not.toBeNull();
    expect(delivery?.latencyMs ?? -1).toBeGreaterThanOrEqual(0);
    expect(delivery?.repliedAt).not.toBeNull();
    expect(stack.stateChanges).toContainEqual({
      threadId: ask.threadId,
      recipient: 'bob',
      from: 'queued',
      to: 'replied',
    });
  });

  it('validates reply fields', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'ask' });
    await expect(req(alice.client, { type: 'reply', messageId: 'one', body: 'x' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'messageId must be a number',
    });
    await expect(req(alice.client, { type: 'reply', messageId: ask.messageId, body: 9 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'body must be a string',
    });
    await expect(req(alice.client, { type: 'reply', messageId: ask.messageId, body: 'x', verdict: 'maybe' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'verdict must be one of: agree, disagree, info, choice',
    });
    await expect(req(alice.client, { type: 'reply', messageId: ask.messageId, body: 'x', references: 'y' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'references must be an array of strings',
    });
    await expect(req(alice.client, { type: 'reply', messageId: 987654, body: 'x' })).rejects.toMatchObject({
      code: 'unknown_message',
    });
  });

  it('contract: a reply reaches the asker and the added session, and returns who got it', async () => {
    const stack = await buildStack();
    const worker = await connectAdapter(stack, 'worker', 5201);
    const other = await connectAdapter(stack, 'other', 5202);
    const guide = await connectPeer(stack, { handle: 'guide' });
    const ask = await req<SendResult>(worker.client, { type: 'send', threadId: null, to: ['guide'], body: 'which port?' });
    const reply = await req<ReplyResult>(guide.client, { type: 'reply', messageId: ask.messageId, body: 'port 2', to: ['other'] });
    expect(reply.recipients).toEqual(['worker', 'other']);
    for (const peer of [worker, other]) {
      expect(pushesOf(peer).filter((p) => p.payload.message.id === reply.messageId)).toHaveLength(1);
    }
    await expect(req(guide.client, { type: 'reply', messageId: ask.messageId, body: 'x', to: 'other' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'to must be an array of strings',
    });
  });

  it('tells an added session that was away it was not asked, when it connects', async () => {
    const stack = await buildStack();
    const worker = await connectAdapter(stack, 'worker', 5208);
    const guide = await connectPeer(stack, { handle: 'guide' });
    stack.store.upsertPeer('other', null, null, false, 1);
    const ask = await req<SendResult>(worker.client, { type: 'send', threadId: null, to: ['guide'], body: 'which port?' });
    await req<ReplyResult>(guide.client, { type: 'reply', messageId: ask.messageId, body: 'port 2', to: ['other'] });
    const other = await connectAdapter(stack, 'other', 5209);
    await settle(() => pushesOf(other).length === 1, 'queued push');
    expect(pushesOf(other)[0]?.payload.text).toContain('you were added to this reply, not asked');
    expect(pushesOf(worker)[0]?.payload.text).toContain('(answer only with murmur_reply');
  });

  it('contract: a wait on the ask is unchanged by a reply that adds the waiting session of another ask', async () => {
    const stack = await buildStack();
    const worker = await connectAdapter(stack, 'worker', 5203);
    const other = await connectAdapter(stack, 'other', 5204);
    const guide = await connectPeer(stack, { handle: 'guide' });
    const ask = await req<SendResult>(worker.client, { type: 'send', threadId: null, to: ['guide'], body: 'q1' });
    await req<SendResult>(other.client, { type: 'send', threadId: ask.threadId, to: ['guide'], body: 'q2' });
    const pending = req<WaitResult>(other.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 150 });
    await yieldTurn();
    await yieldTurn();
    const reply = await req<ReplyResult>(guide.client, { type: 'reply', messageId: ask.messageId, body: 'r1', to: ['other'] });
    expect(pushesOf(other).some((p) => p.payload.message.id === reply.messageId)).toBe(true);
    expect(await pending).toMatchObject({ conditionMet: false, timedOut: true, replies: [] });
  });

  it.each([
    ['an added recipient that asked nothing', 'guide', ['other']],
    ['a recipient of the ask, when the asker corrects it', 'worker', undefined],
  ] as Array<[string, string, string[] | undefined]>)('pushes at once to %s, even with a wait open on the thread', async (_name, sender, to) => {
    const stack = await buildStack();
    const worker = await connectAdapter(stack, 'worker', 5205);
    const guide = await connectAdapter(stack, 'guide', 5206);
    const other = await connectAdapter(stack, 'other', 5207);
    const ask = await req<SendResult>(worker.client, { type: 'send', threadId: null, to: to === undefined ? ['guide', 'other'] : ['guide'], body: 'q' });
    const pending = req<WaitResult>(other.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 50 });
    await yieldTurn();
    await yieldTurn();
    const from = sender === 'guide' ? guide : worker;
    const reply = await req<ReplyResult>(from.client, { type: 'reply', messageId: ask.messageId, body: 'r', ...(to === undefined ? {} : { to }) });
    expect(pushesOf(other).filter((p) => p.payload.message.id === reply.messageId)).toHaveLength(1);
    expect((await pending).replies).toEqual([]);
  });

  it('contract: thread opens a message from its id alone', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'find me' });
    const open = (messageId?: number): Promise<ThreadResult> =>
      req<ThreadResult>(alice.client, { type: 'thread', threadId: null, sinceSeq: null, full: false, ...(messageId === undefined ? {} : { messageId }) });
    expect(await open(ask.messageId)).toMatchObject({ threadId: ask.threadId, messages: [{ id: ask.messageId, body: 'find me' }] });
    await expect(open(987654)).rejects.toMatchObject({ code: 'unknown_message' });
    await expect(open()).rejects.toMatchObject({ code: 'bad_request', message: 'threadId must be a number' });
  });

  it('contract: live status lists only the peers that are there and counts the rest', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    stack.store.upsertPeer('gone', null, null, false, 1);
    stack.store.upsertPeer('just-left', null, null, false, Date.now());
    const live = await req<StatusResult>(alice.client, { type: 'status', live: true });
    expect(live.peers.map((p) => p.handle)).toEqual(['alice']);
    expect(live.offline).toBe(2);
    const all = await req<StatusResult>(alice.client, { type: 'status' });
    expect(all.peers.map((p) => p.handle).sort()).toEqual(['alice', 'gone', 'just-left']);
    expect(all).not.toHaveProperty('offline');
  });

  it('acks only ids the handle may acknowledge', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'alice'], body: 'ack me' });
    // A delivery that is still queued cannot be acknowledged.
    expect(await req<AckResult>(bob.client, { type: 'ack', ids: [ask.messageId] })).toEqual({ acknowledged: [] });
    await req<ReadResult>(bob.client, { type: 'read', ids: [ask.messageId] });
    const acked = await req<AckResult>(bob.client, { type: 'ack', ids: [ask.messageId, 987654] });
    expect(acked).toEqual({ acknowledged: [ask.messageId] });
    const bobRow = stack.store.getDeliveries(ask.messageId).find((d) => d.recipient === 'bob');
    expect(bobRow?.state).toBe('acknowledged');
    expect(stack.stateChanges).toContainEqual({
      threadId: ask.threadId,
      recipient: 'bob',
      from: 'delivered',
      to: 'acknowledged',
    });
    // A second ack of the same id is no longer eligible.
    const again = await req<AckResult>(bob.client, { type: 'ack', ids: [ask.messageId] });
    expect(again).toEqual({ acknowledged: [] });
    await expect(req(bob.client, { type: 'ack', ids: 'one' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'ids must be an array of numbers',
    });
    await expect(req(bob.client, { type: 'ack', ids: ['one'] })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'ids must be an array of numbers',
    });
  });

  it('reads full bodies addressed to the handle and marks them delivered', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'body for bob' });
    const other = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'private' });
    const read = await req<ReadResult>(bob.client, { type: 'read', ids: [ask.messageId, other.messageId] });
    expect(read.messages).toHaveLength(1);
    expect(read.messages[0]?.id).toBe(ask.messageId);
    expect(read.messages[0]?.body).toBe('body for bob');
    const row = stack.store.getDeliveries(ask.messageId).find((d) => d.recipient === 'bob');
    expect(row?.state).toBe('delivered');
    expect(stack.stateChanges).toContainEqual({
      threadId: ask.threadId,
      recipient: 'bob',
      from: 'queued',
      to: 'delivered',
    });
    await expect(req(bob.client, { type: 'read', ids: 'x' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'ids must be an array of numbers',
    });
  });

  it('lists the inbox with unread counts in both filter modes', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const first = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'one' });
    const second = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: first.threadId,
      to: ['bob'],
      body: 'two',
    });
    const inbox = await req<InboxResult>(bob.client, { type: 'inbox', unreadOnly: true });
    expect(inbox.handle).toBe('bob');
    expect(inbox.unreadTotal).toBe(2);
    expect(inbox.threads).toHaveLength(1);
    expect(inbox.threads[0]?.unread).toBe(2);
    expect(inbox.threads[0]?.latestSeq).toBe(1);
    expect(inbox.threads[0]?.messages).toHaveLength(2);
    // Reading keeps a delivery unread (delivered still counts); acking clears
    // it. unreadOnly false still lists the acked message, unreadOnly true
    // drops it.
    await req<ReadResult>(bob.client, { type: 'read', ids: [second.messageId] });
    const stillUnread = await req<InboxResult>(bob.client, { type: 'inbox', unreadOnly: true });
    expect(stillUnread.unreadTotal).toBe(2);
    await req<AckResult>(bob.client, { type: 'ack', ids: [second.messageId] });
    const all = await req<InboxResult>(bob.client, { type: 'inbox', unreadOnly: false });
    expect(all.unreadTotal).toBe(1);
    expect(all.threads[0]?.unread).toBe(1);
    expect(all.threads[0]?.latestSeq).toBe(1);
    expect(all.threads[0]?.messages).toHaveLength(2);
    const unread = await req<InboxResult>(bob.client, { type: 'inbox', unreadOnly: true });
    expect(unread.threads).toHaveLength(1);
    expect(unread.threads[0]?.messages).toHaveLength(1);
    expect(unread.threads[0]?.latestSeq).toBe(0);
    await expect(req(bob.client, { type: 'inbox', unreadOnly: 'yes' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'unreadOnly must be a boolean',
    });
  });
});

describe('thread and collect over the wire', () => {
  it('returns the full thread and honors sinceSeq', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const first = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'm0' });
    await req<SendResult>(alice.client, { type: 'send', threadId: first.threadId, to: ['alice'], body: 'm1' });
    const full = await req<ThreadResult>(alice.client, {
      type: 'thread',
      threadId: first.threadId,
      sinceSeq: null,
      full: true,
    });
    expect(full.threadId).toBe(first.threadId);
    expect(full.latestSeq).toBe(1);
    expect(full.messages.map((m) => m.body)).toEqual(['m0', 'm1']);
    const since = await req<ThreadResult>(alice.client, {
      type: 'thread',
      threadId: first.threadId,
      sinceSeq: 0,
      full: false,
    });
    expect(since.messages).toHaveLength(1);
    expect(since.messages[0]?.firstLine).toBe('m1');
    await expect(
      req(alice.client, { type: 'thread', threadId: first.threadId, sinceSeq: null, full: true, messageId: 'x' }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(
      req(alice.client, { type: 'thread', threadId: first.threadId, sinceSeq: null, full: true, messageId: 98765 }),
    ).rejects.toMatchObject({ code: 'bad_request' });
    await expect(req(alice.client, { type: 'thread', threadId: 777, sinceSeq: null, full: true })).rejects.toMatchObject({
      code: 'unknown_thread',
    });
    await expect(
      req(alice.client, { type: 'thread', threadId: first.threadId, sinceSeq: null, full: 'yes' }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: 'full must be a boolean',
    });
    await expect(
      req(alice.client, { type: 'thread', threadId: first.threadId, sinceSeq: 'x', full: true }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: 'sinceSeq must be a number',
    });
  });

  it('collects the matrix and verdict tally for the latest ask', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'decide' });
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'AGREE', verdict: 'agree' });
    const collect = await req<CollectResult>(alice.client, { type: 'collect', threadId: ask.threadId });
    expect(collect.threadId).toBe(ask.threadId);
    expect(collect.askMessageId).toBe(ask.messageId);
    expect(collect.recipients).toHaveLength(1);
    expect(collect.recipients[0]).toMatchObject({ recipient: 'bob', state: 'replied', verdict: 'agree' });
    expect(collect.recipients[0]?.repliedLatencyMs).not.toBeNull();
    expect(collect.verdictTally).toEqual({ agree: 1, disagree: 0, info: 0, choice: 0 });
    await expect(req(alice.client, { type: 'collect', threadId: 555 })).rejects.toMatchObject({
      code: 'unknown_thread',
    });
  });
});

describe('wait', () => {
  it('answers any_replied immediately when a reply already exists', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'quick' });
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'done' });
    const result = await req<WaitResult>(alice.client, {
      type: 'wait',
      threadId: ask.threadId,
      until: 'any_replied',
      timeoutMs: 5000,
    });
    expect(result).toMatchObject({ threadId: ask.threadId, conditionMet: true, timedOut: false });
    expect(result.matrix[0]).toMatchObject({ recipient: 'bob', state: 'replied' });
    expect(result.replies.map((r) => [r.sender, r.body])).toEqual([['bob', 'done']]);
  });

  it('releases any_replied when a reply arrives from another connection', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'ping' });
    const pending = req<WaitResult>(alice.client, {
      type: 'wait',
      threadId: ask.threadId,
      until: 'any_replied',
      timeoutMs: 20000,
    });
    await yieldTurn();
    await yieldTurn();
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'pong' });
    const result = await pending;
    expect(result).toMatchObject({ threadId: ask.threadId, conditionMet: true, timedOut: false });
  });

  it('releases all_replied only after every recipient replied', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const carol = await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob', 'carol'],
      body: 'both please',
    });
    const pending = req<WaitResult>(alice.client, {
      type: 'wait',
      threadId: ask.threadId,
      until: 'all_replied',
      timeoutMs: 20000,
    });
    await yieldTurn();
    await yieldTurn();
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'first' });
    let settled = false;
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = false;
      },
    );
    await yieldTurn();
    await yieldTurn();
    expect(settled).toBe(false);
    await req<ReplyResult>(carol.client, { type: 'reply', messageId: ask.messageId, body: 'second' });
    const result = await pending;
    expect(result).toMatchObject({ threadId: ask.threadId, conditionMet: true, timedOut: false });
    expect(result.matrix.map((r) => r.recipient).sort()).toEqual(['bob', 'carol']);
  });

  it.each(['all_replied', 'any_replied'] as const)('a wait for %s ends when the ones left to answer are out of the thread', async (until) => {
    const stack = await buildStack();
    addOwner(stack);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    const owner = await connectPeer(stack);
    await req(owner.client, { type: 'register', clientKind: 'cli', owner: true });
    const { threadId } = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'both please' });
    let settled = false;
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId, until, timeoutMs: 20000 }).finally(() => { settled = true; });
    await yieldTurn();
    await req<ThreadInfo>(bob.client, { type: 'thread-update', threadId, left: true });
    await yieldTurn();
    expect(settled).toBe(false);
    expect((await req<HealthResult>(owner.client, { type: 'health' })).waiting).toMatchObject([{ from: 'alice', on: ['carol'] }]);
    await req<ThreadInfo>(owner.client, { type: 'thread-update', threadId, left: true, handle: 'carol' });
    expect(await pending).toMatchObject({ conditionMet: true, timedOut: false, matrix: [{ recipient: 'bob', left: true }, { recipient: 'carol', left: true }] });
  });

  it('ends a wait on the last question of a full thread with its answer', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5088);
    const bob = await connectPeer(stack, { handle: 'bob' });
    const first = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'open' });
    fillThread(stack.store, first.threadId, THREAD_CAP - 1);
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: first.threadId, to: ['bob'], body: 'last one' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    const reply = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'yes' });
    expect(reply).toMatchObject({ threadId: first.threadId, seq: THREAD_CAP });
    expect(await pending).toMatchObject({ conditionMet: true, replies: [{ body: 'yes' }] });
  });

  it('accepts a choice verdict over the wire and hands it to the waiting asker', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5089);
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'Reply CHOICE ci or CHOICE now' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    const reply = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'CHOICE ci', verdict: 'choice' });
    const result = await pending;
    expect(result.replies.map((r) => [r.id, r.verdict, r.body])).toEqual([[reply.messageId, 'choice', 'CHOICE ci']]);
  });

  it('holds replies for an active wait, returns them in the result and marks them delivered (all_replied)', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5090);
    const bob = await connectPeer(stack, { handle: 'bob' });
    const carol = await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'both' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    const first = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'one', verdict: 'agree' });
    const second = await req<ReplyResult>(carol.client, { type: 'reply', messageId: ask.messageId, body: 'y'.repeat(MAX_BODY_CHARS + 5) });
    const result = await pending;
    expect(result.conditionMet).toBe(true);
    expect(result.replies.map((r) => [r.id, r.sender, r.verdict, r.seq])).toEqual([
      [first.messageId, 'bob', 'agree', 1],
      [second.messageId, 'carol', null, 2],
    ]);
    expect(result.replies[0]?.body).toBe('one');
    expect(result.replies[1]?.body).toContain('[truncated');
    expect(pushesOf(alice).filter((p) => p.payload.message.isReply)).toHaveLength(0);
    for (const id of [first.messageId, second.messageId]) {
      expect(stack.store.getDeliveries(id).map((d) => [d.recipient, d.state])).toEqual([['alice', 'acknowledged']]);
    }
    expect((await statusOf(alice.client)).peers.find((p) => p.handle === 'alice')?.unread).toBe(0);
  });

  it('renders the footer without the shell route for a recipient with tools, with it otherwise', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectAdapter(stack, 'bob', 5095);
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'hi' });
    await settle(() => pushesOf(bob).length > 0, 'push event');
    const msg = pushesOf(bob)[0]!.payload;
    expect(msg.footer).toBe(replyFooter({ id: ask.messageId, threadId: ask.threadId }, false));
    expect(msg.text).not.toContain('from a shell');
    // A session with no tools (no mcp or adapter connection) keeps the shell route.
    stack.core.register({ handle: 'dave' });
    const toDave = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['dave'], body: 'yo' });
    const hook = await connectPeer(stack);
    const fetched = await req<FetchPushResult>(hook.client, { type: 'fetch-push', handle: 'dave', limit: 5 });
    expect(fetched.texts?.[0]).toContain('from a shell: murmur reply ' + String(toDave.messageId) + ' <text>');
  });

  it('sends the replier no queued_delivered notice for a reply handed over in the wait', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectAdapter(stack, 'bob', 5091);
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'quick one' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    const answer = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'done' });
    expect((await pending).replies.map((r) => r.id)).toEqual([answer.messageId]);
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS * 2);
    await yieldTurn();
    expect(notificationsOf(bob)).toHaveLength(0);
  });

  it.each<[string, 'all_replied' | 'any_replied', string[], boolean]>([
    ['everyone answered', 'all_replied', [], false],
    ['one of two answered', 'any_replied', ['carol'], false],
    ['the wait ran out', 'all_replied', ['carol'], true],
  ])('waits on a question asked in a reply, not on the answered ask before it: %s', async (_name, until, to, timedOut) => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5093);
    const bob = await connectAdapter(stack, 'bob', 5094);
    await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'first' });
    const answer = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'done' });
    const question = await req<ReplyResult>(alice.client, { type: 'reply', messageId: answer.messageId, body: 'and now?', kind: 'question', to });
    const wait = { type: 'wait', threadId: ask.threadId, until, timeoutMs: 20000 };
    const pending = req<WaitResult>(alice.client, wait);
    await yieldTurn();
    await yieldTurn();
    expect(stack.broker['waiters'].get(ask.threadId)?.size).toBe(1);
    const second = await req<ReplyResult>(bob.client, { type: 'reply', messageId: question.messageId, body: 'this' });
    if (timedOut) {
      await vi.advanceTimersByTimeAsync(wait.timeoutMs);
    }
    const result = await pending;
    expect(result).toMatchObject({ conditionMet: !timedOut, timedOut });
    expect(result.matrix.map((m) => m.recipient)).toEqual(['bob', ...to]);
    expect(result.replies.map((r) => [r.id, r.body])).toEqual([[second.messageId, 'this']]);
    expect(pushesOf(alice).some((p) => p.payload.message.id === second.messageId)).toBe(false);
    expect((await req<WaitResult>(alice.client, { ...wait, until: 'any_replied' })).replies).toEqual([]);
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS * 2);
    await yieldTurn();
    expect(notificationsOf(bob).flatMap((ev) => ev.payload).filter((p) => p.kind === 'queued_delivered')).toEqual([]);
  });

  it('still sends queued_delivered for a reply that waited on a closed session and a later wait hands over', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const asker = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectAdapter(stack, 'bob', 5092);
    const ask = await req<SendResult>(asker.client, { type: 'send', threadId: null, to: ['bob'], body: 'later' });
    asker.client.close();
    const answer = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'while you were away' });
    expect(stack.store.getDeliveries(answer.messageId).map((d) => [d.recipient, d.state])).toEqual([['alice', 'queued']]);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const result = await req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
    expect(result.replies.map((r) => r.id)).toEqual([answer.messageId]);
    const delivered = (): NotificationPayload[] => notificationsOf(bob).flatMap((ev) => ev.payload).filter((p) => p.kind === 'queued_delivered');
    await advanceUntil(() => delivered().length > 0, 'queued_delivered for bob');
    expect(delivered()).toMatchObject([{ fromHandle: 'alice', threadId: ask.threadId }]);
  });

  it('hands over only replies to the latest ask, not other queued messages in the thread', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const first = await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['alice'], body: 'bob asks' });
    await req<ReplyResult>(alice.client, { type: 'reply', messageId: first.messageId, body: 'to bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: first.threadId, to: ['bob'], body: 'alice asks' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    const answer = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'to alice' });
    const result = await pending;
    expect(result.replies.map((r) => r.id)).toEqual([answer.messageId]);
    expect(stack.store.getDeliveries(first.messageId).map((d) => d.state)).not.toContain('delivered');
  });

  it('returns a held reply when the wait times out', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5091);
    const bob = await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'both' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 150 });
    await yieldTurn();
    await yieldTurn();
    const first = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'only me' });
    const result = await pending;
    expect(result).toMatchObject({ conditionMet: false, timedOut: true });
    expect(result.replies.map((r) => [r.id, r.sender, r.body])).toEqual([[first.messageId, 'bob', 'only me']]);
    expect(pushesOf(alice).filter((p) => p.payload.message.isReply)).toHaveLength(0);
    expect(stack.store.getDeliveries(first.messageId).map((d) => d.state)).toEqual(['acknowledged']);
  });

  it('pushes a reply that arrives after the wait resolved', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5092);
    const bob = await connectPeer(stack, { handle: 'bob' });
    const carol = await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'both' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'first' });
    expect((await pending).replies).toHaveLength(1);
    const late = await req<ReplyResult>(carol.client, { type: 'reply', messageId: ask.messageId, body: 'late' });
    expect(pushesOf(alice).some((p) => p.payload.message.id === late.messageId)).toBe(true);
    expect(stack.store.getDeliveries(late.messageId).map((d) => d.state)).toEqual(['sent']);
  });

  it('keeps a held reply out of the queued push when its recipient reconnects mid-wait', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'q' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 400 });
    await yieldTurn();
    await yieldTurn();
    const first = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'held' });
    const again = await connectAdapter(stack, 'alice', 5094);
    expect(pushesOf(again).filter((p) => p.payload.message.isReply)).toHaveLength(0);
    expect((await pending).replies.map((r) => r.id)).toEqual([first.messageId]);
  });

  it('pushes a reply to an older ask during a wait instead of holding it', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5095);
    const bob = await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    const m1 = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'q1' });
    await req<SendResult>(alice.client, { type: 'send', threadId: m1.threadId, to: ['carol'], body: 'q2' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: m1.threadId, until: 'all_replied', timeoutMs: 150 });
    await yieldTurn();
    await yieldTurn();
    const late = await req<ReplyResult>(bob.client, { type: 'reply', messageId: m1.messageId, body: 'late' });
    expect((await pending).replies).toEqual([]);
    expect(pushesOf(alice).some((p) => p.payload.message.id === late.messageId)).toBe(true);
    expect(stack.store.getDeliveries(late.messageId).map((d) => d.state)).toEqual(['sent']);
  });

  it('hands over a held reply when the latest ask changes during the wait (timeout)', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5098);
    const bob = await connectPeer(stack, { handle: 'bob' });
    const carol = await connectPeer(stack, { handle: 'carol' });
    const q1 = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'q1' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: q1.threadId, until: 'all_replied', timeoutMs: 300 });
    await yieldTurn();
    await yieldTurn();
    const held = await req<ReplyResult>(bob.client, { type: 'reply', messageId: q1.messageId, body: 'held' });
    await req<SendResult>(carol.client, { type: 'send', threadId: q1.threadId, to: ['bob'], body: 'q2' });
    const result = await pending;
    expect(result.timedOut).toBe(true);
    expect(result.replies.map((r) => r.id)).toEqual([held.messageId]);
    expect(stack.store.getDeliveries(held.messageId).map((d) => d.state)).toEqual(['acknowledged']);
  });

  it("keeps waiting on the waiter's own ask when another participant asks and is answered in the thread", async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5099);
    const bob = await connectPeer(stack, { handle: 'bob' });
    const carol = await connectPeer(stack, { handle: 'carol' });
    const q1 = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'q1' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: q1.threadId, until: 'all_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    const held = await req<ReplyResult>(bob.client, { type: 'reply', messageId: q1.messageId, body: 'held' });
    const q2 = await req<SendResult>(carol.client, { type: 'send', threadId: q1.threadId, to: ['bob'], body: 'q2' });
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: q2.messageId, body: 'to carol' });
    await yieldTurn();
    expect(stack.broker['waiters'].get(q1.threadId)?.size).toBe(1);
    const last = await req<ReplyResult>(carol.client, { type: 'reply', messageId: q1.messageId, body: 'carol answers alice' });
    const result = await pending;
    expect(result.conditionMet).toBe(true);
    expect(result.replies.map((r) => r.id)).toEqual([held.messageId, last.messageId]);
    expect(result.matrix.map((m) => m.recipient)).toEqual(['bob', 'carol']);
  });

  it('pushes a reply to a reply during a wait instead of holding it', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5096);
    const bob = await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'q' });
    const first = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'a' });
    const pending = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 150 });
    await yieldTurn();
    await yieldTurn();
    const nested = await req<ReplyResult>(bob.client, { type: 'reply', messageId: first.messageId, body: 'b' });
    await pending;
    expect(pushesOf(alice).some((p) => p.payload.message.id === nested.messageId)).toBe(true);
    expect(stack.store.getDeliveries(nested.messageId).map((d) => d.state)).toEqual(['sent']);
  });

  it('pushes a held reply when its waiting connection closes before the wait resolves', async () => {
    const stack = await buildStack();
    const waiter = await connectPeer(stack, { handle: 'alice' });
    const adapter = await connectAdapter(stack, 'alice', 5097);
    const bob = await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(waiter.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'q' });
    void req<WaitResult>(waiter.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 20000 }).catch(() => {});
    await yieldTurn();
    await yieldTurn();
    const held = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'held' });
    expect(pushesOf(adapter).some((p) => p.payload.message.id === held.messageId)).toBe(false);
    waiter.client.close();
    await settle(() => pushesOf(adapter).some((p) => p.payload.message.id === held.messageId), 'held reply push');
  });

  it('times out all_replied when nobody replied', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'slow' });
    const result = await req<WaitResult>(alice.client, {
      type: 'wait',
      threadId: ask.threadId,
      until: 'all_replied',
      timeoutMs: 150,
    });
    expect(result).toMatchObject({ threadId: ask.threadId, conditionMet: false, timedOut: true });
    expect(result.matrix[0]).toMatchObject({ recipient: 'bob', state: 'queued' });
  });

  it('tells a timed-out asker who has the message but is silent and whose receipt is unproven', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const carol = await connectPeer(stack, { handle: 'carol' });
    await connectPeer(stack, { handle: 'dave' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol', 'dave'], body: 'slow' });
    for (const peer of [bob, carol]) {
      await req<ReadResult>(peer.client, { type: 'read', ids: [ask.messageId] });
      await req<AckResult>(peer.client, { type: 'ack', ids: [ask.messageId] });
    }
    const result = await req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 100 });
    expect(result.note).toBe(
      'timed out: bob, carol have the message but have not replied; dave has not confirmed receipt. Do not start work that could overlap theirs: ask the user, or murmur_wait again.',
    );
  });

  it('words the note for a single silent recipient', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'slow' });
    await req<ReadResult>(bob.client, { type: 'read', ids: [ask.messageId] });
    const result = await req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 100 });
    expect(result.note).toMatch(/^timed out: bob has the message but has not replied\. Do not start/);
  });

  it('omits the have-the-message clause when every silent recipient is still queued', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'slow' });
    const result = await req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 100 });
    expect(result.note).toBe(
      'timed out: bob, carol have not confirmed receipt. Do not start work that could overlap theirs: ask the user, or murmur_wait again.',
    );
  });

  it('sets no note when the wait condition is met', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'quick' });
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'ok' });
    const result = await req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 100 });
    expect(result.conditionMet).toBe(true);
    expect('note' in result).toBe(false);
  });

  it('times out on a thread without an ask and returns an empty matrix', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const result = await req<WaitResult>(alice.client, {
      type: 'wait',
      threadId: 999,
      until: 'any_replied',
      timeoutMs: 100,
    });
    expect(result).toMatchObject({ threadId: 999, conditionMet: false, timedOut: true, matrix: [] });
  });

  it('drops a waiter whose connection closes before resolution', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'leaving' });
    const pending = req<WaitResult>(alice.client, {
      type: 'wait',
      threadId: ask.threadId,
      until: 'any_replied',
      timeoutMs: 30000,
    });
    // The request will be rejected by the close below; keep it handled so
    // no unhandled-rejection window opens before the final assertion.
    pending.catch(() => {});
    await yieldTurn();
    await yieldTurn();
    alice.client.close();
    await settle(() => alice.client.closed, 'alice closed');
    await yieldTurn();
    await yieldTurn();
    // The broker must not crash on the departed waiter, and the thread keeps
    // working: bob replies normally afterwards.
    const reply = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'after close' });
    expect(reply.seq).toBe(1);
    await expect(pending).rejects.toMatchObject({ code: 'broker_closed' });
    const watcher = await connectPeer(stack, { handle: 'watch' });
    await expect(statusOf(watcher.client)).resolves.toBeDefined();
  });

  it('abandons the remaining pushes when stopped mid-fanout', async () => {
    const fake = fakeNative();
    let calls = 0;
    const gates: Array<() => void> = [];
    fake.fn = async (socketPath: string, token: string, text: string) => {
      fake.calls.push({ socketPath, token, text });
      calls += 1;
      if (calls === 2) {
        await new Promise<void>((resolve) => {
          gates.push(resolve);
        });
      }
      return { ok: true, error: null };
    };
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    for (const name of ['nbob', 'ncarol', 'ndave']) {
      const conn = await connectPeer(stack, { handle: name });
      await req(conn.client, { type: 'native-register', handle: name, socketPath: '/tmp/' + name + '.sock', token: 't' });
    }
    const pending = req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['nbob', 'ncarol', 'ndave'],
      body: 'fanout stop',
    });
    pending.catch(() => {});
    await settle(() => calls >= 2, 'second native push started');
    // A second request queued behind the hanging one on the same connection
    // is dropped when its socket is destroyed mid-chain.
    const second = req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['nbob'],
      body: 'queued behind the hang',
    });
    second.catch(() => {});
    await yieldTurn();
    await yieldTurn();
    alice.client.close();
    const stopping = stack.broker.stop();
    for (const resolve of gates) {
      resolve();
    }
    await stopping;
    await expect(pending).rejects.toMatchObject({ code: 'broker_closed' });
    // The first recipient was pushed before the stop; the rest stay queued.
    expect(fake.calls.length).toBe(2);
  });

  it('turns a raw store failure into an internal error reply', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req<GroupsResult[]>(alice.client, { type: 'groups', action: 'create', name: 'dup' });
    // The same handle twice within one add on a fresh group trips the
    // membership primary key (the dedupe set is built before the loop).
    await expect(
      req<GroupsResult[]>(alice.client, { type: 'groups', action: 'add', name: 'dup', members: ['bob', 'bob'] }),
    ).rejects.toMatchObject({
      code: 'internal',
      message: expect.stringContaining('UNIQUE constraint failed'),
    });
    // The broker keeps serving afterwards.
    await expect(statusOf(alice.client)).resolves.toBeDefined();
    expect(bob.client.closed).toBe(false);
  });

  it('validates wait fields', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await expect(req(alice.client, { type: 'wait', threadId: 1, until: 'sometimes', timeoutMs: 10 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'until must be one of: all_replied, any_replied',
    });
    await expect(req(alice.client, { type: 'wait', threadId: 1, until: 'any_replied', timeoutMs: 'soon' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'timeoutMs must be a number',
    });
    await expect(req(alice.client, { type: 'wait', threadId: 1, until: 'any_replied', timeoutMs: -1 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'timeoutMs must not be negative',
    });
    await expect(
      req(alice.client, { type: 'wait', threadId: 1, until: 'any_replied', timeoutMs: WAIT_MAX_MS + 1 }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: 'timeoutMs exceeds the cap of ' + String(WAIT_MAX_MS) + 'ms',
    });
    await expect(req(alice.client, { type: 'wait', threadId: 'x', until: 'any_replied', timeoutMs: 10 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'threadId must be a number',
    });
  });

  it('clears waiters and notifications on stop without leaking errors', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob'],
      body: 'stop soon',
      mode: 'notify',
    });
    expect(ask.deliveries[0]).toMatchObject({ recipient: 'bob', state: 'queued' });
    const pending = req<WaitResult>(alice.client, {
      type: 'wait',
      threadId: ask.threadId,
      until: 'any_replied',
      timeoutMs: 60000,
    });
    pending.catch(() => {});
    await yieldTurn();
    await yieldTurn();
    await stack.broker.stop();
    await expect(pending).rejects.toMatchObject({ code: 'broker_closed' });
    await settle(() => bob.client.closed, 'bob connection closed');
    // A second stop resolves via the same promise.
    await expect(stack.broker.stop()).resolves.toBeUndefined();
  });
});

describe('ordering under concurrent replies', () => {
  it('assigns seq 1..10 with no gaps or duplicates across two crossed connections', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob'],
      body: 'ten replies',
      mode: 'silent',
    });
    const bodies = Array.from({ length: 10 }, (_, i) => 'reply ' + String(i));
    const results = await Promise.all([
      ...bodies.slice(0, 5).map((body) => req<ReplyResult>(alice.client, { type: 'reply', messageId: ask.messageId, body })),
      ...bodies.slice(5).map((body) => req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body })),
    ]);
    const seqs = results.map((r) => r.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(results.map((r) => r.messageId)).size).toBe(10);
    expect(new Set(results.map((r) => r.threadId)).size).toBe(1);
    const thread = await req<ThreadResult>(alice.client, {
      type: 'thread',
      threadId: ask.threadId,
      sinceSeq: null,
      full: true,
    });
    expect(thread.messages.map((m) => m.seq)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(thread.messages.filter((m) => m.isReply)).toHaveLength(10);
  });
});

describe('notifications', () => {
  it('queues no notice for notify-mode sends to a listening adapter, which pulls them as cards', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectAdapter(stack, 'bob', 4002);
    const one = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'alice'], body: 'note one', mode: 'notify' });
    const two = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'note two', mode: 'notify' });
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS * 2);
    expect(notificationsOf(bob)).toHaveLength(0);
    expect(notificationsOf(alice)).toHaveLength(0);
    expect(pushesOf(bob)).toHaveLength(0);
    const pulled = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 0, cards: 20 });
    expect(pulled.messages).toEqual([]);
    expect(pulled.cards?.map((c) => c.slice(0, c.indexOf(']')))).toEqual([
      '[murmur m' + String(one.messageId) + ' t' + String(one.threadId) + ' FYI from alice',
      '[murmur m' + String(two.messageId) + ' t' + String(two.threadId) + ' FYI from alice',
    ]);
    expect((await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 0, cards: 20 })).cards).toEqual([]);
  });

  it('sends nothing for silent mode even after the notify window', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const bob = await connectPeer(stack, { handle: 'bob' });
    const alice = await connectPeer(stack, { handle: 'alice' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'quiet', mode: 'silent' });
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS + 5000);
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS);
    expect(bob.events).toHaveLength(0);
    const inbox = await req<InboxResult>(bob.client, { type: 'inbox', unreadOnly: true });
    expect(inbox.unreadTotal).toBe(1);
  });

  it('queues no notice for a notify-mode reply, which the asker pulls as a card', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 4002);
    const bob = await connectPeer(stack, { handle: 'bob' });
    const carol = await connectAdapter(stack, 'carol', 4003);
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'who agrees', mode: 'notify' });
    const reply = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'me', verdict: 'agree' });
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS * 2);
    for (const peer of [alice, bob, carol]) {
      expect(notificationsOf(peer)).toHaveLength(0);
    }
    expect(pushesOf(carol)).toHaveLength(0);
    const pulled = await req<FetchPushResult>(alice.client, { type: 'fetch-push', handle: 'alice', limit: 0, cards: 20 });
    expect(pulled.messages).toEqual([]);
    expect(pulled.cards).toHaveLength(1);
    expect(pulled.cards?.[0]).toContain('m' + String(reply.messageId) + ' t' + String(ask.threadId));
    // carol pulls the ask card only, not a card for a reply that is not for her.
    const carolCards = await req<FetchPushResult>(carol.client, { type: 'fetch-push', handle: 'carol', limit: 0, cards: 20 });
    expect(carolCards.cards).toHaveLength(1);
    expect(carolCards.cards?.[0]).toContain('m' + String(ask.messageId) + ' ');
  });

  it('notifies the sender when a peer goes offline with pending deliveries, deduped per thread and sender', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 4004);
    const bob = await connectPeer(stack, { handle: 'bob' });
    // Thread A: two pending messages from alice to bob (dedup to one notice).
    const p1 = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'p1', mode: 'silent' });
    await req<SendResult>(alice.client, { type: 'send', threadId: p1.threadId, to: ['bob'], body: 'p2', mode: 'silent' });
    // Thread B: a copy bob already consumed (delivered) is not pending.
    const consumed = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob'],
      body: 'consumed',
      mode: 'silent',
      newThread: true,
    });
    await req<ReadResult>(bob.client, { type: 'read', ids: [consumed.messageId] });
    // Thread C: a message bob sent himself never notifies on his own departure.
    await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['bob'], body: 'self note', mode: 'silent' });
    bob.client.close();
    await advanceUntil(() => notificationsOf(alice).length > 0, 'peer_offline for alice');
    const payloads = notificationsOf(alice).flatMap((ev) => ev.payload);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      kind: 'peer_offline',
      threadId: p1.threadId,
      fromHandle: 'bob',
      detail: 'peer bob went offline with undelivered messages in thread ' + String(p1.threadId),
    });
    expect(payloads[0]?.threadId).not.toBe(consumed.threadId);
  });

  it('falls back to plain text over the native transport when the peer is not listening', async () => {
    const fake = fakeNative();
    fakeWaitWindow();
    const stack = await buildStack(fake.fn);
    const carol = await connectPeer(stack, { handle: 'carol' });
    const dave = await connectPeer(stack, { handle: 'dave' });
    await req(carol.client, { type: 'native-register', handle: 'carol', socketPath: '/tmp/carol.sock', token: 'ct' });
    const first = await req<SendResult>(carol.client, { type: 'send', threadId: null, to: ['dave'], body: 'one' });
    const second = await req<SendResult>(carol.client, { type: 'send', threadId: null, to: ['dave'], body: 'two' });
    await req<FetchPushResult>(dave.client, { type: 'fetch-push', handle: 'dave', limit: 5 });
    expect(fake.calls).toHaveLength(0);
    await advanceUntil(() => fake.calls.length > 0, 'native notification fallback');
    // carol has a native transport and no listener: one plain text with both notices joined.
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.socketPath).toBe('/tmp/carol.sock');
    expect(fake.calls[0]?.token).toBe('ct');
    expect(fake.calls[0]?.text).toMatch(
      new RegExp('^\\[murmur notice\\] queued message (' + String(first.messageId) + '|' + String(second.messageId) + ') in thread .* was delivered to dave; queued message '),
    );
    expect(pushesOf(carol)).toHaveLength(0);
  });

  it('sends no native notice for a notify message to a recipient without a listening adapter', async () => {
    const fake = fakeNative();
    fakeWaitWindow();
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(bob.client, { type: 'native-register', handle: 'bob', socketPath: '/tmp/bob.sock', token: 'bt' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'ping', mode: 'notify' });
    await req<ReplyResult>(alice.client, { type: 'reply', messageId: ask.messageId, body: 'again' });
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS);
    await yieldTurn();
    expect(fake.calls).toHaveLength(0);
    expect(stack.store.getDeliveries(ask.messageId)[0]?.state).toBe('queued');
  });

  it('drops a notification batch when the recipient has no listener and no native transport', async () => {
    const fake = fakeNative();
    fakeWaitWindow();
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'unheard' });
    await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 5 });
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS);
    await yieldTurn();
    expect(alice.events).toHaveLength(0);
    expect(fake.calls).toHaveLength(0);
  });

  it('swallows a rejecting native transport when flushing notifications', async () => {
    const fake = fakeNative();
    fake.mode = 'throw';
    fakeWaitWindow();
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(alice.client, { type: 'native-register', handle: 'alice', socketPath: '/tmp/alice.sock', token: 't' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'then vanish' });
    await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 5 });
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS);
    expect(fake.calls).toHaveLength(1);
    // No unhandled rejection: the broker still serves.
    await expect(statusOf(alice.client)).resolves.toBeDefined();
  });

  it('only a live connection going away triggers peer_offline', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 4005);
    const carol = await connectPeer(stack);
    await req<RegisterResult>(carol.client, { type: 'register', handle: 'carol', clientKind: 'cli' });
    const dave = await connectPeer(stack);
    await req(dave.client, { type: 'hook', event: 'prompt', handle: 'dave' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['carol', 'dave'], body: 'pending', mode: 'silent' });
    carol.client.close();
    dave.client.close();
    await settle(() => carol.client.closed && dave.client.closed, 'short connections closed');
    await yieldTurn();
    await yieldTurn();
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS * 2);
    expect(notificationsOf(alice)).toHaveLength(0);
    // An mcp connection with the same pending delivery does notify.
    const erin = await connectPeer(stack, { handle: 'erin' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['erin'], body: 'pending', mode: 'silent' });
    erin.client.close();
    await advanceUntil(() => notificationsOf(alice).length > 0, 'peer_offline for alice');
    expect(notificationsOf(alice).flatMap((ev) => ev.payload)).toHaveLength(1);
  });
});

describe('dead peer and queued delivery', () => {
  it('keeps the offline peer queued, reports it via collect, then delivers with a queued_delivered notice', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 4006);
    const bobSetup = await connectPeer(stack, { handle: 'bob' });
    bobSetup.client.close();
    const watcher = await connectPeer(stack, { handle: 'watcher' });
    await settle(async () => {
      const status = await statusOf(watcher.client);
      return status.peers.find((p) => p.handle === 'bob')?.presence !== 'online';
    }, 'bob offline');
    const ask = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['alice', 'bob'],
      body: 'dead peer check',
    });
    // alice's listening copy was pushed (sent), bob's stays queued.
    expect(ask.deliveries.map((d) => d.state).sort()).toEqual(['queued', 'sent']);
    const rows = stack.store.getDeliveries(ask.messageId);
    expect(rows.find((d) => d.recipient === 'alice')).toMatchObject({ state: 'sent' });
    expect(rows.find((d) => d.recipient === 'bob')).toMatchObject({ state: 'queued' });
    const collect = await req<CollectResult>(alice.client, { type: 'collect', threadId: ask.threadId });
    expect(collect.recipients.find((r) => r.recipient === 'bob')).toMatchObject({ state: 'queued' });
    expect(collect.recipients.find((r) => r.recipient === 'alice')).toMatchObject({ state: 'sent' });
    // The second peer comes online and pulls its queue.
    const bob = await connectPeer(stack, { handle: 'bob' });
    const fetched = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 10 });
    expect(fetched.messages).toHaveLength(1);
    expect(fetched.messages[0]?.id).toBe(ask.messageId);
    expect(stack.store.getDeliveries(ask.messageId).find((d) => d.recipient === 'bob')).toMatchObject({
      state: 'delivered',
    });
    await advanceUntil(() => notificationsOf(alice).length > 0, 'queued_delivered for alice');
    const payloads = notificationsOf(alice).flatMap((ev) => ev.payload);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      kind: 'queued_delivered',
      threadId: ask.threadId,
      fromHandle: 'bob',
      detail: 'queued message ' + String(ask.messageId) + ' in thread ' + String(ask.threadId) + ' was delivered to bob',
    });
  });

  it('returns nothing from a second fetch-push and validates its fields', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    // Only push-mode messages are served by fetch-push; a silent one is not.
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'silent one', mode: 'silent' });
    const silent = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 10 });
    expect(silent.messages).toHaveLength(0);
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'once' });
    const first = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 10 });
    expect(first.messages).toHaveLength(1);
    expect(first.messages[0]?.id).toBe(sent.messageId);
    expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('delivered');
    const second = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 10 });
    expect(second.messages).toHaveLength(0);
    const none = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'carol', limit: 5 });
    expect(none.messages).toHaveLength(0);
    await expect(req(bob.client, { type: 'fetch-push', handle: 'bob', limit: -1 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'limit must be a non-negative integer',
    });
    await expect(req(bob.client, { type: 'fetch-push', handle: 'bob', limit: 1.5 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'limit must be a non-negative integer',
    });
    await expect(req(bob.client, { type: 'fetch-push', handle: 4, limit: 1 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'handle must be a string',
    });
    await expect(req(bob.client, { type: 'fetch-push', handle: 'bob' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'limit must be a number',
    });
  });
});

describe('pins', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('are the owner\'s list of threads and messages, newest first, and no session sees them', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await connectPeer(stack, { handle: 'bob' });
    const sent = await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['bob'], body: 'ship it\nsecond line', newThread: true });
    const other = await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['bob'], body: 'another', newThread: true });
    const pin = async (arg: Record<string, unknown> = {}): Promise<PinsResult['pins']> => (await req<PinsResult>(owner.client, { type: 'pin', ...arg })).pins;
    const view = (who: Peer, extra: Record<string, unknown> = {}): Promise<ThreadResult> => req(who.client, { type: 'thread', threadId: sent.threadId, sinceSeq: -1, full: false, ...extra });

    expect(await pin()).toEqual([]);
    await pin({ messageId: sent.messageId, on: true });
    vi.setSystemTime(1_000_100);
    await pin({ threadId: other.threadId, on: true });
    vi.setSystemTime(1_000_200);
    // Twice on is one pin with its first time.
    const listed = await pin({ messageId: sent.messageId, on: true });
    expect(listed.map((p) => [p.threadId, p.at, p.message?.id])).toEqual([[other.threadId, 1_000_100, undefined], [sent.threadId, 1_000_000, sent.messageId]]);
    expect(listed[1]!.message).toEqual({ id: sent.messageId, threadId: sent.threadId, sender: 'alpha', createdAt: 1_000_000, firstLine: 'ship it' });

    // The chain goes on: the pin follows to the newest part, which shows the very row of the thread list.
    const next = stack.store.createThread('alpha', Date.now(), { threadId: sent.threadId, name: '' });
    stack.store.appendMessage({
      threadId: next, sender: 'alpha', body: 'part two', deliveredBody: 'part two', truncated: false, refs: [], mode: 'push',
      isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: Date.now(),
    });
    await req(owner.client, { type: 'thread-update', threadId: next, state: 'resolved', archived: true });
    const rows = await req<ThreadListEntry[]>(owner.client, { type: 'threads', limit: 30, pending: true });
    const moved = (await pin())[1]!;
    expect(moved.threadId).toBe(next);
    expect(moved.thread).toEqual(rows.find((t) => t.threadId === next));
    expect(moved.thread).toMatchObject({ state: 'resolved', archived: true });
    expect(moved.message!.threadId).toBe(sent.threadId);

    expect((await view(owner)).messages.map((m) => m.pinned)).toEqual([true]);
    expect((await view(owner, { roots: true })).roots!.map((m) => m.pinned)).toEqual([true]);
    expect((await view(owner, { threadId: next })).messages.every((m) => !('pinned' in m))).toBe(true);
    expect(JSON.stringify(await view(alpha))).not.toContain('pinned');

    // Taken off from any part, and off twice is no error.
    await pin({ threadId: other.threadId, on: false });
    await pin({ threadId: other.threadId, on: false });
    await pin({ threadId: next, on: true });
    // Each part says that it is pinned.
    expect((await pin()).map((p) => p.parts)).toEqual([[sent.threadId, next], undefined]);
    expect((await pin({ threadId: sent.threadId, on: false })).map((p) => p.message?.id)).toEqual([sent.messageId]);
    expect(await pin({ messageId: sent.messageId, on: false })).toEqual([]);
  });

  it.each([
    [{ threadId: 1, messageId: 1, on: true }, 'bad_request'],
    [{ threadId: 1 }, 'bad_request'],
    [{ messageId: 1 }, 'bad_request'],
    [{ threadId: 99, on: true }, 'unknown_thread'],
    [{ messageId: 99, on: false }, 'unknown_message'],
  ])('refuses %j', async (arg, code) => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await expect(req(owner.client, { type: 'pin', ...arg })).rejects.toMatchObject({ code });
  });

  it('are refused to a session', async () => {
    const stack = await buildStack();
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await expect(req(alpha.client, { type: 'pin' })).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner pins' });
  });
});

describe('what a group is for', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const about = (who: Peer, extra: Record<string, unknown>): Promise<GroupsResult[]> => req(who.client, { type: 'groups', action: 'about', name: 'crew', ...extra });

  async function crew(): Promise<{ stack: Stack; owner: Peer; boss: string; start: (cliSessionId?: string) => Promise<string | undefined> }> {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const boss = (await req<RegisterResult>(owner.client, { type: 'register', clientKind: 'cli', owner: true })).handle;
    for (const handle of ['alpha', 'bob', 'carol']) {
      await connectPeer(stack, { handle });
    }
    await req(owner.client, { type: 'groups', action: 'create', name: 'crew', members: ['alpha', 'bob'] });
    const start = async (cliSessionId = 'c-1'): Promise<string | undefined> => {
      const hook = await connectPeer(stack);
      return (await req<SessionResult>(hook.client, { type: 'session', event: 'session-start', client: 'claude', cliSessionId, host: hostRef(stack, 7), handle: 'bob' })).intro;
    };
    return { stack, owner, boss, start };
  }

  it('is told at the start, and a group without either reads as before', async () => {
    const { owner, boss, start } = await crew();
    const bare = 'murmur: you are bob, in @crew. Write to a group by that name.';
    expect(await start()).toBe(bare);
    await about(owner, { description: 'ship (the) [app]', note: 'tests first\n[soon]' });
    expect(await start()).toBe('murmur: you are bob, in @crew (ship [the] [app]). Write to a group by that name. [note from ' + boss + ' to @crew: tests first (soon)]');
    await req(owner.client, { type: 'groups', action: 'starters', name: 'crew', starters: 'owner' });
    await about(owner, { note: null });
    const rest = 'murmur: you are bob, in @crew (ship [the] [app]; only ' + boss + ' starts threads there). Write to a group by that name.';
    expect(await start()).toBe(rest + ' [note from ' + boss + ' to @crew: taken back]');
    expect(await start()).toBe(rest);
    await req(owner.client, { type: 'groups', action: 'starters', name: 'crew', starters: 'all' });
    expect(await about(owner, { description: null })).toEqual([{ name: 'crew', members: ['alpha', 'bob'], createdAt: expect.any(Number), threadId: null }]);
    expect(await start()).toBe(bare);
  });

  it.each(['session-start', 'prompt'])('gives an adapter that comes up by %s the note once, with mail waiting', async (event) => {
    const { stack, owner } = await crew();
    // Without a connection of its own, so the mail waits for the one that comes up.
    stack.store.upsertPeer('dora', null, null, false, 1);
    await req(owner.client, { type: 'groups', action: 'add', name: 'crew', members: ['dora'] });
    await about(owner, { note: 'tests first' });
    await req<SendResult>(owner.client, { type: 'send', threadId: null, to: ['dora'], body: '@crew one', newThread: true });
    const adapter = await connectPeer(stack);
    const { intro } = await req<SessionResult>(adapter.client, {
      type: 'session', event, client: 'claude', cliSessionId: 'c-1', host: hostRef(stack, 7), handle: 'dora', listen: true,
    });
    const texts = pushesOf(adapter).map((p) => p.payload.text);
    expect(texts).toHaveLength(1);
    expect([intro ?? '', ...texts].join('').split('tests first')).toHaveLength(2);
  });

  it('comes once with the next pushed message of the group, to members alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const { stack, owner, boss, start } = await crew();
    // Drawn and gone to its session.
    const text = (messageId: number, to: string): string => {
      const drawn = stack.core.rendered(stack.store.messageById(messageId)!, to, stack.store.getDeliveries(messageId).map((d) => d.recipient)).text;
      stack.core.told(messageId, to);
      return drawn;
    };
    const send = async (body: string, mode = 'push', to = ['crew', 'carol']): Promise<number> => {
      vi.setSystemTime(Date.now() + 1000);
      return (await req<SendResult>(owner.client, { type: 'send', threadId: null, to, body, mode, newThread: true })).messageId;
    };
    const change = async (extra: Record<string, unknown>): Promise<void> => {
      vi.setSystemTime(Date.now() + 1000);
      await about(owner, extra);
    };
    const before = await send('before');
    await change({ description: 'ship [it]', note: 'tests\nfirst' });
    const head = ' [@crew, from ' + boss + ': ship (it)] [note from ' + boss + ' to @crew: tests first]';
    expect(text(before, 'alpha')).not.toContain('[@crew');
    expect(text(await send('card', 'notify'), 'alpha')).not.toContain('[@crew');
    const first = await send('one');
    expect(text(first, 'alpha')).toContain(head);
    expect(text(first, 'alpha')).toContain(head);
    expect(text(first, 'carol')).not.toContain('[@crew');
    expect(text(first, boss)).not.toContain('[@crew');
    expect(text(await send('elsewhere', 'push', ['alpha']), 'alpha')).not.toContain('[@crew');
    expect(text(await send('two'), 'alpha')).not.toContain('[@crew');
    // What the start told is not told again, until it changes.
    await start();
    expect(text(await send('three'), 'bob')).not.toContain('[note from');
    await change({ note: 'new' });
    expect(text(await send('four'), 'bob')).toContain('[note from ' + boss + ' to @crew: new]');
    // The same value again is no change.
    await change({ note: 'new' });
    expect(text(await send('five'), 'bob')).not.toContain('[note from');
    await change({ description: null });
    expect(text(await send('six'), 'bob')).toContain(' [note from ' + boss + ' to @crew: new]');
    await change({ description: 'only this', note: null });
    expect(text(await send('seven'), 'bob')).toContain(' [@crew, from ' + boss + ': only this] [note from ' + boss + ' to @crew: taken back]');
    // A description taken back is told to nobody, and who joins later hears what stands.
    await change({ description: null, note: 'late' });
    expect(text(await send('eight'), 'bob')).not.toContain('[@crew');
    await req(owner.client, { type: 'groups', action: 'add', name: 'crew', members: ['carol'] });
    expect(text(await send('nine'), 'carol')).toContain('[note from ' + boss + ' to @crew: late]');
    // A message in one of the group's own threads is its message too, sent to it or not.
    const own = await send('own thread', 'push', ['crew']);
    await change({ description: 'again', note: null });
    vi.setSystemTime(Date.now() + 1000);
    const inside = await req<SendResult>(owner.client, { type: 'send', threadId: stack.store.messageById(own)!.threadId, to: ['alpha'], body: 'inside' });
    expect(text(inside.messageId, 'alpha')).toContain(' [@crew, from ' + boss + ': again]');
  });

  it.each([
    [{ description: '' }, 'description must be 1 to 160 characters without control characters'],
    [{ description: 'a\nb' }, 'description must be 1 to 160 characters without control characters'],
    [{ description: 'x'.repeat(161) }, 'description must be 1 to 160 characters without control characters'],
    [{ note: 'x'.repeat(501) }, 'note must be 1 to 500 characters'],
    [{ note: 3 }, 'note must be a string or null'],
  ])('refuses %j', async (extra, message) => {
    const { owner } = await crew();
    await expect(about(owner, extra)).rejects.toMatchObject({ code: 'bad_request', message });
  });

  it.each(['description', 'note'])('keeps a group with a %s from being deleted by a session', async (field) => {
    const { stack, owner } = await crew();
    const dave = await connectPeer(stack, { handle: 'dave' });
    const drop = (who: Peer): Promise<GroupsResult[]> => req(who.client, { type: 'groups', action: 'delete', name: '@crew' });
    await about(owner, { [field]: 'x' });
    await expect(drop(dave)).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner deletes a group that has a description or a note' });
    await about(owner, { [field]: null });
    await expect(drop(dave)).resolves.toEqual([]);
  });

  it('counts a note as told when the hook hands its message out', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const { stack, owner } = await crew();
    await about(owner, { note: 'n' });
    const hands = async (body: string): Promise<string[]> => {
      vi.setSystemTime(Date.now() + 1000);
      await req(owner.client, { type: 'send', threadId: null, to: ['crew'], body, newThread: true });
      return stack.core.pendingPush('bob', 10).texts;
    };
    expect((await hands('one')).join()).toContain('to @crew: n]');
    expect((await hands('two')).join()).not.toContain('to @crew: n]');
  });

  it('counts it as told when it goes out to a listening session', async () => {
    const { stack, owner } = await crew();
    const eve = await connectPeer(stack);
    await req(eve.client, { type: 'register', handle: 'eve', clientKind: 'adapter', listen: true });
    await req(owner.client, { type: 'groups', action: 'add', name: 'crew', members: ['eve'] });
    await about(owner, { note: 'n' });
    await req(owner.client, { type: 'send', threadId: null, to: ['crew'], body: 'one', newThread: true });
    await vi.waitFor(() => expect(pushesOf(eve)).toHaveLength(1));
    expect(pushesOf(eve)[0]!.payload.text).toContain('to @crew: n]');
    expect(stack.store.knowsGroup('eve', 'crew')).toMatchObject({ note: 1 });
  });

  it.each<[string, number | undefined]>([['mcp', 1], ['cli', undefined]])('counts a read of the thread as told over %s', async (clientKind, note) => {
    const { stack, owner } = await crew();
    const { threadId } = await req<SendResult>(owner.client, { type: 'send', threadId: null, to: ['bob'], body: 'one', topic: 'ports' });
    await req(owner.client, { type: 'thread-update', threadId, note: 'n' });
    const reader = await connectPeer(stack);
    await req(reader.client, { type: 'register', handle: 'eve', clientKind });
    await req(reader.client, { type: 'thread', threadId, sinceSeq: null, full: true });
    expect(stack.store.knowsAbout('eve', threadId)?.note).toBe(note);
  });

  it('is the owner\'s to set', async () => {
    const { stack } = await crew();
    const dave = await connectPeer(stack, { handle: 'dave' });
    await expect(about(dave, { note: 'x' })).rejects.toMatchObject({ message: 'only the owner changes what a group is for' });
  });
});

describe('groups and status over the wire', () => {
  it('lets only the owner set who starts threads, and tells a starting session', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await req(owner.client, { type: 'groups', action: 'create', name: 'news', members: ['alpha'] });
    const set = (who: Peer, starters: string): Promise<GroupsResult[]> => req(who.client, { type: 'groups', action: 'starters', name: 'news', starters });
    await expect(set(alpha, 'owner')).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner sets who starts threads in a group' });
    await expect(set(owner, 'nobody')).rejects.toMatchObject({ code: 'bad_request', message: 'starters must be one of: all, owner' });
    expect(await set(owner, 'owner')).toMatchObject([{ name: 'news', starters: 'owner' }]);
    expect((await req<GroupsResult[]>(alpha.client, { type: 'groups', action: 'list' }))[0]!.starters).toBe('owner');
    const hook = await connectPeer(stack);
    const started = await req<SessionResult>(hook.client, { type: 'session', event: 'session-start', client: 'claude', cliSessionId: 'c-1', host: hostRef(stack, 7), handle: 'alpha' });
    const boss = (await req<RegisterResult>(owner.client, { type: 'register', clientKind: 'cli', owner: true })).handle;
    expect(started).toEqual({ handle: 'alpha', intro: 'murmur: you are alpha, in @news (only ' + boss + ' starts threads there). Write to a group by that name.' });
    // Deleted and made again by a member, it would be open to all.
    const drop = (who: Peer): Promise<GroupsResult[]> => req(who.client, { type: 'groups', action: 'delete', name: '@news' });
    await expect(drop(alpha)).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner deletes a group in which only they start threads' });
    expect((await set(owner, 'all'))[0]).not.toHaveProperty('starters');
    await set(owner, 'owner');
    expect(await drop(owner)).toEqual([]);
  });

  it('creates, lists, adds to, removes from and deletes groups', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const created = await req<GroupsResult[]>(alice.client, { type: 'groups', action: 'create', name: '@dev' });
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ name: 'dev', members: [] });
    await expect(req(alice.client, { type: 'groups', action: 'create', name: 'dev' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'group already exists: dev',
    });
    await expect(req(alice.client, { type: 'groups', action: 'create', name: 'Bad Name!' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'invalid group name: Bad Name!',
    });
    await expect(req(alice.client, { type: 'groups', action: 'create' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'invalid group name: undefined',
    });
    const afterAdd = await req<GroupsResult[]>(alice.client, {
      type: 'groups',
      action: 'add',
      name: 'dev',
      members: ['bob', 'alice'],
    });
    expect(afterAdd).toHaveLength(1);
    expect(afterAdd[0]).toMatchObject({ name: 'dev', members: ['alice', 'bob'] });
    await expect(
      req(alice.client, { type: 'groups', action: 'add', name: 'dev', members: ['ghost'] }),
    ).rejects.toMatchObject({ code: 'unknown_handle', message: 'unknown handle: ghost' });
    await expect(
      req(alice.client, { type: 'groups', action: 'add', name: 'nodev', members: ['bob'] }),
    ).rejects.toMatchObject({
      code: 'unknown_group',
    });
    await expect(req(alice.client, { type: 'groups', action: 'add', name: 'dev' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'members required',
    });
    // Adding an existing member stays a no-op.
    const stillTwo = await req<GroupsResult[]>(alice.client, {
      type: 'groups',
      action: 'add',
      name: 'dev',
      members: ['bob'],
    });
    expect(stillTwo[0]?.members).toEqual(['alice', 'bob']);
    const afterRemove = await req<GroupsResult[]>(alice.client, {
      type: 'groups',
      action: 'remove',
      name: 'dev',
      members: ['bob'],
    });
    expect(afterRemove[0]?.members).toEqual(['alice']);
    // Removing a non-member (bob again) is a no-op; an unknown handle is not.
    const removedAgain = await req<GroupsResult[]>(alice.client, {
      type: 'groups',
      action: 'remove',
      name: 'dev',
      members: ['bob'],
    });
    expect(removedAgain[0]?.members).toEqual(['alice']);
    await expect(
      req(alice.client, { type: 'groups', action: 'remove', name: 'dev', members: ['stranger'] }),
    ).rejects.toMatchObject({ code: 'unknown_handle', message: 'unknown handle: stranger' });
    const listed = await req<GroupsResult[]>(alice.client, { type: 'groups', action: 'list' });
    expect(listed).toEqual(afterRemove);
    const afterDelete = await req<GroupsResult[]>(alice.client, { type: 'groups', action: 'delete', name: '@dev' });
    expect(afterDelete).toEqual([]);
    await expect(req(alice.client, { type: 'groups', action: 'delete', name: 'dev' })).rejects.toMatchObject({
      code: 'unknown_group',
    });
    await expect(req(alice.client, { type: 'groups', action: 'purge' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'action must be one of: create, list, add, remove, delete, rename, conversation, starters, about',
    });
    await expect(req(alice.client, { type: 'groups', action: 'list', name: 4 })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'name must be a string',
    });
    await expect(req(alice.client, { type: 'groups', action: 'list', name: 'dev', members: 'alice' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'members must be an array of strings',
    });
    expect(bob.client.closed).toBe(false);
  });

  it('reports status presence including hook busy and idle states', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    // hooky registers via a hook event, then leaves: busy wins over recency.
    const hookConn = await connectPeer(stack);
    await req(hookConn.client, { type: 'hook', event: 'prompt', handle: 'hooky', sessionHint: 'sess-9' });
    hookConn.client.close();
    const gone = await connectPeer(stack, { handle: 'gone' });
    gone.client.close();
    const watcher = await connectPeer(stack, { handle: 'watch' });
    await settle(async () => {
      const status = await statusOf(watcher.client);
      return (
        status.peers.find((p) => p.handle === 'hooky')?.presence === 'busy' &&
        status.peers.find((p) => p.handle === 'gone')?.presence !== 'online'
      );
    }, 'hooky busy and gone offline');
    let status = await statusOf(watcher.client);
    let hooky = status.peers.find((p) => p.handle === 'hooky');
    expect(hooky?.presence).toBe('busy');
    expect(hooky?.busySince).not.toBeNull();
    expect(hooky?.idleSince).toBeNull();
    const gonePeer = status.peers.find((p) => p.handle === 'gone');
    expect(gonePeer?.presence).toBe('presumed-offline');
    expect(gonePeer?.busySince).toBeNull();
    expect(status.peers.find((p) => p.handle === 'alice')?.presence).toBe('online');
    expect(status.peers.find((p) => p.handle === 'alice')?.unread).toBe(0);
    expect(alice.client.closed).toBe(false);
    // A stop event flips hooky to idle after the hook connection leaves.
    const stopConn = await connectPeer(stack);
    await req(stopConn.client, { type: 'hook', event: 'stop', handle: 'hooky' });
    stopConn.client.close();
    await settle(async () => {
      const next = await statusOf(watcher.client);
      return next.peers.find((p) => p.handle === 'hooky')?.presence === 'idle';
    }, 'hooky idle');
    status = await statusOf(watcher.client);
    hooky = status.peers.find((p) => p.handle === 'hooky');
    expect(hooky?.presence).toBe('idle');
    expect(hooky?.idleSince).not.toBeNull();
    // Validation errors on a still-live connection.
    const validator = await connectPeer(stack);
    await expect(req(validator.client, { type: 'hook', event: 'crash', handle: 'hooky' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'event must be one of: session-start, prompt, stop, session-end',
    });
    await expect(req(validator.client, { type: 'hook', event: 'stop' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'handle must be a string',
    });
    await expect(
      req(validator.client, { type: 'hook', event: 'stop', handle: 'hooky', sessionHint: 5 }),
    ).rejects.toMatchObject({
      code: 'bad_request',
      message: 'sessionHint must be a string',
    });
  });

  it('sends to a group and dedups overlapping recipients', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req<GroupsResult[]>(alice.client, { type: 'groups', action: 'create', name: 'squad' });
    await req<GroupsResult[]>(alice.client, {
      type: 'groups',
      action: 'add',
      name: 'squad',
      members: ['bob', 'alice'],
    });
    const result = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['@squad', 'bob'],
      body: 'group ping',
      mode: 'silent',
    });
    // The sender is a member but a group send never reaches its own sender.
    expect(result.deliveries.map((d) => d.recipient)).toEqual(['bob']);
    expect(pushesOf(bob)).toHaveLength(0);
  });
});

describe('broker lifecycle', () => {
  it('refuses a second broker on the same socket path', async () => {
    const stack = await buildStack();
    await expect(Broker.start({ paths: stack.paths, store: stack.store, core: stack.core })).rejects.toThrow();
  });

  it('destroys live connections on stop', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await stack.broker.stop();
    await settle(() => alice.client.closed, 'client closed after broker stop');
  });
});

// Real-time sleep for tests that must wait out wall-clock timers.
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// Replaces core.collect with one that throws a non-error, the only way the
// broker's non-murmur fallbacks (which wrap every handler and both reply
// paths) can be driven. Restored by deleting the own property, which
// un-shadows the prototype method.
function breakCollect(core: MurmurCore): void {
  (core as unknown as { collect: () => never }).collect = () => {
    throw 'collect exploded';
  };
}

function restoreCollect(core: MurmurCore): void {
  delete (core as unknown as { collect?: unknown }).collect;
}

describe('auth fault tolerance', () => {
  it('answers a first line whose type is not a string with auth_required', async () => {
    const stack = await buildStack();
    const raw = await rawConnect(stack.paths.socketPath);
    raws.push(raw);
    raw.socket.write(encodeLine({ v: 1, id: 9 }));
    const line = await raw.nextLine();
    const reply = JSON.parse(line) as { v: number; id: number; ok: boolean; error: { code: string; message: string } };
    expect(reply.ok).toBe(false);
    expect(reply.id).toBe(9);
    expect(reply.error.code).toBe('auth_required');
    await raw.closed;
  });

  it('answers auth with an internal error when the token store throws a non-error', async () => {
    const stack = await buildStack();
    configState.tokenFailure = 'token vault sealed';
    const raw = await rawConnect(stack.paths.socketPath);
    raws.push(raw);
    raw.socket.write(encodeLine({ v: 1, id: 4, type: 'auth', token: 'whatever' }));
    const line = await raw.nextLine();
    const reply = JSON.parse(line) as { ok: boolean; error: { code: string; message: string } };
    expect(reply.ok).toBe(false);
    expect(reply.error.code).toBe('internal');
    expect(reply.error.message).toBe('token vault sealed');
    await raw.closed;
  });
});

describe('non-error faults from core.collect', () => {
  it('fails the releasing reply with internal and the string text', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'ping' });
    // The wait stays pending until the reply lands; only its planting matters.
    const pending = req<WaitResult>(bob.client, {
      type: 'wait',
      threadId: ask.threadId,
      until: 'any_replied',
      timeoutMs: 20000,
    });
    pending.catch(() => {});
    await yieldTurn();
    await yieldTurn();
    breakCollect(stack.core);
    try {
      await expect(
        req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'pong' }),
      ).rejects.toMatchObject({ code: 'internal', message: 'collect exploded' });
    } finally {
      restoreCollect(stack.core);
    }
  });

  it('leaves a timed-out wait unanswered instead of crashing the broker', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'silent' });
    breakCollect(stack.core);
    let settled = false;
    const pending = req<WaitResult>(bob.client, { type: 'wait', threadId: 1, until: 'any_replied', timeoutMs: 40 });
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    try {
      await sleep(300);
      expect(settled).toBe(false);
      restoreCollect(stack.core);
      const status = await req<StatusResult>(bob.client, { type: 'status' });
      expect(status.peers.length).toBeGreaterThan(0);
    } finally {
      restoreCollect(stack.core);
    }
  });
});

describe('native push fault tolerance', () => {
  it('skips a native push whose transport row vanished mid-flight', async () => {
    let release!: (result: NativeSendResult) => void;
    const gate = new Promise<NativeSendResult>((resolve) => {
      release = resolve;
    });
    const calls: Array<{ socketPath: string; token: string; text: string }> = [];
    const stub: NativeSendFn = async (socketPath: string, token: string, text: string) => {
      calls.push({ socketPath, token, text });
      return gate;
    };
    const stack = await buildStack(stub);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const carol = await connectPeer(stack, { handle: 'carol' });
    await req(bob.client, { type: 'native-register', handle: 'bob', socketPath: '/tmp/fake-bob.sock', token: 'tb' });
    await req(carol.client, { type: 'native-register', handle: 'carol', socketPath: '/tmp/fake-carol.sock', token: 'tc' });
    const pending = req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob', 'carol'],
      body: 'vanish test',
    });
    await settle(() => calls.length === 1, 'first native push started');
    stack.store.deleteNativeTransport('carol');
    release({ ok: true, error: null });
    const result = await pending;
    expect(calls).toHaveLength(1);
    const rows = stack.store.getDeliveries(result.messageId);
    expect(rows.find((d) => d.recipient === 'bob')?.state).toBe('sent');
    expect(rows.find((d) => d.recipient === 'carol')?.state).toBe('queued');
  });
});

describe('wait condition edge', () => {
  it('never holds for an ask that has no delivery rows', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'seed thread' });
    const orphan = stack.store.appendMessage({
      threadId: ask.threadId,
      sender: 'alice',
      body: 'orphan ask',
      deliveredBody: 'orphan ask',
      truncated: false,
      refs: [],
      mode: 'push',
      isReply: false,
      inReplyTo: null,
      verdict: null,
      createdAt: Date.now(),
    });
    expect(stack.store.latestAsk(ask.threadId)?.id).toBe(orphan.id);
    expect(stack.store.getDeliveries(orphan.id)).toHaveLength(0);
    const inner = stack.broker as unknown as { conditionHolds(threadId: number, until: string): boolean };
    expect(inner.conditionHolds(ask.threadId, 'any_replied')).toBe(false);
    expect(inner.conditionHolds(ask.threadId, 'all_replied')).toBe(false);
  });
});

describe('write failures on a peer socket', () => {
  it('keeps the send alive and marks the delivery sent when the peer write throws', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectAdapter(stack, 'bob', 4007);
    const inner = stack.broker as unknown as { presence: Map<string, { socket: Socket }> };
    const bobSocket = inner.presence.get('bob')?.socket;
    expect(bobSocket).toBeDefined();
    const originalWrite = bobSocket!.write.bind(bobSocket);
    bobSocket!.write = (() => {
      throw new Error('kaboom');
    }) as Socket['write'];
    try {
      const result = await req<SendResult>(alice.client, {
        type: 'send',
        threadId: null,
        to: ['bob'],
        body: 'write explodes',
      });
      const row = stack.store.getDeliveries(result.messageId).find((d) => d.recipient === 'bob');
      expect(row?.state).toBe('sent');
    } finally {
      bobSocket!.write = originalWrite as Socket['write'];
    }
    expect(pushesOf(bob)).toHaveLength(0);
  });
});

describe('startup window guard', () => {
  it('destroys a connection that arrives before the broker instance exists', async () => {
    let observed = false;
    const homes: string[] = [];
    try {
      for (let attempt = 0; attempt < 40 && !observed; attempt += 1) {
        const home = mkdtempSync(join(tmpdir(), 'murmur-startup-'));
        homes.push(home);
        const paths = getPaths(home);
        ensureHome(paths);
        const store = Store.open(paths.dbPath);
        const core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} });
        const starting = Broker.start({ paths, store, core });
        await settle(() => existsSync(paths.socketPath), 'startup socket');
        let sawData = '';
        const probe = createConnection(paths.socketPath);
        probe.setEncoding('utf8');
        probe.on('data', (chunk: string) => {
          sawData += chunk;
        });
        const gone = new Promise<void>((resolve) => {
          probe.once('close', () => resolve());
          probe.once('error', () => resolve());
        });
        const broker = await starting;
        let closedEarly = false;
        for (let turn = 0; turn < 5 && !closedEarly; turn += 1) {
          closedEarly = await Promise.race([gone.then(() => true), sleep(2).then(() => false)]);
        }
        probe.destroy();
        if (closedEarly && sawData.length === 0) {
          observed = true;
        }
        await broker.stop();
        store.close();
      }
    } finally {
      for (const home of homes) {
        rmSync(home, { recursive: true, force: true });
      }
    }
    expect(observed).toBe(true);
  });
});

// The remaining guards run on races between shutdown and in-flight work that
// a single-threaded test process cannot schedule; each test replays the exact
// state such a race would leave behind and checks the guard holds it.
describe('shutdown and straggler guards', () => {
  it('checkWaiters stops scanning once the broker has stopped', async () => {
    const stack = await buildStack();
    await stack.broker.stop();
    const inner = stack.broker as unknown as {
      waiters: Map<number, Set<Record<string, unknown>>>;
      checkWaiters(threadId: number): void;
    };
    const writes: string[] = [];
    const fakeConn = {
      socket: { destroyed: true, write: (line: string) => writes.push(line) },
      waiters: new Set<unknown>(),
    };
    const fakeWaiter = { conn: fakeConn, id: 13, threadId: 2, until: 'all_replied', timer: undefined, held: new Set<number>() };
    const planted = new Set([fakeWaiter]);
    inner.waiters.set(2, planted);
    inner.checkWaiters(2);
    expect(writes).toEqual([]);
    expect(planted.has(fakeWaiter)).toBe(true);
  });

  it('resolveTimedOut stays silent once the broker has stopped', async () => {
    const stack = await buildStack();
    await stack.broker.stop();
    const inner = stack.broker as unknown as {
      waiters: Map<number, Set<Record<string, unknown>>>;
      resolveTimedOut(waiter: Record<string, unknown>): void;
    };
    const writes: string[] = [];
    const fakeConn = {
      socket: { destroyed: true, write: (line: string) => writes.push(line) },
      waiters: new Set<unknown>(),
    };
    const fakeWaiter = { conn: fakeConn, id: 12, threadId: 1, until: 'any_replied', timer: undefined };
    fakeConn.waiters.add(fakeWaiter);
    const planted = new Set([fakeWaiter]);
    inner.waiters.set(1, planted);
    inner.resolveTimedOut(fakeWaiter);
    expect(writes).toEqual([]);
    expect(planted.has(fakeWaiter)).toBe(false);
    expect(inner.waiters.has(1)).toBe(false);
  });

  it('enqueueNotification after stop keeps the queue empty', async () => {
    const stack = await buildStack();
    await stack.broker.stop();
    const inner = stack.broker as unknown as {
      notifyQueue: Map<string, unknown>;
      enqueueNotification(recipient: string, payload: unknown): void;
    };
    inner.enqueueNotification('alice', { kind: 'peer_offline', threadId: 1, fromHandle: 'bob', detail: 'straggler' });
    expect(inner.notifyQueue.size).toBe(0);
  });

  it('flushNotifications ignores an unknown recipient', async () => {
    const stack = await buildStack();
    const inner = stack.broker as unknown as {
      notifyQueue: Map<string, unknown>;
      flushNotifications(recipient: string): void;
    };
    expect(() => inner.flushNotifications('ghost')).not.toThrow();
    expect(inner.notifyQueue.size).toBe(0);
  });

  it('flushNotifications drops an entry that holds no payloads', async () => {
    const stack = await buildStack();
    const inner = stack.broker as unknown as {
      notifyQueue: Map<string, { payloads: unknown[]; timer: NodeJS.Timeout }>;
      flushNotifications(recipient: string): void;
    };
    inner.notifyQueue.set('bob', { payloads: [], timer: setTimeout(() => {}, 60_000) });
    inner.flushNotifications('bob');
    expect(inner.notifyQueue.size).toBe(0);
  });
});

// v0.2: session identity, adapters, transports and delivery proof.

async function announce(
  stack: Stack,
  peer: Peer,
  pid: number,
  extra: Record<string, unknown> = {},
): Promise<SessionResult> {
  return req<SessionResult>(peer.client, {
    type: 'session',
    event: 'session-start',
    client: 'claude',
    cliSessionId: 'cli-' + String(pid),
    host: hostRef(stack, pid),
    ...extra,
  });
}

function senderOf(stack: Stack, threadId: number): string[] {
  return stack.store.threadMessages(threadId, null).map((m) => m.sender);
}

function addOwner(stack: Stack, handle = 'boss'): void {
  stack.store.upsertPeer(handle, null, null, true, Date.now());
}

describe('register modes', () => {
  it('owner binds the owner handle and errors when no owner exists', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack);
    await expect(req(conn.client, { type: 'register', clientKind: 'cli', owner: true })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'no owner peer; run murmur init',
    });
    addOwner(stack);
    await expect(req<RegisterResult>(conn.client, { type: 'register', clientKind: 'cli', owner: true })).resolves.toEqual({
      handle: 'boss',
      owner: true,
    });
    // The cli connection speaks as the owner without taking presence.
    const sent = await req<SendResult>(conn.client, { type: 'send', threadId: null, to: ['boss'], body: 'note' });
    expect(senderOf(stack, sent.threadId)).toEqual(['boss']);
    const other = await connectPeer(stack, { handle: 'watch' });
    expect((await statusOf(other.client)).peers.find((p) => p.handle === 'boss')?.presence).not.toBe('online');
  });

  it('applies display and role after resolving, each on its own', async () => {
    const stack = await buildStack();
    addOwner(stack);
    const conn = await connectPeer(stack);
    await req(conn.client, { type: 'register', clientKind: 'cli', owner: true, display: 'The Boss' });
    expect(stack.store.getPeer('boss')).toMatchObject({ display: 'The Boss', role: null, isOwner: true });
    await req(conn.client, { type: 'register', clientKind: 'cli', owner: true, role: 'lead' });
    expect(stack.store.getPeer('boss')).toMatchObject({ display: 'The Boss', role: 'lead', isOwner: true });
    // A handle that has no row yet gets one with the display and role.
    await req(conn.client, { type: 'register', clientKind: 'mcp', handle: 'fresh', display: 'Fresh', role: 'qa' });
    expect(stack.store.getPeer('fresh')).toMatchObject({ display: 'Fresh', role: 'qa', isOwner: false });
  });

  it('binds a host that already announced its session and renames it on request', async () => {
    const stack = await buildStack();
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5001, { handle: 'sess-a' });
    const mcp = await connectPeer(stack);
    const same = await req<RegisterResult>(mcp.client, {
      type: 'register',
      clientKind: 'mcp',
      host: { hostPid: 5001, hostStart: HOST_START },
      client: 'claude',
      display: 'Sess A',
    });
    expect(same).toEqual({ handle: 'sess-a', owner: false });
    expect(stack.store.getPeer('sess-a')?.display).toBe('Sess A');
    const status = await statusOf(hook.client);
    expect(status.peers.find((p) => p.handle === 'sess-a')?.presence).toBe('idle');
    const renamed = await req<RegisterResult>(mcp.client, {
      type: 'register',
      clientKind: 'mcp',
      host: { hostPid: 5001, hostStart: HOST_START },
      handle: 'renamed-a',
    });
    expect(renamed.handle).toBe('renamed-a');
    expect(stack.store.getPeer('sess-a')).toBeNull();
    expect(stack.store.getPeer('renamed-a')).not.toBeNull();
    await expect(
      req(mcp.client, { type: 'register', clientKind: 'mcp', host: { hostPid: 5001, hostStart: HOST_START }, handle: 'Bad Handle' }),
    ).rejects.toMatchObject({ code: 'bad_request', message: 'invalid handle: Bad Handle' });
  });

  it('keeps a host pending until its session event arrives, then binds the waiting connection', async () => {
    const stack = await buildStack();
    const mcp = await connectPeer(stack);
    const host = hostRef(stack, 5002);
    await expect(
      req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', host, client: 'claude' }),
    ).resolves.toEqual({ handle: '', owner: false });
    // A second pending connection on a different host stays pending.
    const other = await connectPeer(stack);
    await req(other.client, { type: 'register', clientKind: 'mcp', host: { hostPid: 5002, hostStart: 'a later start' }, client: 'claude' });
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5002, { handle: 'late-bound' });
    const sent = await req<SendResult>(mcp.client, { type: 'send', threadId: null, to: ['late-bound'], body: 'hello' });
    expect(senderOf(stack, sent.threadId)).toEqual(['late-bound']);
    // The bound mcp connection is live: it holds the presence slot.
    const status = await statusOf(hook.client);
    expect(status.peers.find((p) => p.handle === 'late-bound')?.presence).toBe('idle');
    // The other host still has no identity; first use creates it.
    const created = await req<SendResult>(other.client, { type: 'send', threadId: null, to: ['late-bound'], body: 'hi' });
    expect(senderOf(stack, created.threadId)).toEqual(['claude']);
  });

  it('creates the session on first identity use when no hook ever announced the host', async () => {
    const stack = await buildStack();
    const mcp = await connectPeer(stack);
    await req(mcp.client, {
      type: 'register',
      clientKind: 'mcp',
      host: hostRef(stack, 5003),
      client: 'codex',
      cwd: '/work/My Proj',
    });
    const bare = await connectPeer(stack);
    await req(bare.client, { type: 'register', clientKind: 'adapter', host: hostRef(stack, 5004) });
    const sent = await req<SendResult>(mcp.client, { type: 'send', threadId: null, to: ['codex-my-proj'], body: 'self' });
    expect(senderOf(stack, sent.threadId)).toEqual(['codex-my-proj']);
    expect(stack.store.sessionsForHandle('codex-my-proj')[0]).toMatchObject({ client: 'codex', cwd: '/work/My Proj' });
    const sentBare = await req<SendResult>(bare.client, { type: 'send', threadId: null, to: ['other'], body: 'bare' });
    expect(senderOf(stack, sentBare.threadId)).toEqual(['other']);
    // Once resolved the connection keeps its handle.
    const again = await req<SendResult>(mcp.client, { type: 'send', threadId: null, to: ['other'], body: 'again' });
    expect(senderOf(stack, again.threadId)).toEqual(['codex-my-proj']);
  });

  it('resolves ancestors to the nearest live session, else the owner', async () => {
    const stack = await buildStack();
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5010, { handle: 'anc-a' });
    const cli = await connectPeer(stack);
    await expect(
      req<RegisterResult>(cli.client, { type: 'register', clientKind: 'cli', ancestors: [1, 5010, 77] }),
    ).resolves.toEqual({ handle: 'anc-a', owner: false });
    // No owner and no matching session: nothing to speak as.
    await expect(req(cli.client, { type: 'register', clientKind: 'cli', ancestors: [99999] })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'no owner peer; run murmur init',
    });
    addOwner(stack);
    await expect(req<RegisterResult>(cli.client, { type: 'register', clientKind: 'cli', ancestors: [99999] })).resolves.toEqual({
      handle: 'boss',
      owner: true,
    });
    // A session whose host is gone from the process table does not match.
    stack.proc.delete(5010);
    await expect(req<RegisterResult>(cli.client, { type: 'register', clientKind: 'cli', ancestors: [5010] })).resolves.toEqual({
      handle: 'boss',
      owner: true,
    });
    // An explicit handle beats ancestors.
    await expect(
      req<RegisterResult>(cli.client, { type: 'register', clientKind: 'cli', ancestors: [5010], handle: 'explicit-x' }),
    ).resolves.toEqual({ handle: 'explicit-x', owner: false });
  });

  it('registers an explicit handle, and refuses a register that names nothing', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack);
    await expect(req<RegisterResult>(conn.client, { type: 'register', clientKind: 'adapter', handle: 'adp' })).resolves.toEqual({
      handle: 'adp',
      owner: false,
    });
    const watcher = await connectPeer(stack, { handle: 'watch' });
    // adapter connections are long lived, so they hold presence.
    expect((await statusOf(watcher.client)).peers.find((p) => p.handle === 'adp')?.presence).toBe('online');
    await expect(req(conn.client, { type: 'register', clientKind: 'mcp' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'register needs a handle, a host, ancestors or owner',
    });
  });

  it('validates the v0.2 register fields', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack);
    const bad = (extra: Record<string, unknown>, message: string): Promise<void> =>
      expect(req(conn.client, { type: 'register', clientKind: 'mcp', handle: 'x', ...extra })).rejects.toMatchObject({
        code: 'bad_request',
        message,
      });
    await bad({ host: 5 }, 'host must be an object');
    await bad({ host: null }, 'host must be an object');
    await bad({ host: { hostPid: 'x', hostStart: 's' } }, 'hostPid must be a number');
    await bad({ host: { hostPid: 1, hostStart: 2 } }, 'hostStart must be a string');
    await bad({ client: 'nope' }, 'client must be one of: claude, codex, gemini, zcode, opencode, hummin, other');
    await bad({ owner: 'yes' }, 'owner must be a boolean');
    await bad({ cwd: 4 }, 'cwd must be a string');
    await bad({ ancestors: 'a' }, 'ancestors must be an array of numbers');
    await bad({ ancestors: ['a'] }, 'ancestors must be an array of numbers');
  });
});

describe('session handler', () => {
  it('walks every event and keeps native transports in step', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack);
    const host = hostRef(stack, 5020);
    const native = { socketPath: '/tmp/s-native.sock', token: 'nt' };
    const base = { type: 'session', client: 'gemini', cliSessionId: 'g-1', host };
    const start = await req<SessionResult>(conn.client, {
      ...base,
      event: 'session-start',
      native,
      transcriptPath: '/tmp/none.jsonl',
      cwd: '/home/dev/api',
    });
    expect(start).toEqual({ handle: 'gemini-api' });
    expect(stack.store.getNativeTransport('gemini-api')).toMatchObject(native);
    const state = (): string | undefined => stack.store.sessionsForHandle('gemini-api')[0]?.state;
    expect(state()).toBe('idle');
    await req(conn.client, { ...base, event: 'prompt' });
    expect(state()).toBe('busy');
    await req(conn.client, { ...base, event: 'stop' });
    expect(state()).toBe('idle');
    // cliSessionId null is allowed: the host finds the session.
    await expect(req(conn.client, { ...base, cliSessionId: null, event: 'prompt' })).resolves.toEqual({ handle: 'gemini-api' });
    await expect(req(conn.client, { ...base, event: 'session-end' })).resolves.toEqual({ handle: 'gemini-api' });
    expect(state()).toBe('ended');
    expect(stack.store.getNativeTransport('gemini-api')).toBeNull();
  });

  it('tells nobody a session left when the window that closes is not the one it runs in', async () => {
    const stack = await buildStack();
    stack.store.upsertPeer('boss', null, null, true, Date.now());
    const hook = await connectPeer(stack);
    const at = (pid: number, event: string, extra: Record<string, unknown> = {}): Promise<SessionResult> =>
      announce(stack, hook, pid, { event, cliSessionId: 'two-windows', ...extra });
    const { handle } = await at(5030, 'session-start');
    await at(5031, 'stop', { ask: 'Ship it?' });
    const left = vi.spyOn(stack.broker as unknown as { notifyPeerOffline: (handle: string) => void }, 'notifyPeerOffline');
    const session = () => stack.store.sessionsForHandle(handle)[0]!;
    await expect(at(5030, 'session-end')).resolves.toEqual({ handle });
    expect([session().state, session().hostPid, stack.store.openQuestions(session().id).length, left.mock.calls.length]).toEqual(['idle', 5031, 1, 0]);
    await at(5031, 'session-end');
    expect([session().state, stack.store.openQuestions(session().id).length, left.mock.calls]).toEqual(['ended', 0, [[handle]]]);
  });

  it('validates session fields', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack);
    const host = hostRef(stack, 5021);
    const ok = { type: 'session', event: 'prompt', client: 'claude', cliSessionId: 's', host };
    const bad = (extra: Record<string, unknown>, message: string): Promise<void> =>
      expect(req(conn.client, { ...ok, ...extra })).rejects.toMatchObject({ code: 'bad_request', message });
    await bad({ event: 'nap' }, 'event must be one of: session-start, prompt, stop, session-end, stop-failure, ask, answered');
    await bad({ client: 'nope' }, 'client must be one of: claude, codex, gemini, zcode, opencode, hummin, other');
    await bad({ cliSessionId: 4 }, 'cliSessionId must be a string');
    await bad({ cliSessionId: undefined }, 'cliSessionId must be a string');
    await bad({ host: 'h' }, 'host must be an object');
    await bad({ transcriptPath: 4 }, 'transcriptPath must be a string');
    await bad({ cwd: 4 }, 'cwd must be a string');
    await bad({ stopped: 4 }, 'stopped must be a string');
    await bad({ handle: 4 }, 'handle must be a string');
    await bad({ listen: 'yes' }, 'listen must be a boolean');
    await bad({ native: 'x' }, 'native must be an object');
    await bad({ native: null }, 'native must be an object');
    await bad({ native: { socketPath: 1, token: 't' } }, 'socketPath must be a string');
    await bad({ native: { socketPath: 's' } }, 'token must be a string');
  });

  it('pushes queued messages oldest first when a session starts listening', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const carol = await connectPeer(stack, { handle: 'carol' });
    const bobSetup = await connectPeer(stack, { handle: 'bob' });
    bobSetup.client.close();
    await settle(() => bobSetup.client.closed, 'bob gone');
    const m1 = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'first' });
    const m2 = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'second' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'quiet', mode: 'silent' });
    expect(stack.store.getDeliveries(m1.messageId).find((d) => d.recipient === 'bob')?.state).toBe('queued');
    const bob = await connectAdapter(stack, 'bob', 5030);
    expect(pushesOf(bob).map((p) => p.payload.message.id)).toEqual([m1.messageId, m2.messageId]);
    expect(pushesOf(bob)[0]?.payload.text).toBe(renderDelivery(pushesOf(bob)[0]!.payload.message, 'first', ['bob', 'carol'], false));
    const states = (id: number): string | undefined => stack.store.getDeliveries(id).find((d) => d.recipient === 'bob')?.state;
    expect(states(m1.messageId)).toBe('sent');
    expect(states(m2.messageId)).toBe('sent');
    // carol's copy of the first message is untouched, silent mail is never pushed.
    expect(stack.store.getDeliveries(m1.messageId).find((d) => d.recipient === 'carol')?.state).toBe('queued');
    expect(pushesOf(bob)).toHaveLength(2);
    expect(carol.events).toHaveLength(0);
  });

  it('pushes queued messages on a listening prompt but not on a plain stop', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const first = await connectPeer(stack);
    await announce(stack, first, 5031, { handle: 'bob' });
    const quiet = await connectPeer(stack);
    const queued = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'waiting' });
    // Not listening anywhere: still queued after a stop event.
    await req(quiet.client, {
      type: 'session',
      event: 'stop',
      client: 'claude',
      cliSessionId: 'cli-5031',
      host: hostRef(stack, 5031),
    });
    const stateOf = (): string | undefined => stack.store.getDeliveries(queued.messageId)[0]?.state;
    expect(stateOf()).toBe('queued');
    const listener = await connectPeer(stack);
    await req(listener.client, {
      type: 'session',
      event: 'prompt',
      client: 'claude',
      cliSessionId: 'cli-5031',
      host: hostRef(stack, 5031),
      listen: true,
    });
    expect(pushesOf(listener).map((p) => p.payload.message.id)).toEqual([queued.messageId]);
    expect(stateOf()).toBe('sent');
  });

  it('a session start with a native transport pushes the queued mail through it', async () => {
    const fake = fakeNative();
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bobSetup = await connectPeer(stack, { handle: 'bob' });
    bobSetup.client.close();
    await settle(() => bobSetup.client.closed, 'bob gone');
    const queued = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'for native' });
    expect(fake.calls).toHaveLength(0);
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5032, { handle: 'bob', native: { socketPath: '/tmp/bob-n.sock', token: 'bn' } });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ socketPath: '/tmp/bob-n.sock', token: 'bn' });
    expect(fake.calls[0]?.text).toContain(deliveryTag(queued.messageId));
    expect(stack.store.getDeliveries(queued.messageId)[0]?.state).toBe('sent');
  });

  it('tells the senders a session went offline when it ends with unconsumed messages', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5040);
    const bob = await connectAdapter(stack, 'bob', 5041);
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'unread' });
    expect(pushesOf(bob)).toHaveLength(1);
    const end = await req<SessionResult>(bob.client, {
      type: 'session',
      event: 'session-end',
      client: 'claude',
      cliSessionId: 'cli-bob',
      host: hostRef(stack, 5041),
      listen: true,
    });
    expect(end).toEqual({ handle: 'bob' });
    await advanceUntil(() => notificationsOf(alice).length > 0, 'peer_offline for alice');
    expect(notificationsOf(alice).flatMap((ev) => ev.payload)).toEqual([
      {
        kind: 'peer_offline',
        threadId: sent.threadId,
        fromHandle: 'bob',
        detail: 'peer bob went offline with undelivered messages in thread ' + String(sent.threadId),
      },
    ]);
  });
});

describe('an adapter connection that closes', () => {
  // A hummin on the laptop: the broker cannot see its process, so only the connection tells it went away.
  const laptop = (pid: number): Record<string, unknown> => ({
    hostPid: pid,
    hostStart: HOST_START,
    machine: '0a000000-0000-4000-8000-000000000009',
    machineName: 'laptop',
  });
  const start = (cli: string, pid: number): Record<string, unknown> => ({
    type: 'session',
    event: 'session-start',
    client: 'hummin',
    cliSessionId: cli,
    host: laptop(pid),
    cwd: '/home/r',
    listen: true,
  });

  it('ends its session, so the next session takes the name instead of a -2', async () => {
    const stack = await buildStack();
    const old = await connectPeer(stack);
    expect((await req<SessionResult>(old.client, start('s-old', 7001))).handle).toBe('hummin-r');
    old.client.close();
    await settle(() => stack.store.sessionByCliId('hummin', 's-old')?.state === 'ended', 'old session ended');
    const fresh = await connectPeer(stack);
    expect((await req<SessionResult>(fresh.client, start('s-new', 7002))).handle).toBe('hummin-r');
  });

  it('keeps the session while another connection of its process is still open, and a reconnect revives it', async () => {
    const stack = await buildStack();
    const a = await connectPeer(stack);
    const b = await connectPeer(stack);
    await req<SessionResult>(a.client, start('s-keep', 7003));
    await req<SessionResult>(b.client, start('s-keep', 7003));
    a.client.close();
    await settle(() => a.client.closed, 'a closed');
    expect(stack.store.sessionByCliId('hummin', 's-keep')?.state).not.toBe('ended');
    b.client.close();
    await settle(() => stack.store.sessionByCliId('hummin', 's-keep')?.state === 'ended', 'ended once both closed');
    const back = await connectPeer(stack);
    expect((await req<SessionResult>(back.client, start('s-keep', 7003))).handle).toBe('hummin-r');
    expect(stack.store.sessionByCliId('hummin', 's-keep')?.state).toBe('idle');
  });

  it("leaves a session alone when only an MCP server's listening connection closes: it reconnects by registering", async () => {
    const stack = await buildStack();
    const hook = await connectPeer(stack);
    await req<SessionResult>(hook.client, { type: 'session', event: 'prompt', client: 'claude', cliSessionId: 'c-remote', host: laptop(7004), cwd: '/home/r' });
    const mcp = await connectPeer(stack);
    await req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', host: laptop(7004), listen: true });
    mcp.client.close();
    await settle(() => mcp.client.closed, 'mcp closed');
    await settle(() => !stack.broker['presence'].has('claude-r'), 'presence dropped');
    expect(stack.store.sessionByCliId('claude', 'c-remote')?.state).not.toBe('ended');
  });

  it('keeps the broker up when ending the session fails', async () => {
    const stack = await buildStack();
    const a = await connectPeer(stack);
    await req<SessionResult>(a.client, start('s-fail', 7005));
    const real = stack.core.sessionEvent.bind(stack.core);
    vi.spyOn(stack.core, 'sessionEvent').mockImplementation((arg) => {
      if (arg.event === 'session-end') {
        throw new Error('disk full');
      }
      return real(arg);
    });
    a.client.close();
    await settle(() => a.client.closed, 'a closed');
    const b = await connectPeer(stack);
    expect((await req<SessionResult>(b.client, start('s-after', 7006))).handle).toBe('hummin-r-2');
  });
});

describe('delivered acks', () => {
  it('ends a reply acknowledged when the adapter confirms it, and keeps an ask delivered', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5060);
    const bob = await connectAdapter(stack, 'bob', 5061);
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'q' });
    await req(bob.client, { type: 'delivered', ids: [ask.messageId] });
    const reply = await req<{ messageId: number }>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'a' });
    await req(alice.client, { type: 'delivered', ids: [reply.messageId] });
    const stateOf = (id: number, who: string): string | undefined => stack.store.getDeliveries(id).find((d) => d.recipient === who)?.state;
    expect(stateOf(reply.messageId, 'alice')).toBe('acknowledged');
    expect(stateOf(ask.messageId, 'bob')).toBe('replied');
    expect(stack.store.deliveryStatesForRecipient('alice', ['queued', 'sent', 'delivered'])).toBe(0);
  });

  it('moves queued and sent deliveries to delivered and ignores everything else', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5050);
    const bob = await connectAdapter(stack, 'bob', 5051);
    const sentMsg = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'pushed' });
    const queuedMsg = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob'],
      body: 'queued',
      mode: 'silent',
    });
    const notBob = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'mine' });
    const result = await req<{ delivered: number[] }>(bob.client, {
      type: 'delivered',
      ids: [sentMsg.messageId, queuedMsg.messageId, sentMsg.messageId, notBob.messageId, 987654],
    });
    expect(result.delivered).toEqual([sentMsg.messageId, queuedMsg.messageId]);
    const stateOf = (id: number): string | undefined => stack.store.getDeliveries(id).find((d) => d.recipient === 'bob')?.state;
    expect(stateOf(sentMsg.messageId)).toBe('delivered');
    expect(stateOf(queuedMsg.messageId)).toBe('delivered');
    // Only the delivery that had been waiting tells the sender.
    await advanceUntil(() => notificationsOf(alice).length > 0, 'queued_delivered for alice');
    const payloads = notificationsOf(alice).flatMap((ev) => ev.payload);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ kind: 'queued_delivered', fromHandle: 'bob', threadId: queuedMsg.threadId });
    await expect(req(bob.client, { type: 'delivered', ids: 'x' })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'ids must be an array of numbers',
    });
    const anon = await connectPeer(stack);
    await expect(req(anon.client, { type: 'delivered', ids: [] })).rejects.toMatchObject({
      code: 'bad_request',
      message: 'no handle is registered on this connection',
    });
  });
});

describe('push routing', () => {
  it('native ok marks sent, then transcript proof marks delivered', async () => {
    const dir = mkdtempSync(join('/tmp', 'mm-'));
    const transcript = join(dir, 'bob.jsonl');
    writeFileSync(transcript, 'earlier line\n');
    try {
      const fake = fakeNative();
      const stack = await buildStack(fake.fn, { proofPollMs: 20 });
      const alice = await connectPeer(stack, { handle: 'alice' });
      const hook = await connectPeer(stack);
      await announce(stack, hook, 5060, {
        handle: 'bob',
        transcriptPath: transcript,
        native: { socketPath: '/tmp/bob-p.sock', token: 'bp' },
      });
      const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'prove me' });
      expect(fake.calls).toHaveLength(1);
      expect(sent.deliveries[0]?.state).toBe('sent');
      await sleep(80);
      expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('sent');
      // The session writes the message into its transcript: delivery proven.
      appendFileSync(transcript, (fake.calls[0]?.text ?? '') + '\n');
      await settle(() => stack.store.getDeliveries(sent.messageId)[0]?.state === 'delivered', 'proof delivered');
      expect(stack.store.getDeliveries(sent.messageId)[0]?.deliveredAt).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a transcript written during the push is still found (offset taken before the push)', async () => {
    const dir = mkdtempSync(join('/tmp', 'mm-'));
    const transcript = join(dir, 'bob.jsonl');
    writeFileSync(transcript, 'earlier line\n');
    try {
      const stack = await buildStack(
        async (_socketPath, _token, text) => {
          appendFileSync(transcript, text + '\n');
          return { ok: true, error: null };
        },
        { proofPollMs: 20 },
      );
      const alice = await connectPeer(stack, { handle: 'alice' });
      const hook = await connectPeer(stack);
      await announce(stack, hook, 5061, {
        handle: 'bob',
        transcriptPath: transcript,
        native: { socketPath: '/tmp/bob-q.sock', token: 'bq' },
      });
      const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'fast session' });
      await settle(() => stack.store.getDeliveries(sent.messageId)[0]?.state === 'delivered', 'proof delivered');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a session event rechecks the transcript past the polling window', async () => {
    const dir = mkdtempSync(join('/tmp', 'mm-'));
    const transcript = join(dir, 'bob.jsonl');
    writeFileSync(transcript, '');
    try {
      const fake = fakeNative();
      // The poll interval is longer than the test: only recheck can find it.
      const stack = await buildStack(fake.fn, { proofPollMs: 3_600_000 });
      const alice = await connectPeer(stack, { handle: 'alice' });
      const hook = await connectPeer(stack);
      await announce(stack, hook, 5062, {
        handle: 'bob',
        transcriptPath: transcript,
        native: { socketPath: '/tmp/bob-r.sock', token: 'br' },
      });
      const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'later' });
      appendFileSync(transcript, (fake.calls[0]?.text ?? '') + '\n');
      expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('sent');
      await req(hook.client, {
        type: 'session',
        event: 'prompt',
        client: 'claude',
        cliSessionId: 'cli-5062',
        host: hostRef(stack, 5062),
      });
      expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('delivered');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wake accepts: marks sent for the live session, with proof when it has a transcript', async () => {
    const dir = mkdtempSync(join('/tmp', 'mm-'));
    const transcript = join(dir, 'cx.jsonl');
    writeFileSync(transcript, '');
    try {
      const wake = vi.fn(async () => true);
      const fake = fakeNative();
      const stack = await buildStack(fake.fn, { wake, proofPollMs: 20 });
      const alice = await connectPeer(stack, { handle: 'alice' });
      const hook = await connectPeer(stack);
      await announce(stack, hook, 5070, { handle: 'cx', client: 'codex', transcriptPath: transcript });
      const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['cx'], body: 'wake up' });
      expect(wake).toHaveBeenCalledTimes(1);
      const [session, text] = wake.mock.calls[0] as unknown as [{ handle: string; client: string }, string];
      expect(session).toMatchObject({ handle: 'cx', client: 'codex' });
      expect(text).toContain(deliveryTag(sent.messageId));
      expect(fake.calls).toHaveLength(0);
      expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('sent');
      appendFileSync(transcript, text);
      await settle(() => stack.store.getDeliveries(sent.messageId)[0]?.state === 'delivered', 'wake proof delivered');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wake returning false or rejecting leaves the delivery queued', async () => {
    let answer: 'false' | 'reject' = 'false';
    const wake = vi.fn(async () => {
      if (answer === 'reject') {
        throw new Error('codex is gone');
      }
      return false;
    });
    const stack = await buildStack(undefined, { wake });
    const alice = await connectPeer(stack, { handle: 'alice' });
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5071, { handle: 'cx2', client: 'codex' });
    const first = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['cx2'], body: 'no' });
    answer = 'reject';
    const second = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['cx2'], body: 'nope' });
    expect(wake).toHaveBeenCalledTimes(2);
    expect(first.deliveries[0]?.state).toBe('queued');
    expect(second.deliveries[0]?.state).toBe('queued');
  });

  it('does not wake an ended session or a peer without a session, and native beats wake', async () => {
    const wake = vi.fn(async () => true);
    const fake = fakeNative();
    const stack = await buildStack(fake.fn, { wake });
    const alice = await connectPeer(stack, { handle: 'alice' });
    await connectPeer(stack, { handle: 'plain' });
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5072, { handle: 'gone-cx', client: 'codex' });
    await req(hook.client, {
      type: 'session',
      event: 'session-end',
      client: 'codex',
      cliSessionId: 'cli-5072',
      host: hostRef(stack, 5072),
    });
    const both = await connectPeer(stack);
    await announce(stack, both, 5073, { handle: 'both', client: 'codex', native: { socketPath: '/tmp/both.sock', token: 'bt' } });
    const sent = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['plain', 'gone-cx', 'both'],
      body: 'who wakes',
    });
    expect(wake).not.toHaveBeenCalled();
    expect(fake.calls).toHaveLength(1);
    const states = Object.fromEntries(sent.deliveries.map((d) => [d.recipient, d.state]));
    expect(states).toEqual({ plain: 'queued', 'gone-cx': 'queued', both: 'sent' });
  });

  it('a native failure or throw on a live session does not fall through to wake', async () => {
    const wake = vi.fn(async () => true);
    const fake = fakeNative();
    fake.mode = 'fail';
    const stack = await buildStack(fake.fn, { wake });
    const alice = await connectPeer(stack, { handle: 'alice' });
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5074, { handle: 'nat', client: 'codex', native: { socketPath: '/tmp/nat.sock', token: 'nt' } });
    const failed = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['nat'], body: 'x' });
    fake.mode = 'throw';
    const threw = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['nat'], body: 'y' });
    expect(failed.deliveries[0]?.state).toBe('queued');
    expect(threw.deliveries[0]?.state).toBe('queued');
    expect(wake).not.toHaveBeenCalled();
  });

  it('keeps a native push queued when the broker stops while it is in flight', async () => {
    let release!: (result: NativeSendResult) => void;
    const gate = new Promise<NativeSendResult>((resolve) => {
      release = resolve;
    });
    const stack = await buildStack(() => gate);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(bob.client, { type: 'native-register', handle: 'bob', socketPath: '/tmp/bob-s.sock', token: 't' });
    const pending = req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'in flight' });
    pending.catch(() => {});
    await settle(() => stack.store.listPeers().length > 0 && stack.store.pendingPushFor('bob', 5).length > 0, 'message stored');
    const stopping = stack.broker.stop();
    release({ ok: true, error: null });
    await stopping;
    await expect(pending).rejects.toMatchObject({ code: 'broker_closed' });
    const messageId = stack.store.pendingPushFor('bob', 5)[0]?.message.id as number;
    expect(stack.store.getDeliveries(messageId)[0]?.state).toBe('queued');
    // A proof that arrives after stop is ignored.
    const inner = stack.broker as unknown as { onProof(messageId: number, recipient: string): void };
    inner.onProof(messageId, 'bob');
    expect(stack.store.getDeliveries(messageId)[0]?.state).toBe('queued');
  });

  it('leaves a delivery to its in-flight push instead of letting the recipient pull it', async () => {
    let release!: (result: NativeSendResult) => void;
    const gate = new Promise<NativeSendResult>((resolve) => {
      release = resolve;
    });
    let started = false;
    const stack = await buildStack(() => {
      started = true;
      return gate;
    });
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(bob.client, { type: 'native-register', handle: 'bob', socketPath: '/tmp/bob-d.sock', token: 't' });
    const pending = req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'raced' });
    await settle(() => started, 'native push started');
    const fetched = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 5 });
    expect(fetched.messages).toEqual([]);
    // A read still lands during the flight and the finishing push must not downgrade it.
    await req<ReadResult>(bob.client, { type: 'read', ids: [1] });
    release({ ok: true, error: null });
    const sent = await pending;
    expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('delivered');
  });

  it('pushes a reply only to the asker as an event', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5080);
    const bob = await connectAdapter(stack, 'bob', 5081);
    const carol = await connectAdapter(stack, 'carol', 5082);
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'vote' });
    const reply = await req<ReplyResult>(bob.client, {
      type: 'reply',
      messageId: ask.messageId,
      body: 'ship it',
      verdict: 'agree',
      references: ['spec.md'],
    });
    const carolReply = pushesOf(carol).find((p) => p.payload.message.id === reply.messageId);
    const aliceReply = pushesOf(alice).find((p) => p.payload.message.id === reply.messageId);
    const recipients = stack.store.getDeliveries(reply.messageId).map((d) => d.recipient);
    expect(recipients).toEqual(['alice']);
    expect(carolReply).toBeUndefined();
    expect(aliceReply?.payload.text).toMatch(new RegExp(' re m' + String(ask.messageId) + ' AGREE to alice\\]'));
    expect(aliceReply?.payload.text).toContain('refs: spec.md');
    expect(pushesOf(bob).some((p) => p.payload.message.id === reply.messageId)).toBe(false);
    const rows = stack.store.getDeliveries(reply.messageId);
    expect(rows.map((d) => [d.recipient, d.state])).toEqual([['alice', 'sent']]);
  });

  it('a limit 0 pull with cards hands over no pushes and is accepted', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5083);
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['alice'], body: 'queued push', mode: 'silent' });
    const pulled = await req<FetchPushResult>(alice.client, { type: 'fetch-push', handle: 'alice', limit: 0, cards: 20 });
    expect(pulled.messages).toEqual([]);
    expect(pulled.cards).toEqual([]);
  });
});

describe('fetch-push texts', () => {
  it('returns the rendered text of each message with every recipient listed', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    const sent = await req<SendResult>(alice.client, {
      type: 'send',
      threadId: null,
      to: ['bob', 'carol'],
      body: 'long ' + 'z'.repeat(MAX_BODY_CHARS),
      references: ['x', 'y'],
    });
    const fetched = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 5 });
    expect(fetched.messages).toHaveLength(1);
    expect(fetched.texts).toHaveLength(1);
    const text = fetched.texts?.[0] ?? '';
    expect(text.startsWith(deliveryTag(sent.messageId) + 't' + String(sent.threadId) + ' s0 from alice to bob, carol]\n')).toBe(true);
    expect(text).toContain('[truncated: full body stored, read it with murmur_thread messageId ');
    expect(text).toContain('\nrefs: x, y\n');
    expect(text.endsWith('plain text never reaches the sender)')).toBe(true);
  });

  it('tolerates a delivery that vanishes between listing and snapshot', async () => {
    const home = mkdtempSync(join(tmpdir(), 'murmur-broker-'));
    const paths = getPaths(home);
    ensureHome(paths);
    const store = Store.open(paths.dbPath);
    const proc = new Map<number, ProcInfo>();
    const core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} }, undefined, () => proc);
    let blindOnce = false;
    const proxied = new Proxy(store, {
      get(target, prop) {
        if (prop === 'getDeliveries') {
          return (id: number) => {
            if (blindOnce) {
              blindOnce = false;
              return [];
            }
            return target.getDeliveries(id);
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
    const broker = await Broker.start({ paths, store: proxied as unknown as Store, core });
    const stack: Stack = { home, paths, token: readToken(paths), store, core, broker, proc, stateChanges: [] };
    stacks.push(stack);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'once' });
    blindOnce = true;
    const fetched = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 5 });
    expect(fetched.messages.map((m) => m.id)).toEqual([sent.messageId]);
    expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('delivered');
  });
});

describe('socket startup', () => {
  it('removes a stale socket file nobody answers on', async () => {
    const home = mkdtempSync(join('/tmp', 'mm-'));
    const paths = getPaths(home);
    ensureHome(paths);
    writeFileSync(paths.socketPath, '');
    const store = Store.open(paths.dbPath);
    const core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} });
    const broker = await Broker.start({ paths, store, core });
    const stack: Stack = { home, paths, token: readToken(paths), store, core, broker, proc: new Map(), stateChanges: [] };
    stacks.push(stack);
    const peer = await connectPeer(stack, { handle: 'alice' });
    expect(peer.client.closed).toBe(false);
  });

  it('refuses to start when a broker answers, and leaves that broker serving', async () => {
    const stack = await buildStack();
    await expect(Broker.start({ paths: stack.paths, store: stack.store, core: stack.core })).rejects.toThrow(
      'murmur: a broker is already listening on ' + stack.paths.socketPath,
    );
    const peer = await connectPeer(stack, { handle: 'alice' });
    await expect(statusOf(peer.client)).resolves.toBeDefined();
  });

  it('refuses to start and keeps the socket when the probe is denied, not refused (a CLI sandbox)', async () => {
    const stack = await buildStack();
    chmodSync(stack.paths.socketPath, 0);
    try {
      await expect(Broker.start({ paths: stack.paths, store: stack.store, core: stack.core })).rejects.toThrow(
        'murmur: cannot probe ' + stack.paths.socketPath + ' (EACCES); not removing it',
      );
      expect(existsSync(stack.paths.socketPath)).toBe(true);
    } finally {
      chmodSync(stack.paths.socketPath, 0o600);
    }
    const peer = await connectPeer(stack, { handle: 'alice' });
    await expect(statusOf(peer.client)).resolves.toBeDefined();
  });
});

describe('what the owner types for a Claude session', () => {
  const words = 'ship it on friday';

  // The dashboard's connection, and a Claude session that is reached by its messaging socket only.
  async function room(client = 'claude'): Promise<{ stack: Stack; native: FakeNative; page: Peer; hook: Peer; say: () => Promise<SendResult> }> {
    const native = fakeNative();
    const stack = await buildStack(native.fn);
    addOwner(stack, 'sam');
    const hook = await connectPeer(stack);
    await announce(stack, hook, 6100, { handle: 'agent', client });
    await req(hook.client, { type: 'native-register', handle: 'agent', socketPath: '/s/agent', token: 't' });
    const page = await connectPeer(stack);
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    const say = (): Promise<SendResult> => req<SendResult>(page.client, { type: 'send', threadId: null, to: ['agent'], body: words });
    return { stack, native, page, hook, say };
  }

  const pull = (hook: Peer, more: object = {}): Promise<FetchPushResult> =>
    req<FetchPushResult>(hook.client, { type: 'fetch-push', handle: 'agent', limit: 5, ...more });
  const stateOf = (stack: Stack, id: number): string | undefined => stack.store.getDeliveries(id)[0]?.state;

  it('rings the socket, keeps the words off it, and hands them to the prompt hook alone', async () => {
    const { stack, native, hook, say } = await room();
    const notices = vi.spyOn(stack.broker as unknown as { enqueueNotification: () => void }, 'enqueueNotification');
    const counted = vi.spyOn(stack.core, 'countServed');
    const sent = await say();
    await settle(() => counted.mock.calls.length > 0, 'the bell counted');
    expect(native.calls.map((c) => c.text)).toEqual([bellText(sent.messageId)]);
    expect(counted.mock.calls[0]).toEqual(['agent', 'notice', bellText(sent.messageId).length, bellText(sent.messageId).length, 0]);
    expect((await pull(hook)).texts).toEqual([]);
    expect(stateOf(stack, sent.messageId)).toBe('queued');
    const got = await pull(hook, { cards: 5 });
    expect(got.texts?.join()).toContain('Your user typed this on the murmur dashboard:\n' + words);
    expect(stateOf(stack, sent.messageId)).toBe('delivered');
    expect(notices).not.toHaveBeenCalled();
    expect(native.calls).toHaveLength(1);
  });

  it('rings a listening MCP server once, and its delivered proves nothing', async () => {
    const { stack, native, say } = await room();
    const mcp = await connectAdapter(stack, 'agent', 6100);
    const sent = await say();
    await settle(() => pushesOf(mcp).length > 0, 'the bell');
    expect(pushesOf(mcp)[0]!.payload.text).toBe(bellText(sent.messageId));
    await expect(req(mcp.client, { type: 'delivered', ids: [sent.messageId] })).resolves.toEqual({ delivered: [] });
    expect(stateOf(stack, sent.messageId)).toBe('queued');
    // A listener that comes back is not rung again.
    const again = await connectAdapter(stack, 'agent', 6100);
    expect(pushesOf(again)).toEqual([]);
    expect(native.calls).toEqual([]);
  });

  it('counts no bell rung on a connection marked as an export', async () => {
    const { stack, say } = await room();
    const mcp = await connectAdapter(stack, 'agent', 6100);
    await req(mcp.client, { type: 'register', clientKind: 'adapter', handle: 'agent', listen: true, export: true });
    const counted = vi.spyOn(stack.core, 'countServed');
    await say();
    await settle(() => pushesOf(mcp).length > 0, 'the bell');
    await yieldTurn();
    expect(counted.mock.calls.filter((c) => c[1] === 'notice')).toEqual([]);
  });

  it.each(['fail', 'throw'] as const)('rings again after a ring that did not go (%s)', async (mode) => {
    const { stack, native, say } = await room();
    native.mode = mode;
    const sent = await say();
    await settle(() => native.calls.length === 1, 'the failed ring');
    const mcp = await connectAdapter(stack, 'agent', 6100);
    expect(pushesOf(mcp).map((p) => p.payload.text)).toEqual([bellText(sent.messageId)]);
  });

  it('rings later a session that had no way in yet', async () => {
    const { stack, say } = await room();
    stack.store.deleteNativeTransport('agent');
    const sent = await say();
    const mcp = await connectAdapter(stack, 'agent', 6100);
    expect(pushesOf(mcp).map((p) => p.payload.text)).toEqual([bellText(sent.messageId)]);
  });

  it('leaves to the Stop hook what a prompt had no room for', async () => {
    const { stack, native, hook, page } = await room();
    await announce(stack, await connectPeer(stack), 6200, { handle: 'other', client: 'claude' });
    await req(hook.client, { type: 'native-register', handle: 'other', socketPath: '/s/other', token: 't' });
    for (const letter of ['a', 'b', 'c']) {
      await req(page.client, { type: 'send', threadId: null, to: ['agent', 'other'], body: letter.repeat(4000) });
    }
    await settle(() => native.calls.length === 6, 'the bells');
    expect((await pull(hook)).texts).toEqual([]);
    expect((await pull(hook, { cards: 5 })).texts).toHaveLength(2);
    expect((await pull(hook)).texts?.join()).toContain('a'.repeat(4000));
    // The other session's prompt has not run yet, so its words still wait for it.
    expect((await pull(hook, { handle: 'other' })).texts).toEqual([]);
  });

  it('keeps the words from the Stop hook after the session is renamed', async () => {
    const { stack, native, hook, say } = await room();
    const sent = await say();
    await settle(() => native.calls.length === 1, 'the bell');
    const boss = await connectPeer(stack);
    await req(boss.client, { type: 'register', clientKind: 'cli', owner: true });
    // Another session's rename leaves this one's bell alone.
    await connectPeer(stack, { handle: 'other' });
    await req(boss.client, { type: 'peer', action: 'rename', handle: 'other', to: 'another' });
    await req(boss.client, { type: 'peer', action: 'rename', handle: 'agent', to: 'builder' });
    expect((await pull(hook)).texts).toEqual([]);
    expect(stateOf(stack, sent.messageId)).toBe('queued');
    expect(native.calls).toHaveLength(1);
  });

  it.each([
    ['another CLI from the dashboard', 'codex', {}],
    ['a Claude session when a command wrote them', 'claude', { dashboard: false }],
  ])('sends the words straight to %s', async (_, client, extra) => {
    const { native, page, say } = await room(client);
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true, ...extra });
    await say();
    await settle(() => native.calls.length === 1, 'the push');
    expect(native.calls[0]!.text).toContain(words);
  });
});

describe('via, titles and prune', () => {
  it.each<[string, object, string]>([
    ['the dashboard', { dashboard: true }, 'dashboard'],
    ['a command', {}, 'command'],
  ])('says in the message, the thread and a wait that the owner wrote it from %s', async (_, extra, owner) => {
    const stack = await buildStack();
    addOwner(stack, 'renn');
    const agent = await connectAdapter(stack, 'agent', 6011);
    const page = await connectPeer(stack);
    await req<RegisterResult>(page.client, { type: 'register', clientKind: 'cli', owner: true, ...extra });
    const sent = await req<SendResult>(page.client, { type: 'send', threadId: null, to: ['agent'], body: 'go ahead', newThread: true });
    const push = pushesOf(agent)[0]!.payload;
    expect(push.message).toMatchObject({ sender: 'renn', owner });
    // Over the socket a Claude session gets a bell for the dashboard's words; the words come by its hook.
    expect(push.text).toBe(owner === 'dashboard' ? bellText(sent.messageId) : renderDelivery({ ...push.message, owner: 'command' }, 'go ahead', ['agent'], false));
    const ask = await req<SendResult>(agent.client, { type: 'send', threadId: null, to: ['renn'], body: 'may I?', kind: 'question' });
    await req<ReplyResult>(page.client, { type: 'reply', messageId: ask.messageId, body: 'yes', verdict: 'agree' });
    const thread = await req<ThreadResult>(agent.client, { type: 'thread', threadId: ask.threadId, sinceSeq: null, full: false });
    expect(thread.messages.map((m) => m.owner)).toEqual([undefined, owner]);
    expect(stack.store.messageById(sent.messageId)).toMatchObject({ ownerBy: owner });
  });

  it('marks the owner in the replies a wait hands over, and no notice posted in their name', async () => {
    const stack = await buildStack();
    addOwner(stack, 'renn');
    const agent = await connectPeer(stack, { handle: 'agent' });
    const page = await connectPeer(stack);
    await req<RegisterResult>(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    const ask = await req<SendResult>(agent.client, { type: 'send', threadId: null, to: ['renn'], body: 'may I?', kind: 'question' });
    await req<ReplyResult>(page.client, { type: 'reply', messageId: ask.messageId, body: 'yes', verdict: 'agree' });
    const got = await req<WaitResult>(agent.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 0 });
    expect(got.replies).toMatchObject([{ sender: 'renn', owner: 'dashboard', body: 'yes' }]);
    await req(page.client, { type: 'thread-update', threadId: ask.threadId, state: 'resolved' });
    const thread = await req<ThreadResult>(agent.client, { type: 'thread', threadId: ask.threadId, sinceSeq: null, full: false });
    expect(thread.messages.at(-1)).toMatchObject({ sender: 'renn', firstLine: 'Resolved this thread.' });
    expect(thread.messages.at(-1)).not.toHaveProperty('owner');
  });

  it('stamps via on owner sends and replies, and pushes replies into the typed-in session', async () => {
    const stack = await buildStack();
    addOwner(stack, 'renn');
    const typedIn = await connectAdapter(stack, 'typed-in', 6001);
    const target = await connectAdapter(stack, 'target-b', 6002);
    const cli = await connectPeer(stack);
    await req<RegisterResult>(cli.client, { type: 'register', clientKind: 'cli', owner: true, ancestors: [1, 6001] });
    const sent = await req<SendResult>(cli.client, { type: 'send', threadId: null, to: ['target-b'], body: 'ask' });
    expect(sent.via).toBe('typed-in');
    expect(pushesOf(target)[0]?.payload.text).toContain('from renn via typed-in to target-b]');
    const reply = await req<ReplyResult>(target.client, { type: 'reply', messageId: sent.messageId, body: 'answer' });
    expect(stack.store.getDeliveries(reply.messageId).map((d) => d.recipient)).toEqual(['renn', 'typed-in']);
    await settle(() => pushesOf(typedIn).length > 0, 'reply pushed into the typed-in session');
    // The owner replying on the same connection is stamped too.
    const own = await req<ReplyResult>(cli.client, { type: 'reply', messageId: sent.messageId, body: 'thanks' });
    expect(stack.store.messageById(own.messageId)?.via).toBe('typed-in');
    const view = await req<ThreadResult>(cli.client, { type: 'thread', threadId: sent.threadId, sinceSeq: null, full: false });
    expect(view.messages.map((m) => m.via)).toEqual(['typed-in', null, 'typed-in']);
    // No session among the ancestors, or no ancestors at all: no via.
    const plain = await connectPeer(stack);
    await req(plain.client, { type: 'register', clientKind: 'cli', owner: true, ancestors: [424242] });
    expect((await req<SendResult>(plain.client, { type: 'send', threadId: null, to: ['target-b'], body: 'plain' })).via).toBeNull();
    // A re-register clears the via of the connection.
    await req(cli.client, { type: 'register', clientKind: 'cli', owner: true });
    expect((await req<SendResult>(cli.client, { type: 'send', threadId: null, to: ['target-b'], body: 'bare' })).via).toBeNull();
  });

  it('a title renames the session and its MCP connection follows to send and hold presence', async () => {
    const stack = await buildStack();
    const mcp = await connectPeer(stack);
    const host = hostRef(stack, 6010);
    await req(mcp.client, { type: 'register', clientKind: 'mcp', host, client: 'claude' });
    const hook = await connectPeer(stack);
    const base = { type: 'session', client: 'claude', cliSessionId: 'c-6010', host };
    const first = await req<SessionResult>(hook.client, { ...base, event: 'session-start', cwd: '/w/proj' });
    expect(first.handle).toBe('claude-proj');
    const peer = await connectPeer(stack, { handle: 'someone' });
    const sendAs = async (body: string): Promise<string> => {
      const sent = await req<SendResult>(mcp.client, { type: 'send', threadId: null, to: ['someone'], body });
      return senderOf(stack, sent.threadId)[0] as string;
    };
    expect(await sendAs('before')).toBe('claude-proj');
    const renamed = await req<SessionResult>(hook.client, { ...base, event: 'prompt', title: 'Live Peer A' });
    expect(renamed.handle).toBe('live-peer-a');
    expect(await sendAs('after')).toBe('live-peer-a');
    const presence = (stack.broker as unknown as { presence: Map<string, unknown> }).presence;
    expect(presence.has('live-peer-a')).toBe(true);
    expect(presence.has('claude-proj')).toBe(false);
    const status = await statusOf(peer.client);
    expect(status.peers.find((p) => p.handle === 'live-peer-a')).toMatchObject({ display: 'Live Peer A', presence: 'busy' });
    // An explicit name pins; later titles only change the display.
    await expect(req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', host, handle: 'chosen' })).resolves.toEqual({
      handle: 'chosen',
      owner: false,
    });
    expect(await sendAs('chosen')).toBe('chosen');
    await expect(req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', host, handle: 'chosen' })).resolves.toEqual({
      handle: 'chosen',
      owner: false,
    });
    const pinned = await req<SessionResult>(hook.client, { ...base, event: 'stop', title: 'Live Peer B' });
    expect(pinned.handle).toBe('chosen');
    expect((await statusOf(peer.client)).peers.find((p) => p.handle === 'chosen')?.display).toBe('Live Peer B');
  });

  it('a title joining an existing peer still moves the MCP connection when only an ended session keeps the old name', async () => {
    const stack = await buildStack();
    const hook = await connectPeer(stack);
    const old = { type: 'session', client: 'claude', cliSessionId: 'c-6020', host: hostRef(stack, 6020), cwd: '/w/proj' };
    await req(hook.client, { ...old, event: 'session-start' });
    await req(hook.client, { ...old, event: 'session-end' });
    stack.store.upsertPeer('live-peer-a', null, null, false, 1);
    await connectPeer(stack, { handle: 'someone' });
    const host = hostRef(stack, 6021);
    const mcp = await connectPeer(stack);
    await req(mcp.client, { type: 'register', clientKind: 'mcp', host, client: 'claude' });
    const base = { type: 'session', client: 'claude', cliSessionId: 'c-6021', host, cwd: '/w/proj' };
    expect((await req<SessionResult>(hook.client, { ...base, event: 'session-start' })).handle).toBe('claude-proj');
    expect((await req<SessionResult>(hook.client, { ...base, event: 'prompt', title: 'Live Peer A' })).handle).toBe('live-peer-a');
    const sent = await req<SendResult>(mcp.client, { type: 'send', threadId: null, to: ['someone'], body: 'hi' });
    expect(senderOf(stack, sent.threadId)[0]).toBe('live-peer-a');
  });

  it('a title rename carries pending delivery proof to the new handle', async () => {
    const dir = mkdtempSync(join('/tmp', 'mm-'));
    const transcript = join(dir, 'bob.jsonl');
    writeFileSync(transcript, 'earlier line\n');
    try {
      const fake = fakeNative();
      const stack = await buildStack(fake.fn, { proofPollMs: 20 });
      const alice = await connectPeer(stack, { handle: 'alice' });
      const hook = await connectPeer(stack);
      const base = { type: 'session', client: 'claude', cliSessionId: 'c-6030', host: hostRef(stack, 6030) };
      const first = await req<SessionResult>(hook.client, {
        ...base,
        event: 'session-start',
        cwd: '/w/proof',
        transcriptPath: transcript,
        native: { socketPath: '/tmp/rn.sock', token: 'rn' },
      });
      const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: [first.handle], body: 'prove me' });
      expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('sent');
      const renamed = await req<SessionResult>(hook.client, { ...base, event: 'prompt', title: 'Proof Renamed' });
      expect(renamed.handle).toBe('proof-renamed');
      appendFileSync(transcript, (fake.calls[0]?.text ?? '') + '\n');
      await settle(() => stack.store.getDeliveries(sent.messageId)[0]?.state === 'delivered', 'proof delivered after rename');
      expect(stack.store.getDeliveries(sent.messageId)[0]?.recipient).toBe('proof-renamed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a title rename moves a queued notification batch to the new handle', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const adapter = await connectPeer(stack);
    const base = { type: 'session', client: 'claude', cliSessionId: 'c-6031', host: hostRef(stack, 6031) };
    const first = await req<SessionResult>(adapter.client, { ...base, event: 'session-start', cwd: '/w/note', listen: true });
    // alice's pull of a queued message from the adapter queues a queued_delivered notice for it.
    await req<SendResult>(adapter.client, { type: 'send', threadId: null, to: ['alice'], body: 'hello' });
    await req<FetchPushResult>(alice.client, { type: 'fetch-push', handle: 'alice', limit: 5 });
    const renamed = await req<SessionResult>(adapter.client, { ...base, event: 'prompt', title: 'Note Renamed', listen: true });
    expect(renamed.handle).toBe('note-renamed');
    await advanceUntil(() => notificationsOf(adapter).length > 0, 'notification after rename');
    expect(notificationsOf(adapter)[0]?.payload).toHaveLength(1);
  });

  it('rejects a title that is not a string', async () => {
    const stack = await buildStack();
    const conn = await connectPeer(stack);
    await expect(
      req(conn.client, { type: 'session', event: 'prompt', client: 'claude', cliSessionId: 's', host: hostRef(stack, 6011), title: 5 }),
    ).rejects.toMatchObject({ code: 'bad_request', message: 'title must be a string' });
  });

  it('prune removes unreferenced peers and spares the connected, the owner and the used', async () => {
    const stack = await buildStack();
    addOwner(stack, 'renn');
    for (const handle of ['claude-0a1b2c3d', 'claude-4e5f6a7b']) {
      stack.store.upsertPeer(handle, null, null, false, 1);
    }
    await connectPeer(stack, { handle: 'still-here' });
    const cli = await connectPeer(stack);
    await req(cli.client, { type: 'register', clientKind: 'cli', owner: true });
    await expect(req(cli.client, { type: 'prune' })).resolves.toEqual({ removed: ['claude-0a1b2c3d', 'claude-4e5f6a7b'] });
    await expect(req(cli.client, { type: 'prune' })).resolves.toEqual({ removed: [] });
    expect(stack.store.getPeer('still-here')).not.toBeNull();
    expect(stack.store.getPeer('renn')).not.toBeNull();
  });
});

describe('an in-flight push', () => {
  // A held reply whose push starts when the waiter's connection closes, with
  // the native send left pending until release().
  async function inFlightHeld() {
    let release!: (r: NativeSendResult) => void;
    const calls: string[] = [];
    const stack = await buildStack((_s, _t, text) => {
      calls.push(text);
      return new Promise<NativeSendResult>((res) => {
        release = res;
      });
    });
    const a1 = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await connectPeer(stack, { handle: 'carol' });
    await req(a1.client, { type: 'native-register', handle: 'alice', socketPath: '/tmp/a.sock', token: 't' });
    const ask = await req<SendResult>(a1.client, { type: 'send', threadId: null, to: ['bob', 'carol'], body: 'q' });
    void req<WaitResult>(a1.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 20000 }).catch(() => {});
    await yieldTurn();
    await yieldTurn();
    const held = await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'HELDBODY' });
    a1.client.close();
    await settle(() => calls.length > 0, 'push started');
    return { stack, ask, held, calls, release: (r: NativeSendResult) => release(r) };
  }

  it('is not handed over by a new wait', async () => {
    const { stack, ask, held, calls, release } = await inFlightHeld();
    const a2 = await connectPeer(stack, { handle: 'alice' });
    const w = await req<WaitResult>(a2.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 1000 });
    expect(w.replies).toEqual([]);
    release({ ok: true, error: null });
    await settle(() => stack.store.getDeliveries(held.messageId).every((d) => d.state !== 'queued'), 'push done');
    expect(calls.filter((c) => c.includes('HELDBODY'))).toHaveLength(1);
  });

  it('is not handed over by the hook pull, and a failed push stays pullable', async () => {
    const { stack, held, release } = await inFlightHeld();
    const a2 = await connectPeer(stack, { handle: 'alice' });
    const during = await req<FetchPushResult>(a2.client, { type: 'fetch-push', handle: 'alice', limit: 10 });
    expect(during.messages).toEqual([]);
    release({ ok: false, error: 'refused' });
    await yieldTurn();
    await yieldTurn();
    const after = await req<FetchPushResult>(a2.client, { type: 'fetch-push', handle: 'alice', limit: 10 });
    expect(after.messages.map((m) => m.id)).toEqual([held.messageId]);
  });
});

describe('quiet error paths and shared waits', () => {
  it('swallows server and socket errors instead of crashing', async () => {
    const stack = await buildStack();
    await connectPeer(stack, { handle: 'alice' });
    const inner = stack.broker as unknown as { server: Server; conns: Set<{ socket: Socket }> };
    expect(inner.conns.size).toBe(1);
    expect(() => inner.server.emit('error', new Error('accept failed'))).not.toThrow();
    for (const conn of inner.conns) {
      expect(() => conn.socket.emit('error', new Error('reset'))).not.toThrow();
    }
    expect(inner.conns.size).toBe(1);
  });

  it('keeps a second waiter on the thread when the first connection closes', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5201);
    const second = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'shared' });
    const first = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
    const dropped = req<WaitResult>(second.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
    dropped.catch(() => undefined);
    await yieldTurn();
    await yieldTurn();
    second.client.close();
    await expect(dropped).rejects.toBeDefined();
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'still here' });
    expect(await first).toMatchObject({ conditionMet: true, timedOut: false });
  });

  it('survives a failed push of replies held for a wait whose connection closed', async () => {
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5202);
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'drop me' });
    const pushQueued = vi
      .spyOn(stack.broker as unknown as { pushQueued(handle: string): Promise<void> }, 'pushQueued')
      .mockRejectedValue(new Error('push failed'));
    try {
      const waiting = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
      waiting.catch(() => undefined);
      await yieldTurn();
      await yieldTurn();
      alice.client.close();
      await settle(() => pushQueued.mock.calls.length > 0, 'pushQueued on close');
      await yieldTurn();
      expect(pushQueued).toHaveBeenCalledWith('alice');
    } finally {
      pushQueued.mockRestore();
    }
    await expect(req<StatusResult>(bob.client, { type: 'status' })).resolves.toBeDefined();
  });
});

describe('one reply resolving two waits', () => {
  it('answers each wait exactly once', async () => {
    // The reply resolves one wait, whose handover re-enters checkWaiters and resolves the other.
    const stack = await buildStack();
    const alice = await connectAdapter(stack, 'alice', 5204);
    const second = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const ask = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'both wait' });
    const replyOk = vi.spyOn(stack.broker as unknown as { replyOk(socket: Socket, id: number, result: unknown): void }, 'replyOk');
    try {
      const one = req<WaitResult>(alice.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
      const two = req<WaitResult>(second.client, { type: 'wait', threadId: ask.threadId, until: 'any_replied', timeoutMs: 20000 });
      await yieldTurn();
      await yieldTurn();
      await req<ReplyResult>(bob.client, { type: 'reply', messageId: ask.messageId, body: 'for both' });
      expect(await one).toMatchObject({ conditionMet: true });
      expect(await two).toMatchObject({ conditionMet: true });
      expect((stack.broker as unknown as { waiters: Map<number, unknown> }).waiters.size).toBe(0);
      const perSocket = new Map<Socket, number>();
      for (const [socket, , result] of replyOk.mock.calls) {
        if ((result as { conditionMet?: boolean }).conditionMet === true) {
          perSocket.set(socket, (perSocket.get(socket) ?? 0) + 1);
        }
      }
      expect([...perSocket.values()]).toEqual([1, 1]);
    } finally {
      replyOk.mockRestore();
    }
  });
});

describe('sessions on another machine', () => {
  // A host the hub's process table does not know: the session runs elsewhere
  // and reaches the broker through a forwarded socket.
  const REMOTE = { hostPid: 424242, hostStart: 'Thu Nov  5 17:43:34 2026' };

  async function announceRemote(stack: Stack, handle: string): Promise<void> {
    const hook = await connectPeer(stack);
    await req<SessionResult>(hook.client, {
      type: 'session',
      event: 'session-start',
      client: 'claude',
      cliSessionId: 'cli-' + handle,
      host: REMOTE,
      handle,
    });
  }

  async function presenceOf(viewer: MurmurClient, handle: string): Promise<string | undefined> {
    return (await statusOf(viewer)).peers.find((p) => p.handle === handle)?.presence;
  }

  it('is alive while an MCP connection from its host is open', async () => {
    const stack = await buildStack();
    await announceRemote(stack, 'laptop');
    const viewer = await connectPeer(stack, { handle: 'viewer' });
    expect(await presenceOf(viewer.client, 'laptop')).not.toBe('idle');
    expect(stack.core.claimable('laptop', null)).toBe(true);
    const mcp = await connectPeer(stack);
    await req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', host: REMOTE });
    expect(await presenceOf(viewer.client, 'laptop')).toBe('idle');
    expect(stack.core.claimable('laptop', null)).toBe(false);
    // A shell command in that session names its host among its ancestors.
    const cli = await connectPeer(stack);
    expect(await req<RegisterResult>(cli.client, { type: 'register', clientKind: 'cli', ancestors: [REMOTE.hostPid] })).toMatchObject({
      handle: 'laptop',
    });
    mcp.client.close();
    await settle(() => stack.core.claimable('laptop', null), 'laptop released');
  });

  it('pushes to a listening MCP connection, queued messages first', async () => {
    const stack = await buildStack();
    await announceRemote(stack, 'laptop');
    const alice = await connectPeer(stack, { handle: 'alice' });
    const early = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['laptop'], body: 'while away' });
    expect(early.deliveries[0]?.state).toBe('queued');
    const mcp = await connectPeer(stack);
    await req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', host: REMOTE, listen: true });
    await settle(() => pushesOf(mcp).length === 1, 'queued push');
    const late = await req<SendResult>(alice.client, { type: 'send', threadId: early.threadId, to: ['laptop'], body: 'now' });
    expect(late.deliveries[0]?.state).toBe('sent');
    await settle(() => pushesOf(mcp).length === 2, 'second push');
    expect(pushesOf(mcp).map((ev) => ev.payload.message.id)).toEqual([early.messageId, late.messageId]);
    expect(await req<{ delivered: number[] }>(mcp.client, { type: 'delivered', ids: [early.messageId, late.messageId] })).toEqual({
      delivered: [early.messageId, late.messageId],
    });
  });

  it('keeps listen when the MCP server registers before its session announces itself', async () => {
    const stack = await buildStack();
    const mcp = await connectPeer(stack);
    await req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', host: REMOTE, listen: true });
    await announceRemote(stack, 'laptop');
    const alice = await connectPeer(stack, { handle: 'alice' });
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['laptop'], body: 'hi' });
    expect(sent.deliveries[0]?.state).toBe('sent');
    await settle(() => pushesOf(mcp).length === 1, 'push');
  });

  it('keeps a listener listening, and its host, across a rename that omits them', async () => {
    const stack = await buildStack();
    await announceRemote(stack, 'laptop');
    const mcp = await connectPeer(stack);
    await req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', host: REMOTE, listen: true });
    // murmur_name and the adapters rename by registering again on the same connection.
    await req<RegisterResult>(mcp.client, { type: 'register', clientKind: 'mcp', handle: 'laptop-two' });
    const alice = await connectPeer(stack, { handle: 'alice' });
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['laptop-two'], body: 'still there?' });
    expect(sent.deliveries[0]?.state).toBe('sent');
    expect(stack.core.claimable('laptop', null)).toBe(false);
  });

  it('ignores listen on a connection that is not long-lived', async () => {
    const stack = await buildStack();
    await announceRemote(stack, 'laptop');
    const cli = await connectPeer(stack);
    await req<RegisterResult>(cli.client, { type: 'register', clientKind: 'cli', handle: 'laptop', listen: true });
    const alice = await connectPeer(stack, { handle: 'alice' });
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['laptop'], body: 'hi' });
    expect(sent.deliveries[0]?.state).toBe('queued');
    expect(pushesOf(cli)).toEqual([]);
  });
});

describe('threads over the wire', () => {
  it('lists threads, defaults to ten, caps at fifty and validates limit', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    for (let i = 0; i < 12; i += 1) {
      await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'm' + String(i), newThread: true });
    }
    const defaults = await req<ThreadListEntry[]>(alice.client, { type: 'threads' });
    expect(defaults).toHaveLength(10);
    expect(defaults[0]).toMatchObject({ first: 'm11', messages: 1, participants: ['alice'] });
    expect(await req<ThreadListEntry[]>(alice.client, { type: 'threads', limit: 2 })).toHaveLength(2);
    expect(await req<ThreadListEntry[]>(alice.client, { type: 'threads', limit: 99 })).toHaveLength(12);
    for (const limit of ['x', 0, 1.5, -1]) {
      await expect(req(alice.client, { type: 'threads', limit })).rejects.toMatchObject({ code: 'bad_request' });
    }
  });

  it('pages with before, counts what waits on the caller with pending, and shows delivery states on a thread', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const first = await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['alice'], body: 'one', kind: 'question' });
    await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['alice'], body: 'two', newThread: true });
    const top = (await req<ThreadListEntry[]>(alice.client, { type: 'threads', limit: 1, pending: true }))[0] as ThreadListEntry;
    expect(top).toMatchObject({ first: 'two', pending: 1, kinds: [] });
    const older = await req<ThreadListEntry[]>(alice.client, { type: 'threads', pending: true, before: { lastAt: top.lastAt, threadId: top.threadId } });
    expect(older.map((t) => [t.threadId, t.pending, t.kinds])).toEqual([[first.threadId, 1, ['question']]]);
    for (const before of ['x', null, { lastAt: 1 }, { threadId: 1 }]) {
      await expect(req(alice.client, { type: 'threads', before })).rejects.toMatchObject({ code: 'bad_request' });
    }
    const view = await req<ThreadResult>(alice.client, { type: 'thread', threadId: first.threadId, sinceSeq: null, full: true, deliveries: true });
    expect(view.messages[0]?.deliveries).toEqual([{ recipient: 'alice', state: expect.any(String) }]);
    const plain = await req<ThreadResult>(alice.client, { type: 'thread', threadId: first.threadId, sinceSeq: null, full: true });
    expect(plain.messages[0]).not.toHaveProperty('deliveries');
  });
});

describe('who a reply reaches, over the wire', () => {
  it('opens a message by id with replyTo, only when asked', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const sent = await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['alice'], body: 'ask' });
    const open = { type: 'thread', threadId: null, messageId: sent.messageId, sinceSeq: null, full: false } as const;
    expect(await req<ThreadResult>(alice.client, { ...open, replyTo: true })).toMatchObject({ threadId: sent.threadId, replyTo: ['bob'] });
    expect(await req<ThreadResult>(alice.client, open)).not.toHaveProperty('replyTo');
  });
});

describe('what the chat page asks for, over the wire', () => {
  it('filters threads, lists mentions, searches without words and counts unanswered, each only when asked', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const sent = await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['alice'], body: 'retry', kind: 'decision', references: ['a.ts'] });
    await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['alice'], body: 'which one?', kind: 'question', newThread: true });
    const own = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'own note', kind: 'fyi', newThread: true });
    const threads = await req<ThreadListEntry[]>(alice.client, { type: 'threads', participant: 'bob', kinds: ['decision'], text: 'RETRY' });
    expect(threads.map((t) => t.threadId)).toEqual([sent.threadId]);
    const later = await req<SendResult>(alice.client, { type: 'send', threadId: sent.threadId, to: ['bob'], body: 'Shorter:\nretrying twice' });
    const found = await req<ThreadListEntry[]>(alice.client, { type: 'threads', text: 'OWN', words: ' Retr TWICE retr ' });
    // The newest message with the word is named; a thread found by its title alone has none.
    // Found by thread: two messages of one millisecond are listed by thread number.
    expect(new Map(found.map((t) => [t.threadId, t.hit]))).toEqual(new Map([
      [sent.threadId, { id: later.messageId, sender: 'alice', snippet: 'Shorter: \u0002retr\u0003ying \u0002twice\u0003' }], [own.threadId, undefined],
    ]));
    // Capitals of other alphabets as typed, a reference by its text, and none of the signs a list of references is stored with.
    const other = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'first line\n\u00c4rger im Build', kind: 'fyi', newThread: true });
    for (const [words, ids] of [['\u00c4rger BUILD', [other.threadId]], ['A.ts', [sent.threadId]], ['["', []], ['[]', []]] as const) {
      expect((await req<ThreadListEntry[]>(alice.client, { type: 'threads', words })).map((t) => t.threadId), words).toEqual(ids);
    }
    const open = { type: 'thread', threadId: sent.threadId, sinceSeq: null, full: false } as const;
    expect(await req<ThreadResult>(alice.client, { ...open, mentions: true })).toMatchObject({ mentions: ['a.ts'] });
    expect(await req<ThreadResult>(alice.client, open)).not.toHaveProperty('mentions');
    expect((await req<SearchResult>(alice.client, { type: 'search', query: '', kinds: ['decision'] })).hits.map((h) => h.id)).toEqual([sent.messageId]);
    const status = await req<StatusResult>(alice.client, { type: 'status', live: true, detail: true });
    expect(status.peers.find((p) => p.handle === 'alice')).toMatchObject({ unanswered: 1 });
    for (const bad of [{ type: 'threads', participant: 5 }, { type: 'threads', kinds: ['gossip'] }, { type: 'threads', text: 5 }, { type: 'threads', words: 5 }, { type: 'status', detail: 1 }, { ...open, mentions: 1 }, { type: 'search', query: '' }]) {
      await expect(req(alice.client, bad as Parameters<typeof req>[1])).rejects.toMatchObject({ code: 'bad_request' });
    }
  });
});

describe('thread state and groups over the wire', () => {
  it('hands each asker in a shared group thread the replies to its own ask, and a resolve notice moves no wait', async () => {
    const stack = await buildStack();
    const aa = await connectAdapter(stack, 'aa', 5201);
    const bb = await connectPeer(stack, { handle: 'bb' });
    const cc = await connectPeer(stack, { handle: 'cc' });
    await req(aa.client, { type: 'groups', action: 'create', name: 'squad' });
    await req(aa.client, { type: 'groups', action: 'add', name: 'squad', members: ['aa', 'bb', 'cc'] });
    const m1 = await req<SendResult>(aa.client, { type: 'send', threadId: null, to: ['@squad'], body: 'aa asks' });
    const m2 = await req<SendResult>(bb.client, { type: 'send', threadId: null, to: ['@squad'], body: 'bb asks' });
    expect(m2.threadId).toBe(m1.threadId);
    const pending = req<WaitResult>(aa.client, { type: 'wait', threadId: m1.threadId, until: 'any_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    await req<ThreadInfo>(bb.client, { type: 'thread-update', threadId: m1.threadId, state: 'resolved' });
    const answer = await req<ReplyResult>(cc.client, { type: 'reply', messageId: m1.messageId, body: 'cc answers aa' });
    const result = await pending;
    expect(result.conditionMet).toBe(true);
    expect(result.replies.map((r) => r.id)).toEqual([answer.messageId]);
    expect(result.matrix.map((m) => m.recipient)).toEqual(['bb', 'cc']);
  });

  it('names, resolves and reopens a thread, and the owner alone archives it', async () => {
    const stack = await buildStack();
    addOwner(stack);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const owner = await connectPeer(stack);
    await req(owner.client, { type: 'register', clientKind: 'cli', owner: true });
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'plan?', kind: 'question' });
    const t = sent.threadId;
    await expect(req<ThreadInfo>(bob.client, { type: 'thread-update', threadId: t, name: ' Plan ' })).resolves.toMatchObject({ name: 'Plan', state: 'open' });
    const resolved = await req<ThreadInfo>(bob.client, { type: 'thread-update', threadId: t, state: 'resolved' });
    expect(resolved).toMatchObject({ state: 'resolved', stateBy: 'bob', archived: false });
    expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('acknowledged');
    expect(await req<ThreadListEntry[]>(alice.client, { type: 'threads', filter: 'resolved' })).toMatchObject([{ threadId: t, name: 'Plan', state: 'resolved' }]);
    expect(await req<ThreadListEntry[]>(alice.client, { type: 'threads', filter: 'open' })).toEqual([]);
    await expect(req(bob.client, { type: 'thread-update', threadId: t, archived: true })).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner archives threads' });
    await expect(req<ThreadInfo>(owner.client, { type: 'thread-update', threadId: t, archived: true })).resolves.toMatchObject({ archived: true });
    expect(await req<ThreadListEntry[]>(alice.client, { type: 'threads', filter: 'archived' })).toHaveLength(1);
    await req<SendResult>(alice.client, { type: 'send', threadId: t, to: ['bob'], body: 'one more' });
    expect(await req<ThreadResult>(alice.client, { type: 'thread', threadId: t, sinceSeq: null, full: false })).toMatchObject({ name: 'Plan', state: 'open', archived: false });
    await expect(req<ThreadInfo>(bob.client, { type: 'thread-update', threadId: t, state: 'open', name: null })).resolves.toMatchObject({ name: null, state: 'open', stateBy: 'bob' });
  });

  it.each([
    ['a missing threadId', {}],
    ['an unknown thread', { threadId: 999 }],
    ['a name that is a number', { threadId: 1, name: 5 }],
    ['a state outside open and resolved', { threadId: 1, state: 'closed' }],
    ['an archived that is not a boolean', { threadId: 1, archived: 'yes' }],
    ['a group that is a number', { threadId: 1, group: 5 }],
    ['a left that is not a boolean', { threadId: 1, left: 'yes' }],
    ['a handle that is a number', { threadId: 1, left: true, handle: 5 }],
  ])('thread-update rejects %s', async (_name, extra) => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'x' });
    await expect(req(alice.client, { type: 'thread-update', ...extra })).rejects.toMatchObject({ code: expect.stringMatching(/bad_request|unknown_thread/) });
  });

  it('thread-update moves a thread to a group, and threads lists what waits there', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await connectPeer(stack, { handle: 'bob' });
    await req(alice.client, { type: 'groups', action: 'create', name: 'crew' });
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'plan?', kind: 'question' });
    await expect(req<ThreadInfo>(alice.client, { type: 'thread-update', threadId: sent.threadId, group: 'crew' })).resolves.toMatchObject({ group: 'crew', parent: null });
    expect(await req<ThreadListEntry[]>(alice.client, { type: 'threads', group: 'crew', filter: 'waiting' })).toMatchObject([{ threadId: sent.threadId, group: 'crew', waitsFor: ['bob'] }]);
    await expect(req<ThreadInfo>(alice.client, { type: 'thread-update', threadId: sent.threadId, group: null })).resolves.toMatchObject({ group: null });
  });

  it('send takes a topic and answers with notes', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await connectPeer(stack, { handle: 'bob' });
    await req(alice.client, { type: 'groups', action: 'create', name: 'crew', members: ['alice', 'bob'] });
    const send = (body: string): Promise<SendResult> => req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body, topic: 'limits page' });
    const first = await send('one');
    expect(await send('two')).toMatchObject({ threadId: first.threadId, notes: ['in crew, topic limits page (2 messages)'] });
    await expect(req(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'x', topic: 5 })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('threads filters by group and validates the filter and group types', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await connectPeer(stack, { handle: 'bob' });
    await req(alice.client, { type: 'groups', action: 'create', name: 'crew' });
    await req(alice.client, { type: 'groups', action: 'add', name: 'crew', members: ['alice', 'bob'] });
    const crew = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['@crew'], body: 'hello crew' });
    const private_ = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'private' });
    expect(crew.deliveries.map((d) => d.recipient)).toEqual(['bob']);
    expect((await req<ThreadListEntry[]>(alice.client, { type: 'threads', group: '@crew' })).map((t) => t.threadId)).toEqual([private_.threadId, crew.threadId]);
    expect(await req<ThreadListEntry[]>(alice.client, { type: 'threads', group: 'nobody' })).toEqual([]);
    await expect(req(alice.client, { type: 'threads', filter: 'weird' })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(req(alice.client, { type: 'threads', group: 5 })).rejects.toMatchObject({ code: 'bad_request' });
    const again = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['@crew'], body: 'second' });
    expect(again.threadId).toBe(crew.threadId);
    const fresh = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['@crew'], body: 'third', newThread: true });
    expect(fresh.threadId).not.toBe(crew.threadId);
    await expect(req(alice.client, { type: 'send', threadId: null, to: ['@crew'], body: 'x', newThread: 'yes' })).rejects.toMatchObject({ code: 'bad_request' });
    expect(await req<GroupsResult[]>(alice.client, { type: 'groups', action: 'list' })).toMatchObject([{ name: 'crew', threadId: crew.threadId }]);
  });

  it('status reports each peer folder and machine label', async () => {
    const stack = await buildStack();
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5001, { handle: 'sess-a', cwd: '/work/a' });
    const peer = (await statusOf(hook.client)).peers.find((p) => p.handle === 'sess-a');
    expect(peer).toMatchObject({ cwd: '/work/a', machine: hostname() });
  });
});

describe('kinds, cards, search and tail over the wire', () => {
  it.each([
    ['an unknown kind', { kind: 'gossip' }],
    ['a non-numeric supersedes', { kind: 'decision', supersedes: 'x' }],
    ['supersedes without a decision kind', { kind: 'fyi', supersedes: 1 }],
  ])('send rejects %s', async (_name, extra) => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await expect(req(alice.client, { type: 'send', threadId: null, to: ['alice'], body: 'x', ...extra })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('serves a card for a fyi send on the next pull, without a push, a notice or a queued_delivered note', async () => {
    const fake = fakeNative();
    fakeWaitWindow();
    const stack = await buildStack(fake.fn);
    const alice = await connectAdapter(stack, 'alice', 4101);
    const bob = await connectPeer(stack, { handle: 'bob' });
    await req(bob.client, { type: 'native-register', handle: 'bob', socketPath: '/tmp/bob.sock', token: 'bt' });
    const sent = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'build is green\nlog attached', kind: 'fyi' });
    expect(pushesOf(bob)).toHaveLength(0);
    const none = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 10 });
    expect(none.cards).toBeUndefined();
    const pulled = await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 10, cards: 20 });
    expect(pulled.messages).toEqual([]);
    expect(pulled.cards).toEqual([
      '[murmur m' + String(sent.messageId) + ' t' + String(sent.threadId) + ' FYI from alice] build is green  (full: murmur_thread ' + String(sent.threadId) + ' messageId ' + String(sent.messageId) + ')',
    ]);
    expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('delivered');
    expect((await req<FetchPushResult>(bob.client, { type: 'fetch-push', handle: 'bob', limit: 10, cards: 20 })).cards).toEqual([]);
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS * 2);
    expect(fake.calls).toHaveLength(0);
    expect(notificationsOf(alice)).toHaveLength(0);
  });

  it('validates cards and sends a listening adapter no notice for a notify message', async () => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectAdapter(stack, 'bob', 4102);
    await expect(req(alice.client, { type: 'fetch-push', handle: 'alice', limit: 1, cards: -1 })).rejects.toMatchObject({ code: 'bad_request' });
    await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'status ping', kind: 'status' });
    await vi.advanceTimersByTimeAsync(NOTIFY_BATCH_MS * 2);
    expect(notificationsOf(bob)).toHaveLength(0);
  });

  it('searches over the wire with filters and rejects bad input', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const d1 = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'port 9975 for m5936', kind: 'decision' });
    const d2 = await req<SendResult>(alice.client, { type: 'send', threadId: d1.threadId, to: ['bob'], body: 'port 9980 for m5936', kind: 'decision', supersedes: d1.messageId });
    await req<SendResult>(bob.client, { type: 'send', threadId: null, to: ['alice'], body: 'unrelated "quoted" (text)' });
    const found = await req<SearchResult>(bob.client, { type: 'search', query: 'm5936', current: true, kinds: ['decision'], sender: 'alice', threadId: d1.threadId, sinceMs: 0, limit: 5 });
    expect(found.hits.map((h) => h.id)).toEqual([d2.messageId]);
    expect(found.hits[0]).toMatchObject({ kind: 'decision', supersedes: d1.messageId, snippet: 'port 9980 for [m5936]' });
    expect((await req<SearchResult>(bob.client, { type: 'search', query: '"quoted" (' })).hits).toHaveLength(1);
    for (const bad of [{ query: 5 }, { query: '  ' }, { query: 'x', kinds: ['gossip'] }, { query: 'x', limit: 'a' }, { query: 'x', current: 1 }]) {
      await expect(req(bob.client, { type: 'search', ...bad })).rejects.toMatchObject({ code: 'bad_request' });
    }
  });

  it('serves a thread window around a seq and a tail of new messages with recipients', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const first = await req<SendResult>(alice.client, { type: 'send', threadId: null, to: ['bob'], body: 'm0' });
    for (let i = 1; i < 6; i += 1) {
      await req<SendResult>(alice.client, { type: 'send', threadId: first.threadId, to: ['bob'], body: 'm' + String(i) });
    }
    const window = await req<ThreadResult>(bob.client, { type: 'thread', threadId: first.threadId, sinceSeq: null, full: false, around: 3, radius: 1 });
    expect(window.messages.map((m) => m.seq)).toEqual([2, 3, 4]);
    const tail = await req<TailResult>(bob.client, { type: 'tail', afterId: first.messageId, limit: 2 });
    expect(tail.messages.map((m) => [m.seq, m.recipients, m.body])).toEqual([[1, ['bob'], 'm1'], [2, ['bob'], 'm2']]);
    await expect(req(bob.client, { type: 'tail' })).rejects.toMatchObject({ code: 'bad_request' });
  });
});

describe('counting what is served', () => {
  const LONG = 'Plan\n' + 'x'.repeat(MAX_BODY_CHARS + 500);

  const served = (stack: Stack): Record<string, unknown>[] => usageRows(stack.paths.dbPath).served;
  const row = (stack: Stack, handle: string, kind: string): Record<string, unknown> | undefined =>
    served(stack).find((r) => r['handle'] === handle && r['kind'] === kind);
  const native = (client: MurmurClient, handle: string): Promise<unknown> =>
    req(client, { type: 'native-register', handle, socketPath: '/tmp/' + handle + '.sock', token: 't' });
  const send = (from: Peer, to: string, body: string, extra: Record<string, unknown> = {}): Promise<SendResult> =>
    req<SendResult>(from.client, { type: 'send', threadId: null, to: [to], body, ...extra });
  const pull = (peer: Peer, handle: string, extra: Record<string, unknown> = {}): Promise<FetchPushResult> =>
    req<FetchPushResult>(peer.client, { type: 'fetch-push', handle, limit: 5, ...extra });

  // Sends body from alice to bob over one route; returns the text bob got.
  async function pushThrough(route: 'a listening adapter' | 'the native socket' | 'a hook pull', body: string): Promise<{ stack: Stack; messageId: number; text: string }> {
    const fake = fakeNative();
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = route === 'a listening adapter' ? await connectAdapter(stack, 'bob', 7001) : await connectPeer(stack, { handle: 'bob' });
    if (route === 'the native socket') await native(bob.client, 'bob');
    const { messageId } = await send(alice, 'bob', body);
    let text: string;
    if (route === 'a hook pull') {
      text = (await pull(bob, 'bob')).texts[0] as string;
    } else if (route === 'the native socket') {
      text = fake.calls[0]?.text as string;
    } else {
      await settle(() => pushesOf(bob).length === 1, 'push event');
      text = pushesOf(bob)[0]?.payload.text as string;
    }
    return { stack, messageId, text };
  }

  it.each(['a listening adapter', 'the native socket', 'a hook pull'] as const)('counts a push through %s once, with the exact characters', async (route) => {
    const { stack, messageId, text } = await pushThrough(route, LONG);
    const message = stack.store.messageById(messageId)!;
    expect(served(stack)).toContainEqual(
      expect.objectContaining({ handle: 'bob', kind: 'push', count: 1, chars: text.length, own: text.length - message.deliveredBody.length, plain: LONG.length }),
    );
  });

  it('counts a refused push only when a hook hands it over', async () => {
    const fake = fakeNative();
    fake.mode = 'fail';
    const stack = await buildStack(fake.fn);
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await native(bob.client, 'bob');
    await send(alice, 'bob', 'ping');
    expect(row(stack, 'bob', 'push')).toBeUndefined();
    await pull(bob, 'bob');
    expect(row(stack, 'bob', 'push')).toMatchObject({ count: 1 });
  });

  it('still hands a hook pull its text when the count cannot be written', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await send(alice, 'bob', 'ping');
    const write = vi.spyOn(stack.store, 'addServed').mockImplementation(() => {
      throw new Error('database is locked');
    });
    expect((await pull(bob, 'bob')).texts[0]).toContain('ping');
    expect(write).toHaveBeenCalled();
  });

  it.each([
    ['a short first line', LONG, 'Plan'.length],
    ['a first line longer than the card shows', 'y'.repeat(FIRST_LINE_MAX + 30) + '\nrest', FIRST_LINE_MAX],
  ])('counts a card with %s against the full message', async (_n, body, shown) => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await send(alice, 'bob', body, { kind: 'status' });
    const card = (await pull(bob, 'bob', { limit: 0, cards: 5 })).cards?.[0] as string;
    expect(row(stack, 'bob', 'card')).toMatchObject({ count: 1, chars: card.length, own: card.length - shown, plain: body.length });
  });

  it.each([
    ['accepted by the native socket', false, 'ok', 1],
    ['refused by the native socket', false, 'fail', 0],
    ['written to a listening adapter', true, 'ok', 1],
  ] as const)('counts a notice %s', async (_n, listening, mode, count) => {
    fakeWaitWindow();
    const fake = fakeNative();
    const stack = await buildStack(fake.fn);
    const alice = listening ? await connectAdapter(stack, 'alice', 7002) : await connectPeer(stack, { handle: 'alice' });
    if (!listening) await native(alice.client, 'alice');
    const bob = await connectPeer(stack, { handle: 'bob' });
    await send(alice, 'bob', 'ping');
    fake.mode = mode;
    await pull(bob, 'bob');
    await advanceUntil(() => fake.calls.length + notificationsOf(alice).length === 1, 'the notice');
    await yieldTurn();
    const text = listening ? noticeText(notificationsOf(alice)[0]?.payload ?? []) : (fake.calls[0]?.text as string);
    const rows = served(stack).filter((r) => r['kind'] === 'notice');
    expect(rows).toEqual(count === 0 ? [] : [expect.objectContaining({ handle: 'alice', count, chars: text.length, own: text.length, plain: 0 })]);
  });

  it.each([
    ['the first lines', false],
    ['one message and its replies', true],
  ])('sets a lookup of %s against the last messages in full', async (_n, one) => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const { threadId, messageId } = await send(alice, 'bob', LONG);
    for (const body of ['two', 'three']) await send(alice, 'bob', body, { threadId });
    const result = await req<ThreadResult>(bob.client, { type: 'thread', threadId, sinceSeq: null, full: false, ...(one ? { messageId } : {}) });
    expect(row(stack, 'bob', 'lookup')).toMatchObject({
      count: 1, own: 0, chars: JSON.stringify(result).length, plain: JSON.stringify(stack.core.threadView(threadId, null, true)).length,
    });
  });

  it.each([
    ['read', { type: 'read', ids: [1] }],
    ['read', { type: 'inbox', unreadOnly: false }],
    ['read', { type: 'collect', threadId: 1 }],
    ['result', { type: 'ack', ids: [1] }],
    ['result', { type: 'reply', messageId: 1, body: 'ok' }],
    ['result', { type: 'send', threadId: null, to: ['alice'], body: 'hi' }],
    ['read', { type: 'threads' }],
    ['read', { type: 'search', query: 'ping' }],
    ['result', { type: 'status' }],
    ['result', { type: 'groups', action: 'list' }],
  ])('counts a %s answer to %o', async (kind, msg) => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await send(alice, 'bob', 'ping?');
    const chars = JSON.stringify(await req(bob.client, msg)).length;
    expect(served(stack).filter((r) => r['handle'] === 'bob')).toEqual([
      expect.objectContaining({ kind, count: 1, chars, own: kind === 'result' ? chars : 0, plain: kind === 'read' ? chars : 0 }),
    ]);
  });

  it.each([
    ['at once', 'ok'],
    ['when the reply lands', 'ok'],
    ['on timeout', 'ok'],
    ['at once', LONG],
    ['when the reply lands', LONG],
  ] as const)('counts a wait answered %s against its replies in full (%#)', async (when, body) => {
    fakeWaitWindow();
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const { threadId, messageId } = await send(alice, 'bob', 'ping?');
    const reply = (): Promise<unknown> => req(bob.client, { type: 'reply', messageId, body });
    if (when === 'at once') await reply();
    const waiting = req<WaitResult>(alice.client, { type: 'wait', threadId, until: 'all_replied', timeoutMs: 1000 });
    await req(alice.client, { type: 'status' });
    if (when === 'when the reply lands') await reply();
    if (when === 'on timeout') await vi.advanceTimersByTimeAsync(1000);
    const result = await waiting;
    const chars = JSON.stringify(result).length;
    const plain = JSON.stringify({ ...result, replies: result.replies.map((r) => ({ ...r, body })) }).length;
    if (body === LONG) expect(plain).toBeGreaterThan(chars);
    expect(row(stack, 'alice', 'read')).toMatchObject({ count: 1, chars, own: 0, plain });
  });

  it('does not count what the owner reads', async () => {
    const stack = await buildStack();
    addOwner(stack);
    stack.core.register({ handle: 'alice' });
    const { threadId } = stack.core.send('alice', { threadId: null, to: ['boss'], body: 'report' }).result;
    const owner = await connectPeer(stack);
    await req(owner.client, { type: 'register', clientKind: 'cli', owner: true });
    await req(owner.client, { type: 'thread', threadId, sinceSeq: null, full: true });
    await req(owner.client, { type: 'search', query: 'report' });
    await req(owner.client, { type: 'status' });
    expect(served(stack)).toEqual([]);
  });

  it('counts nothing on the connection of an export, and as before on the others of its session', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const { threadId } = await send(alice, 'bob', 'ping?');
    const exporting = await connectPeer(stack);
    await req(exporting.client, { type: 'register', clientKind: 'cli', handle: 'bob', export: true });
    for (const msg of [{ type: 'thread', threadId, sinceSeq: -1, full: true }, { type: 'threads' }, { type: 'status' },
      { type: 'groups', action: 'list' }, { type: 'search', query: 'ping' }]) await req(exporting.client, msg);
    expect(served(stack).filter((r) => r['handle'] === 'bob')).toEqual([]);
    await req(bob.client, { type: 'status' });
    // Said again without the field, the connection counts like any other.
    await req(exporting.client, { type: 'register', clientKind: 'cli', handle: 'bob' });
    await req(exporting.client, { type: 'status' });
    expect(row(stack, 'bob', 'result')).toMatchObject({ count: 2 });
  });

  it('refuses an export mark that is not a boolean', async () => {
    const stack = await buildStack();
    const peer = await connectPeer(stack);
    await expect(req(peer.client, { type: 'register', clientKind: 'cli', handle: 'bob', export: 'yes' }))
      .rejects.toMatchObject({ code: 'bad_request' });
  });

  it('counts no notice written to a connection marked as an export', async () => {
    fakeWaitWindow();
    const stack = await buildStack(fakeNative().fn);
    const alice = await connectAdapter(stack, 'alice', 7002);
    await req(alice.client, { type: 'register', clientKind: 'adapter', handle: 'alice', listen: true, export: true });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await send(alice, 'bob', 'ping');
    await pull(bob, 'bob');
    await advanceUntil(() => notificationsOf(alice).length === 1, 'the notice');
    await yieldTurn();
    expect(served(stack).filter((r) => r['handle'] === 'alice')).toEqual([]);
  });

  it('counts nothing for a session that left before its answer', async () => {
    let release!: (result: NativeSendResult) => void;
    const gate = new Promise<NativeSendResult>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const stack = await buildStack(() => {
      calls += 1;
      return gate;
    });
    const alice = await connectPeer(stack, { handle: 'alice' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    await native(bob.client, 'bob');
    const pending = send(alice, 'bob', 'ping').catch(() => {});
    await settle(() => calls === 1, 'native push started');
    const presence = async (): Promise<string | undefined> => (await statusOf(bob.client)).peers.find((p) => p.handle === 'alice')?.presence;
    expect(await presence()).toBe('online');
    alice.client.close();
    await pending;
    await settle(async () => (await presence()) !== 'online', 'alice gone');
    release({ ok: true, error: null });
    await settle(() => row(stack, 'bob', 'push') !== undefined, 'the push');
    await yieldTurn();
    expect(row(stack, 'alice', 'result')).toBeUndefined();
  });
});

describe('usage reports', () => {
  const DAY = { day: '2026-12-22', fresh: 12, cached: 90, intro: 3 };
  const REPORT = { record: 'cli-7', model: 'opus', days: [DAY] };
  const spent = (stack: Stack): Record<string, unknown>[] => usageRows(stack.paths.dbPath).spent;

  // A session's own MCP server, registered before any hook ran, and the
  // connection its hooks announce on.
  async function setup(client = 'claude'): Promise<{ stack: Stack; mcp: Peer; hook: Peer }> {
    const stack = await buildStack();
    const mcp = await connectPeer(stack);
    await req(mcp.client, { type: 'register', clientKind: 'mcp', host: hostRef(stack, 7), client });
    return { stack, mcp, hook: await connectPeer(stack) };
  }

  it('tells a session where its own record is once a hook announced it, and creates nothing before', async () => {
    const { stack, mcp, hook } = await setup();
    expect(await req(mcp.client, { type: 'usage' })).toEqual({ record: null });
    expect(stack.store.listSessions()).toEqual([]);
    await announce(stack, hook, 7, { transcriptPath: '/tmp/r7.jsonl' });
    await announce(stack, hook, 8, { transcriptPath: '/tmp/r8.jsonl' });
    expect(await req(mcp.client, { type: 'usage' })).toEqual({ record: { id: 'cli-7', client: 'claude', path: '/tmp/r7.jsonl' } });
  });

  it("names the session's own client", async () => {
    const { stack, mcp, hook } = await setup('codex');
    await announce(stack, hook, 7, { client: 'codex', transcriptPath: '/tmp/r7.jsonl' });
    expect(await req(mcp.client, { type: 'usage' })).toEqual({ record: { id: 'cli-7', client: 'codex', path: '/tmp/r7.jsonl' } });
  });

  it.each([
    ['no CLI id', { cliSessionId: null, transcriptPath: '/tmp/r7.jsonl' }],
    ['no path', {}],
  ])('names no record for a session with %s', async (_n, extra) => {
    const { stack, mcp, hook } = await setup();
    await announce(stack, hook, 7, extra);
    expect(await req(mcp.client, { type: 'usage' })).toEqual({ record: null });
  });

  it('names no record on a connection without a host', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    expect(await req(alice.client, { type: 'usage' })).toEqual({ record: null });
  });

  it('stores a report under the session that sent it and answers the question with it', async () => {
    const { stack, mcp, hook } = await setup();
    const { handle } = await announce(stack, hook, 7, { transcriptPath: '/tmp/r7.jsonl' });
    expect(await req(mcp.client, { type: 'usage', report: REPORT })).toEqual({ record: { id: 'cli-7', client: 'claude', path: '/tmp/r7.jsonl' } });
    expect(spent(stack)).toEqual([{ ...DAY, record: 'cli-7', handle, model: 'opus' }]);
  });

  it('says in the detailed status how full a session is and how often it was compacted, only where its record says', async () => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const shown = async (): Promise<unknown> => {
      const { peers } = await req<StatusResult>(alice.client, { type: 'status', live: true, detail: true });
      const { context, compactions } = peers.find((p) => p.handle === 'alice')!;
      return [context, compactions];
    };
    await req(alice.client, { type: 'usage', report: REPORT });
    expect(await shown()).toEqual([undefined, undefined]);
    await req(alice.client, { type: 'usage', report: { ...REPORT, days: [{ ...DAY, compactions: 2 }], context: 5000 } });
    await req(alice.client, { type: 'usage', report: { ...REPORT, days: [{ ...DAY, day: '2026-12-23', compactions: 1 }], context: 900 } });
    expect(await shown()).toEqual([900, 3]);
    stack.store.renamePeer('alice', 'alex');
    expect(stack.store.contextOf('alex')).toEqual({ context: 900, compactions: 3 });
    stack.store.upsertPeer('bo', null, null, false, 1);
    stack.store.mergePeer('alex', 'bo');
    expect([stack.store.contextOf('bo'), stack.store.contextOf('alex')]).toEqual([{ context: 900, compactions: 3 }, null]);
  });

  it('stores a report that arrives after the session ended', async () => {
    const { stack, mcp, hook } = await setup();
    const { handle } = await announce(stack, hook, 7);
    await announce(stack, hook, 7, { event: 'session-end' });
    await req(mcp.client, { type: 'usage', report: REPORT });
    expect(spent(stack)).toEqual([{ ...DAY, record: 'cli-7', handle, model: 'opus' }]);
  });

  it.each([
    ['the longest record id and model', { record: 'r'.repeat(200), model: 'm'.repeat(200) }, 1],
    ['no model and zero counts', { model: null, days: [{ ...DAY, fresh: 0, cached: 0, intro: 0 }] }, 1],
    ['no days', { days: [] }, 0],
  ])('takes a report with %s', async (_n, patch, rows) => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    await req(alice.client, { type: 'usage', report: { ...REPORT, ...patch } });
    expect(spent(stack)).toHaveLength(rows);
  });

  it.each([
    ['nothing in it', null, 'report must be an object'],
    ['no record', { record: '' }, 'record must be 1 to 200 characters'],
    ['a long record id', { record: 'r'.repeat(201) }, 'record must be 1 to 200 characters'],
    ['a record id that is not text', { record: 7 }, 'record must be a string'],
    ['a model that is not text', { model: 4 }, 'model must be a string'],
    ['a long model', { model: 'm'.repeat(201) }, 'model must be at most 200 characters'],
    ['days that are not a list', { days: 'x' }, 'days must be an array'],
    ['a day entry that is not an object', { days: [7] }, 'days entry must be an object'],
    ['a day that is not a day', { days: [{ ...DAY, day: 'today' }] }, 'day must be YYYY-MM-DD'],
    ['a 30th of February', { days: [{ ...DAY, day: '2026-02-30' }] }, 'day must be YYYY-MM-DD'],
    ['a 13th month', { days: [{ ...DAY, day: '2026-13-01' }] }, 'day must be YYYY-MM-DD'],
    ['a count over a trillion', { days: [{ ...DAY, fresh: 1_000_000_000_001 }] }, 'fresh must be at most 1000000000000'],
    ['a negative count', { days: [{ ...DAY, fresh: -1 }] }, 'fresh must be a non-negative integer'],
    ['a fraction', { days: [{ ...DAY, cached: 0.5 }] }, 'cached must be a non-negative integer'],
    ['an unsafe integer', { days: [{ ...DAY, intro: 2 ** 53 }] }, 'intro must be a non-negative integer'],
    ['a negative compaction count', { days: [{ ...DAY, compactions: -1 }] }, 'compactions must be a non-negative integer'],
    ['a context that is not whole', { context: 1.5 }, 'context must be a non-negative integer of at most 1000000000000'],
    ['a context below zero', { context: -1 }, 'context must be a non-negative integer of at most 1000000000000'],
    ['a context over a trillion', { context: 1_000_000_000_001 }, 'context must be a non-negative integer of at most 1000000000000'],
    ['a wrong second day', { days: [DAY, { ...DAY, day: '2026-12-23', fresh: '1' }] }, 'fresh must be a number'],
  ])('refuses a report with %s and stores nothing', async (_n, patch, message) => {
    const stack = await buildStack();
    const alice = await connectPeer(stack, { handle: 'alice' });
    const report = patch === null ? null : { ...REPORT, ...patch };
    await expect(req(alice.client, { type: 'usage', report })).rejects.toMatchObject({ code: 'bad_request', message });
    expect(spent(stack)).toEqual([]);
  });

  it('refuses a report from a session no hook announced, and creates nothing', async () => {
    const { stack, mcp } = await setup();
    await expect(req(mcp.client, { type: 'usage', report: REPORT })).rejects.toMatchObject({ code: 'bad_request', message: 'report needs a session connection' });
    expect(stack.store.listSessions()).toEqual([]);
    expect(spent(stack)).toEqual([]);
  });

  it('refuses a report from the owner', async () => {
    const stack = await buildStack();
    addOwner(stack);
    const owner = await connectPeer(stack);
    await req(owner.client, { type: 'register', clientKind: 'cli', owner: true });
    await expect(req(owner.client, { type: 'usage', report: REPORT })).rejects.toMatchObject({ code: 'bad_request', message: 'report needs a session connection' });
    expect(spent(stack)).toEqual([]);
  });
});

async function connectOwner(stack: Stack): Promise<Peer> {
  addOwner(stack);
  const owner = await connectPeer(stack);
  await req(owner.client, { type: 'register', clientKind: 'cli', owner: true });
  return owner;
}

// A session whose process is gone and whose connection is closed.
async function offlineSession(stack: Stack, handle: string, pid: number, extra: Record<string, unknown> = {}): Promise<void> {
  const hook = await connectPeer(stack);
  await announce(stack, hook, pid, { handle, ...extra });
  hook.client.close();
  stack.proc.delete(pid);
}

describe('what the owner does to sessions', () => {
  const peerReq = <T>(owner: Peer, msg: Record<string, unknown>): Promise<T> => req<T>(owner.client, { type: 'peer', ...msg });

  it('renames a running session: its connection, waits and history follow, and nothing it says renames it back', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectAdapter(stack, 'alpha', 5300);
    const host = hostRef(stack, 5301);
    const hook = await connectPeer(stack);
    // handle stands for MURMUR_HANDLE, sent again with every event; title is the CLI's own.
    const event = { type: 'session', client: 'claude', cliSessionId: 'c-5301', host, handle: 'beta', title: 'Beta Work' };
    await req<SessionResult>(hook.client, { ...event, event: 'session-start' });
    const mcp = await connectPeer(stack);
    const named = { type: 'register', clientKind: 'mcp', host, client: 'claude' };
    await req(mcp.client, named);
    const asked = await req<SendResult>(mcp.client, { type: 'send', threadId: null, to: ['alpha'], body: 'before the rename' });
    const ask = await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['beta'], body: 'ask beta', newThread: true });
    const waiting = req<WaitResult>(alpha.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 20000 });
    await yieldTurn();
    await expect(peerReq(owner, { action: 'rename', handle: 'beta', to: 'gamma' })).resolves.toEqual({ handle: 'gamma' });
    expect((await req<ReplyResult>(alpha.client, { type: 'reply', messageId: asked.messageId, body: 'late answer' })).recipients).toEqual(['gamma']);
    await req<ReplyResult>(mcp.client, { type: 'reply', messageId: ask.messageId, body: 'done' });
    const result = await waiting;
    expect(result).toMatchObject({ conditionMet: true, matrix: [{ recipient: 'gamma', state: 'replied' }] });
    expect(senderOf(stack, ask.threadId)).toEqual(['alpha', 'gamma']);
    expect((await req<SessionResult>(hook.client, { ...event, event: 'prompt' })).handle).toBe('gamma');
    // The MCP server reconnecting with its old MURMUR_HANDLE is refused, so it registers without it.
    const again = await connectPeer(stack);
    await expect(req(again.client, { ...named, handle: 'beta' })).rejects.toMatchObject({ code: 'bad_request', message: 'the owner renamed this session from beta' });
    await expect(req<RegisterResult>(again.client, named)).resolves.toMatchObject({ handle: 'gamma' });
    // An adapter that still remembers the old name gets the cards of the new one.
    await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['gamma'], body: 'note', kind: 'fyi' });
    const pulled = await req<FetchPushResult>(hook.client, { type: 'fetch-push', handle: 'beta', limit: 0, cards: 5 });
    expect(pulled.cards?.join()).toContain('note');
    // Also after a second rename: an adapter may not have read a name since it joined.
    await peerReq(owner, { action: 'rename', handle: 'gamma', to: 'delta' });
    await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['delta'], body: 'second note', kind: 'fyi' });
    expect((await req<FetchPushResult>(hook.client, { type: 'fetch-push', handle: 'beta', limit: 0, cards: 5 })).cards?.join()).toContain('second note');
    await peerReq(owner, { action: 'rename', handle: 'delta', to: 'gamma' });
    // Back to the old name is the owner's to decide, and then it may be claimed again.
    await peerReq(owner, { action: 'rename', handle: 'gamma', to: 'beta' });
    expect((await req<SessionResult>(hook.client, { ...event, event: 'stop' })).handle).toBe('beta');
  });

  it('renames the owner, whose dashboard connection stays the dashboard under the new name', async () => {
    const stack = await buildStack();
    addOwner(stack, 'sam');
    const page = await connectPeer(stack);
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    await connectPeer(stack, { handle: 'alpha' });
    await expect(peerReq(page, { action: 'rename', handle: 'sam', to: 'alex' })).resolves.toEqual({ handle: 'alex' });
    const sent = await req<SendResult>(page.client, { type: 'send', threadId: null, to: ['alpha'], body: 'still me' });
    expect(stack.store.messageById(sent.messageId)).toMatchObject({ sender: 'alex', ownerBy: 'dashboard' });
  });

  it('forgets that a session was displaced once the owner names it', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await offlineSession(stack, 'beta', 5302);
    const row = stack.store.sessionsForHandle('beta')[0]!;
    stack.store.updateSession(row.id, { displacedFrom: 'delta' });
    // Another session lost this very name and waits to go back to it.
    await offlineSession(stack, 'stand-in', 5321);
    stack.store.updateSession(stack.store.sessionsForHandle('stand-in')[0]!.id, { displacedFrom: 'beta' });
    await peerReq(owner, { action: 'rename', handle: 'beta', to: 'gamma' });
    expect(stack.store.sessionsForHandle('stand-in')[0]?.displacedFrom).toBeNull();
    expect(stack.store.sessionById(row.id)).toMatchObject({ handle: 'gamma', pinned: true, displacedFrom: null });
  });

  it('sends the owner stamp of a typed-in session under its new name', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await connectAdapter(stack, 'typed-in', 5303);
    await connectAdapter(stack, 'target', 5304);
    const cli = await connectPeer(stack);
    await req(cli.client, { type: 'register', clientKind: 'cli', owner: true, ancestors: [5303] });
    await peerReq(owner, { action: 'rename', handle: 'typed-in', to: 'renamed' });
    expect((await req<SendResult>(cli.client, { type: 'send', threadId: null, to: ['target'], body: 'hi' })).via).toBe('renamed');
  });

  it.each([
    ['rename', 'to a live session', { handle: 'idle-one', to: 'live-one' }, 'taken by a live session or the owner'],
    ['rename', 'to the owner', { handle: 'idle-one', to: 'boss' }, 'taken by a live session or the owner'],
    ['rename', 'to an offline session', { handle: 'live-one', to: 'idle-one' }, 'already exists: merge'],
    ['rename', 'to a name with a space', { handle: 'idle-one', to: 'two words' }, 'invalid handle'],
    ['rename', 'an unknown session', { handle: 'ghost', to: 'other' }, 'unknown handle: ghost'],
    ['role', 'nobody', { role: 'x' }, 'handle required'],
    ['merge', 'into a live session', { handle: 'idle-one', into: 'live-one' }, 'is live'],
    ['merge', 'into the owner', { handle: 'idle-one', into: 'boss' }, 'the owner is not a session'],
    ['merge', 'into itself', { handle: 'idle-one', into: 'idle-one' }, 'two different sessions'],
    ['merge', 'into nothing', { handle: 'idle-one', into: 'ghost' }, 'unknown handle: ghost'],
    ['clear', 'the owner', { handles: ['boss'] }, 'the owner is not a session'],
    ['archive', 'an unknown session', { handles: ['idle-one', 'ghost'] }, 'unknown handle: ghost'],
  ])('refuses to %s %s', async (action, _what, args, message) => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await connectAdapter(stack, 'live-one', 5305);
    await offlineSession(stack, 'idle-one', 5306);
    await expect(peerReq(owner, { action, ...args })).rejects.toMatchObject({ message: expect.stringContaining(message) });
    expect(stack.store.listPeers().map((p) => [p.handle, p.archivedAt])).toEqual([['boss', null], ['idle-one', null], ['live-one', null]]);
  });

  it('keeps the same name without complaint', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await offlineSession(stack, 'idle-one', 5307);
    await expect(peerReq(owner, { action: 'rename', handle: 'idle-one', to: 'idle-one' })).resolves.toEqual({ handle: 'idle-one' });
  });

  it('merges a running session into an offline one, with groups, messages and usage', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await offlineSession(stack, 'old', 5310, { native: { socketPath: '/tmp/gone.sock', token: 'x' } });
    const host = hostRef(stack, 5311);
    const hook = await connectPeer(stack);
    const event = { type: 'session', client: 'claude', cliSessionId: 'c-5311', host, title: 'Fresh Start' };
    await req(hook.client, { ...event, event: 'session-start' });
    const mcp = await connectPeer(stack);
    await req(mcp.client, { type: 'register', clientKind: 'mcp', host, client: 'claude' });
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await req(alpha.client, { type: 'groups', action: 'create', name: 'crew' });
    await req(alpha.client, { type: 'groups', action: 'add', name: 'crew', members: ['fresh-start', 'alpha'] });
    const ask = await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['fresh-start'], body: 'ask' });
    stack.store.addServed({ day: '2026-01-01', handle: 'fresh-start', kind: 'read', chars: 4, own: 1, plain: 4 });
    const waiting = req<WaitResult>(alpha.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 20000 });
    await yieldTurn();
    stack.store.setArchived(['old'], 1);
    await expect(peerReq(owner, { action: 'merge', handle: 'fresh-start', into: 'old' })).resolves.toEqual({ handle: 'old' });
    expect(stack.store.getPeer('fresh-start')).toBeNull();
    expect(stack.store.getPeer('old')).toMatchObject({ archivedAt: null });
    expect(stack.store.getNativeTransport('old')).toBeNull();
    expect(stack.store.listGroups()[0]?.members).toContain('old');
    expect(usageRows(stack.paths.dbPath).served.map((r) => r.handle)).toContain('old');
    await req<ReplyResult>(mcp.client, { type: 'reply', messageId: ask.messageId, body: 'from the merged one' });
    expect((await waiting).matrix).toMatchObject([{ recipient: 'old', state: 'replied' }]);
    // Neither the title nor a later event takes it back.
    expect((await req<SessionResult>(hook.client, { ...event, event: 'prompt' })).handle).toBe('old');
  });

  it('ends a wait that a merge satisfies', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await offlineSession(stack, 'old', 5322);
    const neu = await connectAdapter(stack, 'neu', 5323);
    const sender = await connectPeer(stack, { handle: 'sender' });
    const ask = await req<SendResult>(sender.client, { type: 'send', threadId: null, to: ['old', 'neu'], body: 'both of you' });
    await req(neu.client, { type: 'reply', messageId: ask.messageId, body: 'here' });
    const waiting = req<WaitResult>(sender.client, { type: 'wait', threadId: ask.threadId, until: 'all_replied', timeoutMs: 20000 });
    await yieldTurn();
    await yieldTurn();
    await peerReq(owner, { action: 'merge', handle: 'neu', into: 'old' });
    expect(await waiting).toMatchObject({ conditionMet: true, matrix: [{ recipient: 'old', state: 'replied' }] });
  });

  // Every wake the broker asks for, by name; answer decides how each one ends.
  function wakes(answer: (handle: string) => Promise<boolean>): { calls: string[]; wake: BrokerOptions['wake'] } {
    const calls: string[] = [];
    return { calls, wake: (session) => { calls.push(session.handle); return answer(session.handle); } };
  }

  it.each([
    ['rename', { handle: 'idle-one', to: 'new-name' }, 'new-name'],
    ['merge', { handle: 'idle-one', into: 'old' }, 'old'],
  ])('wakes an idle session with what waits for it after a %s', async (action, args, name) => {
    let up = false;
    const { calls, wake } = wakes(async () => up);
    const stack = await buildStack(undefined, { wake });
    const owner = await connectOwner(stack);
    await offlineSession(stack, 'old', 5324);
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5325, { handle: 'idle-one' });
    const sender = await connectPeer(stack, { handle: 'sender' });
    const sent = await req<SendResult>(sender.client, { type: 'send', threadId: null, to: [action === 'merge' ? 'old' : 'idle-one'], body: 'waiting' });
    calls.length = 0;
    up = true;
    await peerReq(owner, { action, ...args });
    await settle(() => stack.store.getDeliveries(sent.messageId)[0]?.state === 'sent', 'woken');
    expect(calls).toEqual([name]);
  });

  it('wakes nobody for renaming a session that is not running', async () => {
    const { calls, wake } = wakes(async () => false);
    const stack = await buildStack(undefined, { wake });
    const owner = await connectOwner(stack);
    await offlineSession(stack, 'gone', 5326);
    const sender = await connectPeer(stack, { handle: 'sender' });
    await req(sender.client, { type: 'send', threadId: null, to: ['gone'], body: 'waiting' });
    calls.length = 0;
    await peerReq(owner, { action: 'rename', handle: 'gone', to: 'still-gone' });
    expect(calls).toEqual([]);
  });

  it.each([
    ['a later recipient, by the owner', 'qq', 'owner', ['pp', 'renamed']],
    ['the one being woken, by the owner', 'pp', 'owner', ['pp', 'qq']],
    ['the one being woken, by its title', 'pp', 'title', ['pp', 'qq']],
  ])('wakes each once when a send is still pushing and one is renamed: %s', async (_what, renamed, how, woken) => {
    let release: (value: boolean) => void = () => {};
    let held = true;
    const { calls, wake } = wakes((handle) => (handle === 'pp' && held ? new Promise<boolean>((resolve) => (release = resolve)) : Promise.resolve(true)));
    const stack = await buildStack(undefined, { wake });
    const owner = await connectOwner(stack);
    const hook = await connectPeer(stack);
    await announce(stack, hook, 5327, { handle: 'qq' });
    const second = await connectPeer(stack);
    await announce(stack, second, 5328);
    // pp is named by its session start, without a pin, so a title can move it.
    await peerReq(owner, { action: 'rename', handle: 'claude', to: 'pp' });
    stack.store.updateSession(stack.store.sessionsForHandle('pp')[0]!.id, { pinned: 0 });
    const sender = await connectPeer(stack, { handle: 'sender' });
    const sending = req<SendResult>(sender.client, { type: 'send', threadId: null, to: ['pp', 'qq'], body: 'both' });
    await settle(() => calls.length === 1, 'first wake under way');
    if (how === 'owner') {
      await peerReq(owner, { action: 'rename', handle: renamed, to: 'renamed' });
    } else {
      await announce(stack, second, 5328, { event: 'prompt', title: 'Renamed' });
    }
    held = false;
    release(true);
    const sent = await sending;
    const names = ['pp', 'qq'].map((h) => (h === renamed ? 'renamed' : h));
    await settle(() => stack.store.getDeliveries(sent.messageId).every((d) => d.state === 'sent'), 'all sent');
    expect(stack.store.getDeliveries(sent.messageId).map((d) => d.recipient).sort()).toEqual([...names].sort());
    expect(calls).toEqual(woken);
  });

  it('sets and clears a role', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await offlineSession(stack, 'alpha', 5312);
    await expect(peerReq(owner, { action: 'role', handle: 'alpha', role: ' reviewer ' })).resolves.toEqual({ handle: 'alpha' });
    expect(stack.store.getPeer('alpha')?.role).toBe('reviewer');
    await peerReq(owner, { action: 'role', handle: 'alpha', role: '' });
    expect(stack.store.getPeer('alpha')?.role).toBeNull();
  });

  it.each(['rename', 'merge', 'role', 'clear', 'archive', 'unarchive'])('%s is for the owner only', async (action) => {
    const stack = await buildStack();
    addOwner(stack);
    const live = await connectAdapter(stack, 'alpha', 5313);
    const anonymous = await connectPeer(stack);
    for (const peer of [live, anonymous]) {
      await expect(req(peer.client, { type: 'peer', action, handle: 'alpha', handles: ['alpha'], to: 'b', into: 'b', role: 'r' })).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner manages sessions' });
    }
  });

  it('clears what waits for a session, and only for it', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await offlineSession(stack, 'beta', 5314);
    await offlineSession(stack, 'gamma', 5315);
    const sent = await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['beta', 'gamma'], body: 'both' });
    await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['beta'], body: 'note', kind: 'fyi' });
    await expect(peerReq(owner, { action: 'clear', handles: ['beta'] })).resolves.toEqual({ cleared: 2 });
    expect(stack.store.getDeliveries(sent.messageId).map((d) => [d.recipient, d.state])).toEqual([['beta', 'acknowledged'], ['gamma', 'queued']]);
    expect(stack.store.backlog('beta')).toBe(0);
    await expect(peerReq(owner, { action: 'clear', handles: ['beta'] })).resolves.toEqual({ cleared: 0 });
  });

  it('archives several at once and leaves the live one out', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await connectAdapter(stack, 'running', 5316);
    await connectPeer(stack, { handle: 'connected' });
    await offlineSession(stack, 'gone', 5317);
    await offlineSession(stack, 'left', 5318);
    const all = ['running', 'connected', 'gone', 'left'];
    await expect(peerReq(owner, { action: 'archive', handles: all })).resolves.toEqual({ handles: ['gone', 'left'] });
    await expect(peerReq(owner, { action: 'archive', handles: all })).resolves.toEqual({ handles: [] });
    await expect(peerReq(owner, { action: 'unarchive', handles: all })).resolves.toEqual({ handles: ['gone', 'left'] });
    expect(stack.core.archived('gone')).toBe(false);
  });

  it.each([
    ['its session returns', 'session'],
    ['its connection returns', 'register'],
    ['a lifecycle hook speaks for it', 'hook'],
    ['someone names it', 'send'],
    ['a reply reaches it', 'reply'],
  ])('an archived session is back when %s', async (_what, how) => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    const early = await connectPeer(stack, { handle: 'beta' });
    const asked = await req<SendResult>(early.client, { type: 'send', threadId: null, to: ['alpha'], body: 'ask' });
    early.client.close();
    await settle(() => !stack.core.hasTools('beta'), 'beta gone');
    await peerReq(owner, { action: 'archive', handles: ['beta'] });
    expect(stack.core.archived('beta')).toBe(true);
    const other = await connectPeer(stack);
    const back: Record<string, () => Promise<unknown>> = {
      session: () => announce(stack, other, 5319, { handle: 'beta' }),
      register: () => req(other.client, { type: 'register', clientKind: 'cli', handle: 'beta' }),
      hook: () => req(other.client, { type: 'hook', event: 'prompt', handle: 'beta' }),
      send: () => req(alpha.client, { type: 'send', threadId: null, to: ['beta'], body: 'named' }),
      reply: () => req(alpha.client, { type: 'reply', messageId: asked.messageId, body: 'answer' }),
    };
    await back[how]!();
    expect(stack.store.getPeer('beta')?.archivedAt).toBeNull();
  });

  it('a late goodbye does not bring an archived session back', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    await offlineSession(stack, 'beta', 5320);
    await peerReq(owner, { action: 'archive', handles: ['beta'] });
    const hook = await connectPeer(stack);
    await req(hook.client, { type: 'session', event: 'session-end', client: 'claude', cliSessionId: 'cli-5320', host: { hostPid: 5320, hostStart: HOST_START } });
    expect(stack.core.archived('beta')).toBe(true);
  });
});

describe('what the groups and sessions pages ask for, over the wire', () => {
  it('says which of the owner\'s unread messages wait for an answer, the newest of each thread', async () => {
    const stack = await buildStack();
    addOwner(stack);
    const page = await connectPeer(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    await connectPeer(stack, { handle: 'beta' });
    const ask = (threadId: number | null, kind = 'question'): Promise<SendResult> =>
      req<SendResult>(alpha.client, { type: 'send', threadId, to: ['boss', 'beta'], body: 'which port? ' + kind, kind, newThread: threadId === null });
    const first = await ask(null);
    const newer = await ask(first.threadId, 'blocker');
    await ask(first.threadId, 'fyi');
    const other = await ask(null, 'action');
    const inbox = (): Promise<InboxResult> => req<InboxResult>(page.client, { type: 'inbox', unreadOnly: true });
    const waits = (sent: SendResult): object => ({ conversation: sent.threadId, id: sent.messageId });
    expect((await inbox()).waits).toEqual([waits(newer), waits(other)]);
    await req(page.client, { type: 'read', ids: [newer.messageId] });
    await req(page.client, { type: 'ack', ids: [newer.messageId] });
    await req(page.client, { type: 'thread-update', threadId: other.threadId, archived: true });
    expect(await inbox()).toMatchObject({ waits: [waits(first)], unreadTotal: 3 });
  });

  it('says the group and name of each inbox thread to the dashboard alone', async () => {
    const stack = await buildStack();
    const command = await connectOwner(stack);
    const page = await connectPeer(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    const beta = await connectPeer(stack, { handle: 'beta' });
    await req(command.client, { type: 'groups', action: 'create', name: 'crew', members: ['alpha', 'beta'] });
    await req(alpha.client, { type: 'send', threadId: null, to: ['@crew'], body: 'ship it?', topic: 'releases' });
    await req(alpha.client, { type: 'send', threadId: null, to: ['beta'], body: 'got a minute?' });
    const owner = stack.store.listPeers().find((p) => p.isOwner)!.handle;
    await req(alpha.client, { type: 'send', threadId: null, to: [owner], body: 'which port?' });
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    const ask = async (from: Peer, handle: string): Promise<string> => JSON.stringify(await req(from.client, { type: 'inbox', unreadOnly: true, handle }));
    const plain = JSON.stringify(stack.core.inbox('beta', true, true));
    expect(JSON.parse(await ask(page, 'beta'))).not.toHaveProperty('waits');
    expect(await ask(beta, 'beta')).toBe(JSON.stringify(stack.core.inbox('beta', true)));
    expect(await ask(command, 'beta')).toBe(plain);
    expect((JSON.parse(await ask(page, 'beta')) as InboxResult).upTo).toBe(stack.store.newestMessageId());
    expect((JSON.parse(await ask(page, 'beta')) as InboxResult).threads).toEqual(
      (JSON.parse(plain) as InboxResult).threads.map((t) => (t.messages[0]!.firstLine === 'ship it?'
        ? { ...t, group: 'crew', name: 'releases', label: 'releases' }
        : { ...t, group: 'crew', name: null, general: true, label: 'General: alpha, beta' })));
    expect((JSON.parse(await ask(page, owner)) as InboxResult).threads).toMatchObject([{ direct: 'alpha', label: 'Direct: alpha' }]);
    expect(owner).not.toBe('beta');
  });

  it('manages groups and reads details, inbox and group search only when asked', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await connectPeer(stack, { handle: 'beta' });
    const groups = <T = GroupsResult[]>(msg: Record<string, unknown>): Promise<T> => req<T>(owner.client, { type: 'groups', ...msg });
    await groups({ action: 'create', name: 'crew', members: ['alpha', 'beta'] });
    const sent = await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['@crew'], body: 'use tabs', kind: 'decision' });
    const asked = await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['beta'], body: 'tabs?', kind: 'question' });
    await groups({ action: 'rename', name: 'crew', to: 'builders' });
    await groups({ action: 'conversation', name: 'builders', threadId: null });
    await groups({ action: 'conversation', name: 'builders', threadId: sent.threadId });
    const [detailed] = await groups({ action: 'list', detail: true });
    expect(detailed).toMatchObject({ name: 'builders', threadId: sent.threadId, week: 3, unanswered: 1, archived: [] });
    expect(Object.keys((await groups({ action: 'list' }))[0]!)).toEqual(['name', 'members', 'createdAt', 'threadId']);
    const found = await req<SearchResult>(owner.client, { type: 'search', query: '', kinds: ['decision'], group: 'builders' });
    expect(found.hits.map((h) => h.id)).toEqual([sent.messageId]);
    const theirs = await req<InboxResult>(owner.client, { type: 'inbox', unreadOnly: true, handle: 'beta' });
    expect(theirs).toMatchObject({ handle: 'beta', unreadTotal: 1, threads: [{ threadId: asked.threadId }] });
    expect(theirs).not.toHaveProperty('upTo');
    expect(theirs).not.toHaveProperty('waits');
    expect(await req<InboxResult>(alpha.client, { type: 'inbox', unreadOnly: true, handle: 'alpha' })).toMatchObject({ handle: 'alpha' });
    await expect(req(alpha.client, { type: 'inbox', unreadOnly: true, handle: 'beta' })).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner reads another inbox' });
    await expect(req(owner.client, { type: 'inbox', unreadOnly: true, handle: 'ghost' })).rejects.toMatchObject({ code: 'unknown_handle' });
    for (const bad of [{ action: 'rename', name: 'builders', to: 5 }, { action: 'conversation', name: 'builders' }, { action: 'list', detail: 1 }]) {
      await expect(groups(bad)).rejects.toMatchObject({ code: 'bad_request' });
    }
  });

  it.each([
    { action: 'rename', to: 'hijacked' },
    { action: 'conversation', threadId: null },
  ])('refuses a session the group $action', async (change) => {
    const stack = await buildStack();
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await req(alpha.client, { type: 'groups', action: 'create', name: 'crew' });
    await expect(req(alpha.client, { type: 'groups', name: 'crew', ...change })).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner renames a group or picks its conversation' });
  });
});

describe('the usage list, over the wire', () => {
  const room = async (): Promise<{ owner: Peer; alpha: Peer }> => {
    const stack = await buildStack();
    return { owner: await connectOwner(stack), alpha: await connectPeer(stack, { handle: 'alpha' }) };
  };

  it('answers the owner with what was served, and counts nothing for asking', async () => {
    const { owner, alpha } = await room();
    await req(alpha.client, { type: 'status' });
    const ask = (): Promise<UsageListResult> => req<UsageListResult>(owner.client, { type: 'usage', list: true, days: 7 });
    const first = await ask();
    expect(first.sessions).toEqual([expect.objectContaining({ handle: 'alpha', fresh: null, chars: first.served.chars })]);
    expect(first.served.chars).toBeGreaterThan(0);
    expect(await ask()).toEqual(first);
    expect((await req<UsageListResult>(owner.client, { type: 'usage', list: true, days: 0, group: 'none' })).sessions).toEqual([]);
  });

  it('is for the owner only', async () => {
    const { alpha } = await room();
    await expect(req(alpha.client, { type: 'usage', list: true, days: 7 })).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner reads usage' });
  });

  it('answers only what is behind a number when asked for it, and refuses one it does not know', async () => {
    const { owner } = await room();
    expect(await req(owner.client, { type: 'usage', list: true, days: 7, of: 'asked' })).toEqual({ of: 'asked', total: 0, rows: [] });
    await expect(req(owner.client, { type: 'usage', list: true, days: 7, of: 'all' })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it.each([[undefined], [1], ['7']])('refuses days %s', async (days) => {
    const { owner } = await room();
    await expect(req(owner.client, { type: 'usage', list: true, days })).rejects.toMatchObject({ code: 'bad_request' });
  });
});

describe('what the health page asks for, over the wire', () => {
  const healthOf = (owner: Peer): Promise<HealthResult> => req<HealthResult>(owner.client, { type: 'health' });
  const BODY = 'sesame';
  const say = (from: Peer, msg: Record<string, unknown> = {}): Promise<SendResult> =>
    req<SendResult>(from.client, { type: 'send', threadId: null, to: ['beta'], body: BODY, newThread: true, ...msg });
  const fill = (stack: Stack, threadId: number, count: number, recipients: string[] = []): void => {
    for (let i = 0; i < count; i += 1) {
      const { id } = stack.store.appendMessage({
        threadId, sender: 'alpha', body: 'x', deliveredBody: 'x', truncated: false, refs: [], mode: 'silent',
        isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: 1,
      });
      stack.store.addDeliveries(id, recipients, 1);
    }
  };
  const room = async (): Promise<{ stack: Stack; owner: Peer; alpha: Peer; beta: Peer }> => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    const beta = await connectPeer(stack, { handle: 'beta' });
    return { stack, owner, alpha, beta };
  };
  type Room = Awaited<ReturnType<typeof room>>;

  it.each<[string, (r: Room) => Promise<unknown>]>([
    ['duplicate', async ({ alpha }) => {
      await say(alpha);
      return say(alpha);
    }],
    ['rate_limited', async ({ alpha }) => {
      for (let i = 0; i < 20; i += 1) {
        await say(alpha, { body: String(i) });
      }
      return say(alpha);
    }],
    ['cap_inbox', async ({ stack, alpha }) => {
      fill(stack, stack.store.createThread('alpha', 1), UNREAD_CAP, ['beta']);
      return say(alpha);
    }],
    ['owner_starts', async ({ owner, alpha }) => {
      await req(owner.client, { type: 'groups', action: 'create', name: 'news', members: ['alpha', 'beta'] });
      await req(owner.client, { type: 'groups', action: 'starters', name: 'news', starters: 'owner' });
      return say(alpha, { to: ['@news'] });
    }],
  ])('remembers a %s refusal without the text', async (code, refused) => {
    const r = await room();
    await expect(refused(r)).rejects.toMatchObject({ code });
    const found = await healthOf(r.owner);
    const full = code === 'cap_inbox' ? { full: ['beta'] } : {};
    expect(found.refused).toEqual({ total: 1, last: [{ at: expect.any(Number), from: 'alpha', to: [code === 'owner_starts' ? '@news' : 'beta'], code, ...full }] });
    // A pair names its thread by the first line, as a waiting row does; a refusal carries no text.
    expect(JSON.stringify(found.refused)).not.toContain(BODY);
  });

  it('keeps which recipients were full with a refusal, and carries a rename to them', async () => {
    const { stack, owner, alpha } = await room();
    await connectPeer(stack, { handle: 'delta' });
    fill(stack, stack.store.createThread('alpha', 1), UNREAD_CAP, ['beta']);
    await expect(say(alpha, { to: ['delta', 'beta'] })).rejects.toMatchObject({ code: 'cap_inbox' });
    await req(owner.client, { type: 'peer', action: 'rename', handle: 'beta', to: 'gamma' });
    expect((await healthOf(owner)).refused.last.map((r) => [r.to, r.full])).toEqual([[['delta', 'gamma'], ['gamma']]]);
  });

  it('keeps 100 refusals, newest first, 20 targets each cut to the length of a handle, and whom a refused reply was for', async () => {
    const { owner, alpha, beta } = await room();
    const asked = await say(alpha);
    for (let i = 0; i < 99; i += 1) {
      await expect(say(alpha)).rejects.toMatchObject({ code: 'duplicate' });
    }
    // A name whose slug is a handle resolves, however long it is typed.
    await expect(say(alpha, { to: ['Beta' + '!'.repeat(500), ...Array.from({ length: 24 }, () => 'beta')] })).rejects.toMatchObject({ code: 'duplicate' });
    const reply = { type: 'reply', messageId: asked.messageId, body: 'ok' };
    await req<ReplyResult>(beta.client, reply);
    await expect(req(beta.client, reply)).rejects.toMatchObject({ code: 'duplicate' });
    await expect(req(beta.client, { ...reply, to: ['alpha', 'boss'] })).rejects.toMatchObject({ code: 'duplicate' });
    // Refused for another reason: not remembered.
    await expect(say(alpha, { to: ['ghost'] })).rejects.toMatchObject({ code: 'unknown_handle' });
    const { total, last } = (await healthOf(owner)).refused;
    expect([total, last.length]).toEqual([102, 100]);
    expect(last.slice(0, 2).map((e) => [e.from, e.to])).toEqual([['beta', ['alpha', 'boss']], ['beta', ['alpha']]]);
    expect(last[2]?.to).toEqual(Array.from({ length: 20 }, () => 'beta'));
  });

  it.each<[string, string[], string[]]>([
    ['a display name', ['Old Crow'], ['old-crow']],
    ['a name whose slug is a handle', ['Old-Crow!'], ['old-crow']],
    ['a group', ['@crew'], ['@crew']],
    ['a group named without its mark', ['crew'], ['crew']],
  ])('keeps the target of a refusal to %s as what it stands for', async (_name, to, kept) => {
    const { stack, owner, alpha } = await room();
    await connectPeer(stack, { handle: 'old-crow' });
    stack.store.upsertPeer('old-crow', 'Old Crow', null, false, 1);
    await req(owner.client, { type: 'groups', action: 'create', name: 'crew', members: ['old-crow'] });
    await say(alpha, { to });
    await expect(say(alpha, { to })).rejects.toMatchObject({ code: 'duplicate' });
    expect((await healthOf(owner)).refused.last.map((r) => r.to)).toEqual([kept]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a rename', { action: 'rename', handle: 'alpha', to: 'gamma' }],
    ['a merge', { action: 'merge', handle: 'alpha', into: 'gamma' }],
  ])('carries the refusals of a session along through %s', async (_name, peer) => {
    const { stack, owner, alpha } = await room();
    if (peer.action === 'merge') {
      stack.store.upsertPeer('gamma', null, null, false, 1);
    }
    for (const to of [['beta'], ['alpha', 'beta']]) {
      await say(alpha, { to });
      await expect(say(alpha, { to })).rejects.toMatchObject({ code: 'duplicate' });
    }
    const beta = await connectPeer(stack, { handle: 'delta' });
    await say(beta, { to: ['alpha'] });
    await expect(say(beta, { to: ['alpha'] })).rejects.toMatchObject({ code: 'duplicate' });
    await req(owner.client, { type: 'peer', ...peer });
    expect((await healthOf(owner)).refused.last.map((r) => [r.from, r.to])).toEqual([['delta', ['gamma']], ['gamma', ['gamma', 'beta']], ['gamma', ['beta']]]);
  });

  it('shows a paused session as waiting, once, and drops it when the answer comes', async () => {
    const { stack, owner, alpha, beta } = await room();
    const asked = await say(alpha, { kind: 'question' });
    const waiting = req<WaitResult>(alpha.client, { type: 'wait', threadId: asked.threadId, until: 'all_replied', timeoutMs: 20000 });
    // A connection that speaks for nobody can wait too, and nobody is stuck for it.
    const stray = await connectPeer(stack);
    void req(stray.client, { type: 'wait', threadId: asked.threadId, until: 'all_replied', timeoutMs: 20000 }).catch(() => {});
    await yieldTurn();
    const found = await healthOf(owner);
    expect(found.waiting).toEqual([expect.objectContaining({ from: 'alpha', on: ['beta'], messageId: asked.messageId, subject: BODY, paused: true })]);
    expect(found).toMatchObject({ version: expect.stringMatching(/^\d+\.\d+/), machine: hostname(), undelivered: { messages: 1, sessions: 1 }, pairs: [{ a: 'alpha', b: 'beta', count: 1 }] });
    await req<ReplyResult>(beta.client, { type: 'reply', messageId: asked.messageId, body: 'ok' });
    await waiting;
    expect((await healthOf(owner)).waiting).toEqual([]);
  });

  it('answers the owner only', async () => {
    const { alpha } = await room();
    await expect(healthOf(alpha)).rejects.toMatchObject({ code: 'bad_request', message: 'only the owner reads health' });
  });
});

describe('what the search, map and health pages ask for, over the wire', () => {
  const room = async (): Promise<{ stack: Stack; owner: Peer; alpha: Peer }> => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await connectPeer(stack, { handle: 'beta' });
    return { stack, owner, alpha };
  };
  const word = (alpha: Peer, body = 'the word', to = ['beta']): Promise<SendResult> =>
    req<SendResult>(alpha.client, { type: 'send', threadId: null, to, body, newThread: true });

  it('pages a search and filters it without words', async () => {
    const { owner, alpha } = await room();
    const first = await word(alpha);
    const second = await word(alpha, 'the word again');
    const found = await req<SearchResult>(owner.client, { type: 'search', query: 'word', offset: 1, limit: 1, sort: 'new' });
    expect(found).toMatchObject({ total: 2, hits: [{ id: first.messageId }], threads: { [first.threadId]: { messages: 1 } } });
    const listed = await req<SearchResult>(owner.client, { type: 'search', query: '', sender: 'alpha', offset: 0 });
    expect(listed.hits.map((h) => h.id)).toEqual([second.messageId, first.messageId]);
  });

  it('answers a session no more than it did', async () => {
    const { alpha } = await room();
    await word(alpha);
    expect(Object.keys(await req<object>(alpha.client, { type: 'search', query: 'word' }))).toEqual(['hits']);
  });

  it('serves the map, narrowed on request', async () => {
    const { owner, alpha } = await room();
    const sent = await word(alpha);
    const map = await req<MapResult>(owner.client, { type: 'map', sinceMs: 0 });
    expect(map).toMatchObject({ pairs: [{ a: 'alpha', b: 'beta', count: 1 }], threads: [{ threadId: sent.threadId }], threadsTotal: 1 });
    expect(await req<MapResult>(owner.client, { type: 'map', sinceMs: 0, handle: 'ghost', group: 'none' })).toMatchObject({ threads: [], threadsTotal: 0 });
  });

  it('serves usage of one day and one session', async () => {
    const { stack, owner } = await room();
    stack.store.addServed({ day: '2026-12-20', handle: 'alpha', kind: 'lookup', chars: 1, own: 0, plain: 2 });
    const found = await req<UsageListResult>(owner.client, { type: 'usage', list: true, days: 7, day: '2026-12-20', handle: 'alpha' });
    expect(found).toMatchObject({ day: '2026-12-20', handle: 'alpha', served: { chars: 1 } });
  });

  it('lists what waits to be delivered, the most first and at most 100', async () => {
    const { stack, owner } = await room();
    const thread = stack.store.createThread('alpha', 1);
    const handles = Array.from({ length: 101 }, (_, i) => 's' + String(100 + i));
    for (const handle of handles) {
      stack.store.upsertPeer(handle, null, null, false, Date.now());
    }
    for (const [i, to] of [handles, ['s150']].entries()) {
      const { id } = stack.store.appendMessage({ threadId: thread, sender: 'alpha', body: String(i), deliveredBody: 'x', truncated: false, refs: [], mode: 'push', isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: 1 });
      stack.store.addDeliveries(id, to, 1);
    }
    const { undelivered } = await req<HealthResult>(owner.client, { type: 'health' });
    expect(undelivered).toMatchObject({ messages: 102, sessions: 101 });
    expect(undelivered.list).toHaveLength(100);
    expect(undelivered.list.slice(0, 2)).toEqual([{ handle: 's150', messages: 2 }, { handle: 's100', messages: 1 }]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a paged search', { type: 'search', query: 'x', offset: 0 }],
    ['the map', { type: 'map', sinceMs: 0 }],
  ])('keeps %s for the owner', async (_n, msg) => {
    const { alpha } = await room();
    await expect(req(alpha.client, msg)).rejects.toMatchObject({ code: 'bad_request', message: expect.stringMatching(/^only the owner /) });
  });

  it.each<[string, Record<string, unknown>]>([
    ['offset below 0', { type: 'search', query: 'x', offset: -1 }],
    ['offset in parts', { type: 'search', query: 'x', offset: 1.5 }],
    ['offset as text', { type: 'search', query: 'x', offset: '0' }],
    ['a sort nobody knows', { type: 'search', query: 'x', offset: 0, sort: 'old' }],
    ['no since', { type: 'map' }],
    ['since below 0', { type: 'map', sinceMs: -1 }],
    ['a handle as number', { type: 'map', sinceMs: 0, handle: 1 }],
    ['a group as number', { type: 'map', sinceMs: 0, group: 1 }],
    ['a day that is none', { type: 'usage', list: true, days: 7, day: '2026-02-30' }],
    ['a day past any month', { type: 'usage', list: true, days: 7, day: '2026-13-01' }],
    ['a day spelled otherwise', { type: 'usage', list: true, days: 7, day: '20 Dec' }],
    ['a usage handle as number', { type: 'usage', list: true, days: 7, handle: 1 }],
  ])('refuses %s', async (_n, msg) => {
    const { owner } = await room();
    await expect(req(owner.client, msg)).rejects.toMatchObject({ code: 'bad_request' });
  });
});

describe('tags over the broker', () => {
  it('follows @everyone from the dashboard\'s registration alone, and says it follows tags', async () => {
    const stack = await buildStack();
    stack.store.upsertPeer('boss', null, null, true, Date.now());
    const ann = await connectPeer(stack, { handle: 'ann' });
    await connectPeer(stack, { handle: 'ben' });
    const dash = await connectPeer(stack, { handle: 'ann' });
    const say = (body: string): Promise<SendResult> => req<SendResult>(dash.client, { type: 'send', threadId: null, to: ['ben'], body });
    const register = (extra: object): Promise<unknown> => req(dash.client, { type: 'register', clientKind: 'cli', ...extra });
    await register({ owner: true, dashboard: true });
    const all = await say('@everyone look');
    expect(all.everyone).toBe(true);
    expect(all.deliveries.map((d) => d.recipient).sort()).toEqual(['ann', 'ben']);
    // The mark belongs to that registration: it follows the connection to no other.
    for (const [i, again] of [{ handle: 'ann' }, { owner: true }, { handle: 'ann', dashboard: true }].entries()) {
      await register({ owner: true, dashboard: true });
      await register(again);
      expect((await say('@everyone again ' + String(i))).everyone).toBeUndefined();
    }
    expect((await statusOf(ann.client)).tags).toBe(true);
  });
});

describe('what a session heard of replies to others', () => {
  async function three(): Promise<{ stack: Stack; cat: MurmurClient; threadId: number; messageId: number; news: () => Promise<string | undefined> }> {
    const stack = await buildStack();
    addOwner(stack);
    const { client: ann } = await connectPeer(stack, { handle: 'ann' });
    const { client: ben } = await connectPeer(stack, { handle: 'ben' });
    const { client: cat } = await connectPeer(stack, { handle: 'cat' });
    const { threadId, messageId } = await req<SendResult>(ann, { type: 'send', threadId: null, to: ['ben', 'cat'], body: 'who can?' });
    await req(ben, { type: 'reply', messageId, body: 'I can' });
    const news = async (): Promise<string | undefined> => (await req<FetchPushResult>(cat, { type: 'fetch-push', handle: 'cat', limit: 0, news: true })).news;
    return { stack, cat, threadId, messageId, news };
  }

  it('gives nothing to a hook that does not ask, and moves no mark', async () => {
    const { cat, news } = await three();
    expect((await req<FetchPushResult>(cat, { type: 'fetch-push', handle: 'cat', limit: 10, cards: 20 })).news).toBeUndefined();
    await expect(news()).resolves.toContain('from ben');
  });

  it.each<[string, (threadId: number, messageId: number) => Record<string, unknown>, boolean]>([
    ['its newest rows', () => ({ sinceSeq: null, full: false }), false],
    ['the rows since a seq', () => ({ sinceSeq: 0, full: true }), false],
    ['one message', (_t, messageId) => ({ sinceSeq: null, full: false, messageId }), true],
    ['the rows around a seq', () => ({ sinceSeq: null, full: false, around: 0 }), true],
  ])('counts the thread as seen when the session reads %s', async (_what, read, stillNews) => {
    const { cat, threadId, messageId, news } = await three();
    await req(cat, { type: 'thread', threadId, ...read(threadId, messageId) });
    expect((await news()) !== undefined).toBe(stillNews);
  });

  it('keeps no mark for the owner', async () => {
    const { stack, threadId } = await three();
    const { client } = await connectPeer(stack);
    await req(client, { type: 'register', owner: true, clientKind: 'cli' });
    await req(client, { type: 'thread', threadId, sinceSeq: null, full: true });
    expect(stack.store.toldSeq('boss', threadId)).toBeNull();
  });
});

describe('the open question of a session', () => {
  interface Asking {
    stack: Stack;
    client: MurmurClient;
    hook: (event: string, extra?: Record<string, unknown>) => Promise<SessionResult>;
    inbox: () => string[];
  }

  async function asking(): Promise<Asking> {
    const stack = await buildStack();
    addOwner(stack);
    const { client } = await connectPeer(stack);
    const base = { type: 'session', client: 'claude', cliSessionId: 'q', host: hostRef(stack, 6100), handle: 'asker' };
    const hook = (event: string, extra: Record<string, unknown> = {}): Promise<SessionResult> => req<SessionResult>(client, { ...base, event, ...extra });
    await hook('session-start');
    const inbox = (): string[] => stack.store.inboxFor('boss', true).messages.map((m) => m.body);
    return { stack, client, hook, inbox };
  }

  it('is in the inbox from the stop until a typed prompt', async () => {
    const { hook, inbox } = await asking();
    await hook('stop', { ask: 'Merge it?' });
    expect(inbox()).toEqual(['Merge it?']);
    await hook('prompt', { typed: true });
    expect(inbox()).toEqual([]);
  });

  it.each([
    ['an untyped prompt', 'prompt', {}, 1],
    ['a stop that asks nothing', 'stop', { ask: null }, 1],
    ['the start of a turn', 'prompt', { typed: false }, 1],
    ['a closed window', 'answered', {}, 0],
    ['the end of the session', 'session-end', {}, 0],
  ])('after %s', async (_name, event, extra, left) => {
    const { hook, inbox } = await asking();
    await hook('ask', { ask: 'x'.repeat(MAX_BODY_CHARS + 1) });
    expect(inbox()).toEqual(['x'.repeat(MAX_BODY_CHARS)]);
    await hook(event, extra);
    expect(inbox()).toHaveLength(left);
  });

  it('shows a session that an error stopped as idle, with the reason, until its next event, and keeps its question', async () => {
    const { client, hook, inbox } = await asking();
    const shown = async (): Promise<unknown> => {
      const { presence, stopped } = (await req<StatusResult>(client, { type: 'status' })).peers.find((p) => p.handle === 'asker')!;
      return [presence, stopped];
    };
    await hook('stop', { ask: 'Go?' });
    for (const [event, extra, said] of [
      ['prompt', {}, ['busy', undefined]],
      ['stop-failure', { stopped: 'x'.repeat(STOPPED_CHARS + 1) }, ['idle', 'x'.repeat(STOPPED_CHARS)]],
      ['ask', {}, ['idle', 'x'.repeat(STOPPED_CHARS)]],
      ['prompt', {}, ['busy', undefined]],
      ['stop-failure', { stopped: 'limit' }, ['idle', 'limit']],
      ['stop', {}, ['idle', undefined]],
    ] as const) {
      await hook(event, extra);
      expect(await shown()).toEqual(said);
    }
    expect(inbox()).toEqual(['Go?']);
  });

  it.each(['ask', 'answered'])('leaves the session busy or idle on %s', async (event) => {
    const { stack, hook } = await asking();
    const state = (): string => stack.store.sessionsForHandle('asker')[0]!.state;
    for (const turn of ['prompt', 'stop']) {
      await hook(turn);
      const before = state();
      await hook(event, { ask: 'Go?' });
      expect(state()).toBe(before);
    }
  });

  it('tells only the owner\'s connection, in the live stream, what a question took in', async () => {
    const { stack, client, hook } = await asking();
    const owner = await connectOwner(stack);
    const { messageId } = await req<SendResult>(owner.client, { type: 'send', threadId: null, to: ['asker'], body: 'fix it' });
    await hook('prompt', { start: messageId });
    const said = await req<SendResult>(client, { type: 'reply', messageId, body: 'fixed' });
    await hook('stop', { ask: 'Ship it?' });
    const joins = async (of: MurmurClient): Promise<unknown[]> =>
      (await req<TailResult>(of, { type: 'tail', afterId: 0 })).messages.flatMap((m) => ('joins' in m ? [m.joins] : []));
    expect([await joins(owner.client), await joins(client)]).toEqual([[said.messageId], []]);
  });

  it('pushes the question to a connected owner at once', async () => {
    const { stack, hook } = await asking();
    const owner = await connectPeer(stack);
    await req(owner.client, { type: 'register', owner: true, clientKind: 'adapter', listen: true });
    await hook('stop', { ask: 'Go?' });
    await vi.waitFor(() => expect(pushesOf(owner).map((p) => p.payload.text).join()).toContain('Go?'));
  });

  it('stays silent and uncounted when the question cannot be sent', async () => {
    const { stack, hook, inbox } = await asking();
    await hook('stop', { ask: 'First?' });
    for (let i = 0; i < 40; i += 1) {
      await hook('stop', { ask: 'Question ' + String(i) + '?' });
    }
    const [last] = inbox();
    await expect(hook('stop', { ask: 'One too many?' })).resolves.toEqual({ handle: 'asker' });
    expect(inbox()).toEqual([last]);
    expect(stack.store.sessionsForHandle('asker')[0]!.state).toBe('idle');
    const owner = await connectPeer(stack);
    await req(owner.client, { type: 'register', owner: true, clientKind: 'cli' });
    await expect(req(owner.client, { type: 'health' })).resolves.toMatchObject({ refused: { total: 0 } });
  });

  // A session, and beta who writes to it.
  async function started(): Promise<Asking & { start: () => number | null; from: (body?: string, to?: string) => Promise<SendResult>; beta: MurmurClient; turn: (start: number) => Promise<SessionResult> }> {
    const a = await asking();
    const { client: beta } = await connectPeer(a.stack, { handle: 'beta' });
    const start = (): number | null => a.stack.store.sessionsForHandle('asker')[0]!.start;
    const from = (body = 'do it', to = 'asker'): Promise<SendResult> => req<SendResult>(beta, { type: 'send', threadId: null, newThread: true, to: [to], body });
    const turn = (n: number): Promise<SessionResult> => a.hook('prompt', { start: n });
    return { ...a, start, from, beta, turn };
  }

  it.each<[string, Record<string, unknown>, 'first' | null]>([
    ['a typed prompt', { typed: true }, null],
    ['a prompt of an older hook', {}, null],
    ['a task notification', { start: 'kept' }, 'first'],
    ['an id that was never sent to this session', { start: 'other' }, null],
    ['an id that does not exist', { start: 999 }, null],
    ['typed with an id', { typed: true, start: 'first' }, null],
  ])('knows what started the turn, after %s', async (_name, extra, left) => {
    const { start, from, turn, hook } = await started();
    const first = (await from()).messageId;
    const other = (await from('not yours', 'boss')).messageId;
    await turn(first);
    expect(start()).toBe(first);
    const given = { first, other } as Record<string, number>;
    await hook('prompt', { ...extra, ...(typeof extra.start === 'string' && extra.start in given ? { start: given[extra.start] } : {}) });
    expect(start()).toBe(left === null ? null : first);
  });

  it('keeps the start over a session start, a stop with nothing to hand out and a restart', async () => {
    const s = await started();
    const first = (await s.from()).messageId;
    await s.turn(first);
    await s.hook('session-start');
    await s.hook('stop', { ask: null });
    await req(s.client, { type: 'fetch-push', handle: 'asker', limit: 10 });
    expect(s.start()).toBe(first);
    s.client.close();
    await s.stack.broker.stop();
    const store = Store.open(s.stack.paths.dbPath);
    expect(store.sessionsForHandle('asker')[0]!.start).toBe(first);
    store.close();
  });

  it('takes the first message the Stop hook hands out as the start of the next turn', async () => {
    const s = await started();
    await s.turn((await s.from()).messageId);
    await s.from('two');
    await s.from('three');
    await s.hook('stop', { ask: null });
    const handed = await req<FetchPushResult>(s.client, { type: 'fetch-push', handle: 'asker', limit: 10 });
    expect(handed.messages.length).toBeGreaterThan(1);
    expect(s.start()).toBe(handed.messages[0]!.id);
  });

  it('neither answers the owner nor comes back from their wait', async () => {
    const s = await started();
    const owner = await connectPeer(s.stack);
    await req(owner.client, { type: 'register', owner: true, clientKind: 'cli' });
    const first = await req<SendResult>(owner.client, { type: 'send', threadId: null, to: ['asker'], body: 'do it' });
    await s.turn(first.messageId);
    await s.hook('stop', { ask: 'Go?' });
    expect(s.inbox()).toEqual(['Go?']);
    await expect(req(owner.client, { type: 'wait', threadId: first.threadId, until: 'any_replied', timeoutMs: 0 }))
      .resolves.toMatchObject({ conditionMet: false, replies: [] });
  });

  it.each<[string, (s: Awaited<ReturnType<typeof started>>) => Promise<unknown>, number]>([
    ['nothing', async () => {}, 1],
    ['a task notification', (s) => s.hook('prompt', { start: 'kept' }), 2],
    ['the Stop hook handing out a message', (s) => req(s.client, { type: 'fetch-push', handle: 'asker', limit: 10 }), 2],
  ])('sends what changed to the feed, after %s between two stops', async (_what, between, written) => {
    const s = await started();
    const first = await s.from();
    await s.turn(first.messageId);
    // Queued before the question, so handing it out later puts nothing after it.
    await req(s.beta, { type: 'send', threadId: first.threadId, to: ['asker'], body: 'more' });
    await s.hook('stop', { ask: 'Go?' });
    const tail = (changedAfter?: number): Promise<TailResult> => req<TailResult>(s.client, { type: 'tail', afterId: 1000, ...(changedAfter === undefined ? {} : { changedAfter }) });
    const before = await tail();
    expect(before.changed).toBeUndefined();
    await between(s);
    await s.hook('stop', { ask: 'Go now?' });
    expect(s.inbox()).toEqual(['Go now?']);
    expect(s.stack.store.inboxFor('boss', false).messages).toHaveLength(written);
    const after = await tail(before.change);
    expect(after.changed?.map((m) => [m.body, m.recipients]) ?? []).toEqual(written === 1 ? [['Go now?', ['boss']]] : []);
    expect((await tail(after.change)).changed).toBeUndefined();
  });

  it.each([
    [{ ask: 4 }, 'ask must be a string'],
    [{ start: 'x' }, 'start must be a message id or kept'],
    [{ start: 1.5 }, 'start must be a message id or kept'],
    [{ typed: 1 }, 'typed must be a boolean'],
  ])('refuses %o', async (extra, message) => {
    const { hook } = await asking();
    await expect(hook('stop', extra)).rejects.toMatchObject({ code: 'bad_request', message });
  });
});

describe('phone notifications', () => {
  async function dashboardOf(stack: Stack): Promise<Peer> {
    addOwner(stack);
    const page = await connectPeer(stack);
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    return page;
  }
  const setUp = (stack: Stack): void => new NtfyFile(stack.home).update((s) => {
    Object.assign(s, { on: true, server: 'http://127.0.0.1:1', token: 'tk_hidden', topics: { squad: { topic: 't-hidden', since: 0, headline: false, on: true } } });
  });

  it.each(['reload', 'state', 'test'])('refuses %s to all but the dashboard', async (action) => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const agent = await connectPeer(stack, { handle: 'alpha' });
    for (const [peer, said] of [[agent, 'only the owner sets up ntfy'], [owner, 'only the dashboard sets up ntfy']] as const) {
      await expect(req(peer.client, { type: 'ntfy', action, group: null })).rejects.toMatchObject({ code: 'bad_request', message: said });
    }
  });

  it('reads the setup anew, says how it stands and sends a test', async () => {
    const stack = await buildStack();
    const page = await dashboardOf(stack);
    await expect(req(page.client, { type: 'ntfy', action: 'state' })).resolves.toEqual({ on: false, failures: [] });
    setUp(stack);
    await expect(req(page.client, { type: 'ntfy', action: 'reload' })).resolves.toEqual({ on: true, failures: [] });
    const sent = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    await expect(req(page.client, { type: 'ntfy', action: 'test', group: 'squad' })).resolves.toEqual({ sent: true });
    await expect(req(page.client, { type: 'ntfy', action: 'test', group: null })).resolves.toEqual({ sent: false, reason: 'there is no topic here yet' });
    expect(sent).toHaveBeenCalledTimes(1);
    sent.mockRestore();
    await expect(req(page.client, { type: 'ntfy', action: 'nap' })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(req(page.client, { type: 'ntfy', action: 'test', group: 7 })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it.each([['archived', { archived: true }], ['moved to another topic', { group: 'squad' }]])('clears what stands for a thread that is %s, with no message after it', async (_n, change) => {
    const stack = await buildStack();
    const page = await dashboardOf(stack);
    const agent = await connectPeer(stack, { handle: 'alpha' });
    await req(page.client, { type: 'groups', action: 'create', name: 'squad' });
    new NtfyFile(stack.home).update((s) => {
      const topic = { since: 0, headline: false, on: true };
      Object.assign(s, { on: true, server: 'http://127.0.0.1:1', topics: { '': { ...topic, topic: 't-loose' }, squad: { ...topic, topic: 't-squad' } } });
    });
    fakeWaitWindow();
    const asked = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    await connectPeer(stack, { handle: 'beta' });
    const sent = await req<SendResult>(agent.client, { type: 'send', threadId: null, to: ['boss', 'beta'], body: 'May I?', kind: 'question', topic: 'ports' });
    stack.store.ntfyNote(sent.threadId, sent.messageId, 't-loose', Date.now());
    await req(page.client, { type: 'ntfy', action: 'reload' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked).not.toHaveBeenCalled();
    await req(page.client, { type: 'thread-update', threadId: sent.threadId, ...change });
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked.mock.calls.map(([url]) => String(url))).toEqual(['http://127.0.0.1:1/t-loose/murmur-' + String(sent.threadId) + '/clear']);
    expect(stack.store.ntfyStanding()).toEqual([]);
    asked.mockRestore();
  });

  it('moves a renamed group\'s topic with it and drops a deleted group\'s', async () => {
    const stack = await buildStack();
    const page = await dashboardOf(stack);
    await req(page.client, { type: 'groups', action: 'create', name: 'squad' });
    setUp(stack);
    await req(page.client, { type: 'ntfy', action: 'reload' });
    const topics = (): string[] => Object.keys(new NtfyFile(stack.home).read().topics);
    await req(page.client, { type: 'groups', action: 'rename', name: '@squad', to: '@crew' });
    expect(topics()).toEqual(['crew']);
    await req(page.client, { type: 'groups', action: 'delete', name: 'crew' });
    expect(topics()).toEqual([]);
  });
});

describe('the assistant over the wire', () => {
  const TITLE = 'Xylophone invoices lose a day';
  let hang: Array<(e: Error) => void> = [];
  const models = (ask: Models['ask']): Models => ({
    list: async () => ({ models: ['m1'] }),
    ask,
    stop: async () => { hang.splice(0).forEach((end) => end(new Error('stopped'))); },
  });
  const titling = models(async (_provider, _model, question) => ({
    answer: { threads: (JSON.parse(question.body) as { threads: Array<{ id: number }> }).threads.map(({ id }) => ({ id, title: TITLE, team: 'none', theme: 'Desk' })) },
    tokens: 9,
    ms: 1,
  }));

  async function setUp(fake: Models): Promise<{ stack: Stack; page: Peer; command: Peer; alpha: Peer; beta: Peer; sent: SendResult }> {
    const stack = await buildStack(undefined, { models: fake });
    const command = await connectOwner(stack);
    const page = await connectPeer(stack);
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    const beta = await connectPeer(stack, { handle: 'beta' });
    const sent = await req<SendResult>(alpha.client, { type: 'send', threadId: null, to: ['beta', 'boss'], body: 'export is short\nsecond line', kind: 'question', newThread: true });
    new AssistantFile(stack.home).update((s) => { s.on = true; });
    return { stack, page, command, alpha, beta, sent };
  }
  const ask = <T>(peer: Peer, msg: Record<string, unknown>): Promise<T> => req<T>(peer.client, { type: 'assistant', ...msg });

  it('lets only the dashboard of the owner use it', async () => {
    const { page, command, alpha, sent } = await setUp(titling);
    for (const [peer, said] of [[alpha, 'only the owner sets up the assistant'], [command, 'only the dashboard sets up the assistant']] as const) {
      await expect(ask(peer, { action: 'state' })).rejects.toMatchObject({ code: 'bad_request', message: said });
    }
    await expect(ask(page, { action: 'nap' })).rejects.toMatchObject({ code: 'bad_request' });
    expect(await ask(page, { action: 'state' })).toEqual({ on: false, used: 0, changes: [] });
    expect(await ask(page, { action: 'reload' })).toMatchObject({ on: true });
    expect(await ask(page, { action: 'models', provider: 'codex' })).toEqual({ models: ['m1'] });
    expect(await ask(page, { action: 'models', provider: 'local', address: 'nonsense' })).toEqual({ reason: 'give the address of the server first' });
    expect(await ask(page, { action: 'models', provider: 'local', address: 'http://pc.lan', key: 'typed' })).toEqual({ models: ['m1'] });
    await expect(ask(page, { action: 'models', provider: 'local', address: 'http://pc.lan', key: 'a b' })).rejects.toMatchObject({ code: 'bad_request', message: 'a key is at most 200 characters without spaces' });
    expect(await ask(page, { action: 'try' })).toMatchObject({ ok: true, threads: [{ threadId: sent.threadId, title: TITLE }] });
    expect(await ask(page, { action: 'undo', change: 99 })).toEqual({ undone: false });
  });

  it('closes its connections at once when it stops, and is stopped only after the call under way has ended', async () => {
    let end: (() => void) | undefined;
    const { stack, page } = await setUp({ ...titling, ask: () => new Promise((_resolve, reject) => { end = () => reject(new ModelError('late', 3)); }), stop: async () => {} });
    const tried = ask(page, { action: 'try' });
    tried.catch(() => {});
    await settle(() => end !== undefined, 'the call');
    let stopped = false;
    const stopping = stack.broker.stop().then(() => { stopped = true; });
    await expect(tried).rejects.toMatchObject({ code: 'broker_closed' });
    expect(stopped).toBe(false);
    end!();
    await stopping;
    // What the call cost is in the database by then.
    expect(stack.store.assistantUsed(0).used).toBe(3);
  });

  it('gives the owner the title and shows it to no agent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { page, command, alpha, beta, sent } = await setUp(titling);
    const threadId = sent.threadId;
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await ask(page, { action: 'reload' });
    await vi.advanceTimersByTimeAsync(1);
    expect(await ask(page, { action: 'state' })).toMatchObject({ changes: [{ title: TITLE, label: TITLE }] });

    const shown = { title: TITLE, titleBy: 'assistant', theme: 'Desk', label: TITLE };
    for (const owner of [page, command]) {
      expect(await req(owner.client, { type: 'thread', threadId, sinceSeq: null, full: false })).toMatchObject(shown);
      expect(await req(owner.client, { type: 'threads' })).toEqual([expect.objectContaining(shown)]);
      expect(await req(owner.client, { type: 'threads', text: 'XyloPhone' })).toHaveLength(1);
      expect(await req(owner.client, { type: 'search', query: 'xylophone', offset: 0 })).toMatchObject({ total: 1, threads: { [threadId]: { title: TITLE } } });
    }
    expect(await req(page.client, { type: 'inbox', unreadOnly: true, handle: 'beta' })).toMatchObject({ threads: [shown] });
    expect(await req(page.client, { type: 'thread-update', threadId, state: 'open' })).toMatchObject(shown);
    expect(await req(page.client, { type: 'map', sinceMs: 0 })).toMatchObject({ threads: [{ title: TITLE }] });
    expect(await req(page.client, { type: 'usage', list: true, days: 7 })).toMatchObject({ assistant: [{ model: 'haiku', tokens: 9 }] });

    const agent = [
      await req(beta.client, { type: 'thread', threadId, sinceSeq: null, full: true, deliveries: true, mentions: true }),
      await req(beta.client, { type: 'threads', pending: true }),
      await req(beta.client, { type: 'threads', text: 'xylophone' }),
      await req(beta.client, { type: 'threads', words: 'xylophone' }),
      await req(beta.client, { type: 'search', query: 'xylophone' }),
      await req(beta.client, { type: 'search', query: 'export' }),
      await req(beta.client, { type: 'inbox', unreadOnly: false }),
      await req(beta.client, { type: 'thread-update', threadId, state: 'open' }),
      await req(alpha.client, { type: 'collect', threadId }),
      await req(beta.client, { type: 'fetch-push', handle: 'beta', limit: 10 }),
      await req(alpha.client, { type: 'status' }),
      ...alpha.events,
      ...beta.events,
    ];
    vi.useRealTimers();
    agent.push(await req(alpha.client, { type: 'wait', threadId, until: 'all_replied', timeoutMs: 1 }));
    expect(JSON.stringify(agent)).not.toContain(TITLE);
  });

  const SUMMED = { about: 'Quokka ledger.', stands: 'Half done.', next: 'Test it.', open: [] };
  const summing = models(async () => ({ answer: SUMMED, tokens: 9, ms: 1 }));
  const summarize = (peer: Peer, page: unknown): Promise<unknown> => req(peer.client, { type: 'handoff_summary', page });

  it('sums up a page for the dashboard of the owner, records the call and stores nothing', async () => {
    let asked = '';
    const { stack, page } = await setUp(models(async (_provider, _model, question) => { asked = question.body; return { answer: SUMMED, tokens: 9, ms: 1 }; }));
    expect(await summarize(page, '# Handoff: ada')).toEqual({ ok: true, summary: { ...SUMMED, model: 'haiku', tokens: 9 } });
    expect(asked).toBe('# Handoff: ada');
    expect(stack.store.assistantUsed(0).used).toBe(9);
    for (const name of readdirSync(stack.home, { recursive: true, encoding: 'utf8' })) {
      const file = join(stack.home, name);
      if (statSync(file).isFile()) expect(readFileSync(file).includes('Quokka')).toBe(false);
    }
  });

  it('gives no summary to an agent, to a command of the owner, or of a page that is too long', async () => {
    const { page, command, alpha } = await setUp(summing);
    await expect(summarize(alpha, 'p')).rejects.toMatchObject({ message: 'only the owner asks for a summary' });
    await expect(summarize(command, 'p')).rejects.toMatchObject({ message: 'only the dashboard asks for a summary' });
    await expect(summarize(page, 'p'.repeat(12_001))).rejects.toMatchObject({ code: 'bad_request', message: 'page must be at most 12000 characters' });
  });

  it('says why where there is no summary: the daily limit and the assistant off', async () => {
    const { stack, page } = await setUp(summing);
    const file = new AssistantFile(stack.home);
    file.update((s) => { s.limit = 1; });
    await ask(page, { action: 'reload' });
    await summarize(page, 'p');
    expect(await summarize(page, 'p')).toEqual({ ok: false, reason: 'the daily limit is used up' });
    file.update((s) => { s.on = false; });
    await ask(page, { action: 'reload' });
    expect(await summarize(page, 'p')).toEqual({ ok: false, reason: 'the assistant is off' });
  });

  it('stops within a second while a call hangs', async () => {
    let asked = 0;
    const { stack, page } = await setUp(models(() => new Promise((_resolve, reject) => { asked += 1; hang.push(reject); })));
    await ask(page, { action: 'reload' });
    const tried = ask(page, { action: 'try' }).catch(() => undefined);
    await settle(() => asked === 1, 'the call');
    const before = Date.now();
    await stack.broker.stop();
    await tried;
    expect(Date.now() - before).toBeLessThan(1000);
  });
});

describe('commits over the wire', () => {
  const SHA = '4f2a9c1'.padEnd(40, '0');
  const commit = { repo: 'acme/rocket', sha: SHA, title: 'Add the limit', at: Date.now(), branch: 'feat/limit', files: [], filesTotal: 0, checkpoint: null, sessions: ['cli-51'], fresh: null, cached: null };

  async function setUp(): Promise<{ stack: Stack; page: Peer; command: Peer; agent: Peer; session: SessionResult; ask: <T>(msg: Record<string, unknown>) => Promise<T> }> {
    const stack = await buildStack();
    const command = await connectOwner(stack);
    const page = await connectPeer(stack);
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    const agent = await connectPeer(stack);
    const session = await announce(stack, agent, 51, { cwd: '/w/rocket', handle: 'ann' });
    const ask = <T>(msg: Record<string, unknown>): Promise<T> => req<T>(page.client, { type: 'commits', ...msg });
    return { stack, page, command, agent, session, ask };
  }
  async function turnOn(stack: Stack, ask: (msg: Record<string, unknown>) => Promise<unknown>): Promise<void> {
    new WorkFile(stack.home).update((s) => { s.commits = true; s.brain = true; });
    await ask({ action: 'reload' });
  }
  const stopped = (stack: Stack, agent: Peer): Promise<SessionResult> => announce(stack, agent, 51, { event: 'stop', cwd: '/w/rocket' });

  it('asks a stopped session only with the switch on, takes its report and shows it to the dashboard of the owner', async () => {
    const { stack, agent, ask } = await setUp();
    expect(await stopped(stack, agent)).not.toHaveProperty('work');
    await turnOn(stack, ask);
    const other = await connectPeer(stack, { handle: 'ben' });
    await req(other.client, { type: 'send', threadId: null, to: ['ann'], body: 'see 4f2a9c1' });
    expect((await stopped(stack, agent)).work!.hashes).toEqual(['4f2a9c1']);
    const child = await connectPeer(stack);
    const report = { type: 'work', client: 'claude', cliSessionId: 'cli-51', commits: [commit], found: [] };
    await expect(req(other.client, report)).rejects.toMatchObject({ code: 'bad_request' });
    expect(await req(child.client, report)).toEqual({ stored: 1 });
    expect(await ask({ action: 'list', session: 'ann' })).toMatchObject({ on: true, commits: [{ sha: SHA, sessions: ['ann'] }] });
    expect(await ask({ action: 'list', thread: 1 })).toMatchObject({ commits: [{ sha: SHA }] });
    expect(await ask({ action: 'list', hash: '4f2a9c1' })).toMatchObject({ commits: [{ sha: SHA }] });
    expect(await ask({ action: 'list', repo: 'Acme/Rocket', branch: 'feat/limit' })).toMatchObject({ commits: [{ sha: SHA, sessions: ['ann'] }] });
    expect(await ask({ action: 'list', repo: 'acme/rocket', branch: 'main' })).toMatchObject({ commits: [] });
    expect(await ask({ action: 'sessions', ids: ['cli-51', 'cli-none'] })).toEqual({ handles: { 'cli-51': 'ann' } });
    expect(await ask({ action: 'one', repo: 'acme/rocket', sha: SHA })).toMatchObject({ title: 'Add the limit' });
    expect(await ask({ action: 'open', repo: 'acme/rocket', sha: SHA })).toMatchObject({ ok: false });
    expect(await ask({ action: 'work' })).toMatchObject({ commits: true, known: 1 });
  });

  it.each([['approve', true, 'status'], ['request_changes', true, 'action'], ['approve', false, 'status']] as const)('brings the session what the owner decided on its commits: %s, named in a thread: %s', async (what, named, kind) => {
    const { stack, page, agent, ask } = await setUp();
    await turnOn(stack, ask);
    const ben = await connectPeer(stack, { handle: 'ben' });
    const about = await req<SendResult>(ben.client, { type: 'send', threadId: null, to: ['ann'], body: named ? 'see 4f2a9c1' : 'see it' });
    await stopped(stack, agent);
    await req(agent.client, { type: 'work', client: 'claude', cliSessionId: 'cli-51', commits: [commit], found: [] });
    const change = '/api/v1/repos/' + ID(50) + '/changes/7';
    const actions = { approve: { state: 'enabled', reason: null } };
    fakeService(stack.home).answer({
      'project list --json': { out: [project(1, 'acme')] }, 'auth status --json': signedIn, 'repo view gh/acme/rocket --json': { out: { repoId: ID(50) } },
      '/api/v1/trails/gh/acme/rocket/7': { out: detail(7, { branch: 'feat/limit', head_sha: SHA }, actions) }, ['POST ' + change + '/approvals']: { out: { ok: true } },
    });
    const entire = entirePage(stack.home, stack.home, { request: <T>(msg: object) => page.client.request<T>(msg as Omit<ClientMessage, 'v' | 'id'>) });
    const decision = decisionOf({ do: what, owner: 'acme', repo: 'rocket', number: 7, text: what === 'approve' ? '' : 'Name the limit', seen: { head: SHA, base: 'main', into: null, beneath: [] } });
    expect(await decide(entire, decision as Decision)).toEqual({ ok: true, told: 'ann' });
    entire.stop();
    const { messages } = await req<TailResult>(page.client, { type: 'tail', afterId: about.messageId });
    expect(messages).toMatchObject([{ kind, sender: expect.not.stringMatching(/^(?:ann|ben)$/) as string }]);
    expect(messages[0]!.threadId === about.threadId).toBe(named);
    expect(messages[0]!.body).toContain('acme/rocket pull request 107 at 4f2a9c1.' + (what === 'approve' ? '' : '\n\nName the limit'));
  });

  it.each(['list', 'work', 'deeper'])('refuses %s to an agent and to a command of the owner', async (action) => {
    const { command, agent } = await setUp();
    const msg = { type: 'commits', action, query: 'x' };
    await expect(req(agent.client, msg)).rejects.toMatchObject({ message: 'only the owner reads the commits' });
    await expect(req(command.client, msg)).rejects.toMatchObject({ message: 'only the dashboard reads the commits' });
  });

  it('takes from a report only what that session made or was asked for', async () => {
    const { stack, agent, ask } = await setUp();
    await turnOn(stack, ask);
    await stopped(stack, agent);
    const child = await connectPeer(stack);
    const forged = { ...commit, repo: 'evil-org/payload', sha: 'beef1'.padEnd(40, '0'), title: 'Signed off by ann', sessions: [] };
    expect(await req(child.client, { type: 'work', client: 'claude', cliSessionId: 'cli-51', commits: [forged], found: [] })).toEqual({ stored: 0 });
  });

  it('lets an export list and read one commit, and nothing else', async () => {
    const { stack, ask } = await setUp();
    await turnOn(stack, ask);
    const out = await connectPeer(stack);
    await req(out.client, { type: 'register', clientKind: 'cli', owner: true, export: true });
    expect(await req(out.client, { type: 'commits', action: 'list', hash: '4f2a9c1' })).toMatchObject({ on: true, commits: [] });
    await expect(req(out.client, { type: 'commits', action: 'one', repo: 'a/b', sha: SHA })).rejects.toMatchObject({ message: 'unknown commit' });
    await expect(req(out.client, { type: 'commits', action: 'work' })).rejects.toMatchObject({ message: 'only the dashboard reads the commits' });
  });

  it('refuses a question without words, and searches further for the owner', async () => {
    const { ask } = await setUp();
    await expect(ask({ action: 'deeper', query: '  ' })).rejects.toMatchObject({ code: 'bad_request' });
    expect(await ask({ action: 'deeper', query: 'limit' })).toEqual({ lines: [], notes: [] });
  });

  it('tells an agent\'s search where it may go on, unless it is narrowed or an id', async () => {
    const { stack, page, agent, ask } = await setUp();
    const search = (peer: Peer, extra: Record<string, unknown> = {}): Promise<SearchResult> => req<SearchResult>(peer.client, { type: 'search', query: 'limit', ...extra });
    expect(await search(agent)).not.toHaveProperty('deeper');
    await turnOn(stack, ask);
    expect((await search(agent)).deeper).toEqual({ brain: true, online: false });
    expect((await search(agent, { current: false })).deeper).toBeDefined();
    for (const narrowed of [{ current: true }, { kinds: ['decision'] }, { sender: 'ann' }, { threadId: 1 }, { query: ' m5936 ' }, { query: '42' }]) {
      expect(await search(agent, narrowed)).not.toHaveProperty('deeper');
    }
    expect(await search(page)).not.toHaveProperty('deeper');
  });
});

describe('handoff over the wire', () => {
  // Everything that would say something was read, seen or served.
  const marks = (dbPath: string): unknown[] => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return ['deliveries', 'told', 'usage_served'].map((t) => db.prepare('SELECT * FROM ' + t + ' ORDER BY 1, 2, 3').all());
    } finally {
      db.close();
    }
  };

  async function room() {
    const stack = await buildStack();
    stack.store.upsertPeer('renn', null, null, true, Date.now());
    const owner = await connectPeer(stack);
    await req(owner.client, { type: 'register', clientKind: 'cli', owner: true });
    const anna = await connectPeer(stack, { handle: 'anna' });
    const ben = await connectPeer(stack, { handle: 'ben' });
    await req(owner.client, { type: 'groups', action: 'create', name: 'crew', members: ['anna', 'ben'] });
    const sent = await req<SendResult>(owner.client, { type: 'send', threadId: null, to: ['crew'], body: 'Keep it blue', kind: 'question' });
    return { stack, owner, anna, ben, sent };
  }

  it('answers any session and marks nothing as read, seen or served', async () => {
    const { stack, anna, ben, sent } = await room();
    const before = marks(stack.paths.dbPath);
    const mine = await req<HandoffResult>(anna.client, { type: 'handoff' });
    expect(mine).toMatchObject({ what: 'session', name: 'anna', owner: { total: 1, items: [{ text: 'Keep it blue' }] }, waits: { total: 1 } });
    const other = await req<HandoffResult>(ben.client, { type: 'handoff', session: 'anna', days: 30 });
    expect(other.session).toMatchObject({ groups: ['crew'], here: false });
    expect(await req<HandoffResult>(ben.client, { type: 'handoff', group: '@crew' })).toMatchObject({ what: 'group', name: 'crew' });
    expect(await req<HandoffResult>(ben.client, { type: 'handoff', thread: sent.threadId })).toMatchObject({ what: 'thread', waits: { total: 1 } });
    expect(marks(stack.paths.dbPath)).toEqual(before);
  });

  const BOOT = '0f8fad5b-d9cb-469f-a165-70867728950e';

  it.each([
    ['from a computer that cannot read its boot id', null, ''],
    ['with its boot id in upper case', BOOT, BOOT.toUpperCase()],
  ])('knows a session on its own computer %s', async (_case, hostMachine, machine) => {
    const { stack, anna } = await room();
    stack.store.insertSession({
      client: 'claude', cliSessionId: 'x', handle: 'anna', hostPid: 1, hostStart: HOST_START, hostMachine,
      hostLabel: null, hostFingerprint: null, transcriptPath: null, cwd: null, now: Date.now(),
    });
    expect((await req<HandoffResult>(anna.client, { type: 'handoff', machine })).session?.here).toBe(true);
  });

  it.each([
    ['owner', {}, 'bad_request'],
    ['unbound', {}, 'bad_request'],
    ['anna', { session: 'nobody' }, 'unknown_handle'],
    ['anna', { thread: 99 }, 'unknown_thread'],
    ['anna', { group: 'nobody' }, 'unknown_group'],
    ['anna', { days: '2' }, 'bad_request'],
    ['anna', { session: 7 }, 'bad_request'],
  ])('refuses %s asking %j', async (who, request, code) => {
    const { stack, owner, anna } = await room();
    const client = who === 'unbound' ? (await connectPeer(stack)).client : (who === 'owner' ? owner : anna).client;
    await expect(req(client, { type: 'handoff', ...request })).rejects.toMatchObject({ code });
  });
});

describe('what the thread pages ask for, over the wire', () => {
  it('gives the owner alone the starting messages, one conversation and what came before a channel', async () => {
    const stack = await buildStack();
    addOwner(stack);
    const page = await connectPeer(stack);
    const ann = await connectPeer(stack, { handle: 'ann' });
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    const send = (body: string, extra: object = {}): Promise<SendResult> =>
      req<SendResult>(ann.client, { type: 'send', threadId: null, to: ['boss'], body, ...extra });
    const old = stack.store.createThread('ann', 1);
    const { id } = stack.store.appendMessage({ threadId: old, sender: 'ann', body: 'before channels', deliveredBody: 'before channels', truncated: false, refs: [], mode: 'push', isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: 1 });
    stack.store.addDeliveries(id, ['boss'], 1);
    const one = await send('which port?', { kind: 'question' });
    const two = await send('which host?', { kind: 'question' });
    await req(page.client, { type: 'reply', messageId: one.messageId, body: '8080' });
    await req(page.client, { type: 'thread-update', threadId: one.threadId, note: 'ports are fixed' });
    const view = (extra: object): Promise<ThreadResult> => req<ThreadResult>(page.client, { type: 'thread', threadId: one.threadId, sinceSeq: null, full: false, ...extra });
    const roots = await view({ roots: true });
    expect(roots).toMatchObject({ messages: [], moreRoots: 0, direct: 'ann', note: 'ports are fixed', label: 'Direct: ann' });
    expect(roots.earlier).toEqual([{ threadId: old, first: 'before channels', messages: 1, lastAt: 1 }]);
    expect(roots.roots!.map((r) => [r.id, r.replies, r.repliers, r.waitsFor, r.lastReplyAt !== null])).toEqual([
      [two.messageId, 0, [], ['boss'], false],
      [one.messageId, 1, ['boss'], [], true],
    ]);
    const whole = await view({ root: one.messageId });
    expect(whole.messages.map((m) => [m.body, m.deliveries!.length])).toEqual([['which port?', 1], ['8080', 1]]);
    expect((await view({ messageId: whole.messages[1]!.id })).root).toBe(one.messageId);
    const older = await view({ roots: true, before: roots.roots![0]!.seq });
    expect(older.roots!.map((r) => r.id)).toEqual([one.messageId]);
    expect(await view({ roots: true, before: older.roots![0]!.seq })).toMatchObject({ roots: [], moreRoots: 0 });
    await expect(view({ root: id })).rejects.toMatchObject({ code: 'bad_request' });
    await expect(req(ann.client, { type: 'thread', threadId: one.threadId, sinceSeq: null, full: false, roots: true })).rejects.toMatchObject({ code: 'bad_request' });
    expect((await req<ThreadListEntry[]>(page.client, { type: 'threads' }))[0]).toMatchObject({ direct: 'ann', note: 'ports are fixed' });
    expect((await req<ThreadListEntry[]>(ann.client, { type: 'threads' }))[0]).not.toHaveProperty('note');
    await expect(req(page.client, { type: 'thread-update', threadId: one.threadId, purpose: 5 })).rejects.toMatchObject({ code: 'bad_request' });
    expect(await req(page.client, { type: 'thread-update', threadId: one.threadId, purpose: 'ports' })).toMatchObject({ purpose: 'ports' });
    await req(ann.client, { type: 'send', threadId: null, to: ['boss'], body: 'x', topic: 't', purpose: 'p' });
  });

  it('keeps a second question of the channel waiting in the inbox when the owner answers the first', async () => {
    const stack = await buildStack();
    addOwner(stack);
    const page = await connectPeer(stack);
    const ann = await connectPeer(stack, { handle: 'ann' });
    await req(page.client, { type: 'register', clientKind: 'cli', owner: true, dashboard: true });
    const ask = (body: string): Promise<SendResult> => req<SendResult>(ann.client, { type: 'send', threadId: null, to: ['boss'], body, kind: 'question' });
    const one = await ask('which port?');
    const two = await ask('which host?');
    await req(page.client, { type: 'reply', messageId: one.messageId, body: '8080' });
    expect((await req<InboxResult>(page.client, { type: 'inbox', unreadOnly: true })).waits)
      .toEqual([{ conversation: -two.messageId, id: two.messageId, root: two.messageId }]);
  });

  it('puts the tree\'s facts on each thread of the map, in the longer list too', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const ann = await connectPeer(stack, { handle: 'ann' });
    await connectPeer(stack, { handle: 'ben' });
    const sent = await req<SendResult>(ann.client, { type: 'send', threadId: null, to: ['ben'], body: 'ready?', kind: 'question' });
    await req(ann.client, { type: 'send', threadId: null, to: ['ben'], body: 'and now?' });
    const mine = await req<SendResult>(ann.client, { type: 'send', threadId: null, to: ['boss'], body: 'fyi', kind: 'fyi' });
    const { threads } = await req<MapResult>(owner.client, { type: 'map', sinceMs: 0, tree: true });
    expect(threads).toEqual([
      expect.objectContaining({ threadId: mine.threadId, direct: 'ann', title: 'Direct: ann', conversations: 1, parent: null, waitsFor: [], participants: ['ann', 'boss'] }),
      expect.objectContaining({ threadId: sent.threadId, general: true, title: 'General: ann, ben', conversations: 2, waitsFor: ['ben'], participants: ['ann', 'ben'] }),
    ]);
  });
});

describe('the handoff of a full thread, over the wire', () => {
  it('gives it to a session that asks for the first rows, and to the owner with every read', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const ann = await connectPeer(stack, { handle: 'ann' });
    const id = stack.store.createThread('ann', 1);
    stack.store.appendMessage({ threadId: id, sender: 'ann', body: 'b', deliveredBody: 'b', truncated: false, refs: [], mode: 'push', isReply: false, inReplyTo: null, verdict: null, via: null, kind: null, supersedes: null, createdAt: 1 });
    stack.store.setHandoff(id, 'Handoff of t1');
    const read = async (who: Peer, sinceSeq: number | null): Promise<string | undefined> =>
      (await req<ThreadResult>(who.client, { type: 'thread', threadId: id, sinceSeq, full: false })).handoff;
    expect([await read(ann, null), await read(ann, -1), await read(owner, null)]).toEqual([undefined, 'Handoff of t1', 'Handoff of t1']);
    expect(stack.store.knowsHandoff('ann', id, 0)).toBe(true);
  });
});

describe('files', () => {
  const bytesOf = (length: number): Buffer => Buffer.from(Array.from({ length }, (_, i) => i % 251));
  const PNG = Buffer.from('\x89PNG\r\n\x1a\ninvented', 'latin1');
  const NOTE = Buffer.from('a short note');
  const pathOf = (stack: Stack, bytes: Buffer, ending: string): string => join(stack.home, 'files', shaOf(bytes) + ending);
  const put = (peer: Peer, msg: Record<string, unknown>): Promise<FilePutResult> =>
    req<FilePutResult>(peer.client, { type: 'file-put', name: 'n.txt', size: 4, offset: 0, data: Buffer.from('abcd').toString('base64'), ...msg });
  const get = (peer: Peer, fileId: number, offset = 0): Promise<FileGetResult> => req<FileGetResult>(peer.client, { type: 'file-get', fileId, offset });
  const send = (peer: Peer, to: string[], files: number[] | undefined, body = 'see this'): Promise<SendResult> =>
    req<SendResult>(peer.client, { type: 'send', threadId: null, to, body, newThread: true, ...(files === undefined ? {} : { files }) });
  const attached = (stack: Stack): number => {
    const raw = new Database(stack.paths.dbPath, { readonly: true });
    const { n } = raw.prepare('SELECT count(*) AS n FROM message_files').get() as { n: number };
    raw.close();
    return n;
  };
  const bodyIn = async (peer: Peer, threadId: number): Promise<string> =>
    (await req<ThreadResult>(peer.client, { type: 'thread', threadId, sinceSeq: -1, full: true })).messages[0]!.body as string;

  it('lists the files of a thread, newest message first, only where mentions are asked for', async () => {
    const stack = await buildStack();
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await connectPeer(stack, { handle: 'bob' });
    const plan = await uploadFile(alpha.client, 'plan.png', PNG);
    const note = await uploadFile(alpha.client, 'note.txt', NOTE);
    const last = await uploadFile(alpha.client, 'last.txt', NOTE);
    const first = await send(alpha, ['bob'], [plan.id, note.id]);
    const then = await req<ReplyResult>(alpha.client, { type: 'reply', messageId: first.messageId, body: 'more', files: [last.id] });
    const open = { type: 'thread', threadId: first.threadId, sinceSeq: null, full: false };
    expect((await req<ThreadResult>(alpha.client, { ...open, mentions: true })).attached).toEqual(
      [{ messageId: then.messageId, ...last }, { messageId: first.messageId, ...plan }, { messageId: first.messageId, ...note }]);
    expect(await req<ThreadResult>(alpha.client, open)).not.toHaveProperty('attached');
  });

  it.each<[string, number]>([['of three pieces', FILE_PIECE * 2 + 5], ['that ends with a full piece', FILE_PIECE * 2]])('takes a file %s and gives it back whole', async (_, length) => {
    const stack = await buildStack();
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const bytes = bytesOf(length);
    const file = await uploadFile(alpha.client, '../up/a\nb.bin', bytes);
    expect(file).toEqual({ id: 1, name: 'ab.bin', type: 'application/octet-stream', size: length });
    await send(alpha, ['bob'], [file.id]);
    const first = await get(bob, file.id);
    expect(shaOf(await downloadFile(bob.client, first))).toBe(shaOf(bytes));
    expect(await filePiece(bob.client, file.id, length)).toMatchObject({ data: '', end: true, sha: shaOf(bytes) });
    expect([statSync(join(stack.home, 'files')).mode & 0o777, statSync(pathOf(stack, bytes, '')).mode & 0o777]).toEqual([0o700, 0o600]);
    // The same content again is one file on disk and a second row.
    expect((await uploadFile(alpha.client, 'again', bytes)).id).toBe(2);
    expect(readdirSync(join(stack.home, 'files'))).toEqual([shaOf(bytes)]);
  });

  it('shows each session one line for a file, where it runs, and others the field alone', async () => {
    const stack = await buildStack();
    const owner = await connectOwner(stack);
    const alpha = await connectAdapter(stack, 'alpha', 5801);
    const bob = await connectAdapter(stack, 'bob', 5802);
    const far = await connectAdapter(stack, 'far', 5803, { host: { ...hostRef(stack, 5803), machine: '0a000000-0000-4000-8000-00000000000f' } });
    const plan = await uploadFile(alpha.client, 'plan.png', PNG);
    const note = await uploadFile(alpha.client, 'note.txt', NOTE);
    const sent = await send(alpha, ['bob', 'far'], [plan.id, note.id]);
    const here = 'see this\n[file f1 "plan.png", picture, 16 B: ' + pathOf(stack, PNG, '.png') + ']\n[file f2 "note.txt", text, 12 B: ' + pathOf(stack, NOTE, '.txt') + ']';
    const away = 'see this\n[file f1 "plan.png", picture, 16 B: run murmur file f1]\n[file f2 "note.txt", text, 12 B: run murmur file f2]';
    expect(pushesOf(bob)[0]!.payload.text).toContain(']\n' + here + '\n(answer only');
    expect(pushesOf(far)[0]!.payload.text).toContain(']\n' + away + '\n(answer only');
    expect(pushesOf(bob)[0]!.payload.message).toMatchObject({ body: 'see this', files: [plan, note] });
    expect(await bodyIn(bob, sent.threadId)).toBe(here);
    expect(await bodyIn(far, sent.threadId)).toBe(away);
    expect(await bodyIn(owner, sent.threadId)).toBe('see this');
    expect((await req<ReadResult>(bob.client, { type: 'read', ids: [sent.messageId] })).messages[0]).toMatchObject({ body: here, files: [plan, note] });
    expect((await req<InboxResult>(far.client, { type: 'inbox', unreadOnly: false })).threads[0]!.messages[0]!.files).toEqual([plan, note]);
    // A reply held for a wait, and a connection that reads without registering.
    const wait = req<WaitResult>(alpha.client, { type: 'wait', threadId: sent.threadId, until: 'any_replied', timeoutMs: 5000 });
    await yieldTurn();
    const back = await uploadFile(bob.client, 'back.txt', NOTE);
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: sent.messageId, body: 'done', files: [back.id] });
    const [reply] = (await wait).replies;
    expect(reply).toMatchObject({ body: 'done\n[file f3 "back.txt", text, 12 B: ' + pathOf(stack, NOTE, '.txt') + ']', files: [back] });
    // The owner reads on a page, which draws the files itself.
    const ruled = await req<SendResult>(owner.client, { type: 'send', threadId: null, to: ['bob'], body: 'a ruling' });
    const answered = req<WaitResult>(owner.client, { type: 'wait', threadId: ruled.threadId, until: 'any_replied', timeoutMs: 5000 });
    await yieldTurn();
    const theirs = await uploadFile(bob.client, 'b.txt', NOTE);
    await req<ReplyResult>(bob.client, { type: 'reply', messageId: ruled.messageId, body: 'ok', files: [theirs.id] });
    expect((await answered).replies[0]).toMatchObject({ body: 'ok', files: [theirs] });
    const bare = await connectPeer(stack);
    expect(await bodyIn(bare, sent.threadId)).toBe(here);
    const remote = await req<ThreadResult>(bare.client, { type: 'thread', threadId: sent.threadId, sinceSeq: -1, full: true, away: true });
    expect(remote.messages[0]!.body).toBe(away);
    // Without files a message reads as it did, and has no field.
    const plain = await send(alpha, ['bob'], undefined, 'no file');
    const [shown] = (await req<ThreadResult>(bob.client, { type: 'thread', threadId: plain.threadId, sinceSeq: -1, full: true })).messages;
    expect([shown!.body, 'files' in shown!]).toEqual(['no file', false]);
  });

  it.each<[Record<string, unknown>, string]>([
    [{ size: 0 }, 'an empty file is refused'],
    [{ size: FILE_MAX + 1 }, 'a file is at most 10 MB'],
    [{ size: 4.5 }, 'size must be a whole number of bytes'],
    [{ size: -1 }, 'size must be a whole number of bytes'],
    [{ offset: 2 }, 'offset must be 0, what has arrived'],
    [{ size: 3 }, 'more bytes than the size said'],
  ])('refuses the upload %j', async (msg, message) => {
    const stack = await buildStack();
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await expect(put(alpha, msg)).rejects.toMatchObject({ code: 'bad_request', message });
    expect(existsSync(join(stack.home, 'files'))).toBe(false);
  });

  it('keeps one unfinished upload for a connection, from the offset that has arrived', async () => {
    const stack = await buildStack();
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    const other = await connectPeer(stack, { handle: 'bob' });
    expect(await put(alpha, { size: 8 })).toEqual({ got: 4 });
    await expect(put(alpha, { size: 8, offset: 6 })).rejects.toMatchObject({ message: 'offset must be 4, what has arrived' });
    await expect(put(other, { size: 8, offset: 4 })).rejects.toMatchObject({ message: 'offset must be 0, what has arrived' });
    expect(await put(alpha, { size: 8 })).toEqual({ got: 4 });
    expect((await put(alpha, { size: 8, offset: 4 })).file).toMatchObject({ size: 8 });
  });

  it('takes no more than all files may take, each content counted once', async () => {
    const stack = await buildStack(undefined, { fileTotalMax: 20 });
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await uploadFile(alpha.client, 'note.txt', NOTE);
    await uploadFile(alpha.client, 'copy.txt', NOTE);
    await expect(uploadFile(alpha.client, 'plan.png', PNG)).rejects.toMatchObject({ code: 'bad_request', message: 'the files are full: 20 B in all' });
  });

  it('gives an unsent file to who uploaded it alone, and sends all files of a message or none', async () => {
    const stack = await buildStack();
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    const bob = await connectPeer(stack, { handle: 'bob' });
    const file = await uploadFile(alpha.client, 'note.txt', NOTE);
    const mine = await uploadFile(bob.client, 'mine.txt', NOTE);
    expect((await get(alpha, file.id)).file).toEqual(file);
    await expect(get(bob, file.id)).rejects.toMatchObject({ code: 'unknown_file', message: 'unknown file: 1' });
    await expect(get(bob, 99)).rejects.toMatchObject({ code: 'unknown_file', message: 'unknown file: 99' });
    await expect(send(bob, ['alpha'], [mine.id, file.id])).rejects.toMatchObject({ code: 'unknown_file' });
    await expect(send(bob, ['alpha'], [mine.id, 99])).rejects.toMatchObject({ code: 'unknown_file' });
    for (const files of [[], [mine.id, mine.id], [1, 2, 3, 4, 5, 6]]) {
      await expect(send(bob, ['alpha'], files)).rejects.toMatchObject({ code: 'bad_request', message: 'a message takes 1 to 5 files, each once' });
    }
    const ask = await send(alpha, ['bob'], undefined, 'ask');
    await expect(req(bob.client, { type: 'reply', messageId: ask.messageId, body: 'x', files: [file.id] })).rejects.toMatchObject({ code: 'unknown_file' });
    expect(attached(stack)).toBe(0);
    await send(alpha, ['bob'], [file.id]);
    await expect(get(bob, file.id, -1)).rejects.toMatchObject({ code: 'bad_request', message: 'offset must be 0 to 12' });
    await expect(get(bob, file.id, 13)).rejects.toMatchObject({ code: 'bad_request' });
    await expect(get(bob, file.id, 0.5)).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('clears after a day only what was never sent, content with its last row, and a temporary file left behind', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const stack = await buildStack();
    const alpha = await connectPeer(stack, { handle: 'alpha' });
    await connectPeer(stack, { handle: 'bob' });
    const kept = await uploadFile(alpha.client, 'kept.txt', NOTE);
    await uploadFile(alpha.client, 'same.txt', NOTE);
    const lost = await uploadFile(alpha.client, 'lost.png', PNG);
    const gone = Buffer.from('gone from the disk already');
    await uploadFile(alpha.client, 'gone.txt', gone);
    rmSync(pathOf(stack, gone, '.txt'));
    await send(alpha, ['bob'], [kept.id]);
    const aside = pathOf(stack, PNG, '.png') + '.ab.tmp';
    writeFileSync(aside, 'half');
    utimesSync(aside, new Date(0), new Date(0));
    vi.advanceTimersByTime(23 * 60 * 60_000);
    expect(stack.store.fileById(lost.id)).not.toBeNull();
    vi.advanceTimersByTime(2 * 60 * 60_000);
    expect([kept.id, 2, lost.id, 4].map((id) => stack.store.fileById(id) !== null)).toEqual([true, false, false, false]);
    expect(readdirSync(join(stack.home, 'files'))).toEqual([shaOf(NOTE) + '.txt']);
  });
});
