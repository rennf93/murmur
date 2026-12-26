import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspect, readEntire, writeEntire } from '../src/entire.js';
import type { FoundRepo } from '../src/entire.js';
import { journaled, placeOf, setUp, setWords, takeBack } from '../src/entire-setup.js';
import type { ToolOptions } from '../src/models.js';
import { commit, fakeEntire, git, newRepo, runOut, scriptTool } from './fixtures/tools.js';

// No real entire may be reached, also in a test without one on its PATH.
vi.mock('../src/models.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/models.js')>();
  return { ...actual, findTool: (name: string, opts: ToolOptions = {}) => actual.findTool(name, { ...opts, dirs: [] }) };
});
// A murmur that is killed: the journal write at which it dies is not made, and nothing after it happens.
const murmur = vi.hoisted(() => ({ writes: 0, dieAt: 0, dead: false }));
vi.mock('../src/entire.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/entire.js')>();
  return {
    ...actual,
    readEntire: (home: string) => (murmur.dead ? { ...actual.readEntire(home), changes: [] } : actual.readEntire(home)),
    writeEntire: (...args: Parameters<typeof actual.writeEntire>) => {
      if (++murmur.writes === murmur.dieAt) {
        murmur.dead = true;
        throw new Error('killed');
      }
      return actual.writeEntire(...args);
    },
  };
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ms-')));
const bin = join(root, 'bin');
const gitOnly = join(root, 'git-only');
const hosts = join(root, 'hosts');
let entire: ReturnType<typeof fakeEntire>;
let at = '';
let dir = '';
let user = '';
let home = '';

const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
// ls-remote as hosts answer it, by the name of the repository; all else is real git.
const HOSTS = `const fs = require('fs');
const args = process.argv.slice(2);
if (!args.includes('ls-remote')) {
  const run = require('child_process').spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
  process.exit(run.status);
}
fs.appendFileSync(${JSON.stringify(join(root, 'asked'))}, JSON.stringify({ args, cwd: process.cwd(), env: process.env }) + '\\n');
const url = args.at(-2);
const stranger = process.env.GIT_ALLOW_PROTOCOL === 'https';
const no = (text) => { process.stderr.write(text + '\\n'); process.exit(128); };
if (url.includes('open')) process.exit(0);
if (url.includes('nohost')) no('fatal: Could not resolve host');
if (stranger) no(url.includes('denied') ? 'fatal: Authentication failed' : "fatal: could not read Username for 'https://x'");
if (url.includes('gone') || (url.includes('sshonly') && url.startsWith('https'))) no('fatal: not found');`;
const asked = (): Array<{ args: string[]; cwd: string; env: Record<string, string> }> =>
  readFileSync(join(root, 'asked'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; cwd: string; env: Record<string, string> });

const opts = (extra: NodeJS.ProcessEnv = {}, path = [bin, gitOnly]): ToolOptions =>
  ({ env: { PATH: path.join(':'), HOME: user, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra } });
const withHosts = (): ToolOptions => opts({}, [hosts, bin, gitOnly]);

function write(file: string, content: unknown, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  if (mode !== undefined) chmodSync(file, mode);
}
const json = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;

// Every file and folder of a place, with its mode and content.
function world(from: string): Record<string, string> {
  const all: Record<string, string> = {};
  for (const name of readdirSync(from)) {
    const path = join(from, name);
    const stat = lstatSync(path);
    if (name === 'objects') continue;
    if (stat.isSymbolicLink()) {
      all[path.slice(at.length)] = 'link to ' + readlinkSync(path);
      continue;
    }
    all[path.slice(at.length)] = (stat.mode & 0o777).toString(8) + (stat.isDirectory() ? '' : ' ' + readFileSync(path, 'base64'));
    if (stat.isDirectory()) Object.assign(all, world(path));
  }
  return all;
}

// Real git, but for the folder it takes hooks from.
function hooksAt(folder: string): string {
  const own = join(at, 'git');
  write(join(own, 'git'), `#!/bin/sh\ncase "$*" in *--git-path*) echo '${folder}';; *) exec '${realGit}' "$@";; esac\n`, 0o755);
  return own;
}

async function found(): Promise<FoundRepo> {
  return (await inspect([dir], opts())).repos[0]!;
}
const here = async (o = opts()): Promise<{ reason: string } | null> => setUp(home, await found(), { place: 'here' }, o);
const whole = async (o = opts()): Promise<{ reason: string } | null> => setUp(home, await found(), { place: 'here', whole: true }, o);
const shared = (): string => join(dir, '.git');
const hookFile = (name: string): string => join(shared(), 'hooks', name);
const script = (): string => join(at, 'scripts', 'commit-msg');
// One is a file, the other a link to a script elsewhere.
function ownHook(): void {
  write(hookFile('pre-push'), '#!/bin/sh\necho mine\n', 0o700);
  write(script(), '#!/bin/sh\necho linked\n', 0o755);
  symlinkSync('../../../scripts/commit-msg', hookFile('commit-msg'));
}

beforeAll(() => {
  for (const folder of [bin, gitOnly, hosts]) mkdirSync(folder);
  symlinkSync(realGit, join(gitOnly, 'git'));
  entire = fakeEntire(bin);
  scriptTool(hosts, 'git', HOSTS);
});
beforeEach(() => {
  Object.assign(murmur, { writes: 0, dieAt: 0, dead: false });
  at = mkdtempSync(join(root, 'at-'));
  dir = join(at, 'repo');
  user = join(at, 'user');
  home = join(at, 'murmur');
  mkdirSync(user);
  newRepo(dir, 'https://example.com/acme/hidden.git');
  rmSync(join(root, 'asked'), { force: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('who can read a place', () => {
  it.each([
    ['https://example.com/acme/open.git', 'public'],
    ['github:acme/open', 'public'],
    ['git@example.com:acme/hidden.git', 'private'],
    ['ssh://git@example.com:22/acme/denied.git', 'private'],
    ['https://ada:s3cret@example.com/acme/hidden.git', 'private'],
    ['gitlab:acme/sshonly', 'private'],
    ['github:acme/gone', 'unknown'],
    ['https://example.com/acme/nohost.git', 'unknown'],
    ['/a/folder.git', 'unknown'],
    ['-oProxyCommand:x/y', 'unknown'],
  ])('finds %s %s', async (url, place) => {
    expect(await placeOf(url, withHosts())).toBe(place);
  });

  it('asks as a stranger with nothing of the caller, then as the owner, without a login in the address', async () => {
    const caller = opts({ GIT_ASKPASS: '/x/askpass', GIT_DIR: '/x/dir', SSH_AUTH_SOCK: '/x/sock' }, [hosts, bin, gitOnly]);
    await placeOf('https://ada:s3cret@example.com/acme/hidden.git', caller);
    const [first, second] = asked();
    expect(first!.args).toEqual(['-c', 'credential.helper=', 'ls-remote', '--', 'https://example.com/acme/hidden.git', 'HEAD']);
    expect(Object.keys(first!.env).filter((k) => k !== '__CF_USER_TEXT_ENCODING').sort()).toEqual(
      ['GIT_ALLOW_PROTOCOL', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_TERMINAL_PROMPT', 'HOME', 'LC_ALL', 'PATH']);
    expect(first!.env.HOME).not.toBe(user);
    expect(existsSync(first!.env.HOME!)).toBe(false);
    expect(second!.args).toEqual(['ls-remote', '--', 'https://example.com/acme/hidden.git', 'HEAD']);
    expect(second!.env).toMatchObject({ HOME: user, GIT_ASKPASS: '/x/askpass', GIT_TERMINAL_PROMPT: '0' });
    expect(second!.env.GIT_DIR).toBeUndefined();
  });

  it('does not know without a git, and reads the environment of the process when given none', async () => {
    expect(await placeOf('github:acme/x', opts({}, [bin]))).toBe('unknown');
    vi.stubEnv('PATH', hosts);
    expect(await placeOf('github:acme/open')).toBe('public');
    vi.unstubAllEnvs();
  });
});

const LOCAL = { enabled: true, telemetry: false, checkpoints: { primary: { type: 'git-refs' } }, redaction: { pii: { enabled: true, email: true, phone: false, address: false } } };

describe('setting up', () => {
  it('sets a repository up for this computer only, and nothing shows in git status', async () => {
    commit(dir, 'Start', ['a']);
    ownHook();
    expect(await here()).toBeNull();
    expect(await found()).toMatchObject({ settings: 'local', hooked: true, upload: 'manual' });
    expect(json(join(dir, '.entire', 'settings.local.json'))).toEqual(LOCAL);
    expect(git(dir, ['status', '--short'])).toBe('');
    expect(entire.calls().filter((c) => c.cwd === dir).map((c) => [c.args.join(' '), c.env.ENTIRE_NO_AUTO_UPDATE]))
      .toEqual([['configure --checkpoint-push-policy manual', '1'], ['configure --force', '1']]);
    expect(readEntire(home).changes.every((c) => c.repo === shared() && c.left !== null)).toBe(true);
  });

  it.each([
    ['private', { place: 'private' as const, remote: 'github:acme/hidden' }, { checkpoint_remote: { provider: 'github', repo: 'acme/hidden' } }],
    ['with the code', { place: 'code' as const }, undefined],
  ])('takes %s when nobody else can read it', async (_name, choice, strategy) => {
    expect(await setUp(home, await found(), choice, withHosts())).toBeNull();
    expect(json(join(dir, '.entire', 'settings.local.json')).strategy_options).toEqual(strategy);
  });

  it.each([
    ['adds no exclude line for a folder that is ignored', '.entire/\n', '.entire/\n'],
    ['ends a line without a break before its own', '*.log', '*.log\n.entire/\n'],
    ['makes the exclude file where there is none', null, '.entire/\n'],
  ])('%s', async (_name, before, after) => {
    const exclude = join(shared(), 'info', 'exclude');
    rmSync(dirname(exclude), { recursive: true });
    if (before !== null) write(exclude, before);
    expect(await here()).toBeNull();
    expect(readFileSync(exclude, 'utf8')).toBe(after);
  });

  it('records for the whole project, the upload off for everybody but the owner', async () => {
    expect(await whole()).toBeNull();
    expect(json(join(dir, '.entire', 'settings.json')).strategy_options).toEqual({ push_sessions: false });
    expect(json(join(dir, '.entire', 'settings.local.json')).strategy_options).toEqual({ push_sessions: true });
    expect(entire.calls().filter((c) => c.cwd === dir).map((c) => c.args.join(' ')))
      .toEqual(['configure --checkpoint-push-policy manual', 'enable --project --agent claude-code --telemetry=false']);
    expect(existsSync(join(shared(), 'info', 'exclude')) && readFileSync(join(shared(), 'info', 'exclude'), 'utf8').includes('.entire')).toBe(false);
  });

  it('writes nothing into a hooks folder elsewhere that has Entire already', async () => {
    git(dir, ['init', '-q', '--separate-git-dir', join(at, 'store')]);
    write(join(at, 'shared-hooks', 'post-commit'), 'entire hooks git post-commit\n');
    const own = opts({}, [hooksAt(join(at, 'shared-hooks')), bin, gitOnly]);
    const repo = (await inspect([dir], own)).repos[0]!;
    expect(await setUp(home, repo, { place: 'here', whole: true }, own)).toMatchObject({ reason: expect.stringContaining(join(at, 'shared-hooks')) });
    expect(await setUp(home, repo, { place: 'here' }, own)).toBeNull();
    expect(readdirSync(join(at, 'shared-hooks'))).toEqual(['post-commit']);
    expect(entire.calls().filter((c) => c.cwd === dir).map((c) => c.args.join(' '))).toEqual(['configure --checkpoint-push-policy manual']);
  });

  it.each<[string, () => Promise<{ reason: string } | null>, string]>([
    ['no Entire', () => here(opts({}, [gitOnly])), 'found: none'],
    ['a hooks folder that is a link', () => {
      renameSync(join(shared(), 'hooks'), join(at, 'team-hooks'));
      symlinkSync(join(at, 'team-hooks'), join(shared(), 'hooks'));
      return here();
    }, 'team-hooks, and murmur writes nothing there'],
    ['a repository that is gone', async () => { const repo = await found(); rmSync(dir, { recursive: true }); return setUp(home, repo, { place: 'here' }, opts()); }, 'there is no repository'],
    ['Entire set up already', async () => { write(join(dir, '.entire', 'settings.json'), '{}'); return here(); }, 'only "as-is"'],
    ['a hooks folder of another tool', async () => setUp(home, await found(), { place: 'here' }, opts({}, [hooksAt(join(dir, '.husky')), bin, gitOnly])), 'entire configure --force'],
    ['a private place without a name', async () => setUp(home, await found(), { place: 'private' }, withHosts()), '(unknown)'],
    ['a public private place', async () => setUp(home, await found(), { place: 'private', remote: 'github:acme/open' }, withHosts()), '(public)'],
    ['a public push address beside a private origin', async () => { git(dir, ['remote', 'set-url', '--push', 'origin', 'https://example.com/acme/open.git']); return setUp(home, await found(), { place: 'code' }, withHosts()); }, 'push address of origin is not known to be private'],
    ['code without an origin', async () => { git(dir, ['remote', 'remove', 'origin']); return setUp(home, await found(), { place: 'code' }, withHosts()); }, 'no origin'],
  ])('refuses %s and changes nothing', async (_name, run, reason) => {
    expect(await run()).toMatchObject({ reason: expect.stringContaining(reason) });
    expect(readEntire(home).changes).toEqual([]);
    expect(existsSync(join(dir, '.entire', 'settings.local.json'))).toBe(false);
  });

  it.each<[string, boolean, NodeJS.ProcessEnv, () => void, string]>([
    ['the exclude line', false, {}, () => { rmSync(join(shared(), 'info'), { recursive: true }); write(join(shared(), 'info'), 'a file'); }, 'EEXIST'],
    ['the settings', false, {}, () => write(join(dir, '.entire'), 'a file'), 'EEXIST'],
    ['the manual policy', false, { FAIL: 'configure --checkpoint' }, () => {}, 'manual failed: it broke'],
    ['the Git hooks', false, { FAIL: 'configure --force' }, () => {}, '--force failed: it broke'],
    ['the Git hooks, without a word', false, { MUTE: 'configure --force' }, () => {}, 'failed: exit 3'],
    ['enable', true, { FAIL: 'enable' }, () => {}, 'enable --project --agent claude-code --telemetry=false failed'],
    ['the read back', false, { SKIP: '1' }, () => {}, 'did not take the setup'],
    ['push_sessions dropped from the local settings', true, { DROP: '1' }, () => {}, 'did not take the setup'],
    ['push_sessions lost from the committed settings', true, { LOSE: '1' }, () => {}, 'did not take the setup'],
  ])('leaves the repository as it was when %s fails', async (_name, project, env, broken, reason) => {
    ownHook();
    broken();
    const before = world(dir);
    const result = await (project ? whole : here)(opts(env.LOSE ? { LOSE: dir } : env));
    expect(result?.reason).toContain(reason);
    expect(world(dir)).toEqual(before);
    expect(readEntire(home).changes).toEqual([]);
  });

  it('ends a step at its limit, takes the repository back and says so', async () => {
    const before = world(dir);
    const repo = await found();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = setUp(home, repo, { place: 'here' }, opts({ HANG: 'configure --force' }));
    await runOut(() => existsSync(join(user, 'hanging')), 20_000);
    expect((await run)?.reason).toBe('entire configure --force did not answer in 20 s');
    expect(world(dir)).toEqual(before);
  });

  it('names what it could not put back after a failure', async () => {
    expect((await here(opts({ FAIL: 'configure --force', LEAVE: '1' })))?.reason)
      .toContain('; not put back: ' + join(dir, '.entire') + ', ' + join(shared(), 'info', 'exclude'));
  });

  it.each([
    ...[1, 2, 3, 4].map((step) => [false, step] as const),
    ...[1, 2, 3, 4].map((step) => [true, step] as const),
  ])('can be taken back when murmur was killed (whole project %s, step %d)', async (project, step) => {
    ownHook();
    const repo = await found();
    const before = world(dir);
    // Each step writes the journal twice.
    murmur.dieAt = 2 * step;
    await setUp(home, repo, { place: 'here', whole: project }, opts()).catch(() => {});
    expect(murmur.dead).toBe(true);
    murmur.dead = false;
    expect(readEntire(home).changes.some((c) => c.left === null)).toBe(true);
    expect(await takeBack(home, null)).toEqual([]);
    expect(world(dir)).toEqual(before);
  });
});

describe('taking back', () => {
  it.each([['for this computer', false], ['for the whole project', true]])('puts a repository set up %s back byte for byte, without Entire', async (_name, project) => {
    ownHook();
    write(join(dir, '.claude', 'settings.json'), { model: 'x' }, 0o640);
    const before = world(dir);
    expect(await (project ? whole : here)()).toBeNull();
    // What a session leaves behind.
    write(join(dir, '.entire', 'logs', 'entire.log'), 'x');
    mkdirSync(join(dir, '.entire', 'tmp'), { recursive: true });
    mkdirSync(join(dir, '.entire', 'metadata', 'a-session'), { recursive: true });
    write(join(dir, '.entire', '.gitignore'), 'logs/\ntmp/\nmore\n');
    expect(await takeBack(home, shared())).toEqual([]);
    expect(world(dir)).toEqual(before);
    expect(readEntire(home).changes).toEqual([]);
  });

  it('gives a hook back as the link it was, with what its script says by then', async () => {
    ownHook();
    const before = world(dir);
    expect(await here()).toBeNull();
    writeFileSync(script(), '#!/bin/sh\necho newer\n');
    expect(await takeBack(home, null)).toEqual([]);
    expect(world(dir)).toEqual(before);
    expect(readFileSync(script(), 'utf8')).toContain('newer');
  });

  it.each(['*.log\n', null])('leaves an exclude file that is a link one, and what it stands for as it was (%j)', async (text) => {
    const target = join(at, 'exclude');
    const exclude = join(shared(), 'info', 'exclude');
    rmSync(exclude, { force: true });
    mkdirSync(dirname(exclude), { recursive: true });
    if (text !== null) write(target, text);
    symlinkSync(target, exclude);
    const before = world(at);
    expect(await here()).toBeNull();
    expect(readFileSync(target, 'utf8')).toBe((text ?? '') + '.entire/\n');
    expect(await takeBack(home, null)).toEqual([]);
    expect(world(dir)).toEqual(Object.fromEntries(Object.entries(before).filter(([path]) => path.startsWith('/repo/'))));
    expect(existsSync(target) ? readFileSync(target, 'utf8') : null).toBe(text);
  });

  it('leaves other repositories alone, and drops one that is gone', async () => {
    expect(await here()).toBeNull();
    expect(await takeBack(home, '/another/.git')).toEqual([]);
    expect(readEntire(home).changes.length).toBeGreaterThan(0);
    rmSync(dir, { recursive: true });
    expect(await takeBack(home, null)).toEqual([]);
    expect(readEntire(home).changes).toEqual([]);
  });

  it('keeps a hook that changed since, and its .pre-entire, and names the lines', async () => {
    ownHook();
    expect(await here()).toBeNull();
    const hook = hookFile('pre-push');
    writeFileSync(hook, readFileSync(hook, 'utf8') + 'echo more\n');
    const left = await takeBack(home, null);
    expect(left).toEqual([
      { file: hook, why: 'changed since murmur set it up: take these lines out', lines: ['entire hooks git pre-push'] },
      { file: hook + '.pre-entire', why: 'the hook beside it still calls it' },
    ]);
    expect(readFileSync(hook + '.pre-entire', 'utf8')).toBe('#!/bin/sh\necho mine\n');
    expect(existsSync(hookFile('post-commit'))).toBe(false);
    // Said again until it is done, and done once the owner took the lines out and the hook is theirs again.
    expect(await takeBack(home, null)).toEqual(left);
    write(hook, '#!/bin/sh\necho mine\n', 0o700);
    rmSync(hook + '.pre-entire');
    expect(await takeBack(home, null)).toEqual([]);
  });

  it('gives the own hook back where Entire\'s was deleted', async () => {
    ownHook();
    const before = world(dir);
    expect(await here()).toBeNull();
    rmSync(hookFile('pre-push'));
    expect(await takeBack(home, null)).toEqual([]);
    expect(world(dir)).toEqual(before);
  });

  it.each(['mine.txt', 'metadata/a-session/full.jsonl'])('keeps .entire/ with %s in it, and the exclude line with it', async (name) => {
    expect(await here()).toBeNull();
    write(join(dir, '.entire', ...name.split('/')), 'x');
    expect(await takeBack(home, null)).toEqual([
      { file: join(dir, '.entire'), why: 'it holds files that are not murmur\'s' },
      { file: join(shared(), 'info', 'exclude'), why: '.entire/ is still there, and would show up in git status' },
    ]);
    expect(git(dir, ['status', '--short'])).toBe('');
    rmSync(join(dir, '.entire', ...name.split('/')));
    expect(await takeBack(home, null)).toEqual([]);
    expect(existsSync(join(dir, '.entire'))).toBe(false);
  });

  it('takes only its own keys out of settings that changed since', async () => {
    write(join(dir, '.claude', 'settings.json'), { model: 'x', permissions: { allow: ['a'] } });
    expect(await whole()).toBeNull();
    const local = join(dir, '.entire', 'settings.local.json');
    const committed = join(dir, '.entire', 'settings.json');
    const claude = join(dir, '.claude', 'settings.json');
    write(local, { ...json(local), log_level: 'debug' });
    write(committed, { ...json(committed), owner: 1 });
    const now = json(claude) as { hooks: { Stop: Array<{ hooks: unknown[] }> }; permissions: { deny: string[] } };
    now.hooks.Stop[0]!.hooks.push({ type: 'command', command: 'echo mine' });
    now.hooks.Stop.push({ matcher: 'x' } as never);
    now.permissions.deny.push('Read(secret)');
    write(claude, now);
    // The files stay, so the folder does.
    expect((await takeBack(home, null)).map((l) => l.file)).toEqual([join(dir, '.entire')]);
    expect(json(local)).toEqual({ log_level: 'debug' });
    expect(json(committed)).toEqual({ owner: 1 });
    expect(json(claude)).toEqual({ model: 'x', permissions: { allow: ['a'], deny: ['Read(secret)'] },
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }, { matcher: 'x' }] } });
  });

  it.each([true, false])('removes a settings file that holds nothing of the owner any more (with its rule: %s)', async (rule) => {
    expect(await whole()).toBeNull();
    const claude = join(dir, '.claude', 'settings.json');
    const { hooks, permissions } = json(claude);
    writeFileSync(claude, JSON.stringify({ hooks, ...(rule ? { permissions } : {}) }) + '\n');
    expect(await takeBack(home, null)).toEqual([]);
    expect(existsSync(join(dir, '.claude'))).toBe(false);
  });

  it('puts back what it can of the rest', async () => {
    write(join(shared(), 'info', 'exclude'), '*.log\n');
    expect(await whole()).toBeNull();
    await takeBack(home, null);
    expect(await here()).toBeNull();
    const exclude = join(shared(), 'info', 'exclude');
    const policy = join(shared(), 'entire', 'checkpoint-push-policy');
    write(exclude, '*.log\n.entire/\nbuild/\n');
    write(policy, 'automatic\n');
    write(join(dir, '.entire', 'settings.local.json'), 'not json');
    const left = await takeBack(home, null);
    expect(left.map((l) => l.file)).toEqual([join(dir, '.entire', 'settings.local.json'), policy, join(dir, '.entire'), exclude]);
    expect(left[1]!.why).toBe('changed since murmur wrote it');
    rmSync(join(dir, '.entire'), { recursive: true });
    rmSync(policy);
    expect(await takeBack(home, null)).toEqual([]);
    // The owner's line stays, murmur's goes.
    expect(readFileSync(exclude, 'utf8')).toBe('*.log\nbuild/\n');
  });
});

describe('the words that must never be in a checkpoint', () => {
  const file = (): string => join(user, '.config', 'entire', 'settings.json');
  const words = ['Zebra.Lamp+7', 'crane (north)'];
  const patterns = { 'murmur-1': '(?i)Zebra\\.Lamp\\+7', 'murmur-2': '(?i)crane \\(north\\)' };
  const everywhere = (from: string): string => readdirSync(from, { withFileTypes: true }).map((e) =>
    (e.isDirectory() ? everywhere(join(from, e.name)) : readFileSync(join(from, e.name), 'utf8'))).join('\n');

  it('writes them escaped beside what is there, and takes them out again', async () => {
    write(file(), { keep: 1, user_redaction: { all: { custom_redactions: { own: 'x' } } } }, 0o640);
    const before = readFileSync(file(), 'utf8');
    expect(await setWords(home, words, opts())).toBeNull();
    expect(json(file())).toEqual({ keep: 1, user_redaction: { all: { custom_redactions: { own: 'x', ...patterns } } } });
    expect(await setWords(home, ['other'], opts())).toBeNull();
    expect((json(file()).user_redaction as { all: { custom_redactions: unknown } }).all.custom_redactions).toEqual({ own: 'x', 'murmur-1': '(?i)other' });
    expect(readEntire(home).changes).toHaveLength(1);
    // Neither as they are nor in the journal's coding.
    const murmurs = everywhere(home) + readEntire(home).changes.map((c) => Buffer.from(c.had ?? '', 'base64').toString()).join();
    expect(murmurs).not.toMatch(/Zebra|crane|other/);
    expect(readdirSync(home)).toEqual(['entire.json']);
    expect(await takeBack(home, null)).toEqual([]);
    expect(readFileSync(file(), 'utf8')).toBe(before);
    expect(lstatSync(file()).mode & 0o777).toBe(0o640);
  });

  it('leaves a link to the file a link, and lets only the owner read it while the words are in it', async () => {
    const kept = join(user, 'dotfiles.json');
    write(kept, { keep: 1 }, 0o640);
    mkdirSync(dirname(file()), { recursive: true });
    symlinkSync(kept, file());
    // Of a murmur that was killed.
    write(kept + '.murmur', 'x', 0o644);
    expect(await setWords(home, words, opts())).toBeNull();
    expect(lstatSync(file()).isSymbolicLink()).toBe(true);
    expect(readFileSync(kept, 'utf8')).toBe(JSON.stringify(json(kept), null, 2) + '\n');
    expect(lstatSync(kept).mode & 0o777).toBe(0o600);
    expect(existsSync(kept + '.murmur')).toBe(false);
    write(kept, { ...json(kept), mine: 1 });
    expect(await takeBack(home, null)).toEqual([]);
    expect(json(kept)).toEqual({ keep: 1, mine: 1 });
    expect(lstatSync(kept).mode & 0o777).toBe(0o640);
  });

  it('keeps every other name, also one that starts with murmur-', async () => {
    const own = { user_redaction: { all: { custom_redactions: { 'murmur-team': 'x', 'murmur-1a': 'y' } } } };
    write(file(), own);
    expect(await setWords(home, [], opts())).toBeNull();
    expect(existsSync(home)).toBe(false);
    expect(await setWords(home, words, opts())).toBeNull();
    expect(json(file())).toEqual({ user_redaction: { all: { custom_redactions: { 'murmur-team': 'x', 'murmur-1a': 'y', ...patterns } } } });
    expect(await setWords(home, [], opts())).toBeNull();
    expect(json(file())).toEqual(own);
    expect(await setWords(home, words, opts())).toBeNull();
    write(file(), { ...json(file()), mine: 1 });
    expect(await takeBack(home, null)).toEqual([]);
    expect(json(file())).toEqual({ ...own, mine: 1 });
  });

  it('takes out only its own words where the owner changed the file since, also between two lists', async () => {
    expect(await setWords(home, words, opts())).toBeNull();
    write(file(), { ...json(file()), mine: 1 });
    expect(await setWords(home, ['third'], opts())).toBeNull();
    expect(await takeBack(home, null)).toEqual([]);
    expect(json(file())).toEqual({ mine: 1 });
  });

  it('removes them with an empty list, and writes nothing for an empty list alone', async () => {
    expect(await setWords(home, [], opts())).toBeNull();
    expect(existsSync(file())).toBe(false);
    expect(await setWords(home, words, opts())).toBeNull();
    expect(await setWords(home, [], opts())).toBeNull();
    expect(json(file())).toEqual({ user_redaction: { all: { custom_redactions: {} } } });
    expect(await takeBack(home, null)).toEqual([]);
    expect(existsSync(file())).toBe(false);
  });

  it('can be taken back when murmur was killed', async () => {
    murmur.dieAt = 2;
    await expect(setWords(home, words, opts())).rejects.toThrow('killed');
    murmur.dead = false;
    expect(await takeBack(home, null)).toEqual([]);
    expect(existsSync(file())).toBe(false);
  });

  it.each([true, false])('puts the old content back when Entire does not take a word (words there before: %s)', async (earlier) => {
    write(file(), { keep: 1 });
    if (earlier) await setWords(home, words, opts());
    const before = readFileSync(file(), 'utf8');
    const journal = readEntire(home).changes.length;
    const result = await setWords(home, ['refused'], opts());
    expect(result?.reason).toBe('Entire does not take these words; its settings are as before');
    expect(readFileSync(file(), 'utf8')).toBe(before);
    expect(readEntire(home).changes).toHaveLength(journal);
  });

  it.each<[string, () => Promise<{ reason: string } | null>, string]>([
    ['a word of two characters', () => setWords(home, ['ab'], opts()), 'at least 3 characters'],
    ['no Entire', () => setWords(home, words, opts({}, [gitOnly])), 'not found'],
    ['settings that are damaged', () => { write(file(), '['); return setWords(home, words, opts()); }, 'not a JSON object'],
  ])('refuses %s', async (_name, run, reason) => {
    expect((await run())?.reason).toContain(reason);
    expect(existsSync(home) ? readEntire(home).changes : []).toEqual([]);
  });

  it('takes the home folder of the process without an environment', async () => {
    vi.stubEnv('HOME', user);
    vi.stubEnv('PATH', bin + ':' + gitOnly);
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    mkdirSync(home);
    expect(await setWords(home, words)).toBeNull();
    expect(await setWords(home, words, { env: { PATH: bin + ':' + gitOnly, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })).toBeNull();
    expect(existsSync(file())).toBe(true);
    vi.unstubAllEnvs();
  });
});

it('notes nothing for a step that changes nothing, also of a journal with a hand written folder', async () => {
  writeEntire(home, (now) => ({ ...now, changes: [] }));
  await journaled(home, shared(), [join(dir, 'gone'), dir], () => {});
  expect(readEntire(home).changes).toEqual([]);
  write(join(dir, 'a'), 'x');
  await journaled(home, shared(), [join(dir, 'a')], () => rmSync(join(dir, 'a')));
  expect(readEntire(home).changes).toMatchObject([{ left: null }]);
  // A line that was there before the step stays.
  const exclude = join(shared(), 'info', 'exclude');
  write(exclude, '.entire/\n');
  await journaled(home, shared(), [exclude], () => write(exclude, '.entire/\nbuild/\n'));
  write(exclude, '.entire/\nbuild/\nmore/\n');
  await takeBack(home, null);
  expect(readFileSync(exclude, 'utf8')).toBe('.entire/\nbuild/\nmore/\n');
});
