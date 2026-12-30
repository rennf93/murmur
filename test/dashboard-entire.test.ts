import { describe, expect, it } from 'vitest';

// What the Entire page says about reviews.
const lib = await import(new URL('../dashboard/entire-reviews.js', import.meta.url).href) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const row = (number: number, more: object = {}): Record<string, unknown> =>
  ({ owner: 'ada', repo: 'harbor', number, pr: 100 + number, title: 'Show the tides', group: 'progress', approval: false, sessions: [], ...more });
const asks = { id: 4, threadId: 2, sender: 'lead' };

describe('the reviews that need the owner', () => {
  it.each<[string, object, object[], unknown[]]>([
    ['nothing', {}, [asks], []],
    ['an approval that is missing', { approval: true }, [], [[true, null]]],
    ['an approval that is not known', { approval: null }, [], []],
    ['a quiet one with an approval that is missing', { approval: true, group: 'quiet' }, [], [[true, null]]],
    ['a dependency update, whatever waits', { approval: true, group: 'updates', sessions: ['lead'] }, [asks], []],
    ['a session of it that waits for an answer, the oldest message', { sessions: ['lead'] }, [asks, { ...asks, id: 9 }], [[false, asks]]],
    ['both', { approval: true, sessions: ['lead'] }, [asks], [[true, asks]]],
  ])('are those with %s', (_what, more, owed, expected) => {
    expect(lib.needing([row(7, more)], owed).map((n: { approval: boolean; asks: unknown }) => [n.approval, n.asks])).toEqual(expected);
  });

  const unknown = [row(1, { approval: null }), row(2, { approval: null, group: 'updates' }), row(3, { approval: null, group: 'quiet' }), row(4)];
  const bots = (n: number): object[] => Array.from({ length: n }, (_, i) => row(10 + i, { approval: true, group: 'updates' }));
  const one = 'one dependency update that waits for your approval';
  const two = '2 dependency updates that wait for your approval';
  const all = ['quiet', 'updates'];
  const quiet = row(5, { approval: null, group: 'quiet' });
  const shut = (n: number): string => 'Not looked at yet: ' + String(n) + ' in the closed groups. Open a group to look.';
  it.each<[string, object[], number, boolean, string[], string | null, string | null, string | null]>([
    ['nothing, all looked at', [row(1)], 0, false, [], 'Nothing needs you', null, null],
    ['nothing, all looked at, still asking', [row(1)], 0, true, [], 'Nothing needs you', null, null],
    ['one update waiting', bots(1), 0, false, [], 'Nothing needs you, except', null, one],
    ['two updates waiting', bots(2), 0, false, [], 'Nothing needs you, except', null, two],
    ['nothing known, still asking', unknown, 0, true, all, null, 'Still looking at 3 of 4.', null],
    ['nothing known, done asking', [...unknown, ...bots(1)], 0, false, all, null, '3 could not be looked at.', null],
    ['something, and more not known', unknown, 1, false, all, 'Needs you', '3 could not be looked at.', null],
    ['something, and updates waiting', bots(2), 1, false, [], 'Needs you', null, null],
    ['one in progress and a shut group', [row(1), quiet], 0, false, [], 'Nothing in progress needs you', shut(1), null],
    ['the same and updates waiting', [row(1), quiet, ...bots(1)], 0, false, ['updates'], 'Nothing in progress needs you', shut(1), null],
    ['only a shut group', [quiet, { ...quiet, number: 6 }], 0, false, [], 'Nothing is in progress', shut(2), null],
    ['something, and a shut group', [row(1), quiet], 1, true, [], 'Needs you', shut(1), null],
    ['one in progress not known yet and a shut group', [row(1, { approval: null }), row(2), quiet], 0, true, [], null, 'Still looking at 1 of 2.', null],
  ])('are headed rightly with %s', (_what, rows, need, asking, opened, title, note, updates) => {
    expect(lib.needsHead(rows, need, asking, new Set(opened), false)).toEqual({ title, note, updates });
  });

  it('say while a search opens groups by itself that nobody looked at them', () => {
    expect(lib.needsHead([row(1), quiet], 0, false, new Set(), true).note).toBe('Not looked at yet: 1. Clear the search and open a group to look.');
  });
});

describe('the groups of reviews', () => {
  it('lists the updates that wait first', () => {
    const bots = [row(1), row(2, { approval: null }), row(3, { approval: true })].map((r) => ({ ...r, group: 'updates' }));
    expect(lib.sections(bots, [], '', new Set())[2].rows.map((r: { number: number }) => r.number)).toEqual([3, 1, 2]);
    expect(lib.waitingUpdates(bots)).toBe(1);
  });

  const rows = [row(1, { approval: true }), row(2), row(3, { group: 'quiet', title: 'A dark theme', repo: 'web', pr: null }), row(4, { group: 'updates', title: 'Bump vite' })];
  const seen = (words: string, opened: string[] = []): unknown[] => lib.sections(rows, lib.needing(rows, []), words, new Set(opened))
    .map((s: { rows: Array<{ number: number }>; open: boolean }) => [s.rows.map((r) => r.number), s.open]);

  it.each<[string, string, string[], unknown[]]>([
    ['the last two shut, and what is on top left out', '', [], [[[2], true], [[3], false], [[4], false]]],
    ['one opened', '', ['quiet'], [[[2], true], [[3], true], [[4], false]]],
    ['a shut group with a hit open', 'DARK web', [], [[[], true], [[3], true], [[], false]]],
    ['a number of the pull request', '104', [], [[[], true], [[], false], [[4], true]]],
    ['only blanks as no search', '  ', [], [[[2], true], [[3], false], [[4], false]]],
  ])('show %s', (_what, words, opened, expected) => {
    expect(seen(words, opened)).toEqual(expected);
  });
});

const review = (more: object = {}): object => ({ owner: 'ada', repo: 'harbor', number: 7, pr: 107, status: 'open', head: 'abc', base: 'main', into: 'main', stop: null, github: null, gates: [], ...more });

describe('what stops a review', () => {
  it.each<[object, string]>([
    [{}, 'Ready to merge.'],
    [{ into: null }, 'Ready to merge.'],
    [{ into: 'release' }, 'Ready to merge into release.'],
    [{ status: 'merged' }, 'This review is merged.'],
    [{ status: '' }, 'This review is not open.'],
    [{ head: null }, 'The branch has no commit yet.'],
    [{ stop: { why: 'draft' } }, 'It is still a draft.'],
    [{ stop: { why: 'conflict' } }, 'It conflicts with main.'],
    [{ stop: { why: 'conflict' }, base: '' }, 'It conflicts with its base branch.'],
    [{ stop: { why: 'github' }, github: 'Review required' }, 'GitHub refuses the merge: Review required'],
    [{ stop: { why: 'gate', key: 'approvals' }, gates: [{ key: 'approvals', state: 'waiting' }] }, 'An approval is still missing.'],
    [{ stop: { why: 'gate', key: 'approvals' }, gates: [{ key: 'approvals', state: 'failed' }] }, 'Approvals: failed.'],
    [{ stop: { why: 'gate', key: 'base_checks' } }, 'Base checks: still open.'],
    [{ stop: { why: 'gate' } }, 'A gate: still open.'],
  ])('is said for %j', (more, said) => {
    expect(lib.stopSays(review(more))).toBe(said);
  });
});

describe('the checkpoints of a review', () => {
  it.each([
    [{ waiting: null, upload: null }, 'No checkout on this computer, so whether checkpoints wait for upload is not known.'],
    [{ waiting: 0, upload: 'automatic' }, 'No checkpoint waits for upload.'],
    [{ waiting: 1, upload: 'automatic' }, '1 checkpoint waits for the next git push.'],
    [{ waiting: 2, upload: 'manual' }, '2 checkpoints wait for upload: run entire checkpoint push --all. A git push does not send them.'],
    [{ waiting: 443, upload: 'off' }, 'Its checkpoints stay on this computer: uploading is off for this project.'],
  ])('are said for %j', (v, said) => {
    expect(lib.waitsSay(v)).toBe(said);
  });
});

describe('a try that brought nothing', () => {
  it.each<[string, string, string, object]>([
    ['signed-out', '', 'Sign in to Entire: run this on the computer that runs murmur.', { command: 'entire login' }],
    ['slow', '5m ago', 'Entire has not answered in time. What you see is from 5m ago.', {}],
    ['unknown', '', 'Entire answered in a way murmur does not know.', { link: 'Open entire.com' }],
    ['missing', '', 'Entire was not found on the computer that runs murmur. Install its command, sign in, then press Refresh.', { link: 'How to get Entire' }],
    ['refused', '', 'Entire said no: Forbidden.', {}],
  ])('says why: %s', (why, since, text, more) => {
    expect(lib.troubleSays({ why, text: 'Forbidden' }, since)).toEqual({ text, ...more });
  });
});

describe('the gates of a review', () => {
  it.each([['open', 1], ['merged', 0], ['closed', 0]])('%s shows %i', (status, n) => {
    expect(lib.gatesOf({ status, gates: ['checks'] })?.length ?? 0).toBe(n);
  });
});

describe('where a review leads', () => {
  it.each([
    ['its own address', 'https://entire.com/gh/ada/harbor/trails/9', 'https://entire.com/gh/ada/harbor/trails/9'],
    ['none given', null, 'https://entire.com/gh/ada/-/trails'],
    ['another site', 'https://entire.com.example/x', 'https://entire.com/gh/ada/-/trails'],
  ])('takes %s', (_, url, to) => expect(lib.entireUrl({ owner: 'ada', url })).toBe(to));

  it('finds the oldest message of the sessions that wait', () => {
    const owed = [{ sender: 'other', id: 1 }, { sender: 'web-builder', id: 2 }, { sender: 'web-builder', id: 3 }];
    expect([lib.askOf(['web-builder'], owed)?.id, lib.askOf([], owed)]).toEqual([2, null]);
  });

  it('only to GitHub and entire.com, whatever the names hold', () => {
    const odd = { owner: 'a/../b', repo: 'r?x', pr: 3 };
    expect(lib.pullUrl(odd)).toBe('https://github.com/a%2F..%2Fb/r%3Fx/pull/3');
    expect(lib.entireUrl(odd)).toBe('https://entire.com/gh/a%2F..%2Fb/-/trails');
    expect(lib.pullUrl({ ...odd, pr: null })).toBeNull();
    expect([lib.nameOfReview({ repo: 'harbor', pr: 3 }), lib.nameOfReview({ repo: 'harbor', number: 5, pr: null })]).toEqual(['harbor 3', 'harbor, Entire 5']);
  });
});

const decisions = await import(new URL('../dashboard/entire-decisions.js', import.meta.url).href) as Record<string, (...args: unknown[]) => never>;

describe('what a review offers', () => {
  const NONE = { approve: false, withdraw: false, request: false, ready: false, merge: false };
  const gate = (key: string, state: string): object => ({ key, state, blocking: true });
  const view = (more: object): object => ({ status: 'open', head: 'a'.repeat(40), auto: false, past: false, may: NONE, stop: null, gates: [], into: 'main',
    base: 'main', beneath: [], ...more });
  const shown = (more: object): unknown[] => (decisions.buttonsOf!(view(more)) as unknown as Array<{ do: string; main: boolean }>).map((b) => [b.do, b.main]);
  const missing = { stop: { why: 'gate', key: 'approvals' }, may: { ...NONE, approve: true } };

  it.each<[string, object, unknown[]]>([
    ['only what may names, in their order', { may: { ...NONE, merge: true, request: true, ready: true, withdraw: true } },
      [['withdraw', false], ['request_changes', false], ['ready', false], ['merge', false]]],
    ['Approve as the main one when an approval is all that is missing', { ...missing, gates: [gate('approvals', 'waiting'), gate('checks', 'passed')] },
      [['approve', true]]],
    ['a quiet Approve while something else is missing too', { ...missing, gates: [gate('approvals', 'waiting'), gate('checks', 'failed')] },
      [['approve', false]]],
    ['nothing without a commit', { head: null, may: { ...NONE, approve: true } }, []],
  ])('is %s', (_what, more, expected) => expect(shown(more)).toEqual(expected));

  it.each<[string, object, string | null]>([
    ['an open review nothing can be done on', {}, 'This account can decide nothing here.'],
    ['one that merges by itself', { auto: true }, null],
    ['one with a way past a gate', { past: true }, null],
    ['a merged one', { status: 'merged' }, null],
    ['one without a commit', { head: null }, null],
    ['one with a button', { may: { ...NONE, merge: true } }, null],
  ])('says why there is none on %s', (_what, more, expected) => expect(decisions.whyNone!(view(more))).toBe(expected));

  it('sends what was seen, and names what goes with a merge', () => {
    const v = view({ into: 'release/2', beneath: [{ number: 4 }, { number: 5 }], made: { list: [{ handle: null }, { handle: 'web' }] } });
    expect(decisions.seenOf!(v)).toEqual({ head: 'a'.repeat(40), base: 'main', into: 'release/2', beneath: [4, 5] });
    expect([decisions.mergeLabel!(v), decisions.mergeLabel!(view({ beneath: null })), decisions.madeBy!(v), decisions.madeBy!({ made: { trouble: 'x' } })])
      .toEqual(['Merge all 3', 'Merge', 'web', null]);
    expect((decisions.seenOf!(view({ beneath: null })) as unknown as { beneath: number[] }).beneath).toEqual([]);
  });

  it.each<[string, object, string]>([
    ['approve', { ok: true, told: 'web' }, 'Approved. Web was told.'],
    ['withdraw', { ok: true, told: null }, 'Approval withdrawn. No session was told.'],
    ['request_changes', { ok: true, told: null }, 'Changes requested. No session was told.'],
    ['ready', { ok: true, told: null }, 'Marked ready. No session was told.'],
    ['merge', { ok: true, into: 'trunk', told: 'web' }, 'Merged into trunk. Web was told.'],
    ['merge', { ok: true, told: 'web' }, 'Merged into main. Web was told.'],
    ['resolve', { ok: true }, 'Resolved.'],
    ['dismiss', { ok: true }, 'Dismissed.'],
    ['reopen', { ok: true }, 'Reopened.'],
    ['approve', { ok: false, why: 'moved', head: 'b'.repeat(40) }, 'The branch moved to bbbbbbb since you looked. Nothing was decided.'],
    ['approve', { ok: false, why: 'moved' }, 'The branch moved since you looked. Nothing was decided.'],
    ['approve', { ok: false, why: 'moved', head: null }, 'The branch has no commit any more.'],
    ['merge', { ok: false, why: 'changed' }, 'It changed since you looked. Nothing was decided.'],
    ['merge', { ok: false, why: 'busy' }, 'Another decision on it is under way. Nothing was sent.'],
    ['merge', { ok: false, why: 'merging' }, 'It is being merged already.'],
    ['merge', { ok: false, why: 'slow', unsure: true }, 'Entire has not answered. It may have done it.'],
    ['merge', { ok: false, why: 'refused' }, 'other: refused'],
  ])('says what %s came to: %j', (what, done, expected) => {
    const says = decisions.resultSays!(what, view({}), done, (d: { why: string }) => 'other: ' + d.why, (h: string) => h[0]!.toUpperCase() + h.slice(1));
    expect(says).toBe(expected);
  });
});
