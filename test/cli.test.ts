import { MAX_BODY_CHARS } from '../src/protocol.js';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHA, fakeService } from './fixtures/entire-service.js';
import { fillInbox, fillThread } from './fixtures/full.js';
import { list, message, result } from './fixtures/handoff-page.js';
import { loopbackPort } from './fixtures/port.js';
import { usageRows } from './fixtures/usage.js';
import { THREAD_CAP } from '../src/protocol.js';
import { WorkFile } from '../src/commits.js';
import { checkpointRef, commit, fakeEntire, fakeHosts, fakeTool, git, newRepo, scriptTool, textOf } from './fixtures/tools.js';
import { Broker } from '../src/broker.js';
import * as cliModule from '../src/cli.js';
import { identityMessage, nameMessage, newOwnerHandle } from '../src/cli-identity.js';
import { thisMachine, thisMachineRef } from '../src/machine.js';
import { Ntfy } from '../src/ntfy.js';
import { runCli } from '../src/cli.js';
import { Access } from '../src/access.js';
import { startDashboard } from '../src/dashboard.js';
import type { CliIo } from '../src/cli.js';
import { MurmurError } from '../src/protocol.js';
import { MurmurClient } from '../src/client.js';
import { ensureHome, getPaths, readToken } from '../src/config.js';
import type { MurmurPaths } from '../src/config.js';
import { MurmurCore } from '../src/core.js';
import { INSTALL_CLIENTS } from '../src/install.js';
import type { HostInfo, ProcInfo } from '../src/proc.js';
import type { ClientMessage, RegisterResult, SendResult, ServerEvent, StatusResult } from '../src/protocol.js';
import { Store } from '../src/store.js';

// runCli with injected io against a real broker stack. Three contained
// stand-ins keep the process clean: child_process.spawn (serve --daemon
// must not fork a real detached broker), runMcpServer (the mcp command
// would bind stdio and never return), and os.homedir (install must never
// touch the real ~/.claude.json).

const spawnState = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }>,
  unrefs: 0,
  // For a test that needs a stand-in tool to run.
  real: false,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (cmd: string, args: string[], opts: Record<string, unknown>) => {
      if (spawnState.real) return actual.spawn(cmd, args, opts);
      spawnState.calls.push({ cmd, args, opts });
      return {
        unref: () => {
          spawnState.unrefs += 1;
        },
      };
    },
  };
});

const mcpState = vi.hoisted(() => ({ runs: 0, mode: 'ok' as 'ok' | 'throw-string' }));

vi.mock('../src/mcp.js', () => ({
  runMcpServer: async () => {
    mcpState.runs += 1;
    if (mcpState.mode === 'throw-string') {
      throw 'mcp exploded as a string';
    }
  },
}));

// currentHost is what identity depends on (hooks, send, reply, name); the
// broker keeps the real process helpers but reads a fixed table, so the
// sessions the tests announce are "alive" without real processes.
const loginState = vi.hoisted(() => ({ username: 'Renn' as string | null }));

const hostState = vi.hoisted(() => ({ host: null as unknown }));

vi.mock('../src/proc.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/proc.js')>();
  return { ...actual, currentHost: () => hostState.host };
});

// Lets one test say the port is free when it is not, as if it was taken in between.
const holderState = vi.hoisted(() => ({ answer: null as 'nobody' | null }));

vi.mock('../src/address.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/address.js')>();
  return { ...actual, defaultHost: () => Promise.resolve('studio.lan'), whoHolds: (port: number, token: string) => (holderState.answer === null ? actual.whoHolds(port, token) : Promise.resolve(holderState.answer)) };
});

// Where the names the dashboard command tries lead; no test looks one up for real.
const dnsState = vi.hoisted(() => ({ names: {} as Record<string, string[]> }));

vi.mock('node:dns/promises', () => ({
  lookup: (name: string) => Promise.resolve((dnsState.names[name] ?? []).map((address) => ({ address }))),
}));

const osState = vi.hoisted(() => ({ home: '' }));

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  const fs = await import('node:fs');
  const path = await import('node:path');
  osState.home = fs.mkdtempSync(path.join(actual.tmpdir(), 'murmur-cli-home-'));
  return {
    ...actual,
    homedir: () => osState.home,
    userInfo: () => {
      if (loginState.username === null) {
        throw new Error('no such user');
      }
      return { ...actual.userInfo(), username: loginState.username };
    },
  };
});

interface Capture {
  out: string[];
  err: string[];
  opened: string[];
  io: CliIo;
}

function capture(): Capture {
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  return {
    out,
    err,
    opened,
    io: {
      openUrl: (url: string) => {
        opened.push(url);
      },
      out: (s: string) => {
        out.push(s);
      },
      err: (s: string) => {
        err.push(s);
      },
    },
  };
}

function req<T>(client: MurmurClient, msg: Record<string, unknown>): Promise<T> {
  return client.request<T>(msg as unknown as Omit<ClientMessage, 'v' | 'id'>);
}

// Swaps process.stdin for a finite Readable so cmdHook's readAllStdin sees
// an end event (the worker's real stdin is a pipe that never ends).
async function withStdin<T>(text: string, fn: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin');
  const readable = new Readable({
    read: () => {},
  });
  readable.push(text);
  readable.push(null);
  Object.defineProperty(process, 'stdin', { value: readable, configurable: true, enumerable: true });
  try {
    return await fn();
  } finally {
    if (original !== undefined) {
      Object.defineProperty(process, 'stdin', original);
    }
  }
}

// Announces an agent session to the broker the way a session-start hook does.
async function startSession(handle: string, host: HostInfo, client = 'claude'): Promise<void> {
  const conn = await MurmurClient.connect({ socketPath: paths.socketPath, token });
  clients.push(conn);
  await req(conn, {
    type: 'session',
    event: 'session-start',
    client,
    cliSessionId: null,
    host: { hostPid: host.hostPid, hostStart: host.hostStart },
    handle,
  });
}

async function settle(pred: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 10000;
  while (!(await pred())) {
    if (Date.now() > deadline) {
      throw new Error('timed out waiting for ' + label);
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
  }
}

const FAKE_TABLE = new Map<number, ProcInfo>([
  [9001, { ppid: 1, start: 'S1', comm: 'claude' }],
  [9002, { ppid: 1, start: 'S2', comm: 'codex' }],
  // The run that ends and the fresh one of the handoff test.
  [9011, { ppid: 1, start: 'S11', comm: 'claude' }],
  [9012, { ppid: 1, start: 'S12', comm: 'claude' }],
]);
const hostOf = (pid: number, start: string, ancestors: number[] = [pid]): HostInfo => ({ hostPid: pid, hostStart: start, ancestors });

let home = '';
let paths: MurmurPaths;
let token = '';
let store: Store;
let broker: Broker;
let initCapture: Capture;
const clients: MurmurClient[] = [];
const extraHomes: string[] = [];
const savedHome = process.env.MURMUR_HOME;
const savedHandle = process.env.MURMUR_HANDLE;

async function connectPeer(handle: string, display?: string): Promise<{ client: MurmurClient; events: ServerEvent[] }> {
  const events: ServerEvent[] = [];
  const client = await MurmurClient.connect({
    socketPath: paths.socketPath,
    token,
    onEvent: (ev) => {
      events.push(ev);
    },
  });
  clients.push(client);
  const msg: Record<string, unknown> = { type: 'register', handle, clientKind: 'mcp' };
  if (display !== undefined) {
    msg.display = display;
  }
  await req<RegisterResult>(client, msg);
  return { client, events };
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'murmur-cli-'));
  process.env.MURMUR_HOME = home;
  paths = getPaths(home);
  // init runs before any broker exists: it creates the home, the token and
  // the owner peer on its own.
  initCapture = capture();
  const code = await runCli(['init'], initCapture.io);
  expect(code).toBe(0);
  store = Store.open(paths.dbPath);
  const core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} }, undefined, () => FAKE_TABLE);
  broker = await Broker.start({ paths, store, core });
  token = readToken(paths);
});

afterEach(() => {
  hostState.host = null;
  process.env.MURMUR_HOME = home;
  if (savedHandle === undefined) {
    delete process.env.MURMUR_HANDLE;
  } else {
    process.env.MURMUR_HANDLE = savedHandle;
  }
  vi.restoreAllMocks();
});

afterAll(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  await broker.stop();
  store.close();
  rmSync(home, { recursive: true, force: true });
  for (const extra of extraHomes.splice(0)) {
    rmSync(extra, { recursive: true, force: true });
  }
  rmSync(osState.home, { recursive: true, force: true });
  if (savedHome === undefined) {
    delete process.env.MURMUR_HOME;
  } else {
    process.env.MURMUR_HOME = savedHome;
  }
});

describe('entry guard', () => {
  it('does not run the CLI on import when argv[1] points elsewhere', () => {
    const entryUrl = pathToFileURL(process.argv[1] ?? '').href;
    expect(entryUrl).not.toBe(new URL('../src/cli.ts', import.meta.url).href);
    expect(typeof cliModule.runCli).toBe('function');
    expect(Object.keys(cliModule)).toEqual(['runCli']);
  });

  it('runs the CLI and exits with its code when imported as the entry module', async () => {
    const cliPath = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const exits: number[] = [];
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number | string | null) => {
      exits.push(Number(code));
      return undefined as never;
    }) as (code?: number | string | null) => never);
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const savedArgv = process.argv;
    try {
      // First, an import with argv[1] unset: the entry guard's fallback
      // spelling is evaluated and must not run the CLI.
      process.argv = ['murmur', undefined as unknown as string, 'definitely-not-a-command'];
      await import('../src/cli.ts?murmur-entry-unset');
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
      // Then the entry spelling: under vitest a query string on the dynamic
      // import may or may not show up in import.meta.url, so both spellings
      // of argv[1] are tried until the CLI runs.
      for (const entry of [cliPath, cliPath + '?murmur-entry-probe']) {
        if (exits.length > 0) {
          break;
        }
        process.argv = ['murmur', entry, 'definitely-not-a-command'];
        await import('../src/cli.ts?murmur-entry-probe=' + String(exits.length));
        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }
    } finally {
      process.argv = savedArgv;
      exitSpy.mockRestore();
      stderrSpy.mockRestore();
    }
    expect(exits).toEqual([1]);
  });
});

describe('argv holes', () => {
  it('send stops flag parsing at a hole and reports missing targets', async () => {
    const cap = capture();
    const argv = ['send', '--mode', 'push', undefined as unknown as string];
    expect(await runCli(argv, cap.io)).toBe(1);
    expect(cap.err.join('')).toContain('murmur send: missing targets');
  });

  it('thread stops flag parsing at a hole and reports the missing id', async () => {
    const cap = capture();
    const argv = ['thread', '--full', undefined as unknown as string];
    expect(await runCli(argv, cap.io)).toBe(1);
    expect(cap.err.join('')).toContain('murmur thread: missing thread id');
  });
});

describe('init', () => {
  it('printed the home and created the owner peer, token and database', () => {
    expect(initCapture.out.join('')).toBe(home + '\n');
    expect(initCapture.err).toEqual([]);
    expect(existsSync(paths.tokenPath)).toBe(true);
    expect(existsSync(paths.dbPath)).toBe(true);
    const renn = store.getPeer('renn');
    expect(renn).not.toBeNull();
    expect(renn?.isOwner).toBe(true);
  });

  it('is idempotent and keeps the token', async () => {
    const before = readFileSync(paths.tokenPath, 'utf8');
    const cap = capture();
    expect(await runCli(['init'], cap.io)).toBe(0);
    expect(cap.out.join('')).toBe(home + '\n');
    expect(readFileSync(paths.tokenPath, 'utf8')).toBe(before);
    expect(store.getPeer('renn')?.isOwner).toBe(true);
  });
});

describe('the owner\'s name in a new home', () => {
  afterEach(() => {
    loginState.username = 'Renn';
  });

  it.each<[string | null, string]>([
    ['Jane.Q_Doe', 'jane-q-doe'],
    ['-Admin$', 'admin'],
    ['a'.repeat(60), 'a'.repeat(48)],
    ['x', 'owner'],
    ['Team', 'owner'],
    [null, 'owner'],
  ])('makes %s into %s', (username, handle) => {
    loginState.username = username;
    expect(newOwnerHandle()).toBe(handle);
  });

  const ownersOf = (dir: string): string[] => {
    const seeded = Store.open(getPaths(dir).dbPath);
    try {
      return seeded.listPeers().filter((peer) => peer.isOwner).map((peer) => peer.handle);
    } finally {
      seeded.close();
    }
  };

  it('takes the name init is given, keeps it, and points at Settings for another', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-cli-init-'));
    extraHomes.push(dir);
    const before = process.env.MURMUR_HOME;
    process.env.MURMUR_HOME = dir;
    try {
      for (const bad of ['No Good', 'team']) {
        const refused = capture();
        expect(await runCli(['init', bad], refused.io)).toBe(1);
        expect(refused.err.join('')).toBe('murmur: invalid handle: ' + bad + '\n');
      }
      expect(await runCli(['init', 'sam'], capture().io)).toBe(0);
      for (const same of [['init'], ['init', 'sam']]) {
        const quiet = capture();
        expect(await runCli(same, quiet.io)).toBe(0);
        expect(quiet.err).toEqual([]);
      }
      const other = capture();
      expect(await runCli(['init', 'alex'], other.io)).toBe(0);
      expect(other.err.join('')).toBe('murmur: this home belongs to sam; change the name in the dashboard under Settings\n');
      expect(ownersOf(dir)).toEqual(['sam']);
    } finally {
      process.env.MURMUR_HOME = before;
    }
  });
});

describe('usage and unknown commands', () => {
  it('prints usage and exits 1 with no command', async () => {
    const cap = capture();
    expect(await runCli([], cap.io)).toBe(1);
    expect(cap.out).toEqual([]);
    expect(cap.err.join('')).toContain('usage: murmur <command> [args]');
    expect(cap.err.join('')).toContain('install <claude|codex|gemini|zcode|opencode|hummin>');
    expect(cap.err.join('')).toContain('handles stay');
  });

  it('names an unknown command and exits 1', async () => {
    const cap = capture();
    expect(await runCli(['frobnicate'], cap.io)).toBe(1);
    expect(cap.err.join('')).toContain('murmur: unknown command: frobnicate');
    expect(cap.err.join('')).toContain('usage: murmur <command> [args]');
  });

  it('falls back to the process streams when no io is injected', async () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    expect(await runCli(['nope'])).toBe(1);
    expect(stderrSpy).toHaveBeenCalled();
    expect(String(stderrSpy.mock.calls[0]?.[0])).toContain('unknown command: nope');
    expect(await runCli(['init'])).toBe(0);
    expect(String(stdoutSpy.mock.calls[0]?.[0])).toBe(home + '\n');
    // Partial io: only out injected, err falls back to the stream.
    const out: string[] = [];
    expect(
      await runCli(['nope'], {
        out: (s: string) => {
          out.push(s);
        },
      }),
    ).toBe(1);
    expect(out).toEqual([]);
    expect(stderrSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe('send', () => {
  it('parses comma targets and a multi word body, printing one line per delivery', async () => {
    await connectPeer('alice');
    await connectPeer('bob', 'Bob B');
    const cap = capture();
    const code = await runCli(['send', 'alice, ,bob', 'hello', 'multi', 'word', 'body'], cap.io);
    expect(code).toBe(0);
    expect(cap.err).toEqual([]);
    const lines = cap.out.join('').split('\n').filter((l) => l.length > 0);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe('alice: queued');
    expect(lines[1]).toBe('bob: queued');
    expect(lines[3]).toBe('opened a general thread of alice, bob, renn');
    expect(lines[2]).toMatch(/^message \d+ thread \d+ seq 0$/);
    const match = /^message (\d+) thread (\d+) seq 0$/.exec(lines[2] ?? '');
    const messageId = Number(match?.[1]);
    const row = store.messageById(messageId);
    expect(row?.body).toBe('hello multi word body');
    expect(row?.sender).toBe('renn');
    expect(row?.mode).toBe('push');
    expect(store.getDeliveries(messageId).map((d) => d.recipient)).toEqual(['alice', 'bob']);
    expect(store.getPeer('renn')?.isOwner).toBe(true);
  });

  it('honors --mode, --refs and --thread flags anywhere in the arguments', async () => {
    const existing = store.threadMessages(1, null);
    expect(existing.length).toBeGreaterThan(0);
    const cap = capture();
    const code = await runCli(
      ['send', '--mode', 'notify', 'bob', 'second', '--refs', 'alice, carol,', 'message', 'here', '--thread', '1'],
      cap.io,
    );
    expect(code).toBe(0);
    const lines = cap.out.join('').split('\n').filter((l) => l.length > 0);
    expect(lines[0]).toBe('bob: queued');
    expect(lines[1]).toMatch(/^message \d+ thread 1 seq 1$/);
    const messageId = Number(/^message (\d+)/.exec(lines[1] ?? '')?.[1]);
    const row = store.messageById(messageId);
    expect(row?.body).toBe('second message here');
    expect(row?.mode).toBe('notify');
    expect(row?.threadId).toBe(1);
    expect(JSON.parse(row?.refsJson ?? '[]')).toEqual(['alice', 'carol']);
  });

  it('rejects flags without values and bad thread ids', async () => {
    const noValue = capture();
    expect(await runCli(['send', 'bob', 'hi', '--mode'], noValue.io)).toBe(1);
    expect(noValue.err.join('')).toContain('murmur send: flag --mode needs a value');
    expect(noValue.err.join('')).toContain('usage: murmur send <targets> <body...>');
    const badThread = capture();
    expect(await runCli(['send', 'bob', 'hi', '--thread', 'x'], badThread.io)).toBe(1);
    expect(badThread.err.join('')).toContain('murmur send: --thread needs a non-negative integer, got: x');
    const negative = capture();
    expect(await runCli(['send', '--thread', '-4', 'bob', 'hi'], negative.io)).toBe(1);
    expect(negative.err.join('')).toContain('non-negative integer, got: -4');
  });

  it('requires targets and a body', async () => {
    const noTargets = capture();
    expect(await runCli(['send'], noTargets.io)).toBe(1);
    expect(noTargets.err.join('')).toContain('murmur send: missing targets');
    const noBody = capture();
    expect(await runCli(['send', 'bob'], noBody.io)).toBe(1);
    expect(noBody.err.join('')).toContain('murmur send: missing body');
    const onlyFlags = capture();
    expect(await runCli(['send', '--mode', 'push'], onlyFlags.io)).toBe(1);
    expect(onlyFlags.err.join('')).toContain('missing targets');
  });

  it('exits 1 with the broker message on a MurmurError', async () => {
    const cap = capture();
    expect(await runCli(['send', 'nobody-here', 'hi', 'there'], cap.io)).toBe(1);
    expect(cap.out).toEqual([]);
    expect(cap.err.join('')).toBe('unknown handle: nobody-here\n');
  });

  it('registers and sends as another handle with --as', async () => {
    // A dedicated recipient so the unread counts the status test pins stay
    // untouched.
    await connectPeer('probe-b');
    const cap = capture();
    const code = await runCli(['send', '--as', 'probe-a', 'probe-b', 'hello', 'from', 'probe'], cap.io);
    expect(code).toBe(0);
    expect(cap.err).toEqual([]);
    const lines = cap.out.join('').split('\n').filter((l) => l.length > 0);
    expect(lines[0]).toBe('probe-b: queued');
    expect(lines[1]).toMatch(/^message \d+ thread \d+ seq 0$/);
    const messageId = Number(/^message (\d+)/.exec(lines[1] ?? '')?.[1]);
    // The register went out under probe-a: a fresh peer row with no display
    // name, and the message row records probe-a as the sender.
    expect(store.getPeer('probe-a')?.display).toBeNull();
    expect(store.getPeer('probe-a')?.isOwner).toBe(false);
    expect(store.messageById(messageId)?.sender).toBe('probe-a');
  });

  it('rejects an invalid --as handle with exit 1 before connecting', async () => {
    const cap = capture();
    expect(await runCli(['send', '--as', 'Bad_Handle', 'alice', 'hi'], cap.io)).toBe(1);
    expect(cap.err.join('')).toBe('invalid handle: Bad_Handle\n');
    expect(cap.out).toEqual([]);
    expect(store.getPeer('Bad_Handle')).toBeNull();
  });
});

describe('status', () => {
  it('prints one line per peer with presence, unread and optional display', async () => {
    const cap = capture();
    expect(await runCli(['status'], cap.io)).toBe(0);
    const lines = cap.out.join('').split('\n').filter((l) => l.length > 0);
    const alice = lines.find((l) => l.startsWith('alice '));
    const bob = lines.find((l) => l.startsWith('bob '));
    const renn = lines.find((l) => l.startsWith('renn '));
    expect(alice).toBe('alice online unread 1');
    expect(bob).toBe('bob online unread 2 Bob B');
    // The CLI connection for send has already closed: renn is seen recently
    // but has no live connection.
    expect(renn).toBe('renn presumed-offline unread 0');
  });
});

describe('thread', () => {
  it('prints a digest, full bodies and honors --since', async () => {
    const cap = capture();
    expect(await runCli(['send', 'alice', 'line one\nline two', 'tail'], cap.io)).toBe(0);
    const threadId = Number(/thread (\d+) seq/.exec(cap.out.join(''))?.[1]);
    const digest = capture();
    expect(await runCli(['thread', String(threadId)], digest.io)).toBe(0);
    expect(digest.out.join('')).toBe('0 renn line one\n');
    const full = capture();
    expect(await runCli(['thread', String(threadId), '--full'], full.io)).toBe(0);
    expect(full.out.join('')).toBe('0 renn line one\nline two tail\n');
    const since = capture();
    expect(await runCli(['thread', '1', '--since', '0'], since.io)).toBe(0);
    expect(since.out.join('')).toBe('1 renn second message here\n');
    const all = capture();
    expect(await runCli(['thread', '1'], all.io)).toBe(0);
    expect(all.out.join('').split('\n').filter((l) => l.length > 0)).toEqual([
      '0 renn hello multi word body',
      '1 renn second message here',
    ]);
  });

  it('prints a long message whole when it is asked for by its id', async () => {
    const body = 'x'.repeat(MAX_BODY_CHARS + 1) + ' end';
    const cap = capture();
    expect(await runCli(['send', 'alice', body, '--topic', 'long'], cap.io)).toBe(0);
    const [, id, threadId] = /message (\d+) thread (\d+)/.exec(cap.out.join(''))!;
    const one = capture();
    expect(await runCli(['thread', threadId!, '--message', id!], one.io)).toBe(0);
    expect(one.out.join('')).toBe('0 renn ' + body + '\n');
  });

  it('lists recent threads when no id is given', async () => {
    const cap = capture();
    expect(await runCli(['send', 'alice', 'listed\nsecond', 'line', '--topic', 'listed'], cap.io)).toBe(0);
    const threadId = Number(/thread (\d+) seq/.exec(cap.out.join(''))?.[1]);
    const list = capture();
    expect(await runCli(['thread'], list.io)).toBe(0);
    const first = list.out.join('').split('\n')[0] ?? '';
    expect(first).toMatch(new RegExp('^t' + String(threadId) + ' s0 \\d{4}-\\d\\d-\\d\\dT\\S+ alice,renn 1 listed$'));
  });

  it('send and reply say who the text tagged', async () => {
    await connectPeer('tag-a');
    await connectPeer('tag-b');
    const sent = capture();
    expect(await runCli(['send', '--as', 'tag-b', 'tag-a', 'ask', '@tag-a'], sent.io)).toBe(0);
    expect(sent.out.join('')).not.toContain('tagged');
    const id = /message (\d+)/.exec(sent.out.join(''))?.[1] as string;
    const replied = capture();
    expect(await runCli(['reply', id, '--as', 'tag-a', 'and', '@renn'], replied.io)).toBe(0);
    expect(replied.out.join('').split('\n').slice(1)).toEqual(['tagged: renn', '']);
    // The owner's sends of this file share one rate window of real time.
    (broker as unknown as { core: { sendTimes: Map<string, number[]> } }).core.sendTimes.clear();
  });

  it.each<[string, string[]]>([
    ['send --as the owner', ['send', '--as', 'renn', 'all-b', '@everyone a']],
    ['send from a process of no known session', ['send', 'all-b', '@everyone b']],
    ['slash', ['slash', 'all-b', '@everyone c']],
  ])('@everyone from a terminal reaches only who is named: %s', async (_way, argv) => {
    await connectPeer('all-b');
    await connectPeer('all-c');
    const cap = capture();
    expect(await runCli(argv, cap.io)).toBe(0);
    expect(cap.out.join('')).toContain('@everyone works from the dashboard only: name a session or a group');
    expect(cap.out.join('')).not.toContain('all-c');
    (broker as unknown as { core: { sendTimes: Map<string, number[]> } }).core.sendTimes.clear();
  });

  it('sends with a topic, prints the notes and moves a thread between groups', async () => {
    await connectPeer('tom');
    expect(await runCli(['groups', 'create', 'lab'], capture().io)).toBe(0);
    const sent = capture();
    expect(await runCli(['send', '--topic', 'limits page', 'tom', 'go'], sent.io)).toBe(0);
    const threadId = /thread (\d+) seq/.exec(sent.out.join(''))?.[1] as string;
    expect(sent.out.join('').split('\n')).toHaveLength(3);
    const moved = capture();
    expect(await runCli(['thread', threadId, '--group', 'lab'], moved.io)).toBe(0);
    expect(moved.out.join('')).toBe('thread ' + threadId + ' is in lab\n');
    const again = capture();
    expect(await runCli(['send', '--thread', threadId, 'tom', 'more'], again.io)).toBe(0);
    expect(again.out.join('').split('\n').slice(2)).toEqual(['in lab, topic limits page (2 messages)', '']);
    const out = capture();
    expect(await runCli(['thread', threadId, '--no-group'], out.io)).toBe(0);
    expect(out.out.join('')).toBe('thread ' + threadId + ' is in no group\n');
    const bare = capture();
    expect(await runCli(['thread', '--no-group'], bare.io)).toBe(1);
    expect(await runCli(['thread', threadId, '--group'], bare.io)).toBe(1);
    expect(bare.err.join('')).toContain('missing thread id');
    expect(bare.err.join('')).toContain('--group needs a value');
    expect(await runCli(['groups', 'delete', 'lab'], capture().io)).toBe(0);
  });

  it('takes a session out of a thread and adds it back', async () => {
    await connectPeer('ida');
    const sent = capture();
    expect(await runCli(['send', 'ida', 'go', '--topic', 'out and back'], sent.io)).toBe(0);
    const threadId = /thread (\d+) seq/.exec(sent.out.join(''))?.[1] as string;
    const cap = capture();
    expect(await runCli(['thread', threadId, '--remove', 'ida'], cap.io)).toBe(0);
    expect(await runCli(['thread', threadId, '--add', 'ida'], cap.io)).toBe(0);
    expect(cap.out).toEqual(['ida is out of thread ' + threadId + '\n', 'ida is in thread ' + threadId + '\n']);
    expect(await runCli(['thread', threadId, '--remove'], cap.io)).toBe(1);
    expect(cap.err.join('')).toContain('--remove needs a value');
  });

  it('says where a full thread goes on and who was left out', async () => {
    await connectPeer('ann');
    await connectPeer('ben');
    expect(await runCli(['groups', 'create', 'studio'], capture().io)).toBe(0);
    expect(await runCli(['groups', 'add', 'studio', 'ann', 'ben'], capture().io)).toBe(0);
    const open = capture();
    expect(await runCli(['send', 'studio', 'open', 'it'], open.io)).toBe(0);
    const full = Number(/thread (\d+) seq/.exec(open.out.join(''))?.[1]);
    fillThread(store, full);
    fillInbox(store, 'ben');
    const cap = capture();
    expect(await runCli(['send', '--thread', String(full), 'studio', 'go', 'on'], cap.io)).toBe(0);
    const next = Number(/thread (\d+) seq/.exec(cap.out.join(''))?.[1]);
    expect(cap.out.join('').split('\n').slice(2)).toEqual([
      'thread ' + String(full) + ' is full, this went to thread ' + String(next) + ', which goes on from it',
      'left out, inbox full: ben',
      'in studio, main conversation (1 message)',
      't' + String(full) + ' was full, this goes on in t' + String(next) + ', which begins with a handoff',
      '',
    ]);
    const after = capture();
    expect(await runCli(['thread', String(next)], after.io)).toBe(0);
    expect(after.out.join('')).toBe('goes on from thread ' + String(full) + '\n0 renn go on\n');
    const before = capture();
    expect(await runCli(['thread', String(full), '--since', String(THREAD_CAP - 2)], before.io)).toBe(0);
    expect(before.out.join('')).toBe('goes on in thread ' + String(next) + '\n' + String(THREAD_CAP - 1) + ' builder filler ' + String(THREAD_CAP - 1) + '\n');
    const replied = capture();
    const asked = Number(/message (\d+)/.exec(cap.out.join(''))?.[1]);
    expect(await runCli(['reply', String(asked), '--as', 'ann', '--to', 'studio', 'done'], replied.io)).toBe(0);
    expect(replied.out.join('').split('\n').slice(2)).toEqual(['left out, inbox full: ben', '']);
    // Later tests count what waits on the owner.
    store.inboxFor('renn', true).messages.forEach((m) => store.markDelivered(m.id, 'renn', 1));
    expect(await runCli(['groups', 'delete', 'studio'], capture().io)).toBe(0);
  });

  it('reads one question and its replies with --message', async () => {
    const cap = capture();
    expect(await runCli(['send', 'alice', 'q-one', 'body', '--topic', 'one question'], cap.io)).toBe(0);
    const [, messageId, threadId] = /message (\d+) thread (\d+) seq/.exec(cap.out.join('')) ?? [];
    const other = capture();
    expect(await runCli(['send', '--thread', String(threadId), 'alice', 'q-two', 'body'], other.io)).toBe(0);
    const one = capture();
    expect(await runCli(['thread', String(threadId), '--message', String(messageId)], one.io)).toBe(0);
    expect(one.out.join('')).toBe('0 renn q-one body\n');
    const foreign = capture();
    expect(await runCli(['thread', String(threadId), '--message', '987654'], foreign.io)).toBe(1);
    expect(foreign.err.join('')).toBe('message 987654 is not in thread ' + String(threadId) + '\n');
    const noValue = capture();
    expect(await runCli(['thread', String(threadId), '--message'], noValue.io)).toBe(1);
    expect(noValue.err.join('')).toContain('--message needs a non-negative integer');
    const bad = capture();
    expect(await runCli(['thread', String(threadId), '--message', 'z'], bad.io)).toBe(1);
    expect(bad.err.join('')).toContain('--message needs a non-negative integer');
  });

  it('validates its arguments', async () => {
    const missing = capture();
    expect(await runCli(['thread', '--full'], missing.io)).toBe(1);
    expect(missing.err.join('')).toContain('murmur thread: missing thread id');
    const notNumber = capture();
    expect(await runCli(['thread', 'abc'], notNumber.io)).toBe(1);
    expect(notNumber.err.join('')).toContain('thread id must be a non-negative integer, got: abc');
    const sinceNoValue = capture();
    expect(await runCli(['thread', '1', '--since'], sinceNoValue.io)).toBe(1);
    expect(sinceNoValue.err.join('')).toContain('murmur thread: --since needs a value');
    const sinceBad = capture();
    expect(await runCli(['thread', '1', '--since', 'z'], sinceBad.io)).toBe(1);
    expect(sinceBad.err.join('')).toContain('--since needs a non-negative integer, got: z');
    const unknown = capture();
    expect(await runCli(['thread', '98765'], unknown.io)).toBe(1);
    expect(unknown.err.join('')).toBe('unknown thread: 98765\n');
  });
});

describe('groups', () => {
  it('creates, adds, removes, lists and deletes', async () => {
    const create = capture();
    expect(await runCli(['groups', 'create', 'dev'], create.io)).toBe(0);
    expect(create.out.join('')).toBe('dev:\n');
    const add = capture();
    expect(await runCli(['groups', 'add', 'dev', 'alice', 'bob'], add.io)).toBe(0);
    expect(add.out.join('')).toBe('dev: alice, bob\n');
    const remove = capture();
    expect(await runCli(['groups', 'remove', 'dev', 'bob'], remove.io)).toBe(0);
    expect(remove.out.join('')).toBe('dev: alice\n');
    const list = capture();
    expect(await runCli(['groups'], list.io)).toBe(0);
    expect(list.out.join('')).toBe('dev: alice\n');
    const explicitList = capture();
    expect(await runCli(['groups', 'list'], explicitList.io)).toBe(0);
    expect(explicitList.out.join('')).toBe('dev: alice\n');
    const del = capture();
    expect(await runCli(['groups', 'delete', 'dev'], del.io)).toBe(0);
    expect(del.out.join('')).toBe('');
  });

  it('sets who starts threads', async () => {
    expect(await runCli(['groups', 'create', 'news'], capture().io)).toBe(0);
    for (const who of ['owner', 'all']) {
      const set = capture();
      expect(await runCli(['groups', 'starters', 'news', who], set.io)).toBe(0);
      expect(set.out.join('')).toBe('news:\n');
    }
    expect(await runCli(['groups', 'delete', 'news'], capture().io)).toBe(0);
  });

  it('says what a group is for', async () => {
    const run = async (...args: string[]): Promise<string> => {
      const c = capture();
      expect(await runCli(['groups', ...args], c.io)).toBe(0);
      return c.out.join('');
    };
    await run('create', 'news');
    expect(await run('about', 'news', '--description', 'what ships', '--note', 'be brief')).toBe('description: what ships\nnote: be brief\n');
    expect(await run('list')).toBe('news: (what ships)\n');
    expect(await run('about', '@news', '--note', '')).toBe('description: what ships\nnote: \n');
    expect(await run('about', 'news', '--description', '')).toBe('description: \nnote: \n');
    expect(await run('about', 'news')).toBe('description: \nnote: \n');
    await run('delete', 'news');
  });

  it.each([
    ['writes', ['--note', 'n'], 'action must be one of: create, list, add', 'This broker is older than group descriptions. Restart the broker.'],
    ['reads', [], 'action must be one of: create, list, add', 'This broker is older than group descriptions. Restart the broker.'],
    ['writes and is refused otherwise', ['--note', 'n'], 'unknown group: news', 'unknown group: news'],
  ])('says what a broker refuses when about %s', async (_what, flags, refusal, said) => {
    vi.spyOn(MurmurClient.prototype, 'request').mockImplementation(async (msg) => {
      const action = (msg as { action?: string }).action;
      if (action === 'about') throw new MurmurError('bad_request', refusal);
      return (action === 'list' ? [{ name: 'news', members: [] }] : {}) as never;
    });
    const c = capture();
    expect(await runCli(['groups', 'about', 'news', ...flags], c.io)).toBe(1);
    expect([c.out.join(''), c.err.join('')]).toEqual(['', expect.stringContaining(said)]);
    vi.restoreAllMocks();
  });

  it.each([
    [['news', '--note'], 'expected --description <text> or --note <text>'],
    [['news', '--colour', 'red'], 'expected --description <text> or --note <text>'],
    [[], 'missing group name'],
    [['nope'], 'unknown group: nope'],
  ])('refuses about %j', async (args, message) => {
    const bad = capture();
    expect(await runCli(['groups', 'about', ...args], bad.io)).toBe(1);
    expect(bad.err.join('')).toContain(message);
  });

  it.each([[['news']], [['news', 'nobody']], [[]]])('refuses starters %j', async (args) => {
    const bad = capture();
    expect(await runCli(['groups', 'starters', ...args], bad.io)).toBe(1);
    expect(bad.err.join('')).toContain('murmur groups starters: need a group name and owner or all');
  });

  it('validates its arguments', async () => {
    const noName = capture();
    expect(await runCli(['groups', 'create'], noName.io)).toBe(1);
    expect(noName.err.join('')).toContain('murmur groups create: missing group name');
    const noMembers = capture();
    expect(await runCli(['groups', 'add', 'dev'], noMembers.io)).toBe(1);
    expect(noMembers.err.join('')).toContain('murmur groups add: need a group name and at least one member');
    const unknownAction = capture();
    expect(await runCli(['groups', 'frobnicate'], unknownAction.io)).toBe(1);
    expect(unknownAction.err.join('')).toContain('murmur groups: unknown action: frobnicate');
    const unknownGroup = capture();
    expect(await runCli(['groups', 'delete', 'nope'], unknownGroup.io)).toBe(1);
    expect(unknownGroup.err.join('')).toBe('unknown group: nope\n');
  });
});

describe('handoff', () => {
  const answer = result({ session: undefined as never, what: 'thread', name: 'the importer', threadId: 12, decisions: list([message(3, { text: 'use one file' })]) });

  // Until the broker answers handoff: all else goes to the real one.
  function standIn(reply: () => unknown = () => answer): Array<Record<string, unknown>> {
    const asked: Array<Record<string, unknown>> = [];
    const real = MurmurClient.prototype.request;
    vi.spyOn(MurmurClient.prototype, 'request').mockImplementation(async function (this: MurmurClient, msg: Parameters<typeof real>[0]) {
      asked.push(msg as unknown as Record<string, unknown>);
      return (msg.type === 'handoff' ? reply() : real.call(this, msg)) as never;
    });
    return asked;
  }

  it.each([
    [[], {}],
    [['ada', '--days', '30'], { session: 'ada', days: 30 }],
    [['thread', '12'], { thread: 12 }],
    [['group', 'rocket'], { group: 'rocket' }],
  ])('asks as an export does for %j and prints the page', async (args, sent) => {
    const asked = standIn();
    const cap = capture();
    expect(await runCli(['handoff', ...args], cap.io), cap.err.join('')).toBe(0);
    expect(cap.out.join('')).toContain('# Handoff: the importer\n');
    expect(cap.out.join('')).toContain('m3, ben (decision): use one file');
    expect(asked[0]).toMatchObject({ type: 'register', export: true });
    expect(asked[1]).toEqual({ type: 'handoff', ...sent, machine: thisMachine() });
  });

  it('writes one new file for its owner alone and never replaces one', async () => {
    standIn();
    const dir = mkdtempSync(join(tmpdir(), 'murmur-cli-handoff-'));
    extraHomes.push(dir);
    const file = join(dir, 'page.md');
    const cap = capture();
    expect(await runCli(['handoff', '--out', file], cap.io)).toBe(0);
    expect(cap.out.join('')).toBe(file + '\n');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    writeFileSync(file, 'mine');
    const again = capture();
    expect(await runCli(['handoff', '--out', file], again.io)).toBe(1);
    expect(again.err.join('')).toContain('nothing written: EEXIST');
    expect(readFileSync(file, 'utf8')).toBe('mine');
  });

  it.each([
    [['--day', '2'], 'unknown flag --day'],
    [['--days'], 'flag --days needs a value'],
    [['--out', '--days'], 'flag --out needs a value, not --days'],
    [['--days', '0'], '--days takes a whole number from 1 to 30'],
    [['--days', '31'], '--days takes'],
    [['--days', '1.5'], '--days takes'],
    [['ada', 'ben'], 'name one session'],
    [['thread'], 'name one session'],
    [['thread', 'x'], 'name one session'],
    [['group', 'a', 'b'], 'name one session'],
  ])('refuses %j with the usage', async (args, said) => {
    const cap = capture();
    expect(await runCli(['handoff', ...args], cap.io)).toBe(1);
    expect(cap.err.join('')).toContain(said);
    expect(cap.err.join('')).toContain('usage: murmur handoff');
    expect(cap.out).toEqual([]);
  });

  it.each([
    ['unknown message type: handoff', 'murmur handoff: the broker is older than this command; restart it\n'],
    ['no session of that name', 'no session of that name\n'],
  ])('ends with 1 when the broker says %s', async (refusal, said) => {
    standIn(() => {
      throw new MurmurError('bad_request', refusal);
    });
    const cap = capture();
    expect(await runCli(['handoff', 'ada'], cap.io)).toBe(1);
    expect(cap.err.join('')).toBe(said);
  });

  it('writes the page of a session from a real broker', async () => {
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'murmur-cli-handoff-')));
    extraHomes.push(dir);
    const repo = join(dir, 'pump');
    newRepo(repo);
    commit(repo, 'fit the valve');
    const transcript = join(dir, 'old.jsonl');
    writeFileSync(transcript, JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: new Date().toISOString(), message: { content: 'paint the pump blue' } }) + '\n');
    const hook = await MurmurClient.connect({ socketPath: paths.socketPath, token });
    clients.push(hook);
    const session = (event: string, pid: number, over: object): Promise<unknown> => req(hook, {
      type: 'session', event, client: 'claude', cliSessionId: 'run-' + String(pid),
      host: { hostPid: pid, hostStart: 'S' + String(pid - 9000), ...thisMachineRef() }, cwd: repo, ...over,
    });
    await session('session-start', 9011, { handle: 'ada', transcriptPath: transcript });
    const owner = await MurmurClient.connect({ socketPath: paths.socketPath, token });
    clients.push(owner);
    await req(owner, { ...identityMessage(null, 'owner') });
    await req(owner, { type: 'send', threadId: null, to: ['ada'], body: 'ship it on friday' });
    const ben = (await connectPeer('ben-pump')).client;
    await req(ben, { type: 'send', threadId: null, to: ['ada'], body: 'one valve, not two', kind: 'decision' });
    await req(ben, { type: 'send', threadId: null, to: ['ada'], body: 'which seal fits?', kind: 'question' });
    await session('session-end', 9011, {});
    await session('session-start', 9012, {});
    hostState.host = hostOf(9012, 'S12');
    expect(await runCli(['name', 'ada'], capture().io)).toBe(0);

    const cap = capture();
    // So that the limits of git cannot end it on a busy computer.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const code = await runCli(['handoff'], cap.io).finally(() => vi.useRealTimers());
    expect(code, cap.err.join('')).toBe(0);
    await session('session-end', 9012, {});
    const page = cap.out.join('');
    for (const said of [
      '# Handoff: ada\n', 'ada runs now. Unless that is you', 'typed in the session: paint the pump blue', 'ship it on friday',
      '(decision): one valve, not two', 'Waits for ada:', 'which seal fits?', 'fit the valve',
    ]) expect(page).toContain(said);
  });
});

describe('export', () => {
  const outDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-cli-export-'));
    extraHomes.push(dir);
    return dir;
  };

  it('writes a thread, a search and everything, and prints what it wrote', async () => {
    const dir = outDir();
    await connectPeer('export-peer');
    const sent = capture();
    expect(await runCli(['send', 'export-peer', 'exported', 'words', '--as', 'export-writer'], sent.io)).toBe(0);
    const id = /thread (\d+) seq/.exec(sent.out.join(''))![1]!;
    for (const [args, file, has] of [
      [['thread', id, '--out', join(dir, 't.html')], 't.html', '<p>exported words</p>'],
      [['search', 'exported', 'words', '--as', 'json', '--out', join(dir, 's.json')], 's.json', '"exported words"'],
    ] as const) {
      const cap = capture();
      expect(await runCli(['export', ...args], cap.io), cap.err.join('')).toBe(0);
      expect(cap.out.join('')).toBe(join(dir, file) + '\n');
      expect(readFileSync(join(dir, file), 'utf8')).toContain(has);
    }
    const all = capture();
    expect(await runCli(['export', 'all', '--out', join(dir, 'all'), '--no-paths'], all.io)).toBe(0);
    // Opened without a topic: it is called after its people, as in Chat.
    expect(readFileSync(join(dir, 'all', 'index.html'), 'utf8')).toContain('General: export-peer, export-writer');
  });

  it('refuses an agent session what only the owner may read, in the broker\'s words, and leaves no file', async () => {
    const dir = outDir();
    await startSession('export-claude', hostOf(9001, 'S1'));
    hostState.host = hostOf(9001, 'S1');
    const cap = capture();
    expect(await runCli(['export', 'health', '--out', join(dir, 'h.html')], cap.io)).toBe(1);
    expect(cap.err.join('')).toBe('only the owner reads health\n');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('lets an agent session export what it may read: a thread, the sessions, the groups', async () => {
    const dir = outDir();
    await connectPeer('export-peer');
    const sent = capture();
    expect(await runCli(['send', 'export-peer', 'read', 'by', 'an', 'agent', '--as', 'export-writer'], sent.io)).toBe(0);
    await startSession('export-claude', hostOf(9001, 'S1'));
    hostState.host = hostOf(9001, 'S1');
    for (const what of [['thread', /thread (\d+) seq/.exec(sent.out.join(''))![1]!], ['sessions'], ['groups']]) {
      const cap = capture();
      expect(await runCli(['export', ...what, '--out', join(dir, what[0]! + '.html')], cap.io), cap.err.join('')).toBe(0);
    }
    expect(readdirSync(dir).sort()).toEqual(['groups.html', 'sessions.html', 'thread.html']);
    // An export is not reading: the Usage page would show text nobody read.
    expect(usageRows(paths.dbPath).served.filter((r) => r['handle'] === 'export-claude')).toEqual([]);
  });

  // Taken as a search word, a mistyped --no-paths wrote the file with everything in it.
  it.each([
    [['search', 'secret', '--no-path'], 'unknown flag --no-path'],
    [['sessions', '--'], 'unknown flag --'],
    [['sessions', '--out', '--no-paths'], 'flag --out needs a value, not --no-paths'],
    [['sessions', '--as', '--out'], 'flag --as needs a value, not --out'],
  ])('writes nothing for %j', async (args, said) => {
    const cap = capture();
    expect(await runCli(['export', ...args], cap.io)).toBe(1);
    expect(cap.out).toEqual([]);
    expect(cap.err.join('')).toContain('murmur export: ' + said + '\nusage: murmur export ');
  });

  it.each([
    [[], 'usage: murmur export thread <id>'],
    [['thread', '1', '--out'], 'murmur export: flag --out needs a value'],
    [['pictures'], 'murmur export: can export thread'],
  ])('refuses %j', async (args, said) => {
    const cap = capture();
    expect(await runCli(['export', ...args], cap.io)).toBe(1);
    expect(cap.err.join('')).toContain(said);
  });
});

describe('slash', () => {
  it('bare prints the usage line, then the status view, then the groups view', async () => {
    const create = capture();
    expect(await runCli(['groups', 'create', 'demo'], create.io)).toBe(0);
    const add = capture();
    expect(await runCli(['groups', 'add', 'demo', 'alice', 'bob'], add.io)).toBe(0);
    // Both standalone views are captured right before the slash run, so the
    // peer and group sections are checked against what those commands print.
    const status = capture();
    expect(await runCli(['status'], status.io)).toBe(0);
    const groups = capture();
    expect(await runCli(['groups'], groups.io)).toBe(0);
    const peerLines = status.out.join('').split('\n').filter((l) => l.length > 0);
    const groupLines = groups.out.join('').split('\n').filter((l) => l.length > 0);
    expect(peerLines.length).toBeGreaterThanOrEqual(3);
    expect(groupLines).toEqual(['demo: alice, bob']);
    const cap = capture();
    expect(await runCli(['slash'], cap.io)).toBe(0);
    expect(cap.err).toEqual([]);
    expect(cap.out.join('')).toBe(
      [
        '/murmur <group | handle[,more]> <message>   (sent as you, via the session you type it in; run bare like this for peers and groups)',
        '',
        'peers:',
        ...peerLines,
        '',
        'groups:',
        ...groupLines,
      ].join('\n') + '\n',
    );
  });

  it('delegates status and groups to the existing views', async () => {
    const viaSlash = capture();
    expect(await runCli(['slash', 'status'], viaSlash.io)).toBe(0);
    const direct = capture();
    expect(await runCli(['status'], direct.io)).toBe(0);
    expect(viaSlash.err).toEqual([]);
    expect(viaSlash.out.join('')).toBe(direct.out.join(''));
    expect(viaSlash.out.join('')).toMatch(/^renn \S+ unread 0/m);
    const groupsViaSlash = capture();
    expect(await runCli(['slash', 'groups'], groupsViaSlash.io)).toBe(0);
    expect(groupsViaSlash.out.join('')).toBe('demo: alice, bob\n');
    const groupsDirect = capture();
    expect(await runCli(['groups', 'list'], groupsDirect.io)).toBe(0);
    expect(groupsViaSlash.out.join('')).toBe(groupsDirect.out.join(''));
    // Sub-actions ride through the same groups parser, including its errors.
    const bad = capture();
    expect(await runCli(['slash', 'groups', 'frobnicate'], bad.io)).toBe(1);
    expect(bad.err.join('')).toContain('murmur groups: unknown action: frobnicate');
  });

  it('sends through with the send parsing and flags when given any other arguments', async () => {
    await connectPeer('slash-target');
    const cap = capture();
    const code = await runCli(['slash', 'slash-target,@demo', 'sent', 'through', 'slash', '--refs', 'alice'], cap.io);
    expect(code).toBe(0);
    expect(cap.err).toEqual([]);
    const lines = cap.out.join('').split('\n').filter((l) => l.length > 0);
    expect(lines.pop()).toBe('in demo, main conversation (1 message)');
    const last = lines[lines.length - 1] ?? '';
    expect(lines.slice(0, -1).sort()).toEqual(['alice: queued', 'bob: queued', 'slash-target: queued']);
    expect(last).toMatch(/^message \d+ thread \d+ seq 0$/);
    // A real send happened: the message row and its deliveries are stored
    // under the owner identity, exactly as murmur send would have done.
    const messageId = Number(/^message (\d+)/.exec(last)?.[1]);
    const row = store.messageById(messageId);
    expect(row?.sender).toBe('renn');
    expect(row?.body).toBe('sent through slash');
    expect(JSON.parse(row?.refsJson ?? '[]')).toEqual(['alice']);
    expect(
      store
        .getDeliveries(messageId)
        .map((d) => d.recipient)
        .sort(),
    ).toEqual(['alice', 'bob', 'slash-target']);
    // The send error path is unchanged too.
    const unknown = capture();
    expect(await runCli(['slash', '@nonexistent-group', 'x'], unknown.io)).toBe(1);
    expect(unknown.err.join('')).toBe('unknown group: nonexistent-group; the groups are: demo\n');
    expect(unknown.out).toEqual([]);
    const noBody = capture();
    expect(await runCli(['slash', 'alice'], noBody.io)).toBe(1);
    expect(noBody.err.join('')).toContain('murmur send: missing body');
  });
});

const HOOK_USAGE = 'usage: murmur hook <session-start|prompt|stop|stop-failure|session-end|ask|answered> [--client claude|codex|gemini|zcode]\n';

describe('work', () => {
  it.each([['work'], ['work', 'not json']])('%s: prints nothing and always exits with 0', async (...argv) => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    const cap = capture();
    await runCli(argv, cap.io);
    expect(exit).toHaveBeenCalledWith(0);
    expect([cap.out, cap.err]).toEqual([[], []]);
    exit.mockRestore();
  });

  // The whole way: the broker asks at a stop, the hook answers and leaves `murmur work` behind, and that finds the commit.
  it('stores the commit a stop hook was asked for', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    const dir = mkdtempSync(join(tmpdir(), 'murmur-cli-repo-'));
    extraHomes.push(dir);
    newRepo(dir, 'git@github.com:acme/rocket.git');
    const sha = commit(dir, 'Add the limit', ['a.txt']);
    new WorkFile(home).update((s) => { s.commits = true; });
    broker.commits.reload();
    hostState.host = hostOf(9002, 'S2');
    const hook = async (event: string): Promise<Capture> => {
      const cap = capture();
      await withStdin(JSON.stringify({ session_id: 's-work', cwd: dir }), () => runCli(['hook', event, '--client', 'claude'], cap.io));
      return cap;
    };
    await hook('session-start');
    const { handle } = store.sessionByCliId('claude', 's-work')!;
    const peer = await connectPeer('work-asker');
    await req(peer.client, { type: 'send', threadId: null, to: [handle], body: 'Is ' + sha + ' in?' });
    spawnState.calls.length = 0;

    expect((await hook('stop')).out.join('')).toContain(sha);
    const [, command, work] = spawnState.calls[0]!.args;
    expect(command).toBe('work');
    await runCli([command!, work!], capture().io);

    expect(broker.commits.list({ session: handle }).commits).toEqual([]);
    expect(broker.commits.list({ hash: sha }).commits).toMatchObject([{ sha, repo: 'acme/rocket', title: 'Add the limit', github: true }]);
    new WorkFile(home).update((s) => { s.commits = false; });
    broker.commits.reload();
    spawnState.calls.length = 0;
    exit.mockRestore();
  });
});

describe('hook', () => {
  it('rejects an unknown hook event', async () => {
    const cap = capture();
    expect(await runCli(['hook', 'bogus'], cap.io)).toBe(1);
    expect(cap.err.join('')).toBe(HOOK_USAGE);
    const none = capture();
    expect(await runCli(['hook'], none.io)).toBe(1);
  });

  it('parses --client and rejects an unknown or valueless client before reading stdin', async () => {
    for (const argv of [['hook', 'prompt', '--client', 'vim'], ['hook', 'prompt', '--client'], ['hook', '--client', 'codex']]) {
      const cap = capture();
      expect(await runCli(argv, cap.io)).toBe(1);
      expect(cap.err.join('')).toBe(HOOK_USAGE);
    }
    // A valid client reaches the hook; with no host it is silent.
    const cap = capture();
    expect(await withStdin('{}', () => runCli(['hook', 'session-end', '--client', 'gemini'], cap.io))).toBe(0);
    expect(cap.out.join('')).toBe('');
  });

  it('fails cleanly when stdin errors', async () => {
    const cap = capture();
    const original = Object.getOwnPropertyDescriptor(process, 'stdin');
    const failing = new Readable({
      read() {
        this.destroy(new Error('stdin exploded'));
      },
    });
    Object.defineProperty(process, 'stdin', { value: failing, configurable: true, enumerable: true });
    try {
      expect(await runCli(['hook', 'prompt'], cap.io)).toBe(1);
      expect(cap.err.join('')).toBe('stdin exploded\n');
    } finally {
      if (original !== undefined) {
        Object.defineProperty(process, 'stdin', original);
      }
    }
  });

  it('prompt prints the fetch-push additionalContext JSON line', async () => {
    await connectPeer('hooked');
    const alice = clients[0];
    expect(alice).toBeDefined();
    const sent = await req<SendResult>(alice as MurmurClient, {
      type: 'send',
      threadId: null,
      to: ['hooked'],
      body: 'injected for the prompt',
    });
    process.env.MURMUR_HANDLE = 'hooked';
    hostState.host = hostOf(9001, 'S1');
    const cap = capture();
    const code = await withStdin('{"session_id":"abcdef123456"}', () => runCli(['hook', 'prompt', '--client', 'codex'], cap.io));
    expect(code).toBe(0);
    const text = cap.out.join('');
    expect(text.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(text) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(parsed.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      'murmur: 1 message(s) for hooked\n\n[murmur m' + String(sent.messageId) + ' t' + String(sent.threadId) + ' s0 from alice',
    );
    expect(parsed.hookSpecificOutput.additionalContext).toContain('injected for the prompt');
    expect(store.getDeliveries(sent.messageId)[0]?.state).toBe('delivered');
    expect(store.sessionByHost(9001, 'S1')).toMatchObject({ client: 'codex', handle: 'hooked', cliSessionId: 'abcdef123456' });
    // A second prompt has nothing to inject and prints nothing.
    const empty = capture();
    expect(await withStdin('', () => runCli(['hook', 'prompt'], empty.io))).toBe(0);
    expect(empty.out.join('')).toBe('');
    const stop = capture();
    expect(await withStdin('not json at all', () => runCli(['hook', 'stop'], stop.io))).toBe(0);
    expect(stop.out.join('')).toBe('');
  });
});

describe('serve', () => {
  it('--daemon re-spawns the entry detached without blocking', async () => {
    const cap = capture();
    expect(await runCli(['serve', '--daemon'], cap.io)).toBe(0);
    expect(cap.out).toEqual([]);
    expect(spawnState.calls).toHaveLength(1);
    expect(spawnState.calls[0]?.cmd).toBe(process.execPath);
    expect(spawnState.calls[0]?.args).toEqual([process.argv[1] ?? '', 'serve']);
    expect(spawnState.calls[0]?.opts).toMatchObject({ detached: true, stdio: 'ignore' });
    expect(spawnState.unrefs).toBe(1);
  });

  it('--daemon falls back to an empty entry path when argv[1] is unset', async () => {
    const cap = capture();
    const saved = process.argv[1];
    process.argv[1] = undefined as unknown as string;
    try {
      expect(await runCli(['serve', '--daemon'], cap.io)).toBe(0);
    } finally {
      process.argv[1] = saved;
    }
    const last = spawnState.calls[spawnState.calls.length - 1];
    expect(last?.args).toEqual(['', 'serve']);
    expect(spawnState.unrefs).toBe(2);
  });

  it('refuses to start a broker in a remote hub home, with or without --daemon', async () => {
    const remoteHome = mkdtempSync(join(tmpdir(), 'murmur-cli-remote-'));
    extraHomes.push(remoteHome);
    writeFileSync(join(remoteHome, 'remote'), '');
    process.env.MURMUR_HOME = remoteHome;
    const spawnsBefore = spawnState.calls.length;
    for (const args of [['serve', '--daemon'], ['serve']]) {
      const cap = capture();
      expect(await runCli(args, cap.io)).toBe(1);
      expect(cap.err.join('')).toContain(remoteHome + ' is a remote hub home');
      expect(cap.out).toEqual([]);
    }
    expect(spawnState.calls).toHaveLength(spawnsBefore);
    expect(existsSync(getPaths(remoteHome).socketPath)).toBe(false);
  });

  // Runs `murmur serve` in this process against serveHome until SIGTERM,
  // calling during() once the broker accepts connections.
  async function serveOnce(serveHome: string, during: (servePaths: MurmurPaths, out: string) => Promise<void>): Promise<void> {
    const servePaths = getPaths(serveHome);
    process.env.MURMUR_HOME = serveHome;
    const termBefore = process.listeners('SIGTERM');
    const intBefore = process.listeners('SIGINT');
    const cap = capture();
    const running = runCli(['serve'], cap.io);
    await settle(() => existsSync(servePaths.socketPath), 'serve socket');
    // The socket file appears before the broker instance is fully started;
    // a dial in that window is destroyed on purpose, so retry until the
    // broker accepts, the way a real client does.
    let probe: MurmurClient | null = null;
    for (let attempt = 0; attempt < 100 && probe === null; attempt += 1) {
      try {
        probe = await MurmurClient.connect({ socketPath: servePaths.socketPath, token: readToken(servePaths) });
      } catch {
        await new Promise((resolve) => {
          setImmediate(resolve);
        });
      }
    }
    if (probe === null) {
      throw new Error('serve broker never accepted a connection');
    }
    await expect(req(probe, { type: 'status' })).resolves.toBeDefined();
    probe.close();
    await during(servePaths, cap.out.join(''));
    process.emit('SIGTERM', 'SIGTERM');
    // A second signal while stopping is ignored.
    process.emit('SIGINT', 'SIGINT');
    expect(await running).toBe(0);
    await settle(() => !existsSync(servePaths.socketPath), 'serve socket removed');
    for (const listener of process.listeners('SIGTERM')) {
      if (!termBefore.includes(listener)) {
        process.off('SIGTERM', listener);
      }
    }
    for (const listener of process.listeners('SIGINT')) {
      if (!intBefore.includes(listener)) {
        process.off('SIGINT', listener);
      }
    }
  }

  it('tells the phone notifications when the bus changes', async () => {
    const poke = vi.spyOn(Ntfy.prototype, 'poke');
    await serveOnce(mkdtempSync(join(tmpdir(), 'murmur-serve-ntfy-')), async (servePaths) => {
      const agent = await MurmurClient.connect({ socketPath: servePaths.socketPath, token: readToken(servePaths) });
      await req(agent, { type: 'register', handle: 'alpha', clientKind: 'mcp' });
      const owner = (await req<StatusResult>(agent, { type: 'status' })).peers.find((p) => p.isOwner)!.handle;
      expect(poke).not.toHaveBeenCalled();
      await req(agent, { type: 'send', threadId: null, to: [owner], body: 'May I?', kind: 'question' });
      expect(poke).toHaveBeenCalled();
      agent.close();
    });
    poke.mockRestore();
  });

  it('runs a broker in the foreground, seeds the owner when init never ran, and serves real traffic', async () => {
    const serveHome = mkdtempSync(join(tmpdir(), 'murmur-cli-serve-'));
    extraHomes.push(serveHome);
    await serveOnce(serveHome, async (servePaths, printed) => {
      expect(printed).toBe(servePaths.socketPath + '\n');
      const status = capture();
      expect(await runCli(['status'], status.io)).toBe(0);
      expect(status.out.join('')).toContain('renn ');
      const send = capture();
      expect(await runCli(['send', 'renn', 'hello', 'serve'], send.io)).toBe(0);
      expect(send.out.join('')).toContain('renn: queued');
      expect(send.out.join('')).toMatch(/message \d+ thread \d+ seq 0/);
      // A hook on the served broker pulls a queued message (a state change).
      expect(await runCli(['send', '--as', 'probe-a', 'renn', 'hi'], capture().io)).toBe(0);
      expect(await runCli(['send', '--as', 'probe-b', 'probe-a', 'for', 'the', 'hook'], capture().io)).toBe(0);
      process.env.MURMUR_HANDLE = 'probe-a';
      hostState.host = hostOf(9001, 'S1');
      const prompt = capture();
      expect(await withStdin('', () => runCli(['hook', 'prompt'], prompt.io))).toBe(0);
      expect(prompt.out.join('')).toContain('for the hook');
    });
    const seeded = Store.open(getPaths(serveHome).dbPath);
    try {
      expect(seeded.listPeers().filter((peer) => peer.isOwner).map((peer) => [peer.handle, peer.display])).toEqual([
        ['renn', null],
      ]);
    } finally {
      seeded.close();
    }
  });

  it('still exits cleanly when the broker stop rejects', async () => {
    const serveHome = mkdtempSync(join(tmpdir(), 'murmur-cli-serve-'));
    extraHomes.push(serveHome);
    const realStop = Broker.prototype.stop;
    const stop = vi.spyOn(Broker.prototype, 'stop').mockImplementationOnce(async function (this: Broker) {
      await realStop.call(this);
      throw new Error('stop failed');
    });
    try {
      await serveOnce(serveHome, async () => {});
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      stop.mockRestore();
    }
  });

  it('keeps an existing owner peer when init already ran', async () => {
    const serveHome = mkdtempSync(join(tmpdir(), 'murmur-cli-serve-'));
    extraHomes.push(serveHome);
    process.env.MURMUR_HOME = serveHome;
    expect(await runCli(['init'], capture().io)).toBe(0);
    await serveOnce(serveHome, async () => {});
    const kept = Store.open(getPaths(serveHome).dbPath);
    try {
      expect(kept.listPeers().filter((peer) => peer.isOwner).map((peer) => [peer.handle, peer.display])).toEqual([['renn', null]]);
    } finally {
      kept.close();
    }
  });
});

describe('mcp', () => {
  it('delegates to runMcpServer and exits 0', async () => {
    const cap = capture();
    expect(await runCli(['mcp'], cap.io)).toBe(0);
    expect(mcpState.runs).toBe(1);
  });

  it('rethrows failures that are not Error instances untouched', async () => {
    mcpState.mode = 'throw-string';
    try {
      await expect(runCli(['mcp'], capture().io)).rejects.toBe('mcp exploded as a string');
    } finally {
      mcpState.mode = 'ok';
    }
  });
});

describe('install', () => {
  const USAGE = 'usage: murmur install <' + INSTALL_CLIENTS.join('|') + '>\n';

  it('rejects an unknown client', async () => {
    const cap = capture();
    expect(await runCli(['install', 'vim'], cap.io)).toBe(1);
    expect(cap.err.join('')).toBe(USAGE);
    const none = capture();
    expect(await runCli(['install'], none.io)).toBe(1);
    expect(none.err.join('')).toBe(USAGE);
  });

  it('exits 1 with the plain error when ~/.claude.json is not valid JSON', async () => {
    const claudeJson = join(osState.home, '.claude.json');
    writeFileSync(claudeJson, '{ not json', 'utf8');
    const cap = capture();
    expect(await runCli(['install', 'claude'], cap.io)).toBe(1);
    expect(cap.err.join('')).toContain('murmur install: ' + claudeJson + ' is not valid JSON');
    rmSync(claudeJson);
  });

  it('writes the claude wiring into the (stubbed) home and prints each file', async () => {
    const cap = capture();
    expect(await runCli(['install', 'claude'], cap.io)).toBe(0);
    const files = cap.out.join('').split('\n').filter((l) => l.length > 0);
    expect(files).toEqual([
      join(osState.home, '.claude', 'commands', 'murmur.md'),
      join(osState.home, '.claude.json'),
      join(osState.home, '.claude', 'settings.json'),
    ]);
    const claudeJson = JSON.parse(readFileSync(join(osState.home, '.claude.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(claudeJson.mcpServers.murmur).toEqual({ command: 'murmur', args: ['mcp'], alwaysLoad: true });
  });

  it.each([...INSTALL_CLIENTS])('accepts %s and prints what it wrote', async (client) => {
    const cap = capture();
    expect(await runCli(['install', client], cap.io)).toBe(0);
    expect(cap.err).toEqual([]);
    const lines = cap.out.join('').split('\n').filter((l) => l.length > 0);
    expect(lines.length).toBeGreaterThan(0);
    const written = lines.filter((l) => l.startsWith(osState.home));
    expect(written.length).toBeGreaterThan(0);
    for (const file of written) {
      expect(existsSync(file)).toBe(true);
    }
    // Everything that is not a path is a step for the user (codex trust).
    expect(lines.length - written.length).toBe(client === 'codex' ? 1 : 0);
  });
});

describe('send identity', () => {
  it('speaks as the nearest live session among the ancestors, else as the owner', async () => {
    await connectPeer('id-target');
    await startSession('id-claude', hostOf(9001, 'S1'));
    hostState.host = hostOf(9100, 'X', [9100, 9001, 1]);
    const viaSession = capture();
    expect(await runCli(['send', 'id-target', 'from', 'a', 'session'], viaSession.io)).toBe(0);
    const id = Number(/^message (\d+)/m.exec(viaSession.out.join(''))?.[1]);
    expect(store.messageById(id)?.sender).toBe('id-claude');
    // No ancestor is a live session host: the owner speaks.
    hostState.host = hostOf(9100, 'X', [9100, 9200]);
    const viaOwner = capture();
    expect(await runCli(['send', 'id-target', 'owner', 'here'], viaOwner.io)).toBe(0);
    expect(store.messageById(Number(/^message (\d+)/m.exec(viaOwner.out.join(''))?.[1]))?.sender).toBe('renn');
    // No host at all (ps unavailable) also falls back to the owner.
    hostState.host = null;
    const noHost = capture();
    expect(await runCli(['send', 'id-target', 'still', 'owner'], noHost.io)).toBe(0);
    expect(store.messageById(Number(/^message (\d+)/m.exec(noHost.out.join(''))?.[1]))?.sender).toBe('renn');
    // --as beats the session.
    hostState.host = hostOf(9001, 'S1');
    const asFlag = capture();
    expect(await runCli(['send', '--as', 'id-explicit', 'id-target', 'explicit'], asFlag.io)).toBe(0);
    expect(store.messageById(Number(/^message (\d+)/m.exec(asFlag.out.join(''))?.[1]))?.sender).toBe('id-explicit');
  });
});

describe('reply', () => {
  it('replies into the thread as a session with a verdict and refs, and as the owner without a host', async () => {
    const alice = clients[0] as MurmurClient;
    const owner = await connectPeer('reply-peer');
    const sent = await req<SendResult>(alice, { type: 'send', threadId: null, to: ['renn', 'reply-peer'], body: 'question' });
    expect(owner.client).toBeDefined();
    await startSession('reply-claude', hostOf(9002, 'S2'), 'codex');
    // The session reply goes to the whole thread minus the replier.
    hostState.host = hostOf(9002, 'S2');
    const cap = capture();
    expect(await runCli(['reply', String(sent.messageId), 'I', 'agree', '--verdict', 'agree', '--refs', 'a, b,'], cap.io)).toBe(0);
    expect(cap.err).toEqual([]);
    const match = /^message (\d+) thread (\d+) seq (\d+)$/.exec(cap.out.join('').trim());
    expect(match).not.toBeNull();
    const row = store.messageById(Number(match?.[1]));
    expect(row).toMatchObject({ sender: 'reply-claude', body: 'I agree', verdict: 'agree', isReply: true, inReplyTo: sent.messageId });
    expect(JSON.parse(row?.refsJson ?? '[]')).toEqual(['a', 'b']);
    // The owner, no host.
    hostState.host = null;
    const asOwner = capture();
    expect(await runCli(['reply', String(sent.messageId), 'plain', 'reply'], asOwner.io)).toBe(0);
    expect(store.messageById(Number(/^message (\d+)/.exec(asOwner.out.join(''))?.[1]))).toMatchObject({ sender: 'renn', verdict: null });
    // --as speaks as that peer.
    const asFlag = capture();
    expect(await runCli(['reply', '--as', 'reply-peer', String(sent.messageId), 'from', 'flag'], asFlag.io)).toBe(0);
    expect(store.messageById(Number(/^message (\d+)/.exec(asFlag.out.join(''))?.[1]))?.sender).toBe('reply-peer');
    const picked = capture();
    expect(await runCli(['reply', '--as', 'reply-peer', String(sent.messageId), 'CHOICE', 'ci', '--verdict', 'choice'], picked.io)).toBe(0);
    expect(store.messageById(Number(/^message (\d+)/.exec(picked.out.join(''))?.[1]))).toMatchObject({ body: 'CHOICE ci', verdict: 'choice' });
  });

  it('contract: --to adds recipients and prints who got the reply', async () => {
    const alice = clients[0] as MurmurClient;
    await connectPeer('to-guide');
    await connectPeer('to-third');
    const sent = await req<SendResult>(alice, { type: 'send', threadId: null, to: ['to-guide'], body: 'which port?' });
    const cap = capture();
    expect(await runCli(['reply', '--as', 'to-guide', String(sent.messageId), 'port', '2', '--to', ' to-third, '], cap.io)).toBe(0);
    const [who, line] = cap.out.join('').split('\n');
    expect(who).toMatch(/^to: \S+, to-third$/);
    expect(line).toMatch(/^message \d+ thread \d+ seq \d+$/);
    vi.spyOn(MurmurClient.prototype, 'request').mockResolvedValue({ messageId: 3, threadId: 1, seq: 1 });
    const old = capture();
    expect(await runCli(['reply', '1', 'x', '--to', 'to-third'], old.io)).toBe(1);
    expect(old.err.join('')).toContain('m3 reached only the asker');
  });

  it('send says so when an older broker dropped its topic', async () => {
    vi.spyOn(MurmurClient.prototype, 'request').mockImplementation(async (msg) => (msg.type === 'send' ? { messageId: 3, threadId: 1, seq: 0, deliveries: [] } : {}) as never);
    const cap = capture();
    expect(await runCli(['send', '--topic', 'limits', 'x', 'y'], cap.io)).toBe(0);
    expect(cap.out.join('')).toContain('This broker is older than topics: the message went to the main conversation. Restart the broker.\n');
  });

  it('rejects bad input without reaching the broker, and relays broker errors', async () => {
    const noValue = capture();
    expect(await runCli(['reply', '1', 'x', '--verdict'], noValue.io)).toBe(1);
    expect(noValue.err.join('')).toContain('murmur reply: flag --verdict needs a value');
    const badAs = capture();
    expect(await runCli(['reply', '--as', 'Bad_One', '1', 'x'], badAs.io)).toBe(1);
    expect(badAs.err.join('')).toBe('invalid handle: Bad_One\n');
    for (const argv of [['reply'], ['reply', 'abc', 'x'], ['reply', '-3', 'x'], ['reply', '1']]) {
      const cap = capture();
      expect(await runCli(argv, cap.io)).toBe(1);
      expect(cap.err.join('')).toContain('murmur reply: need a message id and a body');
    }
    const unknown = capture();
    expect(await runCli(['reply', '987654', 'x'], unknown.io)).toBe(1);
    expect(unknown.out).toEqual([]);
    expect(unknown.err.join('')).toContain('987654');
  });
});

describe('the machine id of the cli', () => {
  it('rides on the register of a shell command and of murmur name', () => {
    expect(identityMessage(null, 'session')).toMatchObject({ clientKind: 'cli', ...thisMachineRef() });
    expect(identityMessage(null, 'owner')).toMatchObject({ owner: true, ...thisMachineRef() });
    expect(nameMessage('fine-name', hostOf(9001, 'S1'))).toEqual({
      type: 'register', clientKind: 'cli', handle: 'fine-name', host: { hostPid: 9001, hostStart: 'S1', ...thisMachineRef() },
    });
  });
});

describe('name', () => {
  it('validates the handle and the host before connecting', async () => {
    for (const argv of [['name'], ['name', 'Bad_Handle']]) {
      const cap = capture();
      expect(await runCli(argv, cap.io)).toBe(1);
      expect(cap.err.join('')).toContain('murmur name: need a valid handle');
    }
    hostState.host = null;
    const noHost = capture();
    expect(await runCli(['name', 'fine-name'], noHost.io)).toBe(1);
    expect(noHost.err.join('')).toBe('murmur name: cannot find the agent session this runs in\n');
  });

  it('renames the session of the current host and refuses the owner handle', async () => {
    await startSession('name-before', hostOf(9001, 'S1'));
    hostState.host = hostOf(9001, 'S1');
    const cap = capture();
    expect(await runCli(['name', 'name-after'], cap.io)).toBe(0);
    expect(cap.out.join('')).toBe('name-after\n');
    expect(store.sessionByHost(9001, 'S1')?.handle).toBe('name-after');
    const refused = capture();
    expect(await runCli(['name', 'renn'], refused.io)).toBe(1);
    expect(refused.err.join('')).toContain('taken by a live session or the owner');
  });

  it('fails instead of printing an empty name when no hook announced the host yet', async () => {
    hostState.host = hostOf(9002, 'S9');
    const cap = capture();
    expect(await runCli(['name', 'too-early'], cap.io)).toBe(1);
    expect(cap.out.join('')).toBe('');
    expect(cap.err.join('')).toContain('has not announced itself yet');
    expect(store.getPeer('too-early')).toBeNull();
  });
});

describe('slash input forms', () => {
  it('--stdin reads "<targets> <body...>" from stdin and sends as the owner, body verbatim', async () => {
    await connectPeer('stdin-target');
    hostState.host = hostOf(9001, 'S1');
    const cap = capture();
    const code = await withStdin("stdin-target hello 'quoted' $(not run)\nsecond line\n", () => runCli(['slash', '--stdin'], cap.io));
    expect(code).toBe(0);
    const lines = cap.out.join('').split('\n').filter((l) => l.length > 0);
    expect(lines[0]).toBe('stdin-target: queued');
    const row = store.messageById(Number(/^message (\d+)/.exec(lines[1] ?? '')?.[1]));
    // Owner identity even though the host is a live session.
    expect(row).toMatchObject({ sender: 'renn', body: "hello 'quoted' $(not run)\nsecond line" });
    expect(store.getPeer('renn')?.isOwner).toBe(true);
  });

  it('--claude-escaped undoes Claude\'s "\\!" before a word-initial "!" and leaves other backslashes', async () => {
    await connectPeer('bang-target');
    const cap = capture();
    // What Claude hands over for "!first ok\n!line a!b c\!d \\x".
    const input = 'bang-target \\!first ok\n\\!line a!b c\\!d \\\\x\n';
    expect(await withStdin(input, () => runCli(['slash', '--stdin', '--claude-escaped'], cap.io))).toBe(0);
    const id = Number(/message (\d+)/.exec(cap.out.join(''))?.[1]);
    expect(store.messageById(id)?.body).toBe('!first ok\n!line a!b c\\!d \\\\x');
  });

  it('a single argument with whitespace is split into targets and body', async () => {
    await connectPeer('oneword-target');
    const cap = capture();
    expect(await runCli(['slash', 'oneword-target   spaced  body here'], cap.io)).toBe(0);
    const lines = cap.out.join('').split('\n').filter((l) => l.length > 0);
    expect(store.messageById(Number(/^message (\d+)/.exec(lines[1] ?? '')?.[1]))?.body).toBe('spaced  body here');
  });

  it('a lone word from stdin or one argument runs the matching view or reports the missing body', async () => {
    const viaStdin = capture();
    expect(await withStdin('status\n', () => runCli(['slash', '--stdin'], viaStdin.io))).toBe(0);
    const direct = capture();
    expect(await runCli(['status'], direct.io)).toBe(0);
    expect(viaStdin.out.join('')).toBe(direct.out.join(''));
    const groups = capture();
    expect(await withStdin('groups', () => runCli(['slash', '--stdin'], groups.io))).toBe(0);
    const missing = capture();
    expect(await withStdin('alice', () => runCli(['slash', '--stdin'], missing.io))).toBe(1);
    expect(missing.err.join('')).toContain('murmur send: missing body');
  });

  it('empty stdin or a whitespace-only argument falls through to the bare discovery view', async () => {
    for (const run of [
      () => withStdin('  \n', () => runCli(['slash', '--stdin'], cap.io)),
      () => runCli(['slash', '   '], cap.io),
    ]) {
      cap = capture();
      expect(await run()).toBe(0);
      expect(cap.out.join('')).toContain('\npeers:\n');
      expect(cap.out.join('')).toContain('\ngroups:\n');
    }
  });
  let cap: Capture;
});

describe('slash via and prune', () => {
  it('stamps the session the command was typed in as via, and none from a plain terminal', async () => {
    await connectPeer('via-target');
    await startSession('via-claude', hostOf(9002, 'S2'), 'codex');
    const viaOf = async (host: HostInfo | null): Promise<string | null | undefined> => {
      hostState.host = host;
      const cap = capture();
      expect(await runCli(['slash', 'via-target', 'hello', String(Math.random())], cap.io)).toBe(0);
      return store.messageById(Number(/message (\d+) thread/.exec(cap.out.join(''))?.[1]))?.via;
    };
    expect(await viaOf(hostOf(9100, 'X', [9100, 9002, 1]))).toBe('via-claude');
    expect(await viaOf(hostOf(9100, 'X', [9100, 9200]))).toBeNull();
    expect(await viaOf(null)).toBeNull();
  });

  it('prune prints the removed handles one per line, then says there is nothing to prune', async () => {
    store.upsertPeer('claude-deadbeef', null, null, false, 1);
    const first = capture();
    expect(await runCli(['prune'], first.io)).toBe(0);
    expect(first.out.join('')).toContain('claude-deadbeef\n');
    expect(first.out.join('')).not.toContain('nothing to prune');
    const second = capture();
    expect(await runCli(['prune'], second.io)).toBe(0);
    expect(second.out.join('')).toBe('nothing to prune\n');
  });
});

describe('broker down', () => {
  it('exits 2 with the start hint when no broker listens', async () => {
    const downHome = mkdtempSync(join(tmpdir(), 'murmur-cli-down-'));
    extraHomes.push(downHome);
    ensureHome(getPaths(downHome));
    process.env.MURMUR_HOME = downHome;
    const status = capture();
    expect(await runCli(['status'], status.io)).toBe(2);
    expect(status.err.join('')).toBe('murmur broker is down; start it with: murmur serve\n');
    expect(status.out).toEqual([]);
    const send = capture();
    expect(await runCli(['send', 'bob', 'hi'], send.io)).toBe(2);
    expect(send.err.join('')).toBe('murmur broker is down; start it with: murmur serve\n');
    const thread = capture();
    expect(await runCli(['thread', '1'], thread.io)).toBe(2);
    const groups = capture();
    expect(await runCli(['groups'], groups.io)).toBe(2);
    // Bare slash falls through to the same message before printing anything.
    const slash = capture();
    expect(await runCli(['slash'], slash.io)).toBe(2);
    expect(slash.err.join('')).toBe('murmur broker is down; start it with: murmur serve\n');
    expect(slash.out).toEqual([]);
  });

  it('points at the tunnel instead of serve in a remote hub home', async () => {
    const downHome = mkdtempSync(join(tmpdir(), 'murmur-cli-down-'));
    extraHomes.push(downHome);
    ensureHome(getPaths(downHome));
    writeFileSync(join(downHome, 'remote'), '');
    process.env.MURMUR_HOME = downHome;
    const status = capture();
    expect(await runCli(['status'], status.io)).toBe(2);
    expect(status.err.join('')).toBe(
      'murmur hub is unreachable; ' + downHome + ' is a remote hub home, so check its tunnel instead of starting a broker\n',
    );
  });
});

describe('dashboard command', () => {
  type Handler = () => void;
  // Captures the signal handlers cmdDashboard registers instead of installing them on the test process.
  function trapSignals(): Map<string, Handler> {
    const handlers = new Map<string, Handler>();
    vi.spyOn(process, 'once').mockImplementation(((ev: string, fn: Handler) => {
      handlers.set(ev, fn);
      return process;
    }) as never);
    return handlers;
  }
  // The command prints its URL once listening; yield to I/O until it does.
  async function urlOf(cap: Capture, run: Promise<number>): Promise<URL> {
    let exited = false;
    void run.then(() => {
      exited = true;
    });
    while (!cap.out.join('').includes('http://')) {
      if (exited) {
        throw new Error('dashboard exited before printing its URL: ' + cap.err.join(''));
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    return new URL(/http:\S+/.exec(cap.out.join(''))?.[0] as string);
  }

  // A home of its own with a fixed host name, so no test looks one up.
  async function newHome(): Promise<{ dir: string; access: Access }> {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-cli-dash-'));
    extraHomes.push(dir);
    process.env.MURMUR_HOME = dir;
    expect(await runCli(['init'], capture().io)).toBe(0);
    const access = new Access(dir);
    access.set({ host: 'localhost' });
    return { dir, access };
  }

  async function startBroker(dir: string): Promise<{ stop: () => Promise<void> }> {
    const brokerPaths = getPaths(dir);
    const db = Store.open(brokerPaths.dbPath);
    const core = new MurmurCore(db, { onAppend: () => {}, onStateChange: () => {} }, undefined, () => FAKE_TABLE);
    const running = await Broker.start({ paths: brokerPaths, store: db, core });
    return {
      stop: async () => {
        await running.stop();
        db.close();
      },
    };
  }

  const keyFor = (access: Access): string => (access.signIn(access.typedCode().code, 'x') as { key: string }).key;
  const status = (url: URL, key: string): Promise<Response> =>
    fetch('http://127.0.0.1:' + url.port + '/api/status', { headers: { authorization: 'Bearer ' + key, connection: 'close' } });

  beforeEach(async () => {
    dnsState.names = { localhost: ['127.0.0.1'], 'studio.lan': ['127.0.0.1'] };
    await newHome();
  });

  const gone = 'gone.lan does not lead to this dashboard any more; change it in Settings, Access.\n';

  it.each([
    ['the chosen name', 'localhost', {}, 'localhost', ''],
    ['the default name, the chosen one leading nowhere', 'gone.lan', {}, 'studio.lan', gone],
    ['localhost, neither other leading here', 'gone.lan', { 'studio.lan': [] }, 'localhost', gone],
    ['the default name when none is chosen', null, {}, 'studio.lan', ''],
  ])('opens %s', async (_case, chosen, names, host, said) => {
    const { access } = await newHome();
    access.set({ host: chosen });
    Object.assign(dnsState.names, names);
    const handlers = trapSignals();
    const cap = capture();
    const run = runCli(['dashboard', '--port', String(await loopbackPort())], cap.io);
    const url = await urlOf(cap, run);
    expect(url.hostname).toBe(host);
    expect(readFileSync(cap.opened[0] as string, 'utf8')).toContain('url=http://' + host + ':' + url.port + '/#code=');
    expect(cap.err.join('')).toBe('murmur dashboard: the broker is not reachable, trying again until it is\n' + said);
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
  });

  it('opens nothing when no name proves to lead here', async () => {
    dnsState.names = {};
    const handlers = trapSignals();
    const cap = capture();
    const run = runCli(['dashboard', '--port', '0'], cap.io);
    const url = await urlOf(cap, run);
    expect(url.hostname).toBe('localhost');
    expect(cap.opened).toEqual([]);
    expect(cap.out).toHaveLength(1);
    expect(cap.err.at(-1)).toBe('murmur dashboard: no name proved to lead here, so no browser was opened\n');
    expect(existsSync(join(process.env.MURMUR_HOME as string, 'open.html'))).toBe(false);
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
  });

  it.each([[[]], [['--no-open']]])('a second start with %j takes the same way round a name that moved', async (flags) => {
    const { access } = await newHome();
    const handlers = trapSignals();
    const first = capture();
    const run = runCli(['dashboard', '--port', String(await loopbackPort()), '--no-open'], first.io);
    const url = await urlOf(first, run);
    access.set({ host: 'gone.lan' });
    const second = capture();
    expect(await runCli(['dashboard', '--port', url.port, ...flags], second.io)).toBe(0);
    expect(second.out[0]).toBe('murmur dashboard: http://studio.lan:' + url.port + '/\n');
    expect(second.err.join('')).toBe(gone);
    expect(second.opened).toHaveLength(flags.length === 0 ? 1 : 0);
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
  });

  it('its @everyone reaches every session', async () => {
    const { access } = await newHome();
    const broker = await startBroker(process.env.MURMUR_HOME as string);
    expect(await runCli(['send', '--as', 'dash-peer', 'renn', 'here'], capture().io)).toBe(0);
    const handlers = trapSignals();
    const cap = capture();
    const run = runCli(['dashboard', '--port', String(await loopbackPort())], cap.io);
    const url = await urlOf(cap, run);
    const res = await fetch('http://127.0.0.1:' + url.port + '/api/send', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + keyFor(access), 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ to: [], body: '@everyone stop' }),
    });
    expect(await res.json()).toMatchObject({ everyone: true, deliveries: [{ recipient: 'dash-peer' }] });
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
    await broker.stop();
  });

  it.each(['SIGINT', 'SIGTERM'])('serves the page and the owner API until %s, then exits 0', async (signal) => {
    const { access } = await newHome();
    const broker = await startBroker(process.env.MURMUR_HOME as string);
    const handlers = trapSignals();
    const cap = capture();
    const run = runCli(['dashboard', '--port', String(await loopbackPort())], cap.io);
    const url = await urlOf(cap, run);
    expect(url.href).toBe('http://localhost:' + url.port + '/');
    expect((await fetch('http://127.0.0.1:' + url.port + '/')).status).toBe(200);
    const res = await status(url, keyFor(access));
    expect(((await res.json()) as { peers: Array<{ handle: string }> }).peers.map((p) => p.handle)).toContain('renn');
    handlers.get(signal)?.();
    handlers.get(signal)?.();
    expect(await run).toBe(0);
    expect(cap.err).toEqual([]);
    await broker.stop();
  });

  it("never puts a code in the opener's arguments", async () => {
    const handlers = trapSignals();
    const cap = capture();
    const run = runCli(['dashboard', '--port', String(await loopbackPort())], cap.io);
    await urlOf(cap, run);
    expect(cap.opened).toEqual([join(process.env.MURMUR_HOME as string, 'open.html')]);
    expect(cap.out.join('')).toMatch(/If no browser opens, open that address and enter the code \S{4}-\S{4} \(10 minutes\)\.\n$/);
    expect(readFileSync(cap.opened[0] as string, 'utf8')).toMatch(/#code=[0-9a-f]{64}/);
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
  });

  it('prints no code and opens nothing with --no-open', async () => {
    const handlers = trapSignals();
    const cap = capture();
    const run = runCli(['dashboard', '--port', String(await loopbackPort()), '--no-open'], cap.io);
    const url = await urlOf(cap, run);
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
    expect(cap.opened).toEqual([]);
    expect(cap.out.join('')).toBe('murmur dashboard: ' + url.href + '\n');
  });

  it('serves without a broker and says so', async () => {
    const { access } = await newHome();
    const handlers = trapSignals();
    const cap = capture();
    const run = runCli(['dashboard', '--port', String(await loopbackPort()), '--no-open'], cap.io);
    const url = await urlOf(cap, run);
    expect(cap.err.join('')).toBe('murmur dashboard: the broker is not reachable, trying again until it is\n');
    expect((await status(url, keyFor(access))).status).toBe(503);
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
  });

  it('prints a line for a decision of the owner on Entire', async () => {
    const { dir, access } = await newHome();
    fakeService(dir);
    vi.stubEnv('PATH', dir + ':' + process.env.PATH!);
    spawnState.real = true;
    try {
      const handlers = trapSignals();
      const cap = capture();
      const run = runCli(['dashboard', '--port', String(await loopbackPort()), '--no-open'], cap.io);
      const url = await urlOf(cap, run);
      const body = JSON.stringify({ do: 'approve', owner: 'ada', repo: 'harbor', number: 7, seen: { head: SHA(1), base: 'main', into: 'main', beneath: [] } });
      await fetch('http://127.0.0.1:' + url.port + '/api/entire/act', { method: 'POST', body, headers: { authorization: 'Bearer ' + keyFor(access), 'content-type': 'application/json', connection: 'close' } });
      handlers.get('SIGINT')?.();
      expect(await run).toBe(0);
      expect(cap.out.join('')).toMatch(/ \| x \| approve \| ada\/harbor \| 7 \| a+1 \| refused\n$/);
    } finally {
      spawnState.real = false;
      vi.unstubAllEnvs();
    }
  });

  it('stays up when the broker restarts, and the same key works', async () => {
    const { dir, access } = await newHome();
    const first = await startBroker(dir);
    const handlers = trapSignals();
    const cap = capture();
    const run = runCli(['dashboard', '--port', String(await loopbackPort()), '--no-open'], cap.io);
    const url = await urlOf(cap, run);
    const key = keyFor(access);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await first.stop();
    while ((await status(url, key)).status !== 503) {
      // The dashboard has not seen the broker go yet.
    }
    const second = await startBroker(dir);
    await vi.advanceTimersByTimeAsync(2000);
    while ((await status(url, key)).status !== 200) {
      // Registering again.
    }
    vi.useRealTimers();
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
    expect(cap.err).toEqual([]);
    await second.stop();
  });

  it('opens the running dashboard instead of starting a second one, and remembers --port', async () => {
    const { access } = await newHome();
    const handlers = trapSignals();
    const port = await loopbackPort();
    const first = capture();
    const run = runCli(['dashboard', '--port', String(port)], first.io);
    await urlOf(first, run);
    expect(access.settings().port).toBe(port);
    access.set({ port: 1 });
    const second = capture();
    expect(await runCli(['dashboard', '--port', String(port)], second.io)).toBe(0);
    expect(access.settings().port).toBe(port);
    const third = capture();
    expect(await runCli(['dashboard', '--no-open'], third.io)).toBe(0);
    expect(third.out.join('')).toBe('murmur dashboard: http://localhost:' + String(port) + '/\n');
    expect([...first.opened, ...second.opened, ...third.opened]).toHaveLength(2);
    handlers.get('SIGINT')?.();
    expect(await run).toBe(0);
  });

  it.each([
    ['another program answers on it', null],
    ['it is taken between the question and listening', 'nobody' as const],
  ])('says the port is taken when %s', async (_case, answer) => {
    const squatter = createServer((_req, res) => res.writeHead(401).end());
    await new Promise<void>((resolve) => {
      // All interfaces for the second case, so that listening fails.
      squatter.listen(0, ...(answer === null ? ['127.0.0.1'] : []), resolve);
    });
    const port = String((squatter.address() as AddressInfo).port);
    holderState.answer = answer;
    const cap = capture();
    try {
      expect(await runCli(['dashboard', '--port', port], cap.io)).toBe(1);
      expect(cap.err.join('')).toContain(
        'murmur dashboard: port ' + port + ' is taken by another program. If it is an older murmur dashboard, stop it; otherwise choose another port with --port.\n',
      );
      expect(cap.opened).toEqual([]);
    } finally {
      holderState.answer = null;
      squatter.close();
      squatter.closeAllConnections();
    }
  });

  it('fails when the home has no token', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'murmur-cli-empty-'));
    extraHomes.push(empty);
    process.env.MURMUR_HOME = empty;
    const cap = capture();
    expect(await runCli(['dashboard', '--port', '0'], cap.io)).toBe(1);
    expect(cap.err.join('')).toContain('token');
  });

  it('names the damaged key file', async () => {
    const { dir } = await newHome();
    writeFileSync(join(dir, 'dashboard.json'), '[]');
    const cap = capture();
    expect(await runCli(['dashboard', '--code'], cap.io)).toBe(1);
    expect(cap.err.join('')).toContain(join(dir, 'dashboard.json'));
  });

  it('passes on any other failure to serve', async () => {
    vi.spyOn(Server.prototype, 'listen').mockImplementation(() => {
      throw new Error('disk gone');
    });
    const cap = capture();
    expect(await runCli(['dashboard', '--port', '0'], cap.io)).toBe(1);
    expect(cap.err.join('')).toContain('disk gone');
  });

  it('makes a code without a broker', async () => {
    const { access } = await newHome();
    const cap = capture();
    expect(await runCli(['dashboard', '--code'], cap.io)).toBe(0);
    const [line, hint] = cap.out;
    const code = /^Open http:\/\/localhost:7787\/ and enter (\S{4}-\S{4}) within 10 minutes\.\n$/.exec(line as string)?.[1] as string;
    expect(hint).toBe('Other devices reach it once you turn on Settings, Access, Share on the local network.\n');
    const server = await startDashboard({ request: async <T>() => ({}) as T }, { port: await loopbackPort(), access, busToken: 't' });
    const res = await fetch('http://127.0.0.1:' + String(server.port) + '/api/signin', {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ code }),
    });
    expect(res.status).toBe(200);
    await server.close();
    access.set({ sharing: true });
    const shared = capture();
    expect(await runCli(['dashboard', '--code'], shared.io)).toBe(0);
    expect(shared.out).toHaveLength(1);
  });

  it.each([['gone.lan'], ['moved.lan']])('makes no code for %s, which no longer leads here', async (chosen) => {
    dnsState.names['moved.lan'] = ['192.0.2.7'];
    const { access } = await newHome();
    access.set({ host: chosen });
    const cap = capture();
    expect(await runCli(['dashboard', '--code'], cap.io)).toBe(0);
    expect(cap.out[0]).toContain('Open http://studio.lan:7787/ and enter ');
    expect(cap.err).toEqual([chosen + ' does not lead to this dashboard any more; change it in Settings, Access.\n']);
  });

  it("makes a code for the computer's own name until one is set", async () => {
    const { access } = await newHome();
    access.set({ host: null, port: 8000 });
    const cap = capture();
    expect(await runCli(['dashboard', '--code'], cap.io)).toBe(0);
    expect(cap.out[0]).toContain('Open http://studio.lan:8000/ and enter ');
  });

  it.each(['on', 'off'])('--at-login %s', async (value) => {
    vi.stubEnv('XDG_CONFIG_HOME', undefined);
    const cap = capture();
    expect(await runCli(['dashboard', '--at-login', value], cap.io)).toBe(0);
    const [path, when] = cap.out.join('').split('\n');
    expect(path?.startsWith(osState.home)).toBe(true);
    expect(when).toBe('takes effect at your next login');
    expect(existsSync(path as string)).toBe(value === 'on');
    vi.unstubAllEnvs();
  });

  it('--at-login says when this system has no login service', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const cap = capture();
    try {
      expect(await runCli(['dashboard', '--at-login', 'on'], cap.io)).toBe(1);
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    expect(cap.err.join('')).toBe('murmur dashboard: --at-login is not available on this system\n');
  });
});

describe('the thread list in a terminal', () => {
  it('shows the assistant title with the topic beside it, or alone, to the owner', async () => {
    const alpha = await connectPeer('titled-alpha');
    const send = (topic?: string): Promise<{ threadId: number }> =>
      req(alpha.client, { type: 'send', threadId: null, newThread: true, to: ['titled-beta'], body: 'first words ' + String(topic), ...(topic === undefined ? {} : { topic }) });
    await connectPeer('titled-beta');
    const withTopic = await send('a-topic');
    const bare = await send();
    for (const [threadId, title] of [[withTopic.threadId, 'Titled with topic'], [bare.threadId, 'Titled alone']] as const) {
      store.assistantChange(threadId, { at: 1, model: 'm', titleWas: null, title, theme: null, group: null });
    }
    const list = capture();
    expect(await runCli(['thread'], list.io)).toBe(0);
    const lines = list.out.join('');
    expect(lines).toContain(' 1 Titled with topic | a-topic\n');
    expect(lines).toContain(' 1 Titled alone\n');
  });
});

// A broker of its own: what it knows of sessions decides what setup offers and whom it takes for the owner.
describe('entire', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'me-cli-')));
  const busHome = join(root, 'bus');
  const above = join(root, 'work');
  const one = join(above, 'one');
  const two = join(above, 'two');
  const user = join(root, 'user');
  let bus: Broker;
  let db: Store;
  let session: MurmurClient;

  beforeAll(async () => {
    mkdirSync(user);
    mkdirSync(join(root, 'bin'));
    fakeTool(join(root, 'bin'), 'entire', "say('Entire CLI 0.14.1');");
    for (const dir of [one, two]) {
      newRepo(dir);
      commit(dir, 'Start');
    }
    ensureHome(getPaths(busHome));
    db = Store.open(getPaths(busHome).dbPath);
    db.upsertPeer('renn', null, null, true, Date.now());
    bus = await Broker.start({ paths: getPaths(busHome), store: db, core: new MurmurCore(db, { onAppend: () => {}, onStateChange: () => {} }, undefined, () => FAKE_TABLE) });
    session = await MurmurClient.connect({ socketPath: getPaths(busHome).socketPath, token: readToken(getPaths(busHome)) });
  });
  afterAll(async () => {
    session.close();
    await bus.stop();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    process.env.MURMUR_HOME = busHome;
    vi.stubEnv('HOME', user);
    vi.stubEnv('PATH', join(root, 'bin') + ':' + process.env.PATH!);
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    vi.stubEnv('CLAUDECODE', '');
    vi.stubEnv('CLAUDE_PROJECT_DIR', '');
    vi.stubEnv('CLAUDE_CONFIG_DIR', '');
    vi.spyOn(process, 'cwd').mockReturnValue(one);
    rmSync(join(busHome, 'entire.json'), { force: true });
  });
  afterEach(() => vi.unstubAllEnvs());

  async function run(argv: string[], answer?: string, terminal = true): Promise<{ code: number; out: string; err: string }> {
    const cap = capture();
    const code = await withStdin(answer ?? '', () => {
      Object.defineProperty(process.stdin, 'isTTY', { value: terminal });
      return runCli(['entire', ...argv], cap.io);
    });
    return { code, out: cap.out.join(''), err: cap.err.join('') };
  }
  const file = (): Record<string, unknown> => JSON.parse(readFileSync(join(busHome, 'entire.json'), 'utf8')) as Record<string, unknown>;
  const announce = (cliSessionId: string, cwd: string, host = hostOf(9001, 'S1')): Promise<unknown> => req(session, {
    type: 'session', event: 'session-start', client: 'claude', cliSessionId, cwd, host: { hostPid: host.hostPid, hostStart: host.hostStart },
  });

  it('shows the mode and the current folder while nothing is picked', async () => {
    const got = await run([]);
    expect(got.out).toBe('mode: off\nEntire: 0.14.1\none (' + one + '): Entire is off, ' +
      "Entire's Git hooks are not in its hooks folder, no hook of Claude Code records it\n");
    expect(JSON.parse((await run(['--json'])).out)).toMatchObject({ mode: 'off', version: '0.14.1', repos: [{ name: 'one' }] });
  });

  it('turns compare on for the numbers taken, then off, and keeps the pick', async () => {
    // Without a session the broker knows of, the current folder is offered.
    const got = await run(['setup'], 'compare\n1\n');
    expect(got.out).toContain('compare: murmur notes what it would pass on');
    expect(got.out).toContain('compare is on for 1 repositories');
    expect(file()).toMatchObject({ mode: 'compare', folders: [], repos: [{ dir: one, shared: join(one, '.git'), name: 'one', place: 'as-is' }] });
    expect((await run([])).out).toContain(', picked, counted since 2');
    expect(JSON.parse((await run(['--json'])).out)).toMatchObject({ repos: [{ since: expect.any(Number) }] });
    expect(await run(['off'])).toMatchObject({ code: 0, out: 'off. The picked repositories and the notes stay.\n' });
    expect(file()).toMatchObject({ mode: 'off', repos: [{ dir: one }] });
  });

  // What the broker says of its sessions, without announcing any.
  const sessionsIn = (...folders: string[]): void => {
    vi.spyOn(MurmurClient.prototype, 'request').mockImplementation(async (msg) =>
      (msg.type === 'status' ? { peers: folders.map((cwd) => ({ cwd, machine: hostname() })) } : { handle: 'renn', owner: true }) as never);
  };

  it('lists the folders first, then the repositories, and a folder is picked by its number', async () => {
    sessionsIn(above, two);
    const got = await run(['setup'], 'compare\n1\n');
    expect(got.out).toMatch(/\n1\. the folder .*work \((one, two|two, one)\)\. The whole conversation goes into each of these repositories\.\n2\. (one|two) .*\n3\. (one|two) /);
    expect(got.out).toContain('Numbers (for example 1 3)');
    expect(got.out).not.toContain('Left out');
    expect(file()).toMatchObject({ folders: [above] });
    expect((file().repos as Array<{ name: string }>).map((r) => r.name).sort()).toEqual(['one', 'two']);
  });

  it('takes every repository and no folder for all, and names the folder it left out', async () => {
    sessionsIn(above);
    const got = await run(['setup'], 'compare\nall\n');
    expect(got.out).toContain('Left out: the folder ' + above + '. A session started above a repository is only covered through its folder.\n');
    expect(file()).toMatchObject({ folders: [], repos: [{ name: expect.any(String) }, { name: expect.any(String) }] });
  });

  it('says nothing about folders for all when there is none, and keeps the pick in view', async () => {
    sessionsIn(one);
    expect((await run(['setup'], 'compare\nall\n')).out).not.toContain('Left out');
    const kept = file();
    // With no session left there, and none changes nothing.
    sessionsIn();
    const again = await run(['setup'], 'compare\nnone\n');
    expect(again.code).toBe(0);
    expect(again.out).toContain('picked, counted since 2');
    expect(again.out).toContain('The answer is the whole list, also of those picked before.');
    expect(again.out).toContain('nothing was changed\n');
    expect(file()).toEqual(kept);
  });

  it('keeps a picked folder in view', async () => {
    sessionsIn(above);
    await run(['setup'], 'compare\n1\n');
    sessionsIn();
    expect((await run(['setup'], 'compare\nnone\n')).out).toContain('repositories. Picked.\n');
  });

  it.each(['compare\n7\n', 'compare\nyes\n', 'compare\n\n', 'compare\n', 'both\n', '\n', ''])('changes nothing on the answer %j', async (answer) => {
    sessionsIn(one);
    expect(await run(['setup'], answer)).toMatchObject({ code: 1, err: expect.stringContaining('nothing was changed') });
    expect(existsSync(join(busHome, 'entire.json'))).toBe(false);
  });

  it.each(['setup', 'off', 'held'])('%s wants the owner at a terminal', async (command) => {
    expect((await run([command], '1\n', false)).err).toBe('murmur entire ' + command + ': run it yourself, in a terminal\n');
    vi.stubEnv('CLAUDECODE', '1');
    expect((await run([command])).err).toContain("the owner's decision");
    vi.stubEnv('CLAUDECODE', '');
    // A session the broker knows, whatever the environment says.
    await announce('e3', one);
    hostState.host = hostOf(9001, 'S1');
    expect(await run([command])).toMatchObject({ code: 1, err: expect.stringContaining("the owner's decision") });
    expect(existsSync(join(busHome, 'entire.json'))).toBe(false);
  });

  it('wants a broker to say who asks, but not for off', async () => {
    process.env.MURMUR_HOME = join(root, 'alone');
    for (const command of ['setup', 'held']) {
      expect((await run([command], 'compare\n1\n')).err).toContain('start it with: murmur serve --daemon');
    }
    expect(existsSync(join(root, 'alone', 'entire.json'))).toBe(false);
    expect((await run(['off'])).code).toBe(0);
    // Without a broker the current folder is what is shown.
    expect((await run([])).out).toContain('one (' + one + ')');
  });

  it('does not take a broker that refuses for a yes', async () => {
    vi.spyOn(MurmurClient.prototype, 'request').mockRejectedValue(new Error('no'));
    expect(await run(['off'])).toMatchObject({ code: 1, err: 'no\n' });
    expect(await run(['setup'])).toMatchObject({ code: 1, err: 'no\n' });
  });

  // A repository that Entire is set up in, with an Entire that is too old in front.
  function setUpByOthers(name: string): { dir: string; old: string } {
    const dir = join(root, name);
    newRepo(dir);
    mkdirSync(join(dir, '.entire'));
    writeFileSync(join(dir, '.entire', 'settings.json'), '{}');
    // Picked or not, a repository with Entire on says where its checkpoints go.
    mkdirSync(join(dir, '.claude'));
    writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'entire hooks claude-code stop' }] }] } }));
    writeFileSync(join(dir, '.git', 'hooks', 'post-commit'), 'entire hooks git post-commit');
    const old = mkdtempSync(join(root, 'old-'));
    fakeTool(old, 'entire', "say('Entire CLI 0.13.0');");
    vi.stubEnv('PATH', old + ':' + process.env.PATH!);
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    return { dir, old };
  }

  it('says in words what a repository that is set up has, and that Entire is old', async () => {
    const { dir } = setUpByOthers('full');
    expect((await run([])).out).toBe('mode: off\nEntire: 0.13.0 (older than 0.14.1)\nfull (' + dir + '): Entire is on, with committed settings, ' +
      "checkpoints go to no known place, upload automatic, Entire's Git hooks are in its hooks folder, recorded by the project's own hooks\n");
  });

  it('says when the settings are local only, the hooks are elsewhere or Entire fails', async () => {
    const { dir, old } = setUpByOthers('fuller');
    rmSync(join(dir, '.entire', 'settings.json'));
    writeFileSync(join(dir, '.entire', 'settings.local.json'), '{}');
    expect((await run([])).out).toContain('Entire is on, with local settings only');
    // A stand-in git that answers with a hooks folder elsewhere, and an entire that fails.
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    scriptTool(old, 'git', `const a = process.argv.slice(2);
if (a.includes('--git-path')) console.log('/elsewhere/hooks');
else process.stdout.write(require('child_process').execFileSync(${JSON.stringify(real)}, a));`);
    fakeTool(old, 'entire', 'process.exit(1);');
    expect((await run([])).out).toMatch(/Entire: not found\n.*Git hooks are not in a folder outside the repository/);
  });

  it('passes over a folder of a session that holds no repository', async () => {
    mkdirSync(join(root, 'empty'), { recursive: true });
    await announce('e4', join(root, 'empty'));
    expect((await run(['setup'], 'compare\nnone\n')).out).not.toContain('the folder ');
  });

  it('does not go on when the broker fails at listing its sessions', async () => {
    vi.spyOn(MurmurClient.prototype, 'request').mockResolvedValueOnce({ handle: 'renn', owner: true }).mockRejectedValueOnce(new Error('no list'));
    expect(await run(['setup'])).toMatchObject({ code: 1, err: 'no list\n' });
  });

  it('offers the current folder when the broker goes away before it lists its sessions', async () => {
    vi.spyOn(MurmurClient.prototype, 'request').mockResolvedValueOnce({ handle: 'renn', owner: true })
      .mockRejectedValueOnce(new MurmurError('broker_down', 'gone'));
    expect((await run(['setup'], 'compare\nnone\n')).out).toContain('1. one (');
  });

  it('lists a picked repository that is gone', async () => {
    writeFileSync(join(busHome, 'entire.json'), JSON.stringify({ mode: 'compare', repos: [{ dir: join(root, 'gone'), shared: 'x', name: 'gone', place: 'as-is', since: 1 }] }));
    expect((await run([])).out).toContain('gone (' + join(root, 'gone') + '): picked, but not found there\n');
  });

  it('reports what murmur would have missed', async () => {
    expect((await run(['compare'])).out).toContain('no repository is picked: murmur entire setup\n');
    writeFileSync(join(busHome, 'entire.json'), JSON.stringify({ mode: 'compare', repos: [{ dir: one, shared: join(one, '.git'), name: 'one', place: 'as-is', since: 1 }] }));
    const id = '01M5' + 'Z'.repeat(22);
    const sha = commit(one, 'Add the limit\n\nEntire-Checkpoint: ' + id);
    checkpointRef(one, id, { 'metadata.json': '{"cli_version":"0.14.1","sessions":[{}]}', '0/metadata.json': '{"session_id":"s1","agent":"Claude Code"}' });
    writeFileSync(join(busHome, 'entire-notes-2026-01-01.jsonl'), ['prompt', 'stop'].map((event, i) =>
      JSON.stringify({ at: Date.now() - 60_000 + i * 120_000, event, session: 's2', shared: join(one, '.git') })).join('\n'));
    const got = await run(['compare', '--days', '1']);
    expect(got.out).toContain('missed by murmur: 1\n  ' + sha.slice(0, 10) + ' one Add the limit (session s1)\n');
    expect(got.out).toContain('session or checkpoint not on this computer: 0\n');
    expect(got.out).toContain('noted by murmur, without a checkpoint: 1\n  one (session s2)\n');
    expect(JSON.parse((await run(['compare', '--json'])).out)).toMatchObject({ missed: [{ sha }] });
    checkpointRef(one, id, { 'metadata.json': '{"cli_version":"0.12.0"}' });
    expect((await run(['compare'])).out).toContain('not all could be read: checkpoints of Entire 0.12.0');
  });

  it.each([[['setup', 'now']], [['record']], [['off', '--json']], [['compare', '--days', '31']], [['compare', '--days']], [['compare', 'x']]])('shows the usage for %j', async (argv) => {
    expect(await run(argv)).toMatchObject({ code: 1, err: expect.stringContaining('usage: murmur entire') });
  });

  // The command a hook leaves behind: silent, and nothing but the session-end it is given.
  it.each<[string, string, boolean, number]>([
    ['the payload of a session-end', JSON.stringify({ session_id: 'u1', cwd: one }), false, 1],
    ['nothing on stdin', '', false, 0],
    ['a terminal', 'ignored', true, 0],
  ])('upload says nothing and ends with 0 for %s', async (_name, text, terminal, count) => {
    const order: string[] = [];
    const sessionEnd = vi.fn(async () => void order.push('event'));
    // An upload that fails says nothing either.
    const upload = vi.fn(async () => { order.push('upload'); throw new Error('x'); });
    vi.doMock('../src/entire-record.js', () => ({ sessionEnd }));
    vi.doMock('../src/entire-upload.js', () => ({ upload }));
    expect(await run(['upload'], text, terminal)).toEqual({ code: 0, out: '', err: '' });
    expect(order).toEqual(count === 1 ? ['event', 'upload'] : ['upload']);
    expect(upload).toHaveBeenCalledWith(busHome, { ended: count === 1 });
    vi.doUnmock('../src/entire-record.js');
    vi.doUnmock('../src/entire-upload.js');
  });

  it('passes the session-end on although another upload holds the lock', async () => {
    const bin = mkdtempSync(join(root, 'ends-'));
    const tool = fakeTool(bin, 'entire', '');
    vi.stubEnv('PATH', bin + ':' + process.env.PATH!);
    writeFileSync(join(busHome, 'entire.json'), JSON.stringify({ mode: 'record', repos: [{ dir: one, shared: join(one, '.git'), name: 'one', place: 'private', since: 1 }] }));
    const lock = join(busHome, 'entire-upload.lock');
    writeFileSync(lock, '');
    spawnState.real = true;
    expect(await run(['upload'], JSON.stringify({ session_id: 'u2', cwd: one }), false)).toEqual({ code: 0, out: '', err: '' });
    spawnState.real = false;
    expect(tool.calls().map((c) => c.args.join(' '))).toEqual(['hooks claude-code session-end']);
    rmSync(lock);
  });

  describe('setup for record', () => {
    const tools = join(root, 'record-bin');
    const WORD = 'Zebra.Lamp';
    // The name of a repository with an origin.
    const AA = 'acme/hidden';
    let dir = '';
    let other = '';
    let mine = '';
    // What setup asks of src/entire-setup.ts, which has its own tests: a real one takes a second of processes.
    let done: unknown[] = [];
    let refuses: Record<string, string> = {};
    let left: Array<{ file: string; why: string; lines?: string[] }> = [];
    let known: () => string[] = () => [];
    let modeAtTakeBack: unknown;
    const fake = {
      setUp: async (_home: string, repo: { name: string }, choice: object) => {
        done.push(['setUp', repo.name, choice]);
        return refuses[repo.name] === undefined ? null : { reason: refuses[repo.name] };
      },
      takeBack: async (_home: string, shared: string | null) => {
        modeAtTakeBack = file().mode;
        done.push(['takeBack', shared]);
        return left;
      },
      setWords: async (_home: string, words: string[]) => {
        done.push(['words', words]);
        return words.some((w) => w.length < 3) ? { reason: 'a word needs at least 3 characters' } : null;
      },
      wordsOf: () => known(),
    };

    beforeAll(() => {
      mkdirSync(tools);
      fakeEntire(tools);
    });
    beforeEach(() => {
      const at = mkdtempSync(join(root, 'rec-'));
      dir = join(at, 'aa');
      other = join(at, 'bb');
      mine = join(at, 'user');
      mkdirSync(mine);
      newRepo(dir, 'https://example.com/acme/hidden.git');
      newRepo(other);
      for (const each of [dir, other]) commit(each, 'Start');
      done = [];
      refuses = {};
      left = [];
      known = () => ['one word'];
      vi.stubEnv('HOME', mine);
      vi.stubEnv('PATH', tools + ':' + process.env.PATH!);
      vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
      vi.doMock('../src/entire-setup.js', () => fake);
      sessionsIn(dir);
      spawnState.real = true;
    });
    afterEach(() => {
      spawnState.real = false;
      vi.doUnmock('../src/entire-setup.js');
      vi.restoreAllMocks();
    });

    const setup = (...answers: string[]): ReturnType<typeof run> => run(['setup'], answers.map((a) => a + '\n').join(''));
    const picks = (): unknown => file().repos;
    const shared = (repo = dir): string => join(repo, '.git');
    const remote = 'github:acme/hidden';
    // As a setup of murmur's leaves a repository behind: in the journal, with Entire's settings and Git hooks.
    function prepared(place: 'here' | 'private', whole = false, repos = true): void {
      mkdirSync(join(dir, '.entire'));
      writeFileSync(join(dir, '.entire', whole ? 'settings.json' : 'settings.local.json'), '{}');
      writeFileSync(join(shared(), 'hooks', 'post-commit'), 'entire hooks git post-commit\n');
      if (whole) {
        mkdirSync(join(dir, '.claude'));
        writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'entire hooks claude-code stop' }] }] } }));
      }
      writeFileSync(join(busHome, 'entire.json'), JSON.stringify({
        mode: 'record', changes: [{ repo: null, file: join(mine, 'words'), had: null, left: null }, { repo: shared(), file: join(dir, '.entire'), had: null, left: 'dir' }],
        repos: repos ? [{ dir, shared: shared(), name: AA, place, since: 1, ...(place === 'private' ? { remote } : {}) }] : [],
      }));
    }

    it('sets a repository up for real, says what it writes first, and shows the number of words only', async () => {
      vi.doUnmock('../src/entire-setup.js');
      const got = await setup('record', '1', '', '', WORD, '', 'yes');
      expect(got).toMatchObject({ code: 0, err: '' });
      expect(got.out).toContain(AA + ': .entire/settings.local.json, .entire/ in .git/info/exclude, the manual upload policy and Entire\'s Git hooks\n');
      expect(got.out).toContain('1 word of yours into');
      expect(got.out).toContain('record is on for 1 repositories');
      expect(got.out).not.toContain('Zebra');
      expect(existsSync(join(dir, '.entire', 'settings.local.json'))).toBe(true);
      expect(textOf(join(mine, '.config', 'entire', 'settings.json'))).toContain('murmur-1');
      expect(picks()).toMatchObject([{ name: AA, place: 'here' }]);
    });

    it('changes nothing where the place stays, and shows how many words there are', async () => {
      prepared('here');
      const got = await setup('record', '1', '', '', '', 'yes');
      expect(got.out).toContain(': 1 now.');
      expect(got.out).toContain(AA + ': stays as it is\n');
      expect(done).toEqual([]);
      expect(picks()).toMatchObject([{ place: 'here' }]);
    });

    it('takes the words out for none, and takes a repository back that is picked no more', async () => {
      prepared('here');
      sessionsIn(dir, other);
      // The number of bb in the list, which follows the order of the folders.
      const number = /(\d)\. bb \(/.exec((await setup('compare', 'none')).out)![1]!;
      const got = await setup('record', number, '', '', 'none', 'yes');
      expect(got.out).toContain('  ' + AA + ': murmur takes its setup back\n');
      expect(done).toEqual([['words', []], ['takeBack', shared()], ['setUp', 'bb', { place: 'here', whole: false }]]);
      expect(picks()).toMatchObject([{ name: 'bb' }]);
    });

    it('takes a repository back and sets it up anew for another place', async () => {
      prepared('here');
      const got = await setup('record', '1', 'private', remote, 'project', '', 'yes');
      expect(got.out).toContain(AA + ': murmur takes its setup back first, then writes .claude/settings.json, .entire/settings.json');
      expect(done).toEqual([['takeBack', shared()], ['setUp', AA, { place: 'private', whole: true, remote }]]);
      expect(picks()).toMatchObject([{ place: 'private', remote }]);
    });

    it('keeps place, repository and whole project for Enter', async () => {
      prepared('private', true);
      const got = await setup('record', '1', '', '', '', '', 'yes');
      expect(got.out).toContain('Enter: ' + remote);
      expect(got.out).toContain('Enter: project');
      expect(got.out).toContain('Something records here already');
      expect(got.out).toContain(AA + ': stays as it is');
      expect(done).toEqual([]);
    });

    it('leaves what is set up standing for compare', async () => {
      prepared('private');
      const got = await setup('compare', '1');
      expect(got.code).toBe(0);
      expect(got.out).not.toContain('Go on?');
      expect(done).toEqual([]);
      expect(picks()).toMatchObject([{ place: 'private', remote }]);
    });

    it('keeps or takes back what murmur set up although it is not picked any more', async () => {
      prepared('here', false, false);
      // Picked for compare again, it stays as it is, with nothing to say where its checkpoints go.
      await setup('compare', '1');
      expect(done).toEqual([]);
      expect(picks()).toMatchObject([{ name: AA, place: 'as-is' }]);
      writeFileSync(join(busHome, 'entire.json'), JSON.stringify({ ...file(), repos: [] }));
      sessionsIn(other);
      const got = await setup('compare', '1', 'yes');
      expect(got.out).toContain('  ' + shared() + ': murmur takes its setup back\n');
      expect(got.out).not.toContain('A checkpoint holds');
      expect(done).toEqual([['takeBack', shared()]]);
    });

    it('keeps the others when one repository fails, and does not pick that one', async () => {
      sessionsIn(dir, other);
      refuses = { bb: 'Git takes its hooks from elsewhere' };
      const got = await setup('record', 'all', '', '', '', '', '', 'yes');
      expect(got.code).toBe(1);
      expect(got.err).toBe('murmur entire setup: bb: Git takes its hooks from elsewhere\n');
      expect(picks()).toMatchObject([{ name: AA }]);
    });

    it('does not pick a repository whose earlier setup cannot be taken back', async () => {
      prepared('here');
      left = [{ file: 'the-hook', why: 'changed', lines: ['entire hooks git post-commit'] }];
      const got = await setup('record', '1', 'code', '', '', 'yes');
      expect(got.code).toBe(1);
      expect(got.err).toBe('not put back: the-hook: changed\n  entire hooks git post-commit\nmurmur entire setup: ' + AA + ': its earlier setup could not be taken back\n');
      expect(done).toEqual([['takeBack', shared()]]);
      expect(picks()).toEqual([]);
    });

    it('changes nothing in a repository another has set up', async () => {
      mkdirSync(join(dir, '.entire'));
      writeFileSync(join(dir, '.entire', 'settings.json'), '{}');
      const got = await setup('record', '1', '', 'yes');
      expect(got.out).toContain(AA + ': nothing is written there');
      expect(done).toEqual([]);
      expect(picks()).toMatchObject([{ place: 'as-is' }]);
    });

    it.each<[string, string[]]>([
      ['no place', ['record', '1']],
      ['a place that is none', ['record', '1', 'public']],
      ['no repository for private', ['record', '1', 'private']],
      ['a repository that is no address', ['record', '1', 'private', 'acme/hidden']],
      ['an empty answer for private', ['record', '1', 'private', '']],
      ['nothing about the project', ['record', '1', '']],
      ['another answer about the project', ['record', '1', '', 'both']],
      ['words that never end', ['record', '1', '', '', 'Zebra']],
      ['a word that is too short', ['record', '1', '', '', 'ab', '', 'yes']],
      ['no at the end', ['record', '1', '', '', '', 'no']],
      ['no end', ['record', '1', '', '', '']],
    ])('changes nothing for %s', async (_name, answers) => {
      const got = await setup(...answers);
      expect(got.out + got.err).toContain('nothing was changed');
      expect(existsSync(join(busHome, 'entire.json'))).toBe(false);
      expect(done.filter((d) => (d as string[])[0] !== 'words')).toEqual([]);
    });

    it('changes nothing when Entire does not take the words', async () => {
      vi.spyOn(fake, 'setWords').mockResolvedValueOnce({ reason: 'Entire does not take these words' });
      expect(await setup('record', '1', '', '', 'Zebra', '', 'yes')).toMatchObject({ code: 1, err: 'murmur entire setup: Entire does not take these words\nnothing was changed\n' });
      expect(existsSync(join(busHome, 'entire.json'))).toBe(false);
    });

    it('keeps a repository out of the pick while it changes, so no event writes into it', async () => {
      prepared('here');
      let during: unknown;
      vi.spyOn(fake, 'setUp').mockImplementationOnce(async () => {
        during = picks();
        return null;
      });
      await setup('record', '1', 'code', '', '', 'yes');
      expect(during).toEqual([]);
      expect(picks()).toMatchObject([{ place: 'code' }]);
    });

    it('says when the words there cannot be read', async () => {
      known = () => { throw new Error('damaged'); };
      expect((await setup('record', '1', '', '', '', 'no')).out).toContain('what is there cannot be read');
    });

    it('turns off before it takes anything back, and names what stays', async () => {
      prepared('here');
      left = [{ file: 'f', why: 'w' }];
      expect(await run(['off'])).toEqual({ code: 1, out: 'off. The picked repositories and the notes stay.\n', err: 'not put back: f: w\n' });
      expect(modeAtTakeBack).toBe('off');
      expect(done).toEqual([['takeBack', null]]);
      expect((await run([])).out).toContain('not put back: ' + join(dir, '.entire') + '\n');
    });

    it('shows what the uploads found, what was lost and which sessions are too long', async () => {
      const shared = join(dir, '.git');
      writeFileSync(join(busHome, 'entire.json'), JSON.stringify({ mode: 'record', repos: [{ dir, shared, name: AA, place: 'here', since: 1 }] }));
      writeFileSync(join(busHome, 'entire-state.json'), JSON.stringify({
        lost: { [shared]: { at: 0, event: 'stop', why: 'Entire ended with 1' } },
        sessions: { s9: { mb: 120, at: 0 } },
        uploads: { [shared]: { at: 0, waiting: 3, held: 1, kinds: ['a web token', 'one of your words'], uploaded: 2, changed: 0, failed: 0, why: 'the time was over' } },
      }));
      const got = (await run([])).out;
      expect(got).toContain(AA + ': last upload 1970-01-01T00:00:00.000Z, 3 waited, 2 uploaded, 0 changed, 0 failed, 1 held (a web token; one of your words): the time was over\n');
      expect(got).toContain(AA + ': the last event that did not reach Entire: stop, 1970-01-01T00:00:00.000Z: Entire ended with 1\n');
      expect(got).toContain('session s9 is over the size limit (120 MB): nothing more of it is passed on\n');
      writeFileSync(join(busHome, 'entire-state.json'), JSON.stringify({ uploads: { [shared]: { at: 0, waiting: 0, held: 0, kinds: [], uploaded: 0, changed: 0, failed: 0 } } }));
      expect((await run([])).out).toContain('0 failed, 0 held\n');
      expect(JSON.parse((await run(['--json'])).out)).toMatchObject({ notBack: [], state: { uploads: { [shared]: { waiting: 0 } } } });
    });

    const item = { repo: 'aa', checkpoint: '01ABC', kind: 'a key of OpenAI, Anthropic, Stripe or similar', start: 'sk-a', length: 30, hash: 'h1' };
    const withHeld = async (found: object[], answers: string): Promise<{ out: string; passed: unknown[] }> => {
      const pass = vi.fn();
      vi.doMock('../src/entire-upload.js', () => ({ held: async () => found, pass }));
      const got = await run(['held'], answers);
      vi.doUnmock('../src/entire-upload.js');
      expect(got.code).toBe(0);
      return { out: got.out, passed: pass.mock.calls.map((c) => c[1]) };
    };

    it('asks about each held value, and never about a word or what it could not look through', async () => {
      const got = await withHeld([
        item, { ...item, hash: 'h2', start: 'a\nb' }, { repo: 'aa', checkpoint: '01ABC', kind: 'one of your words', start: '', length: 0, hash: '' },
        { repo: 'aa', checkpoint: '', kind: 'not looked at: Entire was not found', start: '', length: 0, hash: '' },
      ], 'yes\nno\n');
      expect(got.passed).toEqual(['h1']);
      const key = 'aa, checkpoint 01ABC: a key of OpenAI, Anthropic, Stripe or similar; starts with ';
      expect(got.out).toBe(key + '"sk-a", 30 characters\npass it? yes / no\n' + key + '"a b", 30 characters\npass it? yes / no\n' +
        'aa, checkpoint 01ABC: one of your words\naa: not looked at: Entire was not found\n');
    });

    it('passes nothing when the input ends, and says when nothing is held', async () => {
      expect((await withHeld([item], '')).passed).toEqual([]);
      expect((await withHeld([], '')).out).toBe('nothing is held back\n');
    });
  });

  // The hook answers the same, whatever becomes of the note.
  describe('beside a hook', () => {
    const hook = async (event: string, client = 'claude'): Promise<{ code: number; out: string }> => {
      const cap = capture();
      const code = await withStdin(JSON.stringify({ session_id: 'h1', cwd: one }), () => runCli(['hook', event, '--client', client], cap.io));
      return { code, out: cap.out.join('') };
    };
    const on = JSON.stringify({ mode: 'compare', repos: [{ dir: one, shared: join(one, '.git'), name: 'one', place: 'as-is', since: 1 }] });
    const noteFile = (): string => join(busHome, 'entire-notes-' + new Date().toISOString().slice(0, 10) + '.jsonl');
    let plain = { code: 0, out: '' };
    beforeAll(async () => {
      process.env.MURMUR_HOME = busHome;
      process.env.MURMUR_HANDLE = 'noted';
      hostState.host = hostOf(9001, 'S1');
      await req(session, { type: 'register', handle: 'noted', clientKind: 'mcp' });
      await req(session, { type: 'groups', action: 'create', name: 'crew' });
      await req(session, { type: 'groups', action: 'add', name: 'crew', members: ['noted'] });
      plain = await hook('session-start');
    });
    beforeEach(() => {
      process.env.MURMUR_HANDLE = 'noted';
      hostState.host = hostOf(9001, 'S1');
      rmSync(noteFile(), { recursive: true, force: true });
      vi.doUnmock('../src/entire-record.js');
    });

    it.each([
      ['compare on', (): void => writeFileSync(join(busHome, 'entire.json'), on), true],
      ['a damaged entire.json', (): void => writeFileSync(join(busHome, 'entire.json'), '{'), false],
      ['a file that an update is replacing', (): void => { writeFileSync(join(busHome, 'entire.json'), on); vi.doMock('../src/entire-record.js', () => { throw new Error('gone'); }); }, false],
      ['notes that cannot be written', (): void => { writeFileSync(join(busHome, 'entire.json'), on); mkdirSync(noteFile()); }, false],
    ])('answers as without it with %s', async (_name, set, noted) => {
      expect(plain.out).toContain('@crew');
      set();
      expect(await hook('session-start')).toEqual(plain);
      expect(existsSync(noteFile()) && statSync(noteFile()).isFile()).toBe(noted);
    });

    it('notes also while the broker is down', async () => {
      const down = join(root, 'down');
      mkdirSync(down, { recursive: true });
      writeFileSync(join(down, 'entire.json'), on);
      process.env.MURMUR_HOME = down;
      expect(await hook('stop')).toEqual({ code: 0, out: '' });
      expect(readdirSync(down).filter((n) => n.startsWith('entire-notes-'))).toHaveLength(1);
    });

    it.each([['session-start', 'codex'], ['ask', 'claude']])('notes nothing for %s of %s', async (event, client) => {
      writeFileSync(join(busHome, 'entire.json'), on);
      await hook(event, client);
      expect(existsSync(noteFile())).toBe(false);
    });
  });
});

describe('files', () => {
  // Invented, put together from two parts: a scanner reads this repository.
  const KEY_TEXT = 'name\npass' + 'word = ' + 'abcd'.repeat(3) + '\n';
  let dir = '';
  const made = (name: string, content: string | Buffer): string => {
    writeFileSync(join(dir, name), content);
    return join(dir, name);
  };
  const run = async (argv: string[], answer?: string): Promise<{ code: number; out: string; err: string }> => {
    const cap = capture();
    // A session of its own, so the owner's send rate is left alone.
    if (argv[0] === 'send' || argv[0] === 'reply') argv = [...argv, '--as', 'filer'];
    const code = answer === undefined ? await runCli(argv, cap.io) : await withStdin(answer, () => {
      Object.defineProperty(process.stdin, 'isTTY', { value: true });
      return runCli(argv, cap.io);
    });
    return { code, out: cap.out.join(''), err: cap.err.join('') };
  };
  const sentId = (out: string): number => Number(/^message (\d+)/m.exec(out)![1]);
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'murmur-cli-files-'));
    await connectPeer('pia');
    await connectPeer('filer');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('sends and replies with files, and names where each is', async () => {
    const png = made('plan.png', Buffer.from('\x89PNG\r\n\x1a\ninvented', 'latin1'));
    const note = made('note.txt', 'a short note');
    const sent = await run(['send', 'pia', 'see', '--file', png, '--file', note]);
    expect([sent.code, sent.err]).toEqual([0, '']);
    const files = store.filesOf(sentId(sent.out));
    expect(files.map((f) => f.name)).toEqual(['plan.png', 'note.txt']);
    const back = await run(['reply', String(sentId(sent.out)), 'done', '--file', note]);
    expect(store.filesOf(sentId(back.out))).toHaveLength(1);
    const [first] = files;
    const path = join(home, 'files', first!.sha + '.png');
    expect((await run(['file', 'f' + String(first!.id)])).out).toBe(path + '\n');
    const thread = String(store.messageById(sentId(sent.out))!.threadId);
    expect((await run(['thread', thread, '--full'])).out).toContain('see\n[file f' + String(first!.id) + ' "plan.png", picture, 16 B: ' + path + ']\n');
    expect((await run(['file', '999'])).err).toBe('unknown file: 999\n');
    for (const argv of [['file'], ['file', 'x'], ['file', '1', '2']]) {
      expect((await run(argv)).err).toContain('usage: murmur file <id>');
    }
  });

  it('fetches on another machine, keeps the copy a week past the last fetch and checks it', async () => {
    const bytes = Buffer.alloc(600 * 1024, 0);
    const sent = await run(['send', 'pia', 'big', '--file', made('big.bin', bytes)]);
    const [file] = store.filesOf(sentId(sent.out));
    const fetched = join(home, 'fetched');
    const marker = join(home, 'remote');
    writeFileSync(marker, '');
    try {
      const path = join(fetched, file!.sha);
      const fetch = async (): Promise<string> => (await run(['file', String(file!.id)])).out;
      expect(await fetch()).toBe(path + '\n');
      expect([readFileSync(path).equals(bytes), statSync(fetched).mode & 0o777, statSync(path).mode & 0o777]).toEqual([true, 0o700, 0o600]);
      const stale = made('stale', 'x');
      const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
      const other = join(fetched, 'other');
      renameSync(stale, other);
      utimesSync(other, old, old);
      utimesSync(path, old, old);
      expect(await fetch()).toBe(path + '\n');
      expect([existsSync(other), statSync(path).mtimeMs > old.getTime() + 60_000]).toEqual([false, true]);
      writeFileSync(path, 'changed');
      expect(await fetch()).toBe(path + '\n');
      expect(readFileSync(path).equals(bytes)).toBe(true);
      const thread = String(store.messageById(sentId(sent.out))!.threadId);
      expect((await run(['thread', thread, '--full'])).out).toContain(': run murmur file f' + String(file!.id) + ']');
    } finally {
      rmSync(marker);
    }
  });

  it.each<[string, () => string[], string]>([
    ['six files', () => Array.from({ length: 6 }, () => made('a', 'a')), 'a message takes 1 to 5 files'],
    ['a folder', () => [dir], 'is not a file'],
    ['a file over 10 MB', () => [made('huge', Buffer.alloc(10 * 1024 * 1024 + 1))], 'a file is at most 10 MB'],
    ['an empty file', () => [made('empty', '')], 'an empty file is refused'],
    ['a key, without a terminal', () => [made('env', KEY_TEXT)], 'line 2 looks like a key, token or password. Not sent; the owner can send the file.'],
  ])('refuses %s', async (_, paths, said) => {
    const before = store.newestMessageId();
    const got = await run(['send', 'pia', 'no', ...paths().flatMap((p) => ['--file', p])]);
    expect([got.code, got.err.includes(said), got.err.includes('abcdabcd'), store.newestMessageId()]).toEqual([1, true, false, before]);
  });

  it.each<[string, () => string[]]>([
    ['file-put', () => ['send', 'pia', 'see', '--file', made('a', 'a')]],
    ['file-put', () => ['reply', '1', 'see', '--file', made('a', 'a')]],
    ['file-get', () => ['file', 'f1']],
  ])('says that the broker is older than files when it does not know %s', async (type, argv) => {
    vi.spyOn(MurmurClient.prototype, 'request').mockImplementation(async (msg) => {
      if (msg.type === type) throw new MurmurError('bad_request', 'unknown message type: ' + type);
      return {} as never;
    });
    expect((await run(argv())).err).toBe('This broker is older than files. Restart the broker.\n');
    vi.restoreAllMocks();
  });

  it('asks at a terminal before it sends what looks like a key', async () => {
    const path = made('env', KEY_TEXT);
    const no = await run(['send', 'pia', 'key', '--file', path], '\n');
    expect([no.code, no.err]).toEqual([1, 'Not sent.\n']);
    expect((await run(['reply', '1', 'key', '--file', path], '')).code).toBe(1);
    const yes = await run(['send', 'pia', 'key', '--file', path], 'y\n');
    expect(yes.code).toBe(0);
    expect(yes.out).toContain('line 2 looks like a key, token or password. Send it anyway? [y/N]\n');
    expect(yes.out).not.toContain('abcdabcd');
    expect(store.filesOf(sentId(yes.out))).toHaveLength(1);
  });
});
