import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Picked } from '../src/entire.js';
import { compare } from '../src/entire-compare.js';
import { checkpointRef, commit, git, newRepo } from './fixtures/tools.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mc-')));
const env = { PATH: process.env.PATH, HOME: join(root, 'user'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const DAY = 86_400_000;
const NOW = Date.parse('2026-03-10T12:00:00Z');
// git gets a minute here: on a busy computer its usual 5 s can pass before it has started.
const AT_NOW = { now: NOW, limitMs: 60_000 };
// The commit of the fixture was made an hour ago, the repository picked two days ago.
const MADE = NOW - 3_600_000;
const SINCE = NOW - 2 * DAY;
const id = (letter: string): string => '01M5' + letter.repeat(22);
const iso = (at: number): string => new Date(at).toISOString();
const one = join(root, 'one');
let sha = '';

function checkpoint(dir: string, name: string, sessions: Array<[string, string?]>, version = '0.14.1'): void {
  checkpointRef(dir, id(name), {
    'metadata.json': JSON.stringify({ cli_version: version, sessions: sessions.map(() => ({})) }),
    ...Object.fromEntries(sessions.map(([session, agent = 'Claude Code'], n) => [n + '/metadata.json', JSON.stringify({ session_id: session, agent })])),
  });
}
const trailer = (...names: string[]): string => names.map((n) => '\n\nEntire-Checkpoint: ' + id(n)).join('');

beforeAll(() => {
  vi.stubEnv('HOME', env.HOME);
  vi.stubEnv('CLAUDE_CONFIG_DIR', '');
  vi.stubEnv('MURMUR_HOME', join(root, 'none'));
  newRepo(one);
  sha = commit(one, 'Add the limit' + trailer('A'), ['a'], iso(MADE));
  // Squashed: the same session twice, another tool, and an old id that no ref can hold.
  commit(one, 'Squashed' + trailer('A', 'B') + '\n\nEntire-Checkpoint: 0123456789ab', [], iso(MADE));
  checkpoint(one, 'A', [['s1']]);
  checkpoint(one, 'B', [['s1'], ['other', 'Codex']]);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const picked = (dir: string, since = SINCE, name = 'one'): Picked => ({ dir, shared: join(dir, '.git'), name, place: 'as-is', since });
type Line = [event: string, at: number, extra?: object];
function home(lines: Array<Line | string>, repos = [picked(one)]): string {
  const dir = mkdtempSync(join(root, 'home-'));
  writeFileSync(join(dir, 'entire.json'), JSON.stringify({ mode: 'compare', repos }));
  writeFileSync(join(dir, 'entire-notes-2026-03-10.jsonl'), lines.map((line) => (typeof line === 'string' ? line
    : JSON.stringify({ event: line[0], at: line[1], session: 's1', shared: join(one, '.git'), by: null, ...line[2] }))).join('\n') + '\n');
  return dir;
}
const run = (dir: string, days?: number): ReturnType<typeof compare> => compare(dir, { ...AT_NOW, env, ...(days === undefined ? {} : { days }) });

type Row = 'both' | 'missed' | 'early' | 'entireOwn';
const BEFORE = MADE - 1000;
const AFTER = MADE + 1000;
const OLD = { began: SINCE - 1 };

describe('a commit and the session its checkpoint names', () => {
  it.each<[string, Row, Array<Line | string>]>([
    ['a prompt before the commit', 'both', [['prompt', BEFORE]]],
    ['a stop before the commit', 'both', [['stop', BEFORE]]],
    ['no note at all', 'missed', []],
    ['a session-start alone', 'missed', [['session-start', BEFORE]]],
    ["a prompt in the commit's own second", 'both', [['prompt', MADE + 999]]],
    ["a stop in the commit's own second", 'missed', [['stop', MADE + 999]]],
    ['a prompt after the commit', 'missed', [['prompt', AFTER, { began: SINCE + 1 }]]],
    ['a session that began after since and lost its first notes', 'missed', [['stop', AFTER, { began: SINCE }]]],
    ['a later note without began', 'missed', [['stop', AFTER]]],
    ['an old session in the middle of a turn', 'early', [['stop', AFTER, OLD]]],
    ['a turn that was compacted', 'early', [['session-start', BEFORE, OLD], ['stop', AFTER, OLD]]],
    ["a project with Entire's own hooks", 'entireOwn', [['prompt', BEFORE, { by: 'project' }]]],
    ['hooks in the project from the middle of the session on', 'both', [['prompt', BEFORE], ['stop', AFTER, { by: 'project' }]]],
    ['a note of another session or repository', 'missed', [['prompt', BEFORE, { session: 's2' }], ['prompt', BEFORE, { shared: '/x/.git' }]]],
    ['damaged lines', 'missed', ['{', '', 'null', '{"at":1,"event":"prompt","session":"s1"}']],
  ])('%s: %s', async (_name, row, lines) => {
    const got = await run(home(lines));
    const found = { both: got.both, missed: got.missed.filter((m) => m.sha === sha).length, early: got.early, entireOwn: got.entireOwn };
    // Two commits name the session, each is one pair.
    expect(found).toEqual({ both: 0, missed: 0, early: 0, entireOwn: 0, [row]: row === 'missed' ? 1 : 2 });
    expect(got.from).toEqual([{ repo: 'one', at: SINCE }]);
  });

  it('shows a missed one with commit, title and session', async () => {
    expect((await run(home([]))).missed).toContainEqual({ repo: 'one', sha, title: 'Add the limit', at: MADE, session: 's1' });
  });

  it.each<[string, Row, number, number[]]>([
    ['made after since, noted only between', 'missed', MADE - DAY, [BEFORE]],
    ['made before since', 'early', SINCE - 1000, [BEFORE]],
    ['made before since, noted before that', 'both', SINCE - 1000, [SINCE - 2000]],
  ])('wants the note from before the work, also after a rebase: %s', async (_name, row, made, notes) => {
    const dir = mkdtempSync(join(root, 'rebased-'));
    newRepo(dir);
    commit(dir, 'Rebased' + trailer('A'), [], iso(MADE));
    // As a rebase leaves it: the first date as the author's, a later one as the committer's.
    git(dir, ['commit', '--amend', '-q', '--allow-empty', '--no-edit', '--date', iso(made)], '', { GIT_COMMITTER_DATE: iso(MADE) });
    checkpoint(dir, 'A', [['s1']]);
    const got = await run(home(notes.map((at): Line => ['prompt', at, { shared: join(dir, '.git') }]), [picked(dir)]));
    expect({ both: got.both, missed: got.missed.length, early: got.early }).toEqual({ both: 0, missed: 0, early: 0, [row]: 1 });
  });
});

describe('a session of another computer', () => {
  // Claude's folder with these transcripts, beside a file that is none of its folders. Null: no such folder.
  function claude(sessions: string[] | null): string {
    const dir = mkdtempSync(join(root, 'claude-'));
    if (sessions === null) return dir;
    mkdirSync(join(dir, 'projects', '-one'), { recursive: true });
    for (const name of ['.DS_Store', ...sessions.map((s) => '-one/' + s + '.jsonl')]) writeFileSync(join(dir, 'projects', name), '');
    return dir;
  }

  // The squashed commit names an old checkpoint: it is counted without any session.
  it.each<[string, { missed: number; elsewhere: number }, string[] | null, Line[]]>([
    ['no note and no transcript', { missed: 0, elsewhere: 2 }, ['s2'], []],
    ['no note, but its transcript', { missed: 2, elsewhere: 1 }, ['s1'], []],
    ['a note after the commit and no transcript', { missed: 2, elsewhere: 1 }, ['s2'], [['stop', AFTER]]],
    ['no folder of transcripts', { missed: 2, elsewhere: 1 }, null, []],
  ])('%s', async (_name, counts, sessions, lines) => {
    const dir = claude(sessions);
    const got = await compare(home(lines), { ...AT_NOW, env: { ...env, CLAUDE_CONFIG_DIR: dir } });
    expect({ missed: got.missed.length, elsewhere: got.elsewhere }).toEqual(counts);
  });

  it("looks in the user's own folder unless Claude is told another", async () => {
    const user = mkdtempSync(join(root, 'user-'));
    renameSync(claude(['s2']), join(user, '.claude'));
    expect((await compare(home([]), { ...AT_NOW, env: { ...env, HOME: user } })).elsewhere).toBe(2);
  });
});

describe('the period', () => {
  it('starts for each repository when it was picked, at the earliest days ago', async () => {
    const two = join(root, 'two');
    newRepo(two);
    commit(two, 'Before it was picked' + trailer('A'), [], iso(MADE - DAY));
    commit(two, 'Older than the week' + trailer('A'), [], iso(NOW - 7.5 * DAY));
    commit(two, 'Kept' + trailer('A'), [], iso(MADE));
    checkpoint(two, 'A', [['s1']]);
    const titles = async (since: number, days?: number): Promise<string[]> => (await run(home([], [picked(two, since, 'two')]), days)).missed.map((m) => m.title);
    expect(await titles(MADE - 1000)).toEqual(['Kept']);
    expect(await titles(0)).toEqual(['Kept', 'Before it was picked']);
    expect(await titles(0, 90)).toEqual(['Kept', 'Older than the week', 'Before it was picked']);
    const both = await run(home([], [picked(one), picked(two, MADE - 1000, 'two')]));
    expect(both.from).toEqual([{ repo: 'one', at: SINCE }, { repo: 'two', at: MADE - 1000 }]);
  });
});

describe('a date out of order', () => {
  it('does not hide the commits behind it', async () => {
    const dir = join(root, 'order');
    newRepo(dir);
    commit(dir, 'Kept' + trailer('A'), [], iso(MADE));
    // One git for each, not the three of commit().
    for (const hours of [2, 3, 4, 5, 6, 7]) git(dir, ['commit', '-q', '--allow-empty', '-m', 'Older than since'], '', { GIT_COMMITTER_DATE: iso(MADE - hours * 3_600_000) });
    checkpoint(dir, 'A', [['s1']]);
    expect((await run(home([], [picked(dir, MADE - 1000)]))).missed.map((m) => m.title)).toEqual(['Kept']);
  });
});

describe('a checkpoint that is not on this computer', () => {
  it('counts each such commit once, also an old id', async () => {
    const dir = join(root, 'away');
    newRepo(dir);
    commit(dir, 'Gone' + trailer('D', 'E'), [], iso(MADE));
    commit(dir, 'Old id\n\nEntire-Checkpoint: 0123456789ab', [], iso(MADE));
    commit(dir, 'Half here' + trailer('A', 'D'), [], iso(MADE));
    commit(dir, 'Here' + trailer('A'), [], iso(MADE));
    commit(dir, 'None', [], iso(MADE));
    checkpoint(dir, 'A', [['s1']]);
    const got = await run(home([], [picked(dir)]));
    expect([got.elsewhere, got.missed.length, got.reason]).toEqual([3, 2, undefined]);
  });
});

describe('noted without a checkpoint', () => {
  it.each<[string, Line[], string[]]>([
    ['a commit in the turn', [['prompt', BEFORE, { session: 's9' }], ['stop', AFTER, { session: 's9' }]], ['s9']],
    ["a prompt in the commit's own second", [['prompt', MADE + 999, { session: 's9' }], ['stop', AFTER, { session: 's9' }]], ['s9']],
    ['a commit between two turns', [['prompt', BEFORE - 2000, { session: 's9' }], ['stop', BEFORE, { session: 's9' }], ['stop', AFTER, { session: 's9' }]], []],
    ['a turn without its stop', [['prompt', BEFORE, { session: 's9' }]], []],
    ['a session a checkpoint names', [['prompt', BEFORE], ['stop', AFTER]], []],
    ["a project with Entire's own hooks", [['prompt', BEFORE, { session: 's9', by: 'project' }], ['stop', AFTER, { session: 's9', by: 'project' }]], []],
  ])('%s', async (_name, lines, sessions) => {
    expect((await run(home(lines))).unrecorded).toEqual(sessions.map((session) => ({ repo: 'one', session })));
  });
});

describe('what cannot be read', () => {
  it('gives the reason of a checkpoint', async () => {
    const dir = join(root, 'old');
    newRepo(dir);
    commit(dir, 'Old' + trailer('C'), [], iso(MADE));
    checkpoint(dir, 'C', [['s1']], '0.12.0');
    expect((await run(home([], [picked(dir)]))).reason).toContain('only 0.13 and 0.14');
  });

  it('gives a reason for a repository that is gone, and does without notes', async () => {
    const dir = mkdtempSync(join(root, 'home-'));
    writeFileSync(join(dir, 'entire.json'), JSON.stringify({ repos: [picked(join(root, 'gone'))] }));
    mkdirSync(join(dir, 'x'));
    expect((await run(dir)).reason).toBe('a repository on this computer cannot be read');
    expect(await compare(join(root, 'no-home'), { env: {} })).toEqual({ from: [], both: 0, missed: [], unrecorded: [], early: 0, entireOwn: 0, elsewhere: 0 });
  });
});
