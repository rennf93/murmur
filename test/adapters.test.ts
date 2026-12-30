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
  turn(): Promise<string | undefined>;
  instructions(): Promise<string[]>;
  close(): Promise<unknown>;
}

const requests: Frame[] = [];
const sockets = new Set<Socket>();
let oldBroker = false;
let moved: Frame = {};
let slash: (args: string, ctx: unknown) => Promise<unknown>;
let announced: () => void = () => {};
let arrived: (f: Frame) => void = () => {};
// Hummin's session entries and its events, for the usage reports.
const entries: Frame[] = [];
let entriesBroken = false;
let ctxStale = false;
let header: Frame | null = null;
let fire: (event: string) => unknown;
let cards: string[] = [];
let news: string | undefined;
const INTRO = 'murmur: you are alpha, in @crew. Write to a group by that name.';
let server: Server;
let home: string;

function answer(f: Frame): unknown {
  if (f.type === 'session') return { handle: 'alpha', intro: INTRO };
  if (f.type === 'fetch-push') return { cards, ...(f.news === true && news !== undefined ? { news } : {}) };
  if (f.type === 'send') return { messageId: 4, threadId: 40, seq: 0, deliveries: [{ recipient: 'gamma', state: 'queued' }], ...moved };
  if (f.type === 'status' && !oldBroker) return { tags: true };
  if (f.type === 'reply') return { messageId: 3, threadId: 1, seq: 2, ...(oldBroker ? {} : { recipients: ['beta'] }) };
  return {};
}

async function hummin(): Promise<Host> {
  const { default: load } = await import('../adapters/hummin/murmur.js');
  const tools = new Map<string, any>();
  const events = new Map<string, (...args: unknown[]) => unknown>();
  fire = (event) => events.get(event)!();
  load({
    on: (name: string, fn: (...args: unknown[]) => unknown) => events.set(name, fn),
    registerTool: (t: { name: string }) => tools.set(t.name, t),
    registerCommand: (_name: string, c: { handler: typeof slash }) => (slash = c.handler),
    sendUserMessage: () => {},
  } as never);
  const manager = { getSessionId: () => 'h1', getSessionFile: () => undefined, getHeader: () => header, getEntries: () => { if (entriesBroken) throw new Error('unreadable'); return entries; } };
  const joined = new Promise<void>((resolve) => {
    events.get('session_start')!({}, { cwd: home, ui: { notify: () => resolve() }, get sessionManager() { if (ctxStale) throw new Error('stale ctx'); return manager; } });
  });
  await joined;
  return {
    async run(name, args) {
      const r = await tools.get(name).execute('call', args);
      return { text: r.content[0].text, isError: r.isError === true };
    },
    turn: async () => ((await events.get('before_agent_start')!()) as { message: { content: string } } | undefined)?.message.content,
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
    async turn() {
      const output = { message: { id: 'msg' }, parts: [] as Array<{ text: string }> };
      await hooks['chat.message']({ sessionID: 'o1' }, output);
      return output.parts[0]?.text;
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
        arrived(f);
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
    ['thread with a group moves it', 'murmur_thread', { threadId: 4, group: 'crew' }, { type: 'thread', threadId: 4 }],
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

  it.each([['crew', 'crew'], ['', null]])('moves a thread to the group "%s"', async (group, sent) => {
    await host.run('murmur_thread', { threadId: 4, group });
    expect(requests.at(-2)).toMatchObject({ type: 'thread-update', threadId: 4, group: sent });
  });

  it('leaves a thread', async () => {
    await host.run('murmur_thread', { threadId: 4, leave: true });
    expect(requests.at(-2)).toMatchObject({ type: 'thread-update', threadId: 4, left: true });
  });

  it.each([[true, ['This broker is older than topics: the message went to the main conversation. Restart the broker.']], [false, undefined]])('a send with a topic says when the broker is older: %s', async (old, notes) => {
    oldBroker = old;
    const { text } = (await host.run('murmur_send', { to: ['guide'], body: 'x', topic: 'limits' })) as { text: string };
    expect(requests.at(-2)).toMatchObject({ type: 'send', topic: 'limits' });
    expect((JSON.parse(text) as { notes?: string[] }).notes).toEqual(notes);
  });

  it('a reply with to reaching an older broker is an error, not its result', async () => {
    oldBroker = true;
    expect(await host.run('murmur_reply', { messageId: 1, body: 'ok', to: ['guide'] })).toEqual({
      text: 'm3 reached only the asker: the running broker is older than this client and ignored to. Restart the broker, and do not send the same text again.',
      isError: true,
    });
  });

  it('tells the model its name and groups once, with the first turn, before the cards', async () => {
    cards = ['m1 a card'];
    expect(await host.turn()).toBe(INTRO + '\n\n[murmur cards]\nm1 a card');
    expect(await host.turn()).toBe('[murmur cards]\nm1 a card');
    cards = [];
    expect(await host.turn()).toBeUndefined();
  });

  it('adds the line on replies to others after the cards, or alone', async () => {
    await host.turn();
    news = 'murmur: replies to others in your threads\nt1, 1 new, m2 from beta: done';
    cards = ['m1 a card'];
    expect(await host.turn()).toBe('[murmur cards]\nm1 a card\n\n' + news);
    cards = [];
    expect(await host.turn()).toBe(news);
    news = undefined;
    expect(await host.turn()).toBeUndefined();
  });

  it('gives the model the instructions the MCP server gives', async () => {
    expect(await host.instructions()).toContain(INSTRUCTIONS);
  });
});

describe('opencode usage report', () => {
  const at = (day: number): number => new Date(2026, 11, day, 12).getTime();
  const answer = (created: number, tokens: number[], modelID = 'glm'): Frame => {
    const [input = 0, output = 0, reasoning = 0, read = 0, write = 0] = tokens;
    return { info: { role: 'assistant', modelID, time: { created }, tokens: { input, output, reasoning, cache: { read, write } } } };
  };
  const sessions: Record<string, { id: string; parentID?: string; time: { created: number } }> = {
    root: { id: 'root', time: { created: at(21) } },
    child: { id: 'child', parentID: 'root', time: { created: at(22) } },
  };
  const messages: Record<string, Frame[]> = {
    // The first answer predates the session: a fork keeps copies of its parent's.
    root: [answer(at(20), [900, 900]), { info: { role: 'user', time: { created: at(21) } } }, answer(at(22), [5, 7, 2, 90, 3], 'last'), answer(at(22), [])],
    child: [answer(at(23), [1, 1], 'small')],
  };
  const get = async ({ path }: { path: { id: string } }): Promise<unknown> => ({ data: sessions[path.id] });
  const client = {
    session: {
      get,
      messages: async ({ path }: { path: { id: string } }) => ({ data: messages[path.id] }),
      children: async ({ path }: { path: { id: string } }) => ({ data: Object.values(sessions).filter((s) => s.parentID === path.id) }),
    },
  };
  let hooks: any;
  const emit = (type: string, id: string): Promise<void> => hooks.event({ event: { type, properties: { sessionID: id, info: { id } } } });

  beforeAll(async () => {
    const { default: load } = await import('../adapters/opencode/murmur.js');
    hooks = await load({ client, directory: home } as never);
  });

  afterAll(async () => {
    for (const id of ['root', 'child']) {
      const ended = new Promise<void>((resolve) => (announced = resolve));
      await emit('session.deleted', id);
      await ended;
    }
  });

  it('counts a session with its children once, when the session itself goes idle', async () => {
    const from = requests.length;
    await emit('session.idle', 'child');
    const report = new Promise<any>((resolve) => (arrived = (f) => void (f.type === 'usage' && resolve(f))));
    await emit('session.idle', 'root');
    expect((await report).report).toEqual({
      record: 'root',
      model: 'last',
      days: [
        { day: '2026-12-22', fresh: 17, cached: 90, intro: expect.any(Number) },
        { day: '2026-12-23', fresh: 2, cached: 0, intro: expect.any(Number) },
      ],
    });
    expect((await report).report.days[0].intro).toBeGreaterThanOrEqual(INSTRUCTIONS.length);
    expect(requests.slice(from).filter((f) => f.type === 'usage')).toHaveLength(1);
    arrived = () => {};
  });
});

describe('hummin /murmur command', () => {
  let host: Host;
  beforeAll(async () => {
    host = await hummin();
  });
  afterAll(async () => {
    const ended = new Promise<void>((resolve) => (announced = resolve));
    await host.close();
    await ended;
  });

  it.each([
    ['nothing more for a plain send', {}, []],
    ['where a full thread goes on and who was left out', { continues: 12, fullInbox: ['alpha', 'beta'] }, ['thread 12 is full, this went to thread 40, which goes on from it', 'left out, inbox full: alpha, beta']],
    ['whom the text tagged', { tagged: ['beta'] }, ['tagged: beta']],
    ['the notes as they are', { notes: ['in crew, topic limits page (2 messages)', 'alpha is offline since 2026-12-22 13:20, 1 message waits for it'] }, ['in crew, topic limits page (2 messages)', 'alpha is offline since 2026-12-22 13:20, 1 message waits for it']],
  ])('prints %s', async (_what, fields, lines) => {
    moved = fields;
    let out = '';
    await slash('crew hi', { ui: { notify: (text: string) => (out = text) } });
    expect(out.split('\n')).toEqual(['gamma: queued', 'message 4 thread 40 seq 0', ...lines]);
  });
});

describe('hummin usage report', () => {
  let host: Host;

  // Local times, so that each falls on the day it names in every time zone.
  const at = (day: number, hour: number, minute: number): string => new Date(2026, 11, day, hour, minute).toISOString();

  const answer = (timestamp: string, usage: Frame, model = 'glm'): Frame => ({ type: 'message', timestamp, message: { role: 'assistant', model, usage } });
  const compaction = (timestamp: string, usage: Frame): Frame => ({ type: 'compaction', timestamp, usage });
  const failed = { type: 'message', timestamp: at(22, 12, 2), message: { role: 'assistant', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } };

  // The next request of this type to reach the broker; asked for before it can arrive.
  const seen = (type: string): Promise<any> => new Promise((resolve) => (arrived = (f) => void (f.type === type && resolve(f))));
  // Two round trips after the stop event: a report sent on its answer has reached the broker by then.
  const sentAfterTurn = async (): Promise<unknown[]> => {
    const from = requests.length;
    const stopped = seen('session');
    fire('agent_end');
    await stopped;
    await host.run('murmur_status', {});
    await host.run('murmur_status', {});
    return requests.slice(from).map((f) => f.type);
  };

  beforeAll(async () => {
    host = await hummin();
  });

  afterAll(async () => {
    const ended = new Promise<void>((resolve) => (announced = resolve));
    await host.close();
    await ended;
  });

  beforeEach(() => {
    entries.length = 0;
    entriesBroken = false;
    ctxStale = false;
    header = null;
    arrived = () => {};
  });

  it('hummin reports its totals after each turn, compactions included', async () => {
    entries.push(answer(at(22, 12, 0), { input: 5, output: 7, cacheRead: 90, cacheWrite: 3 }), compaction(at(22, 12, 1), { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }), failed);
    const report = seen('usage');
    fire('agent_end');
    const sent = await report;
    expect(sent.report).toEqual({ record: 'h1', model: 'glm', context: 0, days: [{ day: '2026-12-22', fresh: 17, cached: 90, intro: expect.any(Number), compactions: 1 }] });
    expect(sent.report.days[0].intro).toBeGreaterThanOrEqual(INSTRUCTIONS.length);
  });

  it('hummin reports what a resumed session already holds as soon as it joins', async () => {
    entries.push(answer(at(22, 12, 0), { input: 5, cacheRead: 90 }), compaction(at(22, 12, 1), {}));
    const [from, mine] = [requests.length, fire];
    const resumed = await hummin();
    fire = mine;
    await resumed.run('murmur_status', {});
    await resumed.close();
    expect(requests.slice(from).find((f) => f.type === 'usage')?.report)
      .toMatchObject({ record: 'h1', context: 0, days: [{ day: '2026-12-22', compactions: 1 }] });
  });

  const used = answer(at(22, 12, 0), { input: 5, cacheRead: 90, cacheWrite: 3 });
  const compacted = compaction(at(22, 12, 1), { input: 1, output: 1 });
  it.each<[string, Frame[], number | undefined]>([
    ['no answer seen yet', [{ type: 'usage', timestamp: at(22, 12, 0), usage: { output: 4 } }], undefined],
    ['the size of the last answer', [used, failed], 98],
    ['0 after a compaction', [used, compacted, failed], 0],
    ['the size of an answer after a compaction', [used, compacted, answer(at(22, 12, 3), { input: 7 })], 7],
  ])('hummin reports as context: %s', async (_case, held, context) => {
    entries.push(...held);
    const report = seen('usage');
    fire('agent_end');
    expect((await report).report.context).toBe(context);
  });

  it('hummin reports again when a compaction is done', async () => {
    entries.push(used, compacted);
    const report = seen('usage');
    fire('session_compact');
    expect((await report).report).toMatchObject({ context: 0, days: [{ compactions: 1 }] });
  });

  it('hummin splits days in order, names the last model and sends nothing negative', async () => {
    entries.push(
      answer(at(23, 12, 0), { output: 4 }, 'first'),
      { type: 'usage', timestamp: at(22, 12, 0), model: 'warm', usage: { input: -5, output: 2.5, cacheRead: 8 } },
      answer(at(23, 12, 1), { input: 2 }, 'last'),
      { type: 'model_change', timestamp: at(21, 12, 0) },
    );
    const report = seen('usage');
    fire('agent_end');
    expect((await report).report).toEqual({
      record: 'h1',
      model: 'last',
      days: [
        { day: '2026-12-22', fresh: 0, cached: 8, intro: expect.any(Number) },
        { day: '2026-12-23', fresh: 6, cached: 0, intro: 0 },
      ],
      context: 2,
    });
  });

  // A fork keeps its parent's entries, stamped before its own header.
  it('hummin leaves a forked session\'s copied history out', async () => {
    header = { type: 'session', timestamp: at(22, 12, 0) };
    entries.push(
      answer(at(21, 12, 0), { output: 100 }),
      answer(at(22, 11, 59), { output: 10 }),
      answer(at(22, 12, 1), { output: 4 }),
    );
    const report = seen('usage');
    fire('agent_end');
    expect((await report).report.days).toEqual([{ day: '2026-12-22', fresh: 4, cached: 0, intro: expect.any(Number) }]);
  });

  // A one-shot run shuts the session down before the stop event is answered.
  it('hummin reports a turn whose context goes stale right after it', async () => {
    entries.push(answer(at(22, 12, 0), { output: 4 }));
    const report = seen('usage');
    fire('agent_end');
    ctxStale = true;
    expect((await report).report.days).toMatchObject([{ fresh: 4 }]);
  });

  it.each([
    ['hummin sends no report before it has used any tokens', false],
    ['hummin keeps an unreadable session to itself', true],
  ])('%s', async (_case, broken) => {
    entries.push(failed);
    entriesBroken = broken;
    expect(await sentAfterTurn()).toEqual(['session', 'status', 'status']);
  });
});
