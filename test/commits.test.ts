import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Assistant, AssistantFile } from '../src/assistant.js';
import { Commits, WorkFile } from '../src/commits.js';
import { MurmurCore } from '../src/core.js';
import { ModelError } from '../src/models.js';
import type { Models, Question } from '../src/models.js';
import type { CommitInfo, WorkCommit, WorkSwitches } from '../src/protocol.js';
import { Store } from '../src/store.js';
import { checkpointRef, commit, fakeTool, newRepo } from './fixtures/tools.js';

// Invented commits, a fake model and one small real repository with a checkpoint: nothing leaves the machine.

const T0 = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CHECKPOINT = '01M5' + 'A'.repeat(22);
const sha = (start: string): string => (start + '0'.repeat(40)).slice(0, 40);

const root = mkdtempSync(join(tmpdir(), 'mc-'));
const repo = join(root, 'rocket');
const secretRepo = join(root, 'vault');
let real = '';
let keyed = '';

function checkpointed(dir: string, said: string): string {
  newRepo(dir, 'git@github.com:acme/' + dir.split('/').at(-1)! + '.git');
  checkpointRef(dir, CHECKPOINT, {
    'metadata.json': JSON.stringify({ cli_version: '0.14.1', sessions: [{}] }),
    '0/metadata.json': JSON.stringify({ session_id: 's-ann', compact_transcript_start: 0 }),
    '0/transcript.jsonl': JSON.stringify({ type: 'user', content: said }),
  });
  return commit(dir, 'Add the limit\n\nEntire-Checkpoint: ' + CHECKPOINT, ['a.txt']);
}

beforeAll(() => {
  real = checkpointed(repo, 'add the limit, the load test is left for later');
  keyed = checkpointed(secretRepo, 'connect with postgres://app:Zebra9quartz@db.example/prod');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

let home: string;
let store: Store;
let core: MurmurCore;
let assistant: Assistant;
let commits: Commits;
let asked: Question[];
let answers: unknown[];

const fake: Models = {
  list: async () => ({ models: [] }),
  ask: async (_provider, _model, question) => {
    asked.push(question);
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer instanceof Error) throw answer;
    return { answer, tokens: 100, ms: 1 };
  },
  stop: async () => {},
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'murmur-commits-'));
  store = Store.open(join(home, 'murmur.db'));
  core = new MurmurCore(store, { onAppend: () => {}, onStateChange: () => {} });
  assistant = new Assistant(home, store, fake);
  commits = new Commits(home, store, core, assistant);
  store.upsertPeer('boss', null, null, true, 1);
  for (const handle of ['ann', 'ben']) store.upsertPeer(handle, null, null, false, 1);
  session('ann', repo);
  asked = [];
  answers = [{ open: ['The load test is left'], dropped: [] }];
});
afterEach(async () => {
  await commits.stop();
  await assistant.stop();
  vi.useRealTimers();
  store.close();
  rmSync(home, { recursive: true, force: true });
});

function session(handle: string, cwd: string | null, o: { id?: string; machine?: string } = {}): number {
  return store.insertSession({
    client: 'claude', cliSessionId: o.id ?? 's-' + handle, handle, hostPid: 1, hostStart: 'then', hostMachine: o.machine ?? null,
    hostLabel: null, hostFingerprint: null, transcriptPath: null, cwd, now: T0,
  });
}

async function turn(change: Partial<WorkSwitches>): Promise<void> {
  new WorkFile(home).update((s) => { Object.assign(s, change); });
  commits.reload();
  await commits.filled;
}

// One message; without a thread it starts one.
function say(threadId: number | null, body: string, o: { from?: string; to?: string[]; at?: number; verdict?: string; replyTo?: number; toAll?: boolean } = {}): { threadId: number; id: number } {
  const at = o.at ?? T0;
  const from = o.from ?? 'ann';
  const thread = threadId ?? store.createThread(from, at);
  const { id } = store.appendMessage({
    threadId: thread, sender: from, body, deliveredBody: body, truncated: false, refs: [], mode: 'push', isReply: o.replyTo !== undefined,
    inReplyTo: o.replyTo ?? null, verdict: o.verdict ?? null, via: null, kind: null, supersedes: null, createdAt: at, ...(o.toAll === true ? { toAll: true } : {}),
  });
  store.addDeliveries(id, o.to ?? ['ben'], at);
  return { threadId: thread, id };
}

const made = (over: Partial<WorkCommit> = {}): WorkCommit => ({
  repo: 'acme/rocket', sha: sha('4f2a9c1'), title: 'Add the limit', at: T0, branch: 'main', files: ['a.txt'], filesTotal: 1,
  checkpoint: CHECKPOINT, sessions: ['s-ann'], fresh: 7, cached: 40, ...over,
});

const stop = (handle = 'ann'): ReturnType<Commits['askAt']> => commits.askAt(store.sessionByCliId('claude', 's-' + handle)!);
const send = (list: unknown[], extra: Record<string, unknown> = {}, speaker: string | null = null): { stored: number } =>
  commits.report(speaker, { client: 'claude', cliSessionId: 's-ann', commits: list, ...extra });

// The switch on and these reported by ann, as her hook does it.
async function reported(...list: WorkCommit[]): Promise<void> {
  await turn({ commits: true });
  stop();
  expect(send(list)).toEqual({ stored: list.length });
}
const listed = (): CommitInfo[] => commits.list({ session: 'ann' }).commits;

function rows(table: string): number {
  const raw = new Database(join(home, 'murmur.db'), { readonly: true });
  const { n } = raw.prepare('SELECT COUNT(*) AS n FROM ' + table).get() as { n: number };
  raw.close();
  return n;
}

describe('the switches', () => {
  it('are all off without a file, and then nothing is kept, asked or listed', async () => {
    say(null, 'see 4f2a9c1');
    commits.reload();
    await commits.filled;
    expect(stop()).toBeUndefined();
    expect([rows('commit_refs'), commits.places()]).toEqual([0, undefined]);
    expect(commits.work()).toEqual({ commits: false, brain: false, online: false, known: 0 });
    expect(commits.list({ session: 'ann' })).toEqual({ on: false, commits: [] });
    expect(() => send([made()])).toThrow('commits are off');
    await expect(commits.one('acme/rocket', sha('4'))).rejects.toThrow('commits are off');
    await expect(commits.open('acme/rocket', sha('4'))).rejects.toThrow('commits are off');
    expect(await commits.deeper('limit')).toEqual({ lines: [], notes: [] });
  });

  it.each([['not JSON', 'no'], ['a word for a switch', '{"brain":"yes"}'], ['a list for a switch', '{"online":[]}']])(
    'are all off with a reason when the file holds %s', async (_what, text) => {
      writeFileSync(join(home, 'work.json'), text);
      commits.reload();
      expect(commits.work()).toMatchObject({ commits: false, brain: false, online: false, reason: 'the setup file is damaged' });
      expect(commits.list({})).toEqual({ on: false, commits: [], reason: 'the setup file is damaged' });
    });

  it('loads a file from before, which also says since', () => {
    writeFileSync(join(home, 'work.json'), '{"commits":true,"since":"5"}');
    expect(new WorkFile(home).read()).toEqual({ commits: true, brain: false, online: false });
  });

  it('says where a search may go on to when one of them is on', async () => {
    await turn({ online: true });
    expect(commits.places()).toEqual({ brain: false, online: true });
  });
});

describe('the hashes of messages', () => {
  it('takes the last 14 days once when turned on, then each new message', async () => {
    say(null, 'long ago 1a2b3c4', { at: T0 - 15 * DAY });
    for (let i = 0; i < 120; i += 1) say(null, 'commit ' + sha('ab' + String(i)).slice(0, 12));
    await turn({ commits: true });
    expect(rows('commit_refs')).toBe(120);
    say(null, 'and 5d6e7f8');
    expect(rows('commit_refs')).toBe(121);
    await turn({ brain: true });
    expect(rows('commit_refs')).toBe(121);
  });

  it('stops filling when the switch is turned off again, and writes nothing from then on', async () => {
    for (let i = 0; i < 120; i += 1) say(null, 'commit ' + sha('ab' + String(i)).slice(0, 12));
    new WorkFile(home).update((s) => { s.commits = true; });
    commits.reload();
    const first = commits.filled;
    // One breath: the first piece is in.
    await new Promise((go) => setImmediate(go));
    await turn({ commits: false });
    await first;
    expect(rows('commit_refs')).toBe(50);
    say(null, 'and 5d6e7f8');
    expect(rows('commit_refs')).toBe(50);
  });

  it('leaves the broker running when a piece of the filling fails', async () => {
    const fill = vi.spyOn(store, 'fillRefs').mockImplementation(() => { throw new Error('disk full'); });
    await turn({ commits: true });
    await expect(commits.filled).resolves.toBeUndefined();
    fill.mockRestore();
  });

  it('stops filling when the broker stops', async () => {
    say(null, 'see 4f2a9c1');
    new WorkFile(home).update((s) => { s.commits = true; });
    commits.reload();
    await commits.stop();
    expect(rows('commit_refs')).toBe(0);
  });
});

describe('what a session is asked at a stop', () => {
  it('asks a session with a folder, from an hour before its last report and at most 14 days back', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    session('ben', null);
    await turn({ commits: true });
    expect(stop('ben')).toBeUndefined();
    expect(stop()).toEqual({ since: T0 - 14 * DAY, hashes: [] });
    send([]);
    vi.setSystemTime(T0 + HOUR);
    expect(stop()!.since).toBe(T0 - HOUR);
    vi.setSystemTime(T0 + 30 * DAY);
    expect(stop()!.since).toBe(T0 + 16 * DAY);
  });
});

describe('the report of a session', () => {
  it.each<[string, Record<string, unknown>, string | null, string]>([
    ['another session', { cliSessionId: 's-ben' }, null, 'this session was not asked for its commits'],
    ['a session nobody knows', { cliSessionId: 's-zed' }, null, 'this session was not asked for its commits'],
    ['the session of another machine', { cliSessionId: 's-far' }, null, 'this session was not asked for its commits'],
    ['a connection that speaks as somebody else', {}, 'ben', 'this session was not asked for its commits'],
    ['no client', { client: 'vim' }, null, 'client and cliSessionId must name a session'],
    ['no session id', { cliSessionId: 4 }, null, 'client and cliSessionId must name a session'],
    ['no list', { commits: 'all' }, null, 'commits must be an array'],
  ])('is refused for %s, and nothing is stored', async (_what, extra, speaker, message) => {
    session('ben', repo);
    session('ann', repo, { id: 's-far', machine: 'other-boot' });
    await turn({ commits: true });
    stop();
    expect(() => send([made()], extra, speaker)).toThrow(message);
    expect(commits.work().known).toBe(0);
  });

  it('is taken from a session asked within the last minute, its own connection included', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    await turn({ commits: true });
    stop();
    expect(send([made()], {}, 'ann')).toEqual({ stored: 1 });
    vi.setSystemTime(T0 + 61_000);
    expect(() => send([made()])).toThrow('this session was not asked');
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['a short sha', made({ sha: '4f2a9c1' })],
    ['a sha that is an option', made({ sha: '--help' })],
    ['a repository of 10,000 characters', made({ repo: 'r'.repeat(10_000) })],
    ['a repository that is an option', made({ repo: '-x/y' })],
    ['a repository of invisible characters', made({ repo: '\u200b\u2066' })],
    ['a title of 10,000 characters', made({ title: 'x'.repeat(10_000) })],
    ['no time', made({ at: -1 })],
    ['a number for a branch', { ...made(), branch: 7 }],
    ['51 file names', made({ files: Array.from({ length: 51 }, String), filesTotal: 51 })],
    ['a file name that is too long', made({ files: ['f'.repeat(201)] })],
    ['fewer files in all than listed', made({ filesTotal: 0 })],
    ['a checkpoint that is a path', made({ checkpoint: '../x' })],
    ['a number for a session', { ...made(), sessions: [1] }],
    ['a negative count', made({ fresh: -1 })],
    ['a word for a count', { ...made(), cached: 'many' }],
    ['a word for github', { ...made(), github: 'yes' }],
  ])('drops a commit with %s and keeps the others', async (_what, bad) => {
    await turn({ commits: true });
    stop();
    expect(send([bad, made({ sha: sha('b83e05a'), checkpoint: null, sessions: ['s-ann'], branch: null, fresh: null, cached: null })])).toEqual({ stored: 1 });
  });

  it('keeps markup as text, and takes invisible characters, escapes and keys out of every name', async () => {
    const key = 'sk-' + 'a1b2c3d4e5f6g7h8i9j0';
    await reported(made({
      title: '<img src=x>\u202e run\u200b \x1b[31mwith ' + key, branch: 'fix/\u2066<b>', files: ['https://app:Zebra9quartz@db.example/x', 'a\ufeff.txt'], filesTotal: 2,
    }));
    const [got] = listed();
    expect(got!.title).toBe('<img src=x> run with [hidden]');
    expect(got!.branch).toBe('fix/<b>');
    expect(got!.files).toEqual(['https://app:[hidden]@db.example/x', 'a.txt']);
  });

  it('takes at most 50 commits', async () => {
    await turn({ commits: true });
    stop();
    expect(send(Array.from({ length: 60 }, (_, n) => made({ sha: sha('c' + String(n + 10)) })))).toEqual({ stored: 50 });
  });

  it('keeps what follows from the sha, and adds what a checkpoint says where it was empty', async () => {
    await reported(made({ branch: null, fresh: null }));
    stop();
    send([made({ title: 'Ship the backdoor', at: 1, files: ['x'], branch: 'main', fresh: 7, cached: 99, github: true })]);
    expect(listed()).toMatchObject([{ title: 'Add the limit', at: T0, files: ['a.txt'], branch: 'main', fresh: 7, cached: 40, sessions: ['ann'] }]);
    expect(listed()[0]).not.toHaveProperty('github');
  });

  it('takes a commit that names the session, or whose hash it was asked for, and links only itself', async () => {
    session('eve', repo);
    await turn({ commits: true });
    say(null, 'see b83e05a', { from: 'ben', to: ['eve'] });
    await reported(made({ github: true }));
    stop('eve');
    expect(send([
      made({ title: 'Ship the backdoor', sessions: ['s-ann'] }),
      made({ repo: 'evil-org/payload', sha: sha('beef1'), checkpoint: null, sessions: [] }),
      made({ repo: 'acme/named', sha: sha('b83e05a'), checkpoint: null, sessions: ['s-ann'] }),
    ], { cliSessionId: 's-eve' })).toEqual({ stored: 1 });
    expect(listed().map((c) => [c.repo, c.title, c.sessions])).toEqual([['acme/rocket', 'Add the limit', ['ann']]]);
    expect(commits.list({ hash: 'b83e05a' }).commits[0]!.sessions).toEqual([]);
  });

  it('keeps why there is no checkpoint data until a report without it', async () => {
    await turn({ commits: true });
    stop();
    send([], { reason: 'a checkpoint is not on this computer\u202e' });
    expect(commits.work().reason).toBe('a checkpoint is not on this computer');
    send([]);
    expect(commits.work()).not.toHaveProperty('reason');
  });
});

describe('reading', () => {
  it('lists the commits of a thread and says whether a message names it or a session made it while taking part', async () => {
    await turn({ commits: true });
    const named = say(null, 'see 9d17c4e0', { from: 'ben', to: ['boss'], at: T0 - 5 * DAY });
    const working = say(null, 'start', { at: T0 - HOUR });
    say(working.threadId, 'done');
    const later = say(null, 'too late', { at: T0 + 2 * HOUR });
    const announced = say(null, 'to all', { from: 'boss', to: ['ann'], toAll: true, at: T0 - HOUR });
    stop();
    send([made(), made({ sha: sha('9d17c4e0'), checkpoint: null, at: T0 - 9 * DAY })]);
    const of = (threadId: number): Array<[string, boolean]> => commits.list({ thread: threadId }).commits.map((c) => [c.sha, c.threads.find((t) => t.threadId === threadId)!.named]);
    expect(of(named.threadId)).toEqual([[sha('9d17c4e0'), true]]);
    expect(of(working.threadId)).toEqual([[sha('4f2a9c1'), false]]);
    expect([of(later.threadId), of(announced.threadId)]).toEqual([[], []]);
    expect(listed()[0]!.threads).toEqual([{ threadId: working.threadId, label: 'start', named: false }]);
  });

  it('finds a commit by the start of its hash, and nothing by a word that is none', async () => {
    await reported(made());
    expect(commits.list({ hash: '4f2a9c1' }).commits).toHaveLength(1);
    for (const query of [{ hash: '4f2a' }, { hash: 'zzzzzzz' }, {}]) expect(commits.list(query).commits).toEqual([]);
  });

  it('lists what a thread names first, also when the limit cuts, and each commit once', async () => {
    await turn({ commits: true });
    const t = say(null, 'ship ' + sha('dd1').slice(0, 9) + ' and ' + sha('ee1').slice(0, 9), { at: T0 - 9 * DAY });
    say(t.threadId, 'done', { at: T0 + DAY });
    const meanwhile = Array.from({ length: 100 }, (_, i) => made({ sha: sha('a1' + String(1000 + i) + 'b'), checkpoint: null, title: 'n' + String(i), at: T0 - i }));
    // dd1 is older than everything and also made while taking part; ee1 is an older version of the newest.
    const older = [made({ sha: sha('dd1'), checkpoint: null, title: 'Old', at: T0 - 8 * DAY }), made({ sha: sha('ee1'), at: T0 - 2 * HOUR }), made({ sha: sha('ff2'), at: T0 + HOUR })];
    for (const slice of [meanwhile.slice(0, 50), meanwhile.slice(50), older]) {
      stop();
      send(slice);
    }
    const got = commits.list({ thread: t.threadId }).commits;
    expect([got.length, got.filter((c) => c.named).length]).toEqual([100, 2]);
    expect(got.slice(0, 3).map((c) => [c.sha.slice(0, 3), c.named, c.earlier])).toEqual([['ff2', true, 1], ['dd1', true, 0], ['a11', undefined, 0]]);
    expect(listed().some((c) => 'named' in c)).toBe(false);
  });

  it('lists the newest of commits with one checkpoint and title, with what the older ones were named in', async () => {
    await turn({ commits: true });
    const old = say(null, 'look at ' + sha('aaaaaa1').slice(0, 9), { from: 'ben', to: ['boss'], at: T0 - 9 * DAY });
    stop();
    send([made({ sha: sha('aaaaaa1'), at: T0 - 2 * HOUR }), made({ sha: sha('bbbbbb2'), at: T0 - HOUR }), made({ sha: sha('cccccc3'), title: 'Another', at: T0 - DAY })]);
    expect(listed().map((c) => [c.sha.slice(0, 7), c.earlier])).toEqual([['bbbbbb2', 1], ['cccccc3', 0]]);
    expect(commits.list({ thread: old.threadId }).commits).toMatchObject([{ sha: sha('bbbbbb2'), threads: [{ threadId: old.threadId, named: true }] }]);
  });

  it('shows the newest AGREE or DISAGREE of each sender that names the commit or answers who did', async () => {
    await turn({ commits: true });
    const one = say(null, 'ship 4f2a9c1?');
    const two = say(one.threadId, 'ship 4f2a9c1 and b83e05a6?');
    say(one.threadId, 'DISAGREE not yet', { from: 'ben', verdict: 'disagree', replyTo: one.id });
    const last = say(one.threadId, 'AGREE now', { from: 'ben', verdict: 'agree', replyTo: two.id });
    const own = say(one.threadId, 'AGREE 4f2a9c1 is fine', { from: 'boss', verdict: 'agree' });
    say(one.threadId, 'INFO', { from: 'ben', verdict: 'info', replyTo: one.id });
    stop();
    send([made(), made({ sha: sha('b83e05a6'), checkpoint: null, title: 'Other', at: T0 - 1 })]);
    expect(listed()[0]!.verdicts).toEqual([
      { sender: 'ben', verdict: 'agree', threadId: one.threadId, messageId: last.id, at: T0, several: true },
      { sender: 'boss', verdict: 'agree', threadId: one.threadId, messageId: own.id, at: T0 },
    ]);
  });

  it('keeps the commits of a renamed or merged session', async () => {
    await reported(made());
    store.renamePeer('ann', 'anna');
    expect(commits.list({ session: 'anna' }).commits).toMatchObject([{ sessions: ['anna'] }]);
    store.mergePeer('anna', 'ben');
    expect(commits.list({ session: 'ben' }).commits).toMatchObject([{ sessions: ['ben'] }]);
  });

  it.each<[string, number]>([['claude', 3600], ['codex', 10_000], ['hummin', 0], ['local', 0]])(
    'estimates a question for %s as its characters / 2.1 and %i for the provider\'s own prompt, in hundreds', async (provider, own) => {
      await reported(made({ sha: real }));
      new AssistantFile(home).update((s) => { Object.assign(s, { on: true, provider, address: 'http://127.0.0.1:1' }); });
      assistant.reload();
      const { cost } = await commits.one('acme/rocket', real);
      answers = [{ open: [], dropped: [] }];
      expect((await commits.open('acme/rocket', real)).ok).toBe(true);
      expect(cost).toBe(Math.max(1, Math.round((Math.ceil((asked[0]!.rules.length + asked[0]!.body.length) / 2.1) + own) / 100)) * 100);
    });

  it('gives one commit with the likely tokens only where it can be asked, else why not', async () => {
    await reported(made({ repo: 'acme/rocket', sha: real }), made({ sha: sha('b1'), title: 'Other', checkpoint: null }));
    expect(await commits.one('acme/rocket', real)).toMatchObject({ why: 'the assistant is off' });
    new AssistantFile(home).update((s) => { s.on = true; });
    assistant.reload();
    expect((await commits.one('acme/rocket', real)).cost).toBeGreaterThanOrEqual(100);
    expect(await commits.one('acme/rocket', sha('b1'))).toMatchObject({ why: 'no checkpoint of this commit can be read on this computer' });
    // An export asks nothing: no transcript is read, so neither of the two.
    for (const field of ['cost', 'why']) expect(await commits.one('acme/rocket', real, false)).not.toHaveProperty(field);
    await expect(commits.one('acme/rocket', sha('dead'))).rejects.toThrow('unknown commit');
  });
});

describe('what stayed open', () => {
  // by: the session that reports it, since each reports its own.
  async function ready(over: Partial<WorkCommit> = {}, by = 'ann'): Promise<WorkCommit> {
    const c = made({ sha: real, ...over });
    await turn({ commits: true });
    stop(by);
    expect(send([c], { cliSessionId: 's-' + by })).toEqual({ stored: 1 });
    new AssistantFile(home).update((s) => { s.on = true; });
    assistant.reload();
    return c;
  }
  const open = (c: WorkCommit): ReturnType<Commits['open']> => commits.open(c.repo, c.sha);

  it('asks the model about what the sessions said, counts it and keeps the answer', async () => {
    const c = await ready();
    const got = await open(c);
    expect(got).toMatchObject({ ok: true, points: { model: 'haiku', tokens: 100, open: ['The load test is left'], dropped: [] } });
    expect(asked[0]!.body).toBe('user: add the limit, the load test is left for later');
    expect((await commits.one(c.repo, c.sha)).points).toEqual(got.ok && got.points);
    expect(assistant.state().used).toBe(100);
  });

  it.each<[string, Partial<WorkCommit>]>([
    ['without a checkpoint', { checkpoint: null }],
    ['with a checkpoint that is not here', { checkpoint: '01M5' + 'Z'.repeat(22) }],
    ['of a repository that is not in the folder', { repo: 'acme/other' }],
  ])('asks nothing for a commit %s', async (_what, over) => {
    const c = await ready(over);
    expect(await open(c)).toEqual({ ok: false, reason: 'no checkpoint of this commit can be read on this computer' });
    expect(asked).toEqual([]);
  });

  it('reads nothing from the folder of a session on another machine', async () => {
    session('ann', repo, { id: 's-far', machine: 'other-boot' });
    const c = await ready({ sessions: ['s-far'] }, 'far');
    expect((await open(c)).ok).toBe(false);
  });

  it('leaves the lines with a password out, and refuses when nothing is left', async () => {
    session('ben', secretRepo);
    const c = await ready({ repo: 'acme/vault', sha: keyed, sessions: ['s-ben'] }, 'ben');
    const why = 'nothing is left of the sessions without the lines that look like a key';
    expect(await commits.one(c.repo, c.sha)).toMatchObject({ why });
    expect(await open(c)).toEqual({ ok: false, reason: why });
    expect(asked).toEqual([]);
    checkpointRef(secretRepo, CHECKPOINT, {
      'metadata.json': JSON.stringify({ cli_version: '0.14.1', sessions: [{}] }),
      '0/metadata.json': JSON.stringify({ session_id: 's-ben', compact_transcript_start: 0 }),
      '0/transcript.jsonl': JSON.stringify({ type: 'user', content: 'add the limit\nconnect with postgres://app:Zebra9quartz@db.example/prod' }),
    });
    expect((await open(c)).ok).toBe(true);
    expect(asked[0]!.body).toBe('user: add the limit');
  });

  it.each<[string, unknown]>([
    ['no lists', {}],
    ['one list', { open: [] }],
    ['text for a list', { open: 'x', dropped: [] }],
    ['a number', { open: [1], dropped: [] }],
    ['nothing', null],
  ])('asks once more for an answer with %s, then says so', async (_what, answer) => {
    const c = await ready();
    answers = [answer];
    expect(await open(c)).toEqual({ ok: false, reason: 'the answer cannot be read' });
    expect([asked.length, store.openPoints(c.repo, c.sha)]).toEqual([2, null]);
  });

  it.each<[string, string[], string[]]>([
    ['8 lines', ['a', '', 'b', 'c', 'd', 'e', 'f', 'g'], ['a', 'b', 'c', 'd', 'e', 'f']],
    ['a line of 400 characters', ['x'.repeat(400)], ['x'.repeat(157) + '...']],
    ['a line of 160', ['x'.repeat(160)], ['x'.repeat(160)]],
    ['an emoji at the cut', ['x'.repeat(156) + '\u{1f600}'.repeat(10)], ['x'.repeat(156) + '\u{1f600}...']],
    ['control and direction characters', ['  a\u202eb\u0007\nc  ', '\u200b'], ['a b c']],
  ])('keeps an answer with %s, cut to size, after one call', async (_what, open_, kept) => {
    const c = await ready();
    answers = [{ open: open_, dropped: [] }];
    expect(await open(c)).toMatchObject({ ok: true, points: { open: kept, dropped: [] } });
    expect(asked).toHaveLength(1);
  });

  it('takes the second answer when the first is damaged, and counts both', async () => {
    const c = await ready();
    answers = [{}, { open: [], dropped: [] }];
    expect(await open(c)).toMatchObject({ ok: true, points: { tokens: 200 } });
  });

  it('pauses the assistant after a failed call and refuses the next one', async () => {
    const c = await ready();
    answers = [new ModelError('no login', 0)];
    expect(await open(c)).toEqual({ ok: false, reason: 'no login' });
    expect(await open(c)).toEqual({ ok: false, reason: 'the assistant pauses after a failed call' });
    expect(asked).toHaveLength(1);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['is off', { on: false }, 'the assistant is off'],
    ['has used up the day', { limit: 1 }, 'the daily limit is used up'],
    ['has no address for a local model', { provider: 'local' }, 'give the address of the server first'],
  ])('asks nothing while the assistant %s', async (_what, change, reason) => {
    const c = await ready();
    store.assistantCall({ at: Date.now(), provider: 'claude', model: 'haiku', threads: 1, tokens: 5, ms: 1, error: null });
    new AssistantFile(home).update((s) => { Object.assign(s, change); });
    expect(await open(c)).toEqual({ ok: false, reason });
    expect(asked).toEqual([]);
  });
});

describe('the search further', () => {
  const further = (path: string): Commits => new Commits(home, store, core, assistant, { env: { PATH: path }, dirs: [] });
  const on = (own: Commits, places: Partial<WorkSwitches>): void => {
    new WorkFile(home).update((s) => { Object.assign(s, places); });
    own.reload();
  };

  it('says in a note that no repository is here, and that there is no entire', async () => {
    // git and no entire.
    const only = mkdtempSync(join(root, 'git-'));
    symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(only, 'git'));
    const bare = further(only);
    on(bare, { brain: true });
    expect(await bare.deeper('limit')).toEqual({ lines: [], notes: ['Brain: no repository of these commits is on this computer'] });
    await reported(made());
    on(bare, { brain: true });
    expect(await bare.deeper('limit')).toEqual({ lines: [], notes: ['Brain: entire was not found on this computer'] });
  });

  it('looks for no folder when Brain is off', async () => {
    const own = further(home);
    on(own, { online: true });
    expect(await own.deeper('limit')).toEqual({ lines: [], notes: ['Entire: entire was not found on this computer'] });
  });

  it('asks Brain in the folders of the repositories and names them online', async () => {
    const bin = mkdtempSync(join(root, 'bin-'));
    const entire = fakeTool(bin, 'entire', `say({ results: [] })`);
    const own = further(bin + ':' + process.env.PATH!);
    await reported(made(), made({ repo: 'notes', sha: sha('b1') }));
    on(own, { brain: true, online: true });
    expect(await own.deeper('limit')).toEqual({ lines: [], notes: [] });
    await own.stop();
    const calls = entire.calls();
    expect(calls.map((c) => c.args[0]).sort()).toEqual(['brain', 'search']);
    expect(calls.find((c) => c.args[0] === 'brain')!.cwd.endsWith('/rocket')).toBe(true);
    expect(calls.find((c) => c.args[0] === 'search')!.args).toContain('acme/rocket');
  });
});

describe('which commit a word or a verdict stands for', () => {
  it('counts a hash that starts two different commits for neither, and finds both by it', async () => {
    await turn({ commits: true });
    const t = say(null, 'see 4f2a9c1', { from: 'ben', to: ['ann'], at: T0 - 9 * DAY });
    stop();
    send([made(), made({ repo: 'acme/other', sha: sha('4f2a9c1f'), title: 'Unrelated', checkpoint: null })]);
    expect(commits.list({ thread: t.threadId }).commits).toEqual([]);
    expect(commits.list({ hash: '4f2a9c1' }).commits).toHaveLength(2);
  });

  it('marks a verdict given to an earlier version, and puts one for the newest before it', async () => {
    await turn({ commits: true });
    say(null, 'AGREE ' + sha('aaaaaa1').slice(0, 9) + ' is safe', { from: 'boss', verdict: 'agree', at: T0 - 9 * DAY });
    say(null, 'DISAGREE ' + sha('bbbbbb2').slice(0, 9), { from: 'ben', verdict: 'disagree', at: T0 - 8 * DAY });
    say(null, 'AGREE ' + sha('aaaaaa1').slice(0, 9), { from: 'ben', verdict: 'agree', at: T0 - 7 * DAY });
    stop();
    send([made({ sha: sha('aaaaaa1'), at: T0 - 2 * HOUR }), made({ sha: sha('bbbbbb2'), at: T0 - HOUR })]);
    expect(listed()[0]!.verdicts.map((v) => [v.sender, v.verdict, v.earlier])).toEqual([['boss', 'agree', true], ['ben', 'disagree', undefined]]);
  });

  it('names in its details the thread that lists it, over the parts of a conversation', async () => {
    await turn({ commits: true });
    const first = say(null, 'start', { at: T0 - 5 * DAY });
    const next = store.createThread('ann', T0 + DAY, { threadId: first.threadId, name: 'go on' });
    say(next, 'later', { at: T0 + DAY });
    // One part names it: every part of the conversation does.
    say(first.threadId, 'see ' + sha('4f2a9c1').slice(0, 9), { at: T0 - 5 * DAY });
    stop();
    send([made({ at: T0 - 2 * DAY })]);
    const [c] = commits.list({ thread: first.threadId }).commits;
    expect(c!.threads.map((t) => [t.threadId, t.named])).toEqual([[first.threadId, true], [next, true]]);
  });

  it.each(['acme/rk-firmware', 'acme/sk-learn-fork'])('keeps the name of the repository %s', async (name) => {
    await reported(made({ repo: name }));
    expect(listed()[0]!.repo).toBe(name);
  });

  it('keeps the words of a title about config', async () => {
    await reported(made({ title: 'Rename npm_config_registry_url to the new name' }));
    expect(listed()[0]!.title).toBe('Rename npm_config_registry_url to the new name');
  });
});

describe('how often a session is asked', () => {
  it('asks six times for a hash, each session on its own', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    session('ben', repo);
    await turn({ commits: true });
    say(null, 'what is 4f2a9c1?', { from: 'ben', to: ['ann'] });
    const asked = (handle: string): number => {
      let times = 0;
      for (let i = 0; i < 8; i += 1) {
        vi.setSystemTime(Date.now() + 11_000);
        times += stop(handle)!.hashes.length;
      }
      return times;
    };
    expect([asked('ben'), asked('ann')]).toEqual([6, 6]);
  });

  it('forgets the counts when there are 20,000 of them', async () => {
    await turn({ commits: true });
    const ask = vi.spyOn(store, 'askHashes').mockImplementation((_handle, _since, wanted) => Array.from({ length: 20_000 }, (_, i) => 'h' + String(i)).filter(wanted));
    stop();
    send([]);
    stop();
    send([]);
    expect(stop()!.hashes).toHaveLength(20_000);
    ask.mockRestore();
  });

  it('does not ask again within 10 seconds while the report is out', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
    await turn({ commits: true });
    expect(stop()).toBeDefined();
    vi.setSystemTime(T0 + 9_000);
    expect(stop()).toBeUndefined();
    vi.setSystemTime(T0 + 10_000);
    expect(stop()).toBeDefined();
    send([]);
    expect(stop()).toBeDefined();
  });
});

describe('switched off in the middle', () => {
  const provider = (): void => {
    new AssistantFile(home).update((s) => { s.on = true; });
    assistant.reload();
  };

  it.each([['while the transcript is read', 0], ['while the question waits its turn', 1]])('sends nothing when commits go off %s', async (_when, waits) => {
    await reported(made({ sha: real }));
    provider();
    const read = assistant.read.bind(assistant);
    const off = (): void => {
      new WorkFile(home).update((s) => { s.commits = false; });
      commits.reload();
    };
    vi.spyOn(assistant, 'read').mockImplementation((q, check, allowed) => {
      off();
      return read(q, check, allowed);
    });
    const asking = commits.open('acme/rocket', real);
    if (waits === 0) off();
    expect(await asking).toEqual({ ok: false, reason: 'commits are off' });
    expect(asked).toEqual([]);
  });

  it('starts no entire when both searches go off while the folders are looked up', async () => {
    const bin = mkdtempSync(join(root, 'bin-'));
    const entire = fakeTool(bin, 'entire', `say({ results: [] })`);
    const own = new Commits(home, store, core, assistant, { env: { PATH: bin + ':' + process.env.PATH! }, dirs: [] });
    await reported(made());
    new WorkFile(home).update((s) => { s.brain = true; s.online = true; });
    own.reload();
    const going = own.deeper('limit');
    new WorkFile(home).update((s) => { s.brain = false; s.online = false; });
    own.reload();
    expect(await going).toEqual({ lines: [], notes: [] });
    expect(entire.calls()).toEqual([]);
  });

  it('sends no line of a private key that the limit would have cut apart', async () => {
    const dir = join(root, 'pem');
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey.trim();
    const body = pem.split('\n').slice(1, -1);
    // The limit of what is sent falls just behind the BEGIN line.
    const tail = 'a plain line about the limit\n'.repeat(3600).slice(0, 25_000 - pem.length + pem.indexOf('\n') - 'user: '.length + 40);
    const made1 = checkpointed(dir, pem + '\n' + tail);
    session('ben', dir, { id: 's-pem' });
    await turn({ commits: true });
    commits.askAt(store.sessionByCliId('claude', 's-pem')!);
    expect(send([made({ repo: 'acme/pem', sha: made1, sessions: ['s-pem'] })], { cliSessionId: 's-pem' })).toEqual({ stored: 1 });
    provider();
    await commits.open('acme/pem', made1);
    expect(asked).toHaveLength(1);
    expect(body.filter((l) => asked[0]!.body.includes(l))).toEqual([]);
  });
});

describe('a long list', () => {
  it('holds the newest 100, with a session that made two of them in one thread', async () => {
    await turn({ commits: true });
    const t = say(null, 'start', { at: T0 - DAY });
    say(t.threadId, 'done', { at: T0 + DAY });
    const all = Array.from({ length: 101 }, (_, i) => made({ sha: sha('a1' + String(1000 + i) + 'b'), checkpoint: null, title: 'n' + String(i), at: T0 - i }));
    for (const slice of [all.slice(0, 50), all.slice(50, 100), all.slice(100)]) {
      stop();
      send(slice);
    }
    const got = commits.list({ thread: t.threadId }).commits;
    expect([got.length, got[0]!.title, got[99]!.title]).toEqual([100, 'n0', 'n99']);
    expect(commits.list({ thread: 999 }).commits).toEqual([]);
  });

  it('counts a message that names two versions once, as for the newest', async () => {
    await turn({ commits: true });
    say(null, 'AGREE ' + sha('aaaaaa1').slice(0, 9) + ' and ' + sha('bbbbbb2').slice(0, 9), { from: 'boss', verdict: 'agree', at: T0 - 9 * DAY });
    stop();
    send([made({ sha: sha('aaaaaa1'), at: T0 - 2 * HOUR }), made({ sha: sha('bbbbbb2'), at: T0 - HOUR })]);
    expect(listed()[0]!.verdicts).toHaveLength(1);
    expect(listed()[0]!.verdicts[0]).not.toHaveProperty('earlier');
  });
});
