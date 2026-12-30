import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decide, decisionOf } from '../src/entire-act.js';
import type { Decision } from '../src/entire-act.js';
import type { EntirePage } from '../src/entire-view.js';
import { ID, SHA, detail, entirePage, fakeService, listPath, project, settled, signedIn, signedOut, trail } from './fixtures/entire-service.js';
import type { Reply } from './fixtures/entire-service.js';
import { runOut } from './fixtures/tools.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mec-')));
let n = 0;
let entire: ReturnType<typeof fakeService>;
let page: EntirePage;

const REVIEW = '/api/v1/trails/gh/ada/harbor/7';
const CHANGE = '/api/v1/repos/' + ID(50) + '/changes/7';
const STACK = CHANGE + '/stack';
const FINDING = CHANGE + '/reviews/' + ID(70) + '/comments/' + ID(71);
const on = { state: 'enabled', reason: null };
const all = { approve: on, withdraw_approval: on, merge: on };
const seen = { head: SHA(1), base: 'main', into: 'main', auto: false, beneath: [] as number[] };
const press = (what: Decision['do'], more: object = {}): Decision =>
  decisionOf({ do: what, owner: 'ada', repo: 'harbor', number: 7, seen, review: ID(70), finding: ID(71), ...more }) as Decision;
const sent = (): string[] => entire.asked().filter((a) => /^(?:POST|PATCH|DELETE) /.test(a));

beforeEach(() => {
  const bin = join(root, String(n += 1));
  mkdirSync(bin);
  entire = fakeService(bin);
  entire.answer({
    'project list --json': { out: [project(1, 'ada')] }, 'auth status --json': signedIn, 'repo view gh/ada/harbor --json': { out: { repoId: ID(50) } },
    [REVIEW]: { out: detail(7, {}, all) }, [STACK]: { out: { stack: null } },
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
  const draft = { out: detail(7, { ready_for_review: false }, all) };
  it.each<[Decision['do'], object, string, object, Reply?]>([
    ['approve', {}, 'POST ' + CHANGE + '/approvals', { event: 'approve', expected_head_sha: SHA(1) }],
    ['withdraw', {}, 'POST ' + CHANGE + '/approvals', { event: 'withdraw', expected_head_sha: SHA(1) }],
    ['request_changes', { text: ' ' + TEXT + '\n' }, 'POST ' + CHANGE + '/approvals', { event: 'request_changes', expected_head_sha: SHA(1), body: TEXT }],
    ['ready', {}, 'PATCH ' + CHANGE, { ready_for_review: true }, draft],
    ['merge', {}, 'POST ' + CHANGE + '/merge', { expectedHeadSha: SHA(1) }],
    ['resolve', {}, 'PATCH ' + FINDING, { status: 'resolved', status_reason: null }],
    ['dismiss', { text: TEXT }, 'PATCH ' + FINDING, { status: 'dismissed', status_reason: TEXT }],
    ['reopen', {}, 'PATCH ' + FINDING, { status: 'open', status_reason: null }],
  ])('is one request: %s', async (what, more, request, body, reply = { out: detail(7, {}, all) }) => {
    entire.answer({ [REVIEW]: reply });
    expect(await decide(page, press(what, more))).toEqual({ ok: true });
    expect(sent()).toEqual([request]);
    const call = entire.calls().find((c) => c.args.includes('-X'))!;
    expect(JSON.parse(call.input)).toEqual(body);
    expect(call.args.slice(0, 3)).toEqual(['api', '--jurisdiction', 'us']);
  });

  const stack = (...numbers: number[]): Reply => ({ out: { stack: { base: 'release', position: numbers.length + 1, pull_requests: [...numbers.map((trail_number) => ({ trail_number, status: 'open' })), { trail_number: 7 }] } } });
  it('merges with those beneath it that the owner saw, and says where it landed', async () => {
    entire.answer({ [STACK]: stack(5, 6), ['POST ' + CHANGE + '/merge']: { out: { ok: true, mergedBase: 'release' } } });
    expect(await decide(page, press('merge', { seen: { ...seen, into: 'release', beneath: [5, 6] } }))).toEqual({ ok: true, into: 'release' });
  });

  it.each<[string, Decision['do'], Record<string, Reply>, object]>([
    ['the branch has another commit', 'approve', { [REVIEW]: { out: detail(7, { head_sha: SHA(2) }, all) } }, { why: 'moved', head: SHA(2) }],
    ['the branch has no commit any more', 'approve', { [REVIEW]: { out: detail(7, { head_sha: null }, all) } }, { why: 'moved', head: null }],
    ['a finding is on another commit', 'resolve', { [REVIEW]: { out: detail(7, { head_sha: SHA(2) }, all) } }, { why: 'moved', head: SHA(2) }],
    ['it goes to another branch', 'merge', { [REVIEW]: { out: detail(7, { base: 'release' }, all) } }, { why: 'changed' }],
    ['it would merge by itself now', 'approve', { [REVIEW]: { out: detail(7, { auto_merge: { enabled: true } }, all) } }, { why: 'changed' }],
    ['one more would be merged with it', 'merge', { [STACK]: { out: { stack: { base: 'main', position: 2, pull_requests: [{ trail_number: 6, status: 'open' }, {}] } } } }, { why: 'changed' }],
    ['it would land somewhere else', 'merge', { [STACK]: { out: { stack: { base: 'release', position: 2, pull_requests: [{ trail_number: 6, status: 'merged' }, {}] } } } }, { why: 'changed' }],
    ['what goes with it is not known', 'merge', { [STACK]: { out: { stack: null, unavailable: true } } }, { why: 'changed' }],
    ['Entire no longer allows it', 'merge', { [REVIEW]: { out: detail(7) } }, { why: 'refused', text: 'Entire does not allow this now' }],
    ['it is no draft', 'ready', {}, { why: 'refused' }],
    ['the review cannot be read', 'approve', { [REVIEW]: { code: 1, err: 'dial tcp: no such host' } }, { why: 'refused', text: 'dial tcp: no such host' }],
    ['nobody is signed in', 'approve', { [REVIEW]: { code: 1, err: 'not logged in' }, 'auth status --json': signedOut }, { why: 'signed-out' }],
  ])('is not sent when %s', async (_, what, replies, expected) => {
    entire.answer(replies);
    const done = await decide(page, press(what));
    expect(done).toMatchObject({ ok: false, ...expected });
    // Nothing went out, so nothing can have been done.
    expect(done).not.toHaveProperty('unsure');
    expect(sent()).toEqual([]);
  });

  const moved = { [REVIEW]: { out: detail(7, { head_sha: SHA(2) }, all) } };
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
    expect(await decide(page, press('withdraw'))).toEqual({ ok: true });
  });

  it('is followed by what Entire says then, not by an answer from before it', async () => {
    entire.answer({ [listPath(1)]: { out: { items: [trail(7)] } }, ['POST ' + CHANGE + '/approvals']: { out: { ok: true }, then: { [REVIEW]: { out: detail(7, { title: 'After it' }, all) } } } });
    // Both looks from before the decision wait for the broker until it is made.
    let go = (): void => {};
    const held = new Promise<void>((release) => { go = release; });
    const looks = entirePage(join(root, String(n)), root, { request: async <T>() => held.then(() => ({ peers: [], commits: [], handles: {} }) as T) });
    looks.reviews();
    looks.review('ada', 'harbor', 7);
    while (entire.asked().filter((a) => a === REVIEW).length < 2) await new Promise((next) => setImmediate(next));
    expect(await decide(looks, press('approve'))).toEqual({ ok: true });
    go();
    expect((await settled(looks, () => looks.review('ada', 'harbor', 7))).value!.title).toBe('After it');
    await settled(looks, () => looks.reviews());
    expect(entire.asked().filter((a) => a === listPath(1))).toHaveLength(2);
    looks.stop();
  });
});

describe('what is asked for', () => {
  const whole = { do: 'approve', owner: 'ada', repo: 'harbor', number: 7, seen };
  it.each<[string, unknown]>([
    ['nothing', null], ['no known word', { ...whole, do: 'merge_with_bypass' }], ['a word every object has', { ...whole, do: 'toString' }], ['no owner', { ...whole, owner: undefined }],
    ['a repository that is a path', { ...whole, repo: '../x' }], ['no number', { ...whole, number: '7' }], ['no commit', { ...whole, seen: { ...seen, head: undefined } }],
    ['a short commit', { ...whole, seen: { ...seen, head: 'aaaaaaa' } }], ['nothing seen', { ...whole, seen: undefined }], ['no branch seen', { ...whole, seen: { ...seen, base: 1 } }], ['no landing seen', { ...whole, seen: { ...seen, into: undefined } }],
    ['no word on merging by itself', { ...whole, seen: { ...seen, auto: 'no' } }], ['no list beneath', { ...whole, seen: { ...seen, beneath: null } }], ['a wrong number beneath', { ...whole, seen: { ...seen, beneath: [0] } }],
    ['changes without words', { ...whole, do: 'request_changes', text: ' \n' }], ['too many words', { ...whole, text: 'x'.repeat(16_385) }],
    ['a finding without its review', { ...whole, do: 'resolve', finding: ID(71) }], ['a finding that is a path', { ...whole, do: 'dismiss', review: ID(70), finding: '../../merge' }],
  ])('is refused with words: %s', (_, body) => {
    expect(decisionOf(body)).toEqual(expect.any(String));
  });

  it('holds only what a decision needs', () => {
    expect(decisionOf({ ...whole, review: ID(70), finding: ID(71), more: 1 })).toEqual({ ...whole, text: '' });
    expect(decisionOf({ ...whole, do: 'reopen', review: ID(70), finding: ID(71), text: ' why ' })).toEqual({ ...whole, do: 'reopen', review: ID(70), finding: ID(71), text: 'why' });
  });
});
