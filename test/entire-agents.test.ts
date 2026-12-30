import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Agents } from '../src/entire-agents.js';
import type { Asked } from '../src/entire-view.js';
import { DAY, ago, signedIn, signedOut, stand, until } from './fixtures/entire-service.js';
import type { Reply, Stand } from './fixtures/entire-service.js';
import { git, newRepo } from './fixtures/tools.js';

const root = mkdtempSync(join(tmpdir(), 'mag-'));
const SESSIONS = '/api/v1/me/sessions?limit=200';
const STATUS = 'brain memories status --json';
const OUTGOING = 'checkpoint list --outgoing --json';
const dayAgo = (n: number): string => ago(n * DAY).slice(0, 10);
let s: Stand;
let home: string;

// So many commits at once, the first `recorded` of them with a checkpoint.
function commits(dir: string, total: number, recorded: number, { email = 'ada@example.com', daysAgo = 1, ref = 'refs/heads/main' } = {}): void {
  const at = String(Math.floor((Date.now() - daysAgo * DAY) / 1000)) + ' +0000';
  const stream = Array.from({ length: total }, (_, i) => {
    const message = 'Work ' + String(i) + (i < recorded ? '\n\nEntire-Checkpoint: cp' + String(i) : '') + '\n';
    return 'commit ' + ref + '\ncommitter Ada <' + email + '> ' + at + '\ndata ' + String(Buffer.byteLength(message)) + '\n' + message;
  }).join('\n');
  execFileSync('git', ['-C', dir, 'fast-import', '--quiet', '--force'], { input: stream });
}

function settings(folder: string, value: object = {}): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'settings.json'), JSON.stringify(value));
}

function repo(name: string, total: number, recorded: number, setUp = true): void {
  const dir = join(root, name);
  newRepo(dir);
  if (setUp) settings(join(dir, '.entire'));
  git(dir, ['config', 'user.email', 'ada@example.com']);
  commits(dir, total, recorded);
}

beforeAll(() => {
  repo('atline', 10, 9);
  repo('below', 9, 8);
  repo('unset', 2, 1, false);
  settings(join(root, 'everywhere', '.config', 'entire'), { global_enable: true });
  repo('idle', 0, 0);
  commits(join(root, 'idle'), 2, 2, { daysAgo: 8 });
  commits(join(root, 'idle'), 2, 2, { email: 'bob@example.com', ref: 'refs/heads/other' });
  commits(join(root, 'idle'), 2, 2, { ref: 'refs/entire/checkpoints/aa/x' });
  newRepo(join(root, 'noaddress'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

// One folder for both spellings of a name.
const checkouts = (names: string[]): Array<{ dir: string; shared: string; name: string }> => names.map((n) => {
  const dir = join(root, n.toLowerCase());
  return { dir, shared: dir, name: 'ada/' + n };
});
const waiting = (n: number): Reply => ({ out: { checkpoints: Array.from({ length: n }, (_, i) => ({ checkpoint_id: 'c' + String(i) })) } });
const facts = (n: number, served: string | null = '2026-12-30T01:00:00Z'): Reply => ({ out: { totals: { facts: n }, vitality: { last_served_at: served } } });
const session = (id: string, repoName: string, more: object = {}): object => ({ sessionId: id, repo_full_name: repoName, displayName: 'Tides', agent: 'Claude Code', lastActivityAt: ago(DAY), ...more });

function set(names = ['atline', 'below']): void {
  home = mkdtempSync(join(root, 'home'));
  s = stand(root, { home });
  vi.spyOn(s.page, 'repos').mockResolvedValue(checkouts(names));
  s.entire.answer({ 'auth status --json': signedIn, 'brain path': { out: '/x/repos/gh/a/b' }, [OUTGOING]: waiting(20), [STATUS]: facts(5), [SESSIONS]: { out: { sessions: [] } } });
}
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
afterEach(() => {
  s.page.stop();
  vi.useRealTimers();
});
// `again` is pressed once; after that the page only looks.
const agents = (again = false): Promise<Asked<Agents>> => {
  if (again) s.page.agents(true);
  return s.settled(() => s.page.agents());
};
const kept = (days: object): void => writeFileSync(join(home, 'entire-memories.json'), JSON.stringify(days));

describe('how the agents use the three', () => {
  it('counts the owner\'s own commits of the last week, and marks what is below or above its limit', async () => {
    set(['atline', 'below', 'idle', 'noaddress', 'Below']);
    s.entire.answer({ ['below: ' + OUTGOING]: waiting(21) });
    const { value } = await agents();
    expect(value!.repos.map((r) => ({ ...r, repo: r.repo.toLowerCase() }))).toEqual([
      { repo: 'ada/atline', commits: 10, recorded: 9, waiting: 20, upload: 'automatic', memories: { added: 0, since: dayAgo(0) }, asked: Date.parse('2026-12-30T01:00:00Z'), asking: false, marks: [] },
      { repo: 'ada/below', commits: 9, recorded: 8, waiting: 21, upload: 'automatic', memories: { added: 0, since: dayAgo(0) }, asked: Date.parse('2026-12-30T01:00:00Z'), asking: false, marks: ['checkpoints', 'waiting'] },
    ]);
    expect(value).toMatchObject({ brain: true, sessions: [], failed: [] });
    expect(statSync(join(home, 'entire-memories.json')).mode & 0o777).toBe(0o600);
  });

  it.each<[string, object, string, string[]]>([
    ['with the next push', { checkpoint_push_disabled: false, checkpoint_push_policy: 'automatic' }, 'automatic', ['waiting']],
    ['by hand', { checkpoint_push_disabled: false, checkpoint_push_policy: 'manual' }, 'manual', ['waiting']],
    ['by hand while the policy cannot be read', { checkpoint_push_policy_error: 'permission denied' }, 'manual', ['waiting']],
    ['never', { checkpoint_push_disabled: true, checkpoint_push_policy: 'manual' }, 'off', []],
  ])('says how checkpoints go up, and marks many only where they do: %s', async (_, more, upload, marks) => {
    set(['atline']);
    s.entire.answer({ [OUTGOING]: { out: { ...(waiting(21) as { out: object }).out, ...more } } });
    expect((await agents()).value!.repos).toMatchObject([{ waiting: 21, upload, marks }]);
  });

  it.each<[string, { name?: string; main?: string; user?: string }, boolean]>([
    ['nowhere', {}, false],
    ['in the project', { name: 'below' }, true],
    ['in the main checkout of a worktree', { main: 'below' }, true],
    ['for all projects', { user: 'everywhere' }, true],
  ])('says where Entire is not set up, and asks it nothing there: set up %s', async (_, { name = 'unset', main = name, user = '' }, setUp) => {
    set();
    s.page.set.env!.HOME = join(root, user);
    vi.spyOn(s.page, 'repos').mockResolvedValue([{ dir: join(root, name), shared: join(root, main, '.git'), name: 'ada/x' }]);
    expect((await agents()).value!.repos).toMatchObject([setUp ? { waiting: 20, upload: 'automatic', marks: ['checkpoints'] } : { waiting: null, upload: null, marks: ['setup'] }]);
    expect(s.entire.asked().includes(OUTGOING)).toBe(setUp);
  });

  it.each<[string, Record<string, number>, { added: number; since: string | null }, boolean]>([
    ['none since a count of 7 days ago', { [dayAgo(7)]: 5 }, { added: 0, since: null }, true],
    ['one since then', { [dayAgo(7)]: 4 }, { added: 1, since: null }, false],
    ['the oldest count is 6 days old', { [dayAgo(6)]: 5 }, { added: 0, since: dayAgo(6) }, false],
    ['none since a count of 8 days ago', { [dayAgo(8)]: 5 }, { added: 0, since: null }, true],
    ['some since a count of 8 days ago', { [dayAgo(8)]: 1 }, { added: 4, since: dayAgo(8) }, false],
    ['of two older counts the newer one counts', { [dayAgo(30)]: 1, [dayAgo(9)]: 5 }, { added: 0, since: null }, true],
    ['a count of 7 days ago beats an older one', { [dayAgo(9)]: 1, [dayAgo(7)]: 5 }, { added: 0, since: null }, true],
    ['some were retired since', { [dayAgo(7)]: 9 }, { added: 0, since: null }, true],
  ])('tells the new memories: %s', async (_, days, memories, marked) => {
    set(['atline']);
    kept({ 'ada/atline': days, 'ada/gone': { [dayAgo(9)]: 1 }, 'ada/quiet': { [dayAgo(2)]: 3, x: 'y' }, 'ada/void': { x: 'y' } });
    const { value } = await agents();
    expect(value!.repos[0]).toMatchObject({ memories, marks: marked ? ['memories'] : [] });
    const file = JSON.parse(readFileSync(join(home, 'entire-memories.json'), 'utf8')) as Record<string, object>;
    expect(Object.keys(file).sort()).toEqual(['ada/atline', 'ada/gone', 'ada/quiet']);
    // One count from 7 or more days ago stays: the newest.
    expect(Object.keys(file['ada/atline']!).filter((d) => d <= dayAgo(7))).toEqual(Object.keys(days).filter((d) => d <= dayAgo(7)).sort().slice(-1));
    expect(file['ada/atline']).toMatchObject({ [dayAgo(0)]: 5 });
  });

  it('starts anew where the kept counts are damaged, and says when they cannot be kept', async () => {
    set(['atline']);
    writeFileSync(join(home, 'entire-memories.json'), '[');
    expect((await agents()).value!.repos[0]!.memories).toEqual({ added: 0, since: dayAgo(0) });
    rmSync(home, { recursive: true });
    writeFileSync(home, 'a file where the folder should be');
    const { value } = await agents(true);
    expect(value!.failed).toEqual([{ repo: '', text: 'the counts of memories could not be kept' }]);
    expect(value!.repos[0]!.memories).toBeNull();
  });

  it('has one row for a session in ten repositories, the newest first, those of the last month', async () => {
    set([]);
    s.entire.answer({ [SESSIONS]: { out: { sessions: [
      ...Array.from({ length: 10 }, (_, i) => session('one', 'ada/r' + String(i), i === 3 ? { customName: 'By hand', lastActivityAt: ago(DAY / 2) } : {})),
      session('one', 'ada/r0'), session('two', '', { lastActivityAt: null, startedAt: ago(0), displayName: undefined, agent: undefined }),
      session('old', 'ada/r0', { lastActivityAt: ago(31 * DAY) }), session('', 'ada/r0'), session('never', 'x', { lastActivityAt: 'x', startedAt: null }),
    ] } } });
    s.broker = () => ({ handles: { one: 'tide-writer' } });
    const { value } = await agents();
    expect(value!.sessions).toEqual([
      { id: 'two', handle: null, name: '', agent: '', repos: [], at: Date.now() },
      { id: 'one', handle: 'tide-writer', name: 'Tides', agent: 'Claude Code', repos: Array.from({ length: 10 }, (_, i) => 'ada/r' + String(i)), at: Date.now() - DAY / 2 },
    ]);
  });

  it('asks nothing of Brain or Entire for a repository without commits of the week, and keeps its counts', async () => {
    set(['atline', 'idle', 'noaddress']);
    kept({ 'ada/idle': { [dayAgo(2)]: 3 } });
    await agents();
    const asked = s.entire.calls().map((c) => basename(c.cwd) + ': ' + c.args.join(' '));
    expect(asked.filter((a) => a.includes('brain memories') || a.includes('outgoing'))).toHaveLength(2);
    expect(asked.filter((a) => a.startsWith('idle: ') || a.startsWith('noaddress: '))).toEqual([]);
    expect(asked.filter((a) => a.includes('brain path'))).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(home, 'entire-memories.json'), 'utf8'))).toMatchObject({ 'ada/idle': { [dayAgo(2)]: 3 } });
  });

  const hang: Reply = { hang: true };
  const unanswered = { waiting: null, upload: null, memories: null, asked: null, asking: true };
  const first = async (ok: (value: Agents) => boolean): Promise<Agents> => {
    await until(() => {
      const { value } = s.page.agents();
      return value !== null && ok(value);
    });
    return s.page.agents().value!;
  };

  it('shows what git says while Brain, the sessions and brain path all hang', async () => {
    set(['below', 'atline']);
    s.entire.answer({ 'brain path': hang, [STATUS]: hang, [OUTGOING]: hang, [SESSIONS]: hang });
    expect(await first(() => true)).toEqual({ brain: true, sessions: null, failed: [], repos: [
      { repo: 'ada/atline', commits: 10, recorded: 9, ...unanswered, marks: [] },
      { repo: 'ada/below', commits: 9, recorded: 8, ...unanswered, marks: ['checkpoints'] },
    ] });
  });

  it('fills one row while Brain hangs in another', async () => {
    set();
    s.entire.answer({ ['below: ' + STATUS]: hang });
    const value = await first((v) => v.repos.some((r) => !r.asking));
    expect(value.repos).toMatchObject([{ repo: 'ada/atline', asking: false, waiting: 20, memories: { added: 0 } }, { repo: 'ada/below', ...unanswered }]);
  });

  it('keeps the rows it has filled while it asks again', async () => {
    set(['atline']);
    const { value } = await agents();
    s.entire.answer({ [STATUS]: hang });
    const told = s.page.told.length;
    s.page.agents(true);
    await until(() => s.entire.asked().filter((a) => a === STATUS).length === 2);
    expect(s.page.agents()).toMatchObject({ asking: true, value });
    expect(s.page.told).toHaveLength(told);
  });

  // git that answers only once `open` is there.
  const heldGit = (open: string): void => {
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const file = join(s.page.set.env!.PATH!.split(delimiter)[0]!, 'git');
    writeFileSync(file, '#!/bin/sh\nuntil [ -e "' + open + '" ]; do sleep 0.01; done\nexec "' + real + '" "$@"\n');
    chmodSync(file, 0o755);
  };

  it.each(['before', 'after'])('has the sessions that come %s the repositories while Brain still hangs', async (when) => {
    set(['atline']);
    s.entire.answer({ [STATUS]: hang, [SESSIONS]: { out: { sessions: [session('one', 'ada/atline')] } } });
    const open = join(home, 'git-may-answer');
    let answer = (): void => {};
    if (when === 'before') heldGit(open);
    s.broker = () => {
      if (when === 'before') {
        writeFileSync(open, '');
        return { handles: {} };
      }
      return new Promise((go) => { answer = () => go({ handles: {} }); });
    };
    if (when === 'after') {
      expect((await first(() => true)).sessions).toBeNull();
      await until(() => s.entire.asked().includes(SESSIONS), () => answer());
    }
    const value = await first((v) => { answer(); return v.sessions !== null; });
    expect(value).toMatchObject({ sessions: [{ id: 'one' }], repos: [{ asking: true }] });
  });

  it('says once that the counts cannot be kept, for two repositories', async () => {
    set();
    rmSync(home, { recursive: true });
    writeFileSync(home, 'a file where the folder should be');
    const { value } = await agents();
    expect(value!.failed).toEqual([{ repo: '', text: 'the counts of memories could not be kept' }]);
    expect(value!.repos.map((r) => [r.asking, r.memories])).toEqual([[false, null], [false, null]]);
  });

  const refused = { code: 1, out: { status: 500, detail: 'broken' } };
  it.each<[string, Record<string, Reply>, object]>([
    ['nobody is signed in', { [SESSIONS]: { code: 1, err: 'x' }, 'auth status --json': signedOut }, { sessions: null, failed: [{ repo: '', text: 'nobody is signed in to Entire on this computer' }] }],
    ['Entire refuses the sessions', { [SESSIONS]: refused }, { sessions: null, failed: [{ repo: '', text: 'broken' }] }],
    ['the sessions are rubbish', { [SESSIONS]: { out: 'not json' } }, { sessions: null, failed: [{ repo: '', text: 'the answer is not JSON' }] }],
    ['the sessions are no list', { [SESSIONS]: { out: {} } }, { sessions: null, failed: [{ repo: '', text: 'no list of sessions' }] }],
    ['Brain refuses', { [STATUS]: refused }, { repos: [{ memories: null, asked: null }], failed: [{ repo: 'ada/atline', text: 'broken' }] }],
    ['Brain answers rubbish', { [STATUS]: { out: 'x' } }, { repos: [{ memories: null }], failed: [{ repo: 'ada/atline', text: 'the answer is not JSON' }] }],
    ['Brain has no count', { [STATUS]: { out: {} } }, { repos: [{ memories: null }], failed: [{ repo: 'ada/atline', text: 'Brain does not say how many memories there are' }] }],
    ['what waits cannot be said', { [OUTGOING]: refused }, { repos: [{ waiting: null, upload: null }], failed: [] }],
    ['there is no Brain', { 'brain path': { code: 1, err: "the entire-brain plugin is not installed" } }, { brain: false, repos: [{ memories: null, asked: null, commits: 10, marks: [] }], failed: [] }],
  ])('stands without the part when %s', async (_, replies, expected) => {
    set(['atline']);
    s.entire.answer(replies);
    expect((await agents()).value).toMatchObject(expected);
  });

  it.each([['torn', '.git/refs/heads/gone', 'a'.repeat(40) + '\n'], ['muddled', '.git/config', '[']])('names a repository git cannot read: %s', async (name, file, content) => {
    repo(name, 1, 1);
    writeFileSync(join(root, name, file), content);
    set([name]);
    expect((await agents()).value).toMatchObject({ repos: [], failed: [{ repo: 'ada/' + name, text: 'git could not list its commits' }] });
  });

  it('sorts repositories with as many commits by name', async () => {
    repo('twin', 9, 9);
    set(['twin', 'below']);
    expect((await agents()).value!.repos.map((r) => r.repo)).toEqual(['ada/below', 'ada/twin']);
  });

  it('keeps the counts under MURMUR_HOME when no home is given', async () => {
    const folder = mkdtempSync(join(root, 'env'));
    s = stand(root, { home: undefined } as object, { MURMUR_HOME: folder });
    vi.spyOn(s.page, 'repos').mockResolvedValue(checkouts(['atline']));
    s.entire.answer({ [STATUS]: facts(5), 'brain path': { out: '/x/repos/gh/a/b' } });
    await agents();
    expect(statSync(join(folder, 'entire-memories.json')).isFile()).toBe(true);
  });
});
