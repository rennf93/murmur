import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { INSTRUCTIONS } from '../src/mcp.js';

type Frame = Record<string, unknown>;
type Outcome = { text: string; isError: boolean };
interface Host {
  run(tool: string, args: Frame): Promise<Outcome>;
  instructions(): Promise<string[]>;
  close(): Promise<unknown>;
}

const requests: Frame[] = [];
const sockets = new Set<Socket>();
let oldBroker = false;
let announced: () => void = () => {};
let server: Server;
let home: string;

function answer(f: Frame): unknown {
  if (f.type === 'session') return { handle: 'alpha' };
  if (f.type === 'reply') return { messageId: 3, threadId: 1, seq: 2, ...(oldBroker ? {} : { recipients: ['beta'] }) };
  return {};
}

async function hummin(): Promise<Host> {
  const { default: load } = await import('../adapters/hummin/murmur.js');
  const tools = new Map<string, any>();
  const events = new Map<string, (...args: unknown[]) => unknown>();
  load({
    on: (name: string, fn: (...args: unknown[]) => unknown) => events.set(name, fn),
    registerTool: (t: { name: string }) => tools.set(t.name, t),
    registerCommand: () => {},
    sendUserMessage: () => {},
  } as never);
  const joined = new Promise<void>((resolve) => {
    events.get('session_start')!({}, { cwd: home, ui: { notify: () => resolve() }, sessionManager: { getSessionId: () => 'h1', getSessionFile: () => undefined } });
  });
  await joined;
  return {
    async run(name, args) {
      const r = await tools.get(name).execute('call', args);
      return { text: r.content[0].text, isError: r.isError === true };
    },
    instructions: async () => [...tools.values()].flatMap((t) => t.promptGuidelines ?? []),
    async close() {
      events.get('session_shutdown')!();
    },
  };
}

async function opencode(): Promise<Host> {
  const { default: load } = await import('../adapters/opencode/murmur.js');
  const hooks: any = await load({ client: {}, directory: home } as never);
  const ctx = { sessionID: 'o1', directory: home };
  return {
    async run(name, args) {
      const text: string = await hooks.tool[name].execute(args, ctx);
      const error = (JSON.parse(text) as { error?: string }).error;
      return { text: error ?? text, isError: error !== undefined };
    },
    async instructions() {
      const output = { system: [] as string[] };
      await hooks['experimental.chat.system.transform']?.({}, output);
      return output.system;
    },
    close: () => hooks.event({ event: { type: 'session.deleted', properties: { info: { id: 'o1' } } } }),
  };
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'mm-'));
  writeFileSync(join(home, 'token'), 't');
  vi.stubEnv('MURMUR_HOME', home);
  server = createServer((s) => {
    sockets.add(s);
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n');
      buf = lines.pop()!;
      for (const line of lines) {
        const f = JSON.parse(line) as Frame;
        requests.push(f);
        s.write(JSON.stringify({ id: f.id, ok: true, result: answer(f) }) + '\n');
        if (f.type === 'session') announced();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(join(home, 'bus.sock'), resolve));
});

afterAll(async () => {
  for (const s of sockets) s.destroy();
  await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe.each([
  ['hummin', hummin],
  ['opencode', opencode],
])('%s adapter', (_name, start) => {
  let host: Host;

  beforeAll(async () => {
    host = await start();
  });

  // Waits for the broker to see session-end, so nothing is in flight when the server goes away.
  afterAll(async () => {
    const ended = new Promise<void>((resolve) => (announced = resolve));
    await host.close();
    await ended;
  });

  beforeEach(() => {
    oldBroker = false;
  });

  const last = async (tool: string, args: Frame): Promise<Frame> => {
    await host.run(tool, args);
    return requests.at(-1)!;
  };

  it.each([
    ['reply with to sends it', 'murmur_reply', { messageId: 1, body: 'ok', to: ['guide'] }, { type: 'reply', to: ['guide'] }],
    ['status asks for live peers', 'murmur_status', {}, { type: 'status', live: true }],
    ['thread with only messageId opens that message', 'murmur_thread', { messageId: 7 }, { type: 'thread', threadId: null, messageId: 7 }],
    ['thread with neither lists threads', 'murmur_thread', {}, { type: 'threads' }],
  ])('%s', async (_case, tool, args, sent) => {
    expect(await last(tool, args)).toMatchObject(sent);
  });

  it.each([
    ['reply without to leaves it out', 'murmur_reply', { messageId: 1, body: 'ok' }, 'to'],
    ['status with all asks for everyone', 'murmur_status', { all: true }, 'live'],
  ])('%s', async (_case, tool, args, absent) => {
    expect(await last(tool, args)).not.toHaveProperty(absent);
  });

  it('a reply with to reaching an older broker is an error, not its result', async () => {
    oldBroker = true;
    expect(await host.run('murmur_reply', { messageId: 1, body: 'ok', to: ['guide'] })).toEqual({
      text: 'm3 reached only the asker: the running broker is older than this client and ignored to. Restart the broker, and do not send the same text again.',
      isError: true,
    });
  });

  it('gives the model the instructions the MCP server gives', async () => {
    expect(await host.instructions()).toContain(INSTRUCTIONS);
  });
});
