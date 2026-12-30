import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Brain, brainData, localMemory } from '../src/entire-memories.js';
import type { Memories, MemoryQuery, Repositories } from '../src/entire-memories.js';
import type { Repo } from '../src/work.js';
import type { Asked, EntirePageOptions } from '../src/entire-view.js';
import { FACT_ID, ID, SHA, onlineMemory, project, signedIn, signedOut, stand, until } from './fixtures/entire-service.js';
import type { Reply, Stand } from './fixtures/entire-service.js';

const root = mkdtempSync(join(tmpdir(), 'mem-'));
const gh = join(root, 'data', 'repos', 'gh');
const MANY = Array.from({ length: 48 }, (_, i) => 'pier' + String(i));
// One folder for both spellings of a name.
const checkout = (name: string): { dir: string; shared: string; name: string } => {
  const dir = join(root, name.toLowerCase());
  return { dir, shared: join(dir, '.git'), name: 'ada/' + name };
};
const connect = (name: string, id: number, more: object = {}): void => {
  mkdirSync(join(gh, 'ada', name), { recursive: true });
  writeFileSync(join(gh, 'ada', name, 'hosted.json'), JSON.stringify({ repo_id: ID(id), base_url: 'https://aws-eu-west-1.api.example.com', ...more }));
};
let s: Stand;

beforeAll(() => {
  for (const name of ['harbor', 'kite', ...MANY]) mkdirSync(join(root, name));
  connect('harbor', 50);
  connect('kite', 51);
  connect('odd', 52, { repo_id: '../x' });
  // Its memories online are switched off.
  connect('silent', 54, { opted_out: true });
  mkdirSync(join(gh, 'ada', 'alone'));
  mkdirSync(join(gh, 'ada', 'broken'));
  writeFileSync(join(gh, 'ada', 'broken', 'hosted.json'), '[');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  s?.page.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const local = (n: number, more: object = {}): object => ({
  id: FACT_ID(n), kind: 'gotcha', text: 'The harbor opens at six', status: 'active', created_at: '2026-12-01T10:00:00Z', provenance: [{ session_id: 'session-1', commit: SHA(1) }], ...more,
});
const facts = (...items: object[]): Reply => ({ out: { facts: items } });
const items = (...list: object[]): Reply => ({ out: { items: list } });
const recall = (q: string, flags = '--k 5'): string => 'brain recall --json --no-global ' + flags + ' -- ' + q;
const tree = (flags = ''): string => 'brain memories tree --json' + flags;
const newest = (id: number, more = '&status=active'): string => '/api/v1/brain/repos/' + ID(id) + '/memories?pageSize=50' + more;
const probe = (id: number): string => '/api/v1/brain/repos/' + ID(id) + '/memories?pageSize=1';
const search = (id: number, q: string, more = '&status=active'): string => '/api/v1/brain/repos/' + ID(id) + '/memories?q=' + q + '&pageSize=5' + more;

function set(names: string[] = ['harbor', 'kite'], more: Partial<EntirePageOptions> = {}, vars: NodeJS.ProcessEnv = {}): Stand {
  s = stand(root, more, vars);
  vi.spyOn(s.page, 'repos').mockResolvedValue(names.map(checkout));
  s.entire.answer({
    'brain path': { out: join(gh, 'ada', 'harbor') }, 'project list --json': { out: [project(1, 'ada')] }, 'auth status --json': signedIn,
    [recall('tide')]: facts(), [probe(50)]: items(), [probe(51)]: items(),
  });
  return s;
}
// `again` is pressed once; after that the page only looks.
const ask = (query: Partial<MemoryQuery> = {}, again = false): Promise<Asked<Memories>> => {
  if (again) s.page.memories({ q: 'tide', ...query }, true);
  return s.settled(() => s.page.memories({ q: 'tide', ...query }));
};
const asked = (start: string): string[] => s.entire.asked().filter((a) => a.startsWith(start));

// The limit of a program stays on a fake clock; answers go in at once, so that only the programs' timers are left to count.
const BATCH = 7;
function fakeLimits(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const faked = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((done: () => void, ms?: number) => (ms === BATCH ? setImmediate(done) : faked(done, ms))) as unknown as typeof setTimeout);
}
// So far that no advance of the fake clock reaches it.
const NEVER = 1e9;

describe('a memory of this computer', () => {
  it('is read field by field, and needs an id that is one', () => {
    expect(localMemory({ id: FACT_ID(1), status: 'superseded', superseded_by: FACT_ID(2), provenance: [{ session_id: '', commit: 'short' }, { session_id: 's', commit: SHA(3) }] }, 'ada/kite')).toEqual([
      { id: FACT_ID(1), repo: 'ada/kite', text: '', kind: '', at: null, status: 'superseded', next: FACT_ID(2), kept: false, here: true, online: false, stillHere: false, rewritten: false, commit: SHA(3), session: 's' },
    ]);
    expect(localMemory({ id: 'fact:no' }, 'ada/kite')).toEqual([]);
    expect(localMemory({ id: FACT_ID(1), status: 'candidate' }, 'ada/kite')).toEqual([]);
    expect(localMemory({ id: FACT_ID(1) }, 'ada/kite')[0]).toMatchObject({ commit: null, session: null });
  });
});

describe('where Brain keeps its memories', () => {
  it.each<[string, Reply | null, object]>([
    ['there is no entire', null, { brain: false, data: null }],
    ['the answer names no repository folder', { out: '/tmp/x' }, { brain: true, data: null, trouble: 'Brain does not say where its memories are' }],
    ['it fails', { code: 1, err: 'no such folder\nmore' }, { brain: true, data: null, trouble: 'no such folder' }],
    ['it has no Brain', { code: 1, err: "the entire-brain plugin is not installed; run 'entire plugin install brain' and retry" }, { brain: false, data: null }],
    ['it does not answer', { hang: true }, { brain: true, data: null, trouble: 'Entire did not answer in 0.05 s' }],
  ])('is not known when %s', async (_, reply, expected) => {
    set();
    if (reply !== null) s.entire.answer({ 'brain path': reply });
    const env = reply === null ? { PATH: '/nowhere', HOME: root } : (s.page as unknown as { set: { env: NodeJS.ProcessEnv } }).set.env;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const got = brainData([checkout('harbor')], { env, dirs: [], ...(reply?.hang === true ? { limitMs: 50 } : {}) });
    if (reply?.hang === true) await vi.advanceTimersByTimeAsync(50);
    expect(await got).toEqual(expected);
  });
});

describe('a search of the memories', () => {
  it('has one row for a memory in both places, the repository with the newest hit first and the best match first inside it', async () => {
    set(['harbor', 'kite', 'Harbor'], { batchMs: 300, brainMs: NEVER, limitMs: NEVER });
    s.entire.answer({
      ['harbor: ' + recall('tide')]: facts(local(1, { text: 'old words' }), local(2, { created_at: null })),
      ['kite: ' + recall('tide')]: facts(local(3, { created_at: '2026-12-05T10:00:00Z', kind: 'decision' })),
      [probe(50)]: items(onlineMemory(1)), [search(50, 'tide')]: items(onlineMemory(1, { accepted: true }), onlineMemory(4), onlineMemory(5, { status: 'retracted' })),
    });
    // The clock stands until every program has answered, so that all go in together.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { value } = await s.settled(() => s.page.memories({ q: ' tide ' }), () => { if (s.entire.calls().length >= 7 && vi.getTimerCount() === 1) vi.advanceTimersByTime(300); });
    expect(value!.rows.map((r) => [r.repo, r.id, r.here, r.online])).toEqual([
      ['ada/kite', FACT_ID(3), true, false], ['ada/Harbor', FACT_ID(1), true, true], ['ada/Harbor', FACT_ID(2), true, false], ['ada/harbor', FACT_ID(4), false, true],
    ].map(([repo, ...rest]) => [expect.stringMatching(new RegExp(repo as string, 'i')), ...rest]));
    expect(value!.rows[1]).toMatchObject({ text: 'The harbor opens at six', kept: true });
    expect(value).toMatchObject({ q: 'tide', failed: [], brain: true, asked: { here: 2, online: 1 }, noEgress: false, kinds: ['decision', 'gotcha'] });
    expect(s.page.told.every((p) => p === 'memories')).toBe(true);
  });

  it('fills what one place does not say from the other', async () => {
    set(['harbor', 'kite']);
    const bare = onlineMemory(1, { text: null, recordCreatedAt: null, createdAt: null, provenance: [], kind: '' });
    s.entire.answer({
      ['harbor: ' + recall('tide')]: facts(local(1), local(2, { created_at: null, kind: '' })), ['kite: ' + recall('tide')]: facts(local(3, { created_at: null })),
      [probe(50)]: items(bare), [search(50, 'tide')]: items(bare),
    });
    const { value } = await ask();
    expect(value!.rows.find((r) => r.id === FACT_ID(1))).toMatchObject({ text: 'The harbor opens at six', at: Date.parse('2026-12-01T10:00:00Z'), commit: SHA(1), session: 'session-1', here: true, online: true });
    expect(value!.kinds).toEqual(['gotcha']);
  });

  it('reads the environment of the process without one of its own', async () => {
    vi.stubEnv('ENTIRE_BRAIN_NO_EGRESS', '1');
    const brain = new Brain({ set: { signal: new AbortController().signal }, repos: async () => [], projects: async () => ({ ok: true, value: [] }), limitMs: 1, batchMs: 0 });
    // Without a checkout no program is run.
    const got = await brain.search('x', { q: 'tide' }, false, () => {});
    expect(got).toMatchObject({ ok: true, value: { noEgress: true } });
    vi.unstubAllEnvs();
  });

  it('puts what comes within 300 ms in together, and what comes later below', async () => {
    set(['harbor'], { batchMs: 300, brainMs: NEVER, limitMs: NEVER });
    s.entire.answer({
      [recall('tide')]: facts(local(1)), [probe(50)]: items(onlineMemory(1)),
      [search(50, 'tide')]: items(onlineMemory(2, { recordCreatedAt: '2026-12-09T00:00:00Z' }), onlineMemory(1)),
    });
    let release = (): void => {};
    const held = new Promise<void>((go) => { release = go; });
    vi.spyOn(s.page, 'projects').mockImplementation(async () => { await held; return { ok: true, value: [] }; });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const look = (): Asked<Memories> => s.page.memories({ q: 'tide' });
    look();
    await until(() => s.page.told.length > 0, () => vi.advanceTimersByTime(300));
    expect(look().value!.rows.map((r) => [r.id, r.online])).toEqual([[FACT_ID(1), false]]);
    release();
    const { value } = await s.settled(look, () => vi.advanceTimersByTime(300));
    expect(value!.rows.map((r) => [r.id, r.online])).toEqual([[FACT_ID(1), true], [FACT_ID(2), true]]);
  });

  it('keeps a question that starts with a dash one question, and hands on the filters', async () => {
    set();
    const q = '--all "x"';
    s.entire.answer({
      [recall(q, '--k 5 --all --kind=gotcha')]: facts(local(1, { status: 'retracted' })), [probe(51)]: items(onlineMemory(2)),
      ['/api/v1/brain/repos/' + ID(51) + '/memories?q=--all+%22x%22&pageSize=5&kind=gotcha']: items(onlineMemory(2, { status: 'superseded' })),
    });
    const { value } = await ask({ q, repo: 'ada/KITE', kind: 'gotcha', all: true });
    expect(value!.rows.map((r) => r.status).sort()).toEqual(['retracted', 'superseded']);
    expect(value!.asked).toEqual({ here: 1, online: 1 });
    expect(s.entire.calls().find((c) => c.args[1] === 'recall')!.args.slice(-2)).toEqual(['--', q]);
    expect(asked(probe(50))).toEqual([]);
  });

  it('leaves out a kind that is none', async () => {
    set(['harbor']);
    await ask({ kind: '--all', repo: '' });
    expect(asked('brain recall')).toEqual([recall('tide')]);
  });

  it('asks one of 48 checkouts at a time in eights, and names the one that hangs', async () => {
    set(MANY, { brainMs: 5000, batchMs: BATCH });
    s.entire.answer({ 'brain path': { out: '/nowhere/repos/gh/a/b' }, 'project list --json': { out: [] }, [recall('tide')]: facts(local(1)), ['pier0: ' + recall('tide')]: { hang: true } });
    fakeLimits();
    // Only once every other one has ended does the clock reach the limit of the one that hangs.
    const { value } = await s.settled(() => s.page.memories({ q: 'tide' }), () => {
      if (s.entire.calls().length >= 50 && vi.getTimerCount() === 1) vi.advanceTimersByTime(5000);
    });
    expect(value!.failed).toEqual([{ repo: 'ada/pier0', where: 'here', text: 'Entire did not answer in 5 s' }]);
    expect(value!.asked.here).toBe(48);
    expect(value!.rows).toHaveLength(47);
  });

  it('asks nothing more online for a search that has ended', async () => {
    set(['harbor']);
    let go = (): void => {};
    const held = new Promise<void>((release) => { go = release; });
    const projects = vi.spyOn(s.page, 'projects').mockImplementation(async () => held.then(() => ({ ok: true, value: [] })));
    s.page.memories({ q: 'tide', repo: 'ada/harbor' });
    await until(() => projects.mock.calls.length === 1);
    const second = ask({ repo: 'ada/kite' });
    go();
    await second;
    expect([asked(probe(50)).length, asked(probe(51)).length]).toEqual([0, 1]);
  });

  it('ends the search before it, and two pages do not end each other in turns', async () => {
    // One more than run at once: the ninth is not started for a search that has ended.
    set(MANY.slice(0, 9));
    s.entire.answer({ [recall('slow')]: { hang: true }, [probe(50)]: items() });
    const first = (): Asked<Memories> => s.page.memories({ q: 'slow' });
    first();
    await until(() => asked(recall('slow')).length === 8);
    const second = ask();
    const ended = await s.settled(first);
    expect(ended.trouble).toEqual({ why: 'unknown', text: 'a newer search took the place of this one' });
    await second;
    expect(asked(recall('slow'))).toHaveLength(8);
    expect(asked(recall('tide'))).toHaveLength(9);
    // With none running, the ended one is asked again when its page looks; the other keeps its answer.
    s.entire.answer({ [recall('slow')]: facts(local(1)) });
    expect((await s.settled(first)).value!.rows).toHaveLength(9);
    expect((await ask()).trouble).toBeUndefined();
    expect(asked(recall('tide'))).toHaveLength(9);
  });

  it.each<[object]>([[{ status: 403, detail: 'Forbidden' }], [{ error: 'Forbidden' }]])('asks once which repositories have memories online, the empty and the forbidden (%j) again only when the owner asks', async (out) => {
    set(['harbor']);
    s.entire.answer({ 'brain path': { out: join(gh, 'ada', 'harbor') }, [probe(50)]: items(onlineMemory(1)), [probe(51)]: { code: 1, out }, [search(50, 'tide')]: items(), [search(50, 'sea')]: items(), [recall('sea')]: facts() });
    expect((await ask()).value!.failed).toEqual([]);
    await ask({ q: 'sea' });
    expect([asked(probe(50)).length, asked(probe(51)).length]).toEqual([1, 1]);
    await ask({}, true);
    expect([asked(probe(50)).length, asked(probe(51)).length, asked(probe(54)).length]).toEqual([1, 2, 0]);
    // The region of the owner's project, not the one Brain noted.
    expect(s.entire.calls().find((c) => c.args.at(-1) === probe(50))!.args).toContain('us');
  });

  it.each<[string, Reply]>([['of no project', { out: [] }], ['while the projects cannot be asked', { code: 1, out: { status: 500, detail: 'x' } }]])(
    'takes the region Brain noted for a repository %s, and never the home region where it noted none', async (_, projects) => {
      connect('plain', 53, { base_url: undefined });
      set(['harbor']);
      s.entire.answer({ 'project list --json': projects, [probe(53)]: items() });
      expect((await ask()).value!.failed).toEqual([{ repo: 'ada/plain', where: 'online', text: 'it is not known in which region of Entire its memories are' }]);
      expect(s.entire.calls().find((c) => c.args.at(-1) === probe(50))!.args).toContain('eu');
      expect(asked('/api/v1/brain/repos/' + ID(53))).toEqual([]);
      rmSync(join(gh, 'ada', 'plain'), { recursive: true });
    });

  it('asks nothing online with ENTIRE_BRAIN_NO_EGRESS, and says so', async () => {
    set(['harbor'], {}, { ENTIRE_BRAIN_NO_EGRESS: '1' });
    expect((await ask()).value).toMatchObject({ noEgress: true, asked: { here: 1, online: 0 } });
    expect(asked('/api/')).toEqual([]);
  });

  const rubbish = { out: 'not json' };
  const refused = { code: 1, out: { status: 500, detail: 'broken' } };
  it.each<[string, Record<string, Reply>, Array<[string, string]>]>([
    ['this computer refuses', { [recall('tide')]: refused }, [['ada/harbor', 'here']]],
    ['this computer answers rubbish', { [recall('tide')]: rubbish }, [['ada/harbor', 'here']]],
    ['this computer answers no list', { [recall('tide')]: { out: {} } }, [['ada/harbor', 'here']]],
    ['Brain cannot say where it is', { 'brain path': { code: 1, err: 'broken' } }, [['', 'here']]],
    ['the first question online is refused', { [probe(50)]: refused }, [['ada/harbor', 'online']]],
    ['the search online is refused', { [probe(50)]: items(onlineMemory(1)), [search(50, 'tide')]: refused }, [['ada/harbor', 'online']]],
    ['the search online answers no list', { [probe(50)]: items(onlineMemory(1)), [search(50, 'tide')]: { out: {} } }, [['ada/harbor', 'online']]],
    ['nobody is signed in', { [probe(50)]: { code: 1, err: 'x' }, [probe(51)]: { code: 1, err: 'x' }, 'auth status --json': signedOut }, [['', 'online']]],
  ])('names what failed when %s', async (_, replies, failed) => {
    set(['harbor']);
    s.entire.answer(replies);
    const { value } = await ask();
    expect(value!.failed.map((f) => [f.repo, f.where])).toEqual(failed);
  });

  it('names a search online that does not answer', async () => {
    set(['harbor'], { limitMs: 100, batchMs: BATCH });
    s.entire.answer({ [probe(50)]: { hang: true }, [probe(51)]: items() });
    fakeLimits();
    const { value } = await s.settled(() => s.page.memories({ q: 'tide' }), () => {
      if (s.entire.calls().length >= 5 && vi.getTimerCount() === 1) vi.advanceTimersByTime(100);
    });
    expect(value!.failed).toContainEqual({ repo: 'ada/harbor', where: 'online', text: 'Entire did not answer in 0.1 s' });
  });

  it('says that Brain is not there, and asks neither place', async () => {
    set(['harbor']);
    s.entire.answer({ 'brain path': { code: 1, err: "the entire-brain plugin is not installed; run 'entire plugin install brain' and retry" } });
    expect((await ask()).value).toMatchObject({ brain: false, rows: [], failed: [], asked: { here: 0, online: 0 } });
    expect(asked('brain recall')).toEqual([]);
  });
});

describe('the memories without a search', () => {
  const on = (day: number): object => ({ created_at: '2026-12-' + String(day).padStart(2, '0') + 'T10:00:00Z' });
  const none = { out: { label: 'memories', count: 0 } };
  const first = (query: Partial<MemoryQuery> = {}): Promise<Asked<Memories>> => ask({ q: ' ', ...query });

  it('are the 50 newest of the repository asked for, each once, with how many it has here', async () => {
    set(['harbor', 'kite']);
    s.entire.answer({
      // Brain names a memory under each of its paths.
      ['harbor: ' + tree()]: { out: { count: 4, children: [{ facts: [local(1, on(3)), local(2, on(9))] }, { children: [{ facts: [local(2, on(9)), local(3, { created_at: null }), local(5, on(1))] }] }] } },
      ['kite: ' + tree()]: { out: { count: 60, facts: Array.from({ length: 60 }, (_, i) => local(100 + i, { created_at: new Date(Date.UTC(2026, 11, 8, 0, i)).toISOString() })) } },
      [probe(50)]: items(onlineMemory(4)), [newest(50)]: items(onlineMemory(4, { recordCreatedAt: '2026-12-07T10:00:00Z' }), onlineMemory(2, { recordCreatedAt: '2026-12-09T10:00:00Z' })),
    });
    const { value } = await first({ repo: 'ada/harbor' });
    expect(value!.rows.map((r) => [r.id, r.here, r.online])).toEqual([
      [FACT_ID(2), true, true], [FACT_ID(4), false, true], [FACT_ID(1), true, false], [FACT_ID(5), true, false], [FACT_ID(3), true, false]]);
    expect(value).toMatchObject({ q: '', failed: [], asked: { here: 1, online: 1 }, counts: { 'ada/harbor': 4 }, kinds: ['gotcha'] });
    expect(asked('brain recall')).toEqual([]);
    const one = (await first({ repo: 'ada/kite' })).value!;
    expect([one.rows.length, one.rows[0]!.id, one.rows[49]!.id]).toEqual([50, FACT_ID(159), FACT_ID(110)]);
  });

  it('hand on the filters, and show one without a date last', async () => {
    set();
    s.entire.answer({
      [tree(' --all --kind=gotcha')]: { out: { count: 2, facts: [local(1, { created_at: null }), local(2, { status: 'retracted' })] } }, [probe(51)]: items(onlineMemory(3)),
      [newest(51, '&kind=gotcha')]: items(onlineMemory(3, { status: 'superseded', recordCreatedAt: null, createdAt: null })),
    });
    const { value } = await first({ repo: 'ada/kite', kind: 'gotcha', all: true });
    expect(value!.rows.map((r) => r.id).slice(0, 1)).toEqual([FACT_ID(2)]);
    expect(value!.rows.map((r) => r.status).sort()).toEqual(['active', 'retracted', 'superseded']);
  });

  it('are shown once this computer has answered, and not in pieces before', async () => {
    set(['harbor', 'kite']);
    s.entire.answer({ ['harbor: ' + tree()]: { out: { count: 1, facts: [local(1)] } }, ['kite: ' + tree()]: { out: { count: 1, facts: [local(2)] } }, [probe(50)]: items(onlineMemory(3)), [newest(50)]: items(onlineMemory(3)) });
    let release = (): void => {};
    const held = new Promise<void>((go) => { release = go; });
    vi.spyOn(s.page, 'projects').mockImplementation(async () => { await held; return { ok: true, value: [] }; });
    const look = (): Asked<Memories> => s.page.memories({ q: '' });
    look();
    await until(() => s.page.told.length > 0);
    expect([look().asking, look().value!.rows.length]).toEqual([true, 2]);
    release();
    expect((await s.settled(look)).value!.rows).toHaveLength(3);
    expect(s.page.told).toHaveLength(2);
    // Asked again, the whole list stays until the next whole one: half of it would take the online ones away for a moment.
    expect((await s.settled(() => s.page.memories({ q: '' }, s.page.told.length === 2))).value!.rows).toHaveLength(3);
    expect(s.page.told).toHaveLength(3);
  });

  it('are kept for ten minutes, and asked anew on the owner\'s word', async () => {
    set(['harbor']);
    s.entire.answer({ [tree()]: none });
    vi.useFakeTimers({ toFake: ['Date'] });
    expect((await first()).value!.rows).toEqual([]);
    vi.setSystemTime(Date.now() + 599_000);
    await first();
    expect(asked(tree())).toHaveLength(1);
    vi.setSystemTime(Date.now() + 1000);
    await first();
    expect(asked(tree())).toHaveLength(2);
    await ask({ q: '' }, true);
    expect(asked(tree())).toHaveLength(3);
  });

  it.each<[string, Reply, string]>([
    ['gives no list', { out: [] }, 'no list of memories'], ['refuses', { code: 1, brainErr: 'the store is locked' }, 'the store is locked'],
  ])('name the repository where Brain %s', async (_, reply, text) => {
    set(['harbor', 'kite']);
    s.entire.answer({ ['harbor: ' + tree()]: reply, ['kite: ' + tree()]: { out: { count: 1, facts: [local(1)] } } });
    const { value } = await first();
    expect(value!.failed).toEqual([{ repo: 'ada/harbor', where: 'here', text }]);
    expect(value!.rows).toHaveLength(1);
  });

  it('take a list longer than any other answer of Entire', async () => {
    set(['harbor']);
    s.entire.answer({ [tree()]: { out: { count: 1, facts: [local(1)], filler: 'x'.repeat(9 * 1024 * 1024) } } });
    expect((await first()).value).toMatchObject({ failed: [], rows: [{ id: FACT_ID(1) }] });
  });

  it('end neither each other nor a search, and are not ended by one', async () => {
    set();
    s.entire.answer({ [tree()]: none, [recall('tide')]: facts(local(1)) });
    let release = (): void => {};
    const held = new Promise<void>((go) => { release = go; });
    const projects = vi.spyOn(s.page, 'projects').mockImplementation(async () => { await held; return { ok: true, value: [] }; });
    const looks = [{ q: '', repo: 'ada/harbor' }, { q: 'tide' }, { q: '', repo: 'ada/kite' }].map((query) => () => s.page.memories(query));
    looks.forEach((look) => look());
    await until(() => projects.mock.calls.length === 3);
    release();
    for (const look of looks) expect((await s.settled(look)).trouble).toBeUndefined();
    expect(asked(tree())).toHaveLength(2);
  });

  it('look for no checkouts and no folder of Brain again, also when the owner asks', async () => {
    set(['harbor']);
    s.entire.answer({ [tree()]: none });
    await first({ repo: 'ada/harbor' });
    await ask({ q: '', repo: 'ada/harbor' }, true);
    expect([asked(tree()).length, asked('brain path').length]).toEqual([2, 1]);
    expect(vi.mocked(s.page.repos).mock.calls.map(([again]) => again)).toEqual([false, false]);
  });
});

describe('the repositories whose memories can be opened', () => {
  const at = (day: number): string => '2026-12-0' + String(day) + 'T10:00:00Z';
  const commit = (name: string, days: number[]): void => {
    const run = (args: string[], date = ''): void => void execFileSync('git', ['-C', join(root, name), '-c', 'user.name=ada', '-c', 'user.email=ada@example.com', ...args],
      { env: { PATH: process.env.PATH!, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_COMMITTER_DATE: date }, stdio: 'ignore' });
    mkdirSync(join(root, name), { recursive: true });
    run(['init', '-b', 'main']);
    // The last one on a branch that is not checked out.
    days.forEach((day, i) => {
      if (i > 0) run(['checkout', '-b', 'b' + String(day)]);
      run(['commit', '--allow-empty', '-m', 'x'], at(day));
    });
    if (days.length > 1) run(['checkout', 'main']);
  };
  beforeAll(() => {
    commit('tide', [1, 3]);
    commit('reef', [9]);
    commit('dune', []);
    commit('quay', [5]);
    mkdirSync(join(root, 'cove'));
    connect('tide', 55);
  });
  afterAll(() => rmSync(join(gh, 'ada', 'tide'), { recursive: true }));

  const here = (name: string, day: number | null, online = false): object => ({ repo: 'ada/' + name, here: true, online, at: day === null ? null : Date.parse(at(day)), none: false });
  const away = (name: string): object => ({ repo: 'ada/' + name, here: false, online: true, at: null, none: true });
  const rest = [here('cove', null), here('dune', null)];
  const none = { code: 1, err: "the entire-brain plugin is not installed; run 'entire plugin install brain' and retry" };
  it.each<[string, NodeJS.ProcessEnv, Reply | null, object]>([
    ['here the newest commit first, then those only online by name', {}, null,
      { brain: true, noEgress: false, failed: [], rows: [here('reef', 9), here('tide', 3, true), ...rest, away('harbor'), away('kite')] }],
    ['nothing online with ENTIRE_BRAIN_NO_EGRESS', { ENTIRE_BRAIN_NO_EGRESS: '1' }, null, { brain: true, noEgress: true, failed: [], rows: [here('reef', 9), here('tide', 3), ...rest] }],
    ['none without Brain', {}, none, { brain: false, noEgress: false, failed: [], rows: [] }],
    ['those here, and why Brain cannot say where it is', {}, { code: 1, err: 'broken' },
      { brain: true, noEgress: false, failed: [{ repo: '', where: 'here', text: 'broken' }], rows: [here('reef', 9), here('tide', 3), ...rest] }],
  ])('are %s', async (_, vars, path, expected) => {
    set(['Tide', 'dune', 'reef', 'cove', 'tide'], {}, vars);
    s.entire.answer({ 'brain path': path ?? { out: join(gh, 'ada', 'harbor') } });
    expect((await s.settled(() => s.page.repositories())).value).toEqual({ ...expected, kinds: ['convention', 'decision', 'gotcha', 'invariant', 'preference'] });
    expect(s.entire.asked().filter((a) => a !== 'brain path')).toEqual([]);
  });

  it('are dated by the newest commit of all their checkouts, and offer the kinds that were seen too', async () => {
    set(['tide']);
    vi.mocked(s.page.repos).mockResolvedValue([{ ...checkout('quay'), name: 'ada/tide' }, checkout('tide')]);
    s.entire.answer({ [recall('tide')]: facts(local(1, { kind: 'rejected' })) });
    await ask();
    const { value } = await s.settled(() => s.page.repositories());
    expect([value!.rows[0], value!.kinds]).toEqual([here('tide', 5, true), ['convention', 'decision', 'gotcha', 'invariant', 'preference', 'rejected']]);
  });

  // The files of Brain's `facts` folder with their sizes; null: no such folder; a string: that is not a folder.
  const branch = (bytes: number, name = 'main-1'): Record<string, number> => ({ [name + '/facts.ndjson']: bytes, [name + '/hosted-target.json']: 90 });
  const layouts: Array<[string, Record<string, number> | null | string, boolean]> = [
    ['no-facts', null, true], ['empty-store', { 'store.json': 34, 'vitality.ndjson': 900 }, true], ['one-memory', { 'store.json': 400 }, false],
    ['lost-store', { 'store.json': -1 }, false], ['empty-branches', { ...branch(0), ...branch(0, 'x-2'), 'hosted-target.json': 90, 'taxonomy.json': 1600 }, true],
    ['one-full-branch', { ...branch(0), ...branch(300, 'x-2') }, false], ['branch-without-file', { 'main-1/hosted-target.json': 90 }, false],
    ['only-asked', { 'vitality.ndjson': 900 }, true], ['other-file', { ...branch(0), 'facts.db': 0 }, false], ['no-folder', 'x', false],
  ];
  const lay = (name: string, files: Record<string, number> | null | string): void => {
    const dir = join(gh, 'ada', name);
    mkdirSync(dir, { recursive: true });
    if (typeof files === 'string') writeFileSync(join(dir, 'facts'), files);
    for (const [file, bytes] of Object.entries(typeof files === 'string' ? {} : files ?? {})) {
      mkdirSync(dirname(join(dir, 'facts', file)), { recursive: true });
      if (bytes < 0) symlinkSync(join(dir, 'gone'), join(dir, 'facts', file));
      else writeFileSync(join(dir, 'facts', file), 'x'.repeat(bytes));
    }
  };
  const fromGithub = (name: string): Repo => ({ ...checkout(name), github: true });
  const listed = async (repos: Repo[], again = false): Promise<Repositories['rows']> => {
    // Brain is asked in a checkout that is there.
    vi.mocked(s.page.repos).mockResolvedValue([fromGithub('harbor'), ...repos]);
    if (again) s.page.repositories(true);
    return (await s.settled(() => s.page.repositories())).value!.rows;
  };

  it('say of each whether Brain has none of it here, by the sizes of its files, and not where that is not known', async () => {
    layouts.forEach(([name, files]) => lay(name, files));
    set();
    const rows = await listed([...layouts.map(([name]) => fromGithub(name.toUpperCase())), fromGithub('never-seen'), checkout('not-from-github')]);
    const own = Object.fromEntries(rows.filter((r) => r.here && r.repo !== 'ada/harbor').map((r) => [r.repo.slice(4).toLowerCase(), r.none]));
    expect(own).toEqual({ ...Object.fromEntries(layouts.map(([name, , none]) => [name, none])), 'never-seen': true, 'not-from-github': false });
    layouts.forEach(([name]) => rmSync(join(gh, 'ada', name), { recursive: true }));
  });

  it('know none of it where Brain cannot say where its files are', async () => {
    set();
    s.entire.answer({ 'brain path': { code: 1, err: 'broken' } });
    expect((await listed([fromGithub('never-seen')])).map((r) => r.none)).toEqual([false, false]);
  });

  it('are one where the name begins with a dot, which Brain leaves out as it does capitals, and it opens with those online', async () => {
    mkdirSync(join(root, '.github'));
    connect('github', 56);
    lay('github', { 'store.json': 400 });
    set();
    s.entire.answer({ [tree()]: { out: { label: 'memories', count: 0 } }, [probe(56)]: items(onlineMemory(4)), [newest(56)]: items(onlineMemory(4)) });
    const rows = await listed([fromGithub('.GitHub')]);
    expect(rows.filter((r) => r.repo.toLowerCase().endsWith('github'))).toEqual([{ repo: 'ada/.GitHub', here: true, online: true, at: null, none: false }]);
    expect((await ask({ q: '', repo: 'ada/.GitHub' })).value!.rows).toMatchObject([{ repo: 'ada/.GitHub', id: FACT_ID(4), online: true }]);
    // Where both are here, those online are the one's whose name the folder has.
    const both = await listed([fromGithub('.GitHub'), fromGithub('github')], true);
    expect(both.filter((r) => r.repo.toLowerCase().endsWith('github')).map((r) => [r.repo, r.online])).toEqual([['ada/.GitHub', false], ['ada/github', true]]);
    rmSync(join(gh, 'ada', 'github'), { recursive: true });
  });
});

describe('an opened memory', () => {
  const open = (id: number, repo = 'ada/harbor'): ReturnType<Stand['settled']> => s.settled(() => s.page.memory(FACT_ID(id), repo));

  it('shows what took its place, what it took the place of, its commit, session and review', async () => {
    set(['harbor']);
    s.entire.answer({
      [recall('tide')]: facts(local(2, { text: 'two', superseded_by: FACT_ID(3) })), [probe(50)]: items(onlineMemory(2)), [search(50, 'tide')]: items(),
      [recall('two', '--k 20 --all')]: facts(local(1, { superseded_by: FACT_ID(2) }), local(2, { superseded_by: FACT_ID(3) }), local(9)),
    });
    s.entire.answer({
      [recall('tide')]: facts(local(2, { text: 'two', superseded_by: FACT_ID(3) })),
      [search(50, 'tide')]: items(onlineMemory(2, { text: 'two', supersededBy: FACT_ID(3) })),
      ['/api/v1/brain/repos/' + ID(50) + '/memories?q=two&pageSize=20']: items(onlineMemory(3), onlineMemory(0, { supersededBy: FACT_ID(1) })),
    });
    s.broker = (msg) => (msg.action === 'sessions' ? { handles: { 'session-1': 'tide-writer' } } : { commits: [{ repo: 'Ada/Harbor', sha: SHA(1), title: 'Read the tides', branch: 'feat/tides' }] });
    await ask();
    (s.page as unknown as { kept: Map<string, object> }).kept.set('reviews', { value: { rows: [{ owner: 'ada', repo: 'harbor', number: 7, pr: 107, title: 'Show the tides', branch: 'feat/tides', sessions: [] }] } });
    const { value } = await open(2);
    expect(value).toMatchObject({
      memory: { id: FACT_ID(2), here: true, online: true }, newer: [{ id: FACT_ID(3) }], older: [{ id: FACT_ID(1) }, { id: FACT_ID(0) }],
      title: 'Read the tides', handle: 'tide-writer', review: { owner: 'ada', repo: 'harbor', number: 7, pr: 107, title: 'Show the tides' },
    });
    expect(s.page.told).toContain('memory/ada/harbor/' + FACT_ID(2));
    // Those before and after it can be opened in turn, though no search has shown them.
    expect([(await open(3)).value!.memory.id, (await open(0)).value!.memory.id]).toEqual([FACT_ID(3), FACT_ID(0)]);
  });

  it('does without what nobody can tell, and sends no words that are only here', async () => {
    set(['harbor']);
    s.entire.answer({ [recall('tide')]: facts(local(1, { provenance: [] }), local(2)), [recall('The harbor opens at six', '--k 20 --all')]: { code: 1, out: { status: 500, detail: 'x' } } });
    await ask();
    expect((await open(1)).value).toMatchObject({ newer: [], older: [], title: null, handle: null, review: null });
    // A session and a commit that murmur does not know.
    expect((await open(2)).value).toMatchObject({ title: null, handle: null, review: null });
    expect(s.entire.asked().filter((a) => a.includes('pageSize=20'))).toEqual([]);
  });

  it('asks only online for one of a repository without a checkout here, and stands when that is refused', async () => {
    set(['harbor']);
    s.entire.answer({
      [probe(51)]: items(onlineMemory(7)), [search(51, 'tide')]: items(onlineMemory(7, { text: 'far' })),
      ['/api/v1/brain/repos/' + ID(51) + '/memories?q=far&pageSize=20']: { code: 1, out: { status: 500, detail: 'x' } },
    });
    await ask();
    expect((await open(7, 'ada/kite')).value).toMatchObject({ memory: { here: false, online: true }, newer: [], older: [], unsure: ['online'] });
    expect(asked('brain recall')).toEqual([recall('tide')]);
  });

  it('learns of an online one that it is here too, when it is opened', async () => {
    set(['harbor']);
    s.entire.answer({
      [probe(50)]: items(onlineMemory(7)), [search(50, 'tide')]: items(onlineMemory(7, { text: 'far' })),
      [recall('far', '--k 20 --all')]: facts(local(7)), ['/api/v1/brain/repos/' + ID(50) + '/memories?q=far&pageSize=20']: items(),
    });
    await ask();
    expect((await open(7)).value).toMatchObject({ memory: { here: true, online: true, text: 'far' } });
  });

  it('is not known before a search has shown it', async () => {
    set();
    expect(await open(8)).toMatchObject({ value: null, trouble: { text: 'search for this memory again' } });
  });
});
