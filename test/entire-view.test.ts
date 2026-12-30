import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntirePage, changeOf } from '../src/entire-view.js';
import type { Asked, Review, Reviews } from '../src/entire-view.js';
import { ACCOUNT, DAY, FACT_ID, ID, SHA, ago, approvals, detail, fakeService, gate, listPath, onlineMemory, project, signedIn, signedOut, trail } from './fixtures/entire-service.js';
import { newRepo } from './fixtures/tools.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mev-')));
const checkout = join(root, 'harbor');
let n = 0;
let entire: ReturnType<typeof fakeService>;
let page: EntirePage;
let changed: string[] = [];
let said: Array<() => void> = [];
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
  changed = [];
  said = [];
  broker = (msg) => (msg.type === 'status' ? { peers: [{ cwd: checkout, machine: hostname(), lastActivityAgeMs: 1 }] } : { commits: [], handles: {} });
  page = new EntirePage({
    env: { PATH: bin + ':' + process.env.PATH!, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null' }, dirs: [], limitMs: 20_000,
    request: async <T>(msg: object) => broker(msg as Record<string, unknown>) as T,
    changed: (part) => {
      changed.push(part);
      said.splice(0).forEach((go) => go());
    },
  });
});
afterEach(() => {
  page.stop();
  vi.useRealTimers();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

// What a page has in the end: it looks again whenever it is told.
async function settled<T>(look: () => Asked<T>): Promise<Asked<T>> {
  for (let got = look(); ; got = look()) {
    if (!got.asking) return got;
    await new Promise<void>((go) => said.push(go));
  }
}
const reviews = (): Promise<Asked<Reviews>> => settled(() => page.reviews());
const review = (): Promise<Asked<Review>> => settled(() => page.review('ada', 'harbor', 7));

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
    expect(value!.rows[1]).toEqual({
      owner: 'ada', repo: 'harbor', number: 7, pr: 107, title: 'Show the tides', branch: 'feat/tides', code: true, readiness: 'in_review', conflict: 'clean', at: expect.any(Number) as number,
      author: null, group: 'progress', approval: true, sessions: [],
    });
    expect(value!.rows[3]).toMatchObject({ pr: null, readiness: 'unknown', conflict: 'unknown', code: false });
    // Once with the list, once with what the reviews themselves add.
    expect(changed).toEqual(['reviews', 'reviews']);
  });

  it('are read page by page, and end where a page repeats without end', async () => {
    entire.answer({ [listPath(1)]: { out: { items: [trail(7)], nextPageToken: 'b' } }, [listPath(1, '&pageToken=b')]: { out: { items: [trail(8, { lastActivityAt: ago(20 * DAY) })], nextPageToken: 'b' } } });
    expect((await reviews()).value!.rows).toHaveLength(10);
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

  it.each<[string, Parameters<typeof detail> | null, boolean]>([
    ['nothing but an approval is missing', [7], true],
    ['a gate that does not block fails too', [7, {}, {}, { gates: [approvals('pending', 0), gate('tests', 'failed', { blocking: false })] }], true],
    ['a check still runs', [7, {}, {}, { gates: [approvals('pending', 0), gate('checks', 'pending')] }], false],
    ['only a check fails', [7, {}, {}, { gates: [approvals('passed', 1), gate('checks', 'failed')] }], false],
    ['it is a draft', [7, { ready_for_review: false }], false],
    ['it has a conflict', [7, {}, {}, { conflict_status: 'conflicting' }], false],
    ['this account may not approve', [7, {}, { approve: { state: 'unavailable', reason: 'no_push' } }], false],
    ['the review cannot be read', null, false],
    ['the review has no commit named', [7, { head_sha: undefined }], false],
  ])('want an approval, or not, when %s', async (_, args, wanted) => {
    entire.answer({ [REVIEW]: args === null ? { code: 1, out: { status: 500, detail: 'x' } } : { out: detail(...args) } });
    expect((await reviews()).value!.rows[0]!.approval).toBe(wanted);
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

  it('is dropped when forty others were looked at since', async () => {
    await reviews();
    entire.answer({ 'project list --json': { code: 1, out: { status: 404, detail: 'x' } } });
    for (let i = 1; i <= 40; i += 1) page.review('bay', 'none', i);
    // Still being asked, so all of them stay; the one that is done goes.
    expect(page.reviews().value).toBeNull();
  });
});

describe('one review', () => {
  const whole = {
    [STACK]: { out: { stack: { position: 2, size: 3, pull_requests: [{ trail_number: 6, pr_number: 106, title: 'Read the tides' }, { trail_number: 7, pr_number: 107, title: 'x' }, { trail_number: 8 }] } } },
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

  it('shows the change with all that belongs to it', async () => {
    entire.answer(whole);
    const status = broker;
    broker = (msg) => (msg.action === 'list' ? { commits } : msg.action === 'sessions' ? { handles: { s1: 'tide-writer', s4: 'helper', s5: 'idler' } } : status(msg));
    await reviews();
    const { value } = await review();
    expect(value).toMatchObject({
      owner: 'ada', repo: 'harbor', repoId: ID(50), region: 'us', number: 7, pr: 107, title: 'Show the tides', branch: 'feat/tides', base: 'main', status: 'open', head: SHA(1), draft: false,
      stop: { why: 'gate', key: 'approvals' }, beneath: [{ number: 6, pr: 106, title: 'Read the tides' }], commits: 3, threads: [{ threadId: 4, label: 'Tides' }], waiting: 2,
    });
    expect(value!.findings).toEqual({ list: [
      { id: ID(71), review: ID(70), text: 'This is off by one', severity: 'high', file: 'src/tide.ts', line: 12, status: 'open', reason: null, by: 'Reviewer' },
      { id: ID(72), review: ID(70), text: '', severity: '', file: null, line: null, status: 'dismissed', reason: 'not so', by: '' },
    ] });
    expect(value!.memories).toEqual({ list: [
      { id: FACT_ID(1), repo: 'ada/harbor', text: 'The harbor opens at six', kind: 'gotcha', at: Date.parse('2026-12-01T10:00:00Z'), status: 'active', next: null, kept: false, here: false, online: true, commit: SHA(1), session: 'session-1' },
      { id: FACT_ID(2), repo: 'ada/harbor', text: 'The harbor opens at six', kind: 'gotcha', at: Date.parse('2026-12-02T10:00:00Z'), status: 'superseded', next: FACT_ID(1), kept: true, here: false, online: true, commit: null, session: null },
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
    expect(value).toMatchObject({ findings: trouble, memories: trouble, made: trouble, beneath: null, commits: 0, threads: [], waiting: null });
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

  it.each<[string, unknown, unknown, boolean]>([
    ['stands alone', { stack: null }, [], true],
    ['is the lowest', { stack: { position: 1, pull_requests: [{}] } }, [], true],
    ['has one beneath it that has no number', { stack: { position: 2, pull_requests: [{ title: null }, {}] } }, [{ number: null, pr: null, title: '' }], true],
    ['is in a stack that could not be looked up', { stack: null, unavailable: true }, null, false],
    ['has an answer without a stack', {}, null, false],
    ['has a place outside its stack', { stack: { position: 3, pull_requests: [{}, {}] } }, null, false],
    ['has no place in its stack', { stack: { pull_requests: [{}] } }, null, false],
    ['has a stack without members', { stack: { position: 1 } }, null, false],
  ])('can be merged only when what goes with it is known: it %s', async (_, out, beneath, merge) => {
    entire.answer({ [STACK]: { out }, [REVIEW]: { out: detail(7, {}, { merge: { state: 'enabled', reason: null } }) } });
    await reviews();
    const { value } = await review();
    expect([value!.beneath, value!.may.merge]).toEqual([beneath, merge]);
  });

  it.each<[string, () => void]>([
    ['the checkout cannot say', () => entire.answer({ [OUTGOING]: { code: 1, err: 'needs the git-refs backend' } })],
    ['there is no checkout here', () => { broker = () => ({ peers: [], commits: [], handles: {} }); }],
    ['the broker is away', () => { broker = () => { throw new Error('the broker is not running'); }; }],
  ])('has no number of waiting checkpoints when %s', async (_, set) => {
    entire.answer({ [SESSIONS]: { out: { sessions: [{ sessionId: 's1', displayName: 'Tides' }] } }, 'auth status --json': { out: 7 } });
    set();
    await reviews();
    expect((await review()).value).toMatchObject({ waiting: null, made: { list: [{ handle: null, name: 'Tides' }] } });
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
    ['what Entire enables', [7, {}, { withdraw_approval: on, merge: on }], ['approve', 'withdraw', 'request', 'merge', 'memories']],
    ['a request for changes after an approval', [7, {}, { approve: { state: 'blocked', reason: 'already_approved' }, edit_memories: off }], ['request']],
    ['nothing when all is blocked', [7, {}, { approve: off, edit_memories: off }], []],
    ['ready for a draft', [7, { ready_for_review: false }, { approve: off, edit_memories: off }], ['ready']],
    ['no decision on a closed one', [7, { status: 'merged', ready_for_review: false }, { withdraw_approval: on, merge: on }], ['memories']],
    ['no decision without a commit', [7, { head_sha: null }, { merge: on }], ['memories']],
    ['nothing when it names no actions', [7, { actions: null }], []],
  ])('may be done: %s', (_, args, may) => {
    expect(Object.entries(core(...args).may).filter(([, yes]) => yes).map(([name]) => name).sort()).toEqual(may.sort());
  });

  it.each<[string, Record<string, unknown>]>([
    ['its number', { number: 0 }], ['its id', { id: 'x' }], ['an id', { id: 4 }], ['its commit', { head_sha: undefined }], ['a whole commit', { head_sha: 'ed5bebe' }],
  ])('is not taken without %s', (_, more) => {
    expect(changeOf(detail(7, more), ACCOUNT)).toBeNull();
  });
});
