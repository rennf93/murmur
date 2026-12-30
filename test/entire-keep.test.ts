import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decideMemory, isOnMemory, memoryDecisionOf } from '../src/entire-keep.js';
import type { MemoryDecision } from '../src/entire-keep.js';
import { localMemory, onlineMemory as readOnline } from '../src/entire-memories.js';
import type { Memories, Memory } from '../src/entire-memories.js';
import type { Opened, Review } from '../src/entire-view.js';
import { FACT_ID, ID, detail, onlineMemory, project, signedIn, signedOut, stand, until } from './fixtures/entire-service.js';
import type { Reply, Stand } from './fixtures/entire-service.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'keep-')));
const REPO = 'ada/harbor';
const ONLINE = '/api/v1/brain/repos/' + ID(50) + '/memories/' + FACT_ID(1);
const RECALL = 'brain recall --json --no-global --k 20 --all -- The harbor opens at six';
const RETRACT = 'brain memories retract ' + FACT_ID(1) + ' --json';
const OF_REVIEW = '/api/v1/brain/repos/' + ID(50) + '/memories?trail=' + ID(2007);
const TEXT = '--path=x.y.z "The harbor"\nopens at @/etc/passwd $(id)';
const REMEMBER = 'brain remember --json --path=project.tides.gotcha --kind=gotcha -- ' + TEXT;
const local = (n: number, more: object = {}): Record<string, unknown> =>
  ({ id: FACT_ID(n), kind: 'gotcha', text: 'The harbor opens at six', status: 'active', paths: ['project.tides.gotcha'], created_at: '2026-12-01T10:00:00Z', ...more });
const REFUSED: Reply = { code: 1, out: { status: 500, detail: 'broken' } };
let s: Stand;

const press = (what: MemoryDecision['do'], at: string[], more: object = {}): MemoryDecision => memoryDecisionOf({ do: what, repo: REPO, id: FACT_ID(1), at, text: TEXT, ...more }) as MemoryDecision;
const writes = (): string[] => s.entire.asked().filter((a) => /^(?:POST|PATCH|DELETE) |^brain (?:remember|memories retract)/.test(a));
const memory = (more: Partial<Memory> = {}): Memory => ({ ...readOnline(onlineMemory(1) as Record<string, unknown>, REPO)[0]!, here: true, ...more });

beforeAll(() => mkdirSync(join(root, 'harbor')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  s = stand(root);
  vi.spyOn(s.page, 'repos').mockResolvedValue([{ dir: join(root, 'harbor'), shared: join(root, 'harbor', '.git'), name: 'Ada/Harbor' }]);
  s.page.brain.learn([memory()], { repo: REPO, id: ID(50), region: 'us' });
  s.entire.answer({
    'project list --json': { out: [project(1, 'ada')] }, 'auth status --json': signedIn, 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } },
    ['POST ' + ONLINE + '/accept']: { out: onlineMemory(1, { accepted: true }) }, ['PATCH ' + ONLINE]: { out: onlineMemory(2, { text: TEXT }) }, ['DELETE ' + ONLINE]: { out: onlineMemory(1, { status: 'retracted' }) },
    [RECALL]: { out: { facts: [local(3), local(1)] } }, [REMEMBER]: { out: local(2, { text: TEXT }) }, [RETRACT]: { out: { id: FACT_ID(1), status: 'retracted', changed: true } },
  });
});
afterEach(() => {
  s.page.stop();
  vi.restoreAllMocks();
});

describe('a decision on a memory', () => {
  it.each<[MemoryDecision['do'], string[], string[]]>([
    ['keep', ['online', 'here'], ['POST ' + ONLINE + '/accept']], ['replace', ['here', 'online'], ['PATCH ' + ONLINE]], ['replace', ['here'], [REMEMBER, RETRACT]],
    ['retract', ['online'], ['DELETE ' + ONLINE]], ['retract', ['here'], [RETRACT]], ['retract', ['here', 'online'], ['DELETE ' + ONLINE, RETRACT]],
  ])('goes only where the window said it is, online first: %s %j', async (what, at, asked) => {
    expect(await decideMemory(s.page, press(what, at))).toEqual({ ok: true });
    expect(writes()).toEqual(asked);
    for (const { args, cwd, input } of s.entire.calls()) {
      if (args[0] === 'brain') expect(cwd).toBe(join(root, 'harbor'));
      if (args.includes('PATCH')) expect([args.slice(0, 3), JSON.parse(input)]).toEqual([['api', '--jurisdiction', 'us'], { text: TEXT }]);
    }
  });

  it('leaves it to Brain to say what kind it is when it has one that cannot be named', async () => {
    s.entire.answer({ [RECALL]: { out: { facts: [local(1, { kind: 'rejected', paths: ['project.tides.gotcha', 7, '--global'] })] } }, ['brain remember --json --path=project.tides.gotcha -- ' + TEXT]: { out: local(2) } });
    expect(await decideMemory(s.page, press('replace', ['here']))).toEqual({ ok: true });
  });

  it.each<[string, MemoryDecision['do'], string[], Record<string, Reply>, object, number]>([
    ['nobody is signed in', 'retract', ['online', 'here'], { ['DELETE ' + ONLINE]: { code: 1, err: 'no login' }, 'auth status --json': signedOut }, { why: 'signed-out' }, 1],
    ['Entire refuses', 'keep', ['online'], { ['POST ' + ONLINE + '/accept']: { code: 1, out: { status: 409, detail: 'not active' } } }, { why: 'refused', text: 'not active', status: 409 }, 1],
    ['Entire breaks off', 'replace', ['online'], { ['PATCH ' + ONLINE]: REFUSED }, { why: 'refused', unsure: true }, 1],
    ['Entire does not name the new one', 'replace', ['online'], { ['PATCH ' + ONLINE]: { out: {} } }, { why: 'unknown', unsure: true }, 1],
    ['Entire takes the text for the same', 'replace', ['online'], { ['PATCH ' + ONLINE]: { out: onlineMemory(1) } }, { why: 'refused', text: 'Entire sees no difference between the two texts' }, 1],
    ['the second half fails', 'retract', ['online', 'here'], { [RETRACT]: { code: 1, brainErr: 'no memory ' + FACT_ID(1) } }, { why: 'refused', half: 'online', text: 'no memory ' + FACT_ID(1) }, 2],
    ['Brain fails', 'retract', ['here'], { [RETRACT]: { code: 1, brainErr: 'locked' } }, { why: 'refused', text: 'locked' }, 1],
    ['Brain cannot be asked how it is filed', 'replace', ['here'], { [RECALL]: { code: 1, brainErr: 'locked' } }, { why: 'refused', text: 'locked' }, 0],
    ['Brain has it no more', 'replace', ['here'], { [RECALL]: { out: { facts: [local(3)] } } }, { why: 'refused', text: 'Brain did not find it among its active memories on this computer' }, 0],
    ['it is replaced here already', 'replace', ['here'], { [RECALL]: { out: { facts: [local(1, { status: 'superseded' })] } } }, { why: 'refused' }, 0],
    ['Brain files it nowhere', 'replace', ['here'], { [RECALL]: { out: { facts: [local(1, { paths: ['Not a path'] })] } } }, { why: 'refused' }, 0],
    ['the new text is not taken', 'replace', ['here'], { [REMEMBER]: { code: 1, brainErr: 'disk full' } }, { why: 'refused', text: 'disk full' }, 1],
    ['Brain does not name the new one', 'replace', ['here'], { [REMEMBER]: { out: {} } }, { why: 'unknown', unsure: true }, 1],
    // Its id comes from its words: taking the old one back would take the new one back.
    ['Brain takes the text for the same', 'replace', ['here'], { [REMEMBER]: { out: local(1) } }, { why: 'refused', text: 'Brain sees no difference between the two texts' }, 1],
    ['the old one stays', 'replace', ['here'], { [RETRACT]: { code: 1, brainErr: 'locked' } }, { why: 'refused', half: 'new', text: 'locked' }, 2],
  ])('says so when %s', async (_, what, at, replies, expected, sent) => {
    s.entire.answer(replies);
    const done = await decideMemory(s.page, press(what, at));
    expect(done).toMatchObject({ ok: false, ...expected });
    expect('half' in done).toBe('half' in expected);
    expect('unsure' in done).toBe('unsure' in expected);
    expect(writes()).toHaveLength(sent);
  });

  it.each<[string, MemoryDecision['do'], object]>([['a region that is none', 'keep', {}], ['a region that is none', 'replace', {}], ['a region that is none', 'retract', {}], ['a repository no answer has shown', 'retract', { repo: 'ada/kite' }]])(
    'never goes to the home region for %s: %s', async (_, what, more) => {
      s = stand(root);
      s.entire.answer({ 'project list --json': { out: [{ ...project(1, 'ada'), region: 'moon' }] } });
      s.page.brain.learn([memory()], { repo: REPO, id: ID(50), region: undefined });
      expect(await decideMemory(s.page, press(what, ['online', 'here'], more))).toEqual({ ok: false, why: 'unknown', text: 'it is not known in which region of Entire its memories are' });
      expect(writes()).toEqual([]);
    });

  it('is not made here without a checkout, nor a new text for one nobody has seen', async () => {
    expect(await decideMemory(s.page, press('replace', ['here'], { id: FACT_ID(9) }))).toMatchObject({ ok: false, text: 'search for this memory again' });
    vi.mocked(s.page.repos).mockResolvedValue([]);
    expect(await decideMemory(s.page, press('retract', ['here']))).toMatchObject({ ok: false, text: 'no checkout of ada/harbor is known on this computer' });
    expect(writes()).toEqual([]);
  });

  it('needs no more than its id to be taken back here, so a restart of the dashboard is no hindrance', async () => {
    const retract = 'brain memories retract ' + FACT_ID(9) + ' --json';
    s.entire.answer({ [retract]: { out: { id: FACT_ID(9), status: 'retracted', changed: true } } });
    expect(await decideMemory(s.page, press('retract', ['here'], { id: FACT_ID(9) }))).toEqual({ ok: true });
    expect(writes()).toEqual([retract]);
  });

  it('is taken once, however often it is pressed', async () => {
    const [first, second] = await Promise.all([decideMemory(s.page, press('retract', ['online'])), decideMemory(s.page, press('keep', ['online'], { repo: 'Ada/Harbor' }))]);
    expect([first, second]).toMatchObject([{ ok: true }, { ok: false, why: 'busy' }]);
    expect(writes()).toHaveLength(1);
    expect(await decideMemory(s.page, press('keep', ['online']))).toEqual({ ok: true });
  });
});

describe('after a decision', () => {
  const SEARCH = 'brain recall --json --no-global --k 5 -- harbor';
  const look = (): Promise<{ value: Memories | null }> => s.settled(() => s.page.memories({ q: 'harbor' }));
  const states = (rows: Memory[]): unknown[] => rows.map((m) => [m.id, m.status, m.next, m.kept]);
  beforeEach(() => {
    s.entire.answer({ 'brain path': { out: join(root, 'data', 'repos', 'gh', 'ada', 'harbor') }, [SEARCH]: { out: { facts: [local(1), local(3)] } }, '/api/v1/trails/gh/ada/harbor/7': { out: detail(7) },
      [OF_REVIEW]: { out: { items: [onlineMemory(1), onlineMemory(3)] } } });
  });

  it.each<[MemoryDecision['do'], string[], unknown[]]>([
    ['keep', ['online'], [[FACT_ID(1), 'active', null, true]]], ['replace', ['online'], [[FACT_ID(2), 'active', null, false], [FACT_ID(1), 'superseded', FACT_ID(2), false]]],
    ['replace', ['here'], [[FACT_ID(2), 'active', null, false], [FACT_ID(1), 'retracted', null, false]]], ['retract', ['online', 'here'], [[FACT_ID(1), 'retracted', null, false]]],
  ])('every answer that shows it says what became of it: %s %j', async (what, at, became) => {
    await look();
    await s.settled(() => s.page.review('ada', 'harbor', 7));
    await s.settled(() => s.page.memory(FACT_ID(1), REPO));
    await s.settled(() => s.page.reviews());
    s.page.told.length = 0;
    const asked = s.entire.calls().length;
    await decideMemory(s.page, press(what, at));
    const other = [FACT_ID(3), 'active', null, false];
    expect(states((await look()).value!.rows)).toEqual([...became, other]);
    const { memories } = s.page.review('ada', 'harbor', 7).value as Review;
    expect(states((memories as { list: Memory[] }).list)).toEqual([...became, other]);
    expect([...new Set(s.page.told)].sort()).toEqual(['memories', 'memory/ada/harbor/' + FACT_ID(1), 'review/ada/harbor/7']);
    // Neither the search nor the review was asked again for it.
    expect(s.entire.asked().slice(asked).filter((a) => a === SEARCH || a.includes('/trails/'))).toEqual([]);
    expect(s.page.memory(FACT_ID(1), REPO).asking).toBe(true);
  });

  it('a new text that is another memory already is listed once', async () => {
    s.entire.answer({ [SEARCH]: { out: { facts: [local(1), local(2, { text: TEXT })] } } });
    await look();
    await decideMemory(s.page, press('replace', ['online']));
    expect(states((await look()).value!.rows)).toEqual([[FACT_ID(1), 'superseded', FACT_ID(2), false], [FACT_ID(2), 'active', null, false]]);
  });

  it('a new search does not bring back what this computer still has as it was, unless it was written down once more', async () => {
    await look();
    await decideMemory(s.page, press('retract', ['online']));
    const again = async (): Promise<unknown[]> => {
      s.page.memories({ q: 'harbor' }, true);
      return (await look()).value!.rows.map((m) => m.id);
    };
    expect(await again()).toEqual([FACT_ID(3)]);
    s.entire.answer({ [SEARCH]: { out: { facts: [local(1, { updated_at: new Date(Date.now() + 1000).toISOString() }), local(3)] } } });
    expect(await again()).toEqual([FACT_ID(1), FACT_ID(3)]);
  });

  it('an answer that was asked for before it is asked for again', async () => {
    let go = (): void => {};
    const held = new Promise<void>((release) => { go = release; });
    s.broker = async (msg) => (msg.action === 'list' ? held.then(() => ({ commits: [] })) : { peers: [], commits: [], handles: {} });
    s.page.review('ada', 'harbor', 7);
    await until(() => s.entire.asked().includes(OF_REVIEW));
    await decideMemory(s.page, press('retract', ['online']));
    s.entire.answer({ [OF_REVIEW]: { out: { items: [onlineMemory(1, { status: 'retracted' })] } } });
    go();
    const { value } = await s.settled(() => s.page.review('ada', 'harbor', 7));
    expect(states((value!.memories as { list: Memory[] }).list)).toEqual([[FACT_ID(1), 'retracted', null, false]]);
  });
});

describe('an opened memory', () => {
  const open = (): Promise<{ value: Opened | null }> => s.settled(() => s.page.memory(FACT_ID(1), REPO));
  const PROBE = '/api/v1/brain/repos/' + ID(50) + '/memories?pageSize=1';
  const some: Reply = { out: { items: [onlineMemory(5)] } };
  const NO_BRAIN: Reply = { code: 1, err: 'the entire-brain plugin is not installed' };
  it.each<[string, boolean, Record<string, Reply>, object, { repo?: string; region?: undefined }?, NodeJS.ProcessEnv?]>([
    ['it is online too, which no search had shown', true, { [PROBE]: some, [ONLINE]: { out: onlineMemory(1) } }, { memory: { here: true, online: true }, unsure: [] }],
    ['it is not online', true, { [PROBE]: some, [ONLINE]: { code: 1, out: { status: 404, detail: 'x' } } }, { memory: { online: false }, unsure: [] }],
    ['nothing of its repository is online', true, { [PROBE]: { out: { items: [] } } }, { memory: { online: false }, unsure: [] }],
    ['Entire does not say', true, { [PROBE]: some, [ONLINE]: REFUSED }, { memory: { online: false }, unsure: ['online'] }],
    ['Entire cannot be asked for the repository', true, { [PROBE]: REFUSED, [ONLINE]: REFUSED }, { unsure: ['online'] }],
    ['Brain does not say', false, { [RECALL]: { code: 1, brainErr: 'locked' } }, { memory: { here: false, online: true }, unsure: ['here'] }],
    ['there is no Brain here', false, { 'brain path': NO_BRAIN, [RECALL]: NO_BRAIN }, { memory: { here: false, online: true }, unsure: [] }],
    ['its region is not known', true, { [PROBE]: some, [ONLINE]: { out: onlineMemory(1) }, 'project list --json': { out: [] } }, { memory: { online: false }, unsure: ['online'] }, { region: undefined }],
    ['its repository is not connected', true, {}, { memory: { online: false }, unsure: [] }, { repo: 'ada/kite' }],
    ['nothing may leave this computer', true, { [PROBE]: some, [ONLINE]: { out: onlineMemory(1) } }, { memory: { online: false }, unsure: [] }, {}, { ENTIRE_BRAIN_NO_EGRESS: '1' }],
  ])('says where it is, and where that is not known: %s', async (_, isHere, replies, expected, place = {}, vars = {}) => {
    s = stand(root, {}, vars);
    vi.spyOn(s.page, 'repos').mockResolvedValue([{ dir: join(root, 'harbor'), shared: join(root, 'harbor', '.git'), name: 'Ada/Harbor' }]);
    s.entire.answer({ 'project list --json': { out: [project(1, 'ada')] }, 'auth status --json': signedIn, 'brain path': { out: join(root, 'data', 'repos', 'gh', 'ada', 'harbor') }, [RECALL]: { out: { facts: isHere ? [local(1)] : [] } }, ...replies });
    s.page.brain.learn([isHere ? localMemory(local(1), REPO)[0]! : memory({ here: false })], { repo: REPO, id: ID(50), region: 'us', ...place });
    expect((await open()).value).toMatchObject(expected);
    // The words of one that is only here stay here.
    if (isHere) expect(s.entire.asked().filter((a) => a.includes('memories?q='))).toEqual([]);
    // Nor is it asked for where nothing is online.
    if ((replies[PROBE]?.out as { items?: object[] } | undefined)?.items?.length !== 1) expect(s.entire.asked().filter((a) => a === ONLINE)).toHaveLength(replies[PROBE] === REFUSED ? 1 : 0);
  });

  it('is what Entire says now, and keeps where else it was found', async () => {
    s.page.brain.learn([memory({ here: false })], { repo: REPO, id: ID(50), region: 'us' });
    s.entire.answer({ 'brain path': NO_BRAIN, ['/api/v1/brain/repos/' + ID(50) + '/memories?q=The+harbor+opens+at+six&pageSize=20']: { out: { items: [onlineMemory(1, { status: 'retracted' })] } } });
    expect((await open()).value).toMatchObject({ memory: { status: 'retracted', here: true, online: true } });
  });

  it('can be one that only a review has shown', async () => {
    s.entire.answer({ '/api/v1/trails/gh/ada/harbor/7': { out: detail(7) }, [OF_REVIEW]: { out: { items: [onlineMemory(3)] } } });
    expect((await s.settled(() => s.page.memory(FACT_ID(3), REPO))).trouble).toMatchObject({ text: 'search for this memory again' });
    await s.settled(() => s.page.review('ada', 'harbor', 7));
    s.page.memory(FACT_ID(3), REPO, true);
    expect((await s.settled(() => s.page.memory(FACT_ID(3), REPO))).value).toMatchObject({ memory: { id: FACT_ID(3), online: true } });
  });
});

describe('what is asked for a memory', () => {
  const whole = { do: 'retract', repo: REPO, id: FACT_ID(1), at: ['here'] };
  it.each<[string, unknown]>([
    ['nothing', null], ['no such decision', { ...whole, do: 'edit' }], ['no repository', { ...whole, repo: '../x' }], ['a repository that is a number', { ...whole, repo: 7 }], ['no memory', { ...whole, id: 'fact:1' }],
    ['no id', { ...whole, id: null }], ['no place', { ...whole, at: [] }], ['places that are none', { ...whole, at: 'here' }], ['to keep one that is only here', { ...whole, do: 'keep' }],
    ['to replace it with nothing', { ...whole, do: 'replace', text: ' \n' }], ['a text that is too long', { ...whole, do: 'replace', text: '\u00e9'.repeat(8193) }], ['a text no command takes', { ...whole, do: 'replace', text: 'a\0b' }],
  ])('is refused in words when it is %s', (_, body) => {
    expect(memoryDecisionOf(body)).toEqual(expect.any(String));
  });

  it('is told from a decision on a review', () => {
    expect([{ do: 'keep' }, { do: 'replace' }, { do: 'retract' }, { do: 'approve' }, {}, null].map(isOnMemory)).toEqual([true, true, true, false, false, false]);
  });
});
