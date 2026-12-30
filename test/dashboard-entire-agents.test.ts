import { describe, expect, it } from 'vitest';

// What the Entire page says about the agents.
const lib = await import(new URL('../dashboard/entire-agents.js', import.meta.url).href) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const repo = (more: object = {}): Record<string, unknown> =>
  ({ repo: 'ada/harbor', commits: 10, recorded: 10, waiting: 0, memories: { added: 2, since: null }, asked: 5, asking: false, marks: [], ...more });
const failed = { repo: 'ada/juno', text: 'no' };

describe('the headline of the agents', () => {
  const bad = repo({ marks: ['waiting'] });
  it.each<[string, object[], object[], string]>([
    ['all right', [repo(), repo()], [], 'Everything looks right in 2 repositories.'],
    ['one repository', [repo()], [], 'Everything looks right in 1 repository.'],
    ['some marked', [repo(), bad, bad], [], '2 of 3 repositories need a look.'],
    ['the only one marked', [bad], [], '1 of 1 repository needs a look.'],
    ['waiting not known', [repo({ waiting: null })], [], 'Nothing looks wrong in what could be read of 1 repository.'],
    ['memories not known', [repo({ memories: null })], [], 'Nothing looks wrong in what could be read of 1 repository.'],
    ['one not read', [repo()], [failed], 'Nothing looks wrong in what could be read of 1 repository.'],
    ['only the sessions failed', [repo()], [{ repo: '', text: 'no' }], 'Everything looks right in 1 repository.'],
    ['no work', [], [], 'No commits of yours in the last 7 days.'],
    ['none read', [], [failed], 'No repository could be read.'],
    ['some still asked', [repo({ asking: true }), bad, repo()], [], 'Still asking about 1 of 3 repositories.'],
    ['the only one still asked', [repo({ asking: true, waiting: null, memories: null })], [], 'Still asking about 1 of 1 repository.'],
  ])('is true with %s', (_what, repos, wrong, expected) => {
    expect(lib.headline({ repos, failed: wrong })).toBe(expected);
  });

  it.each<[string, boolean, string[]]>([
    ['first once all have answered', false, ['b', 'a']],
    ['where they are while one is still asked', true, ['a', 'b']],
  ])('has those that need a look %s', (_what, asking, order) => {
    const got = lib.ordered([repo({ repo: 'a', asking }), repo({ repo: 'b', marks: ['memories'] })]);
    expect(got.map((r: { repo: string }) => r.repo)).toEqual(order);
  });
});

describe('the cells of the agents', () => {
  it('rounds a share down, so a marked one never reads as 90%', () => {
    expect(lib.percent({ recorded: 896, commits: 1000 })).toBe('89%');
  });

  it.each<[object, string]>([
    [{ memories: null }, 'not known'],
    [{ memories: { added: 0, since: null } }, '0'],
    [{ memories: { added: 3, since: '2026-12-29' } }, '3 since Dec 29'],
  ])('says the new memories of %o', (more, expected) => {
    expect(lib.memoriesSays(repo(more).memories)).toBe(expected);
  });

  it.each<[string, object, string | null]>([
    ['a time', {}, null],
    ['never asked', { asked: null }, 'never'],
    ['Brain said nothing', { asked: null, memories: null }, 'not known'],
  ])('tells never from not known: %s', (_what, more, expected) => {
    expect(lib.askedSays(repo(more))).toBe(expected);
  });

  it.each<[string, string[], string]>([
    ['set up', [], 'asking'],
    ['not set up', ['setup'], '-'],
  ])('says asking, not not known or never, while a repository %s is asked', (_what, marks, waiting) => {
    const r = repo({ asking: true, waiting: null, upload: null, memories: null, asked: null, marks });
    expect([lib.waitingSays(r), lib.memoriesSays(r.memories, r.asking), lib.askedSays(r)]).toEqual([waiting, 'asking', 'asking']);
  });

  it('names one repository and counts several', () => {
    expect([lib.inSays(['harbor']), lib.inSays(['a', 'b'])]).toEqual(['in harbor', 'in 2 repositories']);
  });

  it('has one sentence for each mark the server sets', () => {
    expect(Object.keys(lib.MARKS)).toEqual(['checkpoints', 'setup', 'waiting', 'memories']);
    expect(lib.marksSay(repo({ marks: ['checkpoints', 'memories'] }))).toBe('Some commits have no checkpoint. Is Entire on in every session\'s folder? '
      + 'Commits, but no new memory in 7 days. Tell the agents to record what lasts.');
  });

  it.each([
    ['automatic', 24, ['waiting'], '24', 'The checkpoints that wait go up with the next git push.'],
    ['manual', 24, ['waiting'], '24', 'The checkpoints that wait go up when you run entire checkpoint push --all, not with a git push.'],
    ['off', 443, [], 'kept here', ''],
    [null, null, [], 'not known', ''],
    [null, null, ['setup'], '-', 'Entire is not set up in this project.'],
  ])('says what sends the checkpoints that wait, uploading %s, %s of them, marked %j', (upload, waiting, marks, cell, sentence) => {
    const r = repo({ upload, waiting, marks });
    expect([lib.waitingSays(r), lib.marksSay(r)]).toEqual([cell, sentence]);
  });
});
