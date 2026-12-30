import { afterEach, describe, expect, it, vi } from 'vitest';

// The line about a review elsewhere in murmur.
const lib = await import(new URL('../dashboard/entire-line.js', import.meta.url).href) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const row = (more: object = {}): Record<string, unknown> =>
  ({ owner: 'ada', repo: 'harbor', number: 83, pr: 109, branch: 'feat/tides', readiness: 'in_review', sessions: ['web-builder'], ...more });

afterEach(() => vi.unstubAllGlobals());

describe('the reviews of a commit or a session', () => {
  it.each<[string, object, number]>([
    ['its branch', { repo: 'Ada/Harbor', branch: 'feat/tides' }, 1],
    ['another branch', { repo: 'ada/harbor', branch: 'main' }, 0],
    ['another repository', { repo: 'ada/web-app', branch: 'feat/tides' }, 0],
    ['no branch', { repo: 'ada/harbor', branch: null }, 0],
    ['a session of it', { session: 'web-builder' }, 1],
    ['another session', { session: 'reviewer' }, 0],
  ])('are found by %s', (_what, of, found) => {
    expect(lib.reviewsFor([row()], of)).toHaveLength(found);
  });

  it.each<[string, object[], string | null, string]>([
    ['none', [], null, ''],
    ['one', [row()], 'review harbor 109, in review', ''],
    ['a ready one without a pull request', [row({ pr: null, readiness: 'ready' })], 'review harbor 83, ready', ''],
    ['one of which Entire says nothing', [row({ readiness: 'unknown' })], 'review harbor 109', ''],
    ['two', [row(), row()], 'review harbor 109, in review', 'and 1 more'],
  ])('are said in one line: %s', (_what, rows, text, more) => {
    const says = lib.lineSays(rows);
    expect([says?.text ?? null, says?.more ?? '']).toEqual([text, more]);
  });

  it('keeps of the list only what the line needs, and nothing without a list', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { setItem: (k: string, v: string) => kept.set(k, v), getItem: (k: string) => kept.get(k) ?? null });
    lib.keepReviews(null);
    expect(lib.keptReviews()).toBeNull();
    lib.keepReviews({ at: 5, value: { rows: [row({ title: 'Show the tides' })] } });
    expect(lib.keptReviews()).toEqual({ at: 5, rows: [row()] });
  });

  it('does without a storage that refuses', () => {
    const refuse = (): never => { throw new Error('refused'); };
    vi.stubGlobal('sessionStorage', { setItem: refuse, getItem: refuse });
    lib.keepReviews({ at: 5, value: { rows: [] } });
    expect(lib.keptReviews()).toBeNull();
  });
});
