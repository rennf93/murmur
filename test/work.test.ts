import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LineReader, WORK_COMMITS_MAX, WORK_FILES_MAX, WORK_TEXT_MAX, encodeLine } from '../src/protocol.js';
import { findRepos, findWork, readTranscript, repoAt, repoName, runWork } from '../src/work.js';
import type { Work } from '../src/work.js';
import { checkpointRef, commit, fakeTool, git, newRepo, scriptTool } from './fixtures/tools.js';

const root = mkdtempSync(join(tmpdir(), 'mw-'));
const work = join(root, 'work');
const one = join(work, 'one');
const two = join(work, 'two');
const id = (letter: string): string => '01M5' + letter.repeat(22);
const sha: Record<string, string> = {};
const since = Date.now() - 86_400_000;

function checkpoint(dir: string, name: string, sessions: string[], version = '0.14.1', records: string[] = [], branch: unknown = 'main'): void {
  checkpointRef(dir, id(name), {
    'metadata.json': JSON.stringify({ cli_version: version, branch, files_touched: null, sessions: sessions.map(() => ({})), token_usage: { input_tokens: 1, cache_creation_tokens: 2, cache_read_tokens: 40, output_tokens: 4, subagent_tokens: { input_tokens: 100, cache_read_tokens: 1000 } } }),
    ...Object.fromEntries(sessions.flatMap((session, n) => [
      [n + '/metadata.json', JSON.stringify({ session_id: session, compact_transcript_start: 1 })],
      [n + '/transcript.jsonl', records.join('\n')],
    ])),
  });
}

const trailer = (...names: string[]): string => names.map((n) => '\n\nEntire-Checkpoint: ' + n).join('');

beforeAll(() => {
  newRepo(one, 'https://ada:s3cret@example.com/acme/rocket.git');
  sha.old = commit(one, 'Long ago' + trailer(id('A')), [], '2020-01-01T00:00:00Z');
  sha.plain = commit(one, 'Plain work', ['a.txt']);
  sha.shared = commit(one, 'Shared work' + trailer(id('A')), ['b.txt', '<img>.txt']);
  sha.other = commit(one, 'Their work' + trailer(id('B')), ['c.txt']);
  sha.older = commit(one, 'Old checkpoint' + trailer('0123456789ab'));
  sha.missing = commit(one, 'Not fetched' + trailer(id('C')));
  sha.version = commit(one, 'Old Entire' + trailer(id('D')));
  sha.damaged = commit(one, 'Damaged' + trailer(id('E')));
  sha.squash = commit(one, 'Squashed' + trailer(id('B'), id('F')));
  checkpoint(one, 'A', ['s1', 's2'], '0.14.1', [
    'skipped', JSON.stringify({ type: 'user', content: [{ text: 'build it' }] }), JSON.stringify({ type: 'assistant', content: [{ type: 'tool_use', name: 'Bash' }] }),
    'not json', JSON.stringify({ type: 'assistant', content: 'done' }),
  ]);
  checkpoint(one, 'B', ['s2'], '0.14.1', [], null);
  checkpoint(one, 'F', ['s1'], '0.13.2', ['skipped', JSON.stringify({ type: 'user', content: 'x'.repeat(150_000) })]);
  checkpoint(one, 'D', ['s1'], '0.12.2');
  checkpointRef(one, id('E'), { 'metadata.json': 'not json' });
  git(one, ['worktree', 'add', '-q', join(work, 'one-again'), '-b', 'beef123', sha.plain]);

  newRepo(two);
  sha.long = commit(two, 'T\x1b[31m' + 'x'.repeat(10_000), Array.from({ length: WORK_FILES_MAX + 5 }, (_, n) => 'f' + String(n)));
  sha.blob = git(two, ['rev-parse', 'HEAD:f1']);
  mkdirSync(join(work, 'notes'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const find = (cwd: string, cliSessionId: string, hashes: string[] = [], at = since): Promise<Work> => findWork({ cwd, cliSessionId, ask: { since: at, hashes } });
const titles = (got: Work): string[] => got.commits.map((c) => c.title).sort();

describe('a repository on github.com', () => {
  it.each([
    ['https://github.com/acme/rocket.git', true],
    ['https://ada:s3cret@github.com/acme/rocket', true],
    ['ssh://git@github.com:22/acme/rocket.git', true],
    ['git@GitHub.com:acme/rocket.git', true],
    ['github.com:acme/rocket', true],
    ['https://gitlab.com/acme/rocket.git', false],
    ['https://github.com.example.com/acme/rocket', false],
    ['https://example.com/github.com/rocket', false],
    ['git@notgithub.com:acme/rocket', false],
    ['git@github.com:rocket', false],
  ])('%s', async (origin, is) => {
    const dir = mkdtempSync(join(root, 'gh-'));
    newRepo(dir, origin);
    expect((await repoAt(dir))!.github === true).toBe(is);
  });

  it('is said with its commits', async () => {
    const dir = mkdtempSync(join(root, 'gh-'));
    newRepo(dir, 'git@github.com:acme/rocket.git');
    const made = commit(dir, 'Named', ['a']);
    expect((await find(dir, 'none', [made.slice(0, 10)])).commits).toMatchObject([{ repo: 'acme/rocket', github: true }]);
  });
});

describe('the repository name', () => {
  it.each([
    ['https://ada:s3cret@example.com/acme/rocket.git', 'acme/rocket'],
    ['ssh://git@example.com:22/acme/rocket', 'acme/rocket'],
    ['git@example.com:acme/rocket.git', 'acme/rocket'],
    ['example.com:group/acme/rocket/', 'acme/rocket'],
    ['https://example.com/rocket', null],
    ['/srv/git/rocket.git', null],
    ['C:/acme/rocket', null],
    ['', null],
  ])('of %s', (origin, name) => {
    expect(repoName(origin)).toBe(name);
  });
});

describe('the repositories', () => {
  it('are those in the folder, each shared Git folder once', async () => {
    expect((await findRepos(work)).map((r) => r.name)).toEqual(['acme/rocket', 'two']);
    expect((await findRepos(two)).map((r) => r.name)).toEqual(['two']);
    expect(await findRepos(join(root, 'nothing'))).toEqual([]);
  });
});

describe('a repository out of the usual', () => {
  it('has the name of its folder when its Git folder stands elsewhere', async () => {
    const dir = join(root, 'apart');
    mkdirSync(dir);
    git(dir, ['init', '-q', '--separate-git-dir', join(root, 'apart.git')]);
    expect((await findRepos(dir)).map((r) => r.name)).toEqual(['apart']);
  });

  it('is one of at most 12 in a folder', async () => {
    const dir = join(root, 'full');
    const seed = join(root, 'seed');
    newRepo(seed);
    for (let n = 10; n < 23; n += 1) cpSync(seed, join(dir, 'r' + String(n)), { recursive: true });
    expect(await findRepos(dir)).toHaveLength(12);
  });

  it('counts nothing and no session from a checkpoint with odd values', async () => {
    const dir = join(root, 'odd');
    newRepo(dir);
    const made = commit(dir, 'Odd' + trailer(id('J')));
    checkpointRef(dir, id('J'), { 'metadata.json': '{"cli_version":"0.14.0","sessions":[{},{}]}', '0/metadata.json': '{"session_id":7}', '1/metadata.json': '5' });
    expect((await find(dir, 's1', [made])).commits).toEqual([expect.objectContaining({ fresh: null, cached: null, sessions: [], branch: null })]);
  });
});

// A repository with this many commits, each with a checkpoint of one session, written by one git process.
function checkpointed(dir: string, howMany: number): void {
  newRepo(dir);
  const data = (text: string): string => `data ${String(Buffer.byteLength(text))}\n${text}\n`;
  const now = String(Math.floor(Date.now() / 1000));
  const made = (ref: string, message: string): string => `commit ${ref}\ncommitter Ada <ada@example.com> ${now} +0000\n${data(message)}`;
  const stream = Array.from({ length: howMany }, (_, n) => {
    const name = '01M5' + String(n).padStart(22, '0');
    // Not all ASCII: git gives sizes in bytes.
    const meta = JSON.stringify({ cli_version: '0.14.1', branch: 'fünf-' + String(n), sessions: [{}] });
    return made('refs/heads/main', 'n' + String(n) + trailer(name)) + made('refs/entire/checkpoints/aa/' + name, 'Checkpoint') +
      `M 100644 inline metadata.json\n${data(meta)}M 100644 inline 0/metadata.json\n${data('{"session_id":"sü"}')}`;
  }).join('');
  git(dir, ['fast-import', '--quiet'], stream);
}

describe('reading checkpoints', () => {
  it('takes as many git processes for 30 as for 1', async () => {
    const bin = join(root, 'counted');
    const log = join(bin, 'log');
    mkdirSync(bin);
    const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho call >> '${log}'\nexec '${real}' "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    const calls: number[] = [];
    for (const howMany of [1, 30]) {
      const dir = join(root, 'cp' + String(howMany));
      checkpointed(dir, howMany);
      writeFileSync(log, '');
      const got = await findWork({ cwd: dir, cliSessionId: 'sü', ask: { since, hashes: [] } }, { env: { ...process.env, PATH: bin } });
      expect(got.commits).toHaveLength(howMany);
      expect(got.commits.every((c) => c.branch?.startsWith('fünf-'))).toBe(true);
      calls.push(readFileSync(log, 'utf8').split('\n').length - 1);
    }
    expect(calls[1]).toBe(calls[0]);
  });
});

describe('a checkpoint that does not fit its list of sessions', () => {
  it.each([
    ['lists a session it has no file for', '{"cli_version":"0.14.0","sessions":[{}]}', 'a checkpoint on this computer cannot be read'],
    ['has no list', '{"cli_version":"0.14.0"}', undefined],
  ])('%s', async (_, metadata, reason) => {
    const dir = join(root, 'list' + String(metadata.length));
    newRepo(dir);
    const made = commit(dir, 'List' + trailer(id('K')));
    checkpointRef(dir, id('K'), { 'metadata.json': metadata });
    const got = await find(dir, 's1', [made]);
    expect(got.commits[0]!.sessions).toEqual([]);
    expect(got.reason).toBe(reason);
  });
});

describe('a git that ends without reading its input', () => {
  it('gives the normal reason and no uncaught error', async () => {
    const bin = join(root, 'deaf');
    mkdirSync(bin);
    // Enough checkpoints that their names fill any pipe or socket buffer, on Linux too.
    scriptTool(bin, 'git', `
const args = process.argv.slice(2).join(' ');
const ids = Array.from({ length: 5000 }, (_, n) => '01M5' + String(n).padStart(22, '0'));
if (args.includes('rev-parse')) process.stdout.write('/x/.git\\n/x\\n');
else if (args.includes(' log ')) {
  const mark = /--format=%x00([^%]+)%x00/.exec(args)[1];
  const body = ids.map((id) => 'Entire-Checkpoint: ' + id).join('\\n');
  process.stdout.write(['', mark, 'a'.repeat(40), '1', '1', 'many', body, ''].join('\\0'));
} else if (args.includes('for-each-ref')) process.stdout.write(ids.map((id) => 'refs/entire/checkpoints/aa/' + id).join('\\n'));
else if (!args.includes('cat-file')) process.exitCode = 1;`);
    const got = await findWork({ cwd: root, cliSessionId: 's1', ask: { since, hashes: [] } }, { env: { PATH: bin } });
    expect(got).toEqual({ commits: [], found: [], reason: 'a checkpoint on this computer cannot be read' });
  });
});

describe('a repository that git fails in', () => {
  it('gives one short reason without a path, however many fail', async () => {
    const dir = join(root, 'failing');
    for (const name of ['a', 'b']) mkdirSync(join(dir, name, '.git'), { recursive: true });
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    // Every folder below is a repository whose log fails, as one over the size limit does.
    scriptTool(bin, 'git', `
const args = process.argv.slice(2);
const at = args[args.indexOf('-C') + 1];
if (args.includes('rev-parse') && /[ab]$/.test(at)) process.stdout.write(at + '/.git\\n' + at + '\\n');
else process.exitCode = 1;`);
    const got = await findWork({ cwd: dir, cliSessionId: 's1', ask: { since, hashes: [] } }, { env: { PATH: bin } });
    expect(got).toEqual({ commits: [], found: [], reason: 'a repository on this computer cannot be read' });
  });
});

describe('the git settings of a user', () => {
  const dir = join(root, 'settings');
  beforeAll(() => {
    newRepo(dir);
    // The first commit of a repository, which log.showRoot is about.
    commit(dir, 'Mine' + trailer(id('M')), ['a']);
    checkpoint(dir, 'M', ['s9']);
  });

  it.each([
    ['grep.patternType', 'fixed'],
    ['log.showRoot', 'false'],
    ['log.showSignature', 'true'],
    ['log.follow', 'true'],
    ['diff.orderFile', '/nowhere/order'],
    ['diff.relative', 'true'],
    ['color.ui', 'always'],
    ['core.quotePath', 'true'],
    ['i18n.logOutputEncoding', 'UTF-16'],
  ])('do not change what is found: %s=%s', async (key, value) => {
    const env = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: value };
    const got = await findWork({ cwd: dir, cliSessionId: 's9', ask: { since, hashes: [] } }, { env });
    expect(got.commits).toEqual([expect.objectContaining({ title: 'Mine', files: ['a'], sessions: ['s9'] })]);
  });
});

describe('a partial clone', () => {
  it('is not fetched into, and a missing checkpoint gives the normal reason', async () => {
    git(one, ['config', 'uploadpack.allowFilter', 'true']);
    const part = join(root, 'part');
    git(root, ['clone', '-q', '--no-local', '--no-checkout', '--filter=blob:none', 'file://' + one, part]);
    git(part, ['fetch', '-q', '--filter=blob:none', 'origin', 'refs/entire/*:refs/entire/*']);
    const missing = (): number => git(part, ['rev-list', '--objects', '--all', '--missing=print']).split('\n').filter((l) => l.startsWith('?')).length;
    const before = missing();
    expect(before).toBeGreaterThan(0);
    const got = await find(part, 's1', [sha.shared!]);
    expect(missing()).toBe(before);
    expect(titles(got)).toEqual(['Shared work']);
    expect(got.reason).toBe('a checkpoint on this computer cannot be read');
  });
});

describe('the commits of a session', () => {
  it('are those whose checkpoint names it, with what the checkpoint counts', async () => {
    const got = await find(work, 's1');
    expect(titles(got)).toEqual(['Shared work', 'Squashed']);
    expect(got.commits.find((c) => c.sha === sha.shared)).toEqual({
      repo: 'acme/rocket', sha: sha.shared, title: 'Shared work', at: expect.any(Number), branch: 'main', files: ['<img>.txt', 'b.txt'], filesTotal: 2,
      checkpoint: id('A'), sessions: ['s1', 's2'], fresh: 107, cached: 1040,
    });
    expect(got.commits.find((c) => c.sha === sha.squash)).toMatchObject({ checkpoint: id('F'), sessions: ['s2', 's1'], fresh: 214, cached: 2080 });
    expect(got.found).toEqual([]);
    expect(got.reason).toBeDefined();
    expect(JSON.stringify(got)).not.toContain('s3cret');
  });

  it('are shared by both sessions of a checkpoint', async () => {
    expect(titles(await find(one, 's2'))).toEqual(['Shared work', 'Squashed', 'Their work']);
  });
});

describe('a named commit', () => {
  it.each([
    ['plain', null, null],
    ['older', '0123456789ab', null],
    // Made on another computer: normal, so no reason.
    ['missing', id('C'), null],
    ['version', id('D'), 'checkpoints of Entire 0.12.2 are not read, only 0.13 and 0.14'],
    ['damaged', id('E'), 'a checkpoint on this computer cannot be read'],
  ])('shows without checkpoint data (%s)', async (name, checkpointId, reason) => {
    const hash = sha[name]!.slice(0, 12);
    const got = await find(one, 'nobody', [hash], Date.now() + 86_400_000);
    expect(got.commits).toEqual([expect.objectContaining({ sha: sha[name], checkpoint: checkpointId, fresh: null, cached: null, sessions: [] })]);
    expect(got.found).toEqual([{ hash, repo: 'acme/rocket', sha: sha[name] }]);
    expect(got.reason).toBe(reason ?? undefined);
  });

  it('is found in the repository that has it, its text made plain', async () => {
    const hash = sha.long!.slice(0, 8);
    const got = await find(work, 's9', [hash, sha.plain!], Date.now() + 86_400_000);
    const long = got.commits.find((c) => c.sha === sha.long)!;
    expect(long.title).toHaveLength(WORK_TEXT_MAX);
    expect(long.title).not.toContain('\x1b');
    expect([long.files.length, long.filesTotal]).toEqual([WORK_FILES_MAX, WORK_FILES_MAX + 5]);
    expect(got.found.map((f) => f.repo)).toEqual(['acme/rocket', 'two']);
  });

  it.each([
    ['a branch named like a hash', () => 'beef123'],
    ['a file object', () => sha.blob!],
    ['a word that is nothing', () => 'deadbeef1'],
    ['an option', () => '--all'],
  ])('is not %s', async (_, hash) => {
    expect(await find(work, 'nobody', [hash()])).toMatchObject({ commits: [], found: [] });
  });

  it('counts once and first when it is also the session\'s own, and the list has a limit', async () => {
    const many = join(root, 'many');
    newRepo(many);
    const shas = Array.from({ length: 2 }, (_, n) => commit(many, 'n' + String(n)));
    // One long history in one call of git.
    const stream = Array.from({ length: WORK_COMMITS_MAX }, (_, n) => {
      const message = 'bulk ' + String(n);
      return `commit refs/heads/main\ncommitter Ada <a@example.com> ${String(Math.floor(Date.now() / 1000))} +0000\ndata ${String(message.length)}\n${message}\n` + (n === 0 ? `from ${shas[1]!}\n` : '');
    }).join('');
    git(many, ['fast-import', '--quiet'], stream);
    const all = git(many, ['rev-list', 'main']).split('\n');
    const got = await find(many, 's1', all);
    expect(got.commits).toHaveLength(WORK_COMMITS_MAX);
    expect(got.found).toHaveLength(WORK_COMMITS_MAX);
    const both = await find(one, 's1', [sha.shared!]);
    expect(both.commits.map((c) => c.sha)).toEqual([sha.shared, sha.squash]);
  });

  it('of one broken repository does not hide the others', async () => {
    const broken = join(root, 'broken');
    newRepo(join(broken, 'a'));
    commit(join(broken, 'a'), 'x');
    newRepo(join(broken, 'b'));
    const kept = commit(join(broken, 'b'), 'kept');
    writeFileSync(join(broken, 'a', '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(broken, 'a', '.git', 'refs', 'heads', 'main'), 'garbage\n');
    const got = await find(broken, 's1', [kept]);
    expect(titles(got)).toEqual(['kept']);
    expect(got.reason).toBe('a repository on this computer cannot be read');
  });
});

describe('what was said in a checkpoint', () => {
  it('is its text from the compact record on', async () => {
    expect(await readTranscript(one, id('A'))).toBe('user: build it\nassistant: done\nuser: build it\nassistant: done');
  });

  it('is at most the last 35,000 characters, 10,000 more than is sent', async () => {
    expect(await readTranscript(one, id('F'))).toBe('x'.repeat(35_000));
  });

  it('reads no further session once there is enough', async () => {
    checkpoint(two, 'I', ['s1', 's2'], '0.14.1', ['skipped', JSON.stringify({ type: 'user', content: 'y'.repeat(150_000) })]);
    expect(await readTranscript(two, id('I'))).toBe('y'.repeat(35_000));
  });

  it.each([['missing', id('C')], ['damaged', id('E')], ['no id', '--all'], ['without sessions', id('D').replace('D', 'G')]])('is empty when the checkpoint is %s', async (_, checkpointId) => {
    expect(await readTranscript(one, checkpointId)).toBe('');
  });

  it('is empty when a session record is damaged', async () => {
    checkpointRef(two, id('H'), { '0/metadata.json': '{', '0/transcript.jsonl': '' });
    expect(await readTranscript(two, id('H'))).toBe('');
  });
});

describe('the child a hook leaves behind', () => {
  const home = join(root, 'h');
  const got: Array<Record<string, unknown>> = [];
  let silent = false;
  let server: Server;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    mkdirSync(home);
    writeFileSync(join(home, 'token'), 'tok');
    server = createServer((socket) => {
      sockets.push(socket);
      const reader = new LineReader();
      socket.on('data', (chunk) => {
        for (const line of reader.feed(String(chunk))) {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.type !== 'auth') got.push(msg);
          if (msg.type === 'auth' || !silent) socket.write(encodeLine({ v: msg.v, id: msg.id, ok: true, result: {} }));
        }
      });
    });
    await new Promise<void>((done) => server.listen(join(home, 'bus.sock'), done));
  });
  afterAll(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });

  const run = (arg: unknown, deadlineMs?: number) => runWork(typeof arg === 'string' ? arg : JSON.stringify(arg), {
    env: { ...process.env, MURMUR_HOME: home }, ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  const arg = (cwd: string, cliSessionId: unknown = 's1') => ({ client: 'claude', cwd, cliSessionId, ask: { since, hashes: [] } });

  it('tells the broker what it found', async () => {
    await run(arg(one));
    expect(got).toEqual([expect.objectContaining({ type: 'work', client: 'claude', cliSessionId: 's1', found: [], commits: expect.any(Array) })]);
  });

  it.each([['not json', 'x{'], ['a damaged ask', { cwd: 1 }], ['nothing to say', arg(two)], ['no session', arg(one, 7)]])('says nothing for %s', async (_, what) => {
    got.length = 0;
    await run(what);
    expect(got).toEqual([]);
  });

  it('is over at its deadline when the broker never answers', async () => {
    silent = true;
    await run(arg(one), 500);
  });

  it('is over when git hangs, and a hanging git is ended', async () => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    fakeTool(bin, 'git', 'setInterval(() => {}, 1000);');
    const env = { PATH: bin, MURMUR_HOME: home };
    await runWork(JSON.stringify(arg(one)), { env, deadlineMs: 200 });
    expect(await findWork({ cwd: join(root, 'h'), cliSessionId: 's1', ask: { since, hashes: [] } }, { env, limitMs: 100 })).toEqual({ commits: [], found: [] });
  });

  it('finds its home in the environment of the process', async () => {
    vi.stubEnv('MURMUR_HOME', home);
    silent = false;
    got.length = 0;
    await runWork(JSON.stringify(arg(one)));
    vi.unstubAllEnvs();
    expect(got).toHaveLength(1);
  });
});

describe('a folder of very many entries', () => {
  it('is looked at up to 2,000 of them', async () => {
    const home = mkdtempSync(join(root, 'many-'));
    for (let i = 0; i < 1999; i += 1) writeFileSync(join(home, 'f' + String(i)), '');
    newRepo(join(home, 'inner'), 'git@github.com:acme/inner.git');
    expect((await findRepos(home)).map((r) => r.name)).toEqual(['acme/inner']);
    for (let i = 1999; i < 2100; i += 1) writeFileSync(join(home, 'f' + String(i)), '');
    // Which entries are left is the file system's order, so only the end without an error is sure.
    expect((await findRepos(home)).length).toBeLessThanOrEqual(1);
  });
});
