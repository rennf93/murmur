import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeOf, takenAlong } from '../src/entire-view.js';
import type { Asked, Review, ReviewRow, Reviews } from '../src/entire-view.js';
import { ACCOUNT, DAY, FACT_ID, ID, SHA, ago, approvals, detail, entirePage, fakeService, gate, listPath, onlineMemory, project, settled, signedIn, signedOut, trail, until } from './fixtures/entire-service.js';
import type { Reply } from './fixtures/entire-service.js';
import { fromChild, newRepo } from './fixtures/tools.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mev-')));
const checkout = join(root, 'harbor');
let n = 0;
let entire: ReturnType<typeof fakeService>;
let page: ReturnType<typeof entirePage>;
let broker: (msg: Record<string, unknown>) => unknown;

const NONE = { why: 'refused', text: 'not found' };
const AT = '/api/v1/repos/' + ID(50);
const REVIEW = '/api/v1/trails/gh/ada/harbor/7';
const STACK = AT + '/changes/7/stack';
const FINDINGS = AT + '/changes/7/reviews/comments?include_dismissed=true';
const MEMORIES = '/api/v1/brain/repos/' + ID(50) + '/memories?trail=' + ID(2007);
const SESSIONS = AT + '/sessions?branch=feat%2Ftides&limit=20';
const OUTGOING = 'checkpoint list --outgoing --json';
const madeBy = (sha: number, sessions: string[], more: object = {}): object =>
  ({ repo: 'ada/harbor', sha: SHA(sha), title: 'Work ' + String(sha), at: 1, branch: 'feat/tides', checkpoint: 'cp' + String(sha), sessions, threads: [], ...more });

beforeAll(() => newRepo(checkout, 'https://github.com/Ada/Harbor.git'));
beforeEach(() => {
  const bin = join(root, 'bin' + String(n += 1));
  mkdirSync(bin);
  entire = fakeService(bin);
  entire.answer({ 'project list --json': { out: [project(1, 'ada')] }, 'auth status --json': signedIn, [listPath(1)]: { out: { items: [trail(7)] } }, [REVIEW]: { out: detail(7) } });
  broker = (msg) => (msg.type === 'status' ? { peers: [{ cwd: checkout, machine: hostname(), lastActivityAgeMs: 1 }] } : { commits: [], handles: {} });
  page = entirePage(bin, root, { request: async <T>(msg: object) => broker(msg as Record<string, unknown>) as T });
});
afterEach(() => {
  page.stop();
  vi.useRealTimers();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Group = ReviewRow['group'];
const both: Group[] = ['quiet', 'updates'];
// `groups`: those that are open on the page.
const reviews = (...groups: Group[]): Promise<Asked<Reviews>> => settled(page, () => page.reviews(false, groups));
const review = (): Promise<Asked<Review>> => settled(page, () => page.review('ada', 'harbor', 7));

describe('the open reviews', () => {
  it('come after an empty first answer, sorted into what moves, what is quiet and what only updates', async () => {
    entire.answer({ [listPath(1)]: { out: { items: [
      trail(1, { branch: 'dependabot/npm/x', lastActivityAt: ago(DAY / 2) }), trail(2, { lastActivityAt: ago(15 * DAY) }), trail(7), trail(3, { status: 'closed' }), trail(4, { number: null }),
      trail(5, { repository: '../x' }), trail(6, { branch: 'renovate/y', lastActivityAt: null, updatedAt: ago(20 * DAY), ghPrId: undefined, readiness: 'new', hasCodeChanges: false, mergeability: null }),
      trail(8, { lastActivityAt: 'never', updatedAt: undefined, readiness: 'none', repositoryId: 'x' }),
    ] } } });
    expect(page.reviews()).toEqual({ value: null, at: null, asking: true });
    const { value, at } = await reviews();
    expect(at).toBeGreaterThan(0);
    expect(value!.rows.map((r) => [r.number, r.group])).toEqual([[1, 'updates'], [7, 'progress'], [2, 'quiet'], [6, 'updates'], [8, 'quiet']]);
    expect(value!.rows.map((r) => r.approval)).toEqual([null, true, null, null, null]);
    expect(value!.rows[1]).toEqual({
      owner: 'ada', repo: 'harbor', number: 7, pr: 107, title: 'Show the tides', branch: 'feat/tides', code: true, readiness: 'in_review', conflict: 'clean', at: expect.any(Number) as number,
      author: null, group: 'progress', approval: true, sessions: [],
    });
    expect(value!.rows[3]).toMatchObject({ pr: null, readiness: 'unknown', conflict: 'unknown', code: false });
    // With the list, with what those in progress add, and with the sessions.
    expect(page.told).toEqual(['reviews', 'reviews', 'reviews']);
  });

  it('are read page by page, and end where a page repeats without end', async () => {
    entire.answer({ [listPath(1)]: { out: { items: [trail(7)], nextPageToken: 'b' } }, [listPath(1, '&pageToken=b')]: { out: { items: [trail(8, { lastActivityAt: ago(20 * DAY) })], nextPageToken: 'b' } } });
    expect((await reviews()).value!.rows).toHaveLength(10);
  });

  describe('are looked at one by one', () => {
    const at = '/api/v1/trails/gh/ada/harbor/';
    const old = (days: number): string => ago(days * DAY);
    // In the order they are looked at: what moves, what is quiet, what only updates.
    const list = [trail(1), trail(2, { lastActivityAt: old(20) }), trail(3, { lastActivityAt: old(30) }), trail(4, { branch: 'dependabot/x', lastActivityAt: ago(1000) })];
    const four = { [listPath(1)]: { out: { items: list } }, ...Object.fromEntries([1, 2, 3, 4].map((i) => [at + String(i), { out: detail(i) }])) };
    const wanted = (r: Asked<Reviews>): Record<number, boolean | null> => Object.fromEntries(r.value!.rows.map((row) => [row.number, row.approval]));
    const looks = (): number[] => entire.asked().filter((a) => a.startsWith(at)).map((a) => Number(a.slice(at.length))).sort();
    beforeEach(() => entire.answer(four));

    it('those in progress at once, a group once it is open, and what is not looked at is not known to need nobody', async () => {
      expect([wanted(await reviews()), looks()]).toEqual([{ 1: true, 2: null, 3: null, 4: null }, [1]]);
      expect(page.reviews(false, ['quiet']).asking).toBe(true);
      // Somebody who has not opened it waits for nothing.
      expect(page.reviews().asking).toBe(false);
      expect([wanted(await reviews('quiet')), looks()]).toEqual([{ 1: true, 2: true, 3: true, 4: null }, [1, 2, 3]]);
      expect([wanted(await reviews(...both)), looks()]).toEqual([{ 1: true, 2: true, 3: true, 4: true }, [1, 2, 3, 4]]);
      // Shut again, what was found stays.
      expect([wanted(await reviews()), looks()]).toEqual([{ 1: true, 2: true, 3: true, 4: true }, [1, 2, 3, 4]]);
    });

    it('and what a shut group was found to be is no longer known after an hour', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      await reviews(...both);
      vi.setSystemTime(Date.now() + 3_599_000);
      expect([wanted(await reviews()), looks()]).toEqual([{ 1: true, 2: true, 3: true, 4: true }, [1, 1, 2, 3, 4]]);
      vi.setSystemTime(Date.now() + 1000);
      expect([wanted(await reviews()), looks()]).toEqual([{ 1: true, 2: null, 3: null, 4: null }, [1, 1, 2, 3, 4]]);
    });

    it('not at once again those that failed in a round of over a minute', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      const no = { code: 1, out: { status: 500, detail: 'x' } };
      entire.answer({ [at + '2']: no, [at + '3']: no });
      await reviews();
      const slow = (): Promise<string> => {
        vi.setSystemTime(Date.now() + 61_000);
        return Promise.resolve(ACCOUNT);
      };
      vi.spyOn(page, 'account').mockImplementationOnce(slow).mockImplementationOnce(slow);
      expect(wanted(await reviews('quiet'))).toEqual({ 1: true, 2: null, 3: null, 4: null });
      // The list was due by then, and with it the one in progress.
      expect(looks()).toEqual([1, 1, 2, 3]);
    });

    it('so many of a group, and one that cannot be asked again after a minute', async () => {
      page.stop();
      page = entirePage(join(root, 'bin' + String(n)), root, { lookMax: 1 });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      entire.answer({ [at + '2']: { code: 1, out: { status: 500, detail: 'x' } } });
      expect(wanted(await reviews('quiet'))).toEqual({ 1: true, 2: null, 3: null, 4: null });
      entire.answer(four);
      expect([wanted(await reviews('quiet')), looks()]).toEqual([{ 1: true, 2: null, 3: null, 4: null }, [1, 2]]);
      vi.setSystemTime(Date.now() + 60_000);
      expect(wanted(await reviews('quiet'))).toEqual({ 1: true, 2: true, 3: null, 4: null });
    });

    it.each<[string, number, boolean, object, number[]]>([
      ['those in progress each time', 0, true, {}, [1]], ['one that has changed since', 0, true, { [listPath(1)]: { out: { items: [list[0], trail(2, { lastActivityAt: old(19) }), ...list.slice(2)] } } }, [1, 2]],
      ['all after an hour', 3_600_000, true, {}, [1, 2, 3, 4]], ['all when the owner asks', 0, false, {}, [1, 2, 3, 4]],
    ])('and again only when it can differ: %s', async (_, later, look, replies, again) => {
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
      expect(wanted(await reviews(...both))).toEqual({ 1: true, 2: true, 3: true, 4: true });
      const before = looks().length;
      entire.answer({ ...replies, ...Object.fromEntries([1, 2, 3, 4].map((i) => [at + String(i), { out: detail(i, { ready_for_review: false }) }])) });
      vi.setSystemTime(Date.now() + Math.max(later, 60_000));
      // Until the new answer the old one stands.
      if (!look) expect(wanted(page.reviews(true, both))).toEqual({ 1: true, 2: true, 3: true, 4: true });
      const after = await reviews(...both);
      expect(looks().slice(before).length).toBe(again.length);
      expect(wanted(after)).toEqual(Object.fromEntries([1, 2, 3, 4].map((i) => [i, !again.includes(i)])));
    });

    it('and on the owner\'s word what is open and what was said to wait for an approval, each once', async () => {
      entire.answer({ [at + '3']: { out: detail(3, { ready_for_review: false }) } });
      expect(wanted(await reviews(...both))).toEqual({ 1: true, 2: true, 3: false, 4: true });
      entire.answer({ [at + '2']: { out: detail(2, { ready_for_review: false }) } });
      page.reviews(true, ['updates']);
      expect(wanted(await reviews('updates'))).toEqual({ 1: true, 2: false, 3: false, 4: true });
      expect(looks()).toEqual([1, 1, 2, 2, 3, 4, 4]);
      // It waits no longer, so it is not asked about again.
      page.reviews(true);
      await reviews();
      expect(looks()).toEqual([1, 1, 1, 2, 2, 3, 4, 4, 4]);
    });

    it('and on the owner\'s word also while the list is still being asked for', async () => {
      await reviews(...both);
      entire.answer({ [at + '2']: { out: detail(2, { ready_for_review: false }) } });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
      const looked = page.told.length;
      // The list comes only when the word was given and what it asks for is there.
      vi.spyOn(page, 'account').mockImplementationOnce(async () => {
        await until(() => page.told.length > looked + 1);
        return ACCOUNT;
      });
      expect(page.reviews().asking).toBe(true);
      page.reviews(true);
      expect(wanted(await reviews())).toEqual({ 1: true, 2: false, 3: true, 4: true });
      expect(looks()).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    });

    it('and says that it is asking until those are there too', async () => {
      await reviews(...both);
      entire.answer({ [at + '2']: { hang: true } });
      const told = page.told.length;
      page.reviews(true);
      // The list, the one in progress, the update, and the list with all it waits for.
      await until(() => page.told.length === told + 4);
      expect(page.reviews().asking).toBe(true);
    });

    it('and after a decision that one alone', async () => {
      await reviews(...both);
      const before = looks().length;
      entire.answer({ [at + '3']: { out: detail(3, { ready_for_review: false }) } });
      page.renew('Ada', 'harbor', 3, true);
      expect(wanted(await reviews(...both))).toEqual({ 1: true, 2: true, 3: false, 4: true });
      expect(looks()).toHaveLength(before + 2);
    });

    it('and once more where the decision came while it was being asked', async () => {
      entire.answer({ 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } } });
      page.review('ada', 'harbor', 7);
      page.renew('ada', 'harbor', 7, false);
      await review();
      expect(entire.asked().filter((a) => a === REVIEW)).toHaveLength(2);
    });
  });

  it('name who made a change that is not the owner\'s', async () => {
    entire.answer({ [listPath(1)]: { out: { items: [trail(7, {}, { authorAccountId: ID(901), author: { login: 'bob' } }), trail(8, {}, { author: { login: 'ada' } })] } } });
    expect((await reviews()).value!.rows.map((r) => r.author).sort()).toEqual(['bob', null]);
  });

  it('name the sessions that work on one, whatever the broker says', async () => {
    const asked: unknown[] = [];
    broker = (msg) => {
      asked.push(msg);
      return { commits: [madeBy(1, ['tide-writer']), madeBy(2, ['tide-writer', 'reviewer'])] };
    };
    expect((await reviews()).value!.rows[0]!.sessions).toEqual(['tide-writer', 'reviewer']);
    expect(asked).toEqual([{ type: 'commits', action: 'list', repo: 'ada/harbor', branch: 'feat/tides' }]);
    broker = () => { throw new Error('the broker is not running'); };
    page.reviews(true);
    expect((await reviews()).value!.rows[0]!.sessions).toEqual([]);
  });

  it('name them for a quiet one too, are complete only when the broker has answered, and keep them until it answers again', async () => {
    entire.answer({ [listPath(1)]: { out: { items: [trail(7), trail(8, { branch: 'feat/boats', lastActivityAt: ago(15 * DAY) })] } }, '/api/v1/trails/gh/ada/harbor/8': { out: detail(8) } });
    let go = (): void => {};
    const hold = (): Promise<void> => new Promise((release) => { go = release; });
    let held = hold();
    broker = (msg) => (msg.action === 'list' ? held.then(() => ({ commits: [madeBy(1, ['on ' + String(msg.branch)])] })) : { peers: [], commits: [], handles: {} });
    await fromChild(() => expect(page.reviews().value?.rows.map((r) => r.approval)).toEqual([true, null]));
    await new Promise((next) => setImmediate(next));
    expect(page.reviews().asking).toBe(true);
    go();
    const named = [['on feat/tides'], ['on feat/boats']];
    const { value } = await reviews();
    expect(value!.rows.map((r) => r.sessions)).toEqual(named);
    held = hold();
    const told = page.told.length;
    page.reviews(true);
    await fromChild(() => expect(page.told.length).toBeGreaterThan(told));
    expect([page.reviews().asking, page.reviews().value!.rows.map((r) => r.sessions)]).toEqual([true, named]);
    go();
    await reviews();
  });

  it.each<[string, Parameters<typeof detail> | null, boolean | null]>([
    ['nothing but an approval is missing', [7], true],
    ['a gate that does not block fails too', [7, {}, {}, { gates: [approvals('pending', 0), gate('tests', 'failed', { blocking: false })] }], true],
    ['a check still runs', [7, {}, {}, { gates: [approvals('pending', 0), gate('checks', 'pending')] }], false],
    ['only a check fails', [7, {}, {}, { gates: [approvals('passed', 1), gate('checks', 'failed')] }], false],
    ['it would merge by itself then', [7, { auto_merge: { enabled: true } }], true],
    ['it is a draft', [7, { ready_for_review: false }], false],
    ['it has a conflict', [7, {}, {}, { conflict_status: 'conflicting' }], false],
    ['this account may not approve', [7, {}, { approve: { state: 'unavailable', reason: 'no_push' } }], false],
    ['the review cannot be read', null, null],
    ['the review has no commit named', [7, { head_sha: undefined }], null],
  ])('want an approval, or not, or it is not known, when %s', async (_, args, wanted) => {
    entire.answer({ [REVIEW]: args === null ? { code: 1, out: { status: 500, detail: 'x' } } : { out: detail(...args) } });
    expect((await reviews()).value!.rows[0]!.approval).toBe(wanted);
  });

  it('want an approval or not is not known where Entire does not say where the repository is', async () => {
    entire.answer({ [listPath(1)]: { out: { items: [trail(7, { repositoryId: null })] } }, 'repo view gh/ada/harbor --json': { code: 1, out: { status: 404, detail: 'x' } } });
    expect((await reviews()).value!.rows[0]!.approval).toBeNull();
    expect(entire.asked()).not.toContain(REVIEW);
  });

  it('come from every project, and one that fails is named', async () => {
    entire.answer({
      'project list --json': { out: [project(1, 'ada'), project(2, 'bay'), project(3, 'cape'), { id: 'no', name: 'x' }, { ...project(4, 'x'), reference: null, name: 'not a name' }] },
      [listPath(2)]: { code: 1, out: { status: 403, detail: 'no read access' } }, [listPath(3)]: { out: { items: 'x' } },
    });
    const { value, trouble } = await reviews();
    expect(trouble).toBeUndefined();
    expect(value!.rows).toHaveLength(1);
    expect(value!.failed.sort((a, b) => a.project.localeCompare(b.project))).toEqual([{ project: 'bay', text: 'no read access' }, { project: 'cape', text: 'no list of reviews' }]);
  });

  it('are none without a project', async () => {
    entire.answer({ 'project list --json': { out: [] } });
    expect((await reviews()).value).toEqual({ rows: [], failed: [] });
  });

  it.each<[string, object, object]>([
    ['nobody is signed in', { 'project list --json': { code: 1, err: 'not logged in' }, 'auth status --json': signedOut }, { why: 'signed-out' }],
    ['the projects are no list', { 'project list --json': { out: {} } }, { why: 'unknown', text: 'no list of projects' }],
    ['every project fails', { [listPath(1)]: { code: 1, out: { status: 404, detail: 'not found' } } }, NONE],
  ])('say why there are none when %s', async (_, replies, trouble) => {
    entire.answer(replies as never);
    expect(await reviews()).toMatchObject({ value: null, at: null, trouble });
  });
});

describe('an answer', () => {
  it('is kept for a minute, and with its age when the next try fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const first = await reviews();
    const asked = entire.calls().length;
    vi.setSystemTime(Date.now() + 59_000);
    expect(page.reviews()).toEqual(first);
    expect(entire.calls()).toHaveLength(asked);
    entire.answer({ [listPath(1)]: { code: 1, out: { status: 404, detail: 'not found' } } });
    vi.setSystemTime(Date.now() + 1000);
    expect(page.reviews()).toEqual({ ...first, asking: true });
    expect(await reviews()).toEqual({ ...first, trouble: NONE });
    // Not again before another minute, or the owner asks.
    expect(page.reviews().asking).toBe(false);
    entire.answer({ [listPath(1)]: { out: { items: [] } } });
    page.reviews(true);
    expect(await reviews()).toEqual({ value: { rows: [], failed: [] }, at: Date.now(), asking: false });
  });

  it('is asked for once, however many pages look', async () => {
    page.reviews(true);
    page.reviews(true);
    await reviews();
    expect(entire.asked().filter((a) => a === listPath(1))).toHaveLength(1);
  });

  it('asks for the projects once an hour, or a minute after when the owner asks', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const lists = async (again: boolean): Promise<number> => {
      await page.projects(again);
      return entire.asked().filter((a) => a === 'project list --json').length;
    };
    expect([await lists(false), await lists(true)]).toEqual([1, 1]);
    vi.setSystemTime(Date.now() + 60_000);
    expect([await lists(false), await lists(true)]).toEqual([1, 2]);
    vi.setSystemTime(Date.now() + 3_600_000);
    expect(await lists(false)).toBe(3);
  });

  it('says so when something in murmur itself went wrong', async () => {
    await reviews();
    broker = (msg) => (msg.type === 'status' ? { peers: [null] } : { commits: [] });
    expect(await review()).toMatchObject({ value: null, trouble: { why: 'unknown' } });
  });

  it('is dropped when forty others were looked at since, a minute after it was asked for', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    await reviews();
    vi.setSystemTime(Date.now() + 60_000);
    entire.answer({ 'project list --json': { code: 1, out: { status: 404, detail: 'x' } } });
    for (let i = 1; i <= 40; i += 1) page.review('bay', 'none', i);
    // Still being asked, so all of them stay; the one that is done goes.
    expect(page.reviews().value).toBeNull();
  });

  it('stays as long as it counts, also with more than forty that stand open', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const search = vi.spyOn(page.brain, 'search').mockResolvedValue({ ok: true, value: { rows: [] } as never });
    const read = (): boolean[] => Array.from({ length: 45 }, (_, i) => page.memories({ q: '', repo: 'bay/r' + String(i) })).map((a) => a.value !== null && !a.asking);
    for (const later of [0, 0, 0, 599_000]) {
      read();
      await new Promise(setImmediate);
      vi.setSystemTime(Date.now() + later);
    }
    expect(read()).not.toContain(false);
    expect(search).toHaveBeenCalledTimes(45);
  });

  it('counts from its end, else one that took over a minute would be asked for again and again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const list = vi.spyOn(page.brain, 'repositories').mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 61_000);
      return { rows: [], brain: true, noEgress: false, failed: [], kinds: [] };
    });
    page.repositories();
    await new Promise(setImmediate);
    expect(page.repositories().asking).toBe(false);
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe('one review', () => {
  const whole = {
    [STACK]: { out: { stack: { base: 'release', position: 2, size: 3, pull_requests: [{ trail_number: 6, pr_number: 106, title: 'Read the tides', status: 'open' }, { trail_number: 7, pr_number: 107, title: 'x' }, { trail_number: 8 }] } } },
    [FINDINGS]: { out: { comments: [
      { id: ID(71), review_id: ID(70), body: 'This\u202e is off by one', severity: 'high', status: 'open', status_reason: null, actor_display_name: 'Reviewer', location: { file_path: 'src/tide.ts', start_line: 12 } },
      { id: ID(72), review_id: ID(70), body: null, severity: null, status: 'dismissed', status_reason: 'not so', actor_display_name: null, location: { file_path: null, start_line: null } },
      { id: 'x', review_id: ID(70) }, { id: ID(73), review_id: '../..' }, {},
    ] } },
    [MEMORIES]: { out: { items: [onlineMemory(1), onlineMemory(2, { status: 'superseded', supersededBy: FACT_ID(1), accepted: true, recordCreatedAt: null, createdAt: '2026-12-02T10:00:00Z', provenance: null }), { factId: 'fact:no' }, {}] } },
    [SESSIONS]: { out: { sessions: [{ sessionId: 's1', displayName: 'Tides', checkpointCount: 2 }, { sessionId: 's2', customName: 'By hand', checkpointCount: 3 }, { sessionId: 's3', agent: 'Claude Code' }, { sessionId: 's4', checkpointCount: 5 }, { sessionId: 's5' }, { sessionId: 7 }] } },
    [OUTGOING]: { out: { checkpoints: [{ checkpoint_id: 'cp1' }, { checkpoint_id: 'cp2' }, { checkpoint_id: 'other' }] } },
  };
  const commits = [madeBy(1, ['tide-writer'], { threads: [{ threadId: 4, label: 'Tides', named: true }, { threadId: 5, label: 'Other', named: false }] }), madeBy(2, ['tide-writer']), madeBy(3, ['reviewer'], { checkpoint: null })];

  it.each([['its old name when it is deleted', { branch: null, original_branch: 'feat/tides', branch_state: 'deleted' }, 'feat/tides', 7], ['nothing when it has no name', { branch: null }, '', 0]])('is asked about by its branch: %s', async (_, more, branch, makers) => {
    entire.answer({ ...whole, [REVIEW]: { out: detail(7, { status: 'merged', ...more }) } });
    await reviews();
    const status = broker;
    const asked: unknown[] = [];
    broker = (msg) => {
      if (msg.action === 'list') asked.push(msg.branch);
      return msg.action === 'list' ? { commits } : msg.action === 'sessions' ? { handles: {} } : status(msg);
    };
    const { value } = await review();
    expect(value).toMatchObject({ branch, status: 'merged', commits: branch === '' ? 0 : 3 });
    expect((value!.made as { list: unknown[] }).list).toHaveLength(makers);
    expect(asked).toEqual(branch === '' ? [] : [branch]);
    expect(entire.asked().filter((a) => a.includes('/sessions?'))).toEqual(branch === '' ? [] : [SESSIONS]);
  });

  it('shows the change with all that belongs to it', async () => {
    entire.answer(whole);
    const status = broker;
    broker = (msg) => (msg.action === 'list' ? { commits } : msg.action === 'sessions' ? { handles: { s1: 'tide-writer', s4: 'helper', s5: 'idler' } } : status(msg));
    await reviews();
    const { value } = await review();
    expect(value).toMatchObject({
      owner: 'ada', repo: 'harbor', repoId: ID(50), region: 'us', number: 7, pr: 107, title: 'Show the tides', branch: 'feat/tides', base: 'main', into: 'release', auto: false, status: 'open', head: SHA(1), draft: false,
      stop: { why: 'gate', key: 'approvals' }, beneath: [{ number: 6, pr: 106, title: 'Read the tides' }], commits: 3, threads: [{ threadId: 4, label: 'Tides' }], waiting: 2, upload: 'automatic',
    });
    expect(value!.findings).toEqual({ list: [
      { id: ID(71), review: ID(70), text: 'This is off by one', severity: 'high', file: 'src/tide.ts', line: 12, status: 'open', reason: null, by: 'Reviewer' },
      { id: ID(72), review: ID(70), text: '', severity: '', file: null, line: null, status: 'dismissed', reason: 'not so', by: '' },
    ] });
    expect(value!.memories).toEqual({ list: [
      { id: FACT_ID(1), repo: 'ada/harbor', text: 'The harbor opens at six', kind: 'gotcha', at: Date.parse('2026-12-01T10:00:00Z'), status: 'active', next: null, kept: false, here: false, online: true, stillHere: false, rewritten: false, commit: SHA(1), session: 'session-1' },
      { id: FACT_ID(2), repo: 'ada/harbor', text: 'The harbor opens at six', kind: 'gotcha', at: Date.parse('2026-12-02T10:00:00Z'), status: 'superseded', next: FACT_ID(1), kept: true, here: false, online: true, stillHere: false, rewritten: false, commit: null, session: null },
    ] });
    expect(value!.made).toEqual({ list: [
      { handle: 'tide-writer', name: 'tide-writer', commits: 2 }, { handle: 'reviewer', name: 'reviewer', commits: 1 }, { handle: null, name: 'By hand', commits: 3 },
      { handle: null, name: 'Claude Code', commits: 0 }, { handle: 'helper', name: 'helper', commits: 5 }, { handle: 'idler', name: 'idler', commits: 0 },
    ] });
    // The list told where the repository is.
    expect(entire.asked().some((a) => a.startsWith('repo view'))).toBe(false);
    expect(entire.calls().find((c) => c.args[0] === 'checkpoint')!.cwd).toBe(checkout);
  });

  it('is found without the list, and says of each part why it is not there', async () => {
    entire.answer({ 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } } });
    const { value } = await review();
    const trouble = { trouble: 'not found' };
    expect(value).toMatchObject({ findings: trouble, memories: trouble, made: trouble, beneath: null, into: null, commits: 0, threads: [], waiting: null });
    broker = (msg) => (msg.action === 'list' ? { commits: [madeBy(1, ['tide-writer'])] } : { peers: [] });
    page.review('ada', 'harbor', 7, true);
    expect((await review()).value).toMatchObject({ made: { list: [{ handle: 'tide-writer', commits: 1 }] } });
    expect(entire.asked().filter((a) => a.startsWith('repo view'))).toHaveLength(1);
  });

  it.each<[string, object, object]>([
    ['the repository is not on Entire', {}, NONE],
    ['its id is none', { 'repo view gh/ada/harbor --json': { out: { repoId: '../x' } } }, { why: 'unknown', text: 'Entire does not say where ada/harbor is' }],
    ['it belongs to no project', { 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } }, 'project list --json': { out: [] } }, { why: 'unknown' }],
    ['the projects cannot be asked', { 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } }, 'project list --json': { out: 3 } }, { why: 'unknown', text: 'no list of projects' }],
    ['there is none with the number', { 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } }, [REVIEW]: { code: 1, out: { status: 404, detail: 'not found' } } }, NONE],
    ['the answer lacks what decides', { 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } }, [REVIEW]: { out: {} } }, { why: 'unknown', text: 'a review without its number, id or commit' }],
  ])('cannot be shown when %s', async (_, replies, trouble) => {
    entire.answer(replies as never);
    expect(await review()).toMatchObject({ value: null, trouble });
  });

  it.each<[string, Reply]>([['is in a stack that could not be looked up', { out: { stack: null, unavailable: true } }], ['has no answer about its stack', { code: 1, out: { status: 503, detail: 'x' } }]])(
    'has no Merge when it %s', async (_, stack) => {
      entire.answer({ [STACK]: stack, [REVIEW]: { out: detail(7, {}, { merge: { state: 'enabled', reason: null } }, { gates: [] }) } });
      await reviews();
      expect((await review()).value).toMatchObject({ beneath: null, into: null, may: { merge: false, approve: true } });
    });

  it.each<[string, object]>([['automatic', {}], ['manual', { checkpoint_push_policy: 'manual' }], ['off', { checkpoint_push_disabled: true }]])(
    'can be merged while its checkpoints are only here, uploading %s', async (upload, more) => {
      entire.answer({ ...whole, [STACK]: { out: { stack: null } }, [OUTGOING]: { out: { ...whole[OUTGOING].out, ...more } },
        [REVIEW]: { out: detail(7, {}, { merge: { state: 'enabled', reason: null } }, { gates: [] }) } });
      const status = broker;
      broker = (msg) => (msg.action === 'list' ? { commits } : status(msg));
      await reviews();
      expect((await review()).value).toMatchObject({ waiting: 2, upload, stop: null, may: { merge: true } });
    });

  it.each<[string, () => void]>([
    ['the checkout cannot say', () => entire.answer({ [OUTGOING]: { code: 1, err: 'needs the git-refs backend' } })],
    ['there is no checkout here', () => { broker = () => ({ peers: [], commits: [], handles: {} }); }],
    ['the broker is away', () => { broker = () => { throw new Error('the broker is not running'); }; }],
  ])('has no number of waiting checkpoints when %s', async (_, set) => {
    entire.answer({ [SESSIONS]: { out: { sessions: [{ sessionId: 's1', displayName: 'Tides' }] } }, 'auth status --json': { code: 1, err: 'no keychain' } });
    set();
    await reviews();
    expect((await review()).value).toMatchObject({ waiting: null, upload: null, made: { list: [{ handle: null, name: 'Tides' }] } });
  });
});

describe('what a merge takes along, and where it lands', () => {
  const low = { trail_number: 5, pr_number: 105, title: 'Low', status: 'open' };
  const mid = { trail_number: 6, pr_number: null, title: null, status: 'Open' };
  const me = { trail_number: 7, status: 'open' };
  const merged = { trail_number: 4, status: 'merged' };
  const stack = (base: string, ...all: object[]): object => ({ stack: { base, position: all.length, pull_requests: all } });
  const LOW = { number: 5, pr: 105, title: 'Low' };
  const MID = { number: 6, pr: null, title: '' };
  it.each<[string, unknown, object[], string]>([
    ['it stands alone', { stack: null }, [], 'feat/base'],
    ['it is the lowest', stack('main', me), [], 'feat/base'],
    ['two are beneath it, the lowest first', stack('main', low, mid, me), [LOW, MID], 'main'],
    ['one beneath it is merged already', stack('main', merged, mid, me), [MID], 'main'],
    ['all beneath it are merged and it goes to the same branch', stack('feat/base', merged, me), [], 'feat/base'],
  ])('is known when %s', (_, value, beneath, into) => {
    expect(takenAlong({ ok: true, value }, 'feat/base')).toEqual({ beneath, into });
  });

  it.each<[string, unknown]>([
    ['the stack could not be looked up', { stack: null, unavailable: true }], ['the answer has no stack', {}], ['its place is outside the stack', { stack: { base: 'main', position: 3, pull_requests: [low, me] } }],
    ['it has no place', { stack: { base: 'main', pull_requests: [me] } }], ['the stack has no members', { stack: { base: 'main', position: 1 } }],
    ['the branch of the stack is not known', stack('', low, me)], ['one beneath it has no number', stack('main', { ...low, trail_number: null }, me)],
    ['one beneath it is closed', stack('main', { ...low, status: 'closed' }, me)], ['one beneath it does not say', stack('main', { ...low, status: null }, me)],
    ['all beneath it are merged and it goes to another branch', stack('main', merged, me)],
  ])('is not known when %s', (_, value) => {
    expect(takenAlong({ ok: true, value }, 'feat/base')).toEqual({ beneath: null, into: null });
  });
});

describe('what a change says', () => {
  const core = (...args: Parameters<typeof detail>): NonNullable<ReturnType<typeof changeOf>>['core'] => changeOf(detail(...args), ACCOUNT)!.core;
  const passed = [approvals('passed', 1), gate('checks')];

  it.each<[string, Parameters<typeof detail>, object | null]>([
    ['a draft first', [7, { ready_for_review: false }, {}, { conflict_status: 'conflicting' }], { why: 'draft' }],
    ['then a conflict', [7, {}, {}, { conflict_status: 'conflicting' }], { why: 'conflict' }],
    ['then the first gate that blocks', [7, {}, {}, { gates: [gate('checks'), gate('style', 'failed', { blocking: false }), gate('findings', 'pending'), approvals('failed', 0)], forge_merge_block: { reason: 'blocked' } }], { why: 'gate', key: 'findings' }],
    ['then GitHub', [7, {}, {}, { gates: passed, forge_merge_block: { reason: 'review_required' } }], { why: 'github' }],
    ['and nothing', [7, {}, {}, { gates: passed }], null],
  ])('stops it: %s', (_, args, stop) => {
    expect(core(...args).stop).toEqual(stop);
  });

  it.each<[string, Record<string, unknown>, object]>([
    ['passed', { status: 'passed' }, { state: 'passed' }],
    ['failed', { status: 'evaluated', outcome: 'failed' }, { state: 'failed' }],
    ['skipped', { status: 'skipped' }, { state: 'skipped' }],
    ['not for this change', { status: 'not_applicable' }, { state: 'skipped' }],
    ['a word not known yet', { status: 'dreaming' }, { state: 'waiting' }],
    ['checks', { value: { checks: [{ conclusion: 'success' }, { conclusion: 'neutral' }, { conclusion: 'failure' }, { conclusion: null }] } }, { done: 2, of: 4 }],
  ])('a gate: %s', (_, more, expected) => {
    expect(core(7, {}, {}, { gates: [gate('checks', 'passed', more)] }).gates).toEqual([{ key: 'checks', blocking: true, says: 'checks passed', state: 'passed', ...expected }]);
  });

  it('says who approved, and whether that was the owner', () => {
    const by = [{ login: 'ada', actor_account_id: ACCOUNT, state: 'approved' }, { login: 'bob', actor_account_id: ID(901), state: 'approved' }, { login: 'cy', state: 'pending' }];
    const gates = [approvals('passed', 2, by)];
    const names = (me: string): unknown => changeOf(detail(7, {}, {}, { gates }), me)!.core.gates[0]!.by;
    expect(names(ACCOUNT)).toEqual([{ login: 'ada', you: true }, { login: 'bob', you: false }]);
    expect(names('')).toEqual([{ login: 'ada', you: false }, { login: 'bob', you: false }]);
  });

  const on = { state: 'enabled' };
  const off = { state: 'blocked', reason: 'x' };
  it.each<[string, Parameters<typeof detail>, string[]]>([
    ['what Entire enables', [7, {}, { withdraw_approval: on, merge: on }, { gates: [approvals('passed', 1)] }], ['approve', 'withdraw', 'request', 'merge', 'memories']],
    ['no merge while a gate is shut', [7, {}, { merge: on }], ['approve', 'request', 'memories']],
    ['no merge of a draft', [7, { ready_for_review: false }, { merge: on }, { gates: [] }], ['approve', 'request', 'ready', 'memories']],
    ['no merge that GitHub refuses', [7, {}, { merge: on }, { gates: [], forge_merge_block: { reason: 'blocked' } }], ['approve', 'request', 'memories']],
    ['a request for changes after an approval', [7, {}, { approve: { state: 'blocked', reason: 'already_approved' }, edit_memories: off }], ['request']],
    ['nothing when all is blocked', [7, {}, { approve: off, edit_memories: off }], []],
    ['ready for a draft', [7, { ready_for_review: false }, { approve: off, edit_memories: off }], ['ready']],
    ['no decision on a closed one', [7, { status: 'merged', ready_for_review: false }, { withdraw_approval: on, merge: on }], ['memories']],
    ['no decision without a commit', [7, { head_sha: null }, { merge: on }], ['memories']],
    ['nothing that can open a gate when it merges by itself', [7, { auto_merge: { enabled: true } }, { withdraw_approval: on, merge: on }], ['withdraw', 'request', 'memories']],
    ['no ready for a draft that merges by itself', [7, { auto_merge: { enabled: true }, ready_for_review: false }, { approve: off, edit_memories: off }], []],
    ['nothing when it names no actions', [7, { actions: null }], []],
  ])('may be done: %s', (_, args, may) => {
    expect(Object.entries(core(...args).may).filter(([, yes]) => yes).map(([name]) => name).sort()).toEqual(may.sort());
  });

  it.each([[{ enabled: true }, true], [{ enabled: false }, false], [null, false]])('merges by itself or not: %j', (auto_merge, auto) => {
    expect(core(7, { auto_merge }).auto).toBe(auto);
  });

  it.each([
    ['https://entire.com/gh/ada/-/trails/4/changes/harbor/7', true], ['http://entire.com/gh/ada', false], ['https://entire.com.example.org/', false], ['javascript:alert(1)', false], [null, false],
  ])('leads to its own page only on entire.com: %s', (url, leads) => {
    expect(core(7, { url }).url).toBe(leads ? url : null);
  });

  it.each<[string, Record<string, unknown>]>([
    ['its number', { number: 0 }], ['its id', { id: 'x' }], ['an id', { id: 4 }], ['its commit', { head_sha: undefined }], ['a whole commit', { head_sha: 'ed5bebe' }],
  ])('is not taken without %s', (_, more) => {
    expect(changeOf(detail(7, more), ACCOUNT)).toBeNull();
  });
});
