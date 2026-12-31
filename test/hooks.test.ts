import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Broker } from '../src/broker.js';
import { MurmurClient } from '../src/client.js';
import { ensureHome, getPaths, readToken } from '../src/config.js';
import type { MurmurPaths } from '../src/config.js';
import { MurmurCore } from '../src/core.js';
import { askOf, HOOK_CLIENTS, runHook, startWork } from '../src/hooks.js';
import type { HookClient, HookOutcome } from '../src/hooks.js';
import { currentHost } from '../src/proc.js';
import type { HostInfo } from '../src/proc.js';
import { LineReader, MAX_BODY_CHARS, STOPPED_CHARS, bellText } from '../src/protocol.js';
import type { ClientMessage, HookEvent, RegisterResult, SendResult } from '../src/protocol.js';
import { Store } from '../src/store.js';
import { fromChild } from './fixtures/tools.js';

// runHook against a live broker. Every scenario passes an explicit env
// object so nothing here depends on, or leaks into, the real environment.

interface Stack {
  home: string;
  paths: MurmurPaths;
  token: string;
  store: Store;
  core: MurmurCore;
  broker: Broker;
}

interface HookOutput {
  hookSpecificOutput: { hookEventName: string; additionalContext: string };
}
interface StopOutput {
  decision: string;
  reason: string;
}

// Only currentHost is replaced: core and the broker still use the real process table helpers.
vi.mock('../src/proc.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/proc.js')>();
  return { ...actual, currentHost: vi.fn() };
});

const HOST: HostInfo = { hostPid: 4242, hostStart: 'Tue Oct 20 06:00:00 2026', ancestors: [4242] };
const stacks: Stack[] = [];
const homes: string[] = [];
const clients: MurmurClient[] = [];
const savedHome = process.env.MURMUR_HOME;

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'murmur-hooks-'));
  homes.push(home);
  return home;
}

async function buildStack(now?: () => number): Promise<Stack> {
  const home = freshHome();
  const paths = getPaths(home);
  ensureHome(paths);
  const store = Store.open(paths.dbPath);
  const core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} }, now);
  // No real codex or Claude socket is ever contacted: both transports refuse.
  const broker = await Broker.start({ paths, store, core, nativeSend: () => Promise.resolve({ ok: false, error: 'no' }), wake: () => Promise.resolve(false) });
  const stack: Stack = { home, paths, token: readToken(paths), store, core, broker };
  stacks.push(stack);
  return stack;
}

function req<T>(client: MurmurClient, msg: Record<string, unknown>): Promise<T> {
  return client.request<T>(msg as unknown as Omit<ClientMessage, 'v' | 'id'>);
}

async function connectPeer(stack: Stack, handle: string): Promise<MurmurClient> {
  const client = await MurmurClient.connect({ socketPath: stack.paths.socketPath, token: stack.token });
  clients.push(client);
  await req<RegisterResult>(client, { type: 'register', handle, clientKind: 'mcp' });
  return client;
}

function envFor(stack: Stack, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { MURMUR_HOME: stack.home, ...extra };
}

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  for (const stack of stacks.splice(0)) {
    await stack.broker.stop();
    stack.store.close();
  }
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
  if (savedHome === undefined) {
    delete process.env.MURMUR_HOME;
  } else {
    process.env.MURMUR_HOME = savedHome;
  }
});

const CLIENT_OPT = (client: HookClient): { client: HookClient; host: HostInfo } => ({ client, host: HOST });

// Queues one push message for handle from a connected peer.
async function queueFor(stack: Stack, to: string, body: string): Promise<SendResult> {
  const alice = await connectPeer(stack, 'alice-' + String(Math.random()).slice(2, 8));
  return req<SendResult>(alice, { type: 'send', threadId: null, to: [to], body });
}

describe('session events', () => {
  it.each<[HookEvent, boolean]>([['session-start', false], ['prompt', true]])('%s leaves an old fetched copy there: %s, also without a broker', async (event, there) => {
    const home = freshHome();
    mkdirSync(join(home, 'fetched'));
    const [old, fresh] = ['old', 'new'].map((n) => join(home, 'fetched', n)) as [string, string];
    for (const path of [old, fresh]) writeFileSync(path, 'x');
    utimesSync(old, new Date(1000), new Date(1000));
    await runHook(event, '{}', { MURMUR_HOME: home }, CLIENT_OPT('claude'));
    expect([existsSync(old), existsSync(fresh)]).toEqual([there, true]);
  });

  it('a fetched copy that cannot be swept does not stop a session start', async () => {
    const stack = await buildStack();
    mkdirSync(join(stack.home, 'fetched', 'a-folder'), { recursive: true });
    utimesSync(join(stack.home, 'fetched', 'a-folder'), new Date(1000), new Date(1000));
    await runHook('session-start', '{}', envFor(stack), CLIENT_OPT('claude'));
    expect(stack.store.sessionByHost(HOST.hostPid, HOST.hostStart)).toBeDefined();
  });

  it('session-start records a session row from the stdin fields and allocates a handle from client and cwd', async () => {
    const stack = await buildStack();
    const outcome = await runHook(
      'session-start',
      JSON.stringify({ session_id: 'sess-1', transcript_path: '/tmp/t.jsonl', cwd: '/work/My Proj' }),
      envFor(stack),
      CLIENT_OPT('codex'),
    );
    expect(outcome).toEqual({ exitCode: 0, stdout: '' });
    const row = stack.store.sessionByHost(HOST.hostPid, HOST.hostStart);
    expect(row).toMatchObject({
      client: 'codex',
      cliSessionId: 'sess-1',
      handle: 'codex-my-proj',
      transcriptPath: '/tmp/t.jsonl',
      cwd: '/work/My Proj',
      state: 'idle',
    });
  });

  it.each([['compact', 'busy'], ['startup', 'idle'], ['resume', 'idle'], ['clear', 'idle']])('session-start by %s leaves a working session %s', async (source, state) => {
    const stack = await buildStack();
    await runHook('prompt', '{"session_id":"s1"}', envFor(stack), CLIENT_OPT('claude'));
    const { stateAt } = stack.store.sessionByHost(HOST.hostPid, HOST.hostStart)!;
    await runHook('session-start', JSON.stringify({ session_id: 's1', source }), envFor(stack), CLIENT_OPT('claude'));
    const row = stack.store.sessionByHost(HOST.hostPid, HOST.hostStart)!;
    expect(row.state).toBe(state);
    if (state === 'busy') expect(row.stateAt).toBe(stateAt);
  });

  it('session-start names the groups the session is in, also with messages waiting', async () => {
    const stack = await buildStack();
    const start = async (): Promise<string> => (await runHook('session-start', '{}', envFor(stack, { MURMUR_HANDLE: 'bob' }), CLIENT_OPT('claude'))).stdout;
    expect(await start()).toBe('');
    for (const name of ['crew', 'macs']) stack.core.groups('create', name, ['bob']);
    const said = 'murmur: you are bob, in @crew, @macs. Write to a group by that name.';
    expect(JSON.parse(await start()).hookSpecificOutput.additionalContext).toBe(said);
    await queueFor(stack, 'bob', 'hello');
    expect(JSON.parse(await start()).hookSpecificOutput.additionalContext).toMatch(new RegExp('^' + said + '\n\nmurmur: 1 message'));
  });

  // bob in three groups with a full description and note each: about 2100 characters of start text.
  async function inThreeGroups(): Promise<{ stack: Stack; said: (event: HookEvent) => Promise<string> }> {
    const stack = await buildStack();
    const said = async (event: HookEvent): Promise<string> => {
      const { stdout } = await runHook(event, '{}', envFor(stack, { MURMUR_HANDLE: 'bob' }), CLIENT_OPT('claude'));
      return stdout === '' ? '' : JSON.parse(stdout).hookSpecificOutput.additionalContext as string;
    };
    await said('session-start');
    stack.store.upsertPeer('boss', null, null, true, 1);
    for (const name of ['crew', 'macs', 'news']) {
      stack.core.groups('create', name, ['bob']);
      stack.core.groups('about', name, undefined, { description: 'd'.repeat(160), note: 'n'.repeat(500) });
    }
    return { stack, said };
  }

  // Body and handoff together: under PULL_CHARS alone, over it less the start text.
  async function queueLong(stack: Stack): Promise<SendResult> {
    const sent = await queueFor(stack, 'bob', 'x'.repeat(4000));
    stack.store.setHandoff(sent.threadId, 'h'.repeat(3500));
    return sent;
  }

  it('stays under what Claude Code shows whole', async () => {
    const { stack, said } = await inThreeGroups();
    for (const size of [4000, 4000, 100]) await queueFor(stack, 'bob', 'x'.repeat(size));
    expect((await said('session-start')).length).toBeLessThanOrEqual(10_000);
  });

  it('keeps even a first message that does not fit after the start text for the next prompt', async () => {
    const { stack, said } = await inThreeGroups();
    const sent = await queueLong(stack);
    const state = (): string => stack.store.getDeliveries(sent.messageId)[0]!.state;
    const atStart = await said('session-start');
    expect([atStart.includes('message(s)'), state()]).toEqual([false, 'queued']);
    const atPrompt = await said('prompt');
    expect(atPrompt).toContain('[end of the handoff, the message follows]');
    expect([atPrompt.length < 10_000, state()]).toEqual([true, 'delivered']);
  });

  it('holds back only in the pull that follows the start, also on a connection that stays', async () => {
    const { stack } = await inThreeGroups();
    const bob = await connectPeer(stack, 'bob');
    await req(bob, { type: 'session', event: 'session-start', client: 'claude', cliSessionId: 'long', host: HOST, handle: 'bob' });
    await queueLong(stack);
    const pull = async (): Promise<number> => (await req<FetchPushResult>(bob, { type: 'fetch-push', handle: 'bob', limit: 5 })).messages.length;
    expect([await pull(), await pull()]).toEqual([0, 1]);
  });

  it('session-start says in which groups only the owner starts threads', async () => {
    const stack = await buildStack();
    stack.core.register({ handle: 'bob' });
    stack.store.upsertPeer('boss', null, null, true, 1);
    for (const name of ['crew', 'news']) stack.core.groups('create', name, ['bob']);
    stack.core.groups('starters', 'news', undefined, { starters: 'owner' });
    const { stdout } = await runHook('session-start', '{}', envFor(stack, { MURMUR_HANDLE: 'bob' }), CLIENT_OPT('claude'));
    expect(JSON.parse(stdout).hookSpecificOutput.additionalContext)
      .toBe('murmur: you are bob, in @crew, @news (only boss starts threads there). Write to a group by that name.');
  });

  it('sends the machine of the host: none for the broker machine, the id for another', async () => {
    const stack = await buildStack();
    await runHook('session-start', JSON.stringify({ session_id: 'here', cwd: '/work/here' }), envFor(stack), CLIENT_OPT('claude'));
    expect(stack.store.sessionByCliId('claude', 'here')?.hostMachine).toBeNull();
    await runHook('session-start', JSON.stringify({ session_id: 'there', cwd: '/work/there' }), envFor(stack), { host: { ...HOST, hostPid: HOST.hostPid + 1 }, machine: { machine: '00000000-0000-4000-8000-000000000009', machineName: 'mac', machineFingerprint: 'c'.repeat(32) } });
    expect(stack.store.sessionByCliId('claude', 'there')).toMatchObject({ hostMachine: '00000000-0000-4000-8000-000000000009', hostLabel: 'mac', hostFingerprint: 'c'.repeat(32) });
  });

  it('sends no machine and no uptime when it has no boot id, and is read as a client of the broker machine', async () => {
    const stack = await buildStack();
    await runHook('session-start', JSON.stringify({ session_id: 'bare', cwd: '/work/bare' }), envFor(stack), { host: HOST, machine: {} });
    expect(stack.store.sessionByCliId('claude', 'bare')).toMatchObject({ hostMachine: null, hostLabel: null });
  });

  it('sends the uptime of its machine so the broker can tell a reboot from a machine with the same host name', async () => {
    let clock = 5_000_000;
    const stack = await buildStack(() => clock);
    const remote = (pid: number, boot: string, uptime?: number | string) => ({
      host: { ...HOST, hostPid: pid },
      machine: { machine: boot, machineName: 'mac', machineFingerprint: 'd'.repeat(32) },
      ...(uptime !== undefined ? { uptime: uptime as number } : {}),
    });
    const start = (cli: string, opts: ReturnType<typeof remote>) =>
      runHook('session-start', JSON.stringify({ session_id: cli, cwd: '/work/' + cli }), envFor(stack), opts);
    await start('old', remote(5001, '00000000-0000-4000-8000-000000000001'));
    // The broker has been up for a while by the time the machine comes back.
    clock += 5 * 60 * 1000;
    // A bogus uptime reads as none: the old session is left to its lease.
    await start('bogus', remote(5002, '00000000-0000-4000-8000-000000000002', 'a day'));
    expect(stack.store.sessionByCliId('claude', 'old')?.state).not.toBe('ended');
    await start('fresh', remote(5003, '00000000-0000-4000-8000-000000000002', 0));
    expect(stack.store.sessionByCliId('claude', 'old')?.state).toBe('ended');
  });

  it('defaults the client to claude, and a bare session gets the plain client handle', async () => {
    const stack = await buildStack();
    await runHook('session-start', '{}', envFor(stack), { host: HOST });
    expect(stack.store.sessionByHost(HOST.hostPid, HOST.hostStart)?.handle).toBe('claude');
  });

  it('prompt marks the session busy, stop idle, and session-end ended with empty output', async () => {
    const stack = await buildStack();
    const stateOf = (): string | undefined => stack.store.sessionByHost(HOST.hostPid, HOST.hostStart)?.state;
    await runHook('prompt', '{}', envFor(stack, { MURMUR_HANDLE: 'busy-one' }), CLIENT_OPT('claude'));
    expect(stateOf()).toBe('busy');
    await runHook('stop', '{}', envFor(stack, { MURMUR_HANDLE: 'busy-one' }), CLIENT_OPT('claude'));
    expect(stateOf()).toBe('idle');
    const ended = await runHook('session-end', '{}', envFor(stack, { MURMUR_HANDLE: 'busy-one' }), CLIENT_OPT('claude'));
    expect(ended).toEqual({ exitCode: 0, stdout: '' });
    expect(stateOf()).toBe('ended');
  });

  it('MURMUR_HANDLE names the session; an empty one does not', async () => {
    const stack = await buildStack();
    await runHook('stop', '{}', envFor(stack, { MURMUR_HANDLE: 'explicit' }), CLIENT_OPT('claude'));
    expect(stack.store.sessionByHost(HOST.hostPid, HOST.hostStart)?.handle).toBe('explicit');
    const other: HostInfo = { hostPid: 4243, hostStart: HOST.hostStart, ancestors: [4243] };
    await runHook('stop', '{}', envFor(stack, { MURMUR_HANDLE: '' }), { client: 'claude', host: other });
    expect(stack.store.sessionByHost(4243, HOST.hostStart)?.handle).toBe('claude');
  });

  it('keeps transcriptPath for every client, and for zcode names its database instead', async () => {
    const stack = await buildStack();
    for (const [i, client] of HOOK_CLIENTS.entries()) {
      const host: HostInfo = { hostPid: 5000 + i, hostStart: HOST.hostStart, ancestors: [] };
      await runHook('session-start', '{"transcript_path":"/tmp/x.jsonl"}', envFor(stack, { MURMUR_HANDLE: 'h-' + client, HOME: '/home/alpha' }), { client, host });
      const zcode = 'zcode-db:' + join('/home/alpha', '.zcode', 'cli', 'db', 'db.sqlite');
      expect(stack.store.sessionByHost(host.hostPid, host.hostStart)?.transcriptPath).toBe(client === 'zcode' ? zcode : '/tmp/x.jsonl');
    }
  });

  it('tolerates malformed stdin against a live broker', async () => {
    const stack = await buildStack();
    for (const stdin of ['{"session_id": oops', '123', '', 'null', '{"session_id":""}']) {
      const outcome = await runHook('session-start', stdin, envFor(stack, { MURMUR_HANDLE: 'tolerant' }), CLIENT_OPT('claude'));
      expect(outcome).toEqual({ exitCode: 0, stdout: '' });
    }
    expect(stack.store.getPeer('tolerant')).not.toBeNull();
  });
});

describe('native registration', () => {
  const native = { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/cc-socks/4242.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'cc-secret' };

  it.each(['session-start', 'prompt'] as const)('registers the native transport of claude at %s with both vars', async (event) => {
    const stack = await buildStack();
    await runHook(event, '{}', envFor(stack, { MURMUR_HANDLE: 'nat', ...native }), CLIENT_OPT('claude'));
    expect(stack.store.getNativeTransport('nat')).toEqual({ owner: 'nat', socketPath: '/tmp/cc-socks/4242.sock', token: 'cc-secret' });
  });

  it('skips it for other events, other clients, and a missing or empty var', async () => {
    const stack = await buildStack();
    const cases: Array<[string, HookClient, 'stop' | 'session-start', Record<string, string>]> = [
      ['n-stop', 'claude', 'stop', native],
      ['n-codex', 'codex', 'session-start', native],
      ['n-nosock', 'claude', 'session-start', { CLAUDE_CODE_MESSAGING_TOKEN: 't' }],
      ['n-notoken', 'claude', 'session-start', { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/x.sock' }],
      ['n-emptysock', 'claude', 'session-start', { CLAUDE_CODE_MESSAGING_SOCKET: '', CLAUDE_CODE_MESSAGING_TOKEN: 't' }],
      ['n-emptytok', 'claude', 'session-start', { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/x.sock', CLAUDE_CODE_MESSAGING_TOKEN: '' }],
    ];
    for (const [i, [handle, client, event, vars]] of cases.entries()) {
      const host: HostInfo = { hostPid: 6000 + i, hostStart: HOST.hostStart, ancestors: [] };
      await runHook(event, '{}', envFor(stack, { MURMUR_HANDLE: handle, ...vars }), { client, host });
      expect(stack.store.getNativeTransport(handle)).toBeNull();
    }
  });
});

describe('output dialects', () => {
  const clientHost = (i: number): HostInfo => ({ hostPid: 7000 + i, hostStart: HOST.hostStart, ancestors: [] });

  it('hands queued messages back in each client dialect for each event', async () => {
    const stack = await buildStack();
    let n = 0;
    for (const client of HOOK_CLIENTS) {
      for (const event of ['stop', 'session-start', 'prompt'] as const) {
        n += 1;
        const handle = 'dl-' + String(n);
        const host = clientHost(n);
        // Create the session first (a stop leaves it idle and returns nothing).
        await runHook('stop', '{}', envFor(stack, { MURMUR_HANDLE: handle }), { client, host });
        const sent = await queueFor(stack, handle, 'body ' + String(n));
        const outcome = await runHook(event, '{}', envFor(stack, { MURMUR_HANDLE: handle }), { client, host });
        expect(outcome.exitCode).toBe(0);
        const parsed = JSON.parse(outcome.stdout) as Record<string, unknown>;
        const header = 'murmur: 1 message(s) for ' + handle + '\n\n[murmur m' + String(sent.messageId) + ' ';
        if (event === 'stop') {
          expect(parsed).toEqual({ decision: client === 'gemini' ? 'deny' : 'block', reason: expect.stringContaining(header) });
          expect((parsed as unknown as StopOutput).reason).toContain('body ' + String(n));
        } else {
          const name = event === 'session-start' ? 'SessionStart' : client === 'gemini' ? 'BeforeAgent' : 'UserPromptSubmit';
          const out = parsed as unknown as HookOutput;
          expect(out.hookSpecificOutput.hookEventName).toBe(name);
          expect(out.hookSpecificOutput.additionalContext).toContain(header);
          expect(out.hookSpecificOutput.additionalContext).toContain('body ' + String(n));
        }
        expect(stack.store.getDeliveries(sent.messageId)[0]?.state).toBe('delivered');
      }
    }
  });

  it('joins several messages and returns nothing once they are delivered', async () => {
    const stack = await buildStack();
    const env = envFor(stack, { MURMUR_HANDLE: 'agent-x' });
    await runHook('stop', '{}', env, CLIENT_OPT('claude'));
    const one = await queueFor(stack, 'agent-x', 'first body');
    const two = await queueFor(stack, 'agent-x', 'second body');
    const outcome = await runHook('prompt', '{}', env, CLIENT_OPT('claude'));
    const context = (JSON.parse(outcome.stdout) as HookOutput).hookSpecificOutput.additionalContext;
    expect(context.startsWith('murmur: 2 message(s) for agent-x')).toBe(true);
    expect(context).toContain('[murmur m' + String(one.messageId) + ' ');
    expect(context).toContain('[murmur m' + String(two.messageId) + ' ');
    expect(await runHook('prompt', '{}', env, CLIENT_OPT('claude'))).toEqual({ exitCode: 0, stdout: '' });
  });

  it('renders the truncated delivery body for long messages', async () => {
    const stack = await buildStack();
    const env = envFor(stack, { MURMUR_HANDLE: 'agent-long' });
    await runHook('stop', '{}', env, CLIENT_OPT('claude'));
    await queueFor(stack, 'agent-long', 'z'.repeat(MAX_BODY_CHARS + 10));
    const outcome = await runHook('prompt', '{}', env, CLIENT_OPT('claude'));
    const context = (JSON.parse(outcome.stdout) as HookOutput).hookSpecificOutput.additionalContext;
    expect(context).toContain('[truncated: full body stored, read it with murmur_thread messageId ');
    expect(context).not.toContain('z'.repeat(MAX_BODY_CHARS + 1));
  });

  it('returns empty output when the fetch finds nothing', async () => {
    const stack = await buildStack();
    const outcome = await runHook('session-start', '{}', envFor(stack, { MURMUR_HANDLE: 'quiet' }), CLIENT_OPT('claude'));
    expect(outcome).toEqual({ exitCode: 0, stdout: '' });
  });
});

describe('cards', () => {
  async function queueCard(stack: Stack, to: string, body: string): Promise<SendResult> {
    const sender = await connectPeer(stack, 'card-' + String(Math.random()).slice(2, 8));
    return req<SendResult>(sender, { type: 'send', threadId: null, to: [to], body, kind: 'fyi' });
  }

  it.each(['session-start', 'prompt'] as const)('%s appends queued cards after the pushes and marks them delivered', async (event) => {
    const stack = await buildStack();
    const env = envFor(stack, { MURMUR_HANDLE: 'agent-c' });
    await runHook('stop', '{}', env, CLIENT_OPT('claude'));
    const push = await queueFor(stack, 'agent-c', 'wake body');
    const card = await queueCard(stack, 'agent-c', 'deploy done\nlong detail');
    const outcome = await runHook(event, '{}', env, CLIENT_OPT('claude'));
    const context = (JSON.parse(outcome.stdout) as HookOutput).hookSpecificOutput.additionalContext;
    const cardLine = '[murmur m' + String(card.messageId) + ' t' + String(card.threadId) + ' FYI from ';
    expect(context.indexOf('wake body')).toBeGreaterThan(-1);
    expect(context.indexOf('murmur: 1 card(s) for agent-c\n' + cardLine)).toBeGreaterThan(context.indexOf('wake body'));
    expect(context).toContain('] deploy done  (full: murmur_thread ' + String(card.threadId) + ' messageId ' + String(card.messageId) + ')');
    expect(context).not.toContain('long detail');
    expect(stack.store.getDeliveries(push.messageId)[0]?.state).toBe('delivered');
    expect(stack.store.getDeliveries(card.messageId)[0]?.state).toBe('delivered');
  });

  it('prints cards alone when there is no push', async () => {
    const stack = await buildStack();
    const env = envFor(stack, { MURMUR_HANDLE: 'agent-d' });
    await runHook('stop', '{}', env, CLIENT_OPT('claude'));
    await queueCard(stack, 'agent-d', 'only a card');
    const context = (JSON.parse((await runHook('prompt', '{}', env, CLIENT_OPT('claude'))).stdout) as HookOutput).hookSpecificOutput.additionalContext;
    expect(context.startsWith('murmur: 1 card(s) for agent-d\n[murmur m')).toBe(true);
  });

  it.each(['session-start', 'prompt'] as const)('%s appends the line on replies to others, which stop leaves', async (event) => {
    const stack = await buildStack();
    const env = envFor(stack, { MURMUR_HANDLE: 'agent-f' });
    await runHook('stop', '{}', env, CLIENT_OPT('claude'));
    const alice = await connectPeer(stack, 'alice');
    const bob = await connectPeer(stack, 'bob');
    const asked = await req<SendResult>(alice, { type: 'send', threadId: null, to: ['bob', 'agent-f'], body: 'who can?' });
    await runHook('prompt', '{}', env, CLIENT_OPT('claude'));
    await req(bob, { type: 'reply', messageId: asked.messageId, body: 'I can' });
    expect(await runHook('stop', '{}', env, CLIENT_OPT('claude'))).toEqual({ exitCode: 0, stdout: '' });
    const context = (JSON.parse((await runHook(event, '{}', env, CLIENT_OPT('claude'))).stdout) as HookOutput).hookSpecificOutput.additionalContext;
    expect(context).toContain('murmur: replies to others in your threads\nt' + String(asked.threadId) + ', 1 new, m');
  });

  it('stop hands over no cards, because a stop-hook block forces a new turn', async () => {
    const stack = await buildStack();
    const env = envFor(stack, { MURMUR_HANDLE: 'agent-e' });
    await runHook('stop', '{}', env, CLIENT_OPT('claude'));
    const card = await queueCard(stack, 'agent-e', 'later');
    expect(await runHook('stop', '{}', env, CLIENT_OPT('claude'))).toEqual({ exitCode: 0, stdout: '' });
    expect(stack.store.getDeliveries(card.messageId)[0]?.state).toBe('queued');
  });
});

describe('host resolution', () => {
  it('exits silently without creating anything when the host is null', async () => {
    const stack = await buildStack();
    const outcome = await runHook('session-start', '{}', envFor(stack, { MURMUR_HANDLE: 'nohost' }), { client: 'claude', host: null });
    expect(outcome).toEqual({ exitCode: 0, stdout: '' });
    expect(stack.store.getPeer('nohost')).toBeNull();
  });

  it('uses currentHost when no host is passed, with and without opts', async () => {
    const stack = await buildStack();
    const mocked = vi.mocked(currentHost);
    mocked.mockReturnValue(HOST);
    await runHook('stop', '{}', envFor(stack, { MURMUR_HANDLE: 'via-current' }));
    expect(stack.store.sessionByHost(HOST.hostPid, HOST.hostStart)?.handle).toBe('via-current');
    mocked.mockReturnValue(null);
    const silent = await runHook('stop', '{}', envFor(stack, { MURMUR_HANDLE: 'via-null' }), { client: 'codex' });
    expect(silent).toEqual({ exitCode: 0, stdout: '' });
    expect(stack.store.getPeer('via-null')).toBeNull();
    expect(mocked).toHaveBeenCalledTimes(2);
    mocked.mockReset();
  });
});

describe('home resolution', () => {
  it('falls back to the process MURMUR_HOME when the env object has none', async () => {
    const stack = await buildStack();
    process.env.MURMUR_HOME = stack.home;
    const outcome = await runHook('stop', '{}', { MURMUR_HANDLE: 'via-process-env' }, CLIENT_OPT('claude'));
    expect(outcome).toEqual({ exitCode: 0, stdout: '' });
    expect(stack.store.getPeer('via-process-env')).not.toBeNull();
  });
});

// A stand-in broker that answers auth, then lets the script decide.
async function fakeBroker(
  dir: string,
  answer: (msg: { type?: string; id?: number }, reply: (result: unknown) => void) => void,
): Promise<() => Promise<void>> {
  const server = createServer((socket: Socket) => {
    const reader = new LineReader();
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    socket.on('data', (chunk: string) => {
      for (const line of reader.feed(chunk)) {
        const msg = JSON.parse(line) as { type?: string; id?: number };
        const reply = (result: unknown): void => {
          socket.write(JSON.stringify({ v: 2, id: msg.id, ok: true, result }) + '\n');
        };
        if (msg.type === 'auth') {
          reply(null);
        } else {
          answer(msg, reply);
        }
      }
    });
  });
  await new Promise<void>((resolveListen) => {
    server.listen(join(dir, 'bus.sock'), () => resolveListen());
  });
  return () =>
    new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
}

describe('failure tolerance', () => {
  it('returns exit 0 with empty stdout when the broker is down', async () => {
    const home = freshHome();
    ensureHome(getPaths(home));
    for (const event of ['session-start', 'prompt', 'stop', 'session-end'] as const) {
      const outcome = await runHook(event, '{"session_id":"abc"}', { MURMUR_HOME: home, MURMUR_HANDLE: 'nobody' }, CLIENT_OPT('claude'));
      expect(outcome).toEqual({ exitCode: 0, stdout: '' });
    }
  });

  it('returns exit 0 with empty stdout when the token cannot be read', async () => {
    const home = freshHome();
    mkdirSync(home, { recursive: true });
    const outcome = await runHook('prompt', '{}', { MURMUR_HOME: home }, CLIENT_OPT('claude'));
    expect(outcome).toEqual({ exitCode: 0, stdout: '' });
  });

  it('treats a fetch-push result without texts as empty', async () => {
    const dir = freshHome();
    ensureHome(getPaths(dir));
    const close = await fakeBroker(dir, (msg, reply) => reply(msg.type === 'session' ? { handle: 'fake' } : {}));
    try {
      const outcome = await runHook('prompt', '{}', { MURMUR_HOME: dir }, CLIENT_OPT('claude'));
      expect(outcome).toEqual({ exitCode: 0, stdout: '' });
    } finally {
      await close();
    }
  });

  it('gives up on the watchdog when the broker authenticates but stops replying', async () => {
    // The hook must unblock itself after its deadline (HOOK_DEADLINE_MS, 10s
    // in production; shortened here) with exit 0 and empty stdout instead of
    // hanging forever.
    const dir = freshHome();
    ensureHome(getPaths(dir));
    const close = await fakeBroker(dir, () => {});
    try {
      const started = Date.now();
      const outcome = await runHook('prompt', '{}', { MURMUR_HOME: dir }, { ...CLIENT_OPT('claude'), deadlineMs: 100 });
      expect(Date.now() - started).toBeGreaterThanOrEqual(90);
      expect(outcome).toEqual({ exitCode: 0, stdout: '' });
    } finally {
      await close();
    }
  });
});

describe('the commits to look for after a turn', () => {
  const ask = { since: 5, hashes: ['abc1234'] };
  const stop = async (session: object, event: HookEvent = 'stop', stdin = '{"session_id":"s1","cwd":"/srv/api"}', texts: string[] = []): Promise<HookOutcome> => {
    const dir = freshHome();
    ensureHome(getPaths(dir));
    const close = await fakeBroker(dir, (msg, reply) => reply(msg.type === 'session' ? { handle: 'fake', ...session } : { texts }));
    try {
      return await runHook(event, stdin, { MURMUR_HOME: dir }, CLIENT_OPT('claude'));
    } finally {
      await close();
    }
  };

  it.each([['nothing to say', [] as string[]], ['a message to hand over', ['hello']]])('are handed back beside the same output, with %s', async (_, texts) => {
    const plain = await stop({}, 'stop', undefined, texts);
    const asked = await stop({ work: ask }, 'stop', undefined, texts);
    expect(plain).not.toHaveProperty('work');
    expect(asked).toEqual({ ...plain, work: { client: 'claude', cwd: '/srv/api', cliSessionId: 's1', ask } });
  });

  it.each([['the folder', '{"session_id":"s1"}'], ['the session id', '{"cwd":"/srv/api"}']])('are left out without %s', async (_, stdin) => {
    expect(await stop({ work: ask }, 'stop', stdin)).not.toHaveProperty('work');
  });

  it('are found by a process of their own, which gets them as one argument', async () => {
    const dir = freshHome();
    mkdirSync(dir, { recursive: true });
    const seen = join(dir, 'seen');
    const cli = join(dir, 'cli.cjs');
    writeFileSync(cli, 'require("fs").writeFileSync(' + JSON.stringify(seen + '.part') + ', JSON.stringify(process.argv.slice(2))); require("fs").renameSync(' + JSON.stringify(seen + '.part') + ', ' + JSON.stringify(seen) + ');');
    const work = { client: 'claude' as const, cwd: '/srv/api', cliSessionId: 's1', ask };
    startWork(cli, work);
    await fromChild(() => expect(existsSync(seen)).toBe(true));
    expect(JSON.parse(readFileSync(seen, 'utf8'))).toEqual(['work', JSON.stringify(work)]);
  });

  it.each([['refuses the arguments', 'a\0b', process.execPath], ['cannot be started', 'cli.js', '/nonexistent/node']])('stay with the hook when the system %s', async (_, cli, node) => {
    const real = process.execPath;
    process.execPath = node;
    try {
      expect(() => startWork(cli, { client: 'claude', cwd: '/', cliSessionId: 's', ask })).not.toThrow();
      // The failure to spawn arrives a tick later, and nobody may be left to throw it.
      await new Promise((done) => setImmediate(done));
    } finally {
      process.execPath = real;
    }
  });
});

describe('claude session titles', () => {
  // The shape Claude writes on /rename; agent-name entries are a different type.
  const entry = (customTitle: unknown): string => JSON.stringify({ type: 'custom-title', customTitle, sessionId: 's' }) + '\n';

  async function startWith(client: HookClient, transcript: string | null, stack?: Stack): Promise<string> {
    const st = stack ?? (await buildStack());
    const dir = freshHome();
    const path = join(dir, 'transcript.jsonl');
    if (transcript !== null) {
      writeFileSync(path, transcript);
    }
    await runHook('session-start', JSON.stringify({ session_id: 's', transcript_path: path, cwd: '/work/proj' }), envFor(st), CLIENT_OPT(client));
    return st.store.sessionByHost(HOST.hostPid, HOST.hostStart)?.handle as string;
  }

  it('takes the last customTitle from the transcript', async () => {
    const lines =
      entry('Old') +
      '{"type":"user","note":"custom-title but another entry"}\n' +
      '{"type":"agent-name","agentName":"clear-conversation","custom-title":1}\n' +
      '{"type":"custom-title" broken\n' +
      entry('Ledger - Claude 3') +
      entry(7);
    expect(await startWith('claude', lines)).toBe('ledger-claude-3');
  });

  it('reads only the tail of a large transcript, skipping the line it cuts', async () => {
    const filler = 'x'.repeat(1000) + '\n';
    const big = entry('Too Early') + filler.repeat(300) + entry('Tail Name');
    expect(await startWith('claude', big)).toBe('tail-name');
    const cut = 'y'.repeat(300_000) + entry('cut line').slice(5) + entry('Kept');
    expect(await startWith('claude', cut, await buildStack())).toBe('kept');
  });

  it('means no title for a missing file, no entry, or a client other than claude', async () => {
    expect(await startWith('claude', null)).toBe('claude-proj');
    expect(await startWith('claude', '{"type":"user"}\n', await buildStack())).toBe('claude-proj');
    expect(await startWith('codex', entry('Nope'), await buildStack())).toBe('codex-proj');
  });
});

describe('what a reply asks', () => {
  const reply = (headline: string, text: string): string => headline + '\n\n' + text;

  it.each([
    ['only a question', 'Should I merge it?', 'Should I merge it?'],
    ['bold, only a question', '**Should I merge it?**', 'Should I merge it?'],
    ['the last asking sentence', 'Done. Is it fine? Which one next? I wait.', reply('Which one next?', 'Done. Is it fine? Which one next? I wait.')],
    ['closers after the mark', 'Tests pass.\n\n(Shall I push "all of it?")', reply('(Shall I push "all of it?")', 'Tests pass.\n\n(Shall I push "all of it?")')],
    ['a list item', 'Two ways:\n1. Keep it\n2. Or drop it?!', reply('Or drop it?!', 'Two ways:\n1. Keep it\n2. Or drop it?!')],
    ['a question before a code block', 'Run this?\n\n```sh\nls\n```', reply('Run this?', 'Run this?\n\n```sh\nls\n```')],
    ['code in the question', 'Keep `a ? b : c`?', 'Keep `a ? b : c`?'],
    ['a link that ends the question', 'Did you see https://example.test/a?b=1?', 'Did you see https://example.test/a?b=1?'],
    ['a question before a status line', 'Done.\n\nShall I go on?\n\nClosed: 3 of 9', reply('Shall I go on?', 'Done.\n\nShall I go on?\n\nClosed: 3 of 9')],
    ['a list item\'s own paragraph', '- Keep it\n\n    Or drop it?', reply('Or drop it?', '- Keep it\n\n    Or drop it?')],
    ['a NEEDS line', '> **NEEDS Sam**: a key.\n\nThe rest is done.', reply('NEEDS Sam: a key.', '> **NEEDS Sam**: a key.\n\nThe rest is done.')],
  ])('takes %s', (_name, text, ask) => {
    expect(askOf(text)).toBe(ask);
  });

  it.each([
    ['nothing', ''],
    ['a statement', 'All done.'],
    ['a question answered at once', 'Why did it fail? A stale cache.\n\nFixed now.'],
    ['a paragraph further up', 'Shall I go on?\n\nI did.\n\nFixed now.'],
    ['inline code', 'The pattern is `colou?r`.'],
    ['a link', 'See https://example.test/find?q=1 for it.'],
    ['a fenced block', 'Done.\n\n```\nok?\nNEEDS Sam\n```'],
    ['an open fence', 'Done.\n\n~~~\nok?'],
    ['an indented block', 'Done.\n\n    ok?\n    NEEDS Sam'],
    ['a reply that is only an indented block', '    ok?'],
    ['an indented block after a fenced one', '```\nx\n```\n    ok?'],
    ['an indented block after a list that a fence ended', '- a\n\n```\nx\n```\nAll done.\n\n    ok?'],
    ['needs in lower case', 'NEEDS more work.'],
  ])('finds no question in %s', (_name, text) => {
    expect(askOf(text)).toBeNull();
  });

  const long = 100_000;
  const fill = (piece: string): string => piece.repeat(Math.ceil(long / piece.length)).slice(0, long);
  const growing = Array.from({ length: 450 }, (_, i) => '`'.repeat(i + 1)).join('a').slice(0, long);

  it.each([
    ['dots', fill('.')],
    ['underscores', fill('_')],
    ['stars', fill('*')],
    ['backticks', fill('`')],
    ['growing runs of backticks', growing],
    ['blanks', 'a' + fill(' ') + 'b'],
    ['tabs', 'a' + fill('\t') + 'b'],
    ['a. repeated', fill('a.')],
    ['> repeated', fill('> ')],
    ['unclosed fences', fill('```\n~~~\n')],
    ['lines of underscores', fill('_'.repeat(2000) + '\n')],
    ['a dot leader before a question', 'Total ' + fill('.') + ' 4\n\nShall I go on?'],
  ])('reads %s quickly', (_name, text) => {
    // Time of the processor: a busy machine makes everything take longer.
    const before = process.cpuUsage();
    askOf(text);
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1000).toBeLessThan(1000);
  });

  it.each([
    ['a long question keeps its end', 'so '.repeat(100) + 'shall I?', /^\.\.\.(so ){25,30}shall I\?$/],
    ['a long NEEDS line keeps its start', 'NEEDS Sam ' + 'and '.repeat(100), /^NEEDS Sam (and ){18,22}and\.\.\.$/],
  ])('%s, and the reply follows', (_name, text, headline) => {
    const [first, ...rest] = (askOf(text) as string).split('\n\n');
    expect(first).toMatch(headline);
    expect(first!.length).toBeLessThanOrEqual(100);
    expect(rest.join('\n\n')).toBe(text.trimEnd());
  });

  it('keeps the headline to one short line and cuts the reply from its start', () => {
    const ask = askOf('\u{1F600}'.repeat(3000) + '\n\nShall I ' + '\u{1F600}'.repeat(150) + ' stop?') as string;
    const headline = ask.slice(0, ask.indexOf('\n\n'));
    const rest = ask.slice(headline.length + 2);
    expect(headline.length).toBeLessThanOrEqual(100);
    expect(headline.startsWith('...')).toBe(true);
    expect(headline.endsWith('stop?')).toBe(true);
    expect(rest.startsWith('...')).toBe(true);
    expect(rest.endsWith('stop?')).toBe(true);
    expect(ask.length).toBeLessThanOrEqual(MAX_BODY_CHARS);
    expect(Buffer.from(ask).toString()).toBe(ask);
  });
});

describe('the open question', () => {
  const window = 'Answer it in the session: its question window is open.';

  // A broker that only notes what a hook reports.
  async function sent(event: HookEvent, payload: unknown, client: HookClient = 'claude'): Promise<unknown> {
    const dir = freshHome();
    writeFileSync(getPaths(dir).tokenPath, 'token');
    const seen: Record<string, unknown>[] = [];
    const close = await fakeBroker(dir, (msg, answer) => {
      seen.push(msg as Record<string, unknown>);
      answer({ handle: 'fake' });
    });
    try {
      expect(await runHook(event, JSON.stringify(payload), { MURMUR_HOME: dir }, CLIENT_OPT(client))).toEqual({ exitCode: 0, stdout: '' });
    } finally {
      await close();
    }
    if (event === 'ask' || event === 'answered' || event === 'stop-failure') {
      expect(seen.map((m) => m.type)).toEqual((payload as { agent_id?: string }).agent_id === undefined ? ['session'] : []);
    }
    if (seen.length === 0) return undefined;
    const { ask, typed, start, stopped } = seen[0]!;
    return JSON.parse(JSON.stringify({ ask, typed, start, stopped }));
  }

  it.each<[HookEvent, string, unknown, Record<string, unknown>]>([
    ['stop', 'a question', { last_assistant_message: 'Go?' }, { ask: 'Go?' }],
    ['stop', 'no question', { last_assistant_message: 'Done.', stop_hook_active: true }, { ask: null }],
    ['stop', 'an empty reply', { last_assistant_message: '' }, { ask: null }],
    ['stop', 'no reply field', { stop_hook_active: false }, {}],
    ['prompt', 'typed text', { prompt: '  go on' }, { typed: true }],
    ['prompt', 'a murmur message', { prompt: ' [murmur m1 t1] hi' }, { start: 1 }],
    ['prompt', 'a delivery', { prompt: ' [murmur m7 t2 from ann] hi [murmur m9 t2 from ben]' }, { start: 7 }],
    ['prompt', 'a delivery after a reminder', { prompt: '<system-reminder>a</system-reminder>[murmur m7 t2 from ann] hi' }, { start: 7 }],
    ['prompt', 'a delivery in another session message', { prompt: 'Another Claude session sent a message: <cross-session-message>[murmur m8 t2 from ann] hi' }, { start: 8 }],
    ['prompt', 'a tag with no real id', { prompt: '[murmur m' + '9'.repeat(400) + ' t2 from ann] hi' }, {}],
    ['prompt', 'a typed quote of a delivery', { prompt: 'what is [murmur m7 t2 from ann]?' }, { typed: true }],
    ['prompt', 'a task notification that quotes one', { prompt: '<system-reminder>a</system-reminder><task-notification>[murmur m7 t2' }, { start: 'kept' }],
    ['prompt', 'a wrapped bell', { prompt: 'Another Claude session sent a message: ' + bellText(6) }, { start: 6 }],
    ['prompt', 'a task notification', { prompt: '<task-notification>x' }, { start: 'kept' }],
    ['prompt', 'the bell of a dashboard message', { prompt: bellText(5) }, { start: 5 }],
    ['prompt', 'another session', { prompt: 'Another Claude session sent a message: x' }, {}],
    ['prompt', 'no prompt', {}, {}],
    ['prompt', 'a user source', { prompt: 'go', source: 'user' }, { typed: true }],
    ['prompt', 'a system source', { prompt: 'go', source: 'system' }, {}],
    ['prompt', 'a wakeup source', { prompt: 'go', source: 'loop_wakeup' }, {}],
    ['prompt', 'text after reminders', { prompt: ' <system-reminder>a</system-reminder>\n<system-reminder>b</system-reminder> go' }, { typed: true }],
    ['prompt', 'reminders alone', { prompt: '<system-reminder>a</system-reminder>\n' }, {}],
    ['prompt', 'a murmur message after a reminder', { prompt: '<system-reminder>a</system-reminder>[murmur m1 t1] hi' }, { start: 1 }],
    ['prompt', 'an unclosed reminder', { prompt: '<system-reminder>a' }, {}],
    ['prompt', 'a scheduled task', { prompt: '<scheduled-task name="x">' }, {}],
    ['prompt', 'a monitor event', { prompt: '<ci-monitor-event>' }, {}],
    ['prompt', 'a side session event', { prompt: '<side-sessions-event>' }, {}],
    ['prompt', 'the end of a usage limit', { prompt: 'Your claude.ai usage limit has reset. Continue the task.' }, {}],
    ['answered', 'the closed window', {}, {}],
    ['stop-failure', 'the words of the limit, not as a question', { error: 'rate_limit', last_assistant_message: "You've hit your limit.\nBuy more?" }, { stopped: "You've hit your limit. Buy more?" }],
    ['stop-failure', 'the kind of error when there are no words', { error: 'server_error', last_assistant_message: '' }, { stopped: 'server_error' }],
    ['stop-failure', 'the kind of error when the words are blank', { error: 'server_error', last_assistant_message: ' \n' }, { stopped: 'server_error' }],
    ['stop-failure', 'every word of an error that starts with its number', { last_assistant_message: '429. Too many requests' }, { stopped: '429. Too many requests' }],
    ['stop-failure', 'the start of a long error', { last_assistant_message: 'API Error: ' + 'x'.repeat(500) }, { stopped: 'API Error: ' + 'x'.repeat(STOPPED_CHARS - 11) }],
    ['stop-failure', 'an error that says nothing', {}, { stopped: 'unknown' }],
    ['ask', 'no questions', {}, {}],
    ['ask', 'unreadable questions', { tool_input: { questions: [null, { question: 3 }] } }, {}],
    ['ask', 'two questions', {
      tool_input: { questions: [{ question: 'Which colour?', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue' }, {}] }, { question: 'Now?' }] },
    }, { ask: 'Which colour?\n\nWhich colour?\n- Red: warm\n- Blue\n\nNow?\n\n' + window }],
  ])('%s reports %s', async (event, _name, payload, fields) => {
    expect(await sent(event, payload)).toEqual(fields);
  });

  it('says nothing when the error stopped only a helper of the session', async () => {
    expect(await sent('stop-failure', { agent_id: 'a4e5', error: 'rate_limit', last_assistant_message: 'Limit' })).toBeUndefined();
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>, HookClient?]>([
    ['a timer set by CronCreate', { name: 'CronCreate', input: { cron: '7 9 * * *', prompt: 'Do the "round"' } }, {}],
    ['a timer set by ScheduleWakeup', { name: 'ScheduleWakeup', input: { prompt: 'Do the "round"' } }, {}],
    ['a timer that fired before', { type: 'user', message: { role: 'user', content: 'Do the "round"' }, wakeupSource: 'schedule_wakeup' }, {}],
    ['words given to another tool', { name: 'Agent', input: { prompt: 'Do the "round"' } }, { typed: true }],
    ['words typed before', { type: 'user', message: { role: 'user', content: 'Do the "round"' } }, { typed: true }],
    ['a part of a timer prompt', { name: 'CronCreate', input: { prompt: 'Do the "round" now' } }, { typed: true }],
    ['words elsewhere in the call of a timer', { name: 'CronCreate', input: { prompt: 'Go' }, note: 'Do the "round"' }, { typed: true }],
    ['words elsewhere beside a firing', { message: { content: 'Go' }, wakeupSource: 'schedule_wakeup', note: 'Do the "round"' }, { typed: true }],
    ['the same in another CLI', { name: 'CronCreate', input: { prompt: 'Do the "round"' } }, { typed: true }, 'codex'],
  ])('a prompt reports %s', async (_name, entry, fields, client) => {
    const transcript = join(freshHome(), 't.jsonl');
    writeFileSync(transcript, '{"type":"mode"}\n' + JSON.stringify(entry) + '\n');
    const prompt = '<system-reminder>a</system-reminder>\nDo the "round"';
    expect(await sent('prompt', { prompt, transcript_path: transcript }, client)).toEqual(fields);
  });
});
