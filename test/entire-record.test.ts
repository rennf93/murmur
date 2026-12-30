import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Picked, Place } from '../src/entire.js';
import { readState, record, sessionEnd } from '../src/entire-record.js';
import { takeBack } from '../src/entire-setup.js';
import type { ToolOptions } from '../src/models.js';
import type { HookEvent } from '../src/protocol.js';
import { commit, fakeTool, fromChild, git, newRepo, runOut } from './fixtures/tools.js';

// Every process and every file the module reaches for.
const seen = vi.hoisted(() => ({ processes: [] as string[], files: [] as string[], spawned: [] as string[][] }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: unknown[]) => {
    seen.spawned.push(args[1] as string[]);
    return (actual.spawn as (...a: unknown[]) => unknown)(...args);
  }, execFile: (...args: unknown[]) => {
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

// No real entire may be reached, also in a test without one on its PATH.
vi.mock('../src/models.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/models.js')>();
  return { ...actual, findTool: (name: string, opts: ToolOptions = {}) => actual.findTool(name, { ...opts, dirs: [] }) };
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mr-')));
const user = join(root, 'user');
const bin = join(root, 'bin');
const work = join(root, 'work');
const one = join(work, 'one');
const two = join(work, 'two');
const tree = join(root, 'tree');
const elsewhere = join(root, 'elsewhere');
const MB = 1024 * 1024;
const NOON = Date.parse('2026-03-10T12:00:00Z');
const cli = join(root, 'cli.js');
const left = join(root, 'left');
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
  // Says whether the folder had local settings when it was asked.
  entire = fakeTool(bin, 'entire', `fs.appendFileSync(${JSON.stringify(join(root, 'settings-seen'))}, fs.existsSync('.entire/settings.local.json') + '\\n');
if (process.env.FAIL) process.exit(2);
if (process.env.HANG) { fs.writeFileSync(process.env.HANG, ''); setInterval(() => {}, 1000); }`);
  // murmur, as the process a hook leaves behind finds it.
  writeFileSync(cli, `const fs = require('fs');
fs.appendFileSync(${JSON.stringify(left)}, JSON.stringify({ args: process.argv.slice(2), input: fs.readFileSync(0, 'utf8'), cwd: process.cwd(), home: process.env.MURMUR_HOME }) + '\\n');`);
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
    ['mode record with nothing picked', { mode: 'record', repos: [] }],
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

describe('a hook beside record', () => {
  beforeEach(() => {
    for (const file of [left, join(bin, 'entire.calls'), join(root, 'settings-seen'), join(root, 'hanging'), join(tree, '.entire'), join(one, '.entire')]) {
      rmSync(file, { recursive: true, force: true });
    }
    seen.spawned.length = 0;
    pickAs();
  });

  const pickAs = (place: Place = 'here', extra: object = {}): void => set({ mode: 'record', repos: [{ ...picked(one), place }, { ...picked(two), place }], ...extra });
  const hook = (event: HookEvent, text = payload(one), more: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<void> =>
    record(event, text, { env: env(), cwd: one, now: NOON, cli, ...more });
  const behind = (): Array<{ args: string[]; input: string; cwd: string; home: string }> =>
    (existsSync(left) ? readFileSync(left, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as never) : []);
  const uploads = (): number => seen.spawned.filter((args) => args.includes('upload')).length;
  const events = (): Array<[string, string]> => entire.calls().map((c) => [c.args.join(' '), c.cwd]);

  it.each<[HookEvent, string]>([['session-start', 'session-start'], ['prompt', 'user-prompt-submit'], ['stop', 'stop']])('passes %s on with the same text, in the process folder', async (event, name) => {
    const text = payload(one, { prompt: 'add a limit' });
    await hook(event, text, { cwd: tree });
    expect(events()).toEqual([['hooks claude-code ' + name, tree]]);
    expect(entire.calls()[0]).toMatchObject({ input: text, env: { ENTIRE_NO_AUTO_UPDATE: '1' } });
    expect(uploads()).toBe(0);
    expect(readdirSync(home)).not.toContain('entire-state.json');
    expect(notes()).toEqual([]);
  });

  it('leaves a session-end to a process of its own, which passes it on', async () => {
    const text = payload(one);
    await hook('session-end', text);
    expect(events()).toEqual([]);
    await fromChild(() => expect(behind()).toEqual([{ args: ['entire', 'upload'], input: text, cwd: one, home }]));
    await sessionEnd(behind()[0]!.input, { env: env(), cwd: one });
    expect(events()).toEqual([['hooks claude-code session-end', one]]);
    expect(uploads()).toBe(1);
  });

  it.each<[Place, number]>([['as-is', 0], ['here', 0], ['private', 1], ['code', 1]])('after stop with a %s repository starts %d uploads', async (place, count) => {
    pickAs(place);
    await hook('stop');
    expect(uploads()).toBe(count);
    if (count > 0) await fromChild(() => expect(behind()).toMatchObject([{ args: ['entire', 'upload'], input: '' }]));
    await hook('prompt');
    expect(uploads()).toBe(count);
  });

  const RECORDS = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'entire hooks claude-code stop' }] }] } });
  it.each<[string, (project: string) => [string, string]]>([
    ['a project hook', (project) => [join(project, '.claude', 'settings.json'), RECORDS]],
    ['a user hook', () => [join(user, '.claude', 'settings.json'), RECORDS]],
    ['a script that calls Entire', (project) => {
      writeFileSync(join(root, 'record.sh'), 'entire hooks claude-code stop');
      return [join(project, '.claude', 'settings.local.json'), RECORDS.replace('entire hooks claude-code stop', join(root, 'record.sh'))];
    }],
    ['the global mode', () => [join(user, '.config', 'entire', 'settings.json'), '{"global_enable":true}']],
  ])('steps aside for %s', async (_name, given) => {
    const [file, content] = given(one);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    for (const event of ['prompt', 'stop', 'session-end'] as const) await hook(event);
    await sessionEnd(payload(one), { env: env(), cwd: one });
    rmSync(dirname(file), { recursive: true });
    expect(events()).toEqual([]);
    expect(uploads()).toBe(0);
  });

  it('runs in each picked repository of a picked folder', async () => {
    pickAs('here', { folders: [work] });
    await hook('prompt', payload(work), { cwd: elsewhere });
    expect(events().map(([, cwd]) => cwd).sort()).toEqual([one, two]);
  });

  it('copies the local settings into a worktree before Entire runs, through the journal', async () => {
    const from = join(one, '.entire', 'settings.local.json');
    const to = join(tree, '.entire', 'settings.local.json');
    await hook('prompt', payload(tree), { cwd: tree });
    expect(existsSync(to)).toBe(false);
    mkdirSync(dirname(from));
    writeFileSync(from, '{"enabled":true}');
    pickAs('as-is');
    await hook('prompt', payload(tree), { cwd: tree });
    expect(existsSync(to)).toBe(false);
    pickAs('here');
    await hook('prompt', payload(tree), { cwd: tree });
    expect(readFileSync(to, 'utf8')).toBe('{"enabled":true}');
    expect(readFileSync(join(root, 'settings-seen'), 'utf8')).toBe('false\nfalse\ntrue\n');
    writeFileSync(to, '{"mine":1}');
    await hook('stop', payload(tree), { cwd: tree });
    expect(readFileSync(to, 'utf8')).toBe('{"mine":1}');
    writeFileSync(to, '{"enabled":true}');
    expect(await takeBack(home, join(one, '.git'))).toEqual([]);
    expect(existsSync(dirname(to))).toBe(false);
    expect(existsSync(from)).toBe(true);
  });

  const lost = (why: string, event = 'prompt'): object => ({ lost: { [join(one, '.git')]: { at: NOON, event, why } }, sessions: {}, uploads: {} });
  it.each<[string, () => NodeJS.ProcessEnv, string]>([
    ['fails', () => ({ ...env(), FAIL: '1' }), 'Entire ended with 2'],
    ['is missing', () => ({ ...env(), PATH: join(root, 'git-only') }), 'Entire was not found'],
  ])('notes the event as lost when Entire %s, and no word of the conversation', async (_name, given, why) => {
    mkdirSync(join(root, 'git-only'), { recursive: true });
    if (!existsSync(join(root, 'git-only', 'git'))) symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(root, 'git-only', 'git'));
    writeFileSync(join(home, 'entire-state.json'), '[');
    await expect(hook('prompt', payload(one, { prompt: 'a secret plan' }), { env: given() })).resolves.toBeUndefined();
    expect(readState(home)).toEqual(lost(why));
    expect(readFileSync(join(home, 'entire-state.json'), 'utf8')).not.toContain('secret');
  });

  it.each<[HookEvent, number]>([['session-start', 10_000], ['prompt', 10_000], ['stop', 30_000]])('ends a hanging %s after %d ms and says so', async (event, ms) => {
    const flag = join(root, 'hanging');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = hook(event, payload(one), { env: { ...env(), HANG: flag } });
    await runOut(() => existsSync(flag), ms);
    await run;
    expect(readState(home)).toEqual(lost('did not answer in ' + String(ms / 1000) + ' s', event));
  });

  it('ends a transcript over the limit with one last session-end, and passes nothing more', async () => {
    const transcript = join(root, 'long.jsonl');
    writeFileSync(transcript, 'x'.repeat(2 * 1024 * 1024));
    pickAs('private', { limitMb: 1 });
    const text = payload(one, { transcript_path: transcript });
    for (const event of ['prompt', 'stop', 'session-end', 'session-start'] as const) await hook(event, text);
    expect(events()).toEqual([]);
    expect(uploads()).toBe(1);
    await fromChild(() => expect(behind()).toMatchObject([{ input: text }]));
    expect(readState(home).sessions).toEqual({ s1: { mb: 2, at: NOON } });
    // Another session goes on, also one whose transcript is not there.
    await hook('prompt', JSON.stringify({ session_id: 's2', cwd: one, transcript_path: join(root, 'gone') }));
    expect(events()).toHaveLength(1);
  });

  it('takes two sessions at once', async () => {
    await Promise.all(['a', 'b'].map((session) => hook('prompt', JSON.stringify({ session_id: session, cwd: one }), { env: { ...env(), FAIL: '1' } })));
    expect(events()).toHaveLength(2);
    expect(readState(home).lost[join(one, '.git')]).toMatchObject({ event: 'prompt' });
  });

  it('starts the murmur of the process when not told which', async () => {
    const was = process.argv[1]!;
    process.argv[1] = cli;
    await record('session-end', payload(one), { env: env(), cwd: one });
    process.argv[1] = was;
    await fromChild(() => expect(behind()).toHaveLength(1));
  });

  it.each<[string, () => Promise<void>]>([
    ['cannot be started', () => { pickAs('here', { folders: [work] }); return hook('session-end', payload(work), { cwd: join(root, 'gone') }); }],
    ['ends without reading', () => record('session-end', payload(one, { last: 'x'.repeat(4 * MB) }), { env: env(), cwd: one, cli: join(root, 'no-such.js') })],
  ])('lets the hook go on when the process left behind %s', async (_name, run) => {
    await expect(run()).resolves.toBeUndefined();
    expect(uploads()).toBe(1);
    expect(behind()).toEqual([]);
  });

  it.each([
    ['another mode', (): void => set({ mode: 'compare', repos: [picked(one)] })],
    ['no repository of this session', (): void => set({ mode: 'record', repos: [picked(two)] })],
    ['a damaged entire.json', (): void => set('{')],
  ])('passes nothing on in the process left behind with %s', async (_name, given) => {
    given();
    await expect(sessionEnd(payload(one), { env: env(), cwd: one })).resolves.toBeUndefined();
    expect(events()).toEqual([]);
  });
});
