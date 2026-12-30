import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MurmurError, type UsageMessage, type UsageResult } from '../src/protocol.js';
import { UsageReader, UsageReporter } from '../src/usage.js';
import { claudeAnswer, codexStep, zcodeDb } from './fixtures/usage.js';

// stat: a test cannot set when a file was created. open: nor make a read fail partway.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), stat: vi.fn() };
});
const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

// What the next files report. Equal times mean the file system keeps no creation time.
function fileTimes(birthtimeMs: number, ctimeMs: number): void {
  vi.mocked(stat).mockImplementation((async (path: string) => ({ ...(await real.stat(path)), birthtimeMs, ctimeMs })) as unknown as typeof stat);
}

const NOON = new Date(2026, 11, 22, 12).toISOString();
const A1 = { id: 'a1', at: NOON, input: 1, write: 10, read: 100, output: 1000, model: 'opus' };
const a1 = claudeAnswer(A1);
const [a2, a3, a4] = ['a2', 'a3', 'a4'].map((id) => claudeAnswer({ ...A1, id })) as [string, string, string];
const ONE = { day: '2026-12-22', fresh: 1011, cached: 100, intro: 50 };

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'murmur-usage-'));
  fileTimes(0, 0);
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function write(name: string, lines: string[], tail = ''): void {
  const path = join(home, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((line) => line + '\n').join('') + tail);
}

function readerFor(client: string, name: string): UsageReader {
  return UsageReader.for({ id: 's', client, path: join(home, name) }, 50) as UsageReader;
}

describe('a Claude Code record', () => {
  let reader: UsageReader;
  beforeEach(() => {
    reader = readerFor('claude', 's.jsonl');
  });

  it('counts an answer once, however many lines and files repeat it', async () => {
    write('s.jsonl', [a1, a1, a2]);
    write('s/subagents/agent-1.jsonl', [a1, a3]);
    write('s/subagents/deep/agent-2.jsonl', [a4]);
    write('s/subagents/deep/agent-3.jsonl', [a4]); // all repeats: no intro
    write('s/subagents/notes.txt', [claudeAnswer({ ...A1, id: 'other' })]);
    expect(await reader.read()).toEqual({ record: 's', model: 'opus', days: [{ day: '2026-12-22', fresh: 4 * 1011, cached: 400, intro: 3 * 50 }], context: 111 });
  });

  // Older versions finished output_tokens on a later line of the same answer.
  const grown = claudeAnswer({ ...A1, output: 1500 });
  const GROWN = { ...ONE, fresh: 1511 };

  it('adds what a later line of the same answer counts on top, once', async () => {
    write('s.jsonl', [a1, grown, grown, a1]);
    expect((await reader.read()).days).toEqual([GROWN]);
  });

  it.each(['s.jsonl', 's/subagents/agent-1.jsonl'])('adds a rise that a later read finds in %s, without a second intro', async (name) => {
    write('s.jsonl', [a1]);
    expect((await reader.read()).days).toEqual([ONE]);
    write(name, name === 's.jsonl' ? [a1, grown] : [grown]);
    expect((await reader.read()).days).toEqual([GROWN]);
  });

  it('picks up only what was added, and a half-written line once it is whole', async () => {
    write('s.jsonl', [a1], a2.slice(0, 40));
    expect((await reader.read()).days).toEqual([ONE]);
    appendFileSync(join(home, 's.jsonl'), a2.slice(40) + '\n');
    const both = [{ ...ONE, fresh: 2 * 1011, cached: 200 }];
    expect((await reader.read()).days).toEqual(both);
    expect((await reader.read()).days).toEqual(both);
  });

  it('finds a subagent file started after the first read, and keeps what a deleted file counted', async () => {
    write('s.jsonl', [a1]);
    await reader.read();
    write('s/subagents/agent-1.jsonl', [a2]);
    const both = [{ ...ONE, fresh: 2 * 1011, cached: 200, intro: 100 }];
    expect((await reader.read()).days).toEqual(both);
    rmSync(join(home, 's'), { recursive: true });
    expect((await reader.read()).days).toEqual(both);
  });

  it('reads a long line with characters that look like line ends', async () => {
    write('s.jsonl', [claudeAnswer({ ...A1, text: '\u2028' + '\u20ac'.repeat(400_000) }), a2]); // over 1 MB, so it crosses a read
    expect((await reader.read()).days[0]).toMatchObject({ fresh: 2 * 1011 });
  });

  it('splits a record over the days its answers were written, oldest first', async () => {
    write('s.jsonl', [
      claudeAnswer({ ...A1, at: new Date(2026, 11, 22, 23, 59).toISOString() }),
      claudeAnswer({ ...A1, id: 'a2', at: new Date(2026, 11, 23, 0, 1).toISOString() }),
    ]);
    write('s/subagents/agent-1.jsonl', [claudeAnswer({ ...A1, id: 'a3', at: new Date(2026, 11, 21, 12).toISOString() })]);
    expect((await reader.read()).days).toEqual([{ ...ONE, day: '2026-12-21' }, ONE, { ...ONE, day: '2026-12-23', intro: 0 }]);
  });

  it('takes the model from the last real answer of the record itself', async () => {
    write('s.jsonl', [a1, claudeAnswer({ ...A1, id: 'a2', model: 'sonnet' }), claudeAnswer({ ...A1, id: 'a3', model: '<synthetic>' })]);
    write('s/subagents/agent-1.jsonl', [claudeAnswer({ ...A1, id: 'a4', model: 'haiku' })]);
    expect((await reader.read()).model).toBe('sonnet');
  });

  // Lines that are skipped carry a1's id: skipping one must not hide the real a1.
  it.each([
    ['a line that says nothing about counts', JSON.stringify({ type: 'user', timestamp: NOON })],
    ['a line that is not JSON', '{"usage"'],
    ['a bare value', '"usage"'],
    ['an answer without a time', JSON.stringify({ ...JSON.parse(a1), timestamp: undefined })],
    ['an answer with no counts', JSON.stringify({ type: 'assistant', timestamp: NOON, message: { id: 'a1', model: 'opus', usage: null } })],
    ['a tool result that mentions "usage"', JSON.stringify({ ...JSON.parse(a1), type: 'user' })],
    ['an answer whose time is not text', JSON.stringify({ ...JSON.parse(a1), timestamp: { toString: 1 } })],
    ['a note that mentions "usage"', JSON.stringify({ type: 'system', content: 'usage', usage: {} })],
    ['an answer with a count below zero', claudeAnswer({ ...A1, id: 'b', input: -5 }), { ...ONE, fresh: 1011 + 1010, cached: 200 }],
  ])('keeps the totals right around %s', async (_n, line, expected = ONE) => {
    write('s.jsonl', [line as string, a1]);
    expect((await reader.read()).days).toEqual([expected]);
  });

  it('counts an answer without the cache fields, and keeps the model when it names none', async () => {
    const bare = (id: string, usage: object): string => JSON.stringify({ type: 'assistant', timestamp: NOON, message: { id, usage } });
    write('s.jsonl', [a1, bare('a2', { input_tokens: 1, output_tokens: 1000 }), bare('a3', { cache_creation_input_tokens: null, cache_read_input_tokens: null })]);
    expect(await reader.read()).toEqual({ record: 's', model: 'opus', days: [{ ...ONE, fresh: 1011 + 1001 }], context: 1 });
  });

  it('counts a field that is not a whole number as 0, and takes only a text for the model', async () => {
    const usage = { input_tokens: '5', cache_creation_input_tokens: { toString: 1 }, cache_read_input_tokens: 1e308, output_tokens: 1000 };
    write('s.jsonl', [a1, JSON.stringify({ type: 'assistant', timestamp: NOON, message: { id: 'a2', model: { toString: 1 }, usage } })]);
    expect(await reader.read()).toEqual({ record: 's', model: 'opus', days: [{ ...ONE, fresh: 1011 + 1000 }], context: 111 });
  });

  const born = new Date(2026, 11, 22, 11).getTime();
  const copied = claudeAnswer({ ...A1, at: new Date(2026, 11, 21, 12).toISOString(), model: 'sonnet' });
  const own = claudeAnswer({ ...A1, id: 'a2', model: '<synthetic>' });
  const inSubagent = claudeAnswer({ ...A1, id: 'a3', at: new Date(2026, 11, 20, 12).toISOString() });
  const subagentDay = { ...ONE, day: '2026-12-20' };

  it.each([
    ['leaves it out', born + 1, [subagentDay, ONE]],
    ['counts it when the file system keeps no creation time', born, [subagentDay, { ...ONE, day: '2026-12-21' }, { ...ONE, intro: 0 }]],
  ])('an answer older than the record file: %s', async (_n, changed, days) => {
    fileTimes(born, changed);
    write('s.jsonl', [copied, own]);
    write('s/subagents/agent-1.jsonl', [inSubagent]);
    expect(await reader.read()).toEqual({ record: 's', model: 'sonnet', days, context: 111 });
  });

  it('asks for the creation time again once a missing record appears', async () => {
    fileTimes(born, born + 1);
    await reader.read();
    write('s.jsonl', [copied, own]);
    expect((await reader.read()).days).toEqual([ONE]);
  });

  it('has no days while the record does not exist', async () => {
    expect(await reader.read()).toEqual({ record: 's', model: null, days: [] });
  });
});

describe('compactions and context', () => {
  const boundary = (timestamp: string): string => JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp });

  it('counts the compactions of a Claude Code main record and says what its newest answer holds', async () => {
    write('s.jsonl', [a1, boundary(NOON), boundary(NOON), '{"compact_boundary"', JSON.stringify({ type: 'user', timestamp: NOON, text: '"compact_boundary"' }), boundary('no time'),
      claudeAnswer({ ...A1, id: 'last', input: 2, write: 3, read: 4 })]);
    write('s/subagents/agent-1.jsonl', [boundary(NOON), claudeAnswer({ ...A1, id: 'sub', read: 9999 })]);
    const report = await readerFor('claude', 's.jsonl').read();
    expect([report.context, report.days[0]!.compactions]).toEqual([9, 2]);
  });

  it('leaves out what a forked session copied', async () => {
    write('s.jsonl', [boundary(NOON), a1]);
    fileTimes(Date.parse(NOON) + 1000, Date.parse(NOON) + 2000);
    expect(await readerFor('claude', 's.jsonl').read()).toEqual({ record: 's', model: 'opus', days: [] });
  });

  const MAIN = 'sessions/2026/12/22/rollout-2026-12-22T10-00-00-main.jsonl';
  const START = JSON.stringify({ type: 'session_meta', payload: { session_id: 'one' } });
  const compacted = (timestamp?: string): string => JSON.stringify({ timestamp, type: 'compacted', payload: {} });

  it('counts the compactions of a Codex main rollout only', async () => {
    write(MAIN, [START, codexStep({ at: NOON, last: { total: 100, cached: 40, input: 90 }, total: 100 }), compacted(NOON), compacted()]);
    write('sessions/2026/12/23/rollout-2026-12-23T09-00-00-sub.jsonl', [START, compacted(NOON)]);
    expect((await readerFor('codex', MAIN).read()).days[0]!.compactions).toBe(1);
  });

  // The lines of one record, by when they were written: minutes after noon.
  type Line = ['answer', number, number] | ['compaction', number];
  const at = (minutes: number): string => new Date(Date.parse(NOON) + minutes * 60_000).toISOString();
  const programs: Array<[string, string, (lines: Line[]) => string[]]> = [
    ['claude', 's.jsonl', (lines) => lines.map((l, i) => (l[0] === 'compaction' ? boundary(at(l[1])) : claudeAnswer({ ...A1, id: 'm' + String(i), at: at(l[1]), input: l[2], write: 0, read: 0 })))],
    ['codex', MAIN, (lines) => [START, ...lines.map((l, i) => (l[0] === 'compaction' ? compacted(at(l[1])) : codexStep({ at: at(l[1]), last: { total: l[2] + 1, cached: 0, input: l[2] }, total: 1000 + i })))]],
  ];
  it.each(programs.flatMap(([client, name, record]) => ([
    ['the size of the newest answer', [['answer', 0, 90], ['answer', 1, 95]], 95],
    ['0 from a compaction on', [['answer', 0, 90], ['compaction', 1]], 0],
    ['0 while a line after it holds no size', [['answer', 0, 90], ['compaction', 1], ['answer', 2, 0]], 0],
    ['0 while a line after it is older', [['answer', 0, 90], ['compaction', 2], ['answer', 1, 91]], 0],
    ['the size of the next answer', [['answer', 0, 90], ['compaction', 1], ['answer', 2, 7]], 7],
  ] satisfies Array<[string, Line[], number]>).map(([what, lines, context]) => [client, what, name, record(lines), context] as const)))(
    '%s: the context is %s', async (client, _what, name, lines, context) => {
      // Read on from an earlier look, as while the session runs.
      write(name, lines.slice(0, 2));
      const reader = readerFor(client, name);
      await reader.read();
      write(name, lines);
      expect((await reader.read()).context).toBe(context);
    });
});

describe('a Codex record', () => {
  const main = 'sessions/2026/12/22/rollout-2026-12-22T10-00-00-main.jsonl';
  const meta = (session_id?: string): string => JSON.stringify({ timestamp: NOON, type: 'session_meta', payload: { session_id } });
  const model = (name: string): string => JSON.stringify({ timestamp: NOON, type: 'turn_context', payload: { model: name } });
  const step = (last: number, cached: number, total: number): string => codexStep({ at: NOON, last: { total: last, cached }, total });
  const totals = async (reader: UsageReader): Promise<unknown> => (await reader.read()).days;

  it("adds Codex steps once, with those of its subagents and nobody else's", async () => {
    const noInfo = JSON.stringify({ timestamp: NOON, type: 'event_msg', payload: { type: 'token_count', info: null } });
    const noPayload = JSON.stringify({ type: 'token_count' });
    const noModel = JSON.stringify({ timestamp: NOON, type: 'turn_context', payload: {} });
    // Skipped, so the step with the same total still counts.
    const noTime = JSON.stringify({ ...JSON.parse(step(100, 40, 100)), timestamp: undefined });
    write(main, [meta('one'), model('gpt'), noModel, noInfo, noPayload, '{"token_count"', noTime, step(100, 40, 100), step(100, 40, 100), step(60, 50, 160)]);
    write('sessions/2026/12/23/rollout-2026-12-23T09-00-00-sub.jsonl', [meta('one'), model('mini'), step(30, 0, 30)]);
    write('sessions/2026/12/23/rollout-2026-12-23T09-00-00-else.jsonl', [meta('two'), step(7, 0, 7)]);
    write('sessions/2026/12/21/rollout-2026-12-21T09-00-00-earlier.jsonl', [meta('one'), step(7, 0, 7)]);
    write('sessions/2026/12/23/other.jsonl', [meta('one'), step(7, 0, 7)]);
    expect(await readerFor('codex', main).read()).toEqual({ record: 's', model: 'gpt', days: [{ day: '2026-12-22', fresh: 60 + 10 + 30, cached: 90, intro: 100 }] });
  });

  it('remembers the last total, and finds a rollout once its first line is whole', async () => {
    const reader = readerFor('codex', main);
    write(main, [meta('one'), step(100, 40, 100)]);
    const sub = 'sessions/2026/12/23/rollout-2026-12-23T09-00-00-sub.jsonl';
    write(sub, [], meta('one').slice(0, 20));
    expect(await totals(reader)).toEqual([{ ...ONE, fresh: 60, cached: 40 }]);
    appendFileSync(join(home, main), step(100, 40, 100) + '\n');
    appendFileSync(join(home, sub), meta('one').slice(20) + '\n' + step(30, 0, 30) + '\n');
    expect(await totals(reader)).toEqual([{ ...ONE, fresh: 90, cached: 40, intro: 100 }]);
  });

  const event = (info: object, timestamp: unknown = NOON): string => JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'token_count', info } });
  const usage = { total_tokens: 100, cached_input_tokens: 40 };

  // Lines that are skipped carry the next step's total: skipping one must not move the last total.
  it.each([
    ['an event with empty info', event({})],
    ['an event without a running total', event({ total_token_usage: {}, last_token_usage: usage })],
    ['an event with a null running total', event({ total_token_usage: { total_tokens: null }, last_token_usage: usage })],
    ['an event whose running total is not a number', event({ total_token_usage: { total_tokens: { toString: 1 } }, last_token_usage: usage })],
    ['an event without the last step', event({ total_token_usage: usage })],
    ['an event with a null last step', event({ total_token_usage: usage, last_token_usage: null })],
    ['an event whose time is not text', event({ total_token_usage: usage, last_token_usage: usage }, { toString: 1 })],
    ['a step without its total', event({ total_token_usage: { total_tokens: 40 }, last_token_usage: { cached_input_tokens: 40 } }), { ...ONE, fresh: 60, cached: 80 }],
    ['a step with more cached than its total', event({ total_token_usage: { total_tokens: 10 }, last_token_usage: { total_tokens: 10, cached_input_tokens: 40 } }), { ...ONE, fresh: 60, cached: 80 }],
  ])('keeps the totals right around %s', async (_n, line, expected = { ...ONE, fresh: 60, cached: 40 }) => {
    write(main, [meta('one'), line as string, step(100, 40, 100)]);
    expect(await totals(readerFor('codex', main))).toEqual([expected]);
  });

  it('counts a step without the cached count', async () => {
    write(main, [meta('one'), event({ total_token_usage: usage, last_token_usage: { total_tokens: 100 } }), event({ total_token_usage: { total_tokens: 200 }, last_token_usage: {} })]);
    expect(await totals(readerFor('codex', main))).toEqual([{ ...ONE, fresh: 100, cached: 0 }]);
  });

  it('counts each step once around an odd event', async () => {
    const reader = readerFor('codex', main);
    write(main, [meta('one'), step(20, 10, 20), step(20, 10, 40)]);
    expect(await totals(reader)).toEqual([{ ...ONE, fresh: 20, cached: 20 }]);
    appendFileSync(join(home, main), event({}) + '\n');
    expect(await totals(reader)).toEqual([{ ...ONE, fresh: 20, cached: 20 }]);
    appendFileSync(join(home, main), step(20, 10, 60) + '\n');
    expect(await totals(reader)).toEqual([{ ...ONE, fresh: 30, cached: 30 }]);
  });

  it('counts each step once when a read fails partway and works the next time', async () => {
    const lines = [meta('one'), step(100, 40, 100), step(60, 50, 160), step(30, 0, 190)];
    // Outside a sessions folder, so that the only file opened is the record.
    write('rollout-alone.jsonl', lines);
    // The first read hands over two steps and part of a third, the second fails. Two,
    // because a single step read twice is left out by its running total anyway.
    const first = lines.slice(0, 3).join('\n').length + 20;
    vi.mocked(open).mockImplementationOnce((async (path: string) => {
      const file = await real.open(path);
      let reads = 0;
      return {
        stat: () => file.stat(),
        close: () => file.close(),
        read: (buffer: Buffer, at: number, _length: number, position: number) =>
          reads++ === 0 ? file.read(buffer, at, first, position) : Promise.reject(new Error('EIO')),
      };
    }) as unknown as typeof open);
    const reader = readerFor('codex', 'rollout-alone.jsonl');
    await expect(reader.read()).rejects.toThrow('EIO');
    expect(await totals(reader)).toEqual([{ ...ONE, fresh: 60 + 10 + 30, cached: 90 }]);
  });

  it('counts once when a second read starts before the first ends', async () => {
    write(main, [meta('one'), step(100, 40, 100), step(60, 50, 160)]);
    const reader = readerFor('codex', main);
    await Promise.all([reader.read(), reader.read()]);
    expect(await totals(reader)).toEqual([{ ...ONE, fresh: 70, cached: 90 }]);
  });

  it.each([
    ['a record without a session id', main, meta()],
    ['a record outside a sessions folder', 'loose/rollout-2026-12-22T10-00-00-main.jsonl', meta('one')],
  ])('adds no other rollout to %s', async (_n, name, first) => {
    write(name, [first, step(100, 40, 100)]);
    write('sessions/2026/12/23/rollout-2026-12-23T09-00-00-sub.jsonl', [first, step(30, 0, 30)]);
    expect(await totals(readerFor('codex', name))).toEqual([{ ...ONE, fresh: 60, cached: 40 }]);
  });

  it('has no days while the record does not exist', async () => {
    expect(await totals(readerFor('codex', main))).toEqual([]);
  });
});

it.each([['claude', true], ['codex', true], ['gemini', false], ['zcode', true], ['opencode', false]])('%s records can be read: %s', (client, readable) => {
  expect(UsageReader.for({ id: 's', client, path: '/none/s.jsonl' }, 0)?.id).toBe(readable ? 's' : undefined);
});

describe('a zcode database', () => {
  const file = (): string => join(home, 'db.sqlite');
  const reader = (id = 'main'): UsageReader => UsageReader.for({ id, client: 'zcode', path: 'zcode-db:' + file() }, 50) as UsageReader;
  const day = (fresh: number, cached: number, intro = 50, at = '2026-12-22') => ({ day: at, fresh, cached, intro });

  it.each<[string, Parameters<typeof zcodeDb>[1]['requests'], number, number]>([
    ['the input holds what was read from the cache', [{ session: 'main', input: 100, output: 7, read: 60 }], 47, 60],
    ['reasoning is inside the output', [{ session: 'main', input: 10, output: 7, reasoning: 5 }], 17, 0],
    ['a total that has the cache beside the input', [{ session: 'main', input: 10, output: 7, read: 60, write: 3, total: 80 }], 20, 60],
    ['no total, as after an error', [{ session: 'main', input: 5, output: 1, total: null }], 6, 0],
    ['more cached than input', [{ session: 'main', input: 5, output: 1, read: 9, total: null }], 1, 9],
  ])('counts no cached token as fresh when %s', async (_n, requests, fresh, cached) => {
    zcodeDb(file(), { sessions: [['main']], requests });
    expect((await reader().read()).days).toEqual([day(fresh, cached)]);
  });

  it('counts children and linked sessions once, toward the session that started them', async () => {
    zcodeDb(file(), {
      sessions: [['main'], ['child', 'main'], ['grandchild', 'child'], ['linked'], ['other']],
      links: [['main', 'child'], ['main', 'linked']],
      requests: ['main', 'child', 'grandchild', 'linked', 'other'].map((session) => ({ session, input: 1, model: session })),
    });
    const report = { record: 'main', model: 'main', days: [day(4, 0, 4 * 50)] };
    expect(await reader().read()).toEqual(report);
    // A child that reports for itself names the same record, so the broker counts it once.
    expect(await reader('grandchild').read()).toEqual(report);
  });

  it('adds what later looks find, every attempt once', async () => {
    zcodeDb(file(), { sessions: [['main']], requests: [{ session: 'main', output: 3 }] });
    const kept = reader();
    await kept.read();
    const at = new Date(2026, 11, 23, 12).getTime();
    zcodeDb(file(), { requests: [{ session: 'main', output: 4, at }, { session: 'main', output: 4, at }, { session: 'main' }] });
    expect((await kept.read()).days).toEqual([day(3, 0), day(8, 0, 0, '2026-12-23')]);
  });

  it('counts a request that finishes after a later one did, and keeps the totals while the database is unreadable', async () => {
    zcodeDb(file(), { sessions: [['main']], requests: [{ session: 'main', model: 'late', at: null as never }, { session: 'main', output: 3 }] });
    const kept = reader();
    expect((await kept.read()).days).toEqual([day(3, 0)]);
    const db = new Database(file());
    db.prepare("UPDATE model_usage SET output_tokens = 4, completed_at = ? WHERE model_id = 'late'").run(new Date(2026, 11, 22, 13).getTime());
    db.close();
    expect((await kept.read()).days).toEqual([day(7, 0)]);
    writeFileSync(file(), 'not a database');
    expect((await kept.read()).days).toEqual([day(7, 0)]);
  });

  it.each([
    ['no database', (): void => undefined],
    ['a database without the table', (): void => write('db.sqlite', [])],
    ['a file that is no database', (): void => write('db.sqlite', ['not a database'])],
  ])('reports nothing for %s, quietly', async (_n, make) => {
    make();
    expect(await reader().read()).toEqual({ record: 'main', model: null, days: [] });
  });

  it('leaves out a row without a time, and leaves the database as it was', async () => {
    zcodeDb(file(), { sessions: [['main']], requests: [{ session: 'main', output: 1, at: null as never }] });
    const before = readFileSync(file());
    expect((await reader().read()).days).toEqual([]);
    expect(readFileSync(file())).toEqual(before);
  });
});

describe('UsageReporter', () => {
  const answer = (id: string, client = 'claude'): UsageResult => ({ record: { id, client, path: join(home, id + '.jsonl') } });
  let sent: Omit<UsageMessage, 'v' | 'id'>[];
  beforeEach(() => {
    sent = [];
    write('A.jsonl', [a1]);
  });

  function reporterFor(...answers: (UsageResult | Error)[]): UsageReporter {
    return new UsageReporter((msg) => {
      sent.push(msg);
      const next = answers.shift() as UsageResult | Error;
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    }, 50);
  }
  const totals = (): unknown[] => sent.map((m) => [m.report?.record, m.report?.days[0]?.fresh]);

  it('sends the end of the old record before it moves to the new one after a clear', async () => {
    const reporter = reporterFor(answer('A'), answer('A'), answer('B'), answer('B'));
    await reporter.report();
    appendFileSync(join(home, 'A.jsonl'), a2 + '\n');
    write('B.jsonl', [a1]);
    await reporter.report();
    expect(totals()).toEqual([[undefined, undefined], ['A', 1011], ['A', 2022], ['B', 1011]]);
  });

  it('keeps its record when the broker names none, and only asks for one with nothing counted', async () => {
    const reporter = reporterFor(answer('A'), answer('A'), { record: null }, answer('empty'), answer('empty'));
    await reporter.report();
    await reporter.report();
    await reporter.report();
    await reporter.report();
    expect(totals()).toEqual([[undefined, undefined], ['A', 1011], ['A', 1011], ['A', 1011], [undefined, undefined]]);
  });

  it('goes on asking and sends nothing for a CLI whose record cannot be read', async () => {
    const reporter = reporterFor(answer('A', 'gemini'), answer('A', 'gemini'));
    await reporter.report();
    await reporter.report();
    expect(sent).toEqual([{ type: 'usage' }, { type: 'usage' }]);
  });

  it.each([
    ['an older broker', new MurmurError('bad_request', 'unknown message type: usage')],
    ['a closed connection', new MurmurError('broker_closed', 'connection to the broker is closed')],
  ])('stays quiet with %s and carries on afterwards', async (_, failure) => {
    const reporter = reporterFor(answer('A'), failure, answer('A'));
    await expect(reporter.report()).resolves.toBeUndefined();
    await reporter.report();
    expect(totals()).toEqual([[undefined, undefined], ['A', 1011], ['A', 1011]]);
  });

  it('stays quiet when a record cannot be read, and reads it the next time', async () => {
    mkdirSync(join(home, 'B.jsonl'));
    const reporter = reporterFor(answer('B'), answer('B'));
    await expect(reporter.report()).resolves.toBeUndefined();
    rmSync(join(home, 'B.jsonl'), { recursive: true });
    write('B.jsonl', [a1]);
    await reporter.report();
    expect(totals()).toEqual([[undefined, undefined], ['B', 1011]]);
  });

  it.each(['a refused report', 'a record that fails to read'])('moves on to the next record after %s, in the same call', async (what) => {
    const refused = what === 'a refused report';
    mkdirSync(join(home, 'dir.jsonl'));
    write('B.jsonl', [a1]);
    const old = answer(refused ? 'A' : 'dir');
    const refusal = new MurmurError('bad_request', 'report needs a session connection');
    const reporter = reporterFor(old, ...(refused ? [old, refusal] : []), answer('B'), answer('B'));
    await reporter.report();
    sent = [];
    await reporter.report();
    expect(totals()).toEqual([...(refused ? [['A', 1011]] : []), [undefined, undefined], ['B', 1011]]);
  });

  it('runs one report at a time', async () => {
    const answers: ((result: UsageResult) => void)[] = [];
    const reporter = new UsageReporter(() => new Promise((resolve) => answers.push(resolve)), 50);
    const first = reporter.report();
    const second = reporter.report();
    await new Promise(setImmediate);
    expect(answers).toHaveLength(1);
    answers[0]?.({ record: null });
    await first;
    await new Promise(setImmediate);
    expect(answers).toHaveLength(2);
    answers[1]?.({ record: null });
    await second;
  });
});
