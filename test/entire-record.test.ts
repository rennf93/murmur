import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Picked } from '../src/entire.js';
import { record } from '../src/entire-record.js';
import { commit, fakeTool, git, newRepo } from './fixtures/tools.js';

// Every process and every file the module reaches for.
const seen = vi.hoisted(() => ({ processes: [] as string[], files: [] as string[] }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: (...args: unknown[]) => {
    seen.processes.push(String(args[0]));
    return (actual.execFile as (...a: unknown[]) => unknown)(...args);
  } };
});
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const noted = <T extends (...args: never[]) => unknown>(fn: T): T => Object.assign(((...args: never[]) => {
    seen.files.push(String(args[0]));
    return fn(...args);
  }) as T, fn);
  return { ...actual, readFileSync: noted(actual.readFileSync), statSync: noted(actual.statSync), realpathSync: noted(actual.realpathSync) };
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mr-')));
const user = join(root, 'user');
const bin = join(root, 'bin');
const work = join(root, 'work');
const one = join(work, 'one');
const two = join(work, 'two');
const tree = join(root, 'tree');
const elsewhere = join(root, 'elsewhere');
const NOON = Date.parse('2026-03-10T12:00:00Z');
let entire: ReturnType<typeof fakeTool>;
let home = '';

const picked = (dir: string): Picked => ({ dir, shared: join(dir, '.git'), name: dir.slice(work.length + 1), place: 'as-is', since: 1 });
const set = (content: unknown): void => writeFileSync(join(home, 'entire.json'), typeof content === 'string' ? content : JSON.stringify(content));
const compare = (folders: string[] = []): void => set({ mode: 'compare', repos: [picked(one), picked(two)], folders });
const env = (project?: string): NodeJS.ProcessEnv => ({
  PATH: bin + ':' + process.env.PATH!, HOME: user, MURMUR_HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  ...(project === undefined ? {} : { CLAUDE_PROJECT_DIR: project }),
});
const payload = (cwd: string, extra: object = {}): string => JSON.stringify({ session_id: 's1', cwd, ...extra });
const notes = (day = '2026-03-10'): Array<Record<string, unknown>> => {
  const file = join(home, 'entire-notes-' + day + '.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) : [];
};

beforeAll(() => {
  vi.stubEnv('HOME', user);
  vi.stubEnv('MURMUR_HOME', join(root, 'none'));
  mkdirSync(user);
  mkdirSync(bin);
  entire = fakeTool(bin, 'entire', '');
  newRepo(one);
  commit(one, 'Start', ['a']);
  git(one, ['worktree', 'add', '-q', tree, '-b', 'side']);
  newRepo(two);
  newRepo(elsewhere);
});
beforeEach(() => {
  home = mkdtempSync(join(root, 'home-'));
  seen.processes.length = 0;
  seen.files.length = 0;
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

// Every file below the root but murmur's homes.
function outside(dir = root): Record<string, string> {
  const all: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (dir === root && entry.name.startsWith('home-')) continue;
    if (entry.isDirectory()) Object.assign(all, outside(path));
    else all[path] = readFileSync(path, 'base64');
  }
  return all;
}

describe('a hook beside compare', () => {
  it.each([
    ['no entire.json', undefined],
    ['mode off', { mode: 'off', repos: [] }],
    ['mode record, which is not built yet', { mode: 'record', repos: [] }],
  ])('reads one file and starts nothing with %s', async (_name, content) => {
    if (content !== undefined) set(content);
    seen.files.length = 0;
    await record('session-start', payload(one), { env: env(), cwd: one });
    expect(seen.files).toEqual([join(home, 'entire.json')]);
    expect(seen.processes).toEqual([]);
    expect(readdirSync(home)).toEqual(content === undefined ? [] : ['entire.json']);
  });

  it('notes the event, asks git once, and leaves every other file as it was', async () => {
    compare();
    const transcript = join(root, 'transcript.jsonl');
    writeFileSync(transcript, '{}');
    const before = outside();
    await record('prompt', payload(one, { transcript_path: transcript }), { env: env(), cwd: tree, now: NOON });
    expect(notes()).toEqual([{ at: NOON, event: 'prompt', session: 's1', shared: join(one, '.git'), by: null, began: statSync(transcript).birthtimeMs }]);
    expect(seen.processes).toEqual(['git']);
    expect(entire.calls()).toEqual([]);
    expect(outside()).toEqual(before);
  });

  it('leaves began out without a transcript, and says who records the folder of the session', async () => {
    compare();
    mkdirSync(join(user, '.claude'), { recursive: true });
    writeFileSync(join(user, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'entire hooks claude-code stop' }] }] } }));
    await record('stop', payload(one, { transcript_path: join(root, 'gone') }), { env: env(), cwd: one, now: NOON });
    rmSync(join(user, '.claude'), { recursive: true });
    expect(notes()).toEqual([{ at: NOON, event: 'stop', session: 's1', shared: join(one, '.git'), by: 'user' }]);
  });

  it('takes a picked folder that is gone as it is written', async () => {
    compare([join(root, 'gone')]);
    await record('prompt', payload(one), { env: env(), cwd: one, now: NOON });
    expect(notes()).toHaveLength(1);
  });

  it('writes a line for each picked repository in a picked folder, without git', async () => {
    const link = join(root, 'link');
    symlinkSync(work, link);
    compare([work]);
    await record('prompt', payload('/ignored'), { env: env(link), cwd: elsewhere, now: NOON });
    rmSync(link);
    expect(notes().map((n) => n.shared)).toEqual([join(one, '.git'), join(two, '.git')]);
    expect(seen.processes).toEqual([]);
  });

  it.each([
    ['a repository that is not picked', (): [string, string] => [payload(elsewhere), elsewhere]],
    ['no repository', (): [string, string] => [payload(root), root]],
    ['a folder that is gone', (): [string, string] => [payload(join(root, 'gone')), join(root, 'gone')]],
    ['no session', (): [string, string] => [JSON.stringify({ cwd: one }), one]],
    ['no folder', (): [string, string] => [JSON.stringify({ session_id: 's1' }), one]],
    ['no JSON', (): [string, string] => ['not json', one]],
  ])('notes nothing for %s', async (_name, given) => {
    compare();
    const [text, cwd] = given();
    await expect(record('prompt', text, { env: env(), cwd, now: NOON })).resolves.toBeUndefined();
    expect(notes()).toEqual([]);
  });

  it('asks git nothing when nothing is picked', async () => {
    set({ mode: 'compare' });
    await record('prompt', payload(one), { env: env(), cwd: one });
    expect(seen.processes).toEqual([]);
  });

  it('takes the environment, the folder and the clock of the process when given none', async () => {
    const at = vi.spyOn(Date, 'now').mockReturnValue(NOON);
    vi.stubEnv('MURMUR_HOME', home);
    vi.stubEnv('CLAUDE_PROJECT_DIR', '');
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(one);
    compare();
    await record('session-end', payload(one));
    expect(notes()).toMatchObject([{ at: NOON, event: 'session-end' }]);
    cwd.mockRestore();
    at.mockRestore();
    vi.stubEnv('MURMUR_HOME', join(root, 'none'));
  });

  it.each([
    ['a damaged entire.json', (): void => set('{')],
    ['a home that cannot be written', (): void => { compare(); chmodSync(home, 0o500); }],
  ])('never throws with %s', async (_name, broken) => {
    broken();
    await expect(record('session-start', payload(one), { env: env(), cwd: one })).resolves.toBeUndefined();
    chmodSync(home, 0o700);
    expect(readdirSync(home)).toEqual(['entire.json']);
  });

  it('loses no line to another hook, also around midnight', async () => {
    compare([work]);
    const midnight = Date.parse('2026-03-11T00:00:00Z');
    await Promise.all(Array.from({ length: 20 }, (_, i) => record('prompt', payload(work), { env: env(), now: midnight - 10 + i })));
    expect(notes('2026-03-10')).toHaveLength(20);
    expect(notes('2026-03-11')).toHaveLength(20);
  });

  it('removes notes of more than 30 days at a session-start, and nothing else', async () => {
    compare();
    const old = (day: string): string => 'entire-notes-' + day + '.jsonl';
    // 31, 30 and 29 days before 10 March.
    const names = [old('2026-02-07'), old('2026-02-08'), old('2026-02-09'), 'entire-state.json', 'old.jsonl'];
    for (const name of names) writeFileSync(join(home, name), '');
    await record('prompt', payload(elsewhere), { env: env(), cwd: elsewhere, now: NOON });
    expect(readdirSync(home)).toHaveLength(6);
    await record('session-start', payload(elsewhere), { env: env(), cwd: elsewhere, now: NOON });
    expect(readdirSync(home).sort()).toEqual(['entire.json', ...names.slice(1)].sort());
  });
});
