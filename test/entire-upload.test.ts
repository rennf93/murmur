import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Picked } from '../src/entire.js';
import { readState } from '../src/entire-record.js';
import { held, look, pass, upload } from '../src/entire-upload.js';
import type { UploadOptions } from '../src/entire-upload.js';
import type { ToolOptions } from '../src/models.js';
import { checkpointRef, commit, fakeEntire, fakeHosts, git, newRepo, runOut, textOf } from './fixtures/tools.js';

// No real entire may be reached, also in a test without one on its PATH.
vi.mock('../src/models.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/models.js')>();
  return { ...actual, findTool: (name: string, opts: ToolOptions = {}) => actual.findTool(name, { ...opts, dirs: [] }) };
});

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mu-')));
const bin = join(root, 'bin');
const gitOnly = join(root, 'git-only');
const hosts = join(root, 'hosts');
const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
const NOON = Date.parse('2026-03-10T12:00:00Z');
let entire: ReturnType<typeof fakeEntire>;
let dir = '';
let user = '';
let home = '';

// Invented, and put together here so that no scanner reads them as real.
const KEY = 'sk-' + 'ant-Invented0000111';
const OTHER = 'sk-' + 'ant-Invented0000222';
const pem = (body: string): string => '-----BEGIN ' + 'PRIVATE KEY-----\n' + body + '\n-----END ' + 'PRIVATE KEY-----';
const A_KEY = 'a key of OpenAI, Anthropic, Stripe or similar';
const WORD = 'Zebra.Lamp';
const BY_CHANCE = 'Ab3/'.repeat(10) + '48213377' + 'Ab3/'.repeat(10);
const ID = '01M5' + 'A'.repeat(22);
const SECOND = '01M5' + 'B'.repeat(22);

const opts = (extra: NodeJS.ProcessEnv = {}, more: UploadOptions = {}, path = [hosts, bin, gitOnly]): UploadOptions => ({
  env: { PATH: path.join(':'), HOME: user, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra }, now: NOON, ...more,
});

function picked(place: Picked['place'], remote?: string): void {
  writeFileSync(join(home, 'entire.json'), JSON.stringify({ mode: 'record', repos: [{ dir, shared: join(dir, '.git'), name: 'repo', place, since: 1, ...(remote ? { remote } : {}) }] }));
}
const words = (custom: object): void => {
  mkdirSync(join(user, '.config', 'entire'), { recursive: true });
  writeFileSync(join(user, '.config', 'entire', 'settings.json'), JSON.stringify({ user_redaction: { all: { custom_redactions: custom } } }));
};
const strategy = (content: object): void => {
  mkdirSync(join(dir, '.entire'), { recursive: true });
  writeFileSync(join(dir, '.entire', 'settings.local.json'), JSON.stringify({ strategy_options: content }));
};
const at = (id: string): string => git(dir, ['rev-parse', 'refs/entire/checkpoints/' + id.slice(-2).toLowerCase() + '/' + id]);
function waiting(ids = [ID], answer: object = {}): void {
  writeFileSync(join(dir, '.git', 'outgoing.json'), JSON.stringify({
    checkpoint_sync_remote: 'acme/hidden', checkpoint_sync_remote_source: 'dedicated', checkpoints: ids.map((id) => ({ checkpoint_id: id, commit: at(id) })), ...answer,
  }));
}
function made(files: Record<string, string>, id = ID): void {
  checkpointRef(dir, id, files);
}
// A newer version of a checkpoint on top of the one there is.
function newer(message: string, id = ID): void {
  const before = at(id);
  const after = git(dir, ['commit-tree', before + '^{tree}', '-p', before, '-F', '-'], message);
  git(dir, ['update-ref', 'refs/entire/checkpoints/' + id.slice(-2).toLowerCase() + '/' + id, after]);
}
// A git that does this instead once its arguments hold the mark. In shell, where $here is its folder.
const PASS = (): string => `exec '${join(hosts, 'git')}' "$@"`;
function gitThat(mark: string, then: string, first = ''): { path: string[]; up: () => boolean } {
  const odd = join(dirname(dir), 'odd');
  mkdirSync(odd, { recursive: true });
  writeFileSync(join(odd, 'git'), `#!/bin/sh
here='${odd}'
${first}
case " $* " in *'${mark}'*) echo x > "$here/up"; ${then};; esac
${PASS()}
`, { mode: 0o755 });
  return { path: [odd, bin, gitOnly], up: () => textOf(join(odd, 'up')) !== '' };
}
// Ends only when it is killed.
const NEVER_ENDS = 'exec /usr/bin/tail -f /dev/null';
const pushes = (): string[][] => entire.calls().filter((c) => c.args[1] === 'push').map((c) => c.args.slice(2, -1));
const said = () => readState(home).uploads[join(dir, '.git')]!;

beforeAll(() => {
  for (const folder of [bin, gitOnly, hosts]) mkdirSync(folder);
  symlinkSync(realGit, join(gitOnly, 'git'));
  entire = fakeEntire(bin);
  fakeHosts(hosts, realGit, join(root, 'asked'));
});
beforeEach(() => {
  const here = mkdtempSync(join(root, 'at-'));
  dir = join(here, 'repo');
  user = join(here, 'user');
  home = join(here, 'murmur');
  mkdirSync(user);
  mkdirSync(home);
  newRepo(dir, 'https://example.com/acme/code.git');
  strategy({ checkpoint_remote: { provider: 'github', repo: 'acme/hidden' } });
  picked('private', 'github:acme/hidden');
  rmSync(join(bin, 'entire.calls'), { force: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const kindsOf = async (files: Record<string, string>, more: UploadOptions = {}): Promise<string[]> => {
  made(files);
  return (await look(dir, at(ID), opts({}, more))).map((f) => f.kind).sort();
};
const line = (value: unknown): string => JSON.stringify(value) + '\n';

// The default branch of the origin, as a fetch leaves it.
function publish(content: string, ref = 'refs/remotes/origin/main'): void {
  writeFileSync(join(dir, 'public.txt'), content);
  git(dir, ['update-ref', ref, commit(dir, 'Publish')]);
}

describe('the look at a checkpoint', () => {
  it.each<[string, Record<string, string>, string[]]>([
    ['nothing in plain text', { 'a.txt': 'hello', 'b.jsonl': '\n' + line({ text: 'hello', n: 3, x: null }) }, []],
    ['a key in a file', { 'a.txt': 'x ' + KEY }, [A_KEY]],
    ['every shape', { 'a.txt': [pem('abc'), 'gh' + 'p_Invented000011', 'glp' + 'at-Invented0000111', '123456789' + ':' + 'a'.repeat(30), 'ey' + 'Jabcd.efgh.ij', 'https://ada:' + 'pw1@example.com'].join(' ') },
      ['a key of GitHub, AWS, Slack or Google', 'a password in an address', 'a private key', 'a token of GitLab, npm or similar', 'a token of a Telegram bot', 'a web token']],
    ['a key that only shows decoded', { 's.jsonl': '{"text":"sk\\u002dant-Invented0000111"}\n' }, [A_KEY]],
    ['a key as a field name', { 's.jsonl': line({ [KEY]: 1 }) }, [A_KEY]],
    ['a key behind a line that is no JSON', { 's.jsonl.2': 'not json ' + KEY }, [A_KEY]],
    ['asterisks for a password', { 'a.txt': 'https://ada:****@example.com' }, []],
    ['an id of Claude\'s', { 's.jsonl': line({ id: 'msg_' + 'A1'.repeat(10), deep: [{ toolUseId: 'toolu_' + 'A1'.repeat(10) }] }) }, []],
    ['the signature of Claude\'s own message', { 's.jsonl': line({ message: { content: [{ signature: KEY }] } }) }, []],
    ['a signature anywhere else', { 's.jsonl': line({ content: [{ signature: KEY }] }) }, [A_KEY]],
    ['a word, whatever its case', { 'a.txt': 'the zebra.LAMP is on' }, ['one of your words']],
    ['a line that is one string', { 's.jsonl': JSON.stringify(KEY) + '\n' + JSON.stringify('msg_' + 'A1'.repeat(10)) + '\n' }, [A_KEY]],
    ['the word with other letters between', { 'a.txt': 'zebraXlamp' }, []],
    ['a file that is not text', { 'a.bin': 'a\0b' }, ['a file that is not text']],
    ['a word written as a number', { 's.jsonl': line({ customer: 48213377 }) }, ['one of your words']],
    ['a word in a value the decoding leaves out', { 's.jsonl': line({ message: { content: [{ signature: WORD }] } }) }, ['one of your words']],
    ['a word by chance in a picture', { 's.jsonl': line({ content: [{ source: { data: BY_CHANCE + '==' } }], file: { base64: BY_CHANCE } }) }, []],
    ['a word by chance in a signature and an id', { 's.jsonl': line({ message: { content: [{ signature: BY_CHANCE }] }, id: 'toolu_' + '48213377'.repeat(3) }) }, []],
    ['a word by chance in an id that is a field name', { 's.jsonl': line({ ['toolu_' + '48213377'.repeat(3)]: { text: 'x' } }) }, []],
    ['a word in a long value of another field', { 's.jsonl': line({ path: BY_CHANCE }) }, ['one of your words']],
    ['a word in a field called data', { 's.jsonl': line({ data: 'about 48213377 and more, long enough for forty characters' }) }, ['one of your words']],
    ['a word escaped in a .json file', { '0/metadata.json': '{"title":"Zebra\\u002eLamp"}' }, ['one of your words']],
    ['a key escaped in a .json file', { '0/metadata.json': '{"title":"sk\\u002dant-' + 'Invented0000111"}' }, [A_KEY]],
    ['a word in a .json file that is no JSON', { 'm.json': 'not json ' + WORD }, ['one of your words']],
    ['a word whose accent is a sign of its own', { 's.jsonl': line({ text: 'vamos ' + 'Pe\u00f1arol'.normalize('NFD') }) }, ['one of your words']],
    ['a word given with its accent as a sign of its own', { 'a.txt': 'the ni\u00f1o Lima' }, ['one of your words']],
    ['a word in a file name', { '0/tasks/zebra.lamp.txt': 'x' }, ['one of your words']],
    ['a word by chance in the id a folder is named after', { ['0/tasks/toolu_' + '48213377'.repeat(3) + '/task.json']: '{}' }, []],
    ['a key in a file name', { ['0/' + KEY]: 'x' }, [A_KEY]],
  ])('finds %s', async (_name, files, kinds) => {
    words({ 'murmur-1': '(?i)Zebra\\.Lamp', 'murmur-2': '(?i)48213377', 'murmur-3': '(?i)Pe\u00f1arol', 'murmur-4': '(?i)' + 'ni\u00f1o lima'.normalize('NFD'), other: '(' });
    expect(await kindsOf(files)).toEqual(kinds);
  });

  it('holds what is not UTF-8, too large or not a file', async () => {
    made({ 'a.txt': 'x' });
    const blob = execFileSync(realGit, ['-C', dir, 'hash-object', '-w', '--stdin'], { input: Buffer.from([0x66, 0xfc, 0x72]), encoding: 'utf8' }).trim();
    const tree = git(dir, ['mktree'], '100644 blob ' + blob + '\tlatin\n160000 commit ' + at(ID) + '\tsub\n');
    git(dir, ['update-ref', 'refs/entire/checkpoints/aa/' + ID, git(dir, ['commit-tree', tree, '-m', 'x'])]);
    expect((await look(dir, at(ID), opts())).map((f) => f.kind)).toEqual(['something that is not a file', 'a file that is not text']);
    made({ 'big.txt': 'y'.repeat(200_000), 'small.txt': 'z' });
    expect(await look(dir, at(ID), opts({}, { maxBytes: 1000 }))).toEqual([{ kind: 'an object that is too large' }]);
  });

  it('holds a file name that is not UTF-8', async () => {
    made({ 'a.txt': 'x' });
    const entry = Buffer.concat([Buffer.from('100644 blob ' + git(dir, ['rev-parse', at(ID) + ':a.txt']) + '\tl'), Buffer.from([0xfc, 0x0a])]);
    const tree = execFileSync(realGit, ['-C', dir, 'mktree'], { input: entry, encoding: 'utf8' }).trim();
    git(dir, ['update-ref', 'refs/entire/checkpoints/aa/' + ID, git(dir, ['commit-tree', tree, '-m', 'x'])]);
    expect((await look(dir, at(ID), opts())).map((f) => f.kind)).toEqual(['a file that is not text']);
  });

  it.each<[string, () => void]>([
    ['only in an earlier version', () => { made({ 'a.txt': KEY }); const first = at(ID); made({ 'a.txt': 'clean' }); git(dir, ['update-ref', 'refs/entire/checkpoints/aa/' + ID, git(dir, ['commit-tree', at(ID) + '^{tree}', '-p', first, '-m', 'clean'])]); }],
    ['only in the message of a version', () => { made({ 'a.txt': 'clean' }); newer('said ' + KEY); newer('clean again'); }],
  ])('finds a key %s', async (_name, make) => {
    make();
    expect(await look(dir, at(ID), opts())).toEqual([{ kind: A_KEY, value: KEY }]);
  });

  it('does not look once the time is over, or without a git', async () => {
    made({ 'a.txt': 'x' });
    await expect(look(dir, at(ID), { ...opts(), until: 0 } as UploadOptions)).rejects.toThrow('time was over');
    await expect(look(dir, at(ID), opts({}, {}, [bin]))).rejects.toThrow('ENOENT');
  });

  it('takes the settings of the process when given none', async () => {
    words({ 'murmur-1': '(?i)Zebra\\.Lamp' });
    made({ 'a.txt': WORD });
    waiting();
    vi.stubEnv('PATH', [hosts, bin, gitOnly].join(':'));
    vi.stubEnv('HOME', user);
    expect(await look(dir, at(ID))).toEqual([{ kind: 'one of your words' }]);
    expect(await held(home)).toHaveLength(1);
    await upload(home);
    expect(said().held).toBe(1);
    expect(await look(dir, at(ID), { env: { PATH: process.env.PATH } })).toEqual([{ kind: 'one of your words' }]);
    vi.unstubAllEnvs();
  });

  it('looks at the real objects, not at the ones that replace them', async () => {
    made({ 'a.txt': KEY });
    const blob = git(dir, ['rev-parse', at(ID) + ':a.txt']);
    git(dir, ['replace', blob, git(dir, ['hash-object', '-w', '--stdin'], 'clean')]);
    expect(await look(dir, at(ID), opts())).toHaveLength(1);
  });

  it.each<[string, object]>([
    ['another pattern', { 'murmur-1': 'a.*b' }],
    ['no text', { 'murmur-1': 5 }],
  ])('does not guess at words written as %s', async (_name, custom) => {
    words(custom);
    made({ 'a.txt': 'x' });
    await expect(look(dir, at(ID), opts())).rejects.toThrow('cannot be read');
  });
});

describe('the upload', () => {
  it('sends a clean checkpoint by its id and the commit that was looked at', async () => {
    made({ 'a.txt': 'clean' });
    made({ 'a.txt': KEY }, SECOND);
    waiting([ID, SECOND]);
    await upload(home, opts());
    expect(pushes()).toEqual([[ID + '@' + at(ID)]]);
    expect(said()).toEqual({ at: NOON, waiting: 2, held: 1, kinds: [A_KEY], uploaded: 1, changed: 0, failed: 0 });
    expect(entire.calls().every((c) => c.env.ENTIRE_NO_AUTO_UPDATE === '1' && c.cwd === dir)).toBe(true);
    expect(existsSync(join(home, 'entire-upload.lock'))).toBe(false);
  });

  it('sends with the code when every push address is private', async () => {
    picked('code');
    strategy({});
    made({ 'a.txt': 'clean' });
    waiting([ID], { checkpoint_sync_remote: 'origin', checkpoint_sync_remote_source: 'origin' });
    await upload(home, opts());
    expect(said()).toMatchObject({ uploaded: 1 });
  });

  it.each<[string, () => void, NodeJS.ProcessEnv, string]>([
    ['another name than the picked one', () => waiting([ID], { checkpoint_sync_remote: 'acme/other' }), {}, 'another place'],
    ['the same name on another host', () => { strategy({ checkpoint_remote: { provider: 'gitlab', repo: 'acme/hidden' } }); waiting(); }, {}, 'another place'],
    ['a place picked without a name', () => { picked('private'); waiting(); }, {}, 'another place'],
    ['an upload Entire calls off', () => waiting([ID], { checkpoint_push_disabled: true }), {}, 'upload is off'],
    ['a public private place', () => { picked('private', 'github:acme/open'); strategy({ checkpoint_remote: { provider: 'github', repo: 'acme/open' } }); waiting([ID], { checkpoint_sync_remote: 'acme/open' }); }, {}, '(public)'],
    ['a place that cannot be told', () => { picked('private', 'github:acme/gone'); strategy({ checkpoint_remote: { provider: 'github', repo: 'acme/gone' } }); waiting([ID], { checkpoint_sync_remote: 'acme/gone' }); }, {}, '(unknown)'],
    ['a public push address beside a private origin', () => { picked('code'); strategy({}); git(dir, ['remote', 'set-url', '--push', 'origin', 'https://example.com/acme/open.git']); waiting([ID], { checkpoint_sync_remote: 'origin', checkpoint_sync_remote_source: 'origin' }); }, {}, '(public)'],
    ['code that would go to a named place', () => { picked('code'); waiting([ID], { checkpoint_sync_remote: 'origin' }); }, {}, 'another place'],
    ['code without an origin', () => { picked('code'); strategy({}); git(dir, ['remote', 'remove', 'origin']); waiting([ID], { checkpoint_sync_remote: 'origin', checkpoint_sync_remote_source: 'origin' }); }, {}, 'git remote failed'],
    ['an answer that is no JSON', () => writeFileSync(join(dir, '.git', 'outgoing.json'), 'nope ' + KEY), {}, 'cannot be read'],
    ['an answer without a list', () => writeFileSync(join(dir, '.git', 'outgoing.json'), '{}'), {}, 'cannot be read'],
    ['an id that is none', () => waiting([ID], { checkpoints: [{ checkpoint_id: '--force', commit: 'a'.repeat(40) }] }), {}, 'cannot be read'],
    ['a list that fails', () => waiting(), { FAIL: 'checkpoint list' }, 'could not list'],
    ['words that cannot be read', () => { words({ 'murmur-1': '(' }); waiting(); }, {}, 'your words'],
    ['a list of clean objects that cannot be written', () => { mkdirSync(join(home, 'entire-clean.json')); waiting(); }, {}, 'it could not be read'],
    ['a damaged list of passed values', () => { writeFileSync(join(home, 'entire-passed.json'), '{'); waiting(); }, {}, 'it could not be read'],
  ])('sends nothing for %s', async (_name, set, env, why) => {
    made({ 'a.txt': 'clean' });
    set();
    await upload(home, opts(env));
    expect(pushes()).toEqual([]);
    expect(said().why).toContain(why);
    if (why === 'another place') expect(said()).toMatchObject({ waiting: 1, held: 1 });
    expect(JSON.stringify(said())).not.toContain(KEY);
  });

  it('sends nothing when git gives no push address', async () => {
    picked('code');
    strategy({});
    made({ 'a.txt': 'clean' });
    waiting([ID], { checkpoint_sync_remote: 'origin', checkpoint_sync_remote_source: 'origin' });
    await upload(home, opts({}, {}, gitThat('get-url', 'exit 0').path));
    expect(pushes()).toEqual([]);
    expect(said().why).toContain('no origin');
  });

  const gone = (): void => {
    const blob = git(dir, ['rev-parse', at(SECOND) + ':a.txt']);
    rmSync(join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
  };
  it.each<[string, () => void, () => string[] | undefined]>([
    ['whose commit is not there', () => waiting([ID], { checkpoints: [{ checkpoint_id: ID, commit: at(ID) }, { checkpoint_id: SECOND, commit: 'a'.repeat(40) }] }), () => undefined],
    ['with a missing object', () => { waiting([ID, SECOND]); gone(); }, () => undefined],
    ['of which git lists no version', () => waiting([ID, SECOND]), () => gitThat('rev-list ' + at(SECOND), 'exit 0').path],
    ['of which git does not give every object', () => waiting([ID, SECOND]), () => gitThat('rev-list ' + at(SECOND), 'exit 1').path],
  ])('holds only the checkpoint %s', async (_name, set, path) => {
    made({ 'a.txt': 'clean' });
    made({ 'a.txt': 'other' }, SECOND);
    const first = at(ID);
    set();
    const use = path();
    await upload(home, opts({}, {}, use));
    expect(pushes()).toEqual([[ID + '@' + first]]);
    expect(said()).toMatchObject({ held: 1, kinds: ['something that cannot be read'], uploaded: 1, failed: 0 });
    expect(await held(home, opts({}, {}, use))).toEqual([{ repo: 'repo', checkpoint: SECOND, kind: 'something that cannot be read', start: '', length: 0, hash: '' }]);
  });

  it('holds a checkpoint when git ends before it has given every object', async () => {
    made({ 'a.txt': 'clean' });
    waiting();
    await upload(home, opts({}, {}, gitThat('cat-file', 'exit 0').path));
    expect(pushes()).toEqual([]);
    expect(said()).toMatchObject({ held: 1, kinds: ['something that cannot be read'] });
  });

  // What changes while the look reads is seen by the last question before the push.
  // What the owner writes meanwhile: made now, put in its place by the first read.
  function whileLooking(change: () => void, file = 'murmur/entire.json'): string[] {
    const real = join(dirname(dir), file);
    const before = textOf(real);
    change();
    renameSync(real, real + '.next');
    if (before !== '') writeFileSync(real, before);
    return gitThat('cat-file', `[ -f '${real}.next' ] && /bin/mv '${real}.next' '${real}'`).path;
  }
  const rewrite = (change: (file: object) => object): void => {
    const file = join(home, 'entire.json');
    writeFileSync(file, JSON.stringify(change(JSON.parse(readFileSync(file, 'utf8')) as object)));
  };
  const code = (): void => {
    picked('code');
    strategy({});
    waiting([ID], { checkpoint_sync_remote: 'origin', checkpoint_sync_remote_source: 'origin' });
  };
  it.each<[string, () => void, () => string[], string]>([
    ['the settings change', () => waiting(),
      () => gitThat('cat-file', `echo '{}' > '${join(dir, '.entire', 'settings.local.json')}'`).path, 'another place'],
    ['the place becomes public', () => waiting(),
      () => gitThat('cat-file', ':', `case " $* " in *' ls-remote '*) [ -f "$here/up" ] && exit 0;; esac`).path, '(public)'],
    ['a push address of the code changes', code,
      () => gitThat('cat-file', `'${realGit}' -C '${dir}' remote set-url --push origin https://example.com/acme/else.git`).path, 'another place'],
    ['the owner turns off', () => waiting(), () => whileLooking(() => { rewrite((f) => ({ ...f, mode: 'off' })); }), 'changed meanwhile'],
    ['the owner keeps the code on this computer', code, () => whileLooking(() => picked('here')), 'changed meanwhile'],
    ['the owner picks another repository for them', () => waiting(), () => whileLooking(() => picked('private', 'github:acme/other')), 'changed meanwhile'],
    ['the owner picks it no more', () => waiting(), () => whileLooking(() => { rewrite((f) => ({ ...f, repos: [] })); }), 'changed meanwhile'],
    ['the owner adds a word', () => waiting(), () => whileLooking(() => words({ 'murmur-1': '(?i)Zebra' }), 'user/.config/entire/settings.json'), 'changed meanwhile'],
  ])('sends nothing when %s while the look reads', async (_name, set, path, why) => {
    made({ 'a.txt': 'clean' });
    set();
    await upload(home, opts({}, {}, path()));
    expect(pushes()).toEqual([]);
    expect(said()).toMatchObject({ waiting: 1, held: 1, uploaded: 0, why: expect.stringContaining(why) });
  });

  it('does not take the author of a commit for one of your words, but its message', async () => {
    words({ 'murmur-1': '(?i)Ada' });
    made({ 'a.txt': 'clean' });
    made({ 'a.txt': 'also clean' }, SECOND);
    newer('by Ada', SECOND);
    waiting([ID, SECOND]);
    await upload(home, opts());
    expect(pushes()).toEqual([[ID + '@' + at(ID)]]);
  });

  it.each([
    ['list its objects', '--objects', 'exit 1'],
    // The first cat-file is the look, the second the search.
    ['read them', 'cat-file', '[ -e "$here/n" ] && exit 1; : > "$here/n"'],
  ])('holds a value when the search of what is published cannot %s', async (_name, mark, then) => {
    publish('here ' + KEY);
    made({ 'a.txt': KEY });
    waiting();
    await upload(home, opts({}, {}, gitThat(mark, then).path));
    expect(said()).toMatchObject({ held: 1, uploaded: 0 });
  });

  it('holds what is over the size limit', async () => {
    made({ 'a.txt': 'y'.repeat(2000) });
    waiting();
    await upload(home, opts({}, { maxBytes: 1000 }));
    expect(said()).toMatchObject({ held: 1, kinds: ['an object that is too large'] });
  });

  it.each(['off', 'compare'])('does nothing in mode %s', async (mode) => {
    writeFileSync(join(home, 'entire.json'), JSON.stringify({ mode, repos: [{ dir, shared: join(dir, '.git'), name: 'repo', place: 'private', since: 1 }] }));
    await upload(home, opts());
    expect(entire.calls()).toEqual([]);
  });

  it('reads a list of more than 1 MB', async () => {
    made({ 'a.txt': 'clean' });
    waiting([ID], { more: 'x'.repeat(1.1 * 1024 * 1024) });
    await upload(home, opts());
    expect(pushes()).toEqual([[ID + '@' + at(ID)]]);
  });

  it('sends nothing without an Entire', async () => {
    made({ 'a.txt': 'clean' });
    waiting();
    await upload(home, opts({}, {}, [hosts, gitOnly]));
    expect(said().why).toBe('Entire was not found');
  });

  it('sends nothing when Entire hangs at the list', async () => {
    made({ 'a.txt': 'clean' });
    waiting();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = upload(home, opts({ HANG: 'checkpoint list' }));
    await runOut(() => existsSync(join(user, 'hanging')), 20_000);
    await done;
    expect(pushes()).toEqual([]);
    expect(said().why).toBe('Entire did not answer');
  });

  it.each([
    ['changed', { changed: 1 }, undefined],
    ['failed', { failed: 1 }, undefined],
    ['junk', { uploaded: 0 }, 'Entire gave an answer that cannot be read'],
    ['{"results":1}', { uploaded: 0 }, 'the upload gave an answer that cannot be read'],
    ['{"results":[]}', { uploaded: 0, failed: 1 }, undefined],
  ])('notes an upload that ends %s', async (push, counts, why) => {
    made({ 'a.txt': 'clean' });
    waiting();
    await upload(home, opts({ PUSH: push }));
    expect(said()).toMatchObject(counts);
    expect(said().why).toBe(why);
  });

  it.each(['cat-file', 'ls-tree'])('sends nothing when git hangs at %s', async (command) => {
    made({ 'a.txt': 'clean' });
    waiting();
    const { path, up } = gitThat(command, NEVER_ENDS);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = upload(home, opts({}, {}, path));
    await runOut(up, 120_000);
    await done;
    expect(pushes()).toEqual([]);
    expect(said()).toMatchObject({ held: 0, why: 'the time was over, it goes on next time' });
  });

  it('sends what it looked through before the time was over', async () => {
    made({ 'a.txt': 'clean' });
    made({ 'a.txt': 'also clean' }, SECOND);
    waiting([ID, SECOND]);
    await upload(home, opts({}, { limitMs: 0 }));
    expect(entire.calls()).toEqual([]);
    const { path, up } = gitThat(at(SECOND), NEVER_ENDS);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const done = upload(home, opts({}, {}, path));
    await runOut(up, 120_000);
    await done;
    expect(pushes()).toEqual([[ID + '@' + at(ID)]]);
    expect(said()).toMatchObject({ waiting: 2, held: 0, uploaded: 1, why: 'the time was over, it goes on next time' });
  });

  it('reads a clean object once, until the rules or the words change', async () => {
    made({ 'a.txt': 'clean', 'b.txt': KEY });
    waiting();
    await upload(home, opts());
    const kept = (): string[] => (JSON.parse(readFileSync(join(home, 'entire-clean.json'), 'utf8')) as { repos: Record<string, Record<string, string[]>> }).repos[join(dir, '.git')]![ID]!;
    const first = kept();
    expect(first).toHaveLength(2);
    await upload(home, opts({}, { ended: true }));
    expect(kept()).toEqual(first);
    words({ 'murmur-1': '(?i)clean' });
    await upload(home, opts({}, { ended: true }));
    expect(said().kinds.sort()).toEqual([A_KEY, 'one of your words']);
    expect(kept()).not.toContain(git(dir, ['rev-parse', at(ID) + ':a.txt']));
  });

  it('forgets what no longer waits, and starts over where its list is damaged', async () => {
    made({ 'b.txt': KEY });
    waiting();
    await upload(home, opts());
    waiting([]);
    await upload(home, opts({}, { ended: true }));
    expect(JSON.parse(readFileSync(join(home, 'entire-clean.json'), 'utf8'))).toMatchObject({ repos: { [join(dir, '.git')]: {} } });
    writeFileSync(join(home, 'entire-clean.json'), '{');
    waiting();
    await upload(home, opts({}, { ended: true }));
    expect(said().held).toBe(1);
  });

  it.each<[string, number | undefined, boolean, number]>([
    ['nothing 9 minutes after the last one', 9, false, 0],
    ['again after 11', 11, false, 1],
    ['at once after a session-end', 1, true, 1],
  ])('starts %s', async (_name, minutes, ended, count) => {
    made({ 'a.txt': 'clean' });
    waiting();
    await upload(home, opts());
    rmSync(join(bin, 'entire.calls'));
    await upload(home, opts({}, { now: NOON + minutes! * 60_000, ended }));
    expect(pushes()).toHaveLength(count);
  });

  it.each([[1, 0], [4, 1]])('meets a lock of %i minutes and starts %i', async (minutes, count) => {
    made({ 'a.txt': 'clean' });
    waiting();
    const lock = join(home, 'entire-upload.lock');
    writeFileSync(lock, '');
    utimesSync(lock, new Date(NOON - minutes * 60_000), new Date(NOON - minutes * 60_000));
    await upload(home, opts());
    expect(pushes()).toHaveLength(count);
  });

  it('runs one at a time', async () => {
    made({ 'a.txt': 'clean' });
    waiting();
    await Promise.all([upload(home, opts()), upload(home, opts({}, { ended: true }))]);
    expect(pushes()).toHaveLength(1);
  });

  it.each(['here', 'as-is'] as const)('has nothing to do for a repository picked %s', async (place) => {
    picked(place);
    await upload(home, opts());
    expect(entire.calls()).toEqual([]);
  });
});

describe('what does not hold a checkpoint', () => {
  it.each(['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/remotes/origin/trunk'])('is a value in %s of the origin', async (ref) => {
    publish('here ' + KEY, ref);
    if (ref.endsWith('trunk')) git(dir, ['symbolic-ref', 'refs/remotes/origin/HEAD', ref]);
    made({ 'a.txt': KEY });
    waiting();
    await upload(home, opts());
    expect(said()).toMatchObject({ held: 0, uploaded: 1 });
  });

  it.each<[string, () => void, string]>([
    ['only committed here', () => { writeFileSync(join(dir, 'public.txt'), KEY); commit(dir, 'Mine'); }, KEY],
    ['in a file that is not text', () => publish('\0' + KEY), KEY],
    ['an address whose password alone is published', () => publish('the word is swordfish'), 'https://ada:' + 'swordfish@example.com'],
    ['a key that is longer than the published one', () => publish(KEY), KEY + 'more'],
  ])('is not a value %s', async (_name, set, value) => {
    set();
    made({ 'a.txt': value });
    waiting();
    await upload(home, opts());
    expect(said()).toMatchObject({ held: 1, uploaded: 0 });
  });

  it('is a value the owner passed, block by block', async () => {
    made({ 'a.txt': pem('one') + '\n' + pem('two') });
    waiting();
    const first = await held(home, opts());
    expect(first).toEqual([
      { repo: 'repo', checkpoint: ID, kind: 'a private key', start: '----', length: pem('one').length, hash: expect.any(String) },
      { repo: 'repo', checkpoint: ID, kind: 'a private key', start: '----', length: pem('two').length, hash: expect.any(String) },
    ]);
    pass(home, first[0]!.hash);
    await upload(home, opts());
    expect(said()).toMatchObject({ held: 1, uploaded: 0 });
    pass(home, first[1]!.hash);
    pass(home, 'not a hash');
    await upload(home, opts({}, { ended: true }));
    expect(said()).toMatchObject({ held: 0, uploaded: 1 });
    expect(await held(home, opts())).toEqual([]);
    expect(readFileSync(join(home, 'entire-passed.json'), 'utf8')).not.toContain('PRIVATE');
  });

  it('shows each value once, a word without its characters, and why it could not look', async () => {
    words({ 'murmur-1': '(?i)Zebra\\.Lamp' });
    made({ 'a.txt': KEY + ' ' + WORD });
    made({ 'a.txt': KEY + ' ' + OTHER + ' ' + WORD }, SECOND);
    waiting([ID, SECOND]);
    expect((await held(home, opts())).map((h) => [h.checkpoint, h.kind, h.start, h.length])).toEqual([
      [ID, A_KEY, KEY.slice(0, 4), KEY.length], [ID, 'one of your words', '', 0],
      [SECOND, A_KEY, KEY.slice(0, 4), OTHER.length], [SECOND, 'one of your words', '', 0],
    ]);
    expect(await held(home, opts({ FAIL: 'checkpoint list' }))).toEqual([expect.objectContaining({ kind: 'not looked at: Entire could not list what waits', hash: '' })]);
    writeFileSync(join(home, 'entire-passed.json'), '{');
    expect(await held(home, opts({}, { maxBytes: 5 }))).toEqual([expect.objectContaining({ kind: 'not looked at: it could not be read' })]);
  });

  it('leaves no value in any argument, file or state', async () => {
    words({ 'murmur-1': '(?i)Zebra\\.Lamp' });
    publish('nothing');
    made({ 'a.txt': KEY, 's.jsonl': line({ text: WORD }) });
    waiting();
    await upload(home, opts());
    const [first] = await held(home, opts());
    pass(home, first!.hash);
    const files = readdirSync(home).map((name) => readFileSync(join(home, name), 'utf8'));
    const everything = [...files, readFileSync(join(bin, 'entire.calls'), 'utf8'), textOf(join(root, 'asked'))].join('\n');
    // The stand-in notes the environment too, where the test's own folders stand.
    for (const value of [KEY, KEY.slice(3), WORD]) expect(everything).not.toContain(value);
    expect(files.length).toBeGreaterThan(2);
  });
});
