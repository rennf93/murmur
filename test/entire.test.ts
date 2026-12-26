import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkouts, inspect, readEntire, recorderOf, writeEntire } from '../src/entire.js';
import type { EntireFile, Picked } from '../src/entire.js';
import { DamagedFile } from '../src/jsonfile.js';
import { commit, fakeTool, git, newRepo, scriptTool } from './fixtures/tools.js';

// No real entire may be reached, also where the test wants none to be found.
const tools = vi.hoisted(() => ({ none: false }));
vi.mock('../src/models.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/models.js')>();
  return { ...actual, findTool: (...args: Parameters<typeof actual.findTool>) => (tools.none ? null : actual.findTool(...args)) };
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'me-')));
const user = join(root, 'user');
const bin = join(root, 'bin');
const env = { PATH: bin + ':' + process.env.PATH!, HOME: user, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function put(file: string, content: unknown): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}
const hook = (command: string): unknown => ({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } });
const RECORDS = 'entire hooks claude-code stop';

let entire: ReturnType<typeof fakeTool>;
beforeAll(() => {
  vi.stubEnv('HOME', user);
  vi.stubEnv('MURMUR_HOME', join(root, 'murmur'));
  mkdirSync(user);
  mkdirSync(bin);
  entire = fakeTool(bin, 'entire', "say('Entire CLI 0.14.1 (abc)');");
});
afterEach(() => {
  tools.none = false;
  vi.useRealTimers();
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const pick = (shared: string, extra: Partial<Picked> = {}): Picked => ({ dir: '/r/' + shared, shared, name: shared, place: 'as-is', since: 5, ...extra });
const home = (content?: unknown): string => {
  const dir = mkdtempSync(join(root, 'home-'));
  if (content !== undefined) put(join(dir, 'entire.json'), content);
  return dir;
};
const EMPTY: EntireFile = { mode: 'off', repos: [], folders: [], limitMb: 100, changes: [] };

describe('entire.json', () => {
  it('is off and empty without a file', () => {
    expect(readEntire(home())).toEqual(EMPTY);
  });

  it('is not guessed when damaged', () => {
    expect(() => readEntire(home('{'))).toThrow(DamagedFile);
  });

  it('leaves out what does not fit, field by field', () => {
    const good = pick('a', { remote: 'github:acme/x' });
    const read = readEntire(home({ mode: 'all', folders: ['/f', 3, ''], limitMb: -1, changes: 'x', repos: [
      good, { ...pick('b'), remote: 7 }, { ...pick('c'), place: 'moon' }, { ...pick('d'), since: 'now' }, { ...pick('e'), dir: '' }, { ...pick('f'), name: undefined }, null,
    ] }));
    expect(read).toEqual({ ...EMPTY, folders: ['/f'], repos: [good, pick('b')] });
    const change = { repo: null, file: '/f', had: null, left: null };
    expect(readEntire(home({ mode: 'record', limitMb: 5, changes: [change, 1], repos: {} }))).toEqual({ ...EMPTY, mode: 'record', limitMb: 5, changes: [change] });
  });

  it('counts a repository since it was picked, or since the mode last changed', () => {
    vi.useFakeTimers();
    const dir = home();
    const set = (at: number, mode: EntireFile['mode'], ...repos: Picked[]): number[] => {
      vi.setSystemTime(at);
      return writeEntire(dir, (now) => ({ ...now, mode, repos })).repos.map((r) => r.since);
    };
    expect(set(1000, 'compare', pick('a'))).toEqual([1000]);
    expect(set(2000, 'compare', pick('a'), pick('b'))).toEqual([1000, 2000]);
    expect(set(3000, 'off', pick('a'), pick('b'))).toEqual([3000, 3000]);
    expect(readEntire(dir).repos.map((r) => r.since)).toEqual([3000, 3000]);
    expect(statSync(join(dir, 'entire.json')).mode & 0o777).toBe(0o600);
  });
});

describe('who records a project', () => {
  const big = '#'.repeat(70_000) + '\n' + RECORDS;
  it.each<[string, (project: string, mine: string) => void, 'project' | 'user' | null]>([
    ['nobody', () => {}, null],
    ['the project file', (p) => put(join(p, '.claude', 'settings.json'), hook(RECORDS)), 'project'],
    ['the local file', (p) => put(join(p, '.claude', 'settings.local.json'), hook(RECORDS)), 'project'],
    ['the user file', (_p, u) => put(join(u, '.claude', 'settings.json'), hook(RECORDS)), 'user'],
    ['a script that calls Entire', (p, u) => put(join(p, '.claude', 'settings.json'), hook('bash "' + put(join(u, 'my hook.sh'), RECORDS) + '" stop')), 'project'],
    ['a script named without quotes', (_p, u) => put(join(u, '.claude', 'settings.json'), hook(put(join(u, 'h.sh'), RECORDS) + ' stop')), 'user'],
    ...([
      '~/x.sh', '$HOME/x.sh', '${HOME}/x.sh', '"~/x.sh"', 'bash "$HOME/x.sh" stop', '"${HOME}/x.sh"', '"$HOME"/x.sh', 'A=1 "${HOME}"/x.sh',
    ].map((command): [string, (p: string, u: string) => void, 'user'] => ['the home in ' + command, (_p, u) => {
      put(join(u, 'x.sh'), RECORDS);
      put(join(u, '.claude', 'settings.json'), hook(command));
    }, 'user'])),
    ...([
      '$CLAUDE_PROJECT_DIR/x.sh', '${CLAUDE_PROJECT_DIR}/x.sh', '"$CLAUDE_PROJECT_DIR/x.sh"', '"$CLAUDE_PROJECT_DIR"/x.sh', 'sh "${CLAUDE_PROJECT_DIR}"/x.sh',
    ].map((command): [string, (p: string, u: string) => void, 'project'] => ['the project in ' + command, (p) => {
      put(join(p, 'x.sh'), RECORDS);
      put(join(p, '.claude', 'settings.json'), hook(command));
    }, 'project'])),
    ['the project in a hook of the user', (p, u) => { put(join(p, 'x.sh'), RECORDS); put(join(u, '.claude', 'settings.json'), hook('"$CLAUDE_PROJECT_DIR"/x.sh')); }, 'user'],
    ['a script over 64 KB', (p, u) => put(join(p, '.claude', 'settings.json'), hook("sh '" + put(join(u, 'big.sh'), big) + "'")), null],
    ['a script that is not there, or a folder', (p, u) => put(join(p, '.claude', 'settings.json'), hook('/no/such.sh ' + u)), null],
    ['the global mode', (_p, u) => put(join(u, '.config', 'entire', 'settings.json'), { global_enable: true }), 'user'],
    ['another tool', (p) => put(join(p, '.claude', 'settings.json'), { hooks: { Stop: [null, { hooks: [{ command: 'echo done' }, { command: 4 }] }] } }), null],
    ['a damaged file', (p, u) => { put(join(p, '.claude', 'settings.json'), RECORDS); put(join(u, '.config', 'entire', 'settings.json'), '['); }, null],
  ])('%s', (_name, set, by) => {
    const at = mkdtempSync(join(root, 'who-'));
    const project = join(at, 'my project');
    mkdirSync(join(at, 'user'));
    mkdirSync(project);
    set(project, join(at, 'user'));
    expect(recorderOf(project, { env: { HOME: join(at, 'user') } })).toBe(by);
  });

  it("takes the home folder's own settings as the user's", () => {
    const at = mkdtempSync(join(root, 'who-'));
    put(join(at, '.claude', 'settings.json'), hook(RECORDS));
    expect(recorderOf(at, { env: { HOME: at } })).toBe('user');
  });

  it('leaves the project in a hook of the user as it is when no project is asked about', async () => {
    const at = mkdtempSync(join(root, 'who-'));
    put(join(at, '.claude', 'settings.json'), hook('$CLAUDE_PROJECT_DIR/x.sh'));
    tools.none = true;
    expect((await inspect([], { env: { ...env, HOME: at } })).user).toBe(false);
  });

  it('reads HOME of the process without an environment of its own', () => {
    expect(recorderOf(join(root, 'nowhere'))).toBeNull();
    expect(recorderOf(join(root, 'nowhere'), { env: {} })).toBeNull();
  });
});

describe('the look at this computer', () => {
  const work = join(root, 'work');
  const one = join(work, 'one');
  const two = join(work, 'two');
  const tree = join(root, 'tree');
  beforeAll(() => {
    newRepo(one, 'https://ada:s3cret@example.com/acme/rocket.git');
    commit(one, 'Start');
    git(one, ['worktree', 'add', '-q', tree, '-b', 'side']);
    newRepo(two);
    put(join(one, '.entire', 'settings.json'), { enabled: true, strategy_options: { checkpoint_remote: { provider: 'github', repo: 'acme/kept' } } });
    put(join(one, '.claude', 'settings.json'), hook(RECORDS));
    put(join(one, '.git', 'hooks', 'post-commit'), '#!/bin/sh\nentire hooks git post-commit\n');
  });

  it.each<[string, (shared: string) => void, boolean]>([
    ['with a branch', (shared) => put(join(shared, 'refs', 'heads', 'main'), 'a'), false],
    ['with packed branches', (shared) => { put(join(shared, 'packed-refs'), 'a'); mkdirSync(join(shared, 'refs', 'heads'), { recursive: true }); }, false],
    ['without a commit', (shared) => mkdirSync(join(shared, 'refs', 'heads'), { recursive: true }), true],
    ['that keeps its branches in another way', (shared) => put(join(shared, 'refs', 'heads'), 'x'), false],
  ])('tells a checkout %s', (name, make, empty) => {
    const dir = join(work, name);
    make(join(dir, '.git'));
    expect(checkouts([dir, join(work, 'not there'), tree], { env })).toEqual([{ name, dir, own: expect.objectContaining({ enabled: false, empty }) as object }]);
  });

  it('calls entire once, for its version, and writes nothing', async () => {
    const before = readFileSync(join(one, '.entire', 'settings.json'), 'utf8');
    const found = await inspect([work, one], { env });
    expect(found).toEqual({ version: '0.14.1', recentEnough: true, user: false, repos: [
      { dir: one, shared: join(one, '.git'), name: 'acme/rocket', enabled: true, settings: 'project', goesTo: 'github:acme/kept', upload: 'automatic',
        hooksDir: join(one, '.git', 'hooks'), hooksOutside: false, hooked: true, recorder: 'project', empty: false },
      { dir: two, shared: join(two, '.git'), name: 'two', enabled: false, settings: null, goesTo: null, upload: 'automatic',
        hooksDir: join(two, '.git', 'hooks'), hooksOutside: false, hooked: false, recorder: null, empty: true },
    ] });
    expect(entire.calls().map((c) => [c.args, c.env.ENTIRE_NO_AUTO_UPDATE])).toEqual([[['version'], '1']]);
    expect(readFileSync(join(one, '.entire', 'settings.json'), 'utf8')).toBe(before);
  });

  it.each<[string | null, object, string]>([
    [null, {}, 'automatic'],
    ['manual\n', {}, 'manual'],
    ['automatic\n', {}, 'automatic'],
    ['manual\n', { strategy_options: { push_sessions: false } }, 'off'],
    [null, { push_sessions: false }, 'off'],
  ])('sees the policy %j beside %j, asked in a worktree', async (policy, settings, upload) => {
    const file = join(one, '.git', 'entire', 'checkpoint-push-policy');
    if (policy !== null) put(file, policy);
    put(join(one, '.entire', 'settings.local.json'), settings);
    const found = await inspect([tree], { env });
    rmSync(file, { force: true });
    rmSync(join(one, '.entire', 'settings.local.json'));
    // The worktree stands for its main checkout.
    expect(found.repos).toMatchObject([{ dir: one, upload }]);
  });

  it('sees local settings alone, switched off, and an origin as the place', async () => {
    const dir = join(root, 'local-only');
    newRepo(dir, 'git@github.com:acme/rocket.git');
    put(join(dir, '.entire', 'settings.local.json'), { enabled: false });
    expect((await inspect([dir], { env })).repos).toMatchObject([{ settings: 'local', enabled: false, goesTo: 'acme/rocket' }]);
  });

  it.each([
    ['/somewhere/else/hooks', true, '/somewhere/else/hooks'],
    [null, false, ''],
  ])('takes the hooks folder from git alone: %s', async (answer, outside, hooksDir) => {
    const stand = mkdtempSync(join(root, 'git-'));
    scriptTool(stand, 'git', `const a = process.argv.slice(2).join(' ');
if (a.includes('--git-path')) { ${answer === null ? 'process.exit(1)' : `console.log(${JSON.stringify(answer)})`} }
else if (a.includes('--git-common-dir')) console.log(${JSON.stringify(join(two, '.git') + '\n' + two)});
else process.exit(1);`);
    const found = await inspect([two], { env: { ...env, PATH: stand + ':' + bin } });
    expect(found.repos).toMatchObject([{ hooksDir, hooksOutside: outside, hooked: false }]);
  });

  it.each([
    ["say('Entire CLI 0.13.9');", '0.13.9', false],
    ["say('Entire CLI 1.0.0');", '1.0.0', true],
    ["say('a dev build');", null, false],
    ['process.exit(1);', null, false],
  ])('reads the version from %s', async (body, version, recentEnough) => {
    const own = mkdtempSync(join(root, 'v-'));
    fakeTool(own, 'entire', body);
    expect(await inspect([], { env: { ...env, PATH: own } })).toMatchObject({ version, recentEnough });
  });

  it('keeps the folder of a repository whose Git folder lies elsewhere', async () => {
    const dir = join(root, 'apart');
    mkdirSync(dir);
    git(dir, ['init', '-q', '--separate-git-dir', join(root, 'apart-store')]);
    expect((await inspect([dir], { env: { ...env, HOME: undefined } })).repos).toMatchObject([{ dir, shared: join(root, 'apart-store') }]);
  });

  it('says so when there is no Entire', async () => {
    tools.none = true;
    expect(await inspect([])).toEqual({ version: null, recentEnough: false, user: false, repos: [] });
  });
});
