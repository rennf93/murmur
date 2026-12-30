import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decide, decisionOf } from '../src/entire-act.js';
import type { Decision } from '../src/entire-act.js';
import { ID, SHA, approvals, detail, entirePage, fakeService, listPath, project, settled, signedIn, signedOut, trail } from './fixtures/entire-service.js';
import type { Reply } from './fixtures/entire-service.js';
import { runOut } from './fixtures/tools.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mec-')));
let n = 0;
let entire: ReturnType<typeof fakeService>;
let page: ReturnType<typeof entirePage>;

const REVIEW = '/api/v1/trails/gh/ada/harbor/7';
const CHANGE = '/api/v1/repos/' + ID(50) + '/changes/7';
const STACK = CHANGE + '/stack';
const FINDING = CHANGE + '/reviews/' + ID(70) + '/comments/' + ID(71);
const on = { state: 'enabled', reason: null };
const all = { approve: on, withdraw_approval: on, merge: on };
const change = (more: Record<string, unknown> = {}): object => detail(7, more, all, { gates: [approvals('passed', 1)] });
const seen = { head: SHA(1), base: 'main', into: 'main', beneath: [] as number[] };
const press = (what: Decision['do'], more: object = {}): Decision =>
  decisionOf({ do: what, owner: 'ada', repo: 'harbor', number: 7, seen, review: ID(70), finding: ID(71), ...more }) as Decision;
const sent = (): string[] => entire.asked().filter((a) => /^(?:POST|PATCH|DELETE) /.test(a));

beforeEach(() => {
  const bin = join(root, String(n += 1));
  mkdirSync(bin);
  entire = fakeService(bin);
  entire.answer({
    'project list --json': { out: [project(1, 'ada')] }, 'auth status --json': signedIn, 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } },
    [REVIEW]: { out: change() }, [STACK]: { out: { stack: null } },
    ['POST ' + CHANGE + '/approvals']: { out: { ok: true } }, ['POST ' + CHANGE + '/merge']: { out: { ok: true } }, ['PATCH ' + CHANGE]: { out: {} }, ['PATCH ' + FINDING]: { out: {} },
  });
  page = entirePage(bin, root);
});
afterEach(() => {
  page.stop();
  vi.useRealTimers();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TEXT = 'Say "no" to\n@/etc/passwd and $(id)';

describe('a decision', () => {
  const draft = { out: change({ ready_for_review: false }) };
  it.each<[Decision['do'], object, string, object, Reply?]>([
    ['approve', {}, 'POST ' + CHANGE + '/approvals', { event: 'approve', expected_head_sha: SHA(1) }],
    ['withdraw', {}, 'POST ' + CHANGE + '/approvals', { event: 'withdraw', expected_head_sha: SHA(1) }],
    ['request_changes', { text: ' ' + TEXT + '\n' }, 'POST ' + CHANGE + '/approvals', { event: 'request_changes', expected_head_sha: SHA(1), body: TEXT }],
    ['ready', {}, 'PATCH ' + CHANGE, { ready_for_review: true }, draft],
    ['merge', {}, 'POST ' + CHANGE + '/merge', { expectedHeadSha: SHA(1) }],
    ['resolve', {}, 'PATCH ' + FINDING, { status: 'resolved', status_reason: null }],
    ['dismiss', { text: TEXT }, 'PATCH ' + FINDING, { status: 'dismissed', status_reason: TEXT }],
    ['reopen', {}, 'PATCH ' + FINDING, { status: 'open', status_reason: null }],
  ])('is one request: %s', async (what, more, request, body, reply = { out: change() }) => {
    entire.answer({ [REVIEW]: reply });
    expect(await decide(page, press(what, more))).toMatchObject({ ok: true });
    expect(sent()).toEqual([request]);
    const call = entire.calls().find((c) => c.args.includes('-X'))!;
    expect(JSON.parse(call.input)).toEqual(body);
    expect(call.args.slice(0, 3)).toEqual(['api', '--jurisdiction', 'us']);
  });

  const stack = (...numbers: number[]): Reply => ({ out: { stack: { base: 'release', position: numbers.length + 1, pull_requests: [...numbers.map((trail_number) => ({ trail_number, status: 'open' })), { trail_number: 7 }] } } });
  it('merges with those beneath it that the owner saw, and says where it landed', async () => {
    entire.answer({ [STACK]: stack(5, 6), ['POST ' + CHANGE + '/merge']: { out: { ok: true, mergedBase: 'release' } } });
    expect(await decide(page, press('merge', { seen: { ...seen, into: 'release', beneath: [5, 6] } }))).toEqual({ ok: true, into: 'release', told: null });
  });

  it.each<[string, Decision['do'], Record<string, Reply>, object, number[]?]>([
    ['the branch has another commit', 'approve', { [REVIEW]: { out: change({ head_sha: SHA(2) }) } }, { why: 'moved', head: SHA(2) }],
    ['the branch has no commit any more', 'approve', { [REVIEW]: { out: change({ head_sha: null }) } }, { why: 'moved', head: null }],
    ['a finding is on another commit', 'resolve', { [REVIEW]: { out: change({ head_sha: SHA(2) }) } }, { why: 'moved', head: SHA(2) }],
    ['it goes to another branch', 'approve', { [REVIEW]: { out: change({ base: 'release' }) } }, { why: 'changed' }],
    ['one more would be merged with it', 'merge', { [STACK]: { out: { stack: { base: 'main', position: 2, pull_requests: [{ trail_number: 6, status: 'open' }, {}] } } } }, { why: 'changed' }],
    ['it would land somewhere else', 'merge', { [STACK]: stack(6) }, { why: 'changed' }, [6]],
    ['what goes with it is not known', 'merge', { [STACK]: { out: { stack: null, unavailable: true } } }, { why: 'changed' }],
    ['Entire no longer allows it', 'merge', { [REVIEW]: { out: detail(7) } }, { why: 'refused', text: 'Entire does not allow this now' }],
    ['it is no draft', 'ready', {}, { why: 'refused' }],
    ['the review cannot be read', 'approve', { [REVIEW]: { code: 1, err: 'dial tcp: no such host' } }, { why: 'refused', text: 'dial tcp: no such host' }],
    ['nobody is signed in', 'approve', { [REVIEW]: { code: 1, err: 'not logged in' }, 'auth status --json': signedOut }, { why: 'signed-out' }],
  ])('is not sent when %s', async (_, what, replies, expected, beneath = []) => {
    entire.answer(replies);
    const done = await decide(page, press(what, { seen: { ...seen, beneath } }));
    expect(done).toMatchObject({ ok: false, ...expected });
    // Nothing went out, so nothing can have been done.
    expect(done).not.toHaveProperty('unsure');
    expect(sent()).toEqual([]);
  });

  it.each<[Decision['do'], boolean]>([['approve', false], ['ready', false], ['merge', false], ['resolve', false], ['dismiss', false], ['withdraw', true], ['request_changes', true], ['reopen', true]])(
    'that could merge what merges by itself is left to Entire: %s', async (what, goes) => {
      entire.answer({ [REVIEW]: { out: change({ auto_merge: { enabled: true }, ready_for_review: what !== 'ready' }) } });
      const done = await decide(page, press(what, { text: 'x' }));
      expect(done).toMatchObject(goes ? { ok: true } : { ok: false, why: 'refused', text: 'it merges by itself once its gates pass, so this is decided on Entire' });
      expect(sent()).toHaveLength(goes ? 1 : 0);
    });

  const moved = { [REVIEW]: { out: change({ head_sha: SHA(2) }) } };
  it.each<[string, Reply, object]>([
    ['the branch moved in between', { code: 1, out: { status: 409, code: 'approval_head_mismatch', detail: 'head moved' }, then: moved }, { why: 'moved', head: SHA(2) }],
    ['the branch it goes to moved in between', { code: 1, out: { code: 'merge_head_mismatch', error: 'base moved' } }, { why: 'changed', text: 'base moved' }],
    ['the branch moved and nothing more is known', { code: 1, out: { code: 'merge_head_mismatch', error: 'moved' }, then: { [REVIEW]: { code: 1, out: { status: 503, detail: 'x' } } } }, { why: 'moved', text: 'moved' }],
    ['it is being merged', { code: 1, out: { error: 'GitHub is still merging', code: 'merge_pending' } }, { why: 'merging' }],
    ['somebody else merges it', { code: 1, out: { error: 'a merge is running', code: 'merge_in_progress' } }, { why: 'merging' }],
    ['something else is in the way', { code: 1, out: { error: 'The stack changed', code: 'merge_stack_changed' } }, { why: 'refused', text: 'The stack changed', code: 'merge_stack_changed' }],
    ['Entire says no', { code: 1, out: { status: 409, code: 'no_approval_to_withdraw', detail: 'nothing to withdraw' } }, { why: 'refused', text: 'nothing to withdraw' }],
    ['the service breaks', { code: 1, out: { status: 502, detail: 'the code host failed' } }, { why: 'refused', unsure: true }],
    ['the answer is no answer', { out: 'done' }, { why: 'unknown', unsure: true }],
  ])('is not tried again when %s', async (_, reply, expected) => {
    entire.answer({ ['POST ' + CHANGE + '/approvals']: reply });
    expect(await decide(page, press('approve'))).toMatchObject({ ok: false, ...expected });
    expect(sent()).toHaveLength(1);
  });

  it('may have been done when Entire does not answer in half a minute', async () => {
    entire.answer({ ['POST ' + CHANGE + '/merge']: { hang: true } });
    const slow = entirePage(join(root, String(n)), root, { limitMs: undefined });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = decide(slow, press('merge'));
    await runOut(() => sent().length > 0, 30_000);
    expect(await done).toMatchObject({ ok: false, why: 'slow', text: 'Entire did not answer in 30 s', unsure: true });
    slow.stop();
  });

  it('is taken once, however often it is pressed', async () => {
    const [first, second] = await Promise.all([decide(page, press('approve')), decide(page, press('merge', { owner: 'Ada' }))]);
    expect([first, second]).toMatchObject([{ ok: true }, { ok: false, why: 'busy' }]);
    expect(sent()).toHaveLength(1);
    expect(await decide(page, press('withdraw'))).toMatchObject({ ok: true });
  });

  it.each<[Decision['do'], number]>([['approve', 2], ['resolve', 1]])('asks for the review again, and for the list only when it can differ: %s', async (what, lists) => {
    entire.answer({ [listPath(1)]: { out: { items: [trail(7)] } } });
    await settled(page, () => page.reviews());
    await settled(page, () => page.review('ada', 'harbor', 7));
    page.told.length = 0;
    await decide(page, press(what));
    await settled(page, () => page.review('ada', 'harbor', 7));
    await settled(page, () => page.reviews());
    expect(page.told).toContain('review/ada/harbor/7');
    expect(entire.asked().filter((a) => a === listPath(1))).toHaveLength(lists);
  });

  it('asks for no list that nobody looked at', async () => {
    await decide(page, press('approve'));
    await settled(page, () => page.review('ada', 'harbor', 7));
    expect(entire.asked()).not.toContain(listPath(1));
  });

  it('is followed by what Entire says then, not by an answer from before it', async () => {
    entire.answer({ [listPath(1)]: { out: { items: [trail(7)] } }, ['POST ' + CHANGE + '/approvals']: { out: { ok: true }, then: { [REVIEW]: { out: change({ title: 'After it' }) } } } });
    // Both looks from before the decision wait for the broker until it is made.
    let go = (): void => {};
    const held = new Promise<void>((release) => { go = release; });
    const looks = entirePage(join(root, String(n)), root, { request: async <T>() => held.then(() => ({ peers: [], commits: [], handles: {} }) as T) });
    looks.reviews();
    looks.review('ada', 'harbor', 7);
    while (entire.asked().filter((a) => a === REVIEW).length < 2) await new Promise((next) => setImmediate(next));
    const done = decide(looks, press('approve'));
    while (sent().length === 0) await new Promise((next) => setImmediate(next));
    go();
    expect(await done).toMatchObject({ ok: true });
    expect((await settled(looks, () => looks.review('ada', 'harbor', 7))).value!.title).toBe('After it');
    await settled(looks, () => looks.reviews());
    expect(entire.asked().filter((a) => a === listPath(1))).toHaveLength(2);
    looks.stop();
  });
});

describe('the session that made it', () => {
  const made = (sha: number, sessions: string[], named: number[] = [], other: number[] = []): object => ({
    sha: SHA(sha), checkpoint: null, sessions, threads: [...named.map((threadId) => ({ threadId, label: 't', named: true })), ...other.map((threadId) => ({ threadId, label: 't', named: false }))],
  });
  const asked: Array<Record<string, unknown>> = [];
  const telling = (answers: Record<string, unknown>): ReturnType<typeof entirePage> => {
    asked.length = 0;
    return entirePage(join(root, String(n)), root, { request: async <T>(msg: object) => {
      const m = msg as Record<string, unknown>;
      asked.push(m);
      if (answers[m.type as string] instanceof Error) throw answers[m.type as string];
      return (answers[m.type as string] ?? (m.type === 'threads' ? [] : { peers: [], commits: [], handles: {} })) as T;
    } });
  };
  const messages = (): object[] => asked.filter((m) => m.type === 'send');
  const own = { commits: [made(1, []), made(2, ['tide-writer'], [4, 9], [3]), made(5, ['tide-writer'], [6]), made(6, ['helper'], [8])] };

  it.each<[Decision['do'], string, string]>([
    ['approve', 'status', 'Approved on Entire: ada/harbor pull request 107 at aaaaaaa.'], ['withdraw', 'status', 'Approval withdrawn on Entire: ada/harbor pull request 107 at aaaaaaa.'],
    ['merge', 'status', 'Merged on Entire: ada/harbor pull request 107 at aaaaaaa.'], ['request_changes', 'action', 'Changes requested on Entire: ada/harbor pull request 107 at aaaaaaa.\n\nName @helper'],
  ])('hears of %s where its commit is talked about', async (what, kind, body) => {
    const by = telling({ commits: own, threads: [{ threadId: 8 }, { threadId: 3 }, { threadId: 9 }, { threadId: 4 }] });
    expect(await decide(by, press(what, what === 'request_changes' ? { text: 'Name @helper' } : {}))).toEqual({ ok: true, told: 'tide-writer' });
    expect(asked).toContainEqual({ type: 'threads', participant: 'tide-writer', filter: 'open', limit: 50 });
    expect(messages()).toEqual([{ type: 'send', threadId: 9, to: ['tide-writer'], kind, body, references: ['ada/harbor pull request 107', 'aaaaaaa'] }]);
    by.stop();
  });

  it.each<[string, Record<string, unknown>]>([
    ['no thread names it', { commits: { commits: [made(2, ['tide-writer'], [], [3])] } }], ['the threads that name it are over', { commits: own, threads: [{ threadId: 3 }] }],
    ['the threads cannot be asked', { commits: own, threads: new Error('older broker') }],
  ])('hears of it in its direct channel when %s', async (_, answers) => {
    const by = telling(answers);
    expect(await decide(by, press('approve'))).toMatchObject({ told: 'tide-writer' });
    expect(messages()).toMatchObject([{ threadId: null, to: ['tide-writer'] }]);
    by.stop();
  });

  it('is the one Entire names when murmur has no commit of it', async () => {
    entire.answer({ [REVIEW]: { out: change({ gh_pr_id: null }) }, ['/api/v1/repos/' + ID(50) + '/sessions?branch=feat%2Ftides&limit=20']: { out: { sessions: [{ sessionId: 's0' }, { sessionId: 's1' }] } } });
    const by = telling({ commits: { commits: [], handles: { s1: 'helper' } } });
    await settled(by, () => by.review('ada', 'harbor', 7));
    expect(await decide(by, press('approve'))).toEqual({ ok: true, told: 'helper' });
    expect(messages()).toMatchObject([{ to: ['helper'], body: 'Approved on Entire: ada/harbor change 7 at aaaaaaa.' }]);
    by.stop();
  });

  it.each<[string, Decision['do'], Record<string, unknown>, object]>([
    ['nobody is known', 'approve', {}, { ok: true, told: null }], ['the broker is away', 'approve', { commits: own, send: new Error('the broker is not running') }, { ok: true, told: null }],
    ['the broker answers in another way', 'approve', { commits: own, threads: { threads: [] } }, { ok: true, told: null }], ['it is only a finding', 'resolve', { commits: own }, { ok: true }],
  ])('is not told when %s', async (_, what, answers, done) => {
    const by = telling(answers);
    expect(await decide(by, press(what))).toEqual(done);
    by.stop();
  });

  it('hears nothing of what was not done', async () => {
    entire.answer({ ['POST ' + CHANGE + '/approvals']: { code: 1, out: { status: 502, detail: 'x' } } });
    const by = telling({ commits: own });
    await decide(by, press('request_changes', { text: 'x' }));
    expect(messages()).toEqual([]);
    by.stop();
  });
});

describe('what is asked for', () => {
  const whole = { do: 'approve', owner: 'ada', repo: 'harbor', number: 7, seen };
  it.each<[string, unknown]>([
    ['nothing', null], ['no known word', { ...whole, do: 'merge_with_bypass' }], ['a word every object has', { ...whole, do: 'toString' }], ['no owner', { ...whole, owner: undefined }],
    ['a repository that is a path', { ...whole, repo: '../x' }], ['no number', { ...whole, number: '7' }], ['no commit', { ...whole, seen: { ...seen, head: undefined } }],
    ['a short commit', { ...whole, seen: { ...seen, head: 'aaaaaaa' } }], ['nothing seen', { ...whole, seen: undefined }], ['no branch seen', { ...whole, seen: { ...seen, base: 1 } }], ['no landing seen', { ...whole, seen: { ...seen, into: undefined } }],
    ['no list beneath', { ...whole, seen: { ...seen, beneath: null } }], ['a wrong number beneath', { ...whole, seen: { ...seen, beneath: [0] } }],
    ['changes without words', { ...whole, do: 'request_changes', text: ' \n' }], ['too many words', { ...whole, text: 'x'.repeat(3501) }],
    ['a finding without its review', { ...whole, do: 'resolve', finding: ID(71) }], ['a finding that is a path', { ...whole, do: 'dismiss', review: ID(70), finding: '../../merge' }],
  ])('is refused with words: %s', (_, body) => {
    expect(decisionOf(body)).toEqual(expect.any(String));
  });

  it('holds only what a decision needs', () => {
    expect(decisionOf({ ...whole, review: ID(70), finding: ID(71), more: 1 })).toEqual({ ...whole, text: '' });
    expect(decisionOf({ ...whole, do: 'reopen', review: ID(70), finding: ID(71), text: ' why ' })).toEqual({ ...whole, do: 'reopen', review: ID(70), finding: ID(71), text: 'why' });
  });
});
